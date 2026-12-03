/**
 * Codon Usage Bias Analysis
 *
 * Computes Relative Synonymous Codon Usage (RSCU) and other codon bias
 * metrics for understanding translational selection in phage genomes.
 */

import { countCodonUsage, getGeneticCode, type GeneticCode } from '../codons';
import { getGeneMapSegments, parseLocalFeatureLocation } from '../genome-import';
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';
import { reconstructCdsReference, type CdsReference } from './cds-consequences';
import type { GeneInfo } from '../types';

// All 64 codons organized by amino acid
export const CODON_FAMILIES: Record<string, string[]> = {
  F: ['TTT', 'TTC'],
  L: ['TTA', 'TTG', 'CTT', 'CTC', 'CTA', 'CTG'],
  I: ['ATT', 'ATC', 'ATA'],
  M: ['ATG'],
  V: ['GTT', 'GTC', 'GTA', 'GTG'],
  S: ['TCT', 'TCC', 'TCA', 'TCG', 'AGT', 'AGC'],
  P: ['CCT', 'CCC', 'CCA', 'CCG'],
  T: ['ACT', 'ACC', 'ACA', 'ACG'],
  A: ['GCT', 'GCC', 'GCA', 'GCG'],
  Y: ['TAT', 'TAC'],
  H: ['CAT', 'CAC'],
  Q: ['CAA', 'CAG'],
  N: ['AAT', 'AAC'],
  K: ['AAA', 'AAG'],
  D: ['GAT', 'GAC'],
  E: ['GAA', 'GAG'],
  C: ['TGT', 'TGC'],
  W: ['TGG'],
  R: ['CGT', 'CGC', 'CGA', 'CGG', 'AGA', 'AGG'],
  G: ['GGT', 'GGC', 'GGA', 'GGG'],
  '*': ['TAA', 'TAG', 'TGA'], // Stop codons
};

// Amino acid to codon family lookup
export const AMINO_ACID_CODONS = Object.entries(CODON_FAMILIES).reduce(
  (acc, [aa, codons]) => {
    for (const codon of codons) {
      acc[codon] = { aminoAcid: aa, familySize: codons.length };
    }
    return acc;
  },
  {} as Record<string, { aminoAcid: string; familySize: number }>
);

export interface RSCUResult {
  codon: string;
  aminoAcid: string;
  count: number;
  rscu: number; // Relative Synonymous Codon Usage
  frequency: number; // Relative frequency within amino acid family
  isPreferred: boolean; // Above 1.0 RSCU
  familySize: number; // Number of synonymous codons
}

export interface CodonBiasAnalysis {
  rscu: RSCUResult[];
  totalCodons: number;
  gcContent: number;
  gc3Content: number; // GC at third codon position
  effectiveNumberOfCodons: number; // Nc metric
  preferredCodons: string[]; // Codons with RSCU > 1.5
  avoidedCodons: string[]; // Codons with RSCU < 0.5
  biasScore: number; // 0-1, higher = more biased
}

/**
 * Compute Relative Synonymous Codon Usage (RSCU)
 *
 * RSCU = (observed count) / (expected count if uniform)
 * Expected = (total for amino acid) / (number of synonymous codons)
 *
 * RSCU = 1.0 means codon is used as expected
 * RSCU > 1.0 means codon is preferred
 * RSCU < 1.0 means codon is avoided
 */
export function computeRSCU(codonCounts: Record<string, number>, geneticCode: GeneticCode = 1): RSCUResult[] {
  const results: RSCUResult[] = [];
  const families = codonFamilies(geneticCode);

  // Calculate total counts per amino acid family
  const familyTotals: Record<string, number> = {};
  for (const [aa, codons] of Object.entries(families)) {
    familyTotals[aa] = codons.reduce((sum, codon) => sum + (codonCounts[codon] || 0), 0);
  }

  // Calculate RSCU for each codon
  for (const [aa, codons] of Object.entries(families)) {
    const familyTotal = familyTotals[aa];
    const familySize = codons.length;

    for (const codon of codons) {
      const count = codonCounts[codon] || 0;

      // Expected count if all synonymous codons used equally
      const expected = familyTotal / familySize;

      // RSCU = observed / expected (handle division by zero)
      const rscu = expected > 0 ? count / expected : 0;

      // Frequency within family
      const frequency = familyTotal > 0 ? count / familyTotal : 0;

      results.push({
        codon,
        aminoAcid: aa,
        count,
        rscu,
        frequency,
        isPreferred: rscu > 1.0,
        familySize,
      });
    }
  }

  return results;
}

