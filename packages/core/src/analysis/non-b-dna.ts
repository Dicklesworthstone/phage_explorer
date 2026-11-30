/**
 * Shared, bounded non-B DNA motif heuristics and portable experiments.
 * Coordinates are zero-based inclusive, preserving the original core API.
 * These sequence scores do not establish a folded structure or its probability.
 */
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';

export interface NonBStructure {
  type: 'G4' | 'Z-DNA' | 'Cruciform';
  start: number;
  end: number;
  strand: '+' | '-' | 'both';
  score: number;
  /** Always the forward genomic sequence, including for minus-strand G4 candidates. */
  sequence: string;
  stemLength?: number;
  loopLength?: number;
  mismatches?: number;
}
export interface NonBDNAOptions {
  g4Window: number;
  g4Threshold: number;
  zdnaWindow: number;
  zdnaThreshold: number;
  cruciformMinStem: number;
  cruciformMaxStem: number;
  cruciformMaxLoop: number;
  cruciformMaxMismatches: number;
  cruciformThreshold: number;
}
export const NON_B_DNA_METHOD = Object.freeze({ id: 'non-b-dna-motifs', version: '1', implementation: 'typescript' });
export const NON_B_DNA_LIMITS = Object.freeze({
  sequenceBases: 1_000_000, windowBases: 1000, structures: 20_000,
  cruciformStem: 32, cruciformLoop: 20, cruciformComparisons: 100_000_000,
  recordBytes: 10 * 1024 * 1024,
});
export const DEFAULT_NON_B_DNA_OPTIONS: Readonly<NonBDNAOptions> = Object.freeze({
  g4Window: 25, g4Threshold: 1.5, zdnaWindow: 12, zdnaThreshold: 0.5,
  cruciformMinStem: 6, cruciformMaxStem: 20, cruciformMaxLoop: 10,
  cruciformMaxMismatches: 1, cruciformThreshold: 40,
});
export interface NonBDNARequest {
  sequence: string;
  source: { name: string; accession: string | null; source: 'catalog' | 'local' };
  options: NonBDNAOptions;
}
export interface NonBDNAAnalysis {
  structures: NonBStructure[];
  parameters: NonBDNAOptions;
  sequenceLength: number;
  resolvedBases: number;
  windows: { g4: { total: number; valid: number }; zdna: { total: number; valid: number } };
  coordinateSystem: 'zero-based-inclusive';
}
export interface NonBDNAWorkResult {
  request: NonBDNARequest;
  analysis: NonBDNAAnalysis;
  record: AnalysisRecord;
}

const REFERENCES = [{ id: 'doi:10.1093/nar/gkw006', version: '2016',
  description: 'Bedrat, Lacroix and Mergny: G4Hunter run-length base scoring. This implementation retains untrimmed qualifying windows.' }];
const LIMITATIONS = [
  'These are uncalibrated sequence-motif scores, not measured structures, free energies, probabilities, or functional predictions. Scores of different motif families cannot be ranked together.',
  'Coordinates are zero-based inclusive on the supplied forward genome; minus-strand G4 candidates retain the forward sequence. The genome is treated as linear, without wraparound candidates.',
  'G4 uses signed G/C run scores capped at four and absolute window means. Consecutive qualifying windows merge only while their signs agree; reported score is the largest absolute window mean. Candidate endpoints are not trimmed.',
  'Z-DNA averages only internal pairs: CG = 1, GC = 0.4, CA/TG/AC/GT = 0.5, AT/TA = -0.1, other resolved pairs = -0.5, stored as Float32. Consecutive qualifying windows merge; score is their largest mean. This legacy heuristic is not a calibrated thermodynamic model.',
  'Cruciform candidates are approximate inverted repeats, not demonstrated cruciform structures. Score = min(100, 4 * matched pairs + 0.3 * mean arm GC percent - 2 * loop length); the strongest nested candidate per loop center is kept, with the longest stem breaking ties. Overlaps between centers are retained.',
  'Any window, inverted-repeat arm, or loop containing IUPAC ambiguity is excluded. A missing candidate does not rule out structure formation. No partial result is returned when a sequence, work, or candidate limit is exceeded.',
];
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(analysisJson(a)) === JSON.stringify(analysisJson(b));
const keys = (value: object): string => Object.keys(value).sort().join('|');
const abort = (signal?: AbortSignal): void => {
  if (signal?.aborted) throw new DOMException('Non-B DNA analysis cancelled.', 'AbortError');
};

