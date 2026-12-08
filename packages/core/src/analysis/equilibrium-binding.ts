/** Supplied soluble 1:1 equilibrium titrations with finite ligand depletion.
 * Kd is fitted from measurements, never inferred from a selected structure.
 */
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord,
  type AnalysisField, type AnalysisRecord } from '../analysis-result';
import { bindingExp, bindingLog, BINDING_LN10 } from './binding-arithmetic';

export const EQUILIBRIUM_BINDING_METHOD_V1 = { id: 'equilibrium-binding', version: '1',
  implementation: 'Finite-depletion 1:1 equilibrium; known-sigma Gaussian likelihood; analytic background/nonnegative amplitude profiling; bounded log-Kd scan, local refinement and likelihood-support crossings' } as const;
export const EQUILIBRIUM_BINDING_METHOD = { id: 'equilibrium-binding', version: '2',
  implementation: 'Finite-depletion 1:1 equilibrium; known-sigma Gaussian likelihood; analytic background/nonnegative amplitude profiling; bounded log-Kd scan, local refinement and likelihood-support crossings; deterministic bounded log/exp arithmetic for exact cross-engine numerical replay' } as const;
export function bindingMethod(version: string): typeof EQUILIBRIUM_BINDING_METHOD | typeof EQUILIBRIUM_BINDING_METHOD_V1 {
  if (version === '1') return EQUILIBRIUM_BINDING_METHOD_V1;
  if (version === '2') return EQUILIBRIUM_BINDING_METHOD;
  throw new Error('Unsupported equilibrium-binding method version.');
}
const legacyArithmetic = { log: Math.log, exp: Math.exp, log10: Math.log10, square: (value: number) => value ** 2 };
const portableArithmetic = { log: bindingLog, exp: bindingExp, log10: (value: number) => bindingLog(value) / BINDING_LN10,
  square: (value: number) => value * value };
export const BINDING_LIMITS = { bytes: 1_000_000, rows: 512, gridPoints: 1025, evaluations: 20_000,
  concentrationMinNm: 1e-12, concentrationMaxNm: 1e12 } as const;
