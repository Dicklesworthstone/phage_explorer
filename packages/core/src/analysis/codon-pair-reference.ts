/** Source-backed codon-pair bias, independent of the illustrative host profiles.
 * CPS = ln(N(ab) / [(N(a)/N(A)) (N(b)/N(B)) N(AB)]).
 * CPB is the arithmetic mean of CPS over adjacent sense codons in a CDS.
 * Formula: CodonShuffle (2015), doi:10.1093/ve/vev012, Methods / Codon pair bias.
 * https://pmc.ncbi.nlm.nih.gov/articles/PMC5014483/
 * A corpus-relative sequence score does not establish expression or host range.
 */
import { getGeneticCode } from '../codons';
import { GENOME_IMPORT_LIMITS, getGeneMapSegments, type GenomeInput } from '../genome-import';
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord, type AnalysisCoverage, type AnalysisRecord } from '../analysis-result';
import { reconstructCdsReference, type CdsReference } from './cds-consequences';
import { CODON_CORPUS_METHOD, createCodonReferencePairCensus, type CodonCorpusGene, type CodonCorpusOptions,
  type CodonReferenceCorpus, type CodonReferencePairCensus } from './codon-reference-corpus';
import { CODON_REFERENCE_LIMITS, type CodonReference, type ReferenceCodonGenome } from './codon-reference';
import type { GeneInfo } from '../types';

export const CODON_PAIR_REFERENCE_METHOD = { id: 'reference-codon-pair-adaptation', version: '1',
  implementation: 'source-reparsed validated CDS census; observed codon/amino-acid pair log ratios; complete-coverage mean CPS' } as const;
export const CODON_PAIR_REFERENCE_LIMITS = { ...CODON_REFERENCE_LIMITS, referenceBytes: 10 * 1024 * 1024,
  segments: GENOME_IMPORT_LIMITS.segments } as const;
export interface ReferenceCodonPairOptions { geneIds?: number[] | null }
export type ReferenceCodonPairStatus = 'scored' | 'unobserved-pair' | 'missing-marginal' | 'missing-amino-acid-pair';
export interface ReferenceCodonPairEntry {
  pair: string;
  aminoAcids: string;
  /** Exact observations: zero means absent in the selected accepted CDS. */
  observed: number;
  /** Null means the amino-acid marginal needed to define expectation is absent. */
  expected: number | null;
  /** Finite log ratio only; an unobserved pair is never silently assigned zero. */
  cps: number | null;
  status: ReferenceCodonPairStatus;
}
export interface ReferenceCodonPairGene {
  geneId: number; label: string; startPos: number; endPos: number; strand: string;
  geneticCode: number; codonStart: number; segments: CdsReference['segments'];
  status: 'scored' | 'unavailable'; cpb: number | null;
  completeCodons: number; senseCodons: number; eligiblePairs: number; scoredPairs: number; unavailablePairs: number;
  pairCounts: Record<string, number>; missingPairs: Record<string, number>; reasons: string[];
}
export interface ReferenceCodonPairAnalysis {
  reference: CodonReference;
  referenceCorpus: {
    resultId: string;
    genes: Array<CodonCorpusGene & { senseCodons: number; pairs: number }>;
    sources: CodonReferenceCorpus['sources'];
    summary: CodonReferenceCorpus['summary'];
  };
  referenceCoverage: { senseCodons: number; sensePairs: number; observedPairTypes: number; supportedPairTypes: number; totalPairTypes: number };
  pairs: ReferenceCodonPairEntry[];
  genes: ReferenceCodonPairGene[];
  /** CPB and scoredPairs pool fully scored genes only. coveredPairs also counts
   * supported pairs in valid CDS whose other pairs lack source coverage. */
  summary: { cpb: number | null; totalGenes: number; validatedGenes: number; scoredGenes: number;
    eligiblePairs: number; coveredPairs: number; scoredPairs: number; unavailablePairs: number };
}
export interface ReferenceCodonPairExperiment { analysis: ReferenceCodonPairAnalysis; record: AnalysisRecord }

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const LIMITATIONS = [
  'Reference codon and adjacent sense-codon counts are freshly derived from the selected validated CDS in the embedded GenBank/GFF3 source corpus. Attribution, organism identity and corpus suitability remain author assertions.',
  'CPS is the natural logarithm of observed pair count divided by its codon-marginal and amino-acid-pair expectation. No pseudocount, inferred pair, calibrated z-score, expression prediction or host-range probability is supplied.',
  'All sense-codon pairs under the explicit NCBI code are reported. An observed zero remains zero; absent marginals, absent amino-acid pairs and zero-observation pairs have no finite CPS and are distinguished from a measured log ratio of zero.',
  'Pairs follow exact joined transcript order after codon_start, never across CDS boundaries or through terminal stops. Original DNA triplets, including initiators, use their ordinary meaning under the declared table for the count model; initiation-specific Met assignment is used only when validating deposited translation.',
  'Only explicit CDS annotations with resolved complete triplets, supported geometry and code, and consistent deposited translation contribute query counts. Pseudo, partial, recoding and duplicate transcript annotations are explicitly unavailable. Excluded transcripts contribute no partial counts.',
  'A gene CPB requires finite source scores for every adjacent sense pair. Pooled CPB is the pair-weighted mean of fully scorable genes only; all selected gene exclusions and pair coverage remain visible. A short or unrepresentative corpus can leave most query genes unavailable.',
  'Replay reparses the original reference source, validates query transcripts and recomputes counts and scores before full canonical comparison. Checksums do not authenticate a source or establish biological suitability.',
];

