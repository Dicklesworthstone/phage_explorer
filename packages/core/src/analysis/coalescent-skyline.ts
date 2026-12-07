/** Conditional skyline on a fully replayed, fixed dated genealogy.
 * Under the haploid Kingman model, a lineage interval contributes
 * choose(k, 2) * elapsedYears to exposure. For m coalescences in one group,
 * log L(theta) = constant - m log(theta) - exposure/theta, hence theta =
 * exposure/m. In calendar time theta is Ne * generation-time, not Ne.
 * Serial sampling changes k but does not add a coalescent event.
 * Method: Drummond et al. (2005), doi:10.1093/molbev/msi103, equation 3.
 * Conditional group likelihood: Parag & Donnelly (2020),
 * doi:10.1093/sysbio/syaa035, equations 4–5. Optional support sets use
 * relative likelihood, with no confidence or credible-interval calibration.
 * This is conditional maximum likelihood, not a Bayesian skyline analysis.
 */
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord,
  type AnalysisRecord } from '../analysis-result';
import { DATING_LIMITS, replayDatedTreeRecord, type DatedNode, type DatedTreeResult } from './strict-clock';
import { replayRootedDatingExperiment, ROOTED_DATING_METHOD, type RootedTemporalSource } from './phylogeny-temporal';
import type { TemporalDataset, TemporalResult } from './temporal-signal';

export const SKYLINE_METHOD = Object.freeze({
  id: 'conditional-coalescent-skyline', version: '1.0.0', implementation: 'typescript',
});
export const SKYLINE_SUPPORT_METHOD = Object.freeze({ ...SKYLINE_METHOD, version: '2.0.0' });
export const SKYLINE_LIMITS = Object.freeze({ eventsPerGroup: DATING_LIMITS.tips - 1,
  minimumSupportDeviance: .01, maximumSupportDeviance: 100 });
export interface SkylineOptions {
  eventsPerGroup: number;
  /** Opt-in conditional support; omission preserves the original point-only experiment. */
  supportDeviance?: number;
}
export interface SkylineGroupSupport {
  lowerScaleYears: number | null;
  upperScaleYears: number | null;
  status: 'available' | 'zero-exposure' | 'numeric-range';
}
export interface SkylineLikelihoodSupport {
  kind: 'relative-likelihood';
  devianceCutoff: number;
  minimumRelativeLikelihood: number;
  conditioning: 'fixed-dated-genealogy-and-grouping';
  scope: 'individual-group';
  calibrated: false;
  unavailableGroups: number;
}
export interface SkylineEvent {
  /** Years before the latest fitted sample date; calendar date is retained separately. */
  time: number;
  date: number;
  intervalStartTime: number;
  /** Integrated lineage-pair exposure from the preceding event to this event. */
  lineagePairYears: number;
  sampleNodeIds: string[];
  coalescentNodeIds: string[];
  lineagesBeforeSamples: number;
  lineagesAfterSamples: number;
  lineagesAfterCoalescence: number;
}
export interface SkylineGroup {
  /** One-based display index, increasing backwards in time. */
  index: number;
  startTime: number;
  endTime: number;
  recentDate: number;
  olderDate: number;
  lineagePairYears: number;
  coalescentEvents: number;
  populationScaleYears: number | null;
  status: 'estimated' | 'zero-exposure' | 'numeric-range';
  coalescentNodeIds: string[];
  likelihoodSupport?: SkylineGroupSupport;
}
export interface SkylineResult {
  options: SkylineOptions;
  model: 'haploid-kingman';
  scale: 'Ne-times-generation-time';
  units: 'years';
  latestSampleDate: number;
  rootDate: number;
  tipCount: number;
  coalescentEvents: number;
  totalLineagePairYears: number;
  tiedCoalescentDates: number;
  zeroExposureGroups: number;
  groups: SkylineGroup[];
  events: SkylineEvent[];
  uncertainty: 'not-estimated' | 'conditional-likelihood-support';
  likelihoodSupport?: SkylineLikelihoodSupport;
  coalescentModelValidated: false;
  warnings: string[];
}
export interface SkylineExperiment {
  parentRecord: AnalysisRecord;
  dataset: TemporalDataset;
  dating: DatedTreeResult;
  temporal: null | { result: TemporalResult; record: AnalysisRecord; rootedSource: RootedTemporalSource };
  result: SkylineResult;
  record: AnalysisRecord;
}
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const active = (signal?: AbortSignal): void => {
  if (signal?.aborted) throw new DOMException('Coalescent skyline cancelled.', 'AbortError');
};