export interface BindingObservation { ligandTotalNm: number; signal: number; sigma: number }
export interface BindingOptions { kdMinNm: number; kdMaxNm: number; gridPoints: number; supportDeltaChiSquare: number }
export interface BindingInput {
  format: 'phage-explorer-binding-input'; version: 1;
  measurement: 'equilibrium-binding-signal'; concentrationUnits: 'nM';
  stoichiometry: '1:1'; signalModel: 'baseline-plus-receptor-occupancy'; equilibriumDeclared: true;
  title: string;
  provenance: { kind: 'user-supplied' | 'synthetic'; source: string; reference: string | null; license: string };
  ligand: { id: string; accession: string | null; construct: string };
  receptor: { id: string; accession: string | null; construct: string };
  receptorTotalNm: number;
  conditions: { temperatureC: number; pH: number | null; buffer: string; signalUnits: string; sigmaSource: string; description: string };
  csv: string; options: BindingOptions;
}
export interface BindingProfilePoint {
  kdNm: number; chiSquare: number; deltaChiSquare: number; background: number; amplitude: number;
}
export interface BindingSupportInterval {
  lowerNm: number; upperNm: number;
  lowerStatus: 'crossed' | 'search-boundary'; upperStatus: 'crossed' | 'search-boundary';
}
export interface BindingFit {
  status: 'estimated' | 'range-limited' | 'unidentifiable' | 'multiple-supported-ranges'; reason: string;
  /** Only supplied when a single bounded support component and local rank identify Kd. */
  kdNm: number | null;
  bestWithinBounds: { kdNm: number; background: number; amplitude: number; chiSquare: number };
  receptorTotalNm: number; observations: number; distinctLigandConcentrations: number;
  residualDegreesOfFreedom: number; reducedChiSquare: number | null;
  identifiability: { nuisanceRank: number; jacobianRank: number; profileLogKdInformation: number;
    amplitudeAtZero: boolean; profileFlat: boolean; optimumAtSearchBoundary: boolean };
  support: { deltaChiSquare: number; intervals: BindingSupportInterval[]; interpretation: string };
  search: { kdMinNm: number; kdMaxNm: number; gridPoints: number; log10GridStep: number; evaluations: number;
    method: 'bounded-grid-and-local-refinement' };
  profile: BindingProfilePoint[];
  fitted: Array<BindingObservation & { complexNm: number; receptorOccupancy: number; predictedSignal: number; standardizedResidual: number }>;
  warnings: string[];
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object'
  && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function keys(value: unknown, names: readonly string[], label: string): asserts value is Record<string, unknown> {
  if (!object(value) || Object.keys(value).length !== names.length || Object.keys(value).some(key => !names.includes(key))) {
    throw new Error(label + ' has missing or unsupported fields.');
  }
}
function number(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(label + ' must be finite and between ' + min + ' and ' + max + '.');
  }
  return value;
}
function text(value: unknown, label: string, max = 1024): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f-\u009f]/.test(value)) {
    throw new Error(label + ' requires nonempty plain text, at most ' + max + ' characters.');
  }
  return value.trim();
}
function boundedText(value: unknown): string {
  if (typeof value !== 'string' || value.length > BINDING_LIMITS.bytes
    || new TextEncoder().encode(value).length > BINDING_LIMITS.bytes) throw new Error('Binding input exceeds 1,000,000 UTF-8 bytes.');
  return value.replace(/^\uFEFF/, '');
}
export function resolveBindingOptions(value: unknown): BindingOptions {
  keys(value, ['kdMinNm', 'kdMaxNm', 'gridPoints', 'supportDeltaChiSquare'], 'Binding options');
  const kdMinNm = number(value.kdMinNm, BINDING_LIMITS.concentrationMinNm, BINDING_LIMITS.concentrationMaxNm, 'Lower Kd search bound in nM');
  const kdMaxNm = number(value.kdMaxNm, BINDING_LIMITS.concentrationMinNm, BINDING_LIMITS.concentrationMaxNm, 'Upper Kd search bound in nM');
  if (kdMaxNm <= kdMinNm || kdMaxNm / kdMinNm < 1.01) throw new Error('Kd search bounds must be ordered and span at least a 1.01-fold range.');
  const gridPoints = number(value.gridPoints, 65, BINDING_LIMITS.gridPoints, 'Log-Kd grid points');
  if (!Number.isSafeInteger(gridPoints)) throw new Error('Log-Kd grid points must be an integer.');
  return { kdMinNm, kdMaxNm, gridPoints,
    supportDeltaChiSquare: number(value.supportDeltaChiSquare, .01, 100, 'Profile support delta chi-square') };
}
function observations(value: readonly BindingObservation[]): BindingObservation[] {
  if (!Array.isArray(value) || !value.length || value.length > BINDING_LIMITS.rows) throw new Error('Provide 1–512 independent binding measurements.');
  return Array.from(value, (row, index) => {
    keys(row, ['ligandTotalNm', 'signal', 'sigma'], 'Binding measurement ' + (index + 1));
    return { ligandTotalNm: number(row.ligandTotalNm, 0, BINDING_LIMITS.concentrationMaxNm, 'Total ligand in nM'),
      signal: number(row.signal, -1e9, 1e9, 'Measured signal'), sigma: number(row.sigma, 1e-9, 1e9, 'Known signal standard deviation') };
  }).sort((a, b) => a.ligandTotalNm - b.ligandTotalNm || a.signal - b.signal || a.sigma - b.sigma);
}
export function parseBindingCSV(content: string): BindingObservation[] {
  const lines = boundedText(content).split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean);
  const delimiter = lines[0]?.includes('\t') ? '\t' : ',';
  if (lines[0]?.split(delimiter).map(cell => cell.trim()).join(',') !== 'ligand_total_nM,signal,signal_sd') {
    throw new Error('Expected ligand_total_nM,signal,signal_sd. Supply total ligand concentrations in nM and a positive known standard deviation for every independent signal.');
  }
  if (lines.length > BINDING_LIMITS.rows + 1) throw new Error('Provide at most 512 independent binding measurements.');
  const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
  return observations(lines.slice(1).map((line, index) => {
    const cells = line.split(delimiter).map(cell => cell.trim());
    if (cells.length !== 3 || cells.some(cell => !decimal.test(cell))) throw new Error('Line ' + (index + 2) + ': three explicit numeric values are required; blanks, bounds and missing uncertainties are unsupported.');
    const [ligandTotalNm, signal, sigma] = cells.map(Number);
    return { ligandTotalNm, signal, sigma };
  }));
}
export function parseBindingInput(content: string): BindingInput {
  const value: unknown = JSON.parse(boundedText(content));
  keys(value, ['format', 'version', 'measurement', 'concentrationUnits', 'stoichiometry', 'signalModel', 'equilibriumDeclared',
    'title', 'provenance', 'ligand', 'receptor', 'receptorTotalNm', 'conditions', 'csv', 'options'], 'Binding input');
  if (value.format !== 'phage-explorer-binding-input' || value.version !== 1 || value.measurement !== 'equilibrium-binding-signal'
    || value.concentrationUnits !== 'nM' || value.stoichiometry !== '1:1'
    || value.signalModel !== 'baseline-plus-receptor-occupancy' || value.equilibriumDeclared !== true) {
    throw new Error('Expected version 1 soluble 1:1 equilibrium binding: nM total concentrations, fixed receptor, and an increasing signal proportional to receptor occupancy.');
  }
  keys(value.provenance, ['kind', 'source', 'reference', 'license'], 'Binding provenance');
  if (value.provenance.kind !== 'user-supplied' && value.provenance.kind !== 'synthetic') throw new Error('Declare user-supplied or synthetic binding provenance explicitly.');
  const partner = (raw: unknown, label: string): BindingInput['ligand'] => {
    keys(raw, ['id', 'accession', 'construct'], label);
    return { id: text(raw.id, label + ' identifier', 256), accession: raw.accession === null ? null : text(raw.accession, label + ' accession', 256),
      construct: text(raw.construct, label + ' exact construct description') };
  };
  keys(value.conditions, ['temperatureC', 'pH', 'buffer', 'signalUnits', 'sigmaSource', 'description'], 'Binding assay conditions');
  if (typeof value.csv !== 'string') throw new Error('Embed the original binding measurement CSV, not a filename.');
  parseBindingCSV(value.csv);
  return { format: value.format, version: value.version, measurement: value.measurement, concentrationUnits: value.concentrationUnits,
    stoichiometry: value.stoichiometry, signalModel: value.signalModel, equilibriumDeclared: value.equilibriumDeclared,
    title: text(value.title, 'Binding experiment title'),
    provenance: { kind: value.provenance.kind, source: text(value.provenance.source, 'Measurement source'),
      reference: value.provenance.reference === null ? null : text(value.provenance.reference, 'Measurement reference'), license: text(value.provenance.license, 'Measurement license') },
    ligand: partner(value.ligand, 'Ligand'), receptor: partner(value.receptor, 'Receptor'),
    receptorTotalNm: number(value.receptorTotalNm, BINDING_LIMITS.concentrationMinNm, BINDING_LIMITS.concentrationMaxNm, 'Fixed total receptor concentration in nM'),
    conditions: { temperatureC: number(value.conditions.temperatureC, 0, 100, 'Assay temperature in Celsius'),
      pH: value.conditions.pH === null ? null : number(value.conditions.pH, 0, 14, 'Assay pH'),
      buffer: text(value.conditions.buffer, 'Assay buffer'), signalUnits: text(value.conditions.signalUnits, 'Signal units', 128),
      sigmaSource: text(value.conditions.sigmaSource, 'Source and interpretation of the known signal standard deviations'),
      description: text(value.conditions.description, 'Assay description') }, csv: value.csv, options: resolveBindingOptions(value.options) };
}

