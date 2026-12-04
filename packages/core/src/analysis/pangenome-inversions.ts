/** Exact inversion-compatible sequence signatures in a supplied coordinate alignment.
 * This is not a rearrangement aligner or a test of the biological mechanism.
 * A paired column (reference, query) has involution (complement(query),
 * complement(reference)). Palindromes under that involution are precisely
 * intervals whose query is the reverse complement of their reference.
 */
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';
import { ALIGNMENT_GRAPH_LIMITS, replayAlignmentPangenome, validatePangenomeInput, type PangenomeInput } from './alignment-pangenome';

export const PANGENOME_INVERSION_METHOD = { id: 'pangenome-aligned-inversions', version: '1.0.0',
  implementation: 'paired complement-swap palindrome radii; largest flank-supported differing core per center; equivalent unchanged-end extents; supplied alignment only' } as const;
export const PANGENOME_INVERSION_LIMITS = { candidates: 5000, flankLength: 256, recordBytes: 10 * 1024 * 1024 } as const;
export interface PangenomeInversionOptions {
  minimumLength: number;
  flankLength: number;
  minimumChangedBases: number;
}
export interface PangenomeInversionCandidate {
  id: string;
  sequenceId: string;
  /** Every interval is zero-based, half-open. Alignment coordinates include gaps;
   * reference/query coordinates count their respective ungapped source bases. */
  alignmentStart: number;
  alignmentEnd: number;
  referenceStart: number;
  referenceEnd: number;
  queryStart: number;
  queryEnd: number;
  length: number;
  changedBases: number;
  /** The longest equivalent reverse-complement tract at this same center that
   * adds only unchanged end bases, not additional differences or event boundaries. */
  maximalTractStart: number;
  maximalTractEnd: number;
}
export interface PangenomeInversionComparison {
  sequenceId: string;
  sequenceLength: number;
  resolvedColumns: number;
  gapColumns: number;
  ambiguousColumns: number;
  changedColumns: number;
  candidateCount: number;
  /** Actual paired-symbol comparisons in the two linear radius scans. */
  baseComparisons: number;
}
export interface PangenomeInversionResult {
  options: PangenomeInversionOptions;
  referenceId: string;
  referenceLength: number;
  alignmentColumns: number;
  candidates: PangenomeInversionCandidate[];
  comparisons: PangenomeInversionComparison[];
  warnings: string[];
}
export interface PangenomeInversionExperiment {
  /** Preserve original parent text, including formatting, for exact source export. */
  parentContent: string;
  parent: Awaited<ReturnType<typeof replayAlignmentPangenome>>;
  result: PangenomeInversionResult;
  record: AnalysisRecord;
}
const DEFAULT_OPTIONS: PangenomeInversionOptions = { minimumLength: 20, flankLength: 10, minimumChangedBases: 2 };
const LIMITATIONS = [
  'A candidate is an exact reverse-complement-compatible sequence difference in the user-supplied coordinate alignment, not proof of an inversion event, a rearrangement mechanism, or biological homology.',
  'Only provided alignments are accepted. Computed star, wavefront and affine alignments are not silently treated as rearrangement evidence. Gap or ambiguous columns break tracts and cannot provide flanking support.',
  'For each alignment center, only the longest differing core with sufficient unchanged flanks is retained; shorter supported nested cores at that same center are not enumerated. The reported core and its maximal unchanged-end extension do not identify historical breakpoints; unchanged ends permit equivalent representations.',
  'Both sides require the recorded number of exactly matching resolved flanking bases. Flanks are not required to be unique in the genomes. Repeats and separate substitutions may explain the same signature; overlapping candidates are alternatives, not independent events.',
  'Coordinates are zero-based and half-open in the original supplied alignment and in each ungapped source. No circular wrap, indels inside a candidate, approximate inversion, translocation, donor, timing, confidence or significance is inferred.',
  'No candidate means no signature meeting these settings was observed; it does not exclude inversions. Thresholds are explicit search settings, not calibrated biological detection limits.',
];
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const active = (signal?: AbortSignal): void => {
  if (signal?.aborted) throw new DOMException('Inversion analysis cancelled.', 'AbortError');
};
function recordText(content: string): string {
  if (typeof content !== 'string' || content.length > PANGENOME_INVERSION_LIMITS.recordBytes
    || new TextEncoder().encode(content).length > PANGENOME_INVERSION_LIMITS.recordBytes) {
    throw new Error('The inversion experiment or its parent exceeds the 10 MiB text limit.');
  }
  // Strip the encoding marker only from the parsing view. The original parent
  // string, not this view, is included in the portable child record below.
  return content.replace(/^\uFEFF/, '');
}

