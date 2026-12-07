/** Within-cohort diversity from explicitly sampled haploid, homologous DNA.
 * Watterson (1975), doi:10.1016/0040-5809(75)90020-9.
 * Tajima (1989), doi:10.1093/genetics/123.3.585, equations 10–12 and 28–38.
 * D is the conditional standardized contrast, without a calibrated p-value,
 * selection classification, demographic fit or ancestral-allele assignment.
 */
import { parseAlignedDNA, PHYLOGENY_LIMITS, type AlignedTaxon } from './aligned-phylogeny';
import { validateCompatibilityInput, type CompatibilityInput } from './alignment-compatibility';
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';

export const ALIGNMENT_DIVERSITY_METHOD = { id: 'aligned-dna-cohort-diversity', version: '1',
  implementation: 'complete-column haploid allele counts; unordered-pair diversity; Watterson theta; folded biallelic SFS; conditional Tajima D; original-coordinate windows' } as const;
export const ALIGNMENT_DIVERSITY_LIMITS = { inputBytes: PHYLOGENY_LIMITS.bytes, recordBytes: 10 * 1024 * 1024,
  samples: PHYLOGENY_LIMITS.taxa, columns: PHYLOGENY_LIMITS.sites, windows: 1024, operations: 40_000_000 } as const;
