/**
 * Information-theoretic Sequence Logo Analysis
 *
 * Calculates Shannon entropy and information content (bits) for a multiple sequence alignment.
 * Supports DNA (2 bits max) and Protein (4.3 bits max).
 */

import { getGeneticCode, isSupportedGeneticCode, reverseComplement } from '../codons';
import { getGeneMapSegments, hasPartialFeatureBounds, parseLocalFeatureLocation } from '../genome-import';
import type { GeneInfo } from '../types';
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, type AnalysisRecord } from '../analysis-result';

export const GENE_START_LOGO_WINDOW = { upstream: 20, downstream: 10 } as const;
export type GeneStartLogoExclusion = 'partial-start' | 'unsupported-annotation' | 'invalid-location' |
  'unsupported-code' | 'unresolved-start' | 'unsupported-initiator' | 'split-initiator' | 'genome-edge' | 'duplicate-start';
export const GENE_START_LOGO_EXCLUSION_LABELS: Record<GeneStartLogoExclusion, string> = {
  'partial-start': 'Partial or unsupported codon_start; initiation site is unavailable',
  'unsupported-annotation': 'Pseudogene, partial, recoding or other unsupported CDS qualifier',
  'invalid-location': 'Uncertain, inconsistent, overlapping or out-of-bounds CDS location',
  'unsupported-code': 'Unsupported translation table',
  'unresolved-start': 'Fewer than three resolved bases at the annotated start',
  'unsupported-initiator': 'Annotated start triplet is not an initiator in its genetic code',
  'split-initiator': 'Initiation codon crosses a noncontiguous genomic junction',
  'genome-edge': 'Complete genomic window unavailable without assuming circular topology',
  'duplicate-start': 'This oriented genomic start is already represented',
};
export interface GeneStartLogoAlignment {
  totalCds: number;
  topology: 'linear' | 'circular' | 'unknown';
  windows: Array<{
    geneId: number; name: string; anchor: number; strand: '+' | '-';
    geneticCode: number; startCodon: string; sequence: string; wrapped: boolean;
  }>;
  excluded: Array<{ geneId: number; name: string; reason: GeneStartLogoExclusion }>;
}

/** Fixed genomic context around distinct, exact annotated initiation sites.
 * _segments is in transcript order, including complement(join(...)) and origin
 * crossings. Never reconstruct that order from a bounding box or a locus tag.
 * INSDC defines codon_start as the first COMPLETE codon's offset; only 1 can
 * describe a complete amino terminus. A partial CDS is not an initiation motif.
 * https://www.insdc.org/submitting-standards/feature-table/ (/codon_start)
 */
