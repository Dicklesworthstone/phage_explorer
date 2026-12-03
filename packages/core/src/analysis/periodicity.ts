/** Bounded, portable binary-encoding lag associations. These are composition
 * scores, not exact tandem-repeat calls or calibrated biological predictions.
 */
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';

export type PeriodicityEncoding = 'gc' | 'purine';
export const PERIODICITY_METHOD = Object.freeze({ id: 'sequence-periodicity', version: '1', implementation: 'typescript' });
export const PERIODICITY_LIMITS = Object.freeze({ sequenceBases: 1_000_000, windowBases: 65_536,
  periods: 1024, windows: 20_000, cells: 200_000, pairComparisons: 250_000_000, recordBytes: 10 * 1024 * 1024 });
export interface PeriodicityOptions {
  encoding: PeriodicityEncoding;
  windowSize: number;
  stepSize: number;
  minPeriod: number;
  maxPeriod: number;
  minValidPairs: number;
  candidateThreshold: number;
  maxTopPeriods: number;
  maxCandidates: number;
}
export const DEFAULT_PERIODICITY_OPTIONS: Readonly<PeriodicityOptions> = Object.freeze({
  encoding: 'purine', windowSize: 2048, stepSize: 512, minPeriod: 2, maxPeriod: 80,
  minValidPairs: 128, candidateThreshold: 0.65, maxTopPeriods: 10, maxCandidates: 12,
});
export interface PeriodicitySpectrum {
  encoding: PeriodicityEncoding;
  genomeLength: number;
  windowSize: number;
  stepSize: number;
  minPeriod: number;
  maxPeriod: number;
  /** Row labels (lag in base pairs). */
  periods: number[];
  /** Column labels (zero-based complete-window starts). */
  windowStarts: number[];
  /** Row-major positive scores in [0,1]; null means insufficient resolved pairs. */
  values: Array<number | null>;
  /** Resolved A/C/G/T pairs at each row-major cell, before the minimum-pair rule. */
  validPairs: number[];
  rows: number;
  cols: number;
  min: number;
  max: number;
}
export interface PeriodicitySummaryPeriod {
  period: number;
  meanScore: number;
  maxScore: number;
  validWindows: number;
  totalWindows: number;
}
export interface PeriodicityRepeatCandidate {
  period: number;
  start: number;
  end: number;
  peakScore: number;
}
export interface PeriodicityAnalysis {
  parameters: PeriodicityOptions;
  sequenceLength: number;
  resolvedBases: number;
  coordinateSystem: 'zero-based-half-open';
  spectrum: PeriodicitySpectrum;
  topPeriods: PeriodicitySummaryPeriod[];
  candidates: PeriodicityRepeatCandidate[];
  /** All merged candidate intervals, before retaining the first maxCandidates. */
  candidateCount: number;
  omittedCandidates: number;
}
export type PeriodicityConfig = Partial<PeriodicityOptions>;
export interface PeriodicityRequest {
  sequence: string;
  source: { name: string; accession: string | null; source: 'local' | 'catalog' };
  options: PeriodicityOptions;
}
export interface PeriodicityWorkResult {
  request: PeriodicityRequest;
  analysis: PeriodicityAnalysis;
  record: AnalysisRecord;
}

const REFERENCES = [{ id: 'phage-explorer-binary-lag-conventions', version: '1',
  description: 'Complete linear windows; positive part of the uncentered mean product of binary base encodings, with explicit resolved-pair coverage. No empirical calibration.' }];