export function resolveSkylineOptions(value: unknown = {}): SkylineOptions {
  if (!object(value) || Object.keys(value).some(key => key !== 'eventsPerGroup' && key !== 'supportDeviance')) throw new Error('Unsupported skyline options.');
  const eventsPerGroup = value.eventsPerGroup === undefined ? 1 : value.eventsPerGroup;
  if (!Number.isSafeInteger(eventsPerGroup) || Number(eventsPerGroup) < 1 || Number(eventsPerGroup) > SKYLINE_LIMITS.eventsPerGroup) {
    throw new Error('Skyline eventsPerGroup must be an integer from 1 to 127.');
  }
  const supportDeviance = value.supportDeviance;
  if (supportDeviance !== undefined && (typeof supportDeviance !== 'number' || !Number.isFinite(supportDeviance) ||
    supportDeviance < SKYLINE_LIMITS.minimumSupportDeviance || supportDeviance > SKYLINE_LIMITS.maximumSupportDeviance)) {
    throw new Error('Skyline supportDeviance must be a finite number from 0.01 to 100.');
  }
  return { eventsPerGroup: Number(eventsPerGroup), ...(supportDeviance === undefined ? {} : { supportDeviance }) };
}

/** Solve both branches of 2m[log(theta/thetaHat) + thetaHat/theta - 1] = D.
 * The log ratio makes the solve independent of calendar units and exposure;
 * expm1 retains precision near the maximum. These are individual conditional
 * likelihood sets, not a chi-square calibration or a simultaneous band.
 */
function groupSupport(scale: number | null, exposure: number, count: number, cutoff: number): SkylineGroupSupport {
  if (scale === null) return { lowerScaleYears: null, upperScaleYears: null,
    status: exposure === 0 ? 'zero-exposure' : 'numeric-range' };
  if (Math.abs(exposure / scale - count) > count * 1e-12) {
    return { lowerScaleYears: null, upperScaleYears: null, status: 'numeric-range' };
  }
  const target = cutoff / (2 * count);
  const loss = (logRatio: number): number => logRatio + Math.expm1(-logRatio);
  const endpoint = (direction: -1 | 1): number | null => {
    let near = 0, far = direction as number;
    while (loss(far) < target) far *= 2;
    for (let iteration = 0; iteration < 80; iteration++) {
      const middle = near + (far - near) / 2;
      if (middle === near || middle === far) break;
      if (loss(middle) < target) near = middle;
      else far = middle;
    }
    const value = scale * Math.exp(near + (far - near) / 2);
    if (!Number.isFinite(value) || value <= 0 || !(direction < 0 ? value < scale : value > scale)) return null;
    // Subnormal rounding can leave a finite endpoint far from the requested
    // likelihood threshold. Availability also requires the stated precision.
    const residual = Math.abs(2 * count * loss(Math.log(value / scale)) - cutoff);
    return residual <= Math.max(1e-10, cutoff * 1e-10) ? value : null;
  };
  const lowerScaleYears = endpoint(-1), upperScaleYears = endpoint(1);
  return { lowerScaleYears, upperScaleYears,
    status: lowerScaleYears === null || upperScaleYears === null ? 'numeric-range' : 'available' };
}