export function buildGeneStartAlignment(genome: string, genes: readonly GeneInfo[],
  topology: GeneStartLogoAlignment['topology'] = 'unknown'): GeneStartLogoAlignment {
  if (!['linear', 'circular', 'unknown'].includes(topology)) throw new Error('Unsupported genome topology.');
  const sequence = genome.toUpperCase(), length = sequence.length;
  if (/[^ACGTRYSWKMBDHVN]/.test(sequence)) throw new Error('Gene-start logos require IUPAC DNA with original genomic positions.');
  const result: GeneStartLogoAlignment = { totalCds: 0, topology, windows: [], excluded: [] };
  const starts = new Set<string>();
  const { upstream, downstream } = GENE_START_LOGO_WINDOW;

  for (const gene of genes) {
    if ((gene.type ?? '').toUpperCase() !== 'CDS') continue;
    result.totalCds++;
    const name = gene.locusTag || gene.name || `CDS ${gene.id}`;
    const exclude = (reason: GeneStartLogoExclusion): void => { result.excluded.push({ geneId: gene.id, name, reason }); };
    const q = gene.qualifiers ?? {};
    const codonStart = q.codon_start === undefined ? 1 : q.codon_start;
    if (codonStart !== 1 && (typeof codonStart !== 'string' || codonStart.trim() !== '1')) { exclude('partial-start'); continue; }
    if (hasPartialFeatureBounds(gene)) { exclude('unsupported-annotation'); continue; }
    if (['pseudo', 'pseudogene', 'partial', 'exception', 'transl_except', 'ribosomal_slippage', 'trans_splicing', 'artificial_location']
      .some(key => Object.hasOwn(q, key))) { exclude('unsupported-annotation'); continue; }
    const table = q.transl_table === undefined ? 1 : q.transl_table;
    const code = typeof table === 'number' || typeof table === 'string' && /^\d+$/.test(table.trim()) ? Number(table) : 0;
    if (!isSupportedGeneticCode(code)) { exclude('unsupported-code'); continue; }
    const parts = getGeneMapSegments(gene), sorted = [...parts].sort((a, b) => a.start - b.start);
    let validLocation = Number.isSafeInteger(gene.startPos) && Number.isSafeInteger(gene.endPos)
      && gene.startPos >= 0 && gene.startPos < gene.endPos && gene.endPos <= length
      && (gene.strand === '+' || gene.strand === '-') && parts.length > 0
      && (!Object.hasOwn(q, '_segments') || Array.isArray(q._segments) && q._segments.length === parts.length)
      && parts.every(part => Number.isSafeInteger(part.start) && Number.isSafeInteger(part.end)
        && part.start >= 0 && part.start < part.end && part.end <= length && part.strand === gene.strand)
      && sorted.every((part, i) => i === 0 || part.start >= sorted[i - 1].end)
      && sorted[0]?.start === gene.startPos && sorted[sorted.length - 1]?.end === gene.endPos;
    if (Object.hasOwn(q, '_location')) {
      try {
        if (typeof q._location !== 'string') throw new Error('Invalid location');
        const declared = parseLocalFeatureLocation(q._location, length);
        validLocation = validLocation && declared.length === parts.length && declared.every((part, i) =>
          part.start === parts[i].start && part.end === parts[i].end && part.strand === parts[i].strand);
      } catch { validLocation = false; }
    }
    if (!validLocation) { exclude('invalid-location'); continue; }

    const strand = gene.strand as '+' | '-', direction = strand === '+' ? 1 : -1;
    const anchor = strand === '+' ? parts[0].start : parts[0].end - 1;
    const firstPositions: number[] = [];
    for (const part of parts) {
      for (let i = 0; i < part.end - part.start && firstPositions.length < 3; i++) {
        firstPositions.push(strand === '+' ? part.start + i : part.end - 1 - i);
      }
      if (firstPositions.length === 3) break;
    }
    const startCodon = firstPositions.map(position => strand === '+' ? sequence[position] : reverseComplement(sequence[position])).join('');
    if (startCodon.length !== 3 || /[^ACGT]/.test(startCodon)) { exclude('unresolved-start'); continue; }
    if (!getGeneticCode(code).starts.includes(startCodon)) { exclude('unsupported-initiator'); continue; }
    // The display is genomic context, not a spliced transcript. An initiator
    // split by an intron cannot be drawn as three consecutive genomic bases.
    if (firstPositions.some((position, i) => {
      const expected = anchor + direction * i;
      return position !== (topology === 'circular' ? (expected + length) % length : expected);
    })) { exclude('split-initiator'); continue; }
    const low = strand === '+' ? anchor - upstream : anchor - downstream + 1;
    const high = strand === '+' ? anchor + downstream : anchor + upstream + 1;
    const wrapped = low < 0 || high > length;
    // Repeating a short circular record would count the same physical base
    // more than once inside a single window.
    if (length < upstream + downstream || wrapped && topology !== 'circular') { exclude('genome-edge'); continue; }
    const key = `${strand}:${anchor}`;
    if (starts.has(key)) { exclude('duplicate-start'); continue; }
    starts.add(key);
    let window = '';
    for (let offset = -upstream; offset < downstream; offset++) {
      const position = (anchor + direction * offset + length) % length;
      window += strand === '+' ? sequence[position] : reverseComplement(sequence[position]);
    }
    result.windows.push({ geneId: gene.id, name, anchor, strand, geneticCode: code, startCodon, sequence: window, wrapped });
  }
  return result;
}

export interface LogoColumn {
  position: number;
  /** Missing observations are distinct from an observed zero-information stack. */
  totalBits: number | null;
  entropy: number | null;
  errorCorrection: number | null;
  resolved: number;
  ambiguous: number;
  gaps: number;
  counts: Record<string, number>;
  letters: { char: string; height: number }[]; // Sorted by height ascending
}

export type AlphabetType = 'dna' | 'protein';

const DNA_ALPHABET = ['A', 'C', 'G', 'T'];
const PROTEIN_ALPHABET = [
  'A', 'R', 'N', 'D', 'C', 'Q', 'E', 'G', 'H', 'I',
  'L', 'K', 'M', 'F', 'P', 'S', 'T', 'W', 'Y', 'V'
];