/** Resolve all settings once; unknown or invalid options never silently change the method. */
export function resolveNonBDNAOptions(value: unknown = {}): NonBDNAOptions {
  if (!object(value) || Object.keys(value).some(key => !Object.hasOwn(DEFAULT_NON_B_DNA_OPTIONS, key))) {
    throw new Error('Unsupported non-B DNA options.');
  }
  const options = { ...DEFAULT_NON_B_DNA_OPTIONS, ...value } as NonBDNAOptions;
  const integer = (key: keyof NonBDNAOptions, low: number, high: number) => {
    if (!Number.isSafeInteger(options[key]) || options[key] < low || options[key] > high) {
      throw new Error(key + ' must be an integer from ' + low + ' to ' + high + '.');
    }
  };
  const range = (key: keyof NonBDNAOptions, low: number, high: number, exclusiveLow = false) => {
    if (!Number.isFinite(options[key]) || options[key] < low || exclusiveLow && options[key] === low || options[key] > high) {
      throw new Error(key + ' must be ' + (exclusiveLow ? 'greater than ' : 'at least ') + low + ' and at most ' + high + '.');
    }
  };
  integer('g4Window', 1, NON_B_DNA_LIMITS.windowBases);
  integer('zdnaWindow', 2, NON_B_DNA_LIMITS.windowBases);
  range('g4Threshold', 0, 4, true); range('zdnaThreshold', 0, 1, true);
  integer('cruciformMinStem', 2, NON_B_DNA_LIMITS.cruciformStem);
  integer('cruciformMaxStem', options.cruciformMinStem, NON_B_DNA_LIMITS.cruciformStem);
  integer('cruciformMaxLoop', 0, NON_B_DNA_LIMITS.cruciformLoop);
  integer('cruciformMaxMismatches', 0, Math.min(3, options.cruciformMinStem - 1));
  range('cruciformThreshold', 0, 100);
  return options;
}
function normalizeSequence(value: unknown): string {
  if (typeof value !== 'string' || value.length > NON_B_DNA_LIMITS.sequenceBases || /[^ACGTRYSWKMBDHVN]/i.test(value)) {
    throw new Error('Supply at most ' + NON_B_DNA_LIMITS.sequenceBases + ' IUPAC DNA bases, without gaps or whitespace. No sequence was truncated.');
  }
  return value.toUpperCase();
}
/** Snapshot exact whole-genome input and metadata before asynchronous work. */
export function validateNonBDNARequest(value: unknown): NonBDNARequest {
  if (!object(value) || keys(value) !== 'options|sequence|source' || !object(value.source)) {
    throw new Error('Invalid non-B DNA request.');
  }
  const source = value.source;
  if (keys(source) !== 'accession|name|source' || typeof source.name !== 'string'
    || !source.name.trim() || source.name.length > 2000 || !['catalog', 'local'].includes(source.source as string)
    || source.accession !== null && (typeof source.accession !== 'string' || !source.accession.trim() || source.accession.length > 2000)) {
    throw new Error('Invalid non-B DNA source.');
  }
  const sequence = normalizeSequence(value.sequence);
  if (!sequence.length) throw new Error('The non-B DNA experiment requires a nonempty genome.');
  return { sequence, source: { ...source } as NonBDNARequest['source'], options: resolveNonBDNAOptions(value.options) };
}
function ambiguityPrefix(sequence: string): Uint32Array {
  const prefix = new Uint32Array(sequence.length + 1);
  for (let i = 0; i < sequence.length; i++) {
    const base = sequence[i];
    prefix[i + 1] = prefix[i] + (base === 'A' || base === 'C' || base === 'G' || base === 'T' ? 0 : 1);
  }
  return prefix;
}
function windowCoverage(prefix: Uint32Array, size: number): { total: number; valid: number } {
  const total = Math.max(0, prefix.length - size);
  let valid = 0;
  for (let i = 0; i < total; i++) if (prefix[i + size] === prefix[i]) valid++;
  return { total, valid };
}
function append(output: NonBStructure[], structure: NonBStructure): void {
  if (output.length >= NON_B_DNA_LIMITS.structures) {
    throw new Error('Non-B DNA candidate limit exceeded; raise thresholds or reduce the cruciform search range. No partial result was accepted.');
  }
  output.push(structure);
}
function scanG4(sequence: string, windowSize: number, threshold: number, prefix: Uint32Array,
  output: NonBStructure[], signal?: AbortSignal): void {
  const length = sequence.length;
  if (length < windowSize) return;
  const scores = new Int8Array(length);
  for (let i = 0; i < length;) {
    const base = sequence[i];
    if (base !== 'G' && base !== 'C') { i++; continue; }
    let end = i + 1;
    while (end < length && sequence[end] === base) end++;
    scores.fill(Math.min(4, end - i) * (base === 'G' ? 1 : -1), i, end);
    i = end;
  }
  let sum = 0;
  for (let i = 0; i < windowSize; i++) sum += scores[i];
  let start = -1, last = -1, sign = 0, peak = 0;
  const flush = () => {
    if (start < 0) return;
    const end = last + windowSize - 1;
    append(output, { type: 'G4', start, end, strand: sign > 0 ? '+' : '-', score: peak,
      sequence: sequence.slice(start, end + 1) });
    start = -1; peak = 0;
  };
  for (let i = 0; i <= length - windowSize; i++) {
    if ((i & 4095) === 0) abort(signal);
    const mean = sum / windowSize;
    const nextSign = mean > 0 ? 1 : -1;
    const qualifies = prefix[i + windowSize] === prefix[i] && Math.abs(mean) >= threshold;
    if (!qualifies || start >= 0 && sign !== nextSign) flush();
    if (qualifies) {
      if (start < 0) { start = i; sign = nextSign; }
      last = i; peak = Math.max(peak, Math.abs(mean));
    }
    sum += (scores[i + windowSize] ?? 0) - scores[i];
  }
  flush();
}
const Z_SCORES: Readonly<Record<string, number>> = Object.freeze({
  CG: 1, GC: 0.4, CA: 0.5, TG: 0.5, AC: 0.5, GT: 0.5, AT: -0.1, TA: -0.1,
  AA: -0.5, TT: -0.5, GG: -0.5, CC: -0.5, AG: -0.5, GA: -0.5, CT: -0.5, TC: -0.5,
});
function scanZDNA(sequence: string, windowSize: number, threshold: number, prefix: Uint32Array,
  output: NonBStructure[], signal?: AbortSignal): void {
  if (sequence.length < windowSize) return;
  // Preserve the established Float32 table representation and threshold behavior.
  const scores = new Float32Array(sequence.length - 1);
  for (let i = 0; i < scores.length; i++) scores[i] = Z_SCORES[sequence.slice(i, i + 2)] ?? 0;
  let sum = 0;
  for (let i = 0; i < windowSize - 1; i++) sum += scores[i];
  let start = -1, last = -1, peak = 0;
  const flush = () => {
    if (start < 0) return;
    const end = last + windowSize - 1;
    append(output, { type: 'Z-DNA', start, end, strand: 'both', score: peak, sequence: sequence.slice(start, end + 1) });
    start = -1; peak = 0;
  };
  for (let i = 0; i <= sequence.length - windowSize; i++) {
    if ((i & 4095) === 0) abort(signal);
    const mean = sum / (windowSize - 1);
    if (prefix[i + windowSize] === prefix[i] && mean >= threshold) {
      if (start < 0) start = i;
      last = i; peak = Math.max(peak, mean);
    } else flush();
    sum += (scores[i + windowSize - 1] ?? 0) - scores[i];
  }
  flush();
}
function scanCruciforms(sequence: string, options: NonBDNAOptions, prefix: Uint32Array,
  output: NonBStructure[], signal?: AbortSignal): void {
  const complement: Readonly<Record<string, string>> = { A: 'T', T: 'A', G: 'C', C: 'G' };
  let comparisons = 0;
  // Extend each loop center outward once. Work is O(n * loop range * maximum stem), not repeated stem rescans.
  for (let leftEnd = options.cruciformMinStem - 1; leftEnd < sequence.length - options.cruciformMinStem; leftEnd++) {
    if ((leftEnd & 1023) === 0) abort(signal);
    for (let loop = 0; loop <= options.cruciformMaxLoop; loop++) {
      const rightStart = leftEnd + loop + 1;
      if (rightStart + options.cruciformMinStem > sequence.length) break;
      if (prefix[rightStart] !== prefix[leftEnd + 1]) continue;
      let mismatches = 0, gc = 0, best: NonBStructure | null = null;
      for (let stem = 1; stem <= options.cruciformMaxStem; stem++) {
        const start = leftEnd - stem + 1, end = rightStart + stem - 1;
        if (start < 0 || end >= sequence.length) break;
        if (++comparisons > NON_B_DNA_LIMITS.cruciformComparisons) {
          throw new Error('Non-B DNA work limit exceeded; reduce the cruciform stem or loop range. No partial result was accepted.');
        }
        const left = sequence[start], right = sequence[end];
        if (!complement[left] || !complement[right]) break;
        if (complement[left] !== right) mismatches++;
        if (mismatches > options.cruciformMaxMismatches) break;
        if (left === 'G' || left === 'C') gc++;
        if (right === 'G' || right === 'C') gc++;
        if (stem < options.cruciformMinStem) continue;
        const score = Math.min(100, 4 * (stem - mismatches) + 0.3 * (100 * gc / (2 * stem)) - 2 * loop);
        if (score >= options.cruciformThreshold && (!best || score > best.score || score === best.score && stem > best.stemLength!)) {
          best = { type: 'Cruciform', start, end, strand: 'both', score, sequence: '',
            stemLength: stem, loopLength: loop, mismatches };
        }
      }
      if (best) { best.sequence = sequence.slice(best.start, best.end + 1); append(output, best); }
    }
  }
}