function genealogy(dating: DatedTreeResult): {
  nodes: DatedNode[]; root: DatedNode; tips: DatedNode[]; children: Map<string, DatedNode[]>; depths: Map<string, number>;
} {
  if (!object(dating) || dating.status !== 'fitted' || !object(dating.certificate) || dating.certificate.converged !== true ||
    !Number.isFinite(dating.rootDate) || !Array.isArray(dating.nodes) || dating.nodes.length < 3 || dating.nodes.length > DATING_LIMITS.nodes) {
    throw new Error('Skyline requires a certified fitted dated tree with 2–128 tips. No unresolved or rate-boundary chronology is used.');
  }
  const nodes = dating.nodes, byId = new Map<string, DatedNode>(), children = new Map<string, DatedNode[]>();
  for (const node of nodes) {
    if (!object(node) || typeof node.id !== 'string' || !node.id || node.id.length > 256 || /[\u0000-\u001f\u007f-\u009f]/.test(node.id) ||
      !(node.parentId === null || typeof node.parentId === 'string') || typeof node.isTip !== 'boolean' || !Number.isFinite(node.date) || byId.has(node.id)) {
      throw new Error('Dated nodes need unique bounded IDs, parent IDs, tip flags and finite calendar dates.');
    }
    byId.set(node.id, node); children.set(node.id, []);
  }
  const roots = nodes.filter(node => node.parentId === null);
  if (roots.length !== 1 || roots[0].date !== dating.rootDate) throw new Error('Dated genealogy needs one root with the recorded root date.');
  for (const node of nodes) if (node.parentId !== null) {
    const parent = byId.get(node.parentId);
    if (!parent || parent === node || parent.date > node.date) throw new Error('Dated genealogy has a missing parent, cycle or reversed chronology.');
    children.get(parent.id)!.push(node);
  }
  const tips = nodes.filter(node => node.isTip);
  if (tips.length < 2 || tips.length > DATING_LIMITS.tips) throw new Error('Skyline requires 2–128 sampled tips.');
  for (const node of nodes) {
    const descendants = children.get(node.id)!;
    if (node.isTip ? descendants.length !== 0 : descendants.length !== 2) {
      throw new Error('Skyline requires a fully bifurcating genealogy. Polytomies, unary nodes and sampled ancestors are not resolved into invented coalescent events.');
    }
    descendants.sort((a, b) => compare(a.id, b.id));
  }
  const depths = new Map<string, number>();
  const visit = (node: DatedNode, depth: number): void => {
    if (depths.has(node.id)) throw new Error('Dated genealogy contains a cycle.');
    depths.set(node.id, depth);
    for (const child of children.get(node.id)!) visit(child, depth + 1);
  };
  visit(roots[0], 0);
  if (depths.size !== nodes.length) throw new Error('Dated genealogy contains disconnected nodes or a cycle.');
  return { nodes, root: roots[0], tips, children, depths };
}

/**
 * Times are consumed backwards. All samples at a date join before its internal
 * nodes; same-date internal nodes are consumed descendants first. Keeping tied
 * coalescences in one group avoids inventing time or an arbitrary zero-width
 * demographic step. Event grouping is explicit, not optimized from the data.
 */