/** Synonymous families follow the explicitly annotated NCBI translation table. */
export function codonFamilies(code: GeneticCode = 1): Record<string, string[]> {
  if (code === 1 || code === 11) return Object.fromEntries(Object.entries(CODON_FAMILIES).map(([aa, codons]) => [aa, [...codons]]));
  const families: Record<string, string[]> = {};
  for (const [codon, aa] of Object.entries(getGeneticCode(code).codons)) (families[aa] ??= []).push(codon);
  return families;
}

/**
 * Compute GC content at third codon position (GC3)
 * This is a strong indicator of mutational pressure vs selection
 */
export function computeGC3(sequence: string): number {
  const seq = sequence.toUpperCase();
  let gc3 = 0;
  let total = 0;

  // Process complete codons
  for (let i = 0; i + 3 <= seq.length; i += 3) {
    const thirdBase = seq[i + 2];
    // Exclude unknown third positions without shifting the frame.
    if (!'ACGT'.includes(thirdBase)) continue;
    if (thirdBase === 'G' || thirdBase === 'C') {
      gc3++;
    }
    total++;
  }

  return total > 0 ? gc3 / total : 0;
}

/**
 * Compute Effective Number of Codons (Nc)
 * Lower values (closer to 20) indicate stronger codon bias
 * Higher values (closer to 61) indicate more uniform usage
 *
 * Simplified Wright (1990) method
 */
export function computeEffectiveNumberOfCodons(
  rscu: RSCUResult[]
): number {
  // Group by amino acid family
  const families: Record<string, RSCUResult[]> = {};
  for (const r of rscu) {
    if (!families[r.aminoAcid]) families[r.aminoAcid] = [];
    families[r.aminoAcid].push(r);
  }

  let F2 = 0, F3 = 0, F4 = 0, F6 = 0;
  let n2 = 0, n3 = 0, n4 = 0, n6 = 0;

  for (const [aa, codons] of Object.entries(families)) {
    if (aa === '*' || aa === 'M' || aa === 'W') continue; // Skip stop, Met, Trp

    const n = codons.reduce((sum, c) => sum + c.count, 0);
    if (n <= 1) continue;

    // Calculate F = Σ(p_i^2) for this family
    let sumPSq = 0;
    for (const c of codons) {
      const p = c.count / n;
      sumPSq += p * p;
    }

    // Homozygosity corrected: F = (n*Σp² - 1) / (n - 1)
    const F = (n * sumPSq - 1) / (n - 1);
    const familySize = codons.length;

    if (familySize === 2) { F2 += F; n2++; }
    else if (familySize === 3) { F3 += F; n3++; }
    else if (familySize === 4) { F4 += F; n4++; }
    else if (familySize === 6) { F6 += F; n6++; }
  }

  // Average F values per family size
  const avgF2 = n2 > 0 ? F2 / n2 : 0.5;
  const avgF3 = n3 > 0 ? F3 / n3 : 0.333;
  const avgF4 = n4 > 0 ? F4 / n4 : 0.25;
  const avgF6 = n6 > 0 ? F6 / n6 : 0.167;

  // Nc = 2 + 9/F2 + 1/F3 + 5/F4 + 3/F6 (for standard genetic code)
  // Handle zeros by using expected uniform values
  const Nc = 2 +
    (avgF2 > 0 ? 9 / avgF2 : 18) +
    (avgF3 > 0 ? 1 / avgF3 : 3) +
    (avgF4 > 0 ? 5 / avgF4 : 20) +
    (avgF6 > 0 ? 3 / avgF6 : 18);

  // Clamp to valid range [20, 61]
  return Math.max(20, Math.min(61, Nc));
}

/**
 * Full codon bias analysis
 */
