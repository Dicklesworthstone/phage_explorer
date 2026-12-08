/** Controlled free-phage adsorption: independent Poisson plates, fixed measured
 * host density, and separate host-independent infectious-phage loss. These
 * conditional assay estimates are not receptor affinity or host-range claims.
 */
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord,
  type AnalysisField, type AnalysisRecord } from '../analysis-result';
import { deterministicExp as exp, deterministicExpm1 as expm1, deterministicLog as log } from './deterministic-math';

export const ADSORPTION_METHOD_V1 = { id: 'controlled-adsorption', version: '1',
  implementation: 'Independent Poisson plate exposures; constant measured host density; host-free controls; nonnegative mass-action adsorption plus shared background loss; analytic per-run concentration profiling; scaled convex score roots and profile-likelihood support; deterministic IEEE arithmetic' } as const;
export const ADSORPTION_METHOD = { id: 'controlled-adsorption', version: '2',
  implementation: 'Independent Poisson plate exposures; constant measured host density; host-free controls; nonnegative mass-action adsorption plus shared background loss; analytic per-run concentration profiling; scaled convex score roots with relative Newton-step convergence; bounded profile-likelihood support; deterministic IEEE arithmetic' } as const;
export function adsorptionMethod(version: string): typeof ADSORPTION_METHOD | typeof ADSORPTION_METHOD_V1 {
  if (version === '1') return ADSORPTION_METHOD_V1;
  if (version === '2') return ADSORPTION_METHOD;
  throw new Error('Unsupported controlled-adsorption method version.');
}
export const ADSORPTION_LIMITS = { bytes: 1_000_000, runs: 16, rows: 2048, count: 1_000_000,
  minutes: 1_000_000, minTimeSeparation: 1e-9, hostCellsPerMl: 1e12, minPositiveHostCellsPerMl: 1e-12,
  evaluations: 60_000, maxScaledRate: 1e12 } as const;
