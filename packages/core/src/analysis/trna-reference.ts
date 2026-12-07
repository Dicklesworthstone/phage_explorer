/** Supplied-reference tRNA adaptation, without inferred host pools or wobble rules.
 * dos Reis, Savva & Wernisch (2004), doi:10.1093/nar/gkh834, equations 1–3:
 * W_i = sum_j(copyNumber_j * efficiency_ij); w_i = W_i / max(W).
 * The author's tAI manual excludes Met and stops (60 standard-code codons),
 * and its codonM workflow omits the first complete CDS codon (initiator):
 * https://cloud.r-project.org/web/packages/tAI/refman/tAI.html (get.tai/get.ws).
 * This implementation consumes an explicit decoding matrix, not fitted/default
 * efficiencies. The optional published geometric-mean rule applies to known
 * zero W only; missing counts/decoding never acquire invented weights.
 */
import { getGeneticCode } from '../codons';
import { GENOME_IMPORT_LIMITS, getGeneMapSegments } from '../genome-import';
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord,
  type AnalysisCoverage, type AnalysisRecord } from '../analysis-result';
import { reconstructCdsReference, type CdsReference } from './cds-consequences';
import { CODON_REFERENCE_LIMITS, type ReferenceCodonGenome } from './codon-reference';
import type { GeneInfo } from '../types';

export const TRNA_REFERENCE_METHOD = { id: 'reference-trna-adaptation', version: '1',
  implementation: 'explicit gene-copy/decoding-efficiency matrix; complete 60-codon normalization; validated CDS tAI with declared zero-weight policy' } as const;
export const TRNA_REFERENCE_LIMITS = { ...CODON_REFERENCE_LIMITS, bytes: 512 * 1024,
  evidenceBytes: 10 * 1024 * 1024, isoacceptors: 1024, decodings: 4096, segments: GENOME_IMPORT_LIMITS.segments } as const;
export interface TrnaReference {
  format: 'phage-explorer-trna-reference'; version: 1;
  name: string; organism: string; geneticCode: 1 | 11;
  source: { citation: string; version: string; units: 'gene-copies'; copyNumberDefinition: string };
  isoacceptors: Array<{
    id: string;
    /** Explicit 5-prime to 3-prime RNA anticodon. Modified-base decoding is
     * supplied in the matrix, never inferred from this sequence label. */
    anticodon: string;
    aminoAcid: string;
    /** Null is unknown, 0 is a reported absence. Counts are not expression. */
    geneCopies: number | null;
  }>;
  decoding: {
    citation: string; version: string;
    /** Uppercase DNA codons, excluding Met and stops. An omitted codon is
     * unknown; an empty list explicitly declares no recognizing isoacceptor. */
    codons: Record<string, Array<{ trnaId: string; efficiency: number }>>;
  };
  zeroWeightPolicy: 'unavailable' | 'geometric-mean';
}
export interface ReferenceTrnaOptions { geneIds?: number[] | null }
export type ReferenceTrnaWeightStatus = 'weighted' | 'zero-replaced' | 'zero-unavailable'
  | 'missing-decoding' | 'missing-copy-number' | 'normalization-unavailable' | 'weight-unrepresentable';
export interface ReferenceTrnaWeight {
  codon: string; aminoAcid: string; absoluteWeight: number | null; relativeWeight: number | null;
  status: ReferenceTrnaWeightStatus;
  contributions: Array<{ trnaId: string; geneCopies: number | null; efficiency: number; weight: number | null }>;
}
export interface ReferenceTrnaCoverage {
  totalCodons: number; mappedCodons: number; knownCodons: number; scoredCodons: number;
  missingCodons: string[]; missingCopyNumberIds: string[];
  maxAbsoluteWeight: number | null; zeroReplacement: number | null; normalized: boolean;
  reasons: string[];
}
export interface ReferenceTrnaGene {
  geneId: number; label: string; startPos: number; endPos: number; strand: string;
  geneticCode: number; codonStart: number; segments: CdsReference['segments'];
  status: 'scored' | 'unavailable'; tai: number | null;
  completeCodons: number; eligibleCodons: number; scoredCodons: number;
  initiatorCodons: number; methionineCodons: number; stopCodons: number; zeroReplacedCodons: number; unavailableCodons: number;
  codonCounts: Record<string, number>; missingCodons: Record<string, number>; reasons: string[];
}
export interface ReferenceTrnaAnalysis {
  reference: TrnaReference; referenceCoverage: ReferenceTrnaCoverage; weights: ReferenceTrnaWeight[];
  genes: ReferenceTrnaGene[];
  /** The pooled geometric mean contains only fully scorable genes. Coverage
   * also reports codons in validated genes whose full score is unavailable. */
  summary: { tai: number | null; totalGenes: number; validatedGenes: number; scoredGenes: number;
    eligibleCodons: number; coveredCodons: number; scoredCodons: number; zeroReplacedCodons: number; unavailableCodons: number };
}
export interface ReferenceTrnaExperiment { analysis: ReferenceTrnaAnalysis; record: AnalysisRecord }

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object'
  && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const AMINO_ACIDS = /^[ACDEFGHIKLMNPQRSTVWY]$/;