function printable(value: unknown, name: string, maximum = 2000): void {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum || /[\u0000-\u001f\u007f-\u009f]/.test(value)) {
    throw new Error(`${name} needs 1–${maximum} printable characters.`);
  }
}
function normalizeOptions(value: ReferenceCodonPairOptions): { geneIds: number[] | null } {
  if (!object(value) || Object.keys(value).some(key => key !== 'geneIds')) throw new Error('Unsupported codon-pair analysis options.');
  const ids = value.geneIds ?? null;
  if (ids !== null && (!Array.isArray(ids) || !ids.length || ids.length > CODON_PAIR_REFERENCE_LIMITS.genes
    || ids.some(id => !Number.isSafeInteger(id) || id < 1) || new Set(ids).size !== ids.length)) {
    throw new Error('Select distinct positive CDS IDs, or all annotated CDS.');
  }
  return { geneIds: ids === null ? null : [...ids].sort((a, b) => a - b) };
}
function validateGenome(value: unknown, sequence: unknown): asserts value is ReferenceCodonGenome {
  if (!object(value) || Object.keys(value).some(key => !['id', 'name', 'accession', 'source', 'genes'].includes(key))
    || !Number.isSafeInteger(value.id) || value.source !== 'local' && value.source !== 'catalog') throw new Error('Invalid codon-pair genome identity.');
  printable(value.name, 'Genome name'); printable(value.accession, 'Genome accession');
  if (typeof sequence !== 'string' || !sequence.length || sequence.length > CODON_PAIR_REFERENCE_LIMITS.bases
    || /[^ACGTRYSWKMBDHVN]/i.test(sequence)) throw new Error('Supply 1–5,000,000 IUPAC genome bases in their original coordinate system.');
  if (!Array.isArray(value.genes) || value.genes.length > CODON_PAIR_REFERENCE_LIMITS.genes) throw new Error('At most 20,000 coding annotations are supported.');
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

/** The reference must retain adjacency evidence. A 64-count export has already
 * discarded codon order and cannot be upgraded into an observed-pair corpus. */
async function resolvePairCensus(content: string): Promise<CodonReferencePairCensus> {
  if (typeof content !== 'string' || content.length > CODON_PAIR_REFERENCE_LIMITS.referenceBytes
    || new TextEncoder().encode(content).length > CODON_PAIR_REFERENCE_LIMITS.referenceBytes) throw new Error('Source codon corpus exceeds the 10 MiB limit.');
  const header: unknown = JSON.parse(content);
  if (!object(header) || header.format !== 'phage-explorer-analysis' || !object(header.method) || header.method.id !== CODON_CORPUS_METHOD.id) {
    throw new Error('Codon-pair scores require the full source-backed codon corpus record. Count-only references do not retain adjacent codons; build or import a GenBank/GFF3 corpus record.');
  }
  const saved = await parseAnalysisRecord(content, { methodId: CODON_CORPUS_METHOD.id });
  if (!['1', '2', '3'].includes(saved.method.version) || saved.inputs.length !== 1 || saved.inputs[0].id !== 'source') {
    throw new Error('Unsupported source codon corpus method or original source inputs.');
  }
  const census = await createCodonReferencePairCensus(saved.inputs[0].data as unknown as GenomeInput, saved.parameters as unknown as CodonCorpusOptions);
  if (serializeAnalysisRecord(census.corpus.record) !== serializeAnalysisRecord(saved)) {
    throw new Error('Recomputed source corpus, selection, counts or evidence differ from the saved reference.');
  }
  return census;
}

function referencePairs(census: CodonReferencePairCensus): ReferenceCodonPairEntry[] {
  const reference = census.corpus.reference, table = getGeneticCode(reference.geneticCode).codons;
  const aminoAcids: Record<string, number> = {}, aminoAcidPairs: Record<string, number> = {};
  for (const [codon, count] of Object.entries(reference.counts)) {
    const aminoAcid = table[codon];
    if (aminoAcid !== '*') aminoAcids[aminoAcid] = (aminoAcids[aminoAcid] ?? 0) + count;
  }
  for (const [pair, count] of Object.entries(census.pairCounts)) {
    const aminoPair = table[pair.slice(0, 3)] + table[pair.slice(3)];
    aminoAcidPairs[aminoPair] = (aminoAcidPairs[aminoPair] ?? 0) + count;
  }
  return Object.entries(census.pairCounts).map(([pair, observed]) => {
    const first = pair.slice(0, 3), second = pair.slice(3), aa = table[first] + table[second];
    const firstCount = reference.counts[first], secondCount = reference.counts[second];
    const firstAa = aminoAcids[aa[0]], secondAa = aminoAcids[aa[1]], aaPairs = aminoAcidPairs[aa];
    const expected = firstAa && secondAa ? (firstCount / firstAa) * (secondCount / secondAa) * aaPairs : null;
    const status: ReferenceCodonPairStatus = !firstCount || !secondCount ? 'missing-marginal'
      : !aaPairs ? 'missing-amino-acid-pair' : !observed ? 'unobserved-pair' : 'scored';
    return { pair, aminoAcids: aa, observed, expected, cps: status === 'scored' ? Math.log(observed / expected!) : null, status };
  });
}
function normalizedTranslation(gene: GeneInfo): GeneInfo {
  const declared = gene.qualifiers?.translation;
  // Normalize ASCII case only; never permit Unicode expansion to invent residues.
  return typeof declared === 'string' && /^[A-Za-z\s*]+$/.test(declared)
    ? { ...gene, qualifiers: { ...gene.qualifiers, translation: declared.toUpperCase() } } : gene;
}
function analyze(genome: ReferenceCodonGenome, sequence: string, census: CodonReferencePairCensus,
  options: ReturnType<typeof normalizeOptions>): ReferenceCodonPairAnalysis {
  const candidates = genome.genes.filter(gene => gene.type === 'CDS');
  if (options.geneIds?.some(id => !candidates.some(gene => gene.id === id))) throw new Error('A selected CDS is missing or is not an explicit coding annotation.');
  const selectedIds = options.geneIds === null ? null : new Set(options.geneIds);
  const selected = candidates.filter(gene => selectedIds === null || selectedIds.has(gene.id)).sort((a, b) => a.id - b.id);
  if (!selected.length) throw new Error('No explicit CDS annotations are available. FASTA or an untyped feature does not establish a coding transcript.');
  let extracted = 0;
  // Bound all segment expansion before allocating any query transcript.
  for (const gene of selected) {
    if (Array.isArray(gene.qualifiers?._segments) && gene.qualifiers._segments.length > CODON_PAIR_REFERENCE_LIMITS.segments) {
      throw new Error('A CDS exceeds the 1,000-segment limit.');
    }
    const length = getGeneMapSegments(gene).reduce((sum, segment) => sum + Math.max(0, segment.end - segment.start), 0);
    extracted += length;
    if (!Number.isSafeInteger(extracted) || extracted > CODON_PAIR_REFERENCE_LIMITS.extractedBases) throw new Error('Selected CDS exceed the 25,000,000 extracted-base budget.');
  }
  const reference = census.corpus.reference, table = getGeneticCode(reference.geneticCode).codons;
  const pairs = referencePairs(census), byPair = new Map(pairs.map(pair => [pair.pair, pair]));
  const seenTranscripts = new Set<string>(), dna = sequence.toUpperCase();
  let validatedGenes = 0;
  const genes = selected.map((gene): ReferenceCodonPairGene => {
    const transcript = reconstructCdsReference(normalizedTranslation(gene), dna, [reference.geneticCode]);
    const reasons = [...transcript.reasons];
    if (transcript.geneticCode !== reference.geneticCode) reasons.push('CDS genetic code differs from the declared corpus table; an absent annotation defaults to table 1.');
    const transcriptKey = JSON.stringify([getGeneMapSegments(gene), transcript.codonStart]);
    if (seenTranscripts.has(transcriptKey)) reasons.push('Duplicate transcript coordinates and frame in the selected query.');
    const row: ReferenceCodonPairGene = { geneId: gene.id, label: transcript.name, startPos: gene.startPos, endPos: gene.endPos,
      strand: gene.strand ?? '', geneticCode: transcript.geneticCode, codonStart: transcript.codonStart, segments: transcript.segments,
      status: 'unavailable', cpb: null, completeCodons: 0, senseCodons: 0, eligiblePairs: 0, scoredPairs: 0, unavailablePairs: 0,
      pairCounts: {}, missingPairs: {}, reasons };
    if (reasons.length) return row;
    validatedGenes++; seenTranscripts.add(transcriptKey);
    const cds = transcript.cds!;
    row.completeCodons = cds.length / 3;
    let previous: string | null = null;
    for (let offset = 0; offset < cds.length; offset += 3) {
      const codon = cds.slice(offset, offset + 3);
      if (table[codon] === '*') { previous = null; continue; }
      row.senseCodons++;
      if (previous !== null) {
        const pair = previous + codon;
        row.pairCounts[pair] = (row.pairCounts[pair] ?? 0) + 1; row.eligiblePairs++;
      }
      previous = codon;
    }
    let logSum = 0;
    const unavailable = new Set<ReferenceCodonPairStatus>();
    for (const [pair, count] of Object.entries(row.pairCounts)) {
      const source = byPair.get(pair)!;
      if (source.cps === null) {
        row.missingPairs[pair] = count; row.unavailablePairs += count; unavailable.add(source.status);
      } else { row.scoredPairs += count; logSum += source.cps * count; }
    }
    if (!row.eligiblePairs) reasons.push('At least two adjacent sense codons are required for a gene CPB.');
    if (unavailable.has('missing-marginal')) reasons.push('The source corpus does not observe every consumed codon marginal.');
    if (unavailable.has('missing-amino-acid-pair')) reasons.push('The source corpus does not observe every consumed amino-acid pair.');
    if (unavailable.has('unobserved-pair')) reasons.push('A query codon pair has an observed zero in the corpus; its logarithmic score is not finite.');
    if (!reasons.length) { row.status = 'scored'; row.cpb = logSum / row.eligiblePairs; }
    return row;
  });
  const scored = genes.filter(gene => gene.status === 'scored');
  const eligiblePairs = genes.reduce((sum, gene) => sum + gene.eligiblePairs, 0);
  const coveredPairs = genes.reduce((sum, gene) => sum + gene.scoredPairs, 0);
  const scoredPairs = scored.reduce((sum, gene) => sum + gene.scoredPairs, 0);
  const summary = { cpb: scoredPairs ? scored.reduce((sum, gene) => sum + gene.cpb! * gene.scoredPairs, 0) / scoredPairs : null,
    totalGenes: genes.length, validatedGenes, scoredGenes: scored.length, eligiblePairs, coveredPairs, scoredPairs, unavailablePairs: eligiblePairs - coveredPairs };
  return { reference, referenceCorpus: { resultId: census.corpus.record.resultId, sources: census.corpus.sources,
    summary: census.corpus.summary, genes: census.corpus.genes.map((gene, index) => ({ ...gene,
      senseCodons: census.genes[index].senseCodons, pairs: census.genes[index].pairs })) },
    referenceCoverage: { senseCodons: census.senseCodons, sensePairs: census.sensePairs,
      observedPairTypes: pairs.filter(pair => pair.observed > 0).length, supportedPairTypes: pairs.filter(pair => pair.cps !== null).length, totalPairTypes: pairs.length },
    pairs, genes, summary };
}

export async function createReferenceCodonPairExperiment(genome: ReferenceCodonGenome, sequence: string, referenceText: string,
  options: ReferenceCodonPairOptions = {}): Promise<ReferenceCodonPairExperiment> {
  validateGenome(genome, sequence);
  if (typeof referenceText !== 'string' || referenceText.length > CODON_PAIR_REFERENCE_LIMITS.referenceBytes) throw new Error('Source codon corpus exceeds the 10 MiB limit.');
  // Capture before parsing/hashing yields. Subsequent edits cannot relabel a run.
  const captured = analysisJson({ genome, sequence, referenceText, options: normalizeOptions(options) }) as unknown as {
    genome: ReferenceCodonGenome; sequence: string; referenceText: string; options: ReturnType<typeof normalizeOptions>;
  };
  if (new TextEncoder().encode(JSON.stringify(captured)).length > CODON_PAIR_REFERENCE_LIMITS.referenceBytes) {
    throw new Error('Combined query annotations, sequence and source corpus exceed the 10 MiB evidence budget.');
  }
  const census = await resolvePairCensus(captured.referenceText);
  const analysis = analyze(captured.genome, captured.sequence, census, captured.options);
  const coverage = { available: analysis.summary.scoredGenes, total: analysis.summary.totalGenes, unit: 'genes' as const };
  const sourceCoverage = { available: census.corpus.summary.countedCds, total: census.corpus.summary.selectedMappedCds, unit: 'genes' as const };
  const pairCoverage = { available: analysis.referenceCoverage.supportedPairTypes, total: analysis.referenceCoverage.totalPairTypes, unit: 'records' as const };
  const field = (label: string, value: unknown, fieldCoverage: AnalysisCoverage = coverage) => ({ label, value: analysisJson(value),
    kind: 'sequence-score' as const, units: 'records' as const, coverage: fieldCoverage, limitations: LIMITATIONS });
  const record = await createAnalysisRecord({ method: CODON_PAIR_REFERENCE_METHOD, seed: null,
    inputs: [
      { id: 'genome', accession: captured.genome.accession, source: captured.genome.source,
        description: 'Exact query genome in its original coordinate system.', data: captured.sequence },
      { id: 'annotations', accession: captured.genome.accession, source: captured.genome.source,
        description: 'Original genome identity and selected CDS annotations, segments, phase, table and translation qualifiers.', data: analysisJson(captured.genome) },
      { id: 'reference', accession: null, source: 'local',
        description: 'Full source-backed codon corpus record; source, selection and transcript validity are freshly recomputed before counting adjacent pairs.', data: captured.referenceText },
    ], parameters: captured.options,
    references: [
      { id: '10.1093/ve/vev012', version: '2015', description: 'CodonShuffle, Methods / Codon pair bias: codon/amino-acid-normalized observed-pair log ratio and arithmetic-mean CPB. https://pmc.ncbi.nlm.nih.gov/articles/PMC5014483/' },
      { id: census.corpus.record.method.id, version: census.corpus.record.resultId, description: 'Exact freshly reparsed corpus result identity; citation and scope are retained in the reference fields.' },
      { id: 'NCBI-translation-tables', version: '2024-09-23', description: `Explicit table ${analysis.reference.geneticCode}; https://www.ncbi.nlm.nih.gov/Taxonomy/Utils/wprintgc.cgi` },
    ], fields: {
      reference: field('Source-derived codon marginals and asserted corpus metadata', analysis.reference, sourceCoverage),
      referenceCorpus: field('Reference CDS counts, exclusions, source identities and parser coverage', analysis.referenceCorpus, sourceCoverage),
      referenceCoverage: field('Observed sense codons, adjacent pairs and finite score coverage', analysis.referenceCoverage, pairCoverage),
      referencePairs: field('Observed and expected codon-pair counts, CPS and explicit missingness', analysis.pairs, pairCoverage),
      geneScores: field('Validated query CDS, pair counts, coverage and reference-relative CPB', analysis.genes),
      summary: field('Query coverage and pair-weighted mean over fully scorable genes', analysis.summary),
      pooledCpb: analysis.summary.cpb === null
        ? { label: 'Pooled reference-relative CPB', kind: 'unavailable', value: null, units: null, coverage, limitations: LIMITATIONS,
          missingInputs: ['At least one validated CDS with two or more sense codons and finite source CPS for every adjacent pair.'] }
        : { label: 'Pair-weighted CPB over fully scorable genes', kind: 'sequence-score', value: analysis.summary.cpb,
          units: 'score', coverage, limitations: LIMITATIONS },
    } });
  return { analysis, record };
}

export async function replayReferenceCodonPairExperiment(content: string): Promise<ReferenceCodonPairExperiment> {
  const saved = await parseAnalysisRecord(content, { methodId: CODON_PAIR_REFERENCE_METHOD.id, methodVersion: CODON_PAIR_REFERENCE_METHOD.version });
  if (saved.inputs.length !== 3 || Object.keys(saved.parameters).join('|') !== 'geneIds') throw new Error('Unexpected codon-pair inputs or parameters.');
  const genome = saved.inputs.find(input => input.id === 'annotations')?.data;
  const sequence = saved.inputs.find(input => input.id === 'genome')?.data;
  const reference = saved.inputs.find(input => input.id === 'reference')?.data;
  validateGenome(genome, sequence);
  if (typeof reference !== 'string') throw new Error('The full original codon corpus record is missing.');
  const fresh = await createReferenceCodonPairExperiment(genome, sequence as string, reference, saved.parameters as unknown as ReferenceCodonPairOptions);
  if (serializeAnalysisRecord(fresh.record) !== serializeAnalysisRecord(saved)) throw new Error('Recomputed codon-pair inputs, counts, scores, coverage or evidence differ from the saved result.');
  return fresh;
}

/** Complete observed/reference tables. NA is unavailable, while numeric 0 is an
 * observed zero count or a finite zero log ratio, as indicated by each status. */
export function exportReferenceCodonPairTable(experiment: ReferenceCodonPairExperiment): string {
  const { analysis, record } = experiment;
  const cell = (value: unknown): string => {
    if (value === null || value === undefined) return 'NA';
    if (typeof value !== 'string') return String(value);
    const text = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
    // Metadata is text, not a spreadsheet formula. Actual negative numeric CPS
    // values remain numbers and bypass this text-only prefix.
    return /^[\s]*[=+\-@]/.test(text) ? "'" + text : text;
  };
  const row = (values: unknown[]) => values.map(cell).join('\t');
  const lines = [row(['# method', record.method.id, record.method.version]), row(['# result_sha256', record.resultId]),
    row(['# corpus_sha256', analysis.referenceCorpus.resultId]), row(['# reference', analysis.reference.name, analysis.reference.organism,
      analysis.reference.source.citation, analysis.reference.source.version, analysis.reference.geneticCode]),
    '# NA denotes an unavailable score; 0 remains an observed count or finite zero score. No pseudocounts are used.',
    row(['# pooled_cpb', analysis.summary.cpb, 'fully_scored_genes', analysis.summary.scoredGenes, 'pooled_pairs', analysis.summary.scoredPairs]),
    '# Query CDS', row(['gene_id', 'label', 'status', 'cpb', 'complete_codons', 'sense_codons', 'eligible_pairs', 'scored_pairs', 'unavailable_pairs',
      'start_0_based', 'end_exclusive', 'strand', 'genetic_code', 'codon_start', 'transcript_segments_json', 'reasons'])];
  for (const gene of analysis.genes) lines.push(row([gene.geneId, gene.label, gene.status, gene.cpb, gene.completeCodons,
    gene.senseCodons, gene.eligiblePairs, gene.scoredPairs, gene.unavailablePairs, gene.startPos, gene.endPos, gene.strand,
    gene.geneticCode, gene.codonStart, JSON.stringify(gene.segments), gene.reasons.join(' ')]));
  lines.push('# Query pair counts', row(['gene_id', 'pair', 'count', 'reference_status', 'reference_cps']));
  const byPair = new Map(analysis.pairs.map(pair => [pair.pair, pair]));
  for (const gene of analysis.genes) for (const pair of Object.keys(gene.pairCounts).sort()) {
    const reference = byPair.get(pair)!;
    lines.push(row([gene.geneId, pair, gene.pairCounts[pair], reference.status, reference.cps]));
  }
  lines.push('# Reference sources', row(['content_id', 'accession', 'unmapped_cds', 'warnings']));
  for (const source of analysis.referenceCorpus.sources) lines.push(row([source.contentId, source.accession, source.unmappedCds, source.warnings.join(' ')]));
  lines.push('# Reference CDS', row(['content_id', 'gene_id', 'label', 'status', 'codons', 'sense_codons', 'pairs',
    'genetic_code', 'codon_start', 'transcript_segments_json', 'reasons']));
  for (const gene of analysis.referenceCorpus.genes) lines.push(row([gene.contentId, gene.geneId, gene.name, gene.status, gene.codons,
    gene.senseCodons, gene.pairs, gene.geneticCode, gene.codonStart, JSON.stringify(gene.segments), gene.reasons.join(' ')]));
  lines.push('# Reference codon pairs', row(['pair', 'amino_acids', 'observed_count', 'expected_count', 'cps', 'status']));
  for (const pair of analysis.pairs) lines.push(row([pair.pair, pair.aminoAcids, pair.observed, pair.expected, pair.cps, pair.status]));
  return lines.join('\n') + '\n';
}