export interface AdsorptionPlate { timeMin: number; count: number; dilution: number; volumeMl: number }
export interface AdsorptionInput {
  format: 'phage-explorer-adsorption-input'; version: 1; measurement: 'separated-free-phage-plaque-counts';
  constantHostDensityDeclared: true; preReplicationDeclared: true; independentPlatesDeclared: true;
  title: string;
  provenance: { kind: 'user-supplied' | 'synthetic'; source: string; reference: string | null; license: string };
  preparation: { phageId: string; accession: string | null; batchId: string };
  conditions: { hostId: string; assayHost: string; temperatureC: number; pH: number | null; buffer: string;
    separationMethod: string; densityMethod: string; description: string };
  runs: Array<{ id: string; hostCellsPerMl: number; csv: string }>;
  options: { supportDeviance: number };
}
export interface AdsorptionMeasurement extends AdsorptionPlate { runId: string; hostCellsPerMl: number }
export interface AdsorptionSupport {
  lower: number | null; upper: number | null;
  lowerStatus: 'crossed' | 'zero-boundary' | 'unresolved';
  upperStatus: 'crossed' | 'numerical-limit' | 'unresolved';
}
export interface AdsorptionFit {
  status: 'estimated' | 'boundary' | 'unidentifiable' | 'unbounded-rate' | 'numerical-limit'; reason: string;
  adsorptionRateMlPerCellMin: number | null; backgroundLossPerMin: number | null; deviance: number | null;
  totalPlaques: number; observations: number; residualDegreesOfFreedom: number | null;
  support: { deviance: number; adsorptionRate: AdsorptionSupport; backgroundLoss: AdsorptionSupport; interpretation: string };
  identifiability: { rank: number; informativeRuns: number; controlRuns: number;
    scaledHessian: [number, number, number] | null; scaledGradient: [number, number] | null;
    projectedGradientMax: number | null; conditionNumber: number | null };
  search: { evaluations: number; budget: number; timeScaleMin: number; hostDensityScale: number;
    maxScaledRate: number; method: 'scaled-convex-profile-score-roots' };
  runs: Array<{ id: string; hostCellsPerMl: number; referenceTimeMin: number; totalPlaques: number;
    informative: boolean; referencePFUPerMl: number | null; effectiveLossPerMin: number | null }>;
  fitted: Array<AdsorptionMeasurement & { expectedCount: number | null; predictedPFUPerMl: number | null;
    devianceResidual: number | null }>;
  profile: Array<{ parameter: 'backgroundLossPerMin' | 'adsorptionRateMlPerCellMin'; value: number;
    deltaDeviance: number; nuisanceRate: number }>;
  warnings: string[];
}
const HEADER = 'time_min,plaque_count,dilution_fraction,volume_ml';
const decimal = /^[+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
function keys(value: unknown, names: string[], label: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))
    || Object.keys(value).sort().join('|') !== [...names].sort().join('|')) throw new Error(label + ' has missing or unsupported fields.');
}
function number(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new Error(label + ' must be finite and between ' + min + ' and ' + max + '.');
  return value;
}
function text(value: unknown, label: string, max = 2000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f-\u009f]/.test(value)) throw new Error(label + ' requires nonempty plain text.');
  return value.trim();
}
function bounded(value: unknown): string {
  if (typeof value !== 'string' || !value.length || value.length > ADSORPTION_LIMITS.bytes
    || new TextEncoder().encode(value).length > ADSORPTION_LIMITS.bytes) throw new Error('Adsorption input must be nonempty and at most 1,000,000 UTF-8 bytes.');
  return value.replace(/^\uFEFF/, '');
}
function sum(values: readonly number[]): number {
  let total = 0, correction = 0;
  for (const value of values) { const adjusted = value - correction, next = total + adjusted; correction = (next - total) - adjusted; total = next; }
  return total;
}
export function parseAdsorptionCSV(content: string): AdsorptionPlate[] {
  const lines = bounded(content).split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean);
  const delimiter = lines[0]?.includes('\t') ? '\t' : ',';
  if (lines[0]?.split(delimiter).map(cell => cell.trim()).join(',') !== HEADER) throw new Error('Expected ' + HEADER + '. Supply exact integer free-phage plaque counts, dilution fractions and mL volumes.');
  if (lines.length < 2 || lines.length > ADSORPTION_LIMITS.rows + 1) throw new Error('Provide 1–2048 independent plates per run, and at most 2048 total.');
  const rows = lines.slice(1).map((line, index) => {
    const cells = line.split(delimiter).map(cell => cell.trim());
    if (cells.length !== 4 || cells.some(cell => !decimal.test(cell))) throw new Error('Line ' + (index + 2) + ': four explicit nonnegative numeric cells required; bounds, TNTC and blanks are unsupported.');
    const [timeMin, count, dilution, volumeMl] = cells.map(Number);
    number(timeMin, 0, ADSORPTION_LIMITS.minutes, 'Time in minutes'); number(count, 0, ADSORPTION_LIMITS.count, 'Exact plaque count');
    if (!Number.isSafeInteger(count)) throw new Error('Plaque counts must be exact nonnegative integers.');
    number(dilution, 1e-12, 1, 'Dilution fraction, not reciprocal dilution'); number(volumeMl, 1e-6, 10, 'Plated volume in mL');
    return { timeMin, count, dilution, volumeMl };
  }).sort((a, b) => a.timeMin - b.timeMin || a.dilution - b.dilution || a.volumeMl - b.volumeMl || a.count - b.count);
  for (let i = 1; i < rows.length; i++) {
    const gap = rows[i].timeMin - rows[i - 1].timeMin;
    if (gap > 0 && gap < ADSORPTION_LIMITS.minTimeSeparation) throw new Error('Distinct sampling times must be separated by at least 1e-9 minute.');
  }
  return rows;
}
export function parseAdsorptionInput(content: string): AdsorptionInput {
  const value: unknown = JSON.parse(bounded(content));
  keys(value, ['format', 'version', 'measurement', 'constantHostDensityDeclared', 'preReplicationDeclared', 'independentPlatesDeclared',
    'title', 'provenance', 'preparation', 'conditions', 'runs', 'options'], 'Adsorption input');
  if (value.format !== 'phage-explorer-adsorption-input' || value.version !== 1 || value.measurement !== 'separated-free-phage-plaque-counts'
    || value.constantHostDensityDeclared !== true || value.preReplicationDeclared !== true || value.independentPlatesDeclared !== true) {
    throw new Error('Declare separated free-phage exact counts, independent plate aliquots, constant independently measured host density, and a pre-replication interval.');
  }
  keys(value.provenance, ['kind', 'source', 'reference', 'license'], 'Adsorption provenance');
  if (value.provenance.kind !== 'synthetic' && value.provenance.kind !== 'user-supplied') throw new Error('Explicit synthetic or user-supplied provenance is required.');
  keys(value.preparation, ['phageId', 'accession', 'batchId'], 'Phage preparation');
  keys(value.conditions, ['hostId', 'assayHost', 'temperatureC', 'pH', 'buffer', 'separationMethod', 'densityMethod', 'description'], 'Shared adsorption conditions');
  keys(value.options, ['supportDeviance'], 'Adsorption options');
  if (!Array.isArray(value.runs) || value.runs.length < 2 || value.runs.length > ADSORPTION_LIMITS.runs) throw new Error('Provide 2–16 runs including a host-free control and a positive host density.');
  let rows = 0;
  const runs = value.runs.map((run, i) => {
    keys(run, ['id', 'hostCellsPerMl', 'csv'], 'Adsorption run ' + (i + 1));
    const id = text(run.id, 'Run identifier', 80);
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(id)) throw new Error('Run identifiers use letters, digits, underscores, periods or hyphens.');
    if (typeof run.csv !== 'string') throw new Error('Embed each run’s exact original plate CSV.');
    rows += parseAdsorptionCSV(run.csv).length;
    const hostCellsPerMl = number(run.hostCellsPerMl, 0, ADSORPTION_LIMITS.hostCellsPerMl, 'Independent host density in cells/mL');
    if (hostCellsPerMl > 0 && hostCellsPerMl < ADSORPTION_LIMITS.minPositiveHostCellsPerMl) throw new Error('Positive host density must be at least 1e-12 cells/mL.');
    return { id, hostCellsPerMl, csv: run.csv };
  });
  if (rows > ADSORPTION_LIMITS.rows || new Set(runs.map(run => run.id)).size !== runs.length) throw new Error('At most 2048 total plates and unique run identifiers are required.');
  if (!runs.some(run => run.hostCellsPerMl === 0) || !runs.some(run => run.hostCellsPerMl > 0)) throw new Error('Separate background loss from adsorption using a host-free control and at least one positive host-density run.');
  return { format: value.format, version: value.version, measurement: value.measurement, constantHostDensityDeclared: true,
    preReplicationDeclared: true, independentPlatesDeclared: true, title: text(value.title, 'Assay title'),
    provenance: { kind: value.provenance.kind, source: text(value.provenance.source, 'Measurement source'),
      reference: value.provenance.reference === null ? null : text(value.provenance.reference, 'Measurement reference'), license: text(value.provenance.license, 'License or use restriction') },
    preparation: { phageId: text(value.preparation.phageId, 'Phage identifier'), accession: value.preparation.accession === null ? null : text(value.preparation.accession, 'Phage accession'), batchId: text(value.preparation.batchId, 'Preparation/batch identifier') },
    conditions: { hostId: text(value.conditions.hostId, 'Adsorbing host identity'), assayHost: text(value.conditions.assayHost, 'Plaque assay host'),
      temperatureC: number(value.conditions.temperatureC, 0, 100, 'Temperature in Celsius'), pH: value.conditions.pH === null ? null : number(value.conditions.pH, 0, 14, 'pH'),
      buffer: text(value.conditions.buffer, 'Shared buffer'), separationMethod: text(value.conditions.separationMethod, 'Free-phage separation method'),
      densityMethod: text(value.conditions.densityMethod, 'Independent host-density measurement method'), description: text(value.conditions.description, 'Assay conditions and pre-replication rationale') },
    runs, options: { supportDeviance: number(value.options.supportDeviance, .01, 100, 'Likelihood support deviance cutoff') } };
}
export function adsorptionMeasurements(input: AdsorptionInput): AdsorptionMeasurement[] {
  return [...input.runs].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    .flatMap(run => parseAdsorptionCSV(run.csv).map(row => ({ runId: run.id, hostCellsPerMl: run.hostCellsPerMl, ...row })));
}
interface PreparedRun {
  id: string; hostCellsPerMl: number; b: number; referenceTimeMin: number; rows: AdsorptionPlate[];
  tau: number[]; logExposures: number[]; exposureScale: number; total: number; observedMean: number; informative: boolean;
}
interface Evaluation { x: number; y: number; deviance: number; gradient: [number, number]; hessian: [number, number, number] }
class NumericalLimit extends Error {}