export function analyzeCoalescentSkyline(dating: DatedTreeResult, settings: unknown = {}): SkylineResult {
  const options = resolveSkylineOptions(settings), tree = genealogy(dating);
  const latestSampleDate = Math.max(...tree.tips.map(node => node.date));
  const buckets = new Map<number, DatedNode[]>();
  for (const node of tree.nodes) buckets.set(node.date, [...buckets.get(node.date) ?? [], node]);
  const dates = [...buckets.keys()].sort((a, b) => b - a), lineages = new Set<string>();
  const events: SkylineEvent[] = [], groups: SkylineGroup[] = [];
  let previousDate = latestSampleDate, groupDate = latestSampleDate, groupExposure = 0, totalLineagePairYears = 0;
  let pendingIds: string[] = [], coalescentEvents = 0, tiedCoalescentDates = 0;
  for (const date of dates) {
    const k = lineages.size, exposure = k < 2 ? 0 : k * (k - 1) / 2 * (previousDate - date);
    if (!Number.isFinite(exposure) || exposure < 0) throw new Error('Calendar chronology exceeds finite skyline exposure precision.');
    groupExposure += exposure; totalLineagePairYears += exposure;
    if (!Number.isFinite(groupExposure) || !Number.isFinite(totalLineagePairYears)) throw new Error('Skyline exposure exceeds finite numeric precision.');
    const bucket = buckets.get(date)!, samples = bucket.filter(node => node.isTip).sort((a, b) => compare(a.id, b.id));
    const coalescences = bucket.filter(node => !node.isTip).sort((a, b) => tree.depths.get(b.id)! - tree.depths.get(a.id)! || compare(a.id, b.id));
    for (const sample of samples) lineages.add(sample.id);
    const afterSamples = lineages.size;
    for (const node of coalescences) {
      const children = tree.children.get(node.id)!;
      if (children.some(child => !lineages.has(child.id))) throw new Error('Coalescent event has descendants that are not active sampled lineages.');
      for (const child of children) lineages.delete(child.id);
      lineages.add(node.id);
    }
    const ids = coalescences.map(node => node.id);
    coalescentEvents += ids.length; pendingIds.push(...ids);
    if (ids.length > 1) tiedCoalescentDates++;
    events.push({ time: latestSampleDate - date, date, intervalStartTime: latestSampleDate - previousDate,
      lineagePairYears: exposure, sampleNodeIds: samples.map(node => node.id), coalescentNodeIds: ids,
      lineagesBeforeSamples: k, lineagesAfterSamples: afterSamples, lineagesAfterCoalescence: lineages.size });
    // The final group may contain fewer events. Ties are never split to hit a requested size.
    if (pendingIds.length >= options.eventsPerGroup || date === tree.root.date && pendingIds.length) {
      const candidate = groupExposure / pendingIds.length;
      const scale = candidate > 0 && Number.isFinite(candidate) ? candidate : null;
      groups.push({ index: groups.length + 1, startTime: latestSampleDate - groupDate, endTime: latestSampleDate - date,
        recentDate: groupDate, olderDate: date, lineagePairYears: groupExposure, coalescentEvents: pendingIds.length,
        populationScaleYears: scale, status: scale !== null ? 'estimated' : groupExposure === 0 ? 'zero-exposure' : 'numeric-range',
        coalescentNodeIds: pendingIds,
        ...(options.supportDeviance === undefined ? {} : {
          likelihoodSupport: groupSupport(scale, groupExposure, pendingIds.length, options.supportDeviance) }) });
      groupDate = date; groupExposure = 0; pendingIds = [];
    }
    previousDate = date;
  }
  if (lineages.size !== 1 || !lineages.has(tree.root.id) || coalescentEvents !== tree.tips.length - 1 || pendingIds.length) {
    throw new Error('Skyline lineage conservation failed: every sampled lineage must terminate in the single recorded root.');
  }
  const zeroExposureGroups = groups.filter(group => group.status === 'zero-exposure').length;
  const warnings = [
    'Conditional haploid Kingman coalescent estimate: the reported calendar-year scale is Ne × generation-time, not population counts, cases, infections or a reproduction number.',
    'Assumes a neutral, unstructured, nonrecombining genealogy with exchangeable sampled lineages. Sampling times are conditioned on; preferential sampling and phage population structure are not modeled.',
    'The supplied strict-clock topology, root and fitted node dates are fixed. Clock adequacy, tree/root/date uncertainty and coalescent-model adequacy are not inferred or validated.',
    'No confidence or credible intervals are estimated. Event-count groups are user selected; this is not a Bayesian skyline or automatic demographic model selection.',
    'A group scale is the sum of choose(active lineages, 2) × elapsed calendar years divided by its coalescent-event count. Sampling events change lineage counts but never become coalescences.',
    ...dating.warnings.map(warning => `Parent clock fit: ${warning}`),
  ];
  if (tiedCoalescentDates) warnings.push('Equal fitted coalescent dates are retained as unresolved time ties and kept in one group, which can exceed the requested event count. No event ordering time or biological simultaneity is inferred.');
  if (events.some(event => event.sampleNodeIds.length && event.coalescentNodeIds.length)) warnings.push('At a date shared by samples and coalescences, samples enter first and tied ancestors are consumed descendants first. Their within-date order has zero elapsed exposure.');
  if (dating.intervalTips) warnings.push('Interval-dated tips use their parent clock fit dates, not newly chosen midpoints. Date uncertainty is not propagated into this skyline.');
  if (zeroExposureGroups) warnings.push('Groups with zero lineage-pair exposure have no positive finite maximum-likelihood scale; their estimates are unavailable, never clamped to zero or one.');
  if (groups.some(group => group.status === 'numeric-range')) warnings.push('A positive group scale is outside finite numeric precision and remains unavailable; it is not reported as zero.');
  const likelihoodSupport: SkylineLikelihoodSupport | undefined = options.supportDeviance === undefined ? undefined : {
    kind: 'relative-likelihood', devianceCutoff: options.supportDeviance,
    minimumRelativeLikelihood: Math.exp(-options.supportDeviance / 2), conditioning: 'fixed-dated-genealogy-and-grouping',
    scope: 'individual-group', calibrated: false,
    unavailableGroups: groups.filter(group => group.likelihoodSupport?.status !== 'available').length,
  };
  if (likelihoodSupport) {
    warnings.push('Each conditional support set contains scales with likelihood at least exp(-supportDeviance/2) times that group\'s maximum, with the dated genealogy and event grouping held fixed. These individual-group sets are not calibrated confidence or credible intervals and do not form a simultaneous band.');
    if (groups.some(group => group.likelihoodSupport?.status === 'numeric-range')) warnings.push('Support endpoints outside positive finite numeric precision remain unavailable. A missing endpoint does not imply an unbounded biological scale.');
  }
  return { options, model: 'haploid-kingman', scale: 'Ne-times-generation-time', units: 'years', latestSampleDate,
    rootDate: tree.root.date, tipCount: tree.tips.length, coalescentEvents, totalLineagePairYears,
    tiedCoalescentDates, zeroExposureGroups, groups, events,
    uncertainty: likelihoodSupport ? 'conditional-likelihood-support' : 'not-estimated',
    ...(likelihoodSupport ? { likelihoodSupport } : {}), coalescentModelValidated: false, warnings };
}

