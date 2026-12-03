/** Explicit homologous, coding-oriented alignments only. NG86-style equal-weight
 * counting with sense-only shortest paths, then separate JC69 corrections.
 * A descriptive pairwise dN/dS is not a test of selection or a branch estimate.
 * References: Nei & Gojobori 1986, doi:10.1093/oxfordjournals.molbev.a040410;
 * NCBI genetic codes, 2024-09-23. Stop-path convention is recorded explicitly.
 */
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, type AnalysisRecord } from '../analysis-result';
import { getGeneticCode, SUPPORTED_GENETIC_CODES, type GeneticCode } from '../codons';

export const CODON_SELECTION_LIMITS = { bytes: 2 * 1024 * 1024, samples: 32, codons: 30000, pairs: 128, windows: 4096 } as const;
export const CODON_GENETIC_CODES = SUPPORTED_GENETIC_CODES;
export type CodonGeneticCode = GeneticCode;
export interface CodonSequence { id: string; description: string; sequence: string }
export interface CodonProjection {
  method: 'protein-cds-projection'; version: 1;
  /** Exact supplied texts, retained so validation and replay can redo the projection. */
  proteinFasta: string; codingFasta: string;
  /** Complete CDSs may translate a table-specific first initiator to methionine. */
  initiation: 'elongation' | 'complete-cds';
  /** Omission is explicit and removes exactly one final translated stop, if present. */
  terminalStop: 'require-match' | 'omit';
}
export interface CodonAlignmentInput {
  format: 'phage-explorer-codon-alignment'; version: 1 | 2; name: string;
  source: { kind: 'local' | 'demo'; description: string; reference: string; license: string };
  alignment: { fasta: string; homologousCodons: true; orientation: 'coding-5to3'; frame: 0;
    geneticCode: CodonGeneticCode; method: string; reference: string };
  /** Required for version 2; absent from existing version-1 aligned inputs. */
  projection?: CodonProjection;
}
export interface CodonProjectionRequest {
  name: string; source: CodonAlignmentInput['source'];
  alignment: Pick<CodonAlignmentInput['alignment'], 'geneticCode' | 'method' | 'reference'>;
  projection: CodonProjection;
}
export interface CodonSelectionOptions {
  comparison: 'reference' | 'all-pairs'; referenceId: string | null;
  startCodon: number; endCodon: number; windowCodons: number;
  missing: 'pairwise' | 'complete';
}
export type CodonExclusion = 'gap' | 'ambiguous' | 'stop' | 'no-sense-path' | 'complete-deletion' | 'initiation';
export interface CodonCounts {
  retained: number; excluded: Record<Exclude<CodonExclusion, 'initiation'>, number> & { initiation?: number };
  synonymousSites: number; nonsynonymousSites: number;
  synonymousDifferences: number; nonsynonymousDifferences: number;
  pathFilteredCodons: number; rejectedPaths: number;
}
export interface CodonDistance { value: number | null; proportion: number | null; status: 'ok' | 'no-sites' | 'saturated' }
export interface CodonEstimate extends CodonCounts {
  startCodon: number; endCodon: number; dN: CodonDistance; dS: CodonDistance;
  omega: number | null; unavailableReason: string | null;
}
export interface CodonPairResult { left: string; right: string; overall: CodonEstimate; windows: CodonEstimate[] }
export interface CodonSelectionResult {
  options: CodonSelectionOptions; geneticCode: CodonGeneticCode; alignmentCodons: number;
  sequences: Array<{ id: string; description: string; aminoAcids: string }>;
  pairs: CodonPairResult[]; warnings: string[];
  /** Present only for source-projected complete CDSs; these sites are outside the elongation model. */
  initiationColumns?: Array<{ sequenceId: string; alignmentCodon: number }>;
}
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function text(v: unknown, label: string): string {
  if (typeof v !== 'string' || !v.trim() || v.length > 2000 || /[\u0000-\u001f\u007f-\u009f]/.test(v)) throw new Error(`${label} requires nonempty text without control characters.`);
  return v.trim();
}
function keys(v: Record<string, unknown>, allowed: string[], label: string): void {
  if (Object.keys(v).some(k => !allowed.includes(k))) throw new Error(`Unsupported ${label} field.`);
}
function size(v: string): void {
  if (v.length > CODON_SELECTION_LIMITS.bytes || new TextEncoder().encode(v).length > CODON_SELECTION_LIMITS.bytes) throw new Error('Codon alignment input exceeds 2 MiB.');
}
function codeTable(code: CodonGeneticCode): Readonly<Record<string, string>> {
  return getGeneticCode(code).codons;
}
export function translateSelectionCodon(codon: string, code: CodonGeneticCode): string {
  return codeTable(code)[codon.toUpperCase()] ?? 'X';
}
/** Do not strip punctuation/bases or align equal-length raw genomes implicitly. */
export function parseCodonAlignmentFasta(content: string): CodonSequence[] {
  if (typeof content !== 'string') throw new Error('Aligned FASTA text is required.');
  size(content);
  const result: CodonSequence[] = [], ids = new Set<string>(); let current: CodonSequence | null = null;
  for (const line of content.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (line.startsWith('>')) {
      const header = text(line.slice(1), 'FASTA header'), id = header.split(/\s/)[0];
      if (id.length > 256 || ids.has(id)) throw new Error('FASTA IDs must be unique and at most 256 characters.');
      ids.add(id); current = { id, description: header, sequence: '' }; result.push(current);
      if (result.length > CODON_SELECTION_LIMITS.samples) throw new Error('Use at most 32 coding sequences.');
    } else {
      if (!current || !/^[ACGTRYSWKMBDHVN-]+$/i.test(line)) throw new Error('FASTA sequence lines require DNA/IUPAC or gap symbols without embedded whitespace.');
      current.sequence += line.toUpperCase();
      if (current.sequence.length > 3 * CODON_SELECTION_LIMITS.codons) throw new Error('Alignment exceeds 30000 codons.');
    }
  }
  const width = result[0]?.sequence.length ?? 0;
  if (result.length < 2 || !width || width % 3 || result.some(row => row.sequence.length !== width)) {
    throw new Error('Supply 2–32 aligned coding sequences of equal nonzero length divisible by three.');
  }
  for (const row of result) for (let i = 0; i < width; i += 3) {
    const codon = row.sequence.slice(i, i + 3);
    if (codon.includes('-') && codon !== '---') throw new Error(`Partial-codon gap in ${row.id} at alignment codon ${i / 3 + 1}; frameshifts are unsupported.`);
  }
  return result;
}

