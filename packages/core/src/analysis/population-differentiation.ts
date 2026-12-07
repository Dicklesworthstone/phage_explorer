/** Two-population differentiation of explicitly sampled haploid genomes.
 * Hudson, Slatkin & Maddison (1992), doi:10.1093/genetics/132.2.583.
 * Bhatia et al. (2013), doi:10.1101/gr.154831.113, equations 9–10.
 * Hudson F_ST is the ratio of pooled between-minus-within differences to
 * pooled between differences, never the mean of site or window ratios.
 */
import { parseAlignedDNA, type AlignedTaxon } from './aligned-phylogeny';
import { ALIGNMENT_DIVERSITY_LIMITS, validateAlignmentDiversityInput, resolveAlignmentDiversityOptions,
  type AlignmentDiversityInput, type AlignmentDiversityOptions } from './alignment-diversity';
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';

export const POPULATION_DIFFERENTIATION_METHOD = { id: 'aligned-dna-population-differentiation', version: '1',
  implementation: 'two explicitly assigned haploid populations; complete mono/biallelic columns; unbiased within-population pair differences; between-population Dxy; Hudson ratio of pooled components; original-coordinate windows' } as const;
export const POPULATION_DIFFERENTIATION_LIMITS = ALIGNMENT_DIVERSITY_LIMITS;
export interface SampledPopulation { id: string; description: string; samples: string[] }
export interface PopulationDifferentiationInput extends Omit<AlignmentDiversityInput, 'format'> {
  format: 'phage-explorer-population-differentiation';
  populations: [SampledPopulation, SampledPopulation];
}
export interface PopulationDifferentiationOptions extends Omit<AlignmentDiversityOptions, 'multiallelic'> { multiallelic: 'exclude' }
export type PopulationFstStatus = 'available' | 'no-retained-sites' | 'zero-between-diversity';
export interface PopulationDifferentiationInterval {
  start: number; end: number; selectedColumns: number; completeColumns: number;
  retainedColumns: number; missingColumns: number; excludedMultiallelicColumns: number;
  monomorphicSites: number; biallelicSites: number;
  /** Integer counts of unequal unordered pairs within each population. */
  withinDifferenceSums: [number, number];
  /** Integer count of unequal pairs, one genome from each population. */
  betweenDifferenceSum: number;
  withinMeanDifferences: [number | null, number | null];
  nucleotideDiversity: [number | null, number | null];
  betweenMeanDifferences: number | null; dxy: number | null;
  fst: { value: number | null; status: PopulationFstStatus; numerator: number | null; denominator: number | null };
}
export interface PopulationDifferentiationResult {
  options: PopulationDifferentiationOptions; alignmentColumns: number;
  populations: [{ id: string; samples: string[]; sampleSize: number }, { id: string; samples: string[]; sampleSize: number }];
  withinComparisonsPerSite: [number, number]; betweenComparisonsPerSite: number;
  /** R retained mono/biallelic; M any missing/ambiguous call; X complete multiallelic.
   * Character i describes original column options.start+i. */
  columnStates: string;
  overall: PopulationDifferentiationInterval; windows: PopulationDifferentiationInterval[];
  uncertainty: 'not-estimated'; warnings: string[];
}
export interface PopulationDifferentiationExperiment {
  input: PopulationDifferentiationInput; options: PopulationDifferentiationOptions;
  result: PopulationDifferentiationResult; record: AnalysisRecord;
}
const REFERENCES = [
  { id: 'doi:10.1093/genetics/132.2.583', version: '1992', description: 'Hudson, Slatkin and Maddison: differentiation from within- and between-population sequence differences.' },
  { id: 'doi:10.1101/gr.154831.113', version: '2013', description: 'Bhatia et al., equations 9–10: finite-sample Hudson estimator for two populations and ratio-of-averages aggregation across biallelic sites.' },
];
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function keys(value: Record<string, unknown>, allowed: string[], label: string): void {
  if (Object.keys(value).sort().join('|') !== [...allowed].sort().join('|')) throw new Error(`${label} has missing or unsupported fields.`);
}
function bounded(content: unknown, maximum: number, label: string): asserts content is string {
  if (typeof content !== 'string' || content.length > maximum || new TextEncoder().encode(content).length > maximum) throw new Error(`${label} exceeds the ${maximum}-byte limit.`);
}
function identifier(value: unknown): value is string { return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(value); }
function assignedTaxa(input: PopulationDifferentiationInput, taxa: AlignedTaxon[]): [AlignedTaxon[], AlignedTaxon[]] {
  const found = new Map(taxa.map(taxon => [taxon.id, taxon]));
  const assigned = input.populations.flatMap(population => population.samples);
  if (new Set(assigned).size !== assigned.length || assigned.length !== taxa.length || assigned.some(id => !found.has(id))) {
    throw new Error('Assign every exact FASTA sample ID to exactly one of the two populations; no duplicates, omitted samples or unknown IDs.');
  }
  return input.populations.map(population => population.samples.map(id => found.get(id)!)) as [AlignedTaxon[], AlignedTaxon[]];
}
export function validatePopulationDifferentiationInput(value: unknown): PopulationDifferentiationInput {
  if (!object(value) || value.format !== 'phage-explorer-population-differentiation' || value.version !== 1) throw new Error('Unsupported population-differentiation input format/version.');
  keys(value, ['format', 'version', 'name', 'source', 'alignment', 'sampling', 'populations'], 'Population comparison input');
  const attributed = validateAlignmentDiversityInput({ format: 'phage-explorer-alignment-diversity', version: 1,
    name: value.name, source: value.source, alignment: value.alignment, sampling: value.sampling });
  if (!Array.isArray(value.populations) || value.populations.length !== 2) throw new Error('Declare exactly two sampled populations.');
  const populations = value.populations.map(population => {
    if (!object(population)) throw new Error('Each population requires an ID, sampling description and exact sample IDs.');
    keys(population, ['id', 'description', 'samples'], 'Population');
    if (!identifier(population.id) || typeof population.description !== 'string' || !population.description.trim()
      || population.description.length > 2000 || /[\u0000-\u001f\u007f-\u009f]/.test(population.description)) throw new Error('Population IDs must be bounded identifiers; provide a nonempty plain-text sampling description of at most 2000 characters.');
    if (!Array.isArray(population.samples) || population.samples.length < 2 || population.samples.length > POPULATION_DIFFERENTIATION_LIMITS.samples - 2
      || population.samples.some(id => !identifier(id))) throw new Error('Each population requires at least two explicitly assigned haploid sample IDs.');
    return { id: population.id, description: population.description.trim(), samples: [...population.samples] as string[] };
  }) as [SampledPopulation, SampledPopulation];
  if (populations[0].id === populations[1].id) throw new Error('The two population IDs must be distinct.');
  const input: PopulationDifferentiationInput = { ...attributed, format: 'phage-explorer-population-differentiation', populations };
  bounded(JSON.stringify(input), POPULATION_DIFFERENTIATION_LIMITS.inputBytes, 'Exact alignment, assignments and metadata');
  assignedTaxa(input, parseAlignedDNA(input.alignment.fasta, 2));
  return input;
}
export function resolvePopulationDifferentiationOptions(value: unknown, columns: number): PopulationDifferentiationOptions {
  if (value !== undefined && (!object(value) || value.multiallelic !== undefined && value.multiallelic !== 'exclude')) {
    throw new Error('Population differentiation requires whole-column exclusion of complete multiallelic sites.');
  }
  const result = resolveAlignmentDiversityOptions({ multiallelic: 'exclude', ...value as Record<string, unknown> | undefined }, columns);
  return { ...result, multiallelic: 'exclude' };
}
function windowCount(options: PopulationDifferentiationOptions): number {
  return Math.max(1, Math.ceil((options.end - options.start - options.windowColumns) / options.stepColumns) + 1);
}
interface Counts { retained: number; missing: number; multiallelic: number; biallelic: number; withinA: number; withinB: number; between: number }
const empty = (): Counts => ({ retained: 0, missing: 0, multiallelic: 0, biallelic: 0, withinA: 0, withinB: 0, between: 0 });
function subtract(right: Counts, left: Counts): Counts {
  return { retained: right.retained - left.retained, missing: right.missing - left.missing, multiallelic: right.multiallelic - left.multiallelic,
    biallelic: right.biallelic - left.biallelic, withinA: right.withinA - left.withinA, withinB: right.withinB - left.withinB, between: right.between - left.between };
}
const BASES = 'ACGT';
function alleles(taxa: AlignedTaxon[], column: number): number[] {
  const counts = [0, 0, 0, 0, 0];
  for (const taxon of taxa) { const index = BASES.indexOf(taxon.sequence[column]); counts[index < 0 ? 4 : index]++; }
  return counts;
}
function site(a: number[], b: number[], nA: number, nB: number): { state: 'R' | 'M' | 'X'; count: Counts } {
  const count = empty();
  if (a[4] || b[4]) { count.missing = 1; return { state: 'M', count }; }
  const distinct = a.slice(0, 4).filter((value, i) => value + b[i] > 0).length;
  if (distinct > 2) { count.multiallelic = 1; return { state: 'X', count }; }
  count.retained = 1; count.biallelic = Number(distinct === 2);
  count.withinA = (nA * nA - a.reduce((sum, value) => sum + value * value, 0)) / 2;
  count.withinB = (nB * nB - b.reduce((sum, value) => sum + value * value, 0)) / 2;
  count.between = nA * nB - a.reduce((sum, value, i) => sum + value * b[i], 0);
  return { state: 'R', count };
}
function interval(start: number, end: number, count: Counts, nA: number, nB: number): PopulationDifferentiationInterval {
  const pairsA = nA * (nA - 1) / 2, pairsB = nB * (nB - 1) / 2, cross = nA * nB;
  const withinA = count.retained ? count.withinA / pairsA : null;
  const withinB = count.retained ? count.withinB / pairsB : null;
  const between = count.retained ? count.between / (nA * nB) : null;
  // Form the contrast with exact integer pair totals before dividing. Under
  // 64 total samples and 500000 columns, these products stay below 2^53.
  // This preserves a zero/small contrast between large pooled diversities.
  const scaledNumerator = 2 * count.between * pairsA * pairsB - cross * (count.withinA * pairsB + count.withinB * pairsA);
  const numerator = between === null ? null : scaledNumerator / (2 * cross * pairsA * pairsB);
  const status: PopulationFstStatus = !count.retained ? 'no-retained-sites' : !count.between ? 'zero-between-diversity' : 'available';
  return { start, end, selectedColumns: end - start, completeColumns: end - start - count.missing,
    retainedColumns: count.retained, missingColumns: count.missing, excludedMultiallelicColumns: count.multiallelic,
    monomorphicSites: count.retained - count.biallelic, biallelicSites: count.biallelic,
    withinDifferenceSums: [count.withinA, count.withinB], betweenDifferenceSum: count.between,
    withinMeanDifferences: [withinA, withinB], nucleotideDiversity: [withinA === null ? null : withinA / count.retained, withinB === null ? null : withinB / count.retained],
    betweenMeanDifferences: between, dxy: between === null ? null : between / count.retained,
    fst: { value: status === 'available' ? scaledNumerator / (2 * count.between * pairsA * pairsB) : null, status, numerator, denominator: between } };
}
export function analyzePopulationDifferentiation(raw: unknown, settings?: unknown, signal?: AbortSignal): { input: PopulationDifferentiationInput; result: PopulationDifferentiationResult } {
  signal?.throwIfAborted();
  const input = validatePopulationDifferentiationInput(raw), taxa = parseAlignedDNA(input.alignment.fasta, 2);
  const groups = assignedTaxa(input, taxa), nA = groups[0].length, nB = groups[1].length, columns = taxa[0].sequence.length;
  const options = resolvePopulationDifferentiationOptions(settings, columns);
  const ranges = Array.from({ length: windowCount(options) }, (_, index) => {
    const start = options.start + index * options.stepColumns; return { start, end: Math.min(options.end, start + options.windowColumns) };
  });
  const work = (options.end - options.start) * (taxa.length + 16) + ranges.length * 16;
  if (work > POPULATION_DIFFERENTIATION_LIMITS.operations) throw new Error('Population comparison exceeds its computation budget; select a shorter original interval.');
  const boundaries = new Set([options.start, options.end, ...ranges.flatMap(range => [range.start, range.end])]);
  const snapshots = new Map<number, Counts>([[options.start, empty()]]), cumulative = empty(), states: string[] = [];
  for (let column = options.start; column < options.end; column++) {
    if ((column - options.start) % 2048 === 0) signal?.throwIfAborted();
    const found = site(alleles(groups[0], column), alleles(groups[1], column), nA, nB); states.push(found.state);
    for (const key of Object.keys(cumulative) as Array<keyof Counts>) cumulative[key] += found.count[key];
    if (boundaries.has(column + 1)) snapshots.set(column + 1, { ...cumulative });
  }
  signal?.throwIfAborted();
  const warnings = [
    'Exactly two populations are supplied by the user. Every FASTA row is one sampled haploid genome assigned once; identical haplotypes remain separate observations. Sampling, population membership and alignment homology are declarations, not inferred or independently verified.',
    'All statistics share complete-column deletion across both populations and exclusion of every complete column with more than two observed alleles. Invariant complete columns remain in per-site denominators. Ambiguity, gaps and missing calls never become invariant observations; alleles are not collapsed into artificial biallelic states.',
    'Within-population mean differences use unequal unordered pairs divided by n(n-1)/2, including the finite-sample correction. Between-population mean differences use unequal cross-population pairs divided by nA*nB. Each population contributes equally to mean within diversity, regardless of sample-size imbalance.',
    'Hudson F_ST pools the between-minus-mean-within numerator and between denominator across retained sites before division. Finite negative estimates are retained, not clipped; zero between diversity is unavailable, not zero differentiation. No site or window ratios are averaged.',
    'Dxy and within-population nucleotide diversity divide mean differences by the same retained original columns. They describe the selected mono/biallelic complete-case subset; missingness, alignment errors, multiallelic filtering, sampling and ascertainment can bias population interpretation.',
    'No confidence interval, calibrated p-value, migration rate, divergence date, ancestry assignment, selection label or demographic history is inferred. Linked sites and overlapping windows are not independent replicates. A sampling scheme and appropriate resampling design are required for uncertainty assessment.',
    'Windows use zero-based half-open original alignment coordinates internally, with regular starts until the first window reaches the selected end; the last window may be truncated. The whole interval pools original columns exactly once. Coordinates are alignment columns, not annotated genomic positions.',
  ];
  return { input, result: { options, alignmentColumns: columns,
    populations: input.populations.map((population, i) => ({ id: population.id, samples: [...population.samples], sampleSize: groups[i].length })) as PopulationDifferentiationResult['populations'],
    withinComparisonsPerSite: [nA * (nA - 1) / 2, nB * (nB - 1) / 2], betweenComparisonsPerSite: nA * nB,
    columnStates: states.join(''), overall: interval(options.start, options.end, cumulative, nA, nB),
    windows: ranges.map(range => interval(range.start, range.end, subtract(snapshots.get(range.end)!, snapshots.get(range.start)!), nA, nB)),
    uncertainty: 'not-estimated', warnings } };
}
function populationRecord(input: PopulationDifferentiationInput, result: PopulationDifferentiationResult): Promise<AnalysisRecord> {
  const context = { label: 'Two-population haploid diversity, Dxy and Hudson F_ST', value: analysisJson(result), units: 'records' as const,
    coverage: { available: result.overall.retainedColumns, total: result.options.end - result.options.start, unit: 'bases' as const }, limitations: result.warnings };
  return createAnalysisRecord({ method: POPULATION_DIFFERENTIATION_METHOD,
    inputs: [{ id: 'alignment', accession: null, source: input.source.kind,
      description: 'Exact haploid alignment, two population assignments, sampling provenance and explicit homology declaration.', data: analysisJson(input) }],
    parameters: { ...result.options }, seed: null, references: REFERENCES,
    fields: { differentiation: input.source.kind === 'demo' ? { ...context, kind: 'demo', assumptions: ['Synthetic explicitly assigned haploid sequence samples under the recorded site policy.'] }
      : { ...context, kind: 'sequence-score' } } });
}
export async function createPopulationDifferentiationExperiment(raw: unknown, settings?: unknown, signal?: AbortSignal): Promise<PopulationDifferentiationExperiment> {
  const { input, result } = analyzePopulationDifferentiation(raw, settings, signal), record = await populationRecord(input, result);
  signal?.throwIfAborted(); return { input, options: result.options, result, record };
}
export async function replayPopulationDifferentiationExperiment(content: string, signal?: AbortSignal): Promise<PopulationDifferentiationExperiment> {
  bounded(content, POPULATION_DIFFERENTIATION_LIMITS.recordBytes, 'Saved population comparison'); signal?.throwIfAborted();
  const saved = await parseAnalysisRecord(content.replace(/^\uFEFF/, ''), { methodId: POPULATION_DIFFERENTIATION_METHOD.id, methodVersion: POPULATION_DIFFERENTIATION_METHOD.version });
  if (saved.inputs.length !== 1 || saved.inputs[0].id !== 'alignment' || saved.seed !== null) throw new Error('Unsupported population comparison input or seed.');
  const fresh = await createPopulationDifferentiationExperiment(saved.inputs[0].data, saved.parameters, signal);
  if (serializeAnalysisRecord(fresh.record) !== serializeAnalysisRecord(saved)) throw new Error('Fresh population comparison differs from saved assignments, counts, statistics, provenance or method contract.');
  return fresh;
}
/** Binds worker display objects to their complete hashed source and result.
 * Saved-record replay independently recomputes the scientific calculation. */