/** Stable rationalized quadratic. All inputs and outputs use nM.
 * Differentiating mass action gives d(occupancy)/d(log Kd) = -Kd*f/sqrt(D).
 */
export function equilibriumBindingState(receptorTotalNm: number, ligandTotalNm: number, kdNm: number): {
  complexNm: number; receptorOccupancy: number; derivativeLogKd: number;
} {
  number(receptorTotalNm, BINDING_LIMITS.concentrationMinNm, BINDING_LIMITS.concentrationMaxNm, 'Receptor concentration');
  number(ligandTotalNm, 0, BINDING_LIMITS.concentrationMaxNm, 'Ligand concentration');
  number(kdNm, BINDING_LIMITS.concentrationMinNm, BINDING_LIMITS.concentrationMaxNm, 'Kd');
  return equilibriumUnchecked(receptorTotalNm, ligandTotalNm, kdNm, portableArithmetic.square);
}
function equilibriumUnchecked(receptor: number, ligand: number, kd: number, square: (value: number) => number) {
  if (!ligand) return { complexNm: 0, receptorOccupancy: 0, derivativeLogKd: 0 };
  const scale = Math.max(receptor, ligand, kd), r = receptor / scale, l = ligand / scale, k = kd / scale;
  const root = Math.sqrt(square(r - l) + 2 * k * (r + l) + k * k);
  const receptorOccupancy = Math.min(1, ligand / receptor, 2 * l / (r + l + k + root));
  return { complexNm: Math.min(receptor, ligand, receptor * receptorOccupancy), receptorOccupancy,
    derivativeLogKd: -k * receptorOccupancy / root };
}
function sum(values: readonly number[]): number {
  let total = 0, correction = 0;
  for (const value of values) { const adjusted = value - correction, next = total + adjusted; correction = (next - total) - adjusted; total = next; }
  return total;
}
interface ProfileEvaluation {
  logKd: number; kdNm: number; background: number; amplitude: number; chiSquare: number; nuisanceRank: number;
  slope: number; xmin: number; span: number; meanZ: number; varianceZ: number;
}

