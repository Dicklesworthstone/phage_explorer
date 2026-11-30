import {
  analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord,
  type AnalysisField, type AnalysisRecord,
} from '../analysis-result';

/**
 * Imported categorical host-range observations, never annotation-derived scores.
 * Assays and conditions are kept separate. A positive spot-clearing observation
 * does not establish productive infection; see doi:10.1371/journal.pone.0118557.
 * Coverage is descriptive of these observations, not cocktail compatibility,
 * clinical efficacy, or a prediction about untested strains.
 */
export const HOST_RANGE_METHOD = 'categorical-host-range-v1' as const;
export const HOST_RANGE_LIMITS = { bytes: 2_000_000, observations: 5000, phages: 128, hosts: 256, contexts: 64 } as const;
export type HostRangeAssay = 'plaque' | 'spot';
export type HostRangeOutcome = 'positive' | 'negative' | 'indeterminate';
export type HostRangeStatus = HostRangeOutcome | 'mixed' | 'insufficient' | 'untested';
export interface HostRangeObservation {
  phageId: string;
  hostId: string;
  assay: HostRangeAssay;
  condition: string;
  replicate: string;
  outcome: HostRangeOutcome;
  source: string;
}
export interface HostRangeQuery {
  assay: HostRangeAssay;
  condition: string;
  minReplicates: number;
  phageIds: string[];
  hostIds: string[];
}
export interface HostRangeExperiment {
  schemaVersion: 1;
  method: typeof HOST_RANGE_METHOD;
  title: string;
  provenance: 'user-supplied' | 'synthetic';
  observations: HostRangeObservation[];
  query: HostRangeQuery;
  selectedPhageIds: string[];
  maxSize: number;
}
export interface HostRangeCell {
  phageId: string;
  hostId: string;
  status: HostRangeStatus;
  positive: number;
  negative: number;
  indeterminate: number;
  observationIndices: number[];
}
export interface HostRangeMatrix {
  query: HostRangeQuery;
  cells: HostRangeCell[][];
  includedObservations: number;
  excludedObservations: number;
  warnings: string[];
}
export interface HostRangeCoverage {
  selectedPhageIds: string[];
  supportedHostIds: string[];
  negativeHostIds: string[];
  unresolvedHostIds: string[];
  coverageFraction: number;
}
export interface HostRangeSelection extends HostRangeCoverage {
  algorithm: 'deterministic-greedy-observed-coverage';
  optimalityProven: false;
  steps: Array<{ phageId: string; newlySupportedHostIds: string[] }>;
}
const COLUMNS = ['phage_id', 'host_id', 'assay', 'condition', 'replicate', 'outcome', 'source'];
const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const key = (...values: string[]): string => JSON.stringify(values);
function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} must be an object.`);
  return value as Record<string, unknown>;
}
function text(value: unknown, name: string, max = 200): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`${name} must be nonempty text without control characters (up to ${max} characters).`);
  }
  return value.trim();
}
function assay(value: unknown): HostRangeAssay {
  if (value !== 'plaque' && value !== 'spot') throw new Error('Assay must be plaque or spot; mixed endpoints are not pooled.');
  return value;
}
function boundedText(value: unknown): string {
  if (typeof value !== 'string' || value.length > HOST_RANGE_LIMITS.bytes || new TextEncoder().encode(value).byteLength > HOST_RANGE_LIMITS.bytes) {
    throw new Error('Host-range input exceeds the 2 MB UTF-8 limit.');
  }
  return value.replace(/^\uFEFF/, '');
}
export function validateHostRangeObservations(input: unknown): HostRangeObservation[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > HOST_RANGE_LIMITS.observations) throw new Error('Provide 1–5000 host-range observations.');
  const identities = new Set<string>();
  const phages = new Set<string>();
  const hosts = new Set<string>();
  const contexts = new Set<string>();
  const rows = Array.from(input, (raw, index): HostRangeObservation => {
    const value = record(raw, `Observation ${index + 1}`);
    const row: HostRangeObservation = {
      phageId: text(value.phageId, 'Phage ID'), hostId: text(value.hostId, 'Host strain ID'), assay: assay(value.assay),
      condition: text(value.condition, 'Assay condition', 500), replicate: text(value.replicate, 'Replicate ID'),
      outcome: value.outcome as HostRangeOutcome, source: text(value.source, 'Observation source', 2000),
    };
    if (!['positive', 'negative', 'indeterminate'].includes(row.outcome)) throw new Error(`Observation ${index + 1}: outcome must be positive, negative, or indeterminate.`);
    // A repeated line cannot inflate evidence, nor silently override a contrary result.
    const identity = key(row.phageId, row.hostId, row.assay, row.condition, row.source, row.replicate);
    if (identities.has(identity)) throw new Error(`Observation ${index + 1}: duplicate assay/source/replicate identity.`);
    identities.add(identity); phages.add(row.phageId); hosts.add(row.hostId); contexts.add(key(row.assay, row.condition));
    return row;
  });
  if (phages.size > HOST_RANGE_LIMITS.phages || hosts.size > HOST_RANGE_LIMITS.hosts || contexts.size > HOST_RANGE_LIMITS.contexts) {
    throw new Error('Dataset exceeds 128 phages, 256 host strains, or 64 assay/condition contexts.');
  }
  return rows;
}

/** Bounded strict CSV/TSV parser, including quoted delimiters and escaped quotes. */
export function parseHostRangeCSV(input: string): HostRangeObservation[] {
  const source = boundedText(input);
  const firstLine = source.split(/\r?\n/, 1)[0];
  const delimiter = firstLine.includes('\t') ? '\t' : ',';
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let state: 'plain' | 'quoted' | 'closed' = 'plain';
  const finishRow = () => {
    row.push(field); field = '';
    if (row.some(value => value !== '')) records.push(row);
    row = [];
    if (records.length > HOST_RANGE_LIMITS.observations + 1) throw new Error('Provide at most 5000 observations.');
  };
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (state === 'quoted') {
      if (ch === '"') {
        if (source[i + 1] === '"') { field += '"'; i++; }
        else state = 'closed';
      } else field += ch;
      continue;
    }
    if (ch === delimiter) { row.push(field); field = ''; state = 'plain'; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i++;
      finishRow(); state = 'plain';
    } else if (ch === '"' && field === '' && state === 'plain') state = 'quoted';
    else {
      if (state === 'closed' || ch === '"') throw new Error('Malformed CSV: unexpected character around a quoted field.');
      field += ch;
    }
    if (row.length >= COLUMNS.length) throw new Error('CSV contains too many columns.');
  }
  if (state === 'quoted') throw new Error('Malformed CSV: unterminated quoted field.');
  if (field || row.length || state === 'closed') finishRow();
  const header = records.shift()?.map(value => value.trim());
  if (!header || header.length !== COLUMNS.length || header.some((value, i) => value !== COLUMNS[i])) {
    throw new Error(`Expected CSV/TSV header: ${COLUMNS.join(',')}`);
  }
  return validateHostRangeObservations(records.map((values, i) => {
    if (values.length !== COLUMNS.length) throw new Error(`Record ${i + 2}: expected seven columns, including explicit outcome and source.`);
    return { phageId: values[0], hostId: values[1], assay: values[2], condition: values[3], replicate: values[4], outcome: values[5], source: values[6] };
  }));
}

export function hostRangeContexts(input: readonly HostRangeObservation[]): Array<{ assay: HostRangeAssay; condition: string }> {
  const rows = validateHostRangeObservations(input);
  const contexts = new Map<string, { assay: HostRangeAssay; condition: string }>();
  for (const row of rows) contexts.set(key(row.assay, row.condition), { assay: row.assay, condition: row.condition });
  return [...contexts.entries()].sort(([a], [b]) => compare(a, b)).map(([, value]) => value);
}
function idList(input: unknown, name: string, allowed: Set<string>): string[] {
  if (!Array.isArray(input) || !input.length || input.length > allowed.size) throw new Error(`${name} must be a nonempty list of dataset IDs.`);
  const ids = Array.from(input, value => text(value, name));
  if (new Set(ids).size !== ids.length || ids.some(id => !allowed.has(id))) throw new Error(`${name} contains duplicate or unknown IDs.`);
  return ids.sort(compare);
}
function queryFor(input: unknown, rows: HostRangeObservation[]): HostRangeQuery {
  const value = record(input, 'Query');
  const query: HostRangeQuery = {
    assay: assay(value.assay), condition: text(value.condition, 'Assay condition', 500),
    minReplicates: value.minReplicates as number,
    phageIds: idList(value.phageIds, 'Phage IDs', new Set(rows.map(row => row.phageId))),
    hostIds: idList(value.hostIds, 'Host IDs', new Set(rows.map(row => row.hostId))),
  };
  if (!Number.isInteger(query.minReplicates) || query.minReplicates < 1 || query.minReplicates > 100) throw new Error('Minimum replicates must be an integer from 1 to 100.');
  if (!rows.some(row => row.assay === query.assay && row.condition === query.condition)) throw new Error('The requested assay/condition does not occur in this dataset.');
  return query;
}
export function buildHostRangeMatrix(input: readonly HostRangeObservation[], suppliedQuery: HostRangeQuery): HostRangeMatrix {
  const rows = validateHostRangeObservations(input);
  const query = queryFor(suppliedQuery, rows);
  const byPair = new Map<string, HostRangeCell>();
  const cells = query.phageIds.map(phageId => query.hostIds.map(hostId => {
    const cell: HostRangeCell = { phageId, hostId, status: 'untested', positive: 0, negative: 0, indeterminate: 0, observationIndices: [] };
    byPair.set(key(phageId, hostId), cell); return cell;
  }));
  let includedObservations = 0;
  rows.forEach((row, index) => {
    if (row.assay !== query.assay || row.condition !== query.condition) return;
    const cell = byPair.get(key(row.phageId, row.hostId));
    if (!cell) return;
    cell[row.outcome]++; cell.observationIndices.push(index); includedObservations++;
  });
  for (const cell of byPair.values()) {
    if (cell.positive && cell.negative) cell.status = 'mixed';
    else if (cell.indeterminate) cell.status = 'indeterminate';
    else if (cell.positive >= query.minReplicates) cell.status = 'positive';
    else if (cell.negative >= query.minReplicates) cell.status = 'negative';
    else if (cell.positive || cell.negative) cell.status = 'insufficient';
  }
  return { query, cells, includedObservations, excludedObservations: rows.length - includedObservations,
    warnings: [
      'These are user-reported assay outcomes, not independently verified observations or clinical recommendations.',
      'Only the exact selected assay and condition are pooled. Host strain IDs are not collapsed into species names.',
      'Replicate IDs must represent independent observations. Labels alone cannot establish independence.',
      'Mixed, indeterminate, insufficient, and untested cells never count as supported coverage. Negative means negative under the recorded assay conditions only.',
      query.assay === 'spot' ? 'Spot clearing is not proof of productive infection; spot coverage describes clearing observations only.' : 'Plaque coverage describes reported plaque outcomes; it does not establish mixture compatibility, in-vivo efficacy, or safety.',
    ] };
}
function coverageFor(matrix: HostRangeMatrix, suppliedIds: readonly string[]): HostRangeCoverage {
  if (!Array.isArray(suppliedIds)) throw new Error('Selected phages must be an array.');
  const selected = Array.from(suppliedIds);
  if (new Set(selected).size !== selected.length || selected.some(id => !matrix.query.phageIds.includes(id))) throw new Error('Selected phages contain duplicate or unknown candidate IDs.');
  selected.sort(compare);
  const indices = selected.map(id => matrix.query.phageIds.indexOf(id));
  const supportedHostIds: string[] = [], negativeHostIds: string[] = [], unresolvedHostIds: string[] = [];
  matrix.query.hostIds.forEach((host, column) => {
    const statuses = indices.map(index => matrix.cells[index][column].status);
    if (statuses.includes('positive')) supportedHostIds.push(host);
    else if (statuses.length && statuses.every(status => status === 'negative')) negativeHostIds.push(host);
    else unresolvedHostIds.push(host);
  });
  return { selectedPhageIds: selected, supportedHostIds, negativeHostIds, unresolvedHostIds, coverageFraction: supportedHostIds.length / matrix.query.hostIds.length };
}
export function evaluateHostRangeCoverage(input: readonly HostRangeObservation[], query: HostRangeQuery, selectedIds: readonly string[]): HostRangeCoverage {
  return coverageFor(buildHostRangeMatrix(input, query), selectedIds);
}
/** Maximum-coverage heuristic over reported positives; NOT compatibility inference. */
export function selectHostRangeCoverage(input: readonly HostRangeObservation[], query: HostRangeQuery, maxSize: number): HostRangeSelection {
  if (!Number.isInteger(maxSize) || maxSize < 1 || maxSize > 10) throw new Error('Maximum selection size must be an integer from 1 to 10.');
  const matrix = buildHostRangeMatrix(input, query);
  const selected: string[] = [];
  const covered = new Set<string>();
  const steps: HostRangeSelection['steps'] = [];
  while (selected.length < maxSize) {
    let best: { phageId: string; newlySupportedHostIds: string[] } | undefined;
    matrix.query.phageIds.forEach((phageId, index) => {
      if (selected.includes(phageId)) return;
      const gain = matrix.cells[index].filter(cell => cell.status === 'positive' && !covered.has(cell.hostId)).map(cell => cell.hostId);
      if (gain.length && (!best || gain.length > best.newlySupportedHostIds.length)) best = { phageId, newlySupportedHostIds: gain };
    });
    if (!best) break;
    selected.push(best.phageId); best.newlySupportedHostIds.forEach(host => covered.add(host)); steps.push(best);
  }
  return { ...coverageFor(matrix, selected), algorithm: 'deterministic-greedy-observed-coverage', optimalityProven: false, steps };
}
export function parseHostRangeExperiment(input: string): HostRangeExperiment {
  const value = record(JSON.parse(boundedText(input)), 'Experiment');
  if (value.schemaVersion !== 1 || value.method !== HOST_RANGE_METHOD) throw new Error('Unsupported host-range experiment version or method.');
  if (value.provenance !== 'user-supplied' && value.provenance !== 'synthetic') throw new Error('Explicit user-supplied or synthetic provenance is required.');
  const observations = validateHostRangeObservations(value.observations);
  const query = queryFor(value.query, observations);
  if (!Number.isInteger(value.maxSize) || (value.maxSize as number) < 1 || (value.maxSize as number) > 10) throw new Error('Saved maximum selection size must be an integer from 1 to 10.');
  if (!Array.isArray(value.selectedPhageIds)) throw new Error('Saved selected phage IDs are required.');
  const selectedPhageIds = coverageFor(buildHostRangeMatrix(observations, query), value.selectedPhageIds).selectedPhageIds;
  return { schemaVersion: 1, method: HOST_RANGE_METHOD, title: text(value.title, 'Experiment title'), provenance: value.provenance,
    observations, query, selectedPhageIds, maxSize: value.maxSize as number };
}
/** Saved result fields are ignored on replay. Validate numbers before JSON coercion. */
export function serializeHostRangeExperiment(input: HostRangeExperiment): string {
  const observations = validateHostRangeObservations(input.observations);
  const query = queryFor(input.query, observations);
  const experiment = parseHostRangeExperiment(JSON.stringify({ ...input, observations, query }));
  // Do not duplicate a potentially large sparse matrix. Every cell can be
  // reconstructed from the saved inputs; retain the selected-set result.
  const output = JSON.stringify({ ...experiment,
    result: evaluateHostRangeCoverage(experiment.observations, experiment.query, experiment.selectedPhageIds),
  }, null, 2);
  boundedText(output);
  return output;
}


// Quantitative plaque counts are a separate method from categorical assay outcomes.
export const PLAQUE_EOP_METHOD = Object.freeze({
  id: 'plaque-count-eop',
  version: '1',
  implementation: 'Independent Poisson plaque-count rates with known plated exposures; central exact conditional binomial intervals transformed to the rate ratio.',
});
export const PLAQUE_EOP_LIMITS = Object.freeze({
  bytes: 2_000_000, plates: 2048, comparisons: 256, countPerPlate: 1_000_000,
  totalPlaques: 2_000_000, tailSteps: 20_000_000, confidenceMin: 0.5, confidenceMax: 0.999,
});
export interface PlaqueEopPlate {
  plateId: string; phageId: string; batchId: string; condition: string; hostId: string;
  count: number; dilution: number; volumeMl: number;
}
export interface PlaqueEopComparison {
  phageId: string; batchId: string; condition: string; hostId: string; referenceHostId: string;
}
export interface PlaqueEopInput {
  format: 'phage-explorer-plaque-eop-input'; version: 1; title: string;
  provenance: { kind: 'user-supplied' | 'synthetic'; source: string; reference: string | null; license: string };
  csv: string;
  comparisons: PlaqueEopComparison[];
  options: { confidenceLevel: number };
}
export interface PlaqueEopSample {
  plateIds: string[]; plates: number;
  /** Null is unobserved; zero is an observed exact count. */
  count: number | null; exposureMl: number | null; titerPFUPerMl: number | null;
}
export type PlaqueEopStatus = 'estimated' | 'zero-target' | 'missing-target' | 'missing-reference' | 'missing-both' | 'zero-reference';
export interface PlaqueEopResultRow extends PlaqueEopComparison {
  status: PlaqueEopStatus; target: PlaqueEopSample; reference: PlaqueEopSample;
  eop: number | null;
  interval: { confidenceLevel: number; lower: number; upper: number; method: 'conditional-exact-poisson-ratio' } | null;
  reason: string;
}
export interface PlaqueEopResult {
  plates: PlaqueEopPlate[]; comparisons: PlaqueEopResultRow[]; totalPlates: number;
  usedPlateIds: string[]; unusedPlateIds: string[]; assumptions: string[];
}
export interface PlaqueEopExperiment { input: PlaqueEopInput; result: PlaqueEopResult; record: AnalysisRecord }

const EOP_COLUMNS = ['plate_id', 'phage_id', 'batch_id', 'condition', 'host_id', 'plaque_count', 'dilution_fraction', 'volume_ml'];
const EOP_ASSUMPTIONS = [
  'Exact uncensored plaque counts are supplied by the user; attribution and labels do not independently verify the observations.',
  'Technical plates are pooled only within the same phage, batch, condition and host. Each group assumes independent Poisson counts from a common titer with fixed dilution and plated volume.',
  'Each target uses the reference host from the exact same phage, batch and condition. Distinct batches and conditions are never pooled into a biological replicate estimate.',
  'The central exact conditional interval covers counting variation under this model. It excludes biological variation, pipetting or dilution uncertainty, overdispersion, and censoring or selection of countable plates.',
  'Intervals are marginal for each comparison; shared reference plates make comparisons correlated. They are not simultaneous confidence bounds or a significance screen.',
  'EOP is a measured target-to-reference plaque-titer ratio under the recorded conditions. Zero observed target plaques is not proof of absolute resistance, and no result predicts untested hosts, mixture compatibility, in-vivo efficacy or safety.',
];
function eopObject(value: unknown, name: string, keys: readonly string[]): Record<string, unknown> {
  const v = record(value, name);
  if (![Object.prototype, null].includes(Object.getPrototypeOf(v)) || Object.keys(v).some(k => !keys.includes(k))) {
    throw new Error(name + ' contains unsupported fields or is not a plain object.');
  }
  return v;
}
function eopAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('Plaque EOP analysis was cancelled.');
}
function eopBytes(content: unknown): string {
  if (typeof content !== 'string' || content.length > PLAQUE_EOP_LIMITS.bytes ||
    new TextEncoder().encode(content).length > PLAQUE_EOP_LIMITS.bytes) throw new Error('Plaque EOP input exceeds the 2 MB UTF-8 limit.');
  return content;
}
function eopNumber(value: unknown, name: string, low: number, high: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < low || value > high) {
    throw new Error(name + ' must be a finite number from ' + low + ' to ' + high + '.');
  }
  return value;
}

/** Strict, bounded CSV/TSV; blank, censored and fractional counts are never interpreted as zero. */
export function parsePlaqueEopCSV(content: string): PlaqueEopPlate[] {
  const source = eopBytes(content).replace(/^\uFEFF/, '');
  const delimiter = source.split(/\r?\n/, 1)[0].includes('\t') ? '\t' : ',';
  const records: string[][] = [];
  let cells: string[] = [], field = '', state: 'plain' | 'quoted' | 'closed' = 'plain';
  const finish = () => {
    cells.push(field); field = '';
    if (cells.length !== 1 || cells[0] !== '') records.push(cells);
    cells = [];
    if (records.length > PLAQUE_EOP_LIMITS.plates + 1) throw new Error('Provide at most 2048 plaque plates.');
  };
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (state === 'quoted') {
      if (ch === '"') {
        if (source[i + 1] === '"') { field += '"'; i++; } else state = 'closed';
      } else field += ch;
      continue;
    }
    if (ch === delimiter) { cells.push(field); field = ''; state = 'plain'; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i++;
      finish(); state = 'plain';
    } else if (ch === '"' && !field && state === 'plain') state = 'quoted';
    else {
      if (state === 'closed' || ch === '"') throw new Error('Malformed plaque CSV quoting.');
      field += ch;
    }
    if (cells.length >= EOP_COLUMNS.length) throw new Error('Plaque CSV contains too many columns.');
  }
  if (state === 'quoted') throw new Error('Malformed plaque CSV: unterminated quoted field.');
  if (field || cells.length || state === 'closed') finish();
  const header = records.shift()?.map(v => v.trim());
  if (!header || header.length !== EOP_COLUMNS.length || header.some((v, i) => v !== EOP_COLUMNS[i])) {
    throw new Error('Expected plaque CSV/TSV header: ' + EOP_COLUMNS.join(','));
  }
  const ids = new Set<string>();
  let totalPlaques = 0;
  const rows = records.map((values, i): PlaqueEopPlate => {
    if (values.length !== EOP_COLUMNS.length) throw new Error('Plaque record ' + (i + 2) + ' requires eight columns.');
    const rawCount = values[5].trim();
    // Validate the integer text before conversion: underflow or decimal rounding
    // must never turn an expressed nonzero/fractional count into an observation.
    if (!/^\d+$/.test(rawCount)) throw new Error('Plaque count must contain decimal digits for an exact nonnegative integer; missing or censored counts are unsupported.');
    const numberCell = (index: number, name: string, low: number, high: number) => {
      const raw = values[index].trim();
      if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)) {
        throw new Error('Plaque record ' + (i + 2) + ': ' + name + ' must be an explicit nonnegative number; censored or missing counts are unsupported.');
      }
      return eopNumber(Number(raw), name, low, high);
    };
    const row: PlaqueEopPlate = {
      plateId: text(values[0], 'Plate ID'), phageId: text(values[1], 'Phage ID'),
      batchId: text(values[2], 'Batch ID'), condition: text(values[3], 'Assay condition', 500),
      hostId: text(values[4], 'Host strain ID'),
      count: eopNumber(Number(rawCount), 'Plaque count', 0, PLAQUE_EOP_LIMITS.countPerPlate),
      dilution: numberCell(6, 'Dilution fraction', 1e-12, 1),
      volumeMl: numberCell(7, 'Plated volume (mL)', 1e-6, 10),
    };
    if (!Number.isSafeInteger(row.count)) throw new Error('Plaque count must be an exact integer.');
    if (ids.has(row.plateId)) throw new Error('Duplicate plate ID: a physical plate cannot be counted twice.');
    ids.add(row.plateId); totalPlaques += row.count;
    if (totalPlaques > PLAQUE_EOP_LIMITS.totalPlaques) throw new Error('Plaque EOP input exceeds the 2000000 total-count numerical bound.');
    return row;
  });
  return rows.sort((a, b) => compare(a.plateId, b.plateId));
}
export function validatePlaqueEopInput(value: unknown): PlaqueEopInput {
  const v = eopObject(value, 'Plaque EOP input', ['format', 'version', 'title', 'provenance', 'csv', 'comparisons', 'options']);
  if (v.format !== 'phage-explorer-plaque-eop-input' || v.version !== 1) throw new Error('Unsupported plaque EOP input format/version.');
  const p = eopObject(v.provenance, 'Plaque EOP provenance', ['kind', 'source', 'reference', 'license']);
  if (p.kind !== 'user-supplied' && p.kind !== 'synthetic') throw new Error('Declare user-supplied or synthetic plaque provenance.');
  const options = eopObject(v.options, 'Plaque EOP options', ['confidenceLevel']);
  const confidenceLevel = eopNumber(options.confidenceLevel, 'Confidence level', PLAQUE_EOP_LIMITS.confidenceMin, PLAQUE_EOP_LIMITS.confidenceMax);
  if (!Array.isArray(v.comparisons) || !v.comparisons.length || v.comparisons.length > PLAQUE_EOP_LIMITS.comparisons) {
    throw new Error('Provide 1–256 explicit target/reference comparisons.');
  }
  const identities = new Set<string>();
  const comparisons = Array.from(v.comparisons, raw => {
    const c = eopObject(raw, 'Plaque EOP comparison', ['phageId', 'batchId', 'condition', 'hostId', 'referenceHostId']);
    const comparison: PlaqueEopComparison = {
      phageId: text(c.phageId, 'Phage ID'), batchId: text(c.batchId, 'Batch ID'),
      condition: text(c.condition, 'Assay condition', 500), hostId: text(c.hostId, 'Target host ID'),
      referenceHostId: text(c.referenceHostId, 'Reference host ID'),
    };
    if (comparison.hostId === comparison.referenceHostId) throw new Error('Target and reference hosts must differ; the same plates are not independent Poisson samples.');
    const identity = key(comparison.phageId, comparison.batchId, comparison.condition, comparison.hostId, comparison.referenceHostId);
    if (identities.has(identity)) throw new Error('Duplicate plaque EOP comparison.');
    identities.add(identity); return comparison;
  }).sort((a, b) => compare(key(a.phageId, a.batchId, a.condition, a.hostId, a.referenceHostId),
    key(b.phageId, b.batchId, b.condition, b.hostId, b.referenceHostId)));
  const input: PlaqueEopInput = {
    format: 'phage-explorer-plaque-eop-input', version: 1, title: text(v.title, 'Plaque EOP title', 500),
    provenance: { kind: p.kind, source: text(p.source, 'Plaque observation source', 2000),
      reference: p.reference === null ? null : text(p.reference, 'Plaque reference', 2000), license: text(p.license, 'Plaque data license', 1000) },
    csv: eopBytes(v.csv), comparisons, options: { confidenceLevel },
  };
  eopBytes(JSON.stringify(input));
  parsePlaqueEopCSV(input.csv);
  return input;
}
export function parsePlaqueEopInput(content: string): PlaqueEopInput {
  return validatePlaqueEopInput(JSON.parse(eopBytes(content).replace(/^\uFEFF/, '')));
}

function eopSum(values: readonly number[]): number {
  let sum = 0, correction = 0;
  for (const value of values) {
    const next = sum + value;
    correction += Math.abs(sum) >= Math.abs(value) ? (sum - next) + value : (value - next) + sum;
    sum = next;
  }
  return sum + correction;
}
/** Remainder in log(n!) = (n+1/2)log(n)-n+log(2*pi)/2 + remainder. */
function eopStirlingRemainder(n: number): number {
  if (n < 16) {
    let factorialLog = 0;
    for (let i = 2; i <= n; i++) factorialLog += Math.log(i);
    return factorialLog - (n + 0.5) * Math.log(n) + n - 0.5 * Math.log(2 * Math.PI);
  }
  const inverse = 1 / n, squared = inverse * inverse;
  return inverse * (1 / 12 + squared * (-1 / 360 + squared * (1 / 1260 + squared * (-1 / 1680 + squared / 1188))));
}
/** Stable a*log(a/b)+b-a, avoiding cancellation close to a=b. */
function eopDevianceHalf(a: number, b: number): number {
  if (Math.abs(a - b) < 0.1 * (a + b)) {
    const v = (a - b) / (a + b), squared = v * v;
    let sum = (a - b) * v, term = 2 * a * v;
    for (let j = 1; j < 32; j++) {
      term *= squared;
      const next = sum + term / (2 * j + 1);
      if (next === sum) break;
      sum = next;
    }
    return sum;
  }
  return a * Math.log(a / b) + b - a;
}
function eopLogBinomialMass(n: number, x: number, p: number): number {
  if (x === 0) return n * Math.log1p(-p);
  if (x === n) return n * Math.log(p);
  return eopStirlingRemainder(n) - eopStirlingRemainder(x) - eopStirlingRemainder(n - x)
    - eopDevianceHalf(x, n * p) - eopDevianceHalf(n - x, n * (1 - p))
    - 0.5 * Math.log(2 * Math.PI * x * (1 - x / n));
}
/**
 * Central Clopper–Pearson lower probability: P_p(X >= count)=alpha/2.
 * Only the decreasing upper tail is summed (p<=count/n). A geometric bound on
 * the omitted terms limits relative tail error; no Gaussian approximation.
 * Conditioning two independent Poisson samples on their total gives this binomial.
 */
function eopLowerProbability(n: number, count: number, tail: number, charge: () => void): number {
  if (count === 0) return 0;
  if (count === 1) return -Math.expm1(Math.log1p(-tail) / n);
  if (count === n) return Math.exp(Math.log(tail) / n);
  const target = Math.log(tail);
  let lo = 0, hi = count / n;
  for (let iteration = 0; iteration < 80; iteration++) {
    charge();
    const p = (lo + hi) / 2;
    if (p === lo || p === hi) break;
    let sum = 1, term = 1, remainder = 0;
    for (let j = count; j < n; j++) {
      charge();
      const ratio = (n - j) / (j + 1) * p / (1 - p);
      // Subsequent ratios only decrease, so this bounds all omitted terms.
      if (ratio < 1 && term * ratio / (1 - ratio) <= sum * 1e-14) {
        remainder = term * ratio / (1 - ratio); break;
      }
      term *= ratio; sum += term;
    }
    // Use the tail's upper bound so the returned lower endpoint stays outward.
    const probability = eopLogBinomialMass(n, count, p) + Math.log(sum + remainder);
    if (probability < target) lo = p; else hi = p;
    if (hi - lo <= 2 * Number.EPSILON * hi) break;
  }
  // Choose the outward endpoint of the numerical bracket.
  return lo;
}
function eopAssemble(input: PlaqueEopInput, intervalFor: (x: number, y: number, scale: number, index: number) => NonNullable<PlaqueEopResultRow['interval']>, signal?: AbortSignal): PlaqueEopResult {
  eopAbort(signal);
  const plates = parsePlaqueEopCSV(input.csv);
  const groups = new Map<string, PlaqueEopPlate[]>();
  for (const plate of plates) {
    const id = key(plate.phageId, plate.batchId, plate.condition, plate.hostId);
    const group = groups.get(id) ?? []; group.push(plate); groups.set(id, group);
  }
  const used = new Set<string>();
  const sample = (comparison: PlaqueEopComparison, hostId: string): PlaqueEopSample => {
    const group = groups.get(key(comparison.phageId, comparison.batchId, comparison.condition, hostId)) ?? [];
    group.forEach(p => used.add(p.plateId));
    if (!group.length) return { plateIds: [], plates: 0, count: null, exposureMl: null, titerPFUPerMl: null };
    const count = group.reduce((sum, p) => sum + p.count, 0), exposureMl = eopSum(group.map(p => p.dilution * p.volumeMl));
    return { plateIds: group.map(p => p.plateId), plates: group.length, count, exposureMl, titerPFUPerMl: count / exposureMl };
  };
  const comparisons = input.comparisons.map((comparison, index): PlaqueEopResultRow => {
    eopAbort(signal);
    const target = sample(comparison, comparison.hostId), reference = sample(comparison, comparison.referenceHostId);
    const unavailable = (status: PlaqueEopStatus, reason: string): PlaqueEopResultRow =>
      ({ ...comparison, target, reference, status, eop: null, interval: null, reason });
    if (!target.plates && !reference.plates) return unavailable('missing-both', 'No target or reference plates match this phage, batch and condition.');
    if (!target.plates) return unavailable('missing-target', 'No target plates match this phage, batch and condition; an unobserved target is not a zero count.');
    if (!reference.plates) return unavailable('missing-reference', 'No reference-host plates match this phage, batch and condition.');
    if (reference.count === 0) return unavailable('zero-reference', 'Matched reference plates contain zero plaques, so a finite reference-normalized estimate is unavailable.');
    const x = target.count!, y = reference.count!, scale = reference.exposureMl! / target.exposureMl!;
    const eop = (x / y) * scale, interval = intervalFor(x, y, scale, index);
    if (![eop, interval.lower, interval.upper].every(Number.isFinite) || interval.lower < 0 ||
      interval.lower > eop || interval.upper < eop) throw new Error('Plaque EOP interval has invalid finite numerical bounds.');
    return { ...comparison, target, reference, status: x === 0 ? 'zero-target' : 'estimated', eop, interval,
      reason: x === 0 ? 'Zero plaques were observed on the target; the upper confidence bound remains positive.' :
        'Target and matched reference titers are estimated from their total exact counts divided by total plated exposure.' };
  });
  return { plates, comparisons, totalPlates: plates.length, usedPlateIds: [...used].sort(compare),
    unusedPlateIds: plates.filter(p => !used.has(p.plateId)).map(p => p.plateId), assumptions: [...EOP_ASSUMPTIONS] };
}
function eopCompute(input: PlaqueEopInput, signal?: AbortSignal): PlaqueEopResult {
  const probabilities = new Map<string, number>();
  let steps = 0;
  const charge = () => {
    if (++steps > PLAQUE_EOP_LIMITS.tailSteps) throw new Error('Plaque EOP exact-interval work limit exceeded; analyze fewer distinct comparisons at once.');
    if (steps % 512 === 0) eopAbort(signal);
  };
  const lowerProbability = (n: number, count: number) => {
    const cache = n + ':' + count;
    if (!probabilities.has(cache)) probabilities.set(cache, eopLowerProbability(n, count, (1 - input.options.confidenceLevel) / 2, charge));
    return probabilities.get(cache)!;
  };
  return eopAssemble(input, (x, y, scale) => {
    const n = x + y, lowerP = lowerProbability(n, x), lowerQ = lowerProbability(n, y);
    const lower = scale * lowerP / (1 - lowerP);
    // Analytic zero-target form avoids subtracting two probabilities close to one.
    const upper = x === 0 ? scale * Math.expm1(-Math.log((1 - input.options.confidenceLevel) / 2) / y) : scale * (1 - lowerQ) / lowerQ;
    return { confidenceLevel: input.options.confidenceLevel, lower, upper, method: 'conditional-exact-poisson-ratio' };
  }, signal);
}
function eopRecordOptions(input: PlaqueEopInput, result: PlaqueEopResult) {
  const demo = input.provenance.kind === 'synthetic', limitations = [...EOP_ASSUMPTIONS];
  const comparisonCoverage = { available: result.comparisons.filter(c => c.eop !== null).length, total: result.comparisons.length, unit: 'records' as const };
  const plateCoverage = { available: result.plates.length, total: result.plates.length, unit: 'records' as const };
  const assumptions = ['Author-declared synthetic plaque counts; these demonstrate arithmetic and do not constitute experimental evidence.'];
  const eop: AnalysisField = demo
    ? { kind: 'demo', label: 'Synthetic plaque EOP comparisons and exact conditional intervals', value: analysisJson(result), units: 'records',
      coverage: comparisonCoverage, limitations, assumptions }
    : { kind: 'fitted-estimate', label: 'Measured plaque EOP comparisons and exact conditional intervals', value: analysisJson(result), units: 'records',
      coverage: comparisonCoverage, limitations, fit: { dataInput: 'plaqueAssay',
        objective: 'Independent Poisson count maximum likelihood per matched group; each available comparison contains its own central exact conditional confidence interval. There is no single interval for this whole table.',
        uncertainty: { kind: 'not-estimated' } } };
  const plateField: AnalysisField = demo
    ? { kind: 'demo', label: 'Complete supplied synthetic plaque plates', value: analysisJson(result.plates), units: 'records',
      coverage: plateCoverage, limitations, assumptions }
    : { kind: 'observation', label: 'Complete supplied exact-count plaque plates', value: analysisJson(result.plates), units: 'records',
      coverage: plateCoverage, limitations, sourceInput: 'plaqueAssay' };
  return { method: PLAQUE_EOP_METHOD,
    inputs: [{ id: 'plaqueAssay', accession: null, source: demo ? 'demo' as const : 'local' as const,
      description: 'Original supplied plaque-count table, explicit matched comparisons, attribution and confidence level.', data: analysisJson(input) }],
    parameters: { confidenceLevel: input.options.confidenceLevel }, seed: null,
    references: [
      { id: 'assay-source', version: 'author-supplied', description: input.provenance.source + '; reference ' + (input.provenance.reference ?? 'not supplied') + '; license ' + input.provenance.license },
      { id: 'plaque-efficiency-definition', version: 'Mirzaei-Nilsson-2015', description: 'https://doi.org/10.1371/journal.pone.0118557; EOP compares plaque titers on target and reference hosts; spot clearing alone does not provide this measurement.' },
      { id: 'exact-conditional-rate-ratio', version: 'central-Clopper-Pearson-1934', description: 'https://stat.ethz.ch/R-manual/R-devel/library/stats/html/poisson.test.html and https://doi.org/10.1093/biomet/26.4.404; conditional binomial central interval, transformed by reference/target plated exposure.' },
    ], fields: { eop, plates: plateField } };
}
export async function createPlaqueEopExperiment(value: unknown, signal?: AbortSignal): Promise<PlaqueEopExperiment> {
  eopAbort(signal);
  const input = validatePlaqueEopInput(value), result = eopCompute(input, signal);
  const record = await createAnalysisRecord(eopRecordOptions(input, result));
  eopAbort(signal);
  return { input, result, record };
}
export async function replayPlaqueEopExperiment(content: string, signal?: AbortSignal): Promise<PlaqueEopExperiment> {
  eopAbort(signal);
  const saved = await parseAnalysisRecord(content, { methodId: PLAQUE_EOP_METHOD.id, methodVersion: PLAQUE_EOP_METHOD.version });
  if (saved.inputs.length !== 1 || saved.inputs[0].id !== 'plaqueAssay') throw new Error('Plaque EOP replay requires one embedded original assay input.');
  const fresh = await createPlaqueEopExperiment(saved.inputs[0].data, signal);
  if (serializeAnalysisRecord(fresh.record) !== serializeAnalysisRecord(saved)) {
    throw new Error('Recomputed plaque EOP counts, exposures, intervals, attribution or interpretation differ from the saved evidence.');
  }
  return fresh;
}
/** Only accepted records belong here; imported records must first pass asynchronous replay. */
export function plaqueEopResultFromRecord(record: AnalysisRecord): PlaqueEopResult {
  const input = eopRecordInput(record), result = eopCompute(input);
  eopAssertRecordProjection(record, input, result);
  return result;
}
function eopRecordInput(record: AnalysisRecord): PlaqueEopInput {
  if (record.method.id !== PLAQUE_EOP_METHOD.id || record.method.version !== PLAQUE_EOP_METHOD.version ||
    record.inputs.length !== 1 || record.inputs[0].id !== 'plaqueAssay') throw new Error('Expected accepted plaque EOP evidence.');
  return validatePlaqueEopInput(record.inputs[0].data);
}
function eopAssertRecordProjection(record: AnalysisRecord, input: PlaqueEopInput, result: PlaqueEopResult): void {
  const expected = eopRecordOptions(input, result);
  const semantic = { method: record.method, inputs: record.inputs.map(({ sha256: _sha, ...v }) => v),
    parameters: record.parameters, seed: record.seed, references: record.references, fields: record.fields };
  if (JSON.stringify(analysisJson(semantic)) !== JSON.stringify(analysisJson(expected))) {
    throw new Error('Plaque EOP record differs from its recomputed observations, comparisons or interpretation.');
  }
}
export function exportPlaqueEopTsv(record: AnalysisRecord, section: 'comparisons' | 'plates' = 'comparisons'): string {
  const result = plaqueEopResultFromRecord(record), input = validatePlaqueEopInput(record.inputs[0].data);
  return eopFormatTsv(record, input, result, section);
}
/**
 * Cheap transport binding for TSV produced in an owned analysis worker.
 * Requires an accepted/replayed record whose checksums and request identity were
 * already verified. Reprojects every observation/estimate/status and metadata,
 * but deliberately does not certify or recompute the saved interval quantiles.
 * Use exportPlaqueEopTsv or replay for independent numerical verification.
 */
export function validatePlaqueEopTsvProjection(record: AnalysisRecord, section: 'comparisons' | 'plates', content: string): void {
  const input = eopRecordInput(record);
  const value = eopObject(record.fields.eop?.value, 'Plaque EOP result',
    ['plates', 'comparisons', 'totalPlates', 'usedPlateIds', 'unusedPlateIds', 'assumptions']);
  if (!Array.isArray(value.comparisons) || value.comparisons.length !== input.comparisons.length) {
    throw new Error('Plaque EOP projection requires every requested comparison.');
  }
  const suppliedRows = value.comparisons;
  const result = eopAssemble(input, (_x, _y, _scale, index) => {
    const row = eopObject(suppliedRows[index], 'Plaque EOP comparison result',
      ['phageId', 'batchId', 'condition', 'hostId', 'referenceHostId', 'status', 'target', 'reference', 'eop', 'interval', 'reason']);
    const interval = eopObject(row.interval, 'Plaque EOP interval', ['confidenceLevel', 'lower', 'upper', 'method']);
    if (interval.confidenceLevel !== input.options.confidenceLevel || interval.method !== 'conditional-exact-poisson-ratio' ||
      typeof interval.lower !== 'number' || typeof interval.upper !== 'number') throw new Error('Plaque EOP interval projection differs.');
    return { confidenceLevel: input.options.confidenceLevel, lower: interval.lower, upper: interval.upper, method: 'conditional-exact-poisson-ratio' };
  });
  eopAssertRecordProjection(record, input, result);
  if (typeof content !== 'string' || content !== eopFormatTsv(record, input, result, section)) {
    throw new Error('Plaque EOP TSV differs from the complete accepted record projection.');
  }
}
function eopFormatTsv(record: AnalysisRecord, input: PlaqueEopInput, result: PlaqueEopResult, section: 'comparisons' | 'plates'): string {
  if (section !== 'comparisons' && section !== 'plates') throw new Error('Plaque EOP TSV section must be comparisons or plates.');
  const cell = (value: unknown): string => {
    const raw = value === null ? 'NA' : typeof value === 'string' && /^[=+\-@]/.test(value) ? "'" + value : String(value);
    return /[\t\r\n"]/.test(raw) ? '"' + raw.replace(/"/g, '""') + '"' : raw;
  };
  const metadata = [
    '# method=' + record.method.id + '; version=' + record.method.version + '; result=' + record.resultId,
    '# title=' + JSON.stringify(input.title) + '; provenance=' + JSON.stringify(input.provenance),
    '# exposure_ml=sum(dilution_fraction*volume_ml); titer_pfu_per_ml=sum(plaque_count)/exposure_ml; eop=target_titer/reference_titer',
    '# interval=central exact conditional Poisson rate ratio (Clopper-Pearson); confidence_level=' + input.options.confidenceLevel + '; NA=unavailable, not zero',
    '# unused_plate_ids=' + JSON.stringify(result.unusedPlateIds),
    ...result.assumptions.map(a => '# limitation=' + JSON.stringify(a)),
  ];
  if (section === 'plates') {
    return [...metadata, EOP_COLUMNS.join('\t') + '\texposure_ml\tused_in_comparison',
      ...result.plates.map(p => [p.plateId, p.phageId, p.batchId, p.condition, p.hostId, p.count, p.dilution, p.volumeMl,
        p.dilution * p.volumeMl, result.usedPlateIds.includes(p.plateId)].map(cell).join('\t'))].join('\n') + '\n';
  }
  const header = ['phage_id', 'batch_id', 'condition', 'host_id', 'reference_host_id', 'status',
    'target_plates', 'target_plate_ids', 'target_count', 'target_exposure_ml', 'target_titer_pfu_per_ml',
    'reference_plates', 'reference_plate_ids', 'reference_count', 'reference_exposure_ml', 'reference_titer_pfu_per_ml',
    'eop', 'confidence_level', 'eop_lower', 'eop_upper', 'interval_method', 'reason'];
  return [...metadata, header.join('\t'), ...result.comparisons.map(c => [c.phageId, c.batchId, c.condition, c.hostId, c.referenceHostId, c.status,
    c.target.plates, JSON.stringify(c.target.plateIds), c.target.count, c.target.exposureMl, c.target.titerPFUPerMl,
    c.reference.plates, JSON.stringify(c.reference.plateIds), c.reference.count, c.reference.exposureMl, c.reference.titerPFUPerMl,
    c.eop, input.options.confidenceLevel, c.interval?.lower ?? null, c.interval?.upper ?? null, c.interval?.method ?? null, c.reason].map(cell).join('\t'))].join('\n') + '\n';
}
export function createPlaqueEopTemplate(): PlaqueEopInput {
  return { format: 'phage-explorer-plaque-eop-input', version: 1, title: 'Synthetic matched plaque EOP example',
    provenance: { kind: 'synthetic', source: 'Hand-specified synthetic technical plates, including an observed zero and an unobserved target; not laboratory data.', reference: null, license: 'CC0-1.0' },
    csv: EOP_COLUMNS.join(',') + '\nt1,P1,B1,example-condition,target,10,0.1,0.1\nt2,P1,B1,example-condition,target,20,0.2,0.1\nr1,P1,B1,example-condition,reference,100,0.1,0.1\nz1,P1,B1,example-condition,zero-target,0,0.1,0.1\n',
    comparisons: ['target', 'zero-target', 'unobserved-target'].map(hostId => ({ phageId: 'P1', batchId: 'B1', condition: 'example-condition', hostId, referenceHostId: 'reference' })),
    options: { confidenceLevel: 0.95 } };
}