const LIMITATIONS = [
  'Gene copy numbers and decoding efficiencies are supplied reference assertions with separate citations and versions. No host identity, anticodon recognition, wobble penalty, modification state or tRNA abundance is inferred.',
  'W is the sum of gene copies times the explicitly supplied decoding efficiency (1 minus the selective constraint). Relative weights are normalized across all 60 standard-code sense codons other than Met. Tables 1 and 11 share these elongation meanings; either query table is supported and each deposited translation is validated under its own declared table.',
  'Omitted decoding rows and null gene-copy counts are missing evidence, not zero. A complete 60-codon weight census is required to determine the global maximum. Empty decoding lists explicitly assert no recognition under the supplied model.',
  'With the geometric-mean policy, known zero weights receive the geometric mean of nonzero relative weights. This is an explicit model imputation, not observed decoding or measured expression. The unavailable policy withholds genes consuming a known zero. An all-zero reference has no normalization.',
  'The first complete CDS codon at codon_start 1 is omitted as the annotated initiation position, including an alternative start. A phased transcript (codon_start 2 or 3) does not imply an initiation position. Other Met and stop triplets are excluded. Remaining original transcript DNA codons use their ordinary standard-code meanings.',
  'Only complete, resolved, explicitly annotated CDS with supported coordinates, phase, translation table and deposited translation are counted. Partial, pseudo, exceptional and duplicate transcript annotations are excluded as whole genes. Joined and reverse CDS follow exact transcript order.',
  'A gene tAI requires a relative weight for every eligible codon. The pooled tAI is a codon-weighted geometric mean of fully scorable genes only. This reference-relative sequence score does not measure translation rate, expression, fitness, infectivity or host range.',
  'Replay recomputes all weights, CDS counts, exclusions and scores from the exact embedded reference text and query inputs. Hashes identify content and do not authenticate source assertions or establish biological suitability.',
];
function exactKeys(value: Record<string, unknown>, keys: string[], label: string): void {
  const actual = Object.keys(value);
  if (actual.length !== keys.length || actual.some(key => !keys.includes(key))) throw new Error(`${label} has missing or unsupported fields.`);
}
function printable(value: unknown, label: string, maximum = 2000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum || /[\u0000-\u001f\u007f-\u009f]/.test(value)) {
    throw new Error(`${label} needs 1–${maximum} printable characters.`);
  }
  return value;
}
function identifier(value: unknown, label: string): string {
  const id = printable(value, label, 120);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(id)) throw new Error(`${label} must use letters, numbers, dots, colons, underscores or hyphens.`);
  return id;
}
/** Strict explicit data contract. No count/frequency conversion or guessed
 * recognition matrix is performed. Original text is retained by experiments. */