// Small sample correction factor (e_n)
// e(n) = (s - 1) / (2 * ln(2) * n)
function calculateErrorCorrection(numSequences: number, alphabetSize: number): number {
  if (numSequences === 0) return 0;
  return (alphabetSize - 1) / (2 * Math.log(2) * numSequences);
}

export function computeSequenceLogo(
  alignment: string[],
  type: AlphabetType = 'dna'
): LogoColumn[] {
  if (type !== 'dna' && type !== 'protein') throw new Error('Choose DNA or protein explicitly for sequence-logo computation.');
  if (!Array.isArray(alignment)) throw new Error('Sequence-logo alignment must be an array of equally sized rows.');
  if (alignment.length === 0) return [];

  const seqLength = alignment[0]?.length;
  // Gene-start windows may contain more rows than the custom-alignment importer.
  if (!Number.isSafeInteger(seqLength) || seqLength < 1 || seqLength > 1000 || alignment.length > 50_000 ||
    alignment.length * seqLength > 2_000_000) throw new Error('Sequence logos support 1–1,000 columns and at most 2,000,000 alignment cells.');
  const accepted = type === 'dna' ? /^[ACGTURYSWKMBDHVN.\-]+$/i : /^[ACDEFGHIKLMNPQRSTVWYXBZJUO.*\-]+$/i;
  const normalized = alignment.map((sequence, index) => {
    if (typeof sequence !== 'string' || sequence.length !== seqLength) throw new Error('Sequence-logo rows must have equal nonzero lengths; row ' + (index + 1) + ' differs.');
    if (!accepted.test(sequence)) throw new Error('Unsupported ' + type + ' alignment symbol in row ' + (index + 1) + '. No symbols were removed.');
    const upper = sequence.toUpperCase().replace(/\./g, '-');
    return type === 'dna' ? upper.replace(/U/g, 'T') : upper;
  });
  const alphabet = type === 'dna' ? DNA_ALPHABET : PROTEIN_ALPHABET;
  const maxBits = Math.log2(alphabet.length);

  const columns: LogoColumn[] = [];

  for (let i = 0; i < seqLength; i++) {
    // 1. Count frequencies
    const counts: Record<string, number> = Object.fromEntries(alphabet.map(char => [char, 0]));
    let validChars = 0, gaps = 0;

    for (const seq of normalized) {
      const char = seq[i];
      if (alphabet.includes(char)) {
        counts[char]++;
        validChars++;
      } else if (char === '-') gaps++;
    }
    const coverage = { resolved: validChars, gaps, ambiguous: alignment.length - validChars - gaps, counts };

    if (validChars === 0) {
      columns.push({ position: i + 1, totalBits: null, entropy: null, errorCorrection: null, ...coverage, letters: [] });
      continue;
    }

    // 2. Calculate Entropy H(p)
    let entropy = 0;
    const freqs: Record<string, number> = {};

    for (const char of alphabet) {
      const count = counts[char] || 0;
      if (count > 0) {
        const p = count / validChars;
        freqs[char] = p;
        entropy -= p * Math.log2(p);
      }
    }

    // 3. Calculate Information Content R(p)
    // R(p) = max_bits - H(p) - e(n)
    // Use validChars for n to account for gaps reducing sample size
    const errorCorrection = calculateErrorCorrection(validChars, alphabet.length);
    let infoContent = maxBits - entropy - errorCorrection;
    infoContent = Math.max(0, infoContent); // Clamp to 0

    // 4. Calculate Letter Heights
    const letters = Object.entries(freqs)
      .map(([char, freq]) => ({
        char,
        height: freq * infoContent,
      }))
      .filter(l => l.height > 0)
      .sort((a, b) => a.height - b.height || alphabet.indexOf(a.char) - alphabet.indexOf(b.char));

    columns.push({
      position: i + 1,
      totalBits: infoContent,
      entropy,
      errorCorrection,
      ...coverage,
      letters,
    });
  }

  return columns;
}

export const SEQUENCE_LOGO_LIMITS = Object.freeze({ bytes: 2 * 1024 * 1024, rows: 1000, columns: 1000, cells: 1_000_000 });
export const SEQUENCE_LOGO_METHOD = Object.freeze({ id: 'aligned-sequence-logo', version: '1',
  implementation: 'Unweighted per-column resolved-symbol frequencies; Shannon entropy; uniform-background information with Schneider-Stephens small-sample correction' });