export function fitBinding(supplied: readonly BindingObservation[], receptorTotalNm: number, suppliedOptions: BindingOptions,
  version: '1' | '2' = EQUILIBRIUM_BINDING_METHOD.version): BindingFit {
  const math = bindingMethod(version).version === '1' ? legacyArithmetic : portableArithmetic;
  const rows = observations(supplied), options = resolveBindingOptions(suppliedOptions);
  number(receptorTotalNm, BINDING_LIMITS.concentrationMinNm, BINDING_LIMITS.concentrationMaxNm, 'Fixed total receptor concentration in nM');
  const minSigma = Math.min(...rows.map(row => row.sigma)), weights = rows.map(row => math.square(minSigma / row.sigma));
  const totalWeight = sum(weights), yOrigin = rows[0].signal;
  const meanY = yOrigin + sum(rows.map((row, i) => weights[i] * (row.signal - yOrigin))) / totalWeight;
  const logMin = math.log(options.kdMinNm), logMax = math.log(options.kdMaxNm);
  const cache = new Map<number, ProfileEvaluation>();
  const evaluate = (logKd: number): ProfileEvaluation => {
    const cached = cache.get(logKd); if (cached) return cached;
    if (cache.size >= BINDING_LIMITS.evaluations) throw new Error('Binding profile exceeded its 20,000-evaluation budget. Narrow the declared Kd range or use fewer grid points; no partial fit was accepted.');
    const kdNm = logKd === logMin ? options.kdMinNm : logKd === logMax ? options.kdMaxNm : math.exp(logKd);
    const states = rows.map(row => equilibriumUnchecked(receptorTotalNm, row.ligandTotalNm, kdNm, math.square));
    const occupancy = states.map(state => state.receptorOccupancy), xmin = Math.min(...occupancy), span = Math.max(...occupancy) - xmin;
    // Center and scale occupancy before solving the two-column weighted problem.
    // Predictions remain centered even when baseline and amplitude nearly cancel.
    const z = occupancy.map(x => span ? (x - xmin) / span : 0), meanZ = sum(z.map((x, i) => x * weights[i])) / totalWeight;
    const varianceZ = sum(z.map((x, i) => weights[i] * math.square(x - meanZ)));
    const covariance = sum(rows.map((row, i) => weights[i] * (z[i] - meanZ) * (row.signal - meanY)));
    const slope = varianceZ > 0 ? Math.max(0, covariance / varianceZ) : 0;
    const amplitude = span ? slope / span : 0, background = meanY - amplitude * (xmin + span * meanZ);
    const predicted = z.map(x => meanY + slope * (x - meanZ));
    const chiSquare = sum(rows.map((row, i) => math.square((row.signal - predicted[i]) / row.sigma)));
    if (![amplitude, background, chiSquare, ...predicted].every(Number.isFinite)) throw new Error('Binding profile exceeds the supported numerical range.');
    const result = { logKd, kdNm, background, amplitude, chiSquare, nuisanceRank: span && varianceZ > 0 ? 2 : 1,
      slope, xmin, span, meanZ, varianceZ };
    cache.set(logKd, result); return result;
  };
  const grid = Array.from({ length: options.gridPoints }, (_, i) => evaluate(i === options.gridPoints - 1 ? logMax : logMin + (logMax - logMin) * i / (options.gridPoints - 1)));
  const gridBest = grid.reduce((best, point) => point.chiSquare < best.chiSquare ? point : best);
  const profileFlat = Math.max(...grid.map(point => point.chiSquare)) - gridBest.chiSquare <= 1e-9 * Math.max(1, gridBest.chiSquare);
  const refined: ProfileEvaluation[] = [];
  // Refine every sampled local minimum; a single-start optimizer would silently
  // discard other support components. The finite scan still has explicit limits.
  if (!profileFlat) for (let i = 1; i < grid.length - 1; i++) {
    if (grid[i].chiSquare <= grid[i - 1].chiSquare && grid[i].chiSquare <= grid[i + 1].chiSquare
      && (grid[i].chiSquare < grid[i - 1].chiSquare || grid[i].chiSquare < grid[i + 1].chiSquare)) {
      let low = grid[i - 1].logKd, high = grid[i + 1].logKd;
      const ratio = (Math.sqrt(5) - 1) / 2;
      let a = evaluate(high - ratio * (high - low)), b = evaluate(low + ratio * (high - low));
      for (let iteration = 0; iteration < 64 && high - low > 1e-10; iteration++) {
        if (a.chiSquare < b.chiSquare) { high = b.logKd; b = a; a = evaluate(high - ratio * (high - low)); }
        else { low = a.logKd; a = b; b = evaluate(low + ratio * (high - low)); }
      }
      refined.push(a.chiSquare <= b.chiSquare ? a : b);
    }
  }
  const points = [...grid, ...refined].sort((a, b) => a.logKd - b.logKd);
  const best = points.reduce((current, point) => point.chiSquare < current.chiSquare ? point : current);
  const loss = (point: ProfileEvaluation) => point.chiSquare - best.chiSquare - options.supportDeltaChiSquare;
  const crossing = (left: ProfileEvaluation, right: ProfileEvaluation) => {
    let low = left, high = right;
    for (let i = 0; i < 64 && high.logKd - low.logKd > 1e-10; i++) {
      const middle = evaluate((low.logKd + high.logKd) / 2);
      if ((loss(middle) <= 0) === (loss(low) <= 0)) low = middle; else high = middle;
    }
    return evaluate((low.logKd + high.logKd) / 2);
  };
  const crossings: ProfileEvaluation[] = [], intervals: BindingSupportInterval[] = [];
  let start: { point: ProfileEvaluation; status: BindingSupportInterval['lowerStatus'] } | null = loss(points[0]) <= 0
    ? { point: points[0], status: 'search-boundary' } : null;
  for (let i = 1; i < points.length; i++) {
    const leftInside = loss(points[i - 1]) <= 0, rightInside = loss(points[i]) <= 0;
    if (leftInside === rightInside) continue;
    const edge = crossing(points[i - 1], points[i]); crossings.push(edge);
    if (!leftInside) start = { point: edge, status: 'crossed' };
    else if (start) { intervals.push({ lowerNm: start.point.kdNm, upperNm: edge.kdNm, lowerStatus: start.status, upperStatus: 'crossed' }); start = null; }
  }
  if (start) intervals.push({ lowerNm: start.point.kdNm, upperNm: options.kdMaxNm, lowerStatus: start.status, upperStatus: 'search-boundary' });

  // Project the log-Kd derivative off both fitted nuisance columns. This is the
  // Schur-complement information, not the unprofiled slope of the binding curve.
  // Retain only scalar profile evaluations; row arrays are rebuilt once for the
  // accepted optimum so memory is O(rows + evaluations), not their product.
  const bestStates = rows.map(row => equilibriumUnchecked(receptorTotalNm, row.ligandTotalNm, best.kdNm, math.square));
  const bestZ = bestStates.map(state => best.span ? (state.receptorOccupancy - best.xmin) / best.span : 0);
  const bestDerivative = bestStates.map(state => state.derivativeLogKd);
  const bestPredicted = bestZ.map(z => meanY + best.slope * (z - best.meanZ));
  const meanD = sum(bestDerivative.map((d, i) => weights[i] * d)) / totalWeight;
  const derivativeSlope = best.varianceZ > 0
    ? sum(bestDerivative.map((d, i) => weights[i] * (bestZ[i] - best.meanZ) * (d - meanD))) / best.varianceZ : 0;
  const derivativeResidual = bestDerivative.map((d, i) => d - meanD - derivativeSlope * (bestZ[i] - best.meanZ));
  const unprofiledInformation = sum(bestDerivative.map((d, i) => math.square(best.amplitude * d / rows[i].sigma)));
  const profileLogKdInformation = sum(derivativeResidual.map((d, i) => math.square(best.amplitude * d / rows[i].sigma)));
  if (![unprofiledInformation, profileLogKdInformation].every(Number.isFinite)) throw new Error('Binding information exceeds the supported numerical range.');
  const amplitudeAtZero = best.amplitude === 0;
  const informative = !amplitudeAtZero && best.nuisanceRank === 2 && profileLogKdInformation > 1e-10
    && profileLogKdInformation > unprofiledInformation * 1e-12;
  const jacobianRank = best.nuisanceRank + (informative ? 1 : 0);
  const optimumAtSearchBoundary = best.logKd - logMin < 1e-8 || logMax - best.logKd < 1e-8;
  const limited = intervals.some(interval => interval.lowerStatus === 'search-boundary' || interval.upperStatus === 'search-boundary');
  let status: BindingFit['status'], reason: string;
  if (profileFlat || !informative || new Set(rows.map(row => row.ligandTotalNm)).size < 3) {
    status = 'unidentifiable'; reason = amplitudeAtZero
      ? 'The best nonnegative amplitude is zero. Flat or decreasing signals do not identify Kd under this increasing-occupancy observation model.'
      : 'The supplied titration does not independently resolve Kd from background and amplitude at the bounded optimum; the profile or local sensitivity is flat or rank deficient.';
  } else if (intervals.length > 1) {
    status = 'multiple-supported-ranges'; reason = 'More than one separate Kd range satisfies the declared support cutoff. No unique affinity estimate is reported.';
  } else if (limited || optimumAtSearchBoundary || intervals.length !== 1) {
    status = 'range-limited'; reason = 'The optimum or likelihood support reaches a declared Kd search bound. That computational bound is not an experimental affinity limit.';
  } else {
    status = 'estimated'; reason = 'One interior Kd optimum has locally independent sensitivity and one support component bracketed inside the declared search range, conditional on the supplied measurement model.';
  }
  const residualDegreesOfFreedom = Math.max(0, rows.length - jacobianRank);
  const reducedChiSquare = residualDegreesOfFreedom ? best.chiSquare / residualDegreesOfFreedom : null;
  const warnings = [
    'This is a conditional fit to supplied soluble 1:1 equilibrium measurements, not affinity predicted from a sequence, structure or phage selection, and not a host-range prediction.',
    'Total receptor concentration is fixed across this curve. Signal is background plus a nonnegative amplitude times receptor occupancy; decreasing-signal assays require a different observation model.',
    'Equilibrium, active concentrations, 1:1 stoichiometry and linear signal response are declarations, not verified experimental facts. Multivalent avidity, aggregation, ligand competition and kinetic measurements are outside this model.',
    'Independent Gaussian measurement errors and the supplied known standard deviations are assumed. Concentration uncertainty, correlated errors and uncertainty in estimated standard deviations are not fitted.',
    'Reduced chi-square uses nominal local model rank as a residual diagnostic, not a calibrated goodness-of-fit test or p-value.',
    'Likelihood support is numerical support at the supplied delta chi-square cutoff. It is not automatically a calibrated confidence interval, even when the cutoff is 3.841458820694124.',
    'The log-Kd grid and local refinements are bounded and resolution limited; extremely narrow unsampled features can be missed. Search-boundary endpoints do not exclude values beyond the search range.',
  ];
  if (best.kdNm < receptorTotalNm / 10) warnings.push('The bounded optimum is in a substantial ligand-depletion regime. A quadratic fit alone does not establish that these measurements constrain a very small Kd; inspect the lower support endpoint and sensitivity.');
  if (reducedChiSquare !== null && reducedChiSquare > 4) warnings.push('Residual variation is large relative to the supplied standard deviations. Review the measurement errors and physical model before interpreting this affinity fit; no calibrated coverage is claimed.');
  if (status !== 'estimated') warnings.push(reason);
  const profile = [...points, ...crossings].sort((a, b) => a.logKd - b.logKd)
    .filter((point, i, values) => !i || point.logKd !== values[i - 1].logKd)
    .map(point => ({ kdNm: point.kdNm, chiSquare: point.chiSquare, deltaChiSquare: Math.max(0, point.chiSquare - best.chiSquare),
      background: point.background, amplitude: point.amplitude }));
  return { status, reason, kdNm: status === 'estimated' ? best.kdNm : null,
    bestWithinBounds: { kdNm: best.kdNm, background: best.background, amplitude: best.amplitude, chiSquare: best.chiSquare },
    receptorTotalNm, observations: rows.length, distinctLigandConcentrations: new Set(rows.map(row => row.ligandTotalNm)).size,
    residualDegreesOfFreedom, reducedChiSquare,
    identifiability: { nuisanceRank: best.nuisanceRank, jacobianRank, profileLogKdInformation, amplitudeAtZero, profileFlat, optimumAtSearchBoundary },
    support: { deltaChiSquare: options.supportDeltaChiSquare, intervals,
      interpretation: 'Profile likelihood support within explicit finite bounds; both signal nuisance parameters are reoptimized at every Kd. No coverage calibration is asserted.' },
    search: { kdMinNm: options.kdMinNm, kdMaxNm: options.kdMaxNm, gridPoints: options.gridPoints,
      log10GridStep: (math.log10(options.kdMaxNm) - math.log10(options.kdMinNm)) / (options.gridPoints - 1), evaluations: cache.size,
      method: 'bounded-grid-and-local-refinement' }, profile,
    fitted: rows.map((row, i) => ({ ...row, complexNm: bestStates[i].complexNm,
      receptorOccupancy: bestStates[i].receptorOccupancy, predictedSignal: bestPredicted[i], standardizedResidual: (row.signal - bestPredicted[i]) / row.sigma })), warnings };
}