export function parseTrnaReference(content: string): TrnaReference {
  if (typeof content !== 'string' || content.length > TRNA_REFERENCE_LIMITS.bytes
    || new TextEncoder().encode(content).length > TRNA_REFERENCE_LIMITS.bytes) throw new Error('tRNA reference exceeds the 512 KiB limit.');
  const value: unknown = JSON.parse(content);
  if (!object(value)) throw new Error('Expected a tRNA-reference JSON object.');
  exactKeys(value, ['format', 'version', 'name', 'organism', 'geneticCode', 'source', 'isoacceptors', 'decoding', 'zeroWeightPolicy'], 'tRNA reference');
  if (value.format !== 'phage-explorer-trna-reference' || value.version !== 1) throw new Error('Unsupported tRNA reference format/version.');
  if (value.geneticCode !== 1 && value.geneticCode !== 11) throw new Error('tRNA adaptation supports explicitly declared NCBI table 1 or 11.');
  if (value.zeroWeightPolicy !== 'unavailable' && value.zeroWeightPolicy !== 'geometric-mean') throw new Error('Choose an explicit zero-weight policy: unavailable or geometric-mean.');
  const name = printable(value.name, 'Reference name', 300), organism = printable(value.organism, 'Reference organism', 300);
  if (!object(value.source)) throw new Error('tRNA copy-number source attribution is required.');
  exactKeys(value.source, ['citation', 'version', 'units', 'copyNumberDefinition'], 'Copy-number source');
  if (value.source.units !== 'gene-copies') throw new Error('Reference units must be gene-copies; abundance, frequencies and fitted weights are not gene counts.');
  const source: TrnaReference['source'] = { citation: printable(value.source.citation, 'Copy-number citation'),
    version: printable(value.source.version, 'Copy-number version', 300), units: 'gene-copies',
    copyNumberDefinition: printable(value.source.copyNumberDefinition, 'Copy-number definition') };
  if (!Array.isArray(value.isoacceptors) || !value.isoacceptors.length || value.isoacceptors.length > TRNA_REFERENCE_LIMITS.isoacceptors) {
    throw new Error('Supply 1–1,024 explicitly identified tRNA isoacceptors.');
  }
  const ids = new Set<string>(); let total = 0;
  const isoacceptors = value.isoacceptors.map((row): TrnaReference['isoacceptors'][number] => {
    if (!object(row)) throw new Error('Each tRNA isoacceptor must be an object.');
    exactKeys(row, ['id', 'anticodon', 'aminoAcid', 'geneCopies'], 'tRNA isoacceptor');
    const id = identifier(row.id, 'tRNA ID');
    if (ids.has(id)) throw new Error('tRNA IDs must be unique.');
    ids.add(id);
    if (typeof row.anticodon !== 'string' || !/^[ACGU]{3}$/.test(row.anticodon)) throw new Error('Anticodons must be three uppercase RNA bases in 5-prime to 3-prime orientation.');
    if (typeof row.aminoAcid !== 'string' || !AMINO_ACIDS.test(row.aminoAcid)) throw new Error('tRNA amino acids must be single canonical uppercase amino-acid letters.');
    if (row.geneCopies !== null && (!Number.isSafeInteger(row.geneCopies) || Number(row.geneCopies) < 0)) throw new Error('Gene copies must be a nonnegative safe integer, or null for unknown.');
    total += row.geneCopies === null ? 0 : Number(row.geneCopies);
    if (!Number.isSafeInteger(total)) throw new Error('Total tRNA gene copies exceed the safe integer range.');
    return { id, anticodon: row.anticodon, aminoAcid: row.aminoAcid, geneCopies: row.geneCopies as number | null };
  }).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  if (!object(value.decoding)) throw new Error('An explicit sourced decoding matrix is required.');
  exactKeys(value.decoding, ['citation', 'version', 'codons'], 'Decoding matrix');
  const citation = printable(value.decoding.citation, 'Decoding citation'), version = printable(value.decoding.version, 'Decoding version', 300);
  if (!object(value.decoding.codons)) throw new Error('Decoding codons must be an object; an omitted codon means unknown coverage.');
  const table = getGeneticCode(value.geneticCode).codons, byId = new Map(isoacceptors.map(row => [row.id, row]));
  const codons: TrnaReference['decoding']['codons'] = {}; let entries = 0;
  for (const codon of Object.keys(value.decoding.codons).sort()) {
    if (!/^[ACGT]{3}$/.test(codon) || !table[codon] || table[codon] === '*' || table[codon] === 'M') {
      throw new Error('Decoding keys must be standard-code sense DNA codons other than Met; stops and ATG are excluded.');
    }
    const rows = value.decoding.codons[codon];
    if (!Array.isArray(rows) || entries + rows.length > TRNA_REFERENCE_LIMITS.decodings) throw new Error('Supply at most 4,096 codon–tRNA decoding entries.');
    entries += rows.length;
    const seen = new Set<string>();
    codons[codon] = rows.map((row): TrnaReference['decoding']['codons'][string][number] => {
      if (!object(row)) throw new Error('Each decoding entry must be an object.');
      exactKeys(row, ['trnaId', 'efficiency'], 'Decoding entry');
      const trnaId = identifier(row.trnaId, 'Decoding tRNA ID'), trna = byId.get(trnaId);
      if (!trna || seen.has(trnaId)) throw new Error('Each codon must reference distinct, declared tRNA IDs.');
      seen.add(trnaId);
      if (trna.aminoAcid !== table[codon]) throw new Error(`The declared tRNA amino acid disagrees with codon ${codon}.`);
      if (typeof row.efficiency !== 'number' || !Number.isFinite(row.efficiency) || row.efficiency < 0 || row.efficiency > 1) {
        throw new Error('Every decoding efficiency must be explicit and finite in [0, 1].');
      }
      return { trnaId, efficiency: row.efficiency };
    }).sort((a, b) => a.trnaId < b.trnaId ? -1 : a.trnaId > b.trnaId ? 1 : 0);
  }
  return { format: 'phage-explorer-trna-reference', version: 1, name, organism, geneticCode: value.geneticCode,
    source, isoacceptors, decoding: { citation, version, codons }, zeroWeightPolicy: value.zeroWeightPolicy };
}