export function fitAdsorption(supplied: AdsorptionInput, version: string = ADSORPTION_METHOD.version): AdsorptionFit {
  const legacy = adsorptionMethod(version).version === '1';
  const input = parseAdsorptionInput(JSON.stringify(supplied)), measured = adsorptionMeasurements(input);
  const preliminary = [...input.runs].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).map(run => {
    const rows = parseAdsorptionCSV(run.csv), referenceTimeMin = rows[0].timeMin, total = sum(rows.map(row => row.count));
    return { ...run, rows, referenceTimeMin, total, span: rows[rows.length - 1].timeMin - referenceTimeMin };
  });
  const informative = preliminary.filter(run => run.total > 0 && run.span > 0);
  const timeScale = informative.length ? Math.max(...informative.map(run => run.span)) : 1;
  const densityScale = Math.max(...(informative.some(run => run.hostCellsPerMl > 0) ? informative : input.runs).map(run => run.hostCellsPerMl));
  const runs: PreparedRun[] = preliminary.map(run => {
    const tau = run.rows.map(row => (row.timeMin - run.referenceTimeMin) / timeScale), exposures = run.rows.map(row => row.dilution * row.volumeMl);
    const exposureScale = Math.max(...exposures);
    return { id: run.id, hostCellsPerMl: run.hostCellsPerMl, b: run.hostCellsPerMl / densityScale,
      referenceTimeMin: run.referenceTimeMin, rows: run.rows, total: run.total, tau, exposureScale,
      logExposures: exposures.map(exposure => log(exposure / exposureScale)),
      observedMean: run.total ? sum(run.rows.map((row, i) => row.count * tau[i])) / run.total : 0,
      informative: run.total > 0 && run.span > 0 };
  });
  let evaluations = 0;
  const warnings = [
    'Conditional on fixed independently measured host density, no progeny release or bacterial growth during the supplied interval, and an effective irreversible mass-action loss of free infectious phage.',
    'Host-free controls estimate shared background loss only when preparation, buffer, temperature, handling and plaque assay conditions match the host-containing runs. Host-specific non-adsorptive loss is not separable by this model.',
    'Exact counts are modeled as independent Poisson aliquots with known dilution and volume. Biological run heterogeneity, dilution error, overdispersion, host-density uncertainty and censored/confluent counts are not modeled.',
    'Likelihood support uses the supplied deviance cutoff, not a calibrated confidence percentage. These assays do not establish receptor affinity, productive infection, host range or therapeutic effect.',
    'Each run has a separately profiled free-phage concentration at its earliest sampled time. No common inoculum or unsupported time-zero extrapolation is imposed.',
  ];
  const unresolved = (): AdsorptionSupport => ({ lower: null, upper: null, lowerStatus: 'unresolved', upperStatus: 'unresolved' });
  const base: AdsorptionFit = {
    status: 'unidentifiable', reason: '', adsorptionRateMlPerCellMin: null, backgroundLossPerMin: null, deviance: null,
    totalPlaques: sum(runs.map(run => run.total)), observations: measured.length, residualDegreesOfFreedom: null,
    support: { deviance: input.options.supportDeviance, adsorptionRate: unresolved(), backgroundLoss: unresolved(),
      interpretation: 'Profile likelihood support after reoptimizing the other nonnegative rate and every run concentration; cutoff is not a confidence level.' },
    identifiability: { rank: 0, informativeRuns: informative.length, controlRuns: runs.filter(run => !run.hostCellsPerMl).length,
      scaledHessian: null, scaledGradient: null, projectedGradientMax: null, conditionNumber: null },
    search: { evaluations: 0, budget: ADSORPTION_LIMITS.evaluations, timeScaleMin: informative.length ? timeScale : 0,
      hostDensityScale: densityScale, maxScaledRate: ADSORPTION_LIMITS.maxScaledRate, method: 'scaled-convex-profile-score-roots' },
    runs: runs.map(run => ({ id: run.id, hostCellsPerMl: run.hostCellsPerMl, referenceTimeMin: run.referenceTimeMin,
      totalPlaques: run.total, informative: run.informative, referencePFUPerMl: null, effectiveLossPerMin: null })),
    fitted: measured.map(row => ({ ...row, expectedCount: null, predictedPFUPerMl: null, devianceResidual: null })), profile: [], warnings,
  };
  const distinct = new Set(informative.map(run => run.hostCellsPerMl));
  base.identifiability.rank = Math.min(2, distinct.size);
  if (distinct.size < 2 || !informative.some(run => run.hostCellsPerMl === 0) || !informative.some(run => run.hostCellsPerMl > 0)) {
    base.reason = 'Separate rates require informative time variation and nonzero plaque totals in both a host-free control and a positive-density run. All-zero or single-time runs provide no profiled rate information.';
    return base;
  }
  // Along either nonnegative rate direction, positive counts after the earliest
  // time make the profile coercive. Without them the optimum is at infinity.
  if (!runs.some(run => run.total > 0 && run.observedMean > 0)
    || !runs.some(run => run.hostCellsPerMl > 0 && run.total > 0 && run.observedMean > 0)) {
    base.status = 'unbounded-rate'; base.reason = 'A rate can increase without a finite likelihood optimum because affected runs have positive counts only at their earliest sampling time. No finite joint rate is reported.';
    return base;
  }
  const runState = (run: PreparedRun, rate: number) => {
    const logits = run.tau.map((tau, i) => run.logExposures[i] - rate * tau), maximum = Math.max(...logits);
    const weights = logits.map(value => exp(value - maximum)), totalWeight = sum(weights), logZ = maximum + log(totalWeight);
    const probabilities = weights.map(weight => weight / totalWeight), mean = sum(probabilities.map((weight, i) => weight * run.tau[i]));
    const variance = sum(probabilities.map((weight, i) => weight * (run.tau[i] - mean) ** 2));
    return { logits, logZ, probabilities, mean, variance };
  };
  const devianceTerm = (count: number, expected: number, logExpected: number): number => {
    if (!count) return 2 * expected;
    const difference = logExpected - log(count);
    return Math.max(0, 2 * count * (expm1(difference) - difference));
  };
  const evaluate = (x: number, y: number): Evaluation => {
    if (++evaluations > ADSORPTION_LIMITS.evaluations) throw new Error('Adsorption fit exceeded the 60,000-evaluation budget; no partial evidence was accepted.');
    const gradientX: number[] = [], gradientY: number[] = [], hxx: number[] = [], hxy: number[] = [], hyy: number[] = [], deviances: number[] = [];
    for (const run of runs) {
      if (!run.total) continue;
      const state = runState(run, x + y * run.b), score = run.total * (run.observedMean - state.mean), information = run.total * state.variance;
      gradientX.push(score); gradientY.push(score * run.b); hxx.push(information); hxy.push(information * run.b); hyy.push(information * run.b * run.b);
      for (let i = 0; i < run.rows.length; i++) deviances.push(devianceTerm(run.rows[i].count, run.total * state.probabilities[i], log(run.total) + state.logits[i] - state.logZ));
    }
    return { x, y, deviance: sum(deviances), gradient: [sum(gradientX), sum(gradientY)], hessian: [sum(hxx), sum(hxy), sum(hyy)] };
  };
  const gradientTolerance = 1e-12 * Math.max(1, base.totalPlaques);
  /** Score is monotone for this convex conditional Poisson likelihood. Bracketed
   * Newton steps never extrapolate across a boundary or an unresolved root. */
  const root = (at: (value: number) => { result: Evaluation; gradient: number; curvature: number }, coordinate: 0 | 1): Evaluation => {
    let left = 0, low = at(left);
    if (low.gradient >= 0) return low.result;
    let right = 1, high = at(right);
    while (high.gradient < 0 && right < ADSORPTION_LIMITS.maxScaledRate) {
      left = right; low = high; right = Math.min(ADSORPTION_LIMITS.maxScaledRate, right * 2); high = at(right);
    }
    if (high.gradient < 0) throw new NumericalLimit('No score root within the declared numerical budget.');
    let current = Math.abs(low.gradient) < Math.abs(high.gradient) ? low : high;
    for (let iteration = 0; iteration < 100; iteration++) {
      const value = coordinate === 0 ? current.result.x : current.result.y;
      // A distant zero-count time can make both score and curvature tiny while
      // the Newton step remains large. An absolute score alone is not a fit.
      // Retain that historical v1 stopping rule only for exact legacy replay.
      const converged = legacy ? Math.abs(current.gradient) <= gradientTolerance
        : current.gradient === 0 || current.curvature > 0 && Math.abs(current.gradient / current.curvature) <= 2e-12 * Math.max(1, Math.abs(value));
      if (converged || right - left <= 2e-12 * Math.max(1, right)) return current.result;
      const proposed = current.curvature > 0 ? value - current.gradient / current.curvature : NaN;
      const next = Number.isFinite(proposed) && proposed > left && proposed < right ? proposed : left + (right - left) / 2;
      current = at(next);
      if (current.gradient < 0) { left = next; low = current; } else { right = next; high = current; }
    }
    throw new NumericalLimit('A scaled profile score did not converge within 100 iterations.');
  };
  const profiles: [Map<number, Evaluation>, Map<number, Evaluation>] = [new Map(), new Map()];
  const profile = (fixed: 0 | 1, value: number): Evaluation => {
    const cached = profiles[fixed].get(value); if (cached) return cached;
    const free = fixed === 0 ? 1 : 0;
    const result = root(v => {
      const result = fixed === 0 ? evaluate(value, v) : evaluate(v, value);
      return { result, gradient: result.gradient[free], curvature: result.hessian[free === 0 ? 0 : 2] };
    }, free);
    profiles[fixed].set(value, result); return result;
  };
  let best: Evaluation;
  try {
    best = root(x => {
      const result = profile(0, x), [a, b, c] = result.hessian;
      return { result, gradient: result.gradient[0], curvature: result.y > 0 && c > 0 ? Math.max(0, a - b * b / c) : a };
    }, 0);
  } catch (cause) {
    if (!(cause instanceof NumericalLimit)) throw cause;
    base.status = 'numerical-limit'; base.reason = cause.message + ' No finite rate estimate is asserted.'; base.search.evaluations = evaluations; return base;
  }
  const [a, b, c] = best.hessian, trace = a + c, determinant = Math.max(0, a * c - b * b);
  const largest = (trace + Math.sqrt((a - c) ** 2 + 4 * b * b)) / 2, smallest = largest ? determinant / largest : 0;
  const condition = smallest > 0 ? largest / smallest : null;
  base.identifiability = { ...base.identifiability, rank: smallest > largest * 1e-12 ? 2 : largest > 0 ? 1 : 0,
    scaledHessian: best.hessian, scaledGradient: best.gradient,
    projectedGradientMax: Math.max(Math.abs(best.x > 0 ? best.gradient[0] : Math.min(0, best.gradient[0])),
      Math.abs(best.y > 0 ? best.gradient[1] : Math.min(0, best.gradient[1]))), conditionNumber: condition };
  if (base.identifiability.rank < 2) {
    base.reason = 'The scaled profiled information matrix is rank deficient or too ill-conditioned to separate the two rates.'; base.search.evaluations = evaluations; return base;
  }
  const scale = (axis: 0 | 1) => axis === 0 ? timeScale : timeScale * densityScale;
  const support = (axis: 0 | 1): AdsorptionSupport => {
    const optimum = axis === 0 ? best.x : best.y, cutoff = best.deviance + input.options.supportDeviance;
    const crossing = (lo: number, hi: number, increasing: boolean): number => {
      for (let i = 0; i < 65 && hi - lo > 2e-12 * Math.max(1, hi); i++) {
        const mid = lo + (hi - lo) / 2, above = profile(axis, mid).deviance > cutoff;
        if (above === increasing) hi = mid; else lo = mid;
      }
      return (lo + (hi - lo) / 2) / scale(axis);
    };
    const lowerAtZero = optimum === 0 || profile(axis, 0).deviance <= cutoff;
    const lower = lowerAtZero ? 0 : crossing(0, optimum, false);
    let upper = Math.max(1, optimum * 2 + 1);
    if (!legacy) upper = Math.min(ADSORPTION_LIMITS.maxScaledRate, upper);
    while (upper < ADSORPTION_LIMITS.maxScaledRate && profile(axis, upper).deviance <= cutoff) upper = Math.min(ADSORPTION_LIMITS.maxScaledRate, upper * 2);
    const crossed = profile(axis, upper).deviance > cutoff;
    return { lower, upper: crossed ? crossing(optimum, upper, true) : null, lowerStatus: lowerAtZero ? 'zero-boundary' : 'crossed', upperStatus: crossed ? 'crossed' : 'numerical-limit' };
  };
  try { base.support.backgroundLoss = support(0); base.support.adsorptionRate = support(1); }
  catch (cause) {
    if (!(cause instanceof NumericalLimit)) throw cause;
    warnings.push('A nuisance profile exceeded the numerical search range; unresolved support endpoints are not experimental bounds.');
  }
  const limited = base.support.backgroundLoss.upperStatus !== 'crossed' || base.support.adsorptionRate.upperStatus !== 'crossed';
  base.status = limited ? 'numerical-limit' : best.x === 0 || best.y === 0 ? 'boundary' : 'estimated';
  base.reason = limited ? 'A finite optimum was found, but complete profile support was not resolved within the declared numerical range.'
    : base.status === 'boundary' ? 'The optimum reaches a nonnegative-rate boundary. Use the one-sided likelihood support rather than a symmetric error bar.'
      : 'The supplied controls and host-density runs identify separate finite rates under the declared count model. Inspect residuals and conditional support before interpreting them.';
  base.backgroundLossPerMin = best.x / timeScale; base.adsorptionRateMlPerCellMin = best.y / (timeScale * densityScale); base.deviance = best.deviance;
  base.residualDegreesOfFreedom = measured.length - runs.filter(run => run.total > 0).length - 2;
  base.fitted = [];
  for (let j = 0; j < runs.length; j++) {
    const run = runs[j], rate = best.x + best.y * run.b, state = runState(run, rate);
    base.runs[j].referencePFUPerMl = run.total * exp(-state.logZ) / run.exposureScale;
    base.runs[j].effectiveLossPerMin = rate / timeScale;
    for (let i = 0; i < run.rows.length; i++) {
      const row = run.rows[i], expectedCount = run.total * state.probabilities[i];
      const contribution = run.total ? devianceTerm(row.count, expectedCount, log(run.total) + state.logits[i] - state.logZ) : 0;
      base.fitted.push({ runId: run.id, hostCellsPerMl: run.hostCellsPerMl, ...row, expectedCount,
        predictedPFUPerMl: expectedCount / (row.dilution * row.volumeMl), devianceResidual: row.count === expectedCount ? 0 : (row.count > expectedCount ? 1 : -1) * Math.sqrt(contribution) });
    }
  }
  // Keep a bounded diagnostic profile: actual evaluated ordinates, including
  // endpoints, selected deterministically from the complete profile searches.
  for (const axis of [0, 1] as const) {
    const points = [...profiles[axis].entries()].sort((left, right) => left[0] - right[0]);
    const indices = new Set(Array.from({ length: Math.min(65, points.length) }, (_, i) => Math.round(i * (points.length - 1) / Math.max(1, Math.min(65, points.length) - 1))));
    for (const index of indices) { const [value, point] = points[index]; base.profile.push({ parameter: axis === 0 ? 'backgroundLossPerMin' : 'adsorptionRateMlPerCellMin',
      value: value / scale(axis), deltaDeviance: Math.max(0, point.deviance - best.deviance), nuisanceRate: (axis === 0 ? point.y : point.x) / scale(axis === 0 ? 1 : 0) }); }
  }
  base.search.evaluations = evaluations;
  return base;
}