export interface AlignmentDiversityInput {
  format: 'phage-explorer-alignment-diversity'; version: 1; name: string;
  source: CompatibilityInput['source']; alignment: CompatibilityInput['alignment'];
  sampling: { unit: 'haploid-genomes'; description: string };
}
export interface AlignmentDiversityOptions {
  /** Original alignment coordinates, zero-based and half-open. */
  start: number; end: number; windowColumns: number; stepColumns: number;
  missing: 'complete'; multiallelic: 'retain-descriptive' | 'exclude';
}
export type TajimaStatus = 'available' | 'no-retained-sites' | 'too-few-samples' | 'no-segregating-sites' | 'multiallelic-sites' | 'numeric-range';
export interface DiversityInterval {
  start: number; end: number; selectedColumns: number; completeColumns: number;
  retainedColumns: number; missingColumns: number; multiallelicColumns: number; excludedMultiallelicColumns: number;
  monomorphicSites: number; segregatingSites: number; biallelicSites: number;
  /** Exact integer sum of unequal unordered sample pairs across retained columns. */
  pairwiseDifferenceSum: number;
  meanPairwiseDifferences: number | null; nucleotideDiversity: number | null;
  wattersonTheta: number | null; wattersonThetaPerSite: number | null;
  /** Bin i counts retained biallelic sites with minor-allele count i+1. */
  foldedSpectrum: number[];
  tajimaD: { value: number | null; status: TajimaStatus; variance: number | null };
}
export interface AlignmentDiversityResult {
  options: AlignmentDiversityOptions; samples: string[]; sampleSize: number; alignmentColumns: number;
  comparisonsPerSite: number;
  coefficients: { a1: number; a2: number; b1: number; b2: number; c1: number; c2: number; e1: number; e2: number };
  /** One character per SELECTED original column: R retained mono/biallelic,
   * V retained multiallelic, M missing in >=1 sample, X excluded multiallelic.
   * Character i is original column options.start+i; no sites are renumbered.
   * Compact representation avoids huge interval-object arrays on gappy inputs. */
  columnStates: string;
  overall: DiversityInterval; windows: DiversityInterval[]; warnings: string[];
}
export interface AlignmentDiversityExperiment {
  input: AlignmentDiversityInput; options: AlignmentDiversityOptions; result: AlignmentDiversityResult; record: AnalysisRecord;
}
const REFERENCES = [
  { id: 'doi:10.1016/0040-5809(75)90020-9', version: '1975', description: 'Watterson: segregating-site estimator, theta_W = S / sum(1/i), conditional on the neutral sampling model.' },
  { id: 'doi:10.1093/genetics/123.3.585', version: '1989', description: 'Tajima: mean pairwise nucleotide differences, sample-size coefficients and standardized D contrast. No reference distribution or significance calibration is implemented.' },
];
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function keys(value: Record<string, unknown>, allowed: string[], label: string, required = allowed): void {
  if (Object.keys(value).some(key => !allowed.includes(key)) || required.some(key => !Object.hasOwn(value, key))) throw new Error(`${label} has missing or unsupported fields.`);
}
function bounded(content: unknown, maximum: number, label: string): asserts content is string {
  if (typeof content !== 'string' || content.length > maximum || new TextEncoder().encode(content).length > maximum) throw new Error(`${label} exceeds the ${maximum}-byte limit.`);
}
export function validateAlignmentDiversityInput(value: unknown): AlignmentDiversityInput {
  if (!object(value) || value.format !== 'phage-explorer-alignment-diversity' || value.version !== 1) throw new Error('Unsupported alignment-diversity input format/version.');
  keys(value, ['format', 'version', 'name', 'source', 'alignment', 'sampling'], 'Diversity input');
  if (!object(value.sampling)) throw new Error('Declare the sampled haploid genomes and sampling provenance.');
  keys(value.sampling, ['unit', 'description'], 'Sampling declaration');
  if (value.sampling.unit !== 'haploid-genomes' || typeof value.sampling.description !== 'string'
    || !value.sampling.description.trim() || value.sampling.description.length > 2000
    || /[\u0000-\u001f\u007f-\u009f]/.test(value.sampling.description)) throw new Error('Each row must represent one sampled haploid genome; provide a nonempty sampling description of at most 2000 plain-text characters.');
  // Reuse the established attribution/homology contract without inheriting the
  // compatibility calculation's four-taxon or biallelic/non-singleton filters.
  const attributed = validateCompatibilityInput({ format: 'phage-explorer-alignment-compatibility', version: 1,
    name: value.name, source: value.source, alignment: value.alignment });
  const input: AlignmentDiversityInput = { format: 'phage-explorer-alignment-diversity', version: 1,
    name: attributed.name, source: attributed.source, alignment: attributed.alignment,
    sampling: { unit: 'haploid-genomes', description: value.sampling.description.trim() } };
  bounded(JSON.stringify(input), ALIGNMENT_DIVERSITY_LIMITS.inputBytes, 'Exact alignment and metadata');
  return input;
}
export function resolveAlignmentDiversityOptions(value: unknown, columns: number): AlignmentDiversityOptions {
  if (!Number.isSafeInteger(columns) || columns < 1 || columns > ALIGNMENT_DIVERSITY_LIMITS.columns) throw new Error('Invalid original alignment length.');
  const requested = value === undefined ? {} : value;
  if (!object(requested)) throw new Error('Diversity options must be an object.');
  keys(requested, ['start', 'end', 'windowColumns', 'stepColumns', 'missing', 'multiallelic'], 'Diversity options', []);
  const options = { start: 0, end: columns, windowColumns: 1000, missing: 'complete', multiallelic: 'retain-descriptive', ...requested };
  const stepColumns = requested.stepColumns ?? options.windowColumns;
  if (!Number.isSafeInteger(options.start) || !Number.isSafeInteger(options.end) || Number(options.start) < 0
    || Number(options.end) > columns || Number(options.end) <= Number(options.start)) throw new Error('Choose a nonempty zero-based, half-open interval within the original alignment.');
  if (!Number.isSafeInteger(options.windowColumns) || Number(options.windowColumns) < 1 || Number(options.windowColumns) > ALIGNMENT_DIVERSITY_LIMITS.columns
    || !Number.isSafeInteger(stepColumns) || Number(stepColumns) < 1 || Number(stepColumns) > Number(options.windowColumns)) throw new Error('Window and step must be positive integer columns, with step no larger than window and window at most 500000.');
  if (options.missing !== 'complete') throw new Error('Diversity requires complete-column deletion so every retained site uses the same sampled genomes.');
  if (options.multiallelic !== 'retain-descriptive' && options.multiallelic !== 'exclude') throw new Error('Choose retain-descriptive or exclude for complete multiallelic columns.');
  const result: AlignmentDiversityOptions = { start: Number(options.start), end: Number(options.end), windowColumns: Number(options.windowColumns),
    stepColumns: Number(stepColumns), missing: 'complete', multiallelic: options.multiallelic };
  if (windowCount(result) > ALIGNMENT_DIVERSITY_LIMITS.windows) throw new Error('Window design exceeds 1024 intervals. Increase the step or select a shorter original interval; no windows are omitted.');
  return result;
}
function windowCount(options: AlignmentDiversityOptions): number {
  return Math.max(1, Math.ceil((options.end - options.start - options.windowColumns) / options.stepColumns) + 1);
}
function coefficients(n: number): AlignmentDiversityResult['coefficients'] {
  let a1 = 0, a2 = 0;
  for (let i = 1; i < n; i++) { a1 += 1 / i; a2 += 1 / (i * i); }
  const b1 = (n + 1) / (3 * (n - 1)), b2 = 2 * (n * n + n + 3) / (9 * n * (n - 1));
  // For n=2 and n=3 these are exactly zero. Floating roundoff must not
  // manufacture a usable denominator for a mathematically degenerate D.
  const c1 = n < 4 ? 0 : b1 - 1 / a1, c2 = n < 4 ? 0 : b2 - (n + 2) / (a1 * n) + a2 / (a1 * a1);
  return { a1, a2, b1, b2, c1, c2, e1: c1 / a1, e2: c2 / (a1 * a1 + a2) };
}
const BASES = 'ACGT';
function countsAt(taxa: AlignedTaxon[], column: number): [number, number, number, number, number] {
  const counts: [number, number, number, number, number] = [0, 0, 0, 0, 0];
  for (const taxon of taxa) { const base = BASES.indexOf(taxon.sequence[column]); counts[base < 0 ? 4 : base]++; }
  return counts;
}
// Prefix snapshots exist only at window endpoints, not for every column ×
// frequency bin. Overlapping windows therefore cost O(nL + nW), with bounded
// memory, rather than rescanning the alignment once for every window.
interface Counts { missing: number; multi: number; excludedMulti: number; retained: number; segregating: number; biallelic: number; differences: number; sfs: number[] }
const emptyCounts = (bins: number): Counts => ({ missing: 0, multi: 0, excludedMulti: 0, retained: 0, segregating: 0, biallelic: 0, differences: 0, sfs: Array(bins).fill(0) });
function subtractCounts(right: Counts, left: Counts): Counts {
  return { missing: right.missing - left.missing, multi: right.multi - left.multi, excludedMulti: right.excludedMulti - left.excludedMulti,
    retained: right.retained - left.retained, segregating: right.segregating - left.segregating, biallelic: right.biallelic - left.biallelic,
    differences: right.differences - left.differences, sfs: right.sfs.map((count, i) => count - left.sfs[i]) };
}
function interval(start: number, end: number, count: Counts, n: number, factors: AlignmentDiversityResult['coefficients']): DiversityInterval {
  const mean = count.retained ? count.differences / (n * (n - 1) / 2) : null;
  const theta = count.retained ? count.segregating / factors.a1 : null;
  let status: TajimaStatus = !count.retained ? 'no-retained-sites' : n < 4 ? 'too-few-samples'
    : count.multi > count.excludedMulti ? 'multiallelic-sites' : !count.segregating ? 'no-segregating-sites' : 'available';
  const variance = status === 'available' ? factors.e1 * count.segregating + factors.e2 * count.segregating * (count.segregating - 1) : null;
  const candidate = variance !== null && variance > 0 ? (mean! - theta!) / Math.sqrt(variance) : null;
  if (status === 'available' && (candidate === null || !Number.isFinite(candidate))) status = 'numeric-range';
  return { start, end, selectedColumns: end - start, completeColumns: end - start - count.missing,
    retainedColumns: count.retained, missingColumns: count.missing, multiallelicColumns: count.multi, excludedMultiallelicColumns: count.excludedMulti,
    monomorphicSites: count.retained - count.segregating, segregatingSites: count.segregating, biallelicSites: count.biallelic,
    pairwiseDifferenceSum: count.differences, meanPairwiseDifferences: mean, nucleotideDiversity: mean === null ? null : mean / count.retained,
    wattersonTheta: theta, wattersonThetaPerSite: theta === null ? null : theta / count.retained,
    foldedSpectrum: count.sfs, tajimaD: { value: status === 'available' ? candidate : null, status, variance: status === 'available' ? variance : null } };
}
export function analyzeAlignmentDiversity(raw: unknown, settings?: unknown, signal?: AbortSignal): { input: AlignmentDiversityInput; result: AlignmentDiversityResult } {
  signal?.throwIfAborted();
  const input = validateAlignmentDiversityInput(raw), taxa = parseAlignedDNA(input.alignment.fasta, 2);
  const length = taxa[0].sequence.length, n = taxa.length, bins = Math.floor(n / 2);
  const options = resolveAlignmentDiversityOptions(settings, length), factors = coefficients(n), count = windowCount(options);
  const ranges = Array.from({ length: count }, (_, index) => {
    const start = options.start + index * options.stepColumns; return { start, end: Math.min(options.end, start + options.windowColumns) };
  });
  const work = (options.end - options.start) * (n + 4) + ranges.length * (bins + 8) * 2;
  if (work > ALIGNMENT_DIVERSITY_LIMITS.operations) throw new Error('Aligned diversity exceeds its computation budget; choose a smaller interval.');
  const boundaries = new Set([options.start, options.end, ...ranges.flatMap(range => [range.start, range.end])]);
  const snapshots = new Map<number, Counts>(), cumulative = emptyCounts(bins), states: string[] = [];
  snapshots.set(options.start, emptyCounts(bins));
  for (let column = options.start; column < options.end; column++) {
    if ((column - options.start) % 2048 === 0) signal?.throwIfAborted();
    const baseCounts = countsAt(taxa, column);
    if (baseCounts[4]) { cumulative.missing++; states.push('M'); }
    else {
      const observed = baseCounts.slice(0, 4).filter(value => value > 0), multi = observed.length > 2;
      if (multi) cumulative.multi++;
      if (multi && options.multiallelic === 'exclude') { cumulative.excludedMulti++; states.push('X'); }
      else {
        cumulative.retained++; states.push(multi ? 'V' : 'R');
        if (observed.length > 1) cumulative.segregating++;
        if (observed.length === 2) { cumulative.biallelic++; cumulative.sfs[Math.min(...observed) - 1]++; }
        cumulative.differences += (n * n - observed.reduce((sum, value) => sum + value * value, 0)) / 2;
      }
    }
    if (boundaries.has(column + 1)) snapshots.set(column + 1, { ...cumulative, sfs: [...cumulative.sfs] });
  }
  signal?.throwIfAborted();
  const overall = interval(options.start, options.end, cumulative, n, factors);
  const windows = ranges.map(range => interval(range.start, range.end,
    subtractCounts(snapshots.get(range.end)!, snapshots.get(range.start)!), n, factors));
  const warnings = [
    'Each input row is one sampled haploid genome. Identical haplotypes remain separate observations; sample size is never the number of unique sequences. Sampling and homology are supplied declarations, not independently verified.',
    'A gap, missing call or ambiguous base in any sample removes the entire column from every statistic. Invariant complete columns remain in per-site denominators; missing sites never become invariant or zero-diversity observations.',
    'Mean pairwise differences is the exact unequal unordered-pair count divided by n(n-1)/2. Nucleotide diversity divides that mean by retained columns. S counts segregating sites, not mutation events; theta_W is S/a1, with per-site theta using the same denominator.',
    'The folded spectrum counts retained biallelic polymorphic sites by minor-allele count, including singletons; it does not assign ancestral/derived alleles or split a multiallelic site into several SNPs.',
    'Tajima D is a standardized contrast using the neutral constant-size, randomly sampled single-population, infinite-sites/no-recombination variance. Population structure, demography, recombination, linked selection, errors and ascertainment can change its interpretation. These assumptions are not established by an alignment.',
    'No calibrated p-value, confidence interval, positive/purifying-selection label or demographic history is inferred from D. At least four sampled genomes, retained sites and segregating sites are required for a nondegenerate statistic.',
    options.multiallelic === 'retain-descriptive'
      ? 'Complete multiallelic sites remain in descriptive diversity, S and S/a1. D is withheld for each affected interval; its biallelic folded spectrum separately omits those sites.'
      : 'The explicit exclude policy removes entire complete multiallelic columns from all statistics and denominators. D is conditional on this ascertained subset; filtering may bias its neutral interpretation. Exact exclusions remain in columnStates and site exports.',
    'Windows use original alignment coordinates and regular starts, stopping after the first window reaches the selected interval end; that final window is truncated when necessary. Whole-interval estimates pool counts instead of averaging windows. Overlapping windows and linked sites are not independent replicates; no multiple-window significance scan is performed.',
    'Coordinates are alignment columns, not annotated genomic positions. No circular-origin windows, pooled read frequencies, recombination masking, phylogeny or clock is inferred.',
  ];
  return { input, result: { options, samples: taxa.map(taxon => taxon.id), sampleSize: n, alignmentColumns: length,
    comparisonsPerSite: n * (n - 1) / 2, coefficients: factors, columnStates: states.join(''), overall, windows, warnings } };
}
function diversityRecord(input: AlignmentDiversityInput, result: AlignmentDiversityResult): Promise<AnalysisRecord> {
  const options = result.options;
  const context = { label: 'Aligned sampled-genome diversity and conditional Tajima D', value: analysisJson(result), units: 'records' as const,
    coverage: { available: result.overall.retainedColumns, total: options.end - options.start, unit: 'bases' as const }, limitations: result.warnings };
  return createAnalysisRecord({ method: ALIGNMENT_DIVERSITY_METHOD,
    inputs: [{ id: 'alignment', accession: null, source: input.source.kind, description: 'Exact sampled haploid alignment, sampling provenance and explicit homology declaration.', data: analysisJson(input) }],
    parameters: { ...options }, seed: null, references: REFERENCES,
    fields: { diversity: input.source.kind === 'demo' ? { ...context, kind: 'demo', assumptions: ['Synthetic haploid sequence samples under the recorded sampling and site policies.'] }
      : { ...context, kind: 'sequence-score' } } });
}
export async function createAlignmentDiversityExperiment(raw: unknown, settings?: unknown, signal?: AbortSignal): Promise<AlignmentDiversityExperiment> {
  const { input, result } = analyzeAlignmentDiversity(raw, settings, signal), options = result.options;
  const record = await diversityRecord(input, result);
  signal?.throwIfAborted();
  return { input, options, result, record };
}
export async function replayAlignmentDiversityExperiment(content: string, signal?: AbortSignal): Promise<AlignmentDiversityExperiment> {
  bounded(content, ALIGNMENT_DIVERSITY_LIMITS.recordBytes, 'Saved diversity experiment');
  signal?.throwIfAborted();
  const saved = await parseAnalysisRecord(content.replace(/^\uFEFF/, ''), { methodId: ALIGNMENT_DIVERSITY_METHOD.id, methodVersion: ALIGNMENT_DIVERSITY_METHOD.version });
  if (saved.inputs.length !== 1 || saved.inputs[0].id !== 'alignment' || saved.seed !== null) throw new Error('Unsupported diversity input or seed.');
  const fresh = await createAlignmentDiversityExperiment(saved.inputs[0].data, saved.parameters, signal);
  if (serializeAnalysisRecord(fresh.record) !== serializeAnalysisRecord(saved)) throw new Error('Fresh aligned diversity differs from the saved counts, statistics, provenance or method contract.');
  return fresh;
}
/** Binds a worker's separate display objects to its hashed record and requested
 * source/settings. Numerical calculation remains in the owned worker; fresh
 * saved-record replay independently recomputes every included original column. */