function weightsFor(reference: TrnaReference): { weights: ReferenceTrnaWeight[]; coverage: ReferenceTrnaCoverage } {
  const byId = new Map(reference.isoacceptors.map(row => [row.id, row])), missingIds = new Set<string>();
  const weights = Object.entries(getGeneticCode(reference.geneticCode).codons).filter(([, aa]) => aa !== '*' && aa !== 'M')
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([codon, aminoAcid]): ReferenceTrnaWeight => {
      const mapped = Object.hasOwn(reference.decoding.codons, codon), rows = reference.decoding.codons[codon] ?? [];
      const contributions = rows.map(row => {
        const geneCopies = byId.get(row.trnaId)!.geneCopies;
        // An unknown copy number remains unknown even with a supplied zero
        // efficiency: the reference must disclose its complete consumed census.
        if (geneCopies === null) missingIds.add(row.trnaId);
        return { ...row, geneCopies, weight: geneCopies === null ? null : geneCopies * row.efficiency };
      });
      const missing = contributions.some(row => row.weight === null);
      const absoluteWeight = !mapped || missing ? null : contributions.reduce((sum, row) => sum + row.weight!, 0);
      return { codon, aminoAcid, contributions, absoluteWeight, relativeWeight: null,
        status: !mapped ? 'missing-decoding' : missing ? 'missing-copy-number' : 'normalization-unavailable' };
    });
  const complete = weights.every(row => row.absoluteWeight !== null), maximum = complete ? Math.max(...weights.map(row => row.absoluteWeight!)) : null;
  const normalized = maximum !== null && maximum > 0;
  const reasons: string[] = [];
  let zeroReplacement: number | null = null;
  let replacementUnrepresentable = false;
  if (normalized) {
    const positive = weights.filter(row => row.absoluteWeight! > 0);
    zeroReplacement = reference.zeroWeightPolicy === 'geometric-mean'
      ? Math.exp(positive.reduce((sum, row) => sum + Math.log(row.absoluteWeight!) - Math.log(maximum), 0) / positive.length) : null;
    if (zeroReplacement === 0) { zeroReplacement = null; replacementUnrepresentable = true; }
    for (const row of weights) {
      row.relativeWeight = row.absoluteWeight! > 0 ? row.absoluteWeight! / maximum : zeroReplacement;
      row.status = row.absoluteWeight! > 0 ? 'weighted' : replacementUnrepresentable ? 'weight-unrepresentable'
        : zeroReplacement !== null ? 'zero-replaced' : 'zero-unavailable';
      if (row.absoluteWeight! > 0 && row.relativeWeight === 0) {
        row.relativeWeight = null; row.status = 'weight-unrepresentable';
      }
    }
    if (weights.some(row => row.status === 'weight-unrepresentable')) reasons.push('A positive normalized weight is smaller than the supported numeric range; affected codons are unavailable, not assigned zero.');
    if (reference.zeroWeightPolicy === 'unavailable' && weights.some(row => row.absoluteWeight === 0)) reasons.push('Explicit zero weights remain unavailable under the selected policy.');
  } else {
    reasons.push(complete ? 'All 60 absolute weights are zero; relative normalization is undefined.'
      : 'A complete 60-codon decoding and consumed gene-copy census is required to determine global normalization.');
  }
  return { weights, coverage: { totalCodons: weights.length,
    mappedCodons: weights.filter(row => row.status !== 'missing-decoding').length,
    knownCodons: weights.filter(row => row.absoluteWeight !== null).length,
    scoredCodons: weights.filter(row => row.relativeWeight !== null).length,
    missingCodons: weights.filter(row => row.absoluteWeight === null).map(row => row.codon),
    missingCopyNumberIds: [...missingIds].sort(), maxAbsoluteWeight: maximum, zeroReplacement, normalized, reasons } };
}
function normalizeOptions(value: ReferenceTrnaOptions): { geneIds: number[] | null } {
  if (!object(value) || Object.keys(value).some(key => key !== 'geneIds')) throw new Error('Unsupported tRNA analysis options.');
  const ids = value.geneIds ?? null;
  if (ids !== null && (!Array.isArray(ids) || !ids.length || ids.length > TRNA_REFERENCE_LIMITS.genes
    || ids.some(id => !Number.isSafeInteger(id) || id < 1) || new Set(ids).size !== ids.length)) {
    throw new Error('Select distinct positive CDS IDs, or all annotated CDS.');
  }
  return { geneIds: ids === null ? null : [...ids].sort((a, b) => a - b) };
}
function validateGenome(value: unknown, sequence: unknown): asserts value is ReferenceCodonGenome {
  if (!object(value) || Object.keys(value).some(key => !['id', 'name', 'accession', 'source', 'genes'].includes(key))
    || !Number.isSafeInteger(value.id) || value.source !== 'local' && value.source !== 'catalog') throw new Error('Invalid tRNA analysis genome identity.');
  printable(value.name, 'Genome name'); printable(value.accession, 'Genome accession');
  if (typeof sequence !== 'string' || !sequence.length || sequence.length > TRNA_REFERENCE_LIMITS.bases
    || /[^ACGTRYSWKMBDHVN]/i.test(sequence)) throw new Error('Supply 1–5,000,000 IUPAC genome bases in the original coordinate system.');
  if (!Array.isArray(value.genes) || value.genes.length > TRNA_REFERENCE_LIMITS.genes) throw new Error('At most 20,000 coding annotations are supported.');
  const ids = new Set<number>();
  for (const gene of value.genes) {
    if (!object(gene) || !Number.isSafeInteger(gene.id) || Number(gene.id) < 1 || ids.has(Number(gene.id))
      || !Number.isSafeInteger(gene.startPos) || !Number.isSafeInteger(gene.endPos)
      || !(gene.qualifiers == null || object(gene.qualifiers))
      || ['name', 'locusTag', 'product', 'type'].some(key => gene[key] != null && typeof gene[key] !== 'string')
      || !(gene.strand == null || gene.strand === '+' || gene.strand === '-')) throw new Error('Invalid or duplicate coding annotation.');
    ids.add(Number(gene.id));
  }
}
function normalizedTranslation(gene: GeneInfo): GeneInfo {
  const declared = gene.qualifiers?.translation;
  return typeof declared === 'string' && /^[A-Za-z\s*]+$/.test(declared)
    ? { ...gene, qualifiers: { ...gene.qualifiers, translation: declared.toUpperCase() } } : gene;
}
function analyze(genome: ReferenceCodonGenome, sequence: string, reference: TrnaReference,
  options: ReturnType<typeof normalizeOptions>): ReferenceTrnaAnalysis {
  const candidates = genome.genes.filter(gene => gene.type === 'CDS');
  if (options.geneIds?.some(id => !candidates.some(gene => gene.id === id))) throw new Error('A selected CDS is missing or is not an explicit coding annotation.');
  const selection = options.geneIds === null ? null : new Set(options.geneIds);
  const selected = candidates.filter(gene => selection === null || selection.has(gene.id)).sort((a, b) => a.id - b.id);
  if (!selected.length) throw new Error('No explicit CDS annotations are available. FASTA or untyped features do not establish coding transcripts.');
  let extracted = 0;
  for (const gene of selected) {
    if (Array.isArray(gene.qualifiers?._segments) && gene.qualifiers._segments.length > TRNA_REFERENCE_LIMITS.segments) throw new Error('A CDS exceeds the 1,000-segment limit.');
    extracted += getGeneMapSegments(gene).reduce((sum, segment) => sum + Math.max(0, segment.end - segment.start), 0);
    if (!Number.isSafeInteger(extracted) || extracted > TRNA_REFERENCE_LIMITS.extractedBases) throw new Error('Selected CDS exceed the 25,000,000 extracted-base budget.');
  }
  const { weights, coverage: referenceCoverage } = weightsFor(reference), byCodon = new Map(weights.map(row => [row.codon, row]));
  const table = getGeneticCode(reference.geneticCode).codons, seen = new Set<string>(), dna = sequence.toUpperCase();
  let validatedGenes = 0;
  const genes = selected.map((gene): ReferenceTrnaGene => {
    const transcript = reconstructCdsReference(normalizedTranslation(gene), dna, [1, 11]), reasons = [...transcript.reasons];
    const key = JSON.stringify([getGeneMapSegments(gene), transcript.codonStart]);
    if (seen.has(key)) reasons.push('Duplicate transcript coordinates and frame in the selected query.');
    const row: ReferenceTrnaGene = { geneId: gene.id, label: transcript.name, startPos: gene.startPos, endPos: gene.endPos,
      strand: gene.strand ?? '', geneticCode: transcript.geneticCode, codonStart: transcript.codonStart, segments: transcript.segments,
      status: 'unavailable', tai: null, completeCodons: 0, eligibleCodons: 0, scoredCodons: 0,
      initiatorCodons: 0, methionineCodons: 0, stopCodons: 0, zeroReplacedCodons: 0, unavailableCodons: 0, codonCounts: {}, missingCodons: {}, reasons };
    if (reasons.length) return row;
    validatedGenes++; seen.add(key);
    const cds = transcript.cds!;
    row.completeCodons = cds.length / 3;
    for (let offset = 0; offset < cds.length; offset += 3) {
      const codon = cds.slice(offset, offset + 3);
      if (table[codon] === '*') { row.stopCodons++; continue; }
      if (offset === 0 && transcript.codonStart === 1) { row.initiatorCodons++; continue; }
      if (table[codon] === 'M') { row.methionineCodons++; continue; }
      row.eligibleCodons++; row.codonCounts[codon] = (row.codonCounts[codon] ?? 0) + 1;
    }
    let logSum = 0;
    const unavailable = new Set<ReferenceTrnaWeightStatus>();
    for (const [codon, count] of Object.entries(row.codonCounts)) {
      const weight = byCodon.get(codon)!;
      if (weight.relativeWeight === null) {
        row.missingCodons[codon] = count; row.unavailableCodons += count; unavailable.add(weight.status);
      } else {
        row.scoredCodons += count; logSum += Math.log(weight.relativeWeight) * count;
        if (weight.status === 'zero-replaced') row.zeroReplacedCodons += count;
      }
    }
    if (!row.eligibleCodons) reasons.push('No eligible codons remain after excluding the annotated initiator, methionine and stops.');
    if (!referenceCoverage.normalized) reasons.push(referenceCoverage.missingCodons.length
      ? 'Incomplete 60-codon reference coverage prevents global weight normalization, even when the missing codon is absent from this query.'
      : 'All absolute tRNA weights are zero; relative normalization is undefined.');
    if (unavailable.has('zero-unavailable')) reasons.push('A consumed codon has an explicit zero decoding weight; the selected policy withholds its score.');
    if (unavailable.has('weight-unrepresentable')) reasons.push('A consumed positive relative weight is outside the supported numeric range.');
    if (!reasons.length) { row.status = 'scored'; row.tai = Math.exp(logSum / row.eligibleCodons); }
    return row;
  });
  const scored = genes.filter(row => row.status === 'scored'), scoredCodons = scored.reduce((sum, row) => sum + row.scoredCodons, 0);
  const eligibleCodons = genes.reduce((sum, row) => sum + row.eligibleCodons, 0), coveredCodons = genes.reduce((sum, row) => sum + row.scoredCodons, 0);
  return { reference, referenceCoverage, weights, genes, summary: {
    tai: scoredCodons ? Math.exp(scored.reduce((sum, row) => sum + Math.log(row.tai!) * row.scoredCodons, 0) / scoredCodons) : null,
    totalGenes: genes.length, validatedGenes, scoredGenes: scored.length, eligibleCodons, coveredCodons, scoredCodons,
    zeroReplacedCodons: scored.reduce((sum, row) => sum + row.zeroReplacedCodons, 0), unavailableCodons: eligibleCodons - coveredCodons,
  } };
}