const LIMITATIONS = [
  'GC encoding maps G/C to +1 and A/T to -1; purine encoding maps A/G to +1 and C/T to -1. IUPAC ambiguity is excluded pairwise without joining bases across a gap.',
  'The score is max(0, sum of pair products / resolved pair count), rounded to Float32. It is uncentered: a compositionally uniform window can score 1 at many lags without establishing an exact repeat.',
  'Cells with fewer than minValidPairs resolved pairs are null, not zero. Valid anticorrelation is clipped to zero. Means use only available windows; a wholly unavailable lag is not ranked.',
  'Only complete linear windows are sampled. Requested window and step sizes are retained; shorter inputs produce no windows. Coordinates are zero-based and half-open; no circular-origin comparison is performed.',
  'Lags are ranked by 0.7 times mean score plus 0.3 times maximum score, then smaller lag. Positive window peaks meeting the threshold use smaller lag to break ties.',
  'Overlapping or touching qualifying windows whose chosen lags differ by at most one are merged. The stronger peak supplies the merged lag, with the earlier lag retained on equal peaks. Only the first maxCandidates merged intervals are retained; omittedCandidates reports the rest.',
  'Candidate intervals and lag labels are descriptive sequence scores, not exact tandem repeats, confidence estimates, structural measurements or evidence of a biological mechanism.',
];
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (value: object): string => Object.keys(value).sort().join('|');
const same = (a: unknown, b: unknown): boolean => JSON.stringify(analysisJson(a)) === JSON.stringify(analysisJson(b));
const abort = (signal?: AbortSignal): void => {
  if (signal?.aborted) throw new DOMException('Periodicity analysis cancelled.', 'AbortError');
};
function integer(value: unknown, low: number, high: number, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < low || value > high) {
    throw new Error(name + ' must be an integer from ' + low + ' to ' + high + '.');
  }
  return value;
}
/** Resolve defaults once. Explicit unsupported settings are rejected, never clamped. */
export function resolvePeriodicityOptions(value: unknown = {}): PeriodicityOptions {
  if (!object(value) || Object.keys(value).some(key => !Object.hasOwn(DEFAULT_PERIODICITY_OPTIONS, key) || value[key] === null)) {
    throw new Error('Unsupported periodicity options.');
  }
  const encoding = value.encoding ?? DEFAULT_PERIODICITY_OPTIONS.encoding;
  if (encoding !== 'gc' && encoding !== 'purine') throw new Error('Periodicity encoding must be gc or purine.');
  const windowSize = integer(value.windowSize ?? DEFAULT_PERIODICITY_OPTIONS.windowSize, 2, PERIODICITY_LIMITS.windowBases, 'Window size');
  const minPeriod = integer(value.minPeriod ?? Math.min(2, windowSize - 1), 1, windowSize - 1, 'Minimum period');
  const maxPeriod = integer(value.maxPeriod ?? Math.max(minPeriod, Math.min(80, windowSize - 1)), minPeriod, windowSize - 1, 'Maximum period');
  if (maxPeriod - minPeriod + 1 > PERIODICITY_LIMITS.periods) throw new Error('Periodicity allows at most 1024 distinct lags. Narrow the period range.');
  const candidateThreshold = value.candidateThreshold ?? DEFAULT_PERIODICITY_OPTIONS.candidateThreshold;
  if (typeof candidateThreshold !== 'number' || !Number.isFinite(candidateThreshold) || candidateThreshold < 0 || candidateThreshold > 1) {
    throw new Error('Candidate threshold must be a finite number from 0 to 1.');
  }
  return { encoding, windowSize,
    stepSize: integer(value.stepSize ?? Math.max(1, Math.floor(windowSize / 4)), 1, PERIODICITY_LIMITS.sequenceBases, 'Step size'),
    minPeriod, maxPeriod,
    minValidPairs: integer(value.minValidPairs ?? Math.min(128, windowSize - minPeriod), 1, windowSize - 1, 'Minimum valid pairs'),
    candidateThreshold,
    maxTopPeriods: integer(value.maxTopPeriods ?? 10, 1, 1000, 'Maximum ranked periods'),
    maxCandidates: integer(value.maxCandidates ?? 12, 0, 1000, 'Maximum candidates') };
}
function validateSequence(value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length > PERIODICITY_LIMITS.sequenceBases || /[^ACGTRYSWKMBDHVN]/i.test(value)) {
    throw new Error('Supply at most 1,000,000 IUPAC DNA bases without gaps or formatting characters. No sequence was truncated.');
  }
}
function dimensions(length: number, options: PeriodicityOptions): { rows: number; cols: number } {
  const cols = length < options.windowSize ? 0 : Math.floor((length - options.windowSize) / options.stepSize) + 1;
  const rows = cols ? options.maxPeriod - options.minPeriod + 1 : 0;
  if (cols > PERIODICITY_LIMITS.windows || rows * cols > PERIODICITY_LIMITS.cells) {
    throw new Error('Periodicity matrix limit exceeded. Increase the step size or narrow the period range; no partial result was accepted.');
  }
  const pairsPerWindow = rows * (2 * options.windowSize - options.minPeriod - options.maxPeriod) / 2;
  if (pairsPerWindow * cols > PERIODICITY_LIMITS.pairComparisons) {
    throw new Error('Periodicity work limit exceeded. Increase the step size or narrow the period range; no partial result was accepted.');
  }
  // Conservative allowance for pretty-printed values/counts, coordinates,
  // summaries, source metadata and the envelope, before allocating the matrix.
  const recordBytes = length + rows * cols * 64 + (rows + cols) * 24
    + Math.min(options.maxTopPeriods, rows) * 320 + Math.min(options.maxCandidates, cols) * 256 + 32768;
  if (recordBytes > PERIODICITY_LIMITS.recordBytes) {
    throw new Error('Periodicity output would exceed the portable record budget. Increase the step size or narrow the period range.');
  }
  return { rows, cols };
}
/** Capture exact bases and source text before any asynchronous hashing or work. */
export function validatePeriodicityRequest(value: unknown): PeriodicityRequest {
  if (!object(value) || keys(value) !== 'options|sequence|source' || !object(value.source)) throw new Error('Invalid periodicity request.');
  const source = value.source;
  const text = (item: unknown) => typeof item === 'string' && item.trim().length > 0
    && new TextEncoder().encode(item).length <= 2000 && !/[\u0000-\u001f\u007f-\u009f]/.test(item);
  if (keys(source) !== 'accession|name|source' || !text(source.name)
    || source.accession !== null && !text(source.accession) || !['local', 'catalog'].includes(source.source as string)) {
    throw new Error('Invalid periodicity source.');
  }
  validateSequence(value.sequence);
  if (!value.sequence.length) throw new Error('A periodicity experiment requires a nonempty genome.');
  const options = resolvePeriodicityOptions(value.options);
  dimensions(value.sequence.length, options);
  return { sequence: value.sequence, source: { ...source } as PeriodicityRequest['source'], options };
}
function encodeSequence(sequenceUpper: string, encoding: PeriodicityEncoding): Int8Array {
  const out = new Int8Array(sequenceUpper.length);
  for (let i = 0; i < sequenceUpper.length; i++) {
    const base = sequenceUpper[i];
    if (encoding === 'gc') {
      if (base === 'G' || base === 'C') out[i] = 1;
      else if (base === 'A' || base === 'T') out[i] = -1;
    } else {
      if (base === 'A' || base === 'G') out[i] = 1;
      else if (base === 'C' || base === 'T') out[i] = -1;
    }
  }
  return out;
}
/** Summaries use available observations only, and merging finishes before the
 * retention limit is applied. It cannot truncate the last retained interval.
 */