export async function validateAlignmentDiversityExperiment(value: AlignmentDiversityExperiment): Promise<AlignmentDiversityExperiment> {
  if (!value || !value.record || !value.result) throw new Error('Missing aligned-diversity worker result.');
  const input = validateAlignmentDiversityInput(value.input), taxa = parseAlignedDNA(input.alignment.fasta, 2);
  const options = resolveAlignmentDiversityOptions(value.options, taxa[0].sequence.length);
  const same = (a: unknown, b: unknown) => JSON.stringify(analysisJson(a)) === JSON.stringify(analysisJson(b));
  const record = await parseAnalysisRecord(serializeAnalysisRecord(value.record), { methodId: ALIGNMENT_DIVERSITY_METHOD.id, methodVersion: ALIGNMENT_DIVERSITY_METHOD.version });
  if (record.inputs.length !== 1 || record.inputs[0].id !== 'alignment' || record.seed !== null || !same(record.inputs[0].data, input)
    || !same(record.parameters, options) || !same(record.references, REFERENCES) || Object.keys(record.fields).join('|') !== 'diversity'
    || !same(record.fields.diversity.value, value.result) || !same(value.result.options, options)
    || value.result.sampleSize !== taxa.length || !same(value.result.samples, taxa.map(taxon => taxon.id))
    || value.result.alignmentColumns !== taxa[0].sequence.length || value.result.columnStates.length !== options.end - options.start
    || /[^RVMX]/.test(value.result.columnStates) || value.result.windows.length !== windowCount(options)) throw new Error('Diversity worker returned inconsistent source, options or result evidence.');
  // Hashes bind values but do not authenticate evidence labels. Rebuild all
  // method, source, coverage and limitations metadata without rescanning DNA.
  if (serializeAnalysisRecord(await diversityRecord(input, value.result)) !== serializeAnalysisRecord(record)) throw new Error('Diversity worker changed the method, source classification or evidence contract.');
  return { input, options, result: value.result, record };
}
function metadata(experiment: AlignmentDiversityExperiment): string {
  return `# method\t${experiment.record.method.id}\n# method_version\t${experiment.record.method.version}\n# result_id\t${experiment.record.resultId}\n# alignment_input_sha256\t${experiment.record.inputs[0].sha256}\n# coordinate_system\t1-based original alignment; both endpoints included\n# sample_size\t${experiment.result.sampleSize}\n# sampling_unit\thaploid-genomes\n# multiallelic_policy\t${experiment.options.multiallelic}\n# missing_policy\tcomplete-column\n# missing_numeric\tempty\n`
    + experiment.result.warnings.map(warning => '# limitation_json\t' + JSON.stringify(warning) + '\n').join('');
}
const number = (value: number | null): string => value === null ? '' : String(value);
const intervals = (experiment: AlignmentDiversityExperiment): Array<{ scope: string; index: number; value: DiversityInterval }> => [
  { scope: 'whole', index: 0, value: experiment.result.overall }, ...experiment.result.windows.map((value, index) => ({ scope: 'window', index: index + 1, value })) ];