/** Fresh fits use portable v2; explicit v1 is retained only for legacy record reproduction. */
export async function createBindingRecord(content: string, version: '1' | '2' = EQUILIBRIUM_BINDING_METHOD.version): Promise<AnalysisRecord> {
  const method = bindingMethod(version);
  const input = parseBindingInput(content), rows = parseBindingCSV(input.csv), fit = fitBinding(rows, input.receptorTotalNm, input.options, version);
  const demo = input.provenance.kind === 'synthetic', coverage = { available: rows.length, total: rows.length, unit: 'records' as const };
  const base = { units: 'records' as const, coverage, limitations: fit.warnings };
  const assumptions = ['Explicit author-declared synthetic equilibrium measurements; arithmetic example, not measured biological affinity.'];
  const fitField: AnalysisField = demo
    ? { ...base, label: 'Synthetic equilibrium-binding fit and likelihood support', kind: 'demo', value: analysisJson(fit), assumptions }
    : { ...base, label: 'Conditional equilibrium-binding fit and likelihood support', kind: 'fitted-estimate', value: analysisJson(fit),
      fit: { dataInput: 'experiment', objective: 'Known-sigma independent Gaussian likelihood; exact finite depletion with analytically profiled background and nonnegative amplitude. Declared likelihood-support cutoff does not assert calibrated coverage.', uncertainty: { kind: 'not-estimated' } } };
  const measurements: AnalysisField = demo
    ? { ...base, label: 'Complete synthetic binding signals and declared uncertainties', kind: 'demo', value: analysisJson(rows), assumptions }
    : { ...base, label: 'Complete supplied binding signals and declared uncertainties', kind: 'observation', value: analysisJson(rows), sourceInput: 'experiment' };
  return createAnalysisRecord({ method,
    inputs: [{ id: 'experiment', accession: null, source: demo ? 'demo' : 'local',
      description: 'Exact original equilibrium-binding JSON, including molecular constructs, fixed receptor total, conditions, original CSV, known-sigma declaration, provenance and search options.', data: content }],
    parameters: { ...input.options }, seed: null,
    references: [
      { id: 'assay-source', version: 'author-supplied', description: input.provenance.source + '; reference ' + (input.provenance.reference ?? 'not supplied') + '; license ' + input.provenance.license },
      { id: 'finite-depletion-binding', version: 'Jarmoskaite-2020', description: 'https://doi.org/10.7554/eLife.57264; equation 5 and Figure 5: exact 1:1 depletion equation and the loss of Kd information in tight-binding regimes. https://pmc.ncbi.nlm.nih.gov/articles/PMC7452723/' },
      { id: 'profile-likelihood', version: 'Raue-2009', description: 'https://doi.org/10.1093/bioinformatics/btp358; profile-likelihood identifiability. This bounded known-sigma calculation reports descriptive support, not empirically calibrated coverage.' },
    ], fields: { fit: fitField, measurements } });
}
export async function replayBindingRecord(content: string): Promise<AnalysisRecord> {
  const saved = await parseAnalysisRecord(content, { methodId: EQUILIBRIUM_BINDING_METHOD.id });
  const method = bindingMethod(saved.method.version);
  if (saved.inputs.length !== 1 || saved.inputs[0].id !== 'experiment' || typeof saved.inputs[0].data !== 'string') {
    throw new Error('Binding replay requires one exact embedded original experiment.');
  }
  const fresh = await createBindingRecord(saved.inputs[0].data, method.version);
  if (serializeAnalysisRecord(fresh) !== serializeAnalysisRecord(saved)) throw new Error('Recomputed binding fit, support, source or interpretation differs from the saved evidence.');
  return fresh;
}
export function exportBindingTsv(record: AnalysisRecord): string {
  if (record.method.id !== EQUILIBRIUM_BINDING_METHOD.id || !['1', '2'].includes(record.method.version)
    || record.inputs.length !== 1 || record.inputs[0].id !== 'experiment' || typeof record.inputs[0].data !== 'string' || !record.fields.fit) {
    throw new Error('Expected accepted equilibrium-binding evidence. Replay imported records before exporting.');
  }
  const input = parseBindingInput(record.inputs[0].data), fit = record.fields.fit.value as unknown as BindingFit;
  const json = (value: unknown) => JSON.stringify(value);
  return [
    '# method=' + record.method.id + '; version=' + record.method.version + '; result=' + record.resultId,
    '# title=' + json(input.title) + '; provenance=' + json(input.provenance),
    '# ligand=' + json(input.ligand) + '; receptor=' + json(input.receptor) + '; receptor_total_nM=' + input.receptorTotalNm,
    '# conditions=' + json(input.conditions),
    '# model=signal=background+nonnegative_amplitude*receptor_occupancy; total_concentrations_and_Kd_in_nM; finite_1:1_depletion',
    '# status=' + fit.status + '; reason=' + json(fit.reason) + '; identified_Kd_nM=' + (fit.kdNm ?? 'NA'),
    '# bounded_best=' + json(fit.bestWithinBounds) + '; identifiability=' + json(fit.identifiability),
    '# likelihood_support=' + json(fit.support) + '; search=' + json(fit.search),
    ...fit.warnings.map(warning => '# limitation=' + json(warning)),
    'ligand_total_nM\tsignal\tsignal_sd\tcomplex_nM\treceptor_occupancy\tpredicted_signal\tstandardized_residual',
    ...fit.fitted.map(row => [row.ligandTotalNm, row.signal, row.sigma, row.complexNm, row.receptorOccupancy, row.predictedSignal, row.standardizedResidual].join('\t')),
    '# Complete numerical profile, including refined minima and support crossings.',
    'profile_Kd_nM\tchi_square\tdelta_chi_square\tprofiled_background\tprofiled_amplitude',
    ...fit.profile.map(point => [point.kdNm, point.chiSquare, point.deltaChiSquare, point.background, point.amplitude].join('\t')),
  ].join('\n') + '\n';
}
export function createBindingTemplate(): BindingInput {
  // Inverse mass action: L_total=f*R_total+Kd*f/(1-f). No fitter is used here.
  const occupancies = [0, .1, .25, .5, .75, .9];
  return { format: 'phage-explorer-binding-input', version: 1, measurement: 'equilibrium-binding-signal', concentrationUnits: 'nM',
    stoichiometry: '1:1', signalModel: 'baseline-plus-receptor-occupancy', equilibriumDeclared: true,
    title: 'Synthetic finite-depletion binding arithmetic example',
    provenance: { kind: 'synthetic', source: 'Hand-prescribed occupancies; inverse mass action with receptor total 20 nM, Kd 5 nM, background 3 and amplitude 7. No experimental data.', reference: null, license: 'CC0-1.0' },
    ligand: { id: 'synthetic-ligand', accession: null, construct: 'Invented soluble monovalent ligand; no sequence or actual affinity implied.' },
    receptor: { id: 'synthetic-receptor', accession: null, construct: 'Invented soluble monovalent receptor; no sequence or actual affinity implied.' },
    receptorTotalNm: 20,
    conditions: { temperatureC: 25, pH: null, buffer: 'Synthetic example buffer', signalUnits: 'arbitrary fluorescence units',
      sigmaSource: 'Declared independent Gaussian sigma 0.05 for this arithmetic example; no random errors were sampled.',
      description: 'Synthetic equilibrium increasing-signal curve with fixed receptor total; not a biological measurement.' },
    csv: 'ligand_total_nM,signal,signal_sd\n' + occupancies.map(f => [f * 20 + 5 * f / (1 - f), 3 + 7 * f, .05].join(',')).join('\n') + '\n',
    options: { kdMinNm: .0001, kdMaxNm: 100000, gridPoints: 257, supportDeltaChiSquare: 3.841458820694124 } };
}