export function resolvePangenomeInversionOptions(settings: Partial<PangenomeInversionOptions> = {}): PangenomeInversionOptions {
  if (!object(settings) || Object.keys(settings).some(key => !Object.hasOwn(DEFAULT_OPTIONS, key))) {
    throw new Error('Unsupported aligned inversion options.');
  }
  const options = { ...DEFAULT_OPTIONS, ...settings };
  for (const [key, low, high] of [
    ['minimumLength', 2, ALIGNMENT_GRAPH_LIMITS.columns],
    ['flankLength', 1, PANGENOME_INVERSION_LIMITS.flankLength],
    ['minimumChangedBases', 1, ALIGNMENT_GRAPH_LIMITS.columns],
  ] as const) {
    if (!Number.isSafeInteger(options[key]) || options[key] < low || options[key] > high) {
      throw new Error(`${key} must be an integer from ${low} to ${high}.`);
    }
  }
  return options;
}

function offsets(sequence: string): Uint32Array {
  const result = new Uint32Array(sequence.length + 1);
  for (let i = 0; i < sequence.length; i++) result[i + 1] = result[i] + (sequence[i] === '-' ? 0 : 1);
  return result;
}
function base(character: string): number {
  return character === 'A' ? 0 : character === 'C' ? 1 : character === 'G' ? 2 : character === 'T' ? 3 : -1;
}

/** Analyze an explicitly supplied coordinate alignment. Calling this low-level
 * routine does not establish how the alignment was obtained. The experiment
 * boundary below verifies the parent and refuses every computed-alignment mode.
 */