export async function createAdsorptionRecord(content: string, version: string = ADSORPTION_METHOD.version): Promise<AnalysisRecord> {
  const method = adsorptionMethod(version);
  const input = parseAdsorptionInput(content), measurements = adsorptionMeasurements(input), fit = fitAdsorption(input, version), demo = input.provenance.kind === 'synthetic';
  const base = { units: 'records' as const, coverage: { available: measurements.length, total: measurements.length, unit: 'records' as const }, limitations: fit.warnings };
  const assumptions = ['Explicit synthetic controlled-adsorption arithmetic example; no measured biological adsorption is implied.'];
  const fitField: AnalysisField = demo ? { ...base, kind: 'demo', label: 'Synthetic controlled-adsorption fit', value: analysisJson(fit), assumptions }
    : { ...base, kind: 'fitted-estimate', label: 'Conditional controlled-adsorption fit', value: analysisJson(fit),
      fit: { dataInput: 'experiment', objective: 'Independent Poisson exact plaque counts with known exposures, fixed host density, matched host-free controls and independently profiled run concentrations. Likelihood support is not calibrated confidence.', uncertainty: { kind: 'not-estimated' } } };
  const observations: AnalysisField = demo ? { ...base, kind: 'demo', label: 'Complete synthetic adsorption plates', value: analysisJson(measurements), assumptions }
    : { ...base, kind: 'observation', label: 'Complete supplied adsorption plates and host densities', value: analysisJson(measurements), sourceInput: 'experiment' };
  return createAnalysisRecord({ method,
    inputs: [{ id: 'experiment', accession: null, source: demo ? 'demo' : 'local',
      description: 'Exact original controlled-adsorption JSON including preparation, assay declarations, shared conditions, every run’s original CSV, host densities, provenance and support cutoff.', data: content }],
    parameters: { ...input.options }, seed: null, references: [
      { id: 'assay-source', version: 'author-supplied', description: input.provenance.source + '; reference ' + (input.provenance.reference ?? 'not supplied') + '; license ' + input.provenance.license },
      { id: 'mass-action-adsorption', version: 'Xu-2021', description: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC8427288/; Phage Adsorption Rate: free-phage plaque measurement, host-free control and k=-ln(P/P0)/(Bt). The joint raw-count background-loss model here is not a reproduction of that experiment.' },
      { id: 'plaque-count-likelihood', version: 'Wyshak-Detre-1972', description: 'https://doi.org/10.1128/am.23.4.784-790.1972; statistical analysis of dilution assays. Independent Poisson plates are an explicit conditional assumption.' },
      { id: 'profile-likelihood', version: 'Raue-2009', description: 'https://doi.org/10.1093/bioinformatics/btp358; profile-likelihood identifiability. Boundary/support output is not a calibrated confidence percentage.' },
    ], fields: { fit: fitField, measurements: observations } });
}
export async function replayAdsorptionRecord(content: string): Promise<AnalysisRecord> {
  const saved = await parseAnalysisRecord(content.replace(/^\uFEFF/, ''), { methodId: ADSORPTION_METHOD.id });
  const method = adsorptionMethod(saved.method.version);
  if (saved.inputs.length !== 1 || saved.inputs[0].id !== 'experiment' || typeof saved.inputs[0].data !== 'string') throw new Error('Adsorption replay requires one exact original embedded experiment.');
  const fresh = await createAdsorptionRecord(saved.inputs[0].data, method.version);
  if (serializeAnalysisRecord(fresh) !== serializeAnalysisRecord(saved)) throw new Error('Recomputed adsorption fit, support, measurements or interpretation differs from the saved evidence.');
  return fresh;
}
export function exportAdsorptionTsv(record: AnalysisRecord): string {
  if (record.method.id !== ADSORPTION_METHOD.id || !['1', '2'].includes(record.method.version) || record.inputs.length !== 1
    || record.inputs[0].id !== 'experiment' || typeof record.inputs[0].data !== 'string' || !record.fields.fit) throw new Error('Expected accepted adsorption evidence; replay imports before export.');
  const input = parseAdsorptionInput(record.inputs[0].data), fit = record.fields.fit.value as unknown as AdsorptionFit, json = JSON.stringify;
  return ['# method=' + record.method.id + '; version=' + record.method.version + '; result=' + record.resultId,
    '# title=' + json(input.title) + '; provenance=' + json(input.provenance), '# preparation=' + json(input.preparation) + '; conditions=' + json(input.conditions),
    '# model=Poisson(dilution_fraction*volume_mL*C_reference_run*exp(-(background_loss_per_min+adsorption_mL_per_cell_min*host_cells_per_mL)*(time_min-reference_time_min)))',
    '# status=' + fit.status + '; reason=' + json(fit.reason), '# adsorption_mL_per_cell_min=' + (fit.adsorptionRateMlPerCellMin ?? 'NA') + '; background_loss_per_min=' + (fit.backgroundLossPerMin ?? 'NA') + '; deviance=' + (fit.deviance ?? 'NA'),
    '# support=' + json(fit.support) + '; identifiability=' + json(fit.identifiability) + '; search=' + json(fit.search), '# runs=' + json(fit.runs),
    ...fit.warnings.map(warning => '# limitation=' + json(warning)),
    'run_id\thost_cells_per_mL\ttime_min\tplaque_count\tdilution_fraction\tvolume_mL\texpected_count\tpredicted_PFU_per_mL\tdeviance_residual',
    ...fit.fitted.map(row => [row.runId, row.hostCellsPerMl, row.timeMin, row.count, row.dilution, row.volumeMl, row.expectedCount, row.predictedPFUPerMl, row.devianceResidual].map(value => value ?? 'NA').join('\t')),
    '# Sampled evaluated profile ordinates; physical parameter units match the named column.', 'parameter\tvalue\tdelta_deviance\tnuisance_rate',
    ...fit.profile.map(row => [row.parameter, row.value, row.deltaDeviance, row.nuisanceRate].join('\t')),
  ].join('\n') + '\n';
}
export function createAdsorptionTemplate(): AdsorptionInput {
  return { format: 'phage-explorer-adsorption-input', version: 1, measurement: 'separated-free-phage-plaque-counts',
    constantHostDensityDeclared: true, preReplicationDeclared: true, independentPlatesDeclared: true,
    title: 'Synthetic controlled-adsorption arithmetic example',
    provenance: { kind: 'synthetic', source: 'Hand-prescribed halving traces at 0, 10 and 20 minutes; background loss ln(2)/10 per minute and adsorption ln(2)/(10*1e8) mL/(cell*minute). Exact means, no sampled noise or biological data.', reference: null, license: 'CC0-1.0' },
    preparation: { phageId: 'synthetic-phage', accession: null, batchId: 'synthetic-preparation' },
    conditions: { hostId: 'synthetic-adsorbing-host', assayHost: 'synthetic-plaque-host', temperatureC: 25, pH: null, buffer: 'Synthetic common buffer',
      separationMethod: 'Synthetic separated-free-phage endpoint; no experimental procedure was performed.', densityMethod: 'Exact prescribed synthetic constant cell densities; not inferred from OD.',
      description: 'Synthetic pre-replication arithmetic control; fixed host densities and common background loss are stipulated.' },
    runs: [[0, [256, 128, 64]], [1e8, [256, 64, 16]], [2e8, [256, 32, 4]]].map(([density, counts], i) => ({ id: i ? 'host-' + i : 'control', hostCellsPerMl: density as number,
      csv: HEADER + '\n' + (counts as number[]).map((count, j) => [j * 10, count, .001, .1].join(',')).join('\n') + '\n' })),
    options: { supportDeviance: 3.841458820694124 } };
}