export interface SequenceLogoAlignment {
  format: 'fasta' | 'clustal';
  rows: Array<{ id: string; description: string; sequence: string }>;
}
export interface SequenceLogoRequest {
  name: string;
  source: { kind: 'local' | 'catalog' | 'demo'; description: string; reference: string | null };
  /** Exact original text is retained; formatting transformations are declared. */
  content: string;
  alphabet: AlphabetType;
}
export interface SequenceLogoWorkResult {
  request: SequenceLogoRequest;
  alignment: SequenceLogoAlignment;
  columns: LogoColumn[];
  record: AnalysisRecord;
}
const LOGO_REFERENCES = [{ id: 'doi:10.1093/nar/18.20.6097', version: '1990',
  description: 'Schneider and Stephens: sequence logos; information is log2(alphabet size) minus Shannon entropy and (alphabet size - 1)/(2 ln(2) resolved count), clipped at zero.' }];
const LOGO_LIMITATIONS = [
  'Only resolved A/C/G/T (DNA) or the twenty canonical amino acids (protein) enter column frequencies. Gaps and ambiguous symbols remain at their original columns and are counted separately; a wholly unresolved column has null information, not zero.',
  'ASCII letter case and sequence-line whitespace are formatting. Dot is a gap; DNA U is displayed and counted as T. Protein X/B/Z/J/U/O and stop symbols are excluded as unresolved for the declared twenty-letter alphabet. Original source text is retained.',
  'The background is uniform, sequences have equal weight, and small-sample correction is applied per column using the resolved count. Related or duplicated biological sequences are not reweighted. Source IDs do not prove independent sampling or homology.',
  'The app consumes an existing alignment without aligning sequences or establishing biological conservation, expression or function. Zero corrected information can reflect few observations as well as variable letters; no confidence interval is estimated.',
];
const logoObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const logoKeys = (value: object): string => Object.keys(value).sort().join('|');
const logoSame = (a: unknown, b: unknown): boolean => JSON.stringify(analysisJson(a)) === JSON.stringify(analysisJson(b));
function logoText(value: unknown, name: string, maximum = 2000): string {
  if (typeof value !== 'string' || !value.trim() || new TextEncoder().encode(value).length > maximum || /[\u0000-\u001f\u007f-\u009f]/.test(value)) {
    throw new Error(name + ' requires nonempty text without control characters (at most ' + maximum + ' UTF-8 bytes).');
  }
  return value;
}
function logoAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Sequence-logo analysis cancelled.', 'AbortError');
}

/** Strict FASTA and interleaved CLUSTAL/MUSCLE import. Never delete digits,
 * discard an empty sequence, join a missing block, or merge duplicate IDs.
 */