function projectionFasta(content: string, molecule: 'protein' | 'coding'): CodonSequence[] {
  if (typeof content !== 'string') throw new Error(`Supply ${molecule} FASTA text.`);
  size(content);
  const rows: CodonSequence[] = [], ids = new Set<string>();
  const alphabet = molecule === 'protein' ? /^[ACDEFGHIKLMNPQRSTVWYX*-]+$/i : /^[ACGTRYSWKMBDHVN]+$/i;
  const maximum = CODON_SELECTION_LIMITS.codons * (molecule === 'protein' ? 1 : 3);
  for (const line of content.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (line.startsWith('>')) {
      const header = text(line.slice(1), `${molecule} FASTA header`), id = header.split(/\s/)[0];
      if (id.length > 256 || ids.has(id)) throw new Error(`Duplicate or oversized ${molecule} FASTA identifier: ${id}.`);
      ids.add(id); rows.push({ id, description: header, sequence: '' });
      if (rows.length > CODON_SELECTION_LIMITS.samples) throw new Error('Project at most 32 coding sequences.');
    } else {
      if (!rows.length || !alphabet.test(line)) throw new Error(molecule === 'protein'
        ? 'Aligned proteins require canonical amino acids, X, terminal * or - gaps without embedded whitespace.'
        : 'Coding FASTA requires ungapped DNA/IUPAC bases in coding orientation without embedded whitespace.');
      const row = rows[rows.length - 1]; row.sequence += line.toUpperCase();
      if (row.sequence.length > maximum) throw new Error('Codon projection exceeds the 30000-codon limit.');
    }
  }
  if (rows.length < 2 || rows.some(row => !row.sequence.length)) throw new Error(`Supply 2–32 nonempty ${molecule} FASTA records.`);
  if (molecule === 'protein' && rows.some(row => row.sequence.length !== rows[0].sequence.length)) {
    throw new Error('Protein FASTA must already be aligned with equal column counts; no protein alignment is inferred.');
  }
  if (molecule === 'coding' && rows.some(row => row.sequence.length % 3)) throw new Error('Every CDS must contain complete codons in frame zero; frameshifts and partial codons are unsupported.');
  return rows;
}
function projectionSettings(value: unknown): CodonProjection {
  if (!object(value)) throw new Error('Version-2 codon input requires its exact protein/CDS projection sources.');
  keys(value, ['method', 'version', 'proteinFasta', 'codingFasta', 'initiation', 'terminalStop'], 'codon projection');
  if (value.method !== 'protein-cds-projection' || value.version !== 1 ||
    !['elongation', 'complete-cds'].includes(String(value.initiation)) || !['require-match', 'omit'].includes(String(value.terminalStop)) ||
    typeof value.proteinFasta !== 'string' || typeof value.codingFasta !== 'string') {
    throw new Error('Declare protein-cds-projection version 1, elongation/complete-cds initiation and require-match/omit terminal stops.');
  }
  size(value.proteinFasta); size(value.codingFasta);
  return { method: 'protein-cds-projection', version: 1, proteinFasta: value.proteinFasta, codingFasta: value.codingFasta,
    initiation: value.initiation as CodonProjection['initiation'], terminalStop: value.terminalStop as CodonProjection['terminalStop'] };
}
interface ProjectedCodingRow extends CodonSequence { omittedTerminalStop: string | null }
/** Every non-gap protein symbol consumes exactly one source codon. The supplied
 * protein alignment establishes column placement, never the homology itself.
 * This is bounded linear projection, not a frameshift-tolerant aligner.
 */