function summarize(spectrum: PeriodicitySpectrum, options: PeriodicityOptions): Pick<PeriodicityAnalysis,
  'topPeriods' | 'candidates' | 'candidateCount' | 'omittedCandidates'> {
  const { rows, cols, periods, values, windowStarts } = spectrum;
  const top: PeriodicitySummaryPeriod[] = [];
  const bestPeriods = new Int32Array(cols), bestScores = new Float32Array(cols);
  for (let row = 0; row < rows; row++) {
    let sum = 0, maximum = 0, validWindows = 0;
    for (let col = 0; col < cols; col++) {
      const value = values[row * cols + col];
      if (value === null) continue;
      sum += value; validWindows++; maximum = Math.max(maximum, value);
      if (value > bestScores[col]) { bestScores[col] = value; bestPeriods[col] = periods[row]; }
    }
    if (validWindows) top.push({ period: periods[row], meanScore: sum / validWindows,
      maxScore: maximum, validWindows, totalWindows: cols });
  }
  top.sort((a, b) => (b.meanScore * 0.7 + b.maxScore * 0.3) - (a.meanScore * 0.7 + a.maxScore * 0.3) || a.period - b.period);
  const candidates: PeriodicityRepeatCandidate[] = [];
  let pending: PeriodicityRepeatCandidate | null = null, candidateCount = 0;
  const flush = () => {
    if (!pending) return;
    candidateCount++;
    if (candidates.length < options.maxCandidates) candidates.push(pending);
    pending = null;
  };
  for (let col = 0; col < cols; col++) {
    const peakScore = bestScores[col];
    if (peakScore <= 0 || peakScore < options.candidateThreshold) continue;
    const start = windowStarts[col], end = start + options.windowSize, period = bestPeriods[col];
    if (pending && start <= pending.end && Math.abs(period - pending.period) <= 1) {
      pending.end = end;
      if (peakScore > pending.peakScore) { pending.peakScore = peakScore; pending.period = period; }
    } else { flush(); pending = { period, start, end, peakScore }; }
  }
  flush();
  return { topPeriods: top.slice(0, options.maxTopPeriods), candidates, candidateCount,
    omittedCandidates: candidateCount - candidates.length };
}