/** Parent replay, not imported fitted dates, establishes the complete numerical input. */
export async function createSkylineExperiment(content: string, settings: unknown = {}, signal?: AbortSignal,
  progress: (phase: string) => void = () => {}): Promise<SkylineExperiment> {
  active(signal);
  const options = resolveSkylineOptions(settings);
  const report = (phase: string): void => { active(signal); progress(phase); active(signal); };
  report('Verifying the complete dated-tree parent');
  const saved = await parseAnalysisRecord(content.replace(/^\uFEFF/, ''));
  active(signal);
  let parentRecord: AnalysisRecord, dataset: TemporalDataset, dating: DatedTreeResult;
  let temporal: SkylineExperiment['temporal'] = null;
  if (saved.method.id === 'fixed-root-strict-clock-dating') {
    const parent = await replayDatedTreeRecord(serializeAnalysisRecord(saved));
    parentRecord = parent.datingRecord; dataset = parent.dataset; dating = parent.dating;
  } else if (saved.method.id === ROOTED_DATING_METHOD.id) {
    const parent = await replayRootedDatingExperiment(serializeAnalysisRecord(saved), signal, report);
    parentRecord = parent.datingRecord; dataset = parent.dataset; dating = parent.dating;
    temporal = { result: parent.result, record: parent.record, rootedSource: parent.rootedSource };
  } else throw new Error('Skyline requires a verified standalone or alignment-backed strict-clock dating experiment.');
  if (serializeAnalysisRecord(parentRecord) !== serializeAnalysisRecord(saved)) {
    throw new Error('Dated-tree parent differs from its fully recomputed method contract, including unsupported fields.');
  }
  report('Accumulating serial-sampling lineage exposure and coalescent groups');
  const result = analyzeCoalescentSkyline(dating, options);
  if (dataset.source.kind === 'demo') result.warnings.unshift('Synthetic demonstration parent: this skyline is not empirical population-history evidence.');
  const context = { label: 'Conditional coalescent scale Ne × generation-time in calendar years', units: 'records' as const,
    value: analysisJson(result), coverage: { available: result.groups.filter(group => group.status === 'estimated').length,
      total: result.groups.length, unit: 'records' as const }, limitations: result.warnings };
  const record = await createAnalysisRecord({ method: options.supportDeviance === undefined ? SKYLINE_METHOD : SKYLINE_SUPPORT_METHOD,
    inputs: [{ id: 'datingExperiment', accession: null, source: dataset.source.kind,
      description: 'Complete numerically replayed strict-clock parent, including its original topology, branch observations and collection-date evidence',
      data: analysisJson(parentRecord) }], parameters: analysisJson(options) as AnalysisRecord['parameters'], seed: null,
    references: [...parentRecord.references,
      { id: 'classic-skyline', version: 'Pybus-Rambaut-Harvey-2000', description: 'https://doi.org/10.1093/genetics/155.3.1429: fixed-genealogy skyline method family.' },
      { id: 'serial-sample-skyline-likelihood', version: 'Drummond-et-al-2005-equation-3', description: 'https://doi.org/10.1093/molbev/msi103: serial-sampling coalescent likelihood. Only conditional group maximum likelihood is implemented; no Bayesian inference.' },
      ...(options.supportDeviance === undefined ? [] : [{ id: 'conditional-skyline-group-likelihood',
        version: 'Parag-Donnelly-2020-equations-4-5', description: 'https://doi.org/10.1093/sysbio/syaa035: fixed-genealogy group log likelihood and exposure/event maximum. Relative-likelihood support is computed without confidence or credible-interval calibration.' }])],
    fields: { skyline: dataset.source.kind === 'demo' ? { ...context, kind: 'demo', assumptions: [
      'Fixed fitted bifurcating genealogy; haploid Kingman coalescent; exact recorded event grouping; calendar-year lineage exposure.' ] } :
      { ...context, kind: 'fitted-estimate', fit: { dataInput: 'datingExperiment',
        objective: 'Maximize conditional group log likelihood constant - m × log(theta) - lineagePairYears/theta; theta = Ne × generation-time in years.',
        uncertainty: { kind: 'not-estimated' } } } } });
  active(signal);
  return { parentRecord, dataset, dating, temporal, result, record };
}