function projectRows(projection: CodonProjection, code: CodonGeneticCode, progress: (phase: string) => void): ProjectedCodingRow[] {
  const proteins = projectionFasta(projection.proteinFasta, 'protein'), coding = projectionFasta(projection.codingFasta, 'coding');
  const table = getGeneticCode(code), byId = new Map(coding.map(row => [row.id, row]));
  if (coding.length !== proteins.length || proteins.some(row => !byId.has(row.id))) {
    throw new Error('Protein and CDS FASTA must have exactly the same unique identifiers; unmatched records are not dropped or guessed.');
  }
  return proteins.map((protein, index) => {
    const dna = byId.get(protein.id)!.sequence;
    const ungapped = protein.sequence.replaceAll('-', '');
    if (!ungapped.length || ungapped.slice(0, -1).includes('*')) throw new Error(`Protein ${protein.id} is empty or contains an internal stop; provide an intact coding translation.`);
    const finalCodon = dna.slice(-3), omittedTerminalStop = projection.terminalStop === 'omit' && table.codons[finalCodon] === '*' ? finalCodon : null;
    if (omittedTerminalStop && ungapped.endsWith('*')) throw new Error(`Protein ${protein.id} includes a terminal stop; use require-match to retain that column.`);
    const sourceLength = dna.length - (omittedTerminalStop ? 3 : 0);
    if (ungapped.length * 3 !== sourceLength) throw new Error(`Protein/CDS length mismatch for ${protein.id}; every residue must have one complete source codon and no bases may be silently discarded.`);
    if (projection.initiation === 'complete-cds' && !table.starts.includes(dna.slice(0, 3))) {
      throw new Error(`CDS ${protein.id} does not start with an initiator in NCBI table ${code}. Use elongation only for explicitly partial/trimmed coding input.`);
    }
    let offset = 0;
    const projected: string[] = [];
    for (let column = 0; column < protein.sequence.length; column++) {
      if (column % 1024 === 0) progress(`Projecting protein ${index + 1}/${proteins.length}, alignment column ${column + 1}`);
      const residue = protein.sequence[column];
      if (residue === '-') { projected.push('---'); continue; }
      const codon = dna.slice(offset, offset + 3);
      const translated = offset === 0 && projection.initiation === 'complete-cds' ? 'M' : table.codons[codon] ?? 'X';
      if (translated !== residue) throw new Error(`Translation mismatch for ${protein.id} at protein residue ${offset / 3 + 1}, alignment column ${column + 1}: ${codon} translates to ${translated}, not ${residue}, under table ${code}.`);
      projected.push(codon); offset += 3;
    }
    return { id: protein.id, description: protein.description, sequence: projected.join(''), omittedTerminalStop };
  });
}
const projectedFasta = (rows: readonly CodonSequence[]): string => rows.map(row => `>${row.description}\n${row.sequence}`).join('\n') + '\n';