export function analyzePeriodicity(sequence: string, config: PeriodicityConfig = {}, signal?: AbortSignal): PeriodicityAnalysis {
  abort(signal); validateSequence(sequence);
  const options = resolvePeriodicityOptions(config), genomeLength = sequence.length;
  const { rows, cols } = dimensions(genomeLength, options);
  const encoded = encodeSequence(sequence.toUpperCase(), options.encoding);
  let resolvedBases = 0;
  for (const base of encoded) if (base !== 0) resolvedBases++;
  const spectrum: PeriodicitySpectrum = { encoding: options.encoding, genomeLength,
    windowSize: options.windowSize, stepSize: options.stepSize, minPeriod: options.minPeriod, maxPeriod: options.maxPeriod,
    periods: Array.from({ length: rows }, (_, row) => options.minPeriod + row),
    windowStarts: Array.from({ length: cols }, (_, col) => col * options.stepSize),
    values: Array<number | null>(rows * cols).fill(null), validPairs: Array<number>(rows * cols).fill(0),
    rows, cols, min: 0, max: 1 };
  for (let col = 0; col < cols; col++) {
    abort(signal);
    const start = spectrum.windowStarts[col];
    for (let row = 0; row < rows; row++) {
      if ((row & 15) === 0) abort(signal);
      const lag = spectrum.periods[row], end = start + options.windowSize - lag;
      let sum = 0, count = 0;
      for (let i = start; i < end; i++) {
        const a = encoded[i], b = encoded[i + lag];
        if (a === 0 || b === 0) continue;
        sum += a * b; count++;
      }
      const index = row * cols + col;
      spectrum.validPairs[index] = count;
      if (count >= options.minValidPairs) spectrum.values[index] = Math.fround(Math.max(0, sum / count));
    }
  }
  return { parameters: options, sequenceLength: genomeLength, resolvedBases, coordinateSystem: 'zero-based-half-open',
    spectrum, ...summarize(spectrum, options) };
}

export async function executePeriodicityRequest(value: PeriodicityRequest, signal?: AbortSignal): Promise<PeriodicityWorkResult> {
  abort(signal);
  const request = validatePeriodicityRequest(value), analysis = analyzePeriodicity(request.sequence, request.options, signal);
  const record = await createAnalysisRecord({ method: PERIODICITY_METHOD,
    inputs: [{ id: 'dnaSequence', accession: request.source.accession, source: request.source.source,
      description: request.source.name, data: analysisJson({ sequence: request.sequence, source: request.source }) }],
    parameters: analysisJson(request.options) as AnalysisRecord['parameters'], seed: null, references: REFERENCES,
    fields: { analysis: { kind: 'sequence-score', label: 'Windowed binary lag associations', units: 'records',
      coverage: { available: analysis.spectrum.values.filter(score => score !== null).length,
        total: analysis.spectrum.values.length, unit: 'records' }, limitations: LIMITATIONS, value: analysisJson(analysis) } } });
  abort(signal);
  return { request, analysis, record };
}

/** Check the envelope and internal summaries without claiming fresh numerical
 * verification. Raw pair scores are independently recomputed only during replay.
 */