/** G4Hunter-style run/window score with explicit strand separation. Endpoints are inclusive. */
export function detectG4(sequence: string, windowSize = 25, threshold = 1.5): NonBStructure[] {
  if (!Number.isSafeInteger(windowSize) || windowSize < 1 || windowSize > NON_B_DNA_LIMITS.windowBases
    || !Number.isFinite(threshold) || threshold <= 0 || threshold > 4) return [];
  const seq = normalizeSequence(sequence), output: NonBStructure[] = [];
  scanG4(seq, windowSize, threshold, ambiguityPrefix(seq), output);
  return output;
}
/** Legacy Z-DNA dinucleotide heuristic over only the window's internal pairs. */
export function detectZDNA(sequence: string, windowSize = 12, threshold = 0.5): NonBStructure[] {
  if (!Number.isSafeInteger(windowSize) || windowSize < 2 || windowSize > NON_B_DNA_LIMITS.windowBases
    || !Number.isFinite(threshold) || threshold <= 0 || threshold > 1) return [];
  const seq = normalizeSequence(sequence), output: NonBStructure[] = [];
  scanZDNA(seq, windowSize, threshold, ambiguityPrefix(seq), output);
  return output;
}
export function analyzeNonBDNASequence(sequence: string, value: unknown = {}, signal?: AbortSignal): NonBDNAAnalysis {
  abort(signal);
  const seq = normalizeSequence(sequence), options = resolveNonBDNAOptions(value), prefix = ambiguityPrefix(seq);
  const structures: NonBStructure[] = [];
  scanG4(seq, options.g4Window, options.g4Threshold, prefix, structures, signal);
  scanZDNA(seq, options.zdnaWindow, options.zdnaThreshold, prefix, structures, signal);
  scanCruciforms(seq, options, prefix, structures, signal);
  structures.sort((a, b) => a.start - b.start || a.end - b.end || (a.type < b.type ? -1 : a.type > b.type ? 1 : 0)
    || (a.strand < b.strand ? -1 : a.strand > b.strand ? 1 : 0));
  abort(signal);
  return { structures, parameters: options, sequenceLength: seq.length, resolvedBases: seq.length - prefix[seq.length],
    windows: { g4: windowCoverage(prefix, options.g4Window), zdna: windowCoverage(prefix, options.zdnaWindow) },
    coordinateSystem: 'zero-based-inclusive' };
}
/** Existing terminal callers keep the array API and now use the same three motif families as the web. */
export function analyzeNonBDNA(sequence: string, options: unknown = {}): NonBStructure[] {
  return analyzeNonBDNASequence(sequence, options).structures;
}
export async function executeNonBDNARequest(input: NonBDNARequest, signal?: AbortSignal): Promise<NonBDNAWorkResult> {
  abort(signal);
  const request = validateNonBDNARequest(input);
  const analysis = analyzeNonBDNASequence(request.sequence, request.options, signal);
  const record = await createAnalysisRecord({
    method: { ...NON_B_DNA_METHOD },
    inputs: [{ id: 'dnaSequence', accession: request.source.accession, source: request.source.source,
      description: request.source.name, data: analysisJson({ sequence: request.sequence, source: request.source }) }],
    parameters: analysisJson(analysis.parameters) as AnalysisRecord['parameters'], seed: null, references: REFERENCES,
    fields: { analysis: { kind: 'sequence-score', label: 'Non-B DNA motif candidates', units: 'records',
      coverage: { available: analysis.resolvedBases, total: analysis.sequenceLength, unit: 'bases' },
      limitations: LIMITATIONS, value: analysisJson(analysis) } },
  });
  abort(signal);
  return { request, analysis, record };
}
/** Validate the method-specific envelope without asserting that imported numerical output is correct. */
function inspectRecord(record: AnalysisRecord): { request: NonBDNARequest; analysis: NonBDNAAnalysis } {
  if (!same(record.method, NON_B_DNA_METHOD) || record.inputs.length !== 1 || record.seed !== null
    || keys(record.fields) !== 'analysis' || !same(record.references, REFERENCES)) throw new Error('Incompatible non-B DNA experiment.');
  const input = record.inputs[0], field = record.fields.analysis;
  if (input.id !== 'dnaSequence' || !object(input.data) || keys(input.data) !== 'sequence|source') {
    throw new Error('The non-B DNA record must contain its exact whole-genome sequence and source.');
  }
  const request = validateNonBDNARequest({ ...input.data, options: record.parameters });
  if (!same(record.parameters, request.options) || !same(input.data, { sequence: request.sequence, source: request.source })
    || input.accession !== request.source.accession || input.source !== request.source.source || input.description !== request.source.name) {
    throw new Error('Non-B DNA source or parameters differ from the saved input.');
  }
  const value = field.value;
  const prefix = ambiguityPrefix(request.sequence);
  const expectedCoverage = { available: request.sequence.length - prefix[request.sequence.length], total: request.sequence.length, unit: 'bases' };
  if (field.kind !== 'sequence-score' || field.label !== 'Non-B DNA motif candidates' || field.units !== 'records'
    || !same(field.limitations, LIMITATIONS) || !same(field.coverage, expectedCoverage) || !object(value)
    || keys(value) !== 'coordinateSystem|parameters|resolvedBases|sequenceLength|structures|windows'
    || value.coordinateSystem !== 'zero-based-inclusive' || value.sequenceLength !== request.sequence.length
    || value.resolvedBases !== expectedCoverage.available || !same(value.parameters, request.options)
    || !same(value.windows, { g4: windowCoverage(prefix, request.options.g4Window), zdna: windowCoverage(prefix, request.options.zdnaWindow) })
    || !Array.isArray(value.structures) || value.structures.length > NON_B_DNA_LIMITS.structures) {
    throw new Error('Invalid non-B DNA result envelope or coverage.');
  }
  for (const hit of value.structures) {
    if (!object(hit) || !['G4', 'Z-DNA', 'Cruciform'].includes(hit.type as string)
      || !Number.isSafeInteger(hit.start) || !Number.isSafeInteger(hit.end)
      || (hit.start as number) < 0 || (hit.end as number) < (hit.start as number) || (hit.end as number) >= request.sequence.length
      || typeof hit.score !== 'number' || !Number.isFinite(hit.score)
      || hit.sequence !== request.sequence.slice(hit.start as number, (hit.end as number) + 1)
      || prefix[(hit.end as number) + 1] !== prefix[hit.start as number]) throw new Error('Invalid non-B DNA candidate coordinates or sequence.');
    if (hit.type === 'Cruciform') {
      if (keys(hit) !== 'end|loopLength|mismatches|score|sequence|start|stemLength|strand|type' || hit.strand !== 'both'
        || ![hit.stemLength, hit.loopLength, hit.mismatches].every(Number.isSafeInteger)
        || (hit.stemLength as number) < request.options.cruciformMinStem || (hit.stemLength as number) > request.options.cruciformMaxStem
        || (hit.loopLength as number) < 0 || (hit.loopLength as number) > request.options.cruciformMaxLoop
        || (hit.mismatches as number) < 0 || (hit.mismatches as number) > request.options.cruciformMaxMismatches
        || (hit.end as number) - (hit.start as number) + 1 !== 2 * (hit.stemLength as number) + (hit.loopLength as number)
        || hit.score < request.options.cruciformThreshold || hit.score > 100) throw new Error('Invalid inverted-repeat candidate.');
    } else if (keys(hit) !== 'end|score|sequence|start|strand|type'
      || hit.type === 'G4' && (!['+', '-'].includes(hit.strand as string) || hit.score < request.options.g4Threshold || hit.score > 4)
      || hit.type === 'Z-DNA' && (hit.strand !== 'both' || hit.score < request.options.zdnaThreshold || hit.score > 1)) {
      throw new Error('Invalid G4 or Z-DNA candidate.');
    }
  }
  return { request, analysis: analysisJson(value) as unknown as NonBDNAAnalysis };
}
/** Integrity and bounded request validation. Replay is required to verify numerical results. */
export async function parseNonBDNARecord(content: string, signal?: AbortSignal): Promise<{ request: NonBDNARequest; record: AnalysisRecord }> {
  abort(signal);
  const record = await parseAnalysisRecord(content, { methodId: NON_B_DNA_METHOD.id, methodVersion: NON_B_DNA_METHOD.version });
  abort(signal);
  const { request } = inspectRecord(record);
  return { request, record };
}
/** Recompute every candidate using embedded input; accept only an exact match of all evidence fields. */
export async function replayNonBDNARecord(content: string, signal?: AbortSignal): Promise<NonBDNAWorkResult> {
  const saved = await parseNonBDNARecord(content, signal);
  const result = await executeNonBDNARequest(saved.request, signal);
  if (!same(result.record, saved.record)) throw new Error('Saved non-B DNA evidence differs from fresh computation. No result was accepted.');
  return result;
}
/** TSV uses explicit inclusive coordinate columns and escapes spreadsheet-leading source text. */
export function exportNonBDNATsv(record: AnalysisRecord): string {
  serializeAnalysisRecord(record);
  const { request, analysis } = inspectRecord(record);
  const cell = (value: unknown, index: number): string => {
    const text = String(value ?? '').replace(/[\t\r\n]/g, ' ');
    return index < 2 && /^\s*[=+@-]/.test(text) ? "'" + text : text;
  };
  const rows: unknown[][] = [[
    'source', 'accession', 'type', 'start_0based_inclusive', 'end_0based_inclusive', 'strand', 'score',
    'stem_length', 'loop_length', 'mismatches', 'forward_sequence', 'method', 'method_version', 'result_id',
  ]];
  for (const hit of analysis.structures) rows.push([
    request.source.name, request.source.accession, hit.type, hit.start, hit.end, hit.strand, hit.score,
    hit.stemLength, hit.loopLength, hit.mismatches, hit.sequence, NON_B_DNA_METHOD.id, NON_B_DNA_METHOD.version, record.resultId,
  ]);
  return rows.map(row => row.map(cell).join('\t')).join('\n') + '\n';
}