/** Prepare a source-bound codon alignment from an existing protein MSA and its
 * matching coding FASTA. Original source text and explicit policies survive export.
 */
export function projectProteinCodonAlignment(value: CodonProjectionRequest, progress: (phase: string) => void = () => {}): CodonAlignmentInput {
  if (!object(value) || !object(value.alignment)) throw new Error('Supply protein/CDS projection sources and coding provenance.');
  keys(value, ['name', 'source', 'alignment', 'projection'], 'projection request');
  keys(value.alignment, ['geneticCode', 'method', 'reference'], 'protein alignment declaration');
  const projection = projectionSettings(value.projection), rows = projectRows(projection, value.alignment.geneticCode, progress);
  return validateCodonAlignment({ format: 'phage-explorer-codon-alignment', version: 2, name: value.name, source: value.source,
    alignment: { ...value.alignment, fasta: projectedFasta(rows), homologousCodons: true, orientation: 'coding-5to3', frame: 0 }, projection });
}

export function validateCodonAlignment(value: unknown): CodonAlignmentInput {
  if (!object(value) || value.format !== 'phage-explorer-codon-alignment' || (value.version !== 1 && value.version !== 2) || !object(value.source) || !object(value.alignment)) throw new Error('Unsupported codon-alignment format/version.');
  keys(value, ['format', 'version', 'name', 'source', 'alignment', ...(value.version === 2 ? ['projection'] : [])], 'dataset');
  keys(value.source, ['kind', 'description', 'reference', 'license'], 'source');
  keys(value.alignment, ['fasta', 'homologousCodons', 'orientation', 'frame', 'geneticCode', 'method', 'reference'], 'alignment');
  const a = value.alignment, s = value.source;
  if (!['local', 'demo'].includes(String(s.kind)) || a.homologousCodons !== true || a.orientation !== 'coding-5to3' || a.frame !== 0) {
    throw new Error('Declare homologous codons in coding 5′→3′ orientation starting at frame zero. Equal lengths, gene names or genomic coordinates do not establish an alignment.');
  }
  codeTable(a.geneticCode as CodonGeneticCode); parseCodonAlignmentFasta(a.fasta as string);
  const projection = value.version === 2 ? projectionSettings(value.projection) : null;
  if (projection && projectedFasta(projectRows(projection, a.geneticCode as CodonGeneticCode, () => {})) !== a.fasta) {
    throw new Error('Projected codon alignment differs from the retained protein/CDS sources and policies.');
  }
  const input: CodonAlignmentInput = { format: 'phage-explorer-codon-alignment', version: value.version, name: text(value.name, 'Dataset name'),
    source: { kind: s.kind as 'local' | 'demo', description: text(s.description, 'Source description'), reference: text(s.reference, 'Source reference'), license: text(s.license, 'License/permissions') },
    alignment: { fasta: a.fasta as string, homologousCodons: true, orientation: 'coding-5to3', frame: 0,
      geneticCode: a.geneticCode as CodonGeneticCode, method: text(a.method, 'Alignment method'), reference: text(a.reference, 'Homology/CDS provenance') },
    ...(projection ? { projection } : {}) };
  size(JSON.stringify(input)); return input;
}