export function analyzeAlignedInversions(value: PangenomeInput, referenceId: string,
  settings: Partial<PangenomeInversionOptions> = {}, signal?: AbortSignal): PangenomeInversionResult {
  active(signal);
  const input = validatePangenomeInput(value), options = resolvePangenomeInversionOptions(settings);
  const reference = input.sequences.find(row => row.id === referenceId);
  if (!reference) throw new Error('The inversion reference must identify one supplied alignment row.');
  const columns = reference.sequence.length;
  if (input.sequences.some(row => row.sequence.length !== columns)) {
    throw new Error('Inversion evidence requires equal-length supplied alignment rows; no alignment is inferred.');
  }
  const referenceOffsets = offsets(reference.sequence);
  const result: PangenomeInversionResult = { options, referenceId, referenceLength: referenceOffsets[columns],
    alignmentColumns: columns, candidates: [], comparisons: [], warnings: [...LIMITATIONS] };
  const { flankLength, minimumLength, minimumChangedBases } = options;
  for (const query of input.sequences) {
    if (query.id === referenceId) continue;
    active(signal);
    const queryOffsets = offsets(query.sequence);
    const paired = new Uint8Array(columns).fill(16);
    const changed = new Uint32Array(columns + 1), flankBad = new Uint32Array(columns + 1);
    const nextCoreStart = new Uint32Array(columns + 1), previousChangedEnd = new Uint32Array(columns + 1);
    const comparison: PangenomeInversionComparison = { sequenceId: query.id, sequenceLength: queryOffsets[columns],
      resolvedColumns: 0, gapColumns: 0, ambiguousColumns: 0, changedColumns: 0, candidateCount: 0, baseComparisons: 0 };
    for (let i = 0; i < columns; i++) {
      const a = base(reference.sequence[i]), b = base(query.sequence[i]);
      const resolved = a >= 0 && b >= 0;
      if (resolved) { paired[i] = a * 4 + b; comparison.resolvedColumns++; }
      else if (reference.sequence[i] === '-' || query.sequence[i] === '-') comparison.gapColumns++;
      else comparison.ambiguousColumns++;
      changed[i + 1] = changed[i] + (resolved && a !== b ? 1 : 0);
      flankBad[i + 1] = flankBad[i] + (resolved && a === b ? 0 : 1);
      previousChangedEnd[i + 1] = resolved && a !== b ? i + 1 : previousChangedEnd[i];
    }
    comparison.changedColumns = changed[columns];
    result.comparisons.push(comparison);
    if (changed[columns] < minimumChangedBases) continue;
    nextCoreStart[columns] = columns;
    for (let i = columns - 1; i >= 0; i--) {
      nextCoreStart[i] = changed[i + 1] > changed[i] && i >= flankLength && flankBad[i] === flankBad[i - flankLength]
        ? i : nextCoreStart[i + 1];
    }
    const matches = (left: number, right: number): boolean => {
      comparison.baseComparisons++;
      const a = paired[left], b = paired[right];
      return a < 16 && b < 16 && a === (((b & 3) ^ 3) << 2 | ((b >>> 2) ^ 3));
    };
    const retain = (tractStart: number, tractEnd: number): void => {
      if (tractEnd - tractStart < minimumLength || changed[tractEnd] - changed[tractStart] < minimumChangedBases) return;
      // A larger tract can have unsupported changed ends while a nested core
      // has both flanks. Jump to changed columns with enough matching left
      // context, then check the right context. At most two starts are checked:
      // failed right context is possible only within flankLength of tractStart;
      // eligible changed starts are separated by more than flankLength, and
      // beyond that edge the involution guarantees the right flank from the left.
      let start = nextCoreStart[tractStart];
      while (true) {
        const end = tractStart + tractEnd - start;
        if (end - start < minimumLength || changed[end] - changed[start] < minimumChangedBases) return;
        if (end + flankLength <= columns && flankBad[end + flankLength] === flankBad[end]) {
          if (result.candidates.length >= PANGENOME_INVERSION_LIMITS.candidates) {
            throw new Error('Inversion evidence exceeds 5,000 candidates; increase thresholds or select a smaller supplied alignment. No partial result was produced.');
          }
          // Symmetrically extending across unchanged columns preserves the same
          // differences. Stop before an outer changed base, even if a larger
          // reverse-complement tract also includes those separate differences.
          const equivalentStart = Math.max(tractStart, previousChangedEnd[start]);
          result.candidates.push({ id: '', sequenceId: query.id, alignmentStart: start, alignmentEnd: end,
            referenceStart: referenceOffsets[start], referenceEnd: referenceOffsets[end],
            queryStart: queryOffsets[start], queryEnd: queryOffsets[end], length: end - start,
            changedBases: changed[end] - changed[start], maximalTractStart: equivalentStart,
            maximalTractEnd: tractStart + tractEnd - equivalentStart });
          comparison.candidateCount++;
          return;
        }
        start = nextCoreStart[start + 1];
      }
    };
    // Generalized Manacher scans. Reflection is valid because complement-swap
    // is an involution. Odd centers need not match themselves, so start at zero.
    // Each scan extends its rightmost boundary monotonically, taking O(columns)
    // comparisons even for low-complexity data with quadratic matching intervals.
    const radii = new Uint32Array(columns);
    for (const even of [false, true]) {
      radii.fill(0);
      let left = 0, right = -1;
      for (let center = 0; center < columns; center++) {
        if (center % 4096 === 0) active(signal);
        let radius = center > right ? 0 : Math.min(radii[left + right - center + (even ? 1 : 0)], right - center + 1);
        while (center - radius - (even ? 1 : 0) >= 0 && center + radius < columns
          && matches(center - radius - (even ? 1 : 0), center + radius)) radius++;
        radii[center] = radius;
        const start = center - radius + (even ? 0 : 1), end = center + radius;
        if (end - 1 > right) { left = start; right = end - 1; }
        if (radius > 0) retain(start, end);
      }
    }
  }
  result.candidates.sort((a, b) => a.sequenceId < b.sequenceId ? -1 : a.sequenceId > b.sequenceId ? 1
    : a.alignmentStart - b.alignmentStart || a.alignmentEnd - b.alignmentEnd);
  result.candidates.forEach((candidate, index) => { candidate.id = `inv${index + 1}`; });
  active(signal);
  return result;
}

/** Recompute the complete parent before deriving any inversion signatures.
 * The full original text is retained; a checksum-valid fabricated parent still
 * fails its numerical replay instead of becoming trusted input to this child.
 */