export function analyzeCodonBias(sequence: string): CodonBiasAnalysis {
  // Get codon counts
  const codonCounts = countCodonUsage(sequence, 0);

  // Compute RSCU
  const rscu = computeRSCU(codonCounts);

  // Calculate totals
  const totalCodons = rscu.reduce((sum, r) => sum + r.count, 0);

  // GC content
  const seq = sequence.toUpperCase().replace(/[^ACGT]/g, '');
  const gcCount = (seq.match(/[GC]/g) || []).length;
  const gcContent = seq.length > 0 ? gcCount / seq.length : 0;

  // GC3 content
  const gc3Content = computeGC3(sequence);

  // Effective number of codons
  const effectiveNumberOfCodons = computeEffectiveNumberOfCodons(rscu);

  // Find preferred and avoided codons (exclude singletons Met, Trp)
  const preferredCodons = rscu
    .filter(r => r.rscu > 1.5 && r.familySize > 1 && r.count >= 5)
    .map(r => r.codon);

  const avoidedCodons = rscu
    .filter(r => r.rscu < 0.5 && r.familySize > 1)
    .map(r => r.codon);

  // Bias score: 1 - (Nc - 20) / 41
  // Closer to 1 = more biased, closer to 0 = more uniform
  const biasScore = 1 - (effectiveNumberOfCodons - 20) / 41;

  return {
    rscu,
    totalCodons,
    gcContent,
    gc3Content,
    effectiveNumberOfCodons,
    preferredCodons,
    avoidedCodons,
    biasScore: Math.max(0, Math.min(1, biasScore)),
  };
}

/**
 * Get codon bias per gene/window
 */
export function analyzeCodonBiasPerWindow(
  sequence: string,
  windowSize: number = 1000,
  stepSize: number = 500
): Array<{ start: number; end: number; bias: CodonBiasAnalysis }> {
  const results: Array<{ start: number; end: number; bias: CodonBiasAnalysis }> = [];

  for (let start = 0; start + windowSize <= sequence.length; start += stepSize) {
    const window = sequence.slice(start, start + windowSize);
    const bias = analyzeCodonBias(window);
    results.push({ start, end: start + windowSize, bias });
  }

  return results;
}

/**
 * Compare codon usage between two sequences
 */
export function compareCodonUsage(
  seq1: string,
  seq2: string
): { codon: string; rscu1: number; rscu2: number; delta: number }[] {
  const bias1 = analyzeCodonBias(seq1);
  const bias2 = analyzeCodonBias(seq2);

  const rscuMap1 = new Map(bias1.rscu.map(r => [r.codon, r.rscu]));
  const rscuMap2 = new Map(bias2.rscu.map(r => [r.codon, r.rscu]));

  return bias1.rscu.map(r => ({
    codon: r.codon,
    rscu1: rscuMap1.get(r.codon) || 0,
    rscu2: rscuMap2.get(r.codon) || 0,
    delta: (rscuMap1.get(r.codon) || 0) - (rscuMap2.get(r.codon) || 0),
  }));
}

// Annotated coding-sequence composition is separate from whole-genome frame zero.
export const ANNOTATED_CODON_BIAS_METHOD = { id: 'annotated-codon-bias', version: '1',
  implementation: 'exact annotated CDS reconstruction; NCBI-code-specific elongation RSCU and observed Wright Nc' };
export const ANNOTATED_CODON_BIAS_LIMITS = { sequenceBases: 5_000_000, genes: 20_000,
  projectedBases: 20_000_000, inputBytes: 8 * 1024 * 1024, recordBytes: 10 * 1024 * 1024 } as const;