export function parseSequenceLogoAlignment(content: string): SequenceLogoAlignment {
  if (typeof content !== 'string' || content.length > SEQUENCE_LOGO_LIMITS.bytes ||
    new TextEncoder().encode(content).length > SEQUENCE_LOGO_LIMITS.bytes) throw new Error('Logo alignments are limited to 2 MiB.');
  const lines = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const first = lines.findIndex(line => line.trim().length > 0);
  if (first < 0) throw new Error('Supply a nonempty aligned FASTA or CLUSTAL file.');
  const header = lines[first].trim();
  const rows: SequenceLogoAlignment['rows'] = [], seen = new Map<string, number>();
  const add = (id: string, description: string): number => {
    logoText(id, 'Alignment record ID', 512);
    if (/\s/.test(id) || seen.has(id)) throw new Error('Alignment record IDs must be unique and cannot contain whitespace.');
    if (description && /[\u0000-\u001f\u007f-\u009f]/.test(description)) throw new Error('Alignment descriptions cannot contain control characters.');
    if (rows.length >= SEQUENCE_LOGO_LIMITS.rows) throw new Error('Logo alignments allow at most 1,000 sequences.');
    seen.set(id, rows.length); rows.push({ id, description, sequence: '' }); return rows.length - 1;
  };
  const append = (row: number, chunk: string): void => {
    if (!chunk || !/^[A-Za-z.*-]+$/.test(chunk)) throw new Error('Alignment contains an unsupported symbol; no digits or punctuation were removed.');
    rows[row].sequence += chunk;
    if (rows[row].sequence.length > SEQUENCE_LOGO_LIMITS.columns) throw new Error('Logo alignments allow at most 1,000 columns.');
  };
  let format: SequenceLogoAlignment['format'];
  if (header.startsWith('>')) {
    format = 'fasta';
    let current = -1;
    for (const raw of lines.slice(first)) {
      const line = raw.trim();
      if (!line) continue;
      if (line.startsWith('>')) {
        if (current >= 0 && !rows[current].sequence) throw new Error('Empty FASTA records are not silently discarded.');
        const match = /^>(\S+)(?:[ \t]+(.*))?$/.exec(line);
        if (!match) throw new Error('Every FASTA record requires an identifier after >.');
        current = add(match[1], match[2] ?? '');
      } else {
        if (current < 0) throw new Error('Expected a FASTA header before sequence data.');
        append(current, line.replace(/[ \t]/g, ''));
      }
    }
  } else if (/^(?:CLUSTAL|MUSCLE)(?:\s|$)/i.test(header)) {
    format = 'clustal';
    let block = new Set<string>(), blockWidth = 0, firstBlock = true;
    const finishBlock = (): void => {
      if (!block.size) return;
      if (block.size !== rows.length) throw new Error('Every CLUSTAL block must contain every sequence exactly once.');
      block = new Set(); blockWidth = 0; firstBlock = false;
    };
    for (const raw of lines.slice(first + 1)) {
      if (!raw.trim()) { finishBlock(); continue; }
      if (/^[ \t]+[*:. ]+[ \t]*$/.test(raw) || raw.trimStart().startsWith('#')) continue;
      const match = /^[ \t]*(\S+)[ \t]+([A-Za-z.*-]+)(?:[ \t]+(\d+))?[ \t]*$/.exec(raw);
      if (!match) throw new Error('Malformed CLUSTAL sequence line.');
      const [, id, chunk, count] = match;
      if (block.has(id)) throw new Error('Duplicate sequence ID within a CLUSTAL block.');
      if (blockWidth && chunk.length !== blockWidth) throw new Error('CLUSTAL block fragments must have equal widths.');
      if (!firstBlock && !seen.has(id)) throw new Error('A later CLUSTAL block introduces an unknown sequence ID.');
      const row = seen.get(id) ?? add(id, '');
      block.add(id); blockWidth = chunk.length; append(row, chunk);
      if (count !== undefined && Number(count) !== rows[row].sequence.replace(/[.-]/g, '').length) {
        throw new Error('CLUSTAL residue count differs from the supplied sequence fragments.');
      }
    }
    finishBlock();
  } else throw new Error('Expected aligned FASTA or CLUSTAL/MUSCLE input.');
  const width = rows[0]?.sequence.length ?? 0;
  if (!rows.length || !width || rows.some(row => row.sequence.length !== width)) throw new Error('All aligned rows must have the same nonzero length; empty records and missing blocks are unsupported.');
  if (rows.length * width > SEQUENCE_LOGO_LIMITS.cells) throw new Error('Logo alignment exceeds 1,000,000 cells.');
  return { format, rows };
}

export function validateSequenceLogoRequest(value: unknown): SequenceLogoRequest {
  if (!logoObject(value) || logoKeys(value) !== 'alphabet|content|name|source' || !logoObject(value.source) ||
    logoKeys(value.source) !== 'description|kind|reference' || !['local', 'catalog', 'demo'].includes(value.source.kind as string) ||
    value.alphabet !== 'dna' && value.alphabet !== 'protein') throw new Error('Unsupported sequence-logo input or alphabet.');
  const request: SequenceLogoRequest = { name: logoText(value.name, 'Alignment name'),
    source: { kind: value.source.kind as SequenceLogoRequest['source']['kind'], description: logoText(value.source.description, 'Alignment source'),
      reference: value.source.reference === null ? null : logoText(value.source.reference, 'Alignment reference') },
    content: value.content as string, alphabet: value.alphabet };
  const alignment = parseSequenceLogoAlignment(request.content);
  // Alphabet validation is shared with the exact calculation, before any hash.
  computeSequenceLogo(alignment.rows.map(row => row.sequence), request.alphabet);
  return request;
}