export function exportAlignmentDiversityTsv(experiment: AlignmentDiversityExperiment): string {
  return metadata(experiment) + ['scope\twindow\tstart_column\tend_column\tselected_columns\tcomplete_columns\tretained_columns\tmissing_columns\tmultiallelic_columns\texcluded_multiallelic_columns\tmonomorphic_sites\tsegregating_sites\tbiallelic_sites\tpairwise_difference_sum\tmean_pairwise_differences\tnucleotide_diversity_per_site\twatterson_theta\twatterson_theta_per_site\ttajima_d\ttajima_status\ttajima_variance',
    ...intervals(experiment).map(({ scope, index, value: row }) => [scope, index, row.start + 1, row.end, row.selectedColumns, row.completeColumns,
      row.retainedColumns, row.missingColumns, row.multiallelicColumns, row.excludedMultiallelicColumns, row.monomorphicSites, row.segregatingSites,
      row.biallelicSites, row.pairwiseDifferenceSum, number(row.meanPairwiseDifferences), number(row.nucleotideDiversity), number(row.wattersonTheta),
      number(row.wattersonThetaPerSite), number(row.tajimaD.value), row.tajimaD.status, number(row.tajimaD.variance)].join('\t'))].join('\n') + '\n';
}
export function exportAlignmentDiversitySpectrumTsv(experiment: AlignmentDiversityExperiment): string {
  return metadata(experiment) + '# spectrum_scope\tretained biallelic polymorphic sites only; no ancestral-allele assignment\n'
    + ['scope\twindow\tstart_column\tend_column\tminor_allele_count\tsites',
      ...intervals(experiment).flatMap(({ scope, index, value: row }) => row.foldedSpectrum.map((sites, bin) =>
        [scope, index, row.start + 1, row.end, bin + 1, sites].join('\t')))].join('\n') + '\n';
}
export function exportAlignmentDiversitySitesTsv(experiment: AlignmentDiversityExperiment): string {
  const taxa = parseAlignedDNA(experiment.input.alignment.fasta, 2), { options, result } = experiment;
  const labels = { R: 'retained', V: 'retained-multiallelic', M: 'excluded-missing', X: 'excluded-multiallelic' };
  const lines = ['alignment_column\tstatus\tA\tC\tG\tT\tnon_ACGT'];
  for (let column = options.start; column < options.end; column++) lines.push([column + 1,
    labels[result.columnStates[column - options.start] as keyof typeof labels], ...countsAt(taxa, column)].join('\t'));
  return metadata(experiment) + lines.join('\n') + '\n';
}