const ANNOTATED_REFERENCES = [
  { id: 'ncbi-genetic-codes', version: 'tables-1-4-11-15-25-2026-11-11',
    description: 'Explicit NCBI elongation/initiator definitions: https://www.ncbi.nlm.nih.gov/Taxonomy/Utils/wprintgc.cgi' },
  { id: 'wright-effective-codons', version: '1990',
    description: 'Wright (1990), Gene 87:23–29, doi:10.1016/0378-1119(90)90491-9. Nc = 2 + 9/F2 + 1/F3 + 5/F4 + 3/F6; arithmetic means of finite-sample synonymous homozygosities.' },
  { id: 'fuglsang-codon-homozygosity', version: '2006',
    description: 'Fuglsang (2006), Genetics 172:1301–1307: https://pmc.ncbi.nlm.nih.gov/articles/PMC1456227/. Missing or zero codon homozygosity does not supply an estimable effective codon count.' },
];
const ANNOTATED_LIMITATIONS = [
  'Counts describe exact supported annotated CDS transcripts, not expression, translation efficiency, host compatibility or selection. Gene discovery and missing annotations are not inferred.',
  'Each CDS is reconstructed in transcript order after codon_start, including joined and reverse-strand segments. Absent transl_table/codon_start use the INSDC defaults 1/1. Partial, unresolved, exception-bearing or inconsistent CDS records are excluded with reasons.',
  'An annotated initiator is excluded only when codon_start is 1 and its first triplet is a supported initiation codon. A final stop is excluded. Remaining observed triplets use their declared elongation code.',
  'Identical oriented transcripts with the same genetic code and codon_start count once. Distinct overlapping CDS count separately; coding-base totals are transcript observations, not unique genome coverage.',
  'Genetic-code groups are never pooled. RSCU zero in an unobserved family is a display value, not evidence of avoidance; only observed families contribute preferred/avoided summaries.',
  'Wright Nc is provided only for standard synonymous families (NCBI tables 1/11). Each required degeneracy class must have an observed positive mean homozygosity; no missing class is replaced by a uniform or imputed value. Estimates above 61 are clipped with the raw estimate retained. Alternate-code Nc remains unavailable.',
  'Pooled CDS counts give a descriptive aggregate Nc, not an average of gene-level Nc values. No statistical uncertainty or biological calibration is asserted.',
];
export interface AnnotatedCodonBiasRequest {
  sequence: string; genes: GeneInfo[];
  source: { name: string; accession: string | null; source: 'local' | 'catalog' };
}
export interface ObservedCodonNumber {
  value: number | null; rawValue: number | null; reason: string | null; clipped: boolean;
  classes: Array<{ degeneracy: number; expectedFamilies: number; observedFamilies: number; meanHomozygosity: number | null }>;
}
export interface AnnotatedCodonBiasGroup {
  geneticCode: GeneticCode;
  genes: Array<{ geneId: number; name: string; segments: CdsReference['segments']; codonStart: number;
    initiatorExcluded: boolean; terminalStopExcluded: boolean; senseCodons: number }>;
  codonCounts: Record<string, number>; rscu: RSCUResult[]; senseCodons: number;
  gcContent: number; gc3Content: number; nc: ObservedCodonNumber;
  missingFamilies: string[]; preferredCodons: string[]; avoidedCodons: string[];
}
export interface AnnotatedCodonBiasAnalysis {
  sequenceLength: number; annotatedCds: number; includedCds: number;
  excludedCds: Array<{ geneId: number; name: string; reasons: string[] }>;
  groups: AnnotatedCodonBiasGroup[]; coordinateSystem: 'zero-based-half-open-transcript-order';
}
export interface AnnotatedCodonBiasWorkResult {
  request: AnnotatedCodonBiasRequest; analysis: AnnotatedCodonBiasAnalysis; record: AnalysisRecord;
}
const codonObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const codonSame = (a: unknown, b: unknown) => JSON.stringify(analysisJson(a)) === JSON.stringify(analysisJson(b));
const codonKeys = (value: object) => Object.keys(value).sort().join('|');
const codonText = (value: unknown, maximum: number, nullable = false): boolean => nullable && value === null
  || typeof value === 'string' && value.trim().length > 0 && value.length <= maximum && !/[\u0000-\u001f\u007f-\u009f]/.test(value);
function codonAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Annotated codon analysis cancelled.', 'AbortError');
}
/** Own the exact annotations and sequence before asynchronous hashing/worker dispatch. */
export function validateAnnotatedCodonBiasRequest(value: unknown): AnnotatedCodonBiasRequest {
  if (!codonObject(value) || codonKeys(value) !== 'genes|sequence|source' || !codonObject(value.source)
    || codonKeys(value.source) !== 'accession|name|source' || !codonText(value.source.name, 512)
    || !codonText(value.source.accession, 512, true) || !['local', 'catalog'].includes(value.source.source as string)
    || typeof value.sequence !== 'string' || !value.sequence.length
    || value.sequence.length > ANNOTATED_CODON_BIAS_LIMITS.sequenceBases || /[^ACGTRYSWKMBDHVN]/i.test(value.sequence)
    || !Array.isArray(value.genes) || value.genes.length > ANNOTATED_CODON_BIAS_LIMITS.genes) {
    throw new Error('Annotated codon analysis requires an exact 1–5,000,000-base IUPAC DNA genome, source and at most 20,000 annotations.');
  }
  const genes = value.genes.map(gene => {
    if (!codonObject(gene) || !Number.isSafeInteger(gene.id)
      || !['name', 'locusTag', 'product', 'type', 'strand'].every(key => gene[key] === null
        || typeof gene[key] === 'string' && gene[key].length <= 10000 && !/[\u0000-\u001f\u007f-\u009f]/.test(gene[key] as string))
      || typeof gene.startPos !== 'number' || !Number.isFinite(gene.startPos)
      || typeof gene.endPos !== 'number' || !Number.isFinite(gene.endPos)
      || gene.qualifiers !== undefined && gene.qualifiers !== null && !codonObject(gene.qualifiers)
      || gene.domains !== undefined && (!Array.isArray(gene.domains) || gene.domains.some(item => typeof item !== 'string'))
      || Object.keys(gene).some(key => !['id', 'name', 'locusTag', 'startPos', 'endPos', 'strand', 'product', 'type', 'domains', 'qualifiers'].includes(key))) {
      throw new Error('Invalid annotated codon source feature.');
    }
    return analysisJson(gene) as unknown as GeneInfo;
  }).sort((a, b) => a.id - b.id);
  if (new Set(genes.map(gene => gene.id)).size !== genes.length) throw new Error('CDS source annotation IDs must be unique.');
  const request: AnnotatedCodonBiasRequest = { sequence: value.sequence.toUpperCase(), genes,
    source: { name: value.source.name as string, accession: value.source.accession as string | null,
      source: value.source.source as 'local' | 'catalog' } };
  if (new TextEncoder().encode(JSON.stringify(request)).length > ANNOTATED_CODON_BIAS_LIMITS.inputBytes) {
    throw new Error('Annotated codon input exceeds the 8 MiB portable input limit.');
  }
  return request;
}
/** Wright's standard-code estimator, F=sum n_i(n_i-1)/[n(n-1)], with observed
 * degeneracy-class coverage. No F3 interpolation or alternate-code generalization. */