/** Zero-based source coordinates are reconstructed, never trusted from a saved table. */
export function exportCodonProjectionTsv(value: CodonAlignmentInput): string {
  const input = validateCodonAlignment(value);
  if (!input.projection) throw new Error('Coordinate mapping requires an alignment projected from retained protein/CDS sources.');
  const rows = projectRows(input.projection, input.alignment.geneticCode, () => {});
  const cell = (value: string | number | null) => value === null ? '' : JSON.stringify(value);
  const lines = [
    '# Protein-guided codon projection. Zero-based half-open coordinates in the supplied coding FASTA, not genomic coordinates.',
    '# Text cells are JSON strings; blank coordinates are gaps or an explicitly omitted terminal stop. Protein/CDS identity does not prove homology.',
    `# NCBI table=${input.alignment.geneticCode}; initiation=${input.projection.initiation}; terminal_stop=${input.projection.terminalStop}`,
    'sequence_id\talignment_codon_start\talignment_codon_end\tcoding_base_start\tcoding_base_end\tamino_acid\tcodon\tstatus',
  ];
  let bytes = new TextEncoder().encode(lines.join('\n')).length + 1;
  const append = (line: string) => {
    bytes += new TextEncoder().encode(line).length + 1;
    if (bytes > 10 * 1024 * 1024) throw new Error('Codon source map exceeds 10 MiB. Project a smaller alignment; no partial map was exported.');
    lines.push(line);
  };
  for (const row of rows) {
    // Keep formula-like identifiers literal in spreadsheet consumers. The exact
    // identifier remains available in both retained source FASTAs and JSON.
    const id = /^[=+@-]/.test(row.id) ? "'" + row.id : row.id;
    let offset = 0;
    for (let column = 0; column < row.sequence.length / 3; column++) {
      const codon = row.sequence.slice(column * 3, column * 3 + 3), gap = codon === '---';
      const initiated = !gap && offset === 0 && input.projection.initiation === 'complete-cds';
      const aminoAcid = gap ? '-' : initiated ? 'M' : translateSelectionCodon(codon, input.alignment.geneticCode);
      append([id, column, column + 1, gap ? null : offset, gap ? null : offset + 3, aminoAcid, codon,
        gap ? 'alignment-gap' : initiated ? 'initiator' : aminoAcid === 'X' ? 'ambiguous-codon' : 'translated'].map(cell).join('\t'));
      if (!gap) offset += 3;
    }
    if (row.omittedTerminalStop) append([id, null, null, offset, offset + 3, '*', row.omittedTerminalStop, 'omitted-terminal-stop'].map(cell).join('\t'));
  }
  return lines.join('\n') + '\n';
}
export function resolveCodonSelectionOptions(input: CodonAlignmentInput, settings: unknown = {}): CodonSelectionOptions {
  if (!object(settings)) throw new Error('Codon settings must be an object.');
  keys(settings, ['comparison', 'referenceId', 'startCodon', 'endCodon', 'windowCodons', 'missing'], 'codon setting');
  const rows = parseCodonAlignmentFasta(input.alignment.fasta), total = rows[0].sequence.length / 3;
  const comparison = settings.comparison ?? 'reference', missing = settings.missing ?? 'pairwise';
  const referenceId = comparison === 'reference' ? settings.referenceId ?? rows[0].id : settings.referenceId ?? null;
  if (!['reference', 'all-pairs'].includes(String(comparison)) || !['pairwise', 'complete'].includes(String(missing)) ||
    comparison === 'reference' && !rows.some(row => row.id === referenceId) || comparison === 'all-pairs' && referenceId !== null) throw new Error('Use an existing reference ID or all-pairs with no reference, and pairwise/complete deletion.');
  const startCodon = settings.startCodon ?? 0, endCodon = settings.endCodon ?? total, windowCodons = settings.windowCodons ?? 50;
  if (![startCodon, endCodon, windowCodons].every(Number.isSafeInteger) || Number(startCodon) < 0 || Number(endCodon) > total || Number(endCodon) <= Number(startCodon) || Number(windowCodons) < 1 || Number(windowCodons) > 10000) throw new Error('Use a valid zero-based half-open codon range and window size 1–10000.');
  const pairs = comparison === 'reference' ? rows.length - 1 : rows.length * (rows.length - 1) / 2;
  if (pairs > CODON_SELECTION_LIMITS.pairs || pairs * Math.ceil((Number(endCodon) - Number(startCodon)) / Number(windowCodons)) > CODON_SELECTION_LIMITS.windows) throw new Error('Request exceeds the 128-pair/4096-window budget. Select a reference, narrower range or larger windows. No partial result was computed.');
  return { comparison: comparison as CodonSelectionOptions['comparison'], referenceId: referenceId as string | null,
    startCodon: Number(startCodon), endCodon: Number(endCodon), windowCodons: Number(windowCodons), missing: missing as CodonSelectionOptions['missing'] };
}
const empty = (): CodonCounts => ({ retained: 0, excluded: { gap: 0, ambiguous: 0, stop: 0, 'no-sense-path': 0, 'complete-deletion': 0 },
  synonymousSites: 0, nonsynonymousSites: 0, synonymousDifferences: 0, nonsynonymousDifferences: 0, pathFilteredCodons: 0, rejectedPaths: 0 });