export async function createReferenceTrnaExperiment(genome: ReferenceCodonGenome, sequence: string, referenceText: string,
  options: ReferenceTrnaOptions = {}): Promise<ReferenceTrnaExperiment> {
  validateGenome(genome, sequence);
  const reference = parseTrnaReference(referenceText);
  // Snapshot before hashing yields so edits cannot relabel an in-flight result.
  const captured = analysisJson({ genome, sequence, referenceText, options: normalizeOptions(options) }) as unknown as {
    genome: ReferenceCodonGenome; sequence: string; referenceText: string; options: ReturnType<typeof normalizeOptions>;
  };
  if (new TextEncoder().encode(JSON.stringify(captured)).length > TRNA_REFERENCE_LIMITS.evidenceBytes) throw new Error('Combined tRNA-reference and query evidence exceeds the 10 MiB limit.');
  const analysis = analyze(captured.genome, captured.sequence, reference, captured.options);
  const coverage = { available: analysis.summary.scoredGenes, total: analysis.summary.totalGenes, unit: 'genes' as const };
  const weightCoverage = { available: analysis.referenceCoverage.scoredCodons, total: analysis.referenceCoverage.totalCodons, unit: 'records' as const };
  const field = (label: string, value: unknown, context: AnalysisCoverage = coverage) => ({ label, value: analysisJson(value),
    kind: 'sequence-score' as const, units: 'records' as const, coverage: context, limitations: LIMITATIONS });
  const record = await createAnalysisRecord({ method: TRNA_REFERENCE_METHOD, seed: null,
    inputs: [
      { id: 'genome', accession: captured.genome.accession, source: captured.genome.source,
        description: 'Exact query genome in its original coordinate system.', data: captured.sequence },
      { id: 'annotations', accession: captured.genome.accession, source: captured.genome.source,
        description: 'Original genome identity and CDS annotations, segments, phase, translation table and deposited translations.', data: analysisJson(captured.genome) },
      { id: 'reference', accession: null, source: 'local', description: 'Exact supplied tRNA gene-copy reference text, decoding matrix, source attribution and zero policy.', data: captured.referenceText },
    ], parameters: captured.options,
    references: [
      { id: '10.1093/nar/gkh834', version: '2004', description: 'dos Reis, Savva and Wernisch: tRNA adaptation weights, explicit zero replacement and geometric-mean tAI; equations 1–3.' },
      { id: 'tAI-author-manual', version: '0.2.2', description: 'Author-documented 60-codon convention excludes methionine and stops before normalization; codonM preprocessing excludes the initiator. https://cloud.r-project.org/web/packages/tAI/refman/tAI.html; https://github.com/mariodosreis/tai' },
      { id: 'supplied-trna-copy-census', version: reference.source.version, description: `${reference.source.citation}; units ${reference.source.units}; ${reference.source.copyNumberDefinition}` },
      { id: 'supplied-trna-decoding', version: reference.decoding.version, description: reference.decoding.citation },
    ], fields: {
      reference: field('Supplied tRNA gene copies, explicit decoding efficiencies and source declarations', reference, weightCoverage),
      referenceCoverage: field('Complete normalization and explicit reference missingness', analysis.referenceCoverage, weightCoverage),
      referenceWeights: field('Per-codon gene-copy contributions, absolute/relative weights and zero-policy status', analysis.weights, weightCoverage),
      geneScores: field('Validated CDS counts, exclusions, coverage and supplied-reference tAI', analysis.genes),
      summary: field('Coverage and codon-weighted geometric mean of fully scorable CDS', analysis.summary),
      pooledTai: analysis.summary.tai === null
        ? { label: 'Pooled supplied-reference tAI', kind: 'unavailable', value: null, units: null, coverage, limitations: LIMITATIONS,
          missingInputs: ['Complete 60-codon reference normalization and at least one validated CDS with a relative weight for every non-Met sense codon.'] }
        : { label: 'Codon-weighted tAI over fully scorable CDS', kind: 'sequence-score', value: analysis.summary.tai,
          units: 'dimensionless', coverage, limitations: LIMITATIONS },
    } });
  return { analysis, record };
}
export async function replayReferenceTrnaExperiment(content: string): Promise<ReferenceTrnaExperiment> {
  const saved = await parseAnalysisRecord(content, { methodId: TRNA_REFERENCE_METHOD.id, methodVersion: TRNA_REFERENCE_METHOD.version });
  if (saved.inputs.length !== 3 || Object.keys(saved.parameters).join('|') !== 'geneIds') throw new Error('Unexpected tRNA-adaptation inputs or parameters.');
  const genome = saved.inputs.find(input => input.id === 'annotations')?.data, sequence = saved.inputs.find(input => input.id === 'genome')?.data;
  const reference = saved.inputs.find(input => input.id === 'reference')?.data;
  validateGenome(genome, sequence);
  if (typeof reference !== 'string') throw new Error('The exact original tRNA-reference text is missing.');
  const fresh = await createReferenceTrnaExperiment(genome, sequence as string, reference, saved.parameters as unknown as ReferenceTrnaOptions);
  if (serializeAnalysisRecord(fresh.record) !== serializeAnalysisRecord(saved)) throw new Error('Recomputed tRNA inputs, weights, CDS counts, scores or evidence differ from the saved result.');
  return fresh;
}
export function exportReferenceTrnaTable(experiment: ReferenceTrnaExperiment): string {
  const { analysis, record } = experiment;
  const cell = (value: unknown): string => {
    if (value === null || value === undefined) return 'NA';
    if (typeof value !== 'string') return String(value);
    const text = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
    return /^\s*[=+\-@]/.test(text) ? "'" + text : text;
  };
  const row = (values: unknown[]) => values.map(cell).join('\t'), reference = analysis.reference;
  const annotationInput = record.inputs.find(input => input.id === 'annotations');
  const query = annotationInput?.data as unknown as ReferenceCodonGenome;
  const lines = [row(['# method', record.method.id, record.method.version]), row(['# result_sha256', record.resultId]),
    row(['# query', query?.name, query?.accession, query?.source]),
    row(['# genome_input_sha256', record.inputs.find(input => input.id === 'genome')?.sha256]),
    row(['# annotation_input_sha256', annotationInput?.sha256]),
    row(['# reference_input_sha256', record.inputs.find(input => input.id === 'reference')?.sha256]),
    row(['# reference', reference.name, reference.organism, reference.geneticCode]),
    row(['# copy_number_source', reference.source.citation, reference.source.version, reference.source.units, reference.source.copyNumberDefinition]),
    row(['# decoding_source', reference.decoding.citation, reference.decoding.version]), row(['# zero_weight_policy', reference.zeroWeightPolicy]),
    '# Anticodons are RNA 5-prime to 3-prime; codons are DNA. The codon_start 1 initiator, other Met and stops are excluded. Gene copies are not measured abundance.',
    '# NA is unavailable. Explicit zero weight and geometric-mean imputation are reported separately; missing coverage is never filled.',
    row(['# pooled_tai', analysis.summary.tai, 'fully_scored_genes', analysis.summary.scoredGenes, 'pooled_codons', analysis.summary.scoredCodons]),
    row(['# reference_coverage', analysis.referenceCoverage.knownCodons, analysis.referenceCoverage.totalCodons,
      'maximum_absolute_weight', analysis.referenceCoverage.maxAbsoluteWeight, 'zero_replacement', analysis.referenceCoverage.zeroReplacement]),
    '# Query CDS', row(['gene_id', 'label', 'status', 'tai', 'complete_codons', 'eligible_codons', 'scored_codons', 'zero_replaced_codons',
      'unavailable_codons', 'initiator_codons', 'methionine_codons', 'stop_codons', 'start_0_based', 'end_exclusive', 'strand', 'genetic_code', 'codon_start', 'segments_json', 'reasons'])];
  for (const gene of analysis.genes) lines.push(row([gene.geneId, gene.label, gene.status, gene.tai, gene.completeCodons,
    gene.eligibleCodons, gene.scoredCodons, gene.zeroReplacedCodons, gene.unavailableCodons, gene.initiatorCodons, gene.methionineCodons, gene.stopCodons,
    gene.startPos, gene.endPos, gene.strand, gene.geneticCode, gene.codonStart, JSON.stringify(gene.segments), gene.reasons.join(' ')]));
  lines.push('# Query codon counts', row(['gene_id', 'codon', 'count', 'reference_status', 'relative_weight']));
  const weights = new Map(analysis.weights.map(weight => [weight.codon, weight]));
  for (const gene of analysis.genes) for (const codon of Object.keys(gene.codonCounts).sort()) {
    const weight = weights.get(codon)!;
    lines.push(row([gene.geneId, codon, gene.codonCounts[codon], weight.status, weight.relativeWeight]));
  }
  lines.push('# Reference isoacceptors', row(['trna_id', 'anticodon_rna_5to3', 'amino_acid', 'gene_copies']));
  for (const trna of reference.isoacceptors) lines.push(row([trna.id, trna.anticodon, trna.aminoAcid, trna.geneCopies]));
  lines.push('# Reference codon weights', row(['codon', 'amino_acid', 'absolute_weight', 'relative_weight', 'status']));
  for (const weight of analysis.weights) lines.push(row([weight.codon, weight.aminoAcid, weight.absoluteWeight, weight.relativeWeight, weight.status]));
  lines.push('# Explicit decoding contributions', row(['codon', 'trna_id', 'gene_copies', 'efficiency', 'absolute_contribution']));
  for (const weight of analysis.weights) for (const contribution of weight.contributions) {
    lines.push(row([weight.codon, contribution.trnaId, contribution.geneCopies, contribution.efficiency, contribution.weight]));
  }
  return lines.join('\n') + '\n';
}