function inspectRecord(record: AnalysisRecord): { request: PeriodicityRequest; analysis: PeriodicityAnalysis } {
  if (!same(record.method, PERIODICITY_METHOD) || record.inputs.length !== 1 || record.seed !== null
    || !same(record.references, REFERENCES) || keys(record.fields) !== 'analysis') throw new Error('Incompatible periodicity experiment.');
  const input = record.inputs[0];
  if (input.id !== 'dnaSequence' || !object(input.data) || keys(input.data) !== 'sequence|source') {
    throw new Error('A periodicity experiment requires its exact sequence and source.');
  }
  const request = validatePeriodicityRequest({ ...input.data, options: record.parameters });
  if (!same(request.options, record.parameters) || input.description !== request.source.name
    || input.accession !== request.source.accession || input.source !== request.source.source) throw new Error('Periodicity source or parameters differ from the saved input.');
  const field = record.fields.analysis, value = field.value;
  if (field.kind !== 'sequence-score' || field.label !== 'Windowed binary lag associations' || field.units !== 'records'
    || !same(field.limitations, LIMITATIONS) || !object(value)
    || keys(value) !== 'candidateCount|candidates|coordinateSystem|omittedCandidates|parameters|resolvedBases|sequenceLength|spectrum|topPeriods'
    || value.sequenceLength !== request.sequence.length || value.coordinateSystem !== 'zero-based-half-open'
    || !same(value.parameters, request.options) || !object(value.spectrum)) throw new Error('Invalid periodicity result envelope.');
  const spectrum = value.spectrum;
  const { rows, cols } = dimensions(request.sequence.length, request.options);
  if (keys(spectrum) !== 'cols|encoding|genomeLength|max|maxPeriod|min|minPeriod|periods|rows|stepSize|validPairs|values|windowSize|windowStarts'
    || spectrum.encoding !== request.options.encoding || spectrum.genomeLength !== request.sequence.length
    || spectrum.windowSize !== request.options.windowSize || spectrum.stepSize !== request.options.stepSize
    || spectrum.minPeriod !== request.options.minPeriod || spectrum.maxPeriod !== request.options.maxPeriod
    || spectrum.rows !== rows || spectrum.cols !== cols || spectrum.min !== 0 || spectrum.max !== 1
    || !Array.isArray(spectrum.periods) || spectrum.periods.length !== rows || spectrum.periods.some((lag, row) => lag !== request.options.minPeriod + row)
    || !Array.isArray(spectrum.windowStarts) || spectrum.windowStarts.length !== cols || spectrum.windowStarts.some((start, col) => start !== col * request.options.stepSize)
    || !Array.isArray(spectrum.values) || !Array.isArray(spectrum.validPairs)
    || spectrum.values.length !== rows * cols || spectrum.validPairs.length !== rows * cols) throw new Error('Invalid periodicity matrix or coordinates.');
  let available = 0;
  for (let index = 0; index < spectrum.values.length; index++) {
    const score = spectrum.values[index], count = spectrum.validPairs[index];
    const lag = request.options.minPeriod + Math.floor(index / cols);
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 || count > request.options.windowSize - lag
      || (count < request.options.minValidPairs ? score !== null
        : typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 1 || Math.fround(score) !== score)) {
      throw new Error('Invalid periodicity score or resolved-pair coverage.');
    }
    if (score !== null) available++;
  }
  let resolvedBases = 0;
  for (const base of request.sequence.toUpperCase()) if (base === 'A' || base === 'C' || base === 'G' || base === 'T') resolvedBases++;
  if (value.resolvedBases !== resolvedBases || !same(field.coverage, { available, total: rows * cols, unit: 'records' })) throw new Error('Invalid periodicity sequence or cell coverage.');
  const summary = summarize(spectrum as unknown as PeriodicitySpectrum, request.options);
  if (!same({ topPeriods: value.topPeriods, candidates: value.candidates, candidateCount: value.candidateCount,
    omittedCandidates: value.omittedCandidates }, summary)) throw new Error('Periodicity summaries differ from their saved matrix.');
  return { request, analysis: value as unknown as PeriodicityAnalysis };
}

export async function parsePeriodicityRecord(content: string, signal?: AbortSignal): Promise<{ request: PeriodicityRequest; record: AnalysisRecord }> {
  abort(signal);
  const record = await parseAnalysisRecord(content, { methodId: PERIODICITY_METHOD.id, methodVersion: PERIODICITY_METHOD.version });
  abort(signal);
  const { request } = inspectRecord(record);
  return { request, record };
}
export async function replayPeriodicityRecord(content: string, signal?: AbortSignal): Promise<PeriodicityWorkResult> {
  const saved = await parsePeriodicityRecord(content, signal);
  const result = await executePeriodicityRequest(saved.request, signal);
  if (!same(result.record, saved.record)) throw new Error('Saved periodicity evidence differs from fresh computation. No result was accepted.');
  return result;
}
/** Complete matrix projection. Missing scores remain empty; coordinate and pair
 * counts are present even when no score is available. Source metadata occurs
 * once, avoiding a long source name multiplying every row's export size.
 */
export function exportPeriodicityTsv(record: AnalysisRecord): string {
  serializeAnalysisRecord(record);
  const { request, analysis } = inspectRecord(record), spectrum = analysis.spectrum;
  const rows = ['# method=' + record.method.id + '; version=' + record.method.version + '; result=' + record.resultId + '; inputSha256=' + record.inputs[0].sha256,
    '# source=' + request.source.name + '; accession=' + (request.source.accession ?? '') + '; sourceKind=' + request.source.source,
    '# options=' + JSON.stringify(request.options) + '; missing scores are unavailable; resolvedBases=' + analysis.resolvedBases + '; sequenceLength=' + analysis.sequenceLength,
    'window_start_0based\twindow_end_exclusive\tperiod_bp\tvalid_pairs\tpossible_pairs\tpositive_association_score'];
  for (let row = 0; row < spectrum.rows; row++) {
    for (let col = 0; col < spectrum.cols; col++) {
      const index = row * spectrum.cols + col, start = spectrum.windowStarts[col], lag = spectrum.periods[row];
      rows.push([start, start + request.options.windowSize, lag, spectrum.validPairs[index],
        request.options.windowSize - lag, spectrum.values[index] ?? ''].join('\t'));
    }
  }
  return rows.join('\n') + '\n';
}