export async function executeSequenceLogoRequest(input: SequenceLogoRequest, signal?: AbortSignal): Promise<SequenceLogoWorkResult> {
  logoAbort(signal);
  const request = validateSequenceLogoRequest(input), alignment = parseSequenceLogoAlignment(request.content);
  const columns = computeSequenceLogo(alignment.rows.map(row => row.sequence), request.alphabet);
  const coverage = { available: columns.reduce((n, column) => n + column.resolved, 0),
    total: columns.length * alignment.rows.length, unit: 'records' as const };
  const field = { label: 'Aligned sequence frequencies, observation coverage and corrected information',
    value: analysisJson({ alignment, columns }), units: 'bits' as const, coverage, limitations: LOGO_LIMITATIONS };
  const record = await createAnalysisRecord({ method: SEQUENCE_LOGO_METHOD, inputs: [{ id: 'alignment', accession: null,
    source: request.source.kind, description: request.source.description, data: analysisJson(request) }],
    parameters: { alphabet: request.alphabet, background: 'uniform', correction: 'schneider-stephens', missingness: 'exclude-per-column' },
    seed: null, references: LOGO_REFERENCES, fields: { logo: request.source.kind === 'demo'
      ? { ...field, kind: 'demo', assumptions: ['Explicit demonstration alignment, not observed biological sampling.'] }
      : { ...field, kind: 'sequence-score' } } });
  logoAbort(signal);
  return { request, alignment, columns, record };
}

export async function replaySequenceLogoRecord(content: string, signal?: AbortSignal): Promise<SequenceLogoWorkResult> {
  logoAbort(signal);
  const saved = await parseAnalysisRecord(content.replace(/^\uFEFF/, ''), { methodId: SEQUENCE_LOGO_METHOD.id, methodVersion: SEQUENCE_LOGO_METHOD.version });
  if (saved.inputs.length !== 1 || saved.inputs[0].id !== 'alignment') throw new Error('A sequence-logo record requires its exact original alignment input.');
  const fresh = await executeSequenceLogoRequest(saved.inputs[0].data as unknown as SequenceLogoRequest, signal);
  if (!logoSame(fresh.record, saved)) throw new Error('Fresh sequence-logo computation differs from the saved result, source or method contract.');
  return fresh;
}

/** TSV keeps every alignment column and canonical symbol, including zeros and
 * unavailable information. Export does not accept unchecked saved outputs.
 */
export function exportSequenceLogoTsv(record: AnalysisRecord): string {
  if (!logoSame(record.method, SEQUENCE_LOGO_METHOD) || record.inputs.length !== 1 || record.inputs[0].id !== 'alignment') {
    throw new Error('Expected a supported sequence-logo analysis record.');
  }
  const request = validateSequenceLogoRequest(record.inputs[0].data), alignment = parseSequenceLogoAlignment(request.content);
  const columns = computeSequenceLogo(alignment.rows.map(row => row.sequence), request.alphabet);
  if (!logoSame(record.fields.logo?.value, { alignment, columns })) throw new Error('Sequence-logo columns differ from fresh computation.');
  const alphabet = request.alphabet === 'dna' ? DNA_ALPHABET : PROTEIN_ALPHABET;
  const cell = (value: string | number | null): string => {
    if (value === null) return '';
    if (typeof value === 'number') return String(value);
    const safe = /^\s*[=+@-]/.test(value) ? "'" + value : value;
    return /[\t\r\n"]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
  };
  const rows: Array<Array<string | number | null>> = [
    ['# method', record.method.id, record.method.version], ['# result_id', record.resultId],
    ['# source', request.name, request.source.kind, request.source.description, request.source.reference],
    ['# alphabet', request.alphabet], ['# input_format', alignment.format],
    ['# missing_information', 'Blank entropy, correction and information means no resolved observations, not zero information.'],
    ['# textual_cells', 'Formula-like text receives a leading apostrophe for spreadsheet import; exact original text remains in JSON.'],
    ['position_1based', 'resolved', 'ambiguous', 'gaps', 'total_sequences', 'entropy_bits', 'correction_bits', 'information_bits',
      ...alphabet.map(char => char + '_count'), ...alphabet.map(char => char + '_bits')],
    ...columns.map(column => [column.position, column.resolved, column.ambiguous, column.gaps, alignment.rows.length,
      column.entropy, column.errorCorrection, column.totalBits, ...alphabet.map(char => column.counts[char]),
      ...alphabet.map(char => column.totalBits === null ? null : column.letters.find(letter => letter.char === char)?.height ?? 0)]),
    [], ['# Complete input alignment; original file text is embedded in the JSON record'], ['record_id', 'description', 'aligned_sequence'],
    ...alignment.rows.map(row => [row.id, row.description, row.sequence]),
  ];
  return rows.map(row => row.map(cell).join('\t')).join('\n') + '\n';
}