function exclusion(codon: string, table: Readonly<Record<string, string>>): Exclude<CodonExclusion, 'initiation'> | null {
  if (codon === '---') return 'gap';
  if (!/^[ACGT]{3}$/.test(codon)) return 'ambiguous';
  return table[codon] === '*' ? 'stop' : null;
}
/** All three alternatives at each position contribute; stop neighbours count as nonsynonymous opportunities. */
function opportunities(codon: string, table: Readonly<Record<string, string>>): number {
  let syn = 0;
  for (let i = 0; i < 3; i++) for (const base of 'ACGT') {
    if (base !== codon[i] && table[codon.slice(0, i) + base + codon.slice(i + 1)] === table[codon]) syn++;
  }
  return syn / 3;
}
export interface CodonContribution { synonymousSites: number; nonsynonymousSites: number; synonymousDifferences: number;
  nonsynonymousDifferences: number; acceptedPaths: number; rejectedPaths: number }
function contribution(a: string, b: string, table: Readonly<Record<string, string>>): CodonContribution | null {
  if (exclusion(a, table) || exclusion(b, table)) return null;
  const positions = [0, 1, 2].filter(i => a[i] !== b[i]);
  let syn = 0, paths = 0, rejected = 0;
  const visit = (current: string, remaining: number[], count: number) => {
    if (!remaining.length) { syn += count; paths++; return; }
    for (const pos of remaining) {
      const next = current.slice(0, pos) + b[pos] + current.slice(pos + 1);
      const rest = remaining.filter(i => i !== pos);
      // Count every discarded complete ordering (there are at most 3! paths).
      if (table[next] === '*') { rejected += rest.length === 2 ? 2 : 1; continue; }
      visit(next, rest, count + Number(table[current] === table[next]));
    }
  };
  visit(a, positions, 0);
  if (!paths) return null;
  const synonymousSites = (opportunities(a, table) + opportunities(b, table)) / 2;
  return { synonymousSites, nonsynonymousSites: 3 - synonymousSites,
    synonymousDifferences: syn / paths, nonsynonymousDifferences: positions.length - syn / paths,
    acceptedPaths: paths, rejectedPaths: rejected };
}
export function countCodonPair(a: string, b: string, code: CodonGeneticCode): CodonContribution | null {
  if (!/^[ACGTRYSWKMBDHVN-]{3}$/i.test(a) || !/^[ACGTRYSWKMBDHVN-]{3}$/i.test(b)) throw new Error('Expected two three-base DNA codons.');
  return contribution(a.toUpperCase(), b.toUpperCase(), codeTable(code));
}
function distance(differences: number, sites: number): CodonDistance {
  if (!(sites > 0)) return { value: null, proportion: null, status: 'no-sites' };
  const p = differences / sites;
  return p >= 0.75 ? { value: null, proportion: p, status: 'saturated' }
    : { value: -0.75 * Math.log1p(-4 * p / 3) || 0, proportion: p, status: 'ok' };
}
function estimate(count: CodonCounts, startCodon: number, endCodon: number): CodonEstimate {
  const dN = distance(count.nonsynonymousDifferences, count.nonsynonymousSites), dS = distance(count.synonymousDifferences, count.synonymousSites);
  const reason = !count.retained ? 'No comparable sense codons.' : dS.status !== 'ok' ? `Synonymous distance is ${dS.status}.` :
    dN.status !== 'ok' ? `Nonsynonymous distance is ${dN.status}.` : dS.value === 0 ? 'No synonymous changes; dN/dS is undefined, not 1 or an arbitrary large number.' : null;
  return { ...count, startCodon, endCodon, dN, dS, omega: reason ? null : dN.value! / dS.value!, unavailableReason: reason };
}
function add(target: CodonCounts, source: CodonCounts): void {
  target.retained += source.retained;
  for (const k of Object.keys(source.excluded) as CodonExclusion[]) target.excluded[k] = (target.excluded[k] ?? 0) + (source.excluded[k] ?? 0);
  for (const k of ['synonymousSites', 'nonsynonymousSites', 'synonymousDifferences', 'nonsynonymousDifferences', 'pathFilteredCodons', 'rejectedPaths'] as const) target[k] += source[k];
}
export function analyzeCodonSelection(value: CodonAlignmentInput, settings: unknown = {}, progress: (phase: string) => void = () => {}): CodonSelectionResult {
  const input = validateCodonAlignment(value), options = resolveCodonSelectionOptions(input, settings);
  const rows = parseCodonAlignmentFasta(input.alignment.fasta), table = codeTable(input.alignment.geneticCode);
  const initiators = input.projection?.initiation === 'complete-cds'
    ? rows.map(row => row.sequence.search(/[ACGTRYSWKMBDHVN]/) / 3) : null;
  const initiationColumns = initiators ? rows.map((row, i) => ({ sequenceId: row.id, alignmentCodon: initiators[i] })) : null;
  const anyInitiator = new Set(initiators ?? []);
  const counts = () => { const result = empty(); if (initiators) result.excluded.initiation = 0; return result; };
  const pairIds: [number, number][] = [];
  for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) {
    if (options.comparison === 'all-pairs' || rows[i].id === options.referenceId || rows[j].id === options.referenceId) {
      pairIds.push(rows[j].id === options.referenceId ? [j, i] : [i, j]);
    }
  }
  const masked = new Set<number>();
  if (options.missing === 'complete') for (let k = options.startCodon; k < options.endCodon; k++) {
    if (rows.some(row => exclusion(row.sequence.slice(3 * k, 3 * k + 3), table))) masked.add(k);
  }
  const cache = new Map<string, CodonContribution | null>();
  const pairs = pairIds.map(([i, j], index): CodonPairResult => {
    progress(`Comparing coding pair ${index + 1}/${pairIds.length}`);
    const overall = counts(), windows: CodonEstimate[] = [];
    for (let start = options.startCodon; start < options.endCodon; start += options.windowCodons) {
      const end = Math.min(options.endCodon, start + options.windowCodons), count = counts();
      for (let k = start; k < end; k++) {
        if ((k - options.startCodon) % 1024 === 0) progress(`Coding pair ${index + 1}/${pairIds.length}, alignment codon ${k + 1}`);
        const a = rows[i].sequence.slice(3 * k, 3 * k + 3), b = rows[j].sequence.slice(3 * k, 3 * k + 3);
        const why = exclusion(a, table) ?? exclusion(b, table);
        if (why) { count.excluded[why]++; continue; }
        if (masked.has(k)) { count.excluded['complete-deletion']++; continue; }
        if (initiators && (options.missing === 'complete' ? anyInitiator.has(k) : initiators[i] === k || initiators[j] === k)) {
          count.excluded.initiation = (count.excluded.initiation ?? 0) + 1; continue;
        }
        const key = a + b;
        if (!cache.has(key)) cache.set(key, contribution(a, b, table));
        const item = cache.get(key);
        if (!item) { count.excluded['no-sense-path']++; continue; }
        count.retained++;
        count.synonymousSites += item.synonymousSites; count.nonsynonymousSites += item.nonsynonymousSites;
        count.synonymousDifferences += item.synonymousDifferences; count.nonsynonymousDifferences += item.nonsynonymousDifferences;
        count.pathFilteredCodons += Number(item.rejectedPaths > 0); count.rejectedPaths += item.rejectedPaths;
      }
      add(overall, count); windows.push(estimate(count, start, end));
    }
    return { left: rows[i].id, right: rows[j].id, overall: estimate(overall, options.startCodon, options.endCodon), windows };
  });
  return { options, geneticCode: input.alignment.geneticCode, alignmentCodons: rows[0].sequence.length / 3,
    sequences: rows.map((row, index) => ({ id: row.id, description: row.description,
      aminoAcids: row.sequence.match(/.../g)!.map((c, column) => c === '---' ? '-' : initiators?.[index] === column ? 'M' : table[c] ?? 'X').join('') })), pairs,
    ...(initiationColumns ? { initiationColumns } : {}),
    warnings: [
      'Conditional pairwise counting, not a statistical test of selection, branch-specific inference, fitness prediction or proof of homology. No adaptive/purifying classification or confidence interval is assigned.',
      'Homology, coding orientation, reading frame, genetic code and source are declarations supplied by the user, not inferred from equal length, reference names or a whole-genome comparison.',
      'Equal mutation opportunities at each codon position; synonymous opportunities averaged over both sense codons. Stop-producing neighbours count as nonsynonymous opportunities. Changes average only shortest paths with sense-codon intermediates.',
      'Sense-only shortest-path counting is an explicit NG86-style convention; implementations that include stop intermediates can differ. No transition bias, codon-frequency model, recombination, phylogeny or ancestral branch assignment is fitted.',
      'Gapped, ambiguous and stop-containing codons are excluded with counts, never translated as ordinary residues. Complete deletion additionally masks a column in all pairs when any supplied sequence is unusable there.',
      'JC69 corrections are applied separately to pooled synonymous and nonsynonymous counts/sites. Saturation is unavailable, not clamped. Overall estimates pool evidence and do not average window ratios.',
      'Coordinates are zero-based half-open alignment codons (multiply by three for alignment columns), not genomic locations. Codon gaps are not removed; partial-codon gaps/frameshifts are rejected.',
      ...(initiators ? ['Declared complete-CDS initiation columns are excluded from the elongation dN/dS model: pairwise deletion excludes either member\'s initiator, while complete deletion excludes every supplied initiator column. Initiator methionine is retained in displayed protein translations.']
        : ['Initiation-codon recoding is not modelled. Windows are descriptive and pairs share ancestry; many large ratios are not multiple independent demonstrations of adaptation.']),
      ...(input.projection ? [
        `Protein-guided input was reprojected from its exact retained protein/CDS FASTAs using ${input.projection.initiation} initiation and ${input.projection.terminalStop} terminal-stop handling. Every non-gap protein symbol consumes one source codon; every protein gap becomes ---.`,
        'Projection checks residue/codon consistency under the declared code, not biological homology. X requires an ambiguous source codon and remains excluded from dN/dS. Initiation handling is explicit; retained non-initiation codons use elongation meanings. Windows are descriptive and shared ancestry is not an independent selection test.',
      ] : []),
      ...(input.source.kind === 'demo' ? ['Explicit synthetic demonstration; no empirical sequence or organism-specific inference.'] : []),
    ] };
}
const METHOD = { id: 'aligned-codon-dnds', version: '1', implementation: 'NG86-style equal opportunities; mean sense-only shortest paths; pooled JC69; explicit table and deletion masks' };
export function createCodonSelectionRecord(value: CodonAlignmentInput, result: CodonSelectionResult): Promise<AnalysisRecord> {
  const input = validateCodonAlignment(value);
  const coverage = { available: result.pairs.reduce((n, p) => n + p.overall.retained, 0), total: result.pairs.length * (result.options.endCodon - result.options.startCodon), unit: 'records' as const };
  const context = { label: 'Conditional aligned-CDS pairwise dN/dS, counts and window diagnostics', value: analysisJson(result), units: 'dimensionless' as const, coverage, limitations: result.warnings };
  return createAnalysisRecord({ method: METHOD, inputs: [{ id: 'codonAlignment', accession: null, source: input.source.kind, description: input.name, data: analysisJson(input) }],
    parameters: analysisJson(result.options) as AnalysisRecord['parameters'], seed: null,
    references: [{ id: 'NG86', version: '1986', description: 'Nei and Gojobori; doi:10.1093/oxfordjournals.molbev.a040410. Sense-only path convention specified in the implementation.' },
      { id: 'NCBI-translation-tables', version: '2024-09-23', description: `Explicit table ${input.alignment.geneticCode}; https://www.ncbi.nlm.nih.gov/Taxonomy/Utils/wprintgc.cgi` }],
    fields: { comparisons: input.source.kind === 'demo' ? { ...context, kind: 'demo', assumptions: ['Supplied synthetic codon alignment and the recorded counting model.'] }
      : { ...context, kind: 'fitted-estimate', fit: { dataInput: 'codonAlignment', objective: 'Equal-opportunity sense-path counts with separate JC69 corrections; no selection hypothesis test.', uncertainty: { kind: 'not-estimated' } } } } });
}
export async function replayCodonSelectionRecord(content: string, progress: (phase: string) => void = () => {}): Promise<{ input: CodonAlignmentInput; result: CodonSelectionResult; record: AnalysisRecord }> {
  const saved = await parseAnalysisRecord(content, { methodId: METHOD.id, methodVersion: METHOD.version });
  if (saved.inputs.length !== 1 || saved.inputs[0].id !== 'codonAlignment') throw new Error('Unsupported codon comparison input contract.');
  const input = validateCodonAlignment(saved.inputs[0].data), result = analyzeCodonSelection(input, saved.parameters, progress);
  const record = await createCodonSelectionRecord(input, result);
  if (record.resultId !== saved.resultId || record.cacheKey !== saved.cacheKey) throw new Error('Fresh codon comparison differs from the saved evidence.');
  return { input, result, record };
}