export async function createPangenomeInversionExperiment(parentContent: string,
  settings: Partial<PangenomeInversionOptions> = {}, signal?: AbortSignal): Promise<PangenomeInversionExperiment> {
  active(signal);
  const options = resolvePangenomeInversionOptions(settings);
  const parent = await replayAlignmentPangenome(recordText(parentContent));
  active(signal);
  if (parent.graph.options.alignment !== 'provided' || parent.graph.options.normalization !== undefined) {
    throw new Error('Inversion signatures require a provided coordinate alignment; computed star, wavefront and affine alignments are unsupported.');
  }
  const result = analyzeAlignedInversions(parent.input, parent.graph.options.referenceId, options, signal);
  const coverage = { available: result.comparisons.reduce((sum, comparison) => sum + comparison.resolvedColumns, 0),
    total: result.alignmentColumns * result.comparisons.length, unit: 'bases' as const };
  const context = { label: 'Exact inversion-compatible signatures and original-coordinate evidence',
    units: 'records' as const, value: analysisJson(result), coverage, limitations: result.warnings };
  const record = await createAnalysisRecord({ method: PANGENOME_INVERSION_METHOD,
    inputs: [{ id: 'pangenome', accession: null, source: parent.input.source,
      description: 'Original pangenome experiment with supplied alignment, recomputed before inversion analysis', data: parentContent }],
    parameters: analysisJson(options) as AnalysisRecord['parameters'], seed: null,
    references: [{ id: 'parent-pangenome-result', version: parent.record.resultId,
      description: 'Recomputed sequence graph and exact supplied alignment; identity verifies reproducibility, not biological homology.' }],
    fields: { inversions: parent.input.source === 'demo' ? { ...context, kind: 'demo',
      assumptions: ['The parent explicitly contains demonstration sequences; these signatures are not empirical organism evidence.'] }
      : { ...context, kind: 'sequence-score' } } });
  // The portable limit includes formatting and nested original parent text,
  // not only the smaller canonical payload used for identity hashing.
  serializeAnalysisRecord(record);
  active(signal);
  return { parentContent, parent, result, record };
}

export async function replayPangenomeInversionExperiment(content: string, signal?: AbortSignal): Promise<PangenomeInversionExperiment> {
  active(signal);
  const saved = await parseAnalysisRecord(recordText(content), { methodId: PANGENOME_INVERSION_METHOD.id, methodVersion: PANGENOME_INVERSION_METHOD.version });
  active(signal);
  if (saved.method.implementation !== PANGENOME_INVERSION_METHOD.implementation || saved.seed !== null
    || saved.inputs.length !== 1 || saved.inputs[0].id !== 'pangenome' || typeof saved.inputs[0].data !== 'string'
    || Object.keys(saved.parameters).sort().join('|') !== 'flankLength|minimumChangedBases|minimumLength') {
    throw new Error('Inversion replay requires the original parent experiment and every explicit search option.');
  }
  const experiment = await createPangenomeInversionExperiment(saved.inputs[0].data, saved.parameters as Partial<PangenomeInversionOptions>, signal);
  if (experiment.record.resultId !== saved.resultId || experiment.record.cacheKey !== saved.cacheKey) {
    throw new Error('Recomputed parent alignment or inversion evidence differs from the saved experiment.');
  }
  return experiment;
}

/** Complete candidate table. A source identifier that spreadsheet software
 * might evaluate is quoted as literal text; no numerical evidence is omitted. */
export function exportPangenomeInversionsTsv(experiment: PangenomeInversionExperiment): string {
  const cell = (value: string | number): string => {
    const text = String(value);
    return typeof value === 'string' && /^[=+\-@]/.test(text) ? `'${text}` : text;
  };
  const result = experiment.result;
  return [
    '# Exact inversion-compatible sequence signatures; no biological event or breakpoint claim.',
    `# result_id\t${experiment.record.resultId}`,
    `# parent_result_id\t${experiment.parent.record.resultId}`,
    `# reference_id\t${cell(result.referenceId)}`,
    '# coordinates\tzero-based-half-open; alignment columns and respective ungapped sources',
    `# minimum_length\t${result.options.minimumLength}`,
    `# flank_length\t${result.options.flankLength}`,
    `# minimum_changed_bases\t${result.options.minimumChangedBases}`,
    ...result.warnings.map(warning => `# limitation\t${warning}`),
    ['candidate', 'sequence_id', 'alignment_start', 'alignment_end', 'reference_start', 'reference_end',
      'query_start', 'query_end', 'length', 'changed_bases', 'maximal_tract_start', 'maximal_tract_end'].join('\t'),
    ...result.candidates.map(candidate => [candidate.id, candidate.sequenceId, candidate.alignmentStart, candidate.alignmentEnd,
      candidate.referenceStart, candidate.referenceEnd, candidate.queryStart, candidate.queryEnd, candidate.length,
      candidate.changedBases, candidate.maximalTractStart, candidate.maximalTractEnd].map(cell).join('\t')),
    '',
  ].join('\n');
}