export async function validatePopulationDifferentiationExperiment(value: PopulationDifferentiationExperiment): Promise<PopulationDifferentiationExperiment> {
  if (!value || !value.record || !value.result) throw new Error('Missing population comparison worker result.');
  const input = validatePopulationDifferentiationInput(value.input), taxa = parseAlignedDNA(input.alignment.fasta, 2);
  const options = resolvePopulationDifferentiationOptions(value.options, taxa[0].sequence.length);
  const same = (a: unknown, b: unknown) => JSON.stringify(analysisJson(a)) === JSON.stringify(analysisJson(b));
  const record = await parseAnalysisRecord(serializeAnalysisRecord(value.record), { methodId: POPULATION_DIFFERENTIATION_METHOD.id, methodVersion: POPULATION_DIFFERENTIATION_METHOD.version });
  if (record.inputs.length !== 1 || record.inputs[0].id !== 'alignment' || record.seed !== null || !same(record.inputs[0].data, input)
    || !same(record.parameters, options) || !same(record.references, REFERENCES) || Object.keys(record.fields).join('|') !== 'differentiation'
    || !same(record.fields.differentiation.value, value.result) || !same(value.result.options, options)
    || !same(value.result.populations, input.populations.map(population => ({ id: population.id, samples: population.samples, sampleSize: population.samples.length })))
    || value.result.alignmentColumns !== taxa[0].sequence.length || value.result.columnStates.length !== options.end - options.start
    || /[^RMX]/.test(value.result.columnStates) || value.result.windows.length !== windowCount(options) || value.result.uncertainty !== 'not-estimated') {
    throw new Error('Population comparison worker returned inconsistent source, assignments, options or result evidence.');
  }
  if (serializeAnalysisRecord(await populationRecord(input, value.result)) !== serializeAnalysisRecord(record)) throw new Error('Population comparison worker changed the method, source classification or evidence contract.');
  return { input, options, result: value.result, record };
}
const number = (value: number | null): string => value === null ? '' : String(value);
function metadata(experiment: PopulationDifferentiationExperiment): string {
  return `# method\t${experiment.record.method.id}\n# method_version\t${experiment.record.method.version}\n# result_id\t${experiment.record.resultId}\n# alignment_input_sha256\t${experiment.record.inputs[0].sha256}\n# coordinate_system\t1-based original alignment; both endpoints included\n# population_a\t${experiment.result.populations[0].id}\n# population_b\t${experiment.result.populations[1].id}\n# sample_size_a\t${experiment.result.populations[0].sampleSize}\n# sample_size_b\t${experiment.result.populations[1].sampleSize}\n# sampling_unit\thaploid-genomes\n# multiallelic_policy\texclude-whole-column\n# missing_policy\tcomplete-column\n# uncertainty\tnot-estimated\n# missing_numeric\tempty\n`
    + experiment.result.warnings.map(warning => '# limitation_json\t' + JSON.stringify(warning) + '\n').join('');
}
export function exportPopulationDifferentiationTsv(experiment: PopulationDifferentiationExperiment): string {
  const intervals = [{ scope: 'whole', index: 0, row: experiment.result.overall }, ...experiment.result.windows.map((row, i) => ({ scope: 'window', index: i + 1, row }))];
  return metadata(experiment) + ['scope\twindow\tstart_column\tend_column\tselected_columns\tcomplete_columns\tretained_columns\tmissing_columns\texcluded_multiallelic_columns\tmonomorphic_sites\tbiallelic_sites\twithin_pair_differences_a\twithin_pair_differences_b\tbetween_pair_differences\twithin_mean_differences_a\twithin_mean_differences_b\tbetween_mean_differences\tpi_a_per_site\tpi_b_per_site\tdxy_per_site\thudson_numerator\thudson_denominator\thudson_fst\tfst_status',
    ...intervals.map(({ scope, index, row }) => [scope, index, row.start + 1, row.end, row.selectedColumns, row.completeColumns,
      row.retainedColumns, row.missingColumns, row.excludedMultiallelicColumns, row.monomorphicSites, row.biallelicSites,
      ...row.withinDifferenceSums, row.betweenDifferenceSum, ...row.withinMeanDifferences.map(number), number(row.betweenMeanDifferences),
      ...row.nucleotideDiversity.map(number), number(row.dxy), number(row.fst.numerator), number(row.fst.denominator), number(row.fst.value), row.fst.status].join('\t'))].join('\n') + '\n';
}
export function exportPopulationDifferentiationSitesTsv(experiment: PopulationDifferentiationExperiment): string {
  const groups = assignedTaxa(experiment.input, parseAlignedDNA(experiment.input.alignment.fasta, 2)), { options } = experiment;
  const labels = { R: 'retained', M: 'excluded-missing', X: 'excluded-multiallelic' };
  const lines = ['alignment_column\tstatus\tA_a\tC_a\tG_a\tT_a\tnon_ACGT_a\tA_b\tC_b\tG_b\tT_b\tnon_ACGT_b\twithin_pair_differences_a\twithin_pair_differences_b\tbetween_pair_differences\tpi_a\tpi_b\tdxy\thudson_numerator\thudson_denominator'];
  for (let column = options.start; column < options.end; column++) {
    const a = alleles(groups[0], column), b = alleles(groups[1], column), found = site(a, b, groups[0].length, groups[1].length);
    const row = interval(column, column + 1, found.count, groups[0].length, groups[1].length), retained = found.state === 'R';
    lines.push([column + 1, labels[found.state], ...a, ...b,
      ...row.withinDifferenceSums.map(value => retained ? value : ''), retained ? row.betweenDifferenceSum : '',
      ...row.nucleotideDiversity.map(number), number(row.dxy), number(row.fst.numerator), number(row.fst.denominator)].join('\t'));
  }
  return metadata(experiment) + lines.join('\n') + '\n';
}
export function exportPopulationAssignmentsTsv(experiment: PopulationDifferentiationExperiment): string {
  return metadata(experiment) + 'sample_id\tpopulation_id\n' + experiment.input.populations.flatMap(population =>
    population.samples.map(id => `${id}\t${population.id}\n`)).join('');
}