export async function replaySkylineExperiment(content: string, signal?: AbortSignal,
  progress: (phase: string) => void = () => {}): Promise<SkylineExperiment> {
  active(signal);
  const saved = await parseAnalysisRecord(content.replace(/^\uFEFF/, ''), { methodId: SKYLINE_METHOD.id });
  active(signal);
  const supported = saved.method.version === SKYLINE_SUPPORT_METHOD.version;
  if (!supported && saved.method.version !== SKYLINE_METHOD.version) throw new Error('Unsupported skyline method version.');
  if (saved.inputs.length !== 1 || saved.inputs[0].id !== 'datingExperiment' || saved.seed !== null ||
    Object.keys(saved.parameters).sort().join('|') !== (supported ? 'eventsPerGroup|supportDeviance' : 'eventsPerGroup')) {
    throw new Error('Skyline replay requires its complete dating parent and explicit event-count grouping and support settings for its method version.');
  }
  const experiment = await createSkylineExperiment(serializeAnalysisRecord(saved.inputs[0].data as unknown as AnalysisRecord), saved.parameters, signal, progress);
  if (experiment.record.cacheKey !== saved.cacheKey || experiment.record.resultId !== saved.resultId ||
    serializeAnalysisRecord(experiment.record) !== serializeAnalysisRecord(saved)) {
    throw new Error('Recomputed dated-tree skyline differs from the saved inputs, result or method contract.');
  }
  return experiment;
}