export function computeObservedEffectiveCodonNumber(rscu: RSCUResult[], code: GeneticCode): ObservedCodonNumber {
  const classes = [2, 3, 4, 6].map(degeneracy => {
    const families = Object.entries(codonFamilies(code)).filter(([aa, codons]) => aa !== '*' && codons.length === degeneracy);
    const values: number[] = [];
    for (const [aa] of families) {
      const counts = rscu.filter(row => row.aminoAcid === aa).map(row => row.count);
      const total = counts.reduce((sum, count) => sum + count, 0);
      if (total >= 2) values.push(counts.reduce((sum, count) => sum + count * (count - 1), 0) / (total * (total - 1)));
    }
    return { degeneracy, expectedFamilies: families.length, observedFamilies: values.length,
      meanHomozygosity: values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null };
  });
  const unavailable = (reason: string): ObservedCodonNumber => ({ value: null, rawValue: null, reason, clipped: false, classes });
  if (code !== 1 && code !== 11) return unavailable('Wright Nc is unavailable for this alternative genetic code; no standard-code coefficients were reused.');
  const missing = classes.filter(group => group.meanHomozygosity === null || group.meanHomozygosity <= 0);
  if (missing.length) return unavailable('No positive observed homozygosity for degeneracy class(es): ' + missing.map(group => group.degeneracy).join(', ') + '. No missing value was imputed.');
  const rawValue = 2 + classes.reduce((sum, group) => sum + group.expectedFamilies / group.meanHomozygosity!, 0);
  return { value: Math.max(20, Math.min(61, rawValue)), rawValue, reason: null, clipped: rawValue > 61, classes };
}
/** Supported annotations contribute independently; no across-CDS codon is constructed. */
export function analyzeAnnotatedCodonBias(input: AnnotatedCodonBiasRequest, signal?: AbortSignal): AnnotatedCodonBiasAnalysis {
  codonAbort(signal);
  const request = validateAnnotatedCodonBiasRequest(input);
  const cdsGenes = request.genes.filter(gene => gene.type?.toUpperCase() === 'CDS');
  let projected = 0;
  for (const gene of cdsGenes) {
    for (const part of getGeneMapSegments(gene)) {
      if (Number.isSafeInteger(part.start) && Number.isSafeInteger(part.end) && part.end > part.start) projected += part.end - part.start;
      if (projected > ANNOTATED_CODON_BIAS_LIMITS.projectedBases) throw new Error('Annotated codon work exceeds 20,000,000 projected bases. No partial result was returned.');
    }
  }
  const groups = new Map<GeneticCode, AnnotatedCodonBiasGroup>(), seen = new Set<string>();
  const excludedCds: AnnotatedCodonBiasAnalysis['excludedCds'] = [];
  for (const gene of cdsGenes) {
    codonAbort(signal);
    const name = gene.locusTag || gene.name || ('CDS ' + gene.id), q = gene.qualifiers ?? {};
    const reasons: string[] = [], parts = getGeneMapSegments(gene);
    const low = parts.reduce((bound, part) => Math.min(bound, part.start), Infinity);
    const high = parts.reduce((bound, part) => Math.max(bound, part.end), -Infinity);
    if (!Number.isSafeInteger(gene.startPos) || !Number.isSafeInteger(gene.endPos) || gene.startPos < 0
      || gene.endPos > request.sequence.length || gene.endPos <= gene.startPos || !['+', '-'].includes(gene.strand ?? '')
      || parts.some(part => part.strand !== gene.strand) || low !== gene.startPos || high !== gene.endPos) reasons.push('CDS bounds or strand disagree with its exact transcript segments.');
    for (const key of ['codon_start', 'transl_table'] as const) {
      if (q[key] !== undefined && !(typeof q[key] === 'number' && Number.isSafeInteger(q[key])
        || typeof q[key] === 'string' && /^\d+$/.test(q[key].trim()))) reasons.push('Invalid /' + key + ' declaration.');
    }
    if (Object.hasOwn(q, '_location')) {
      try {
        if (typeof q._location !== 'string') throw new Error('Invalid location');
        const declared = parseLocalFeatureLocation(q._location, request.sequence.length);
        if (declared.length !== parts.length || declared.some((part, index) => part.start !== parts[index].start
          || part.end !== parts[index].end || part.strand !== parts[index].strand)) reasons.push('Declared CDS location disagrees with its transcript segments.');
      } catch { reasons.push('CDS source location is unsupported.'); }
    }
    const reconstructed = reasons.length ? null : reconstructCdsReference(gene, request.sequence);
    if (reconstructed) reasons.push(...reconstructed.reasons);
    if (reasons.length || !reconstructed?.cds || !reconstructed.protein) {
      excludedCds.push({ geneId: gene.id, name, reasons: [...new Set(reasons.length ? reasons : ['No supported complete CDS is available.'])] });
      continue;
    }
    const code = reconstructed.geneticCode as GeneticCode, table = getGeneticCode(code), cds = reconstructed.cds;
    const initiatorExcluded = reconstructed.codonStart === 1 && table.starts.includes(cds.slice(0, 3));
    const terminalStopExcluded = table.codons[cds.slice(-3)] === '*';
    const start = initiatorExcluded ? 3 : 0, end = cds.length - (terminalStopExcluded ? 3 : 0);
    if (end <= start) {
      excludedCds.push({ geneId: gene.id, name, reasons: ['No elongation sense codons remain after initiator/terminal-stop exclusion.'] }); continue;
    }
    // Segment boundaries without skipped genomic bases do not create a new
    // transcript. Canonicalize only this identity; retain the supplied segments
    // in the source and report, and never collapse copies at distinct loci.
    const identitySegments: Array<{ start: number; end: number; strand: '+' | '-' }> = [];
    for (const part of reconstructed.segments) {
      const previous = identitySegments.at(-1);
      if (previous && previous.strand === part.strand && part.strand === '+' && previous.end === part.start) {
        previous.end = part.end;
      } else if (previous && previous.strand === part.strand && part.strand === '-' && previous.start === part.end) {
        previous.start = part.start;
      } else identitySegments.push({ start: part.start, end: part.end, strand: part.strand });
    }
    const identity = JSON.stringify([code, reconstructed.codonStart, identitySegments]);
    if (seen.has(identity)) { excludedCds.push({ geneId: gene.id, name, reasons: ['Duplicate oriented transcript with the same genetic code and codon_start.'] }); continue; }
    seen.add(identity);
    let group = groups.get(code);
    if (!group) {
      group = { geneticCode: code, genes: [], codonCounts: Object.fromEntries(Object.keys(table.codons).map(codon => [codon, 0])),
        rscu: [], senseCodons: 0, gcContent: 0, gc3Content: 0,
        nc: { value: null, rawValue: null, reason: null, clipped: false, classes: [] },
        missingFamilies: [], preferredCodons: [], avoidedCodons: [] };
      groups.set(code, group);
    }
    for (let at = start; at < end; at += 3) group.codonCounts[cds.slice(at, at + 3)]++;
    const senseCodons = (end - start) / 3;
    group.senseCodons += senseCodons;
    group.genes.push({ geneId: gene.id, name, segments: reconstructed.segments, codonStart: reconstructed.codonStart,
      initiatorExcluded, terminalStopExcluded, senseCodons });
  }
  for (const group of groups.values()) {
    group.rscu = computeRSCU(group.codonCounts, group.geneticCode);
    let gc = 0, gc3 = 0;
    for (const [codon, count] of Object.entries(group.codonCounts)) {
      gc += count * [...codon].filter(base => base === 'G' || base === 'C').length;
      if (codon[2] === 'G' || codon[2] === 'C') gc3 += count;
    }
    group.gcContent = gc / (3 * group.senseCodons); group.gc3Content = gc3 / group.senseCodons;
    group.nc = computeObservedEffectiveCodonNumber(group.rscu, group.geneticCode);
    const totals = new Map<string, number>();
    for (const row of group.rscu) totals.set(row.aminoAcid, (totals.get(row.aminoAcid) ?? 0) + row.count);
    group.missingFamilies = [...totals].filter(([aa, count]) => aa !== '*' && count === 0).map(([aa]) => aa).sort();
    group.preferredCodons = group.rscu.filter(row => row.aminoAcid !== '*' && row.familySize > 1 && row.count >= 5 && row.rscu > 1.5).map(row => row.codon);
    group.avoidedCodons = group.rscu.filter(row => row.aminoAcid !== '*' && row.familySize > 1 && totals.get(row.aminoAcid)! > 0 && row.rscu < 0.5).map(row => row.codon);
  }
  codonAbort(signal);
  return { sequenceLength: request.sequence.length, annotatedCds: cdsGenes.length,
    includedCds: cdsGenes.length - excludedCds.length, excludedCds,
    groups: [...groups.values()].sort((a, b) => a.geneticCode - b.geneticCode), coordinateSystem: 'zero-based-half-open-transcript-order' };
}
export async function executeAnnotatedCodonBiasRequest(input: AnnotatedCodonBiasRequest, signal?: AbortSignal): Promise<AnnotatedCodonBiasWorkResult> {
  codonAbort(signal);
  const request = validateAnnotatedCodonBiasRequest(input), analysis = analyzeAnnotatedCodonBias(request, signal);
  const record = await createAnalysisRecord({ method: ANNOTATED_CODON_BIAS_METHOD,
    inputs: [{ id: 'annotatedGenome', accession: request.source.accession, source: request.source.source,
      description: request.source.name, data: analysisJson(request) }], parameters: {}, seed: null, references: ANNOTATED_REFERENCES,
    fields: { analysis: { kind: 'sequence-score', label: 'Annotated CDS codon composition', units: 'records',
      coverage: { available: analysis.includedCds, total: analysis.annotatedCds, unit: 'genes' },
      limitations: ANNOTATED_LIMITATIONS, value: analysisJson(analysis) } } });
  codonAbort(signal);
  return { request, analysis, record };
}
function inspectAnnotatedCodonRecord(record: AnalysisRecord): AnnotatedCodonBiasRequest {
  if (!codonSame(record.method, ANNOTATED_CODON_BIAS_METHOD) || record.inputs.length !== 1 || record.seed !== null
    || codonKeys(record.parameters) !== '' || codonKeys(record.fields) !== 'analysis' || !codonSame(record.references, ANNOTATED_REFERENCES)) {
    throw new Error('Incompatible annotated codon-bias experiment.');
  }
  const input = record.inputs[0], request = validateAnnotatedCodonBiasRequest(input.data), field = record.fields.analysis;
  if (input.id !== 'annotatedGenome' || input.accession !== request.source.accession || input.source !== request.source.source
    || input.description !== request.source.name || !codonSame(input.data, request)
    || field.kind !== 'sequence-score' || field.label !== 'Annotated CDS codon composition' || field.units !== 'records'
    || !codonSame(field.limitations, ANNOTATED_LIMITATIONS) || field.coverage.unit !== 'genes'
    || !codonObject(field.value) || !Array.isArray(field.value.groups) || !Array.isArray(field.value.excludedCds)
    || field.value.sequenceLength !== request.sequence.length
    || field.coverage.total !== request.genes.filter(gene => gene.type?.toUpperCase() === 'CDS').length
    || field.value.annotatedCds !== field.coverage.total || field.value.includedCds !== field.coverage.available) {
    throw new Error('Annotated codon result does not match its declared source or evidence envelope.');
  }
  return request;
}
/** Check input integrity/envelope only. Imported numerical evidence still requires replay. */
export async function parseAnnotatedCodonBiasRecord(content: string, signal?: AbortSignal): Promise<{ request: AnnotatedCodonBiasRequest; record: AnalysisRecord }> {
  codonAbort(signal);
  const record = await parseAnalysisRecord(content, { methodId: ANNOTATED_CODON_BIAS_METHOD.id, methodVersion: ANNOTATED_CODON_BIAS_METHOD.version });
  codonAbort(signal);
  return { request: inspectAnnotatedCodonRecord(record), record };
}
/** Recompute from exact genome/annotations; rehashed false results do not become verified. */
export async function replayAnnotatedCodonBiasRecord(content: string, signal?: AbortSignal): Promise<AnnotatedCodonBiasWorkResult> {
  const saved = await parseAnnotatedCodonBiasRecord(content, signal);
  const result = await executeAnnotatedCodonBiasRequest(saved.request, signal);
  if (!codonSame(result.record, saved.record)) throw new Error('Saved annotated codon evidence differs from fresh computation.');
  return result;
}
/** Full per-code counts plus gene/exclusion coverage. Use JSON for exact source replay. */
export function exportAnnotatedCodonBiasTsv(record: AnalysisRecord): string {
  serializeAnalysisRecord(record);
  const request = inspectAnnotatedCodonRecord(record), analysis = record.fields.analysis.value as unknown as AnnotatedCodonBiasAnalysis;
  const rows: unknown[][] = [['record_type', 'source', 'accession', 'genetic_code', 'gene_id', 'name_or_codon', 'amino_acid',
    'count', 'rscu', 'family_size', 'nc', 'detail', 'result_id']];
  for (const group of analysis.groups) {
    for (const row of group.rscu) rows.push(['codon', request.source.name, request.source.accession, group.geneticCode, '', row.codon,
      row.aminoAcid, row.count, row.rscu, row.familySize, group.nc.value, group.nc.reason ?? '', record.resultId]);
    for (const gene of group.genes) rows.push(['included_cds', request.source.name, request.source.accession, group.geneticCode, gene.geneId,
      gene.name, '', gene.senseCodons, '', '', '', JSON.stringify({ segments: gene.segments, codonStart: gene.codonStart,
        initiatorExcluded: gene.initiatorExcluded, terminalStopExcluded: gene.terminalStopExcluded }), record.resultId]);
  }
  for (const gene of analysis.excludedCds) rows.push(['excluded_cds', request.source.name, request.source.accession, '', gene.geneId,
    gene.name, '', '', '', '', '', gene.reasons.join(' '), record.resultId]);
  const cell = (value: unknown): string => {
    const text = String(value ?? '').replace(/[\t\r\n]/g, ' ');
    return typeof value === 'string' && /^\s*[=+@-]/.test(text) ? "'" + text : text;
  };
  return rows.map(row => row.map(cell).join('\t')).join('\n') + '\n';
}