/** Projection of a verified experiment; callers must replay imported records before export. */
export function exportSkylineTsv(record: AnalysisRecord): string {
  if (record.method.id !== SKYLINE_METHOD.id || record.method.version !== SKYLINE_METHOD.version && record.method.version !== SKYLINE_SUPPORT_METHOD.version ||
    record.inputs.length !== 1 || record.inputs[0].id !== 'datingExperiment' || record.seed !== null ||
    !object(record.fields.skyline?.value)) throw new Error('A complete skyline experiment is required for TSV export.');
  const result = record.fields.skyline.value as unknown as SkylineResult;
  const parent = record.inputs[0].data as unknown as AnalysisRecord;
  if (!object(parent) || !object(parent.fields) || !object(parent.fields.dating) || !object(parent.fields.dating.value)) {
    throw new Error('Skyline export requires its full strict-clock parent.');
  }
  const computed = analyzeCoalescentSkyline(parent.fields.dating.value as unknown as DatedTreeResult, record.parameters);
  if (record.method.version !== (computed.likelihoodSupport ? SKYLINE_SUPPORT_METHOD.version : SKYLINE_METHOD.version)) {
    throw new Error('Skyline support settings do not match the recorded method version.');
  }
  if (record.inputs[0].source === 'demo') computed.warnings.unshift('Synthetic demonstration parent: this skyline is not empirical population-history evidence.');
  if (JSON.stringify(analysisJson(computed)) !== JSON.stringify(analysisJson(result))) throw new Error('Skyline TSV values differ from the recorded chronology and event grouping.');
  const clean = (value: string): string => value.replace(/[\t\r\n]/g, ' ');
  const headers = ['group', 'start_years_before_latest_sample', 'end_years_before_latest_sample', 'recent_calendar_year',
    'older_calendar_year', 'lineage_pair_years', 'coalescent_events', 'Ne_times_generation_time_years', 'status', 'coalescent_node_ids',
    'dating_result_id', 'skyline_result_id', ...(result.likelihoodSupport ? ['requested_events_per_group', 'support_deviance',
      'minimum_relative_likelihood', 'support_lower_Ne_times_generation_time_years', 'support_upper_Ne_times_generation_time_years',
      'support_status', 'support_conditioning', 'support_scope', 'support_calibrated'] : [])];
  return [headers.join('\t'), ...result.groups.map(group => [group.index, group.startTime, group.endTime, group.recentDate,
    group.olderDate, group.lineagePairYears, group.coalescentEvents, group.populationScaleYears ?? '', group.status,
    clean(JSON.stringify(group.coalescentNodeIds)), parent.resultId, record.resultId,
    ...(result.likelihoodSupport ? [result.options.eventsPerGroup, result.likelihoodSupport.devianceCutoff,
      result.likelihoodSupport.minimumRelativeLikelihood, group.likelihoodSupport?.lowerScaleYears ?? '',
      group.likelihoodSupport?.upperScaleYears ?? '', group.likelihoodSupport?.status,
      result.likelihoodSupport.conditioning, result.likelihoodSupport.scope, result.likelihoodSupport.calibrated] : [])].join('\t'))].join('\n') + '\n';
}
