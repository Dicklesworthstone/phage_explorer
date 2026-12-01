/** Exact observed four-gamete evidence in a user-declared homologous DNA alignment.
 * Hudson & Kaplan (1985), Genetics 111:147–164, https://doi.org/10.1093/genetics/111.1.147
 * https://pmc.ncbi.nlm.nih.gov/articles/PMC1202594/
 * All four haplotypes at two biallelic sites are incompatible with a single tree
 * under the infinite-sites assumption. Recurrent mutation or alignment/sequence
 * errors are alternatives to recombination. Pair counts are NOT independent
 * events. The opt-in Hudson–Kaplan R_m calculation is a conditional lower bound
 * from disjoint incompatible intervals, not a breakpoint call or p-value.
 */
import { parseAlignedDNA, PHYLOGENY_LIMITS, type AlignedTaxon } from './aligned-phylogeny';
import {
  analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord,
  type AnalysisRecord,
} from '../analysis-result';

export const COMPATIBILITY_METHOD = {
  id: 'aligned-dna-site-compatibility', version: '1',
  implementation: 'complete-column ACGT deletion; biallelic non-singleton columns; exhaustive four-haplotype counts; original alignment coordinates',
} as const;
export const COMPATIBILITY_RECOMBINATION_METHOD = {
  id: COMPATIBILITY_METHOD.id, version: '2',
  implementation: COMPATIBILITY_METHOD.implementation + '; Hudson–Kaplan R_m maximum disjoint open incompatible-site intervals; earliest right endpoint then earliest left endpoint; conditional infinite-sites lower bound',
} as const;
export function compatibilityMethod(options?: Pick<CompatibilityOptions, 'minimumRecombination'>): typeof COMPATIBILITY_METHOD | typeof COMPATIBILITY_RECOMBINATION_METHOD {
  return options?.minimumRecombination === true ? COMPATIBILITY_RECOMBINATION_METHOD : COMPATIBILITY_METHOD;
}
export const COMPATIBILITY_LIMITS = {
  inputBytes: 2 * 1024 * 1024, recordBytes: 10 * 1024 * 1024,
  taxa: PHYLOGENY_LIMITS.taxa, columns: PHYLOGENY_LIMITS.sites, eligibleSites: 256,
} as const;
export interface CompatibilityInput {
  format: 'phage-explorer-alignment-compatibility'; version: 1; name: string;
  source: { kind: 'local' | 'external' | 'demo'; reference: string; version: string; license: string | null };
  alignment: { fasta: string; homologous: true; method: string; reference: string };
}
/** Zero-based, half-open ORIGINAL alignment interval; never filtered-site coordinates. */
export interface CompatibilityOptions { start: number; end: number; minimumRecombination?: true }
/** Whole-alignment opt-in can be resolved in the worker without parsing FASTA in the UI. */
export type CompatibilityRequestOptions = CompatibilityOptions | { minimumRecombination: true };
export interface CompatibilitySite {
  column: number; alleles: [string, string]; counts: [number, number];
  /** One 0/1 allele code per taxon in result.taxa order; retains exact witnesses. */
  assignments: string;
}
/** [left eligible-site index, right index, n00, n01, n10, n11].
 * Allele labels live in sites[index].alleles. Each taxon contributes exactly once.
 */
export type CompatibilityPair = [number, number, number, number, number, number];
export type CompatibilityExclusion = 'missing' | 'monomorphic' | 'multiallelic' | 'singleton';
export interface CompatibilityRecombinationWitness {
  leftSite: number; rightSite: number;
  /** Zero-based ORIGINAL alignment columns. The open interval between these
   * sites requires a cut under the model; neither endpoint is an inferred cut. */
  leftColumn: number; rightColumn: number;
}
export interface CompatibilityMinimumRecombination {
  method: 'hudson-kaplan-rm';
  status: 'available' | 'insufficient-sites';
  lowerBound: number | null;
  witnesses: CompatibilityRecombinationWitness[];
  assumptions: string[];
  limitations: string[];
}
export interface CompatibilityResult {
  options: CompatibilityOptions;
  taxa: string[];
  alignmentColumns: number;
  sites: CompatibilitySite[];
  excluded: Record<CompatibilityExclusion, number[]>;
  pairs: CompatibilityPair[];
  coverage: { selectedColumns: number; completeColumns: number; eligibleColumns: number; comparedPairs: number; incompatiblePairs: number };
  status: 'insufficient-sites' | 'no-incompatibility-observed' | 'incompatibility-observed';
  warnings: string[];
  minimumRecombination?: CompatibilityMinimumRecombination;
}
export interface CompatibilityExperiment {
  input: CompatibilityInput; options: CompatibilityOptions; result: CompatibilityResult; record: AnalysisRecord;
}
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function keys(value: Record<string, unknown>, expected: string[], label: string): void {
  if (Object.keys(value).length !== expected.length || Object.keys(value).some(key => !expected.includes(key))) {
    throw new Error(label + ' has missing or unsupported fields.');
  }
}
function text(value: unknown, label: string, maximum = 2000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum || /[\u0000-\u001f\u007f-\u009f]/.test(value)) {
    throw new Error(label + ' requires nonempty plain text, at most ' + maximum + ' characters.');
  }
  return value.trim();
}
export function validateCompatibilityInput(value: unknown): CompatibilityInput {
  if (!object(value) || value.format !== 'phage-explorer-alignment-compatibility' || value.version !== 1) {
    throw new Error('Unsupported aligned-site compatibility input format/version.');
  }
  keys(value, ['format', 'version', 'name', 'source', 'alignment'], 'Compatibility input');
  if (!object(value.source) || !object(value.alignment)) throw new Error('Explicit source and alignment declarations are required.');
  keys(value.source, ['kind', 'reference', 'version', 'license'], 'Alignment source');
  keys(value.alignment, ['fasta', 'homologous', 'method', 'reference'], 'Alignment declaration');
  if (value.source.kind !== 'local' && value.source.kind !== 'external' && value.source.kind !== 'demo') {
    throw new Error('Source kind must be local, external or demo; provenance remains user-supplied.');
  }
  if (value.alignment.homologous !== true) throw new Error('Explicitly declare that the supplied columns are intended to be homologous. No alignment is inferred here.');
  if (typeof value.alignment.fasta !== 'string' || value.alignment.fasta.length > COMPATIBILITY_LIMITS.inputBytes) {
    throw new Error('Aligned FASTA exceeds the 2 MiB input limit.');
  }
  const input: CompatibilityInput = {
    format: 'phage-explorer-alignment-compatibility', version: 1,
    name: text(value.name, 'Experiment name', 200),
    source: { kind: value.source.kind, reference: text(value.source.reference, 'Source reference or provenance'),
      version: text(value.source.version, 'Source version', 200), license: value.source.license === null ? null : text(value.source.license, 'Source license or permissions') },
    alignment: { fasta: value.alignment.fasta, homologous: true, method: text(value.alignment.method, 'Alignment method'),
      reference: text(value.alignment.reference, 'Alignment evidence or explicit hypothesis') },
  };
  if (new TextEncoder().encode(JSON.stringify(input)).length > COMPATIBILITY_LIMITS.inputBytes) {
    throw new Error('Exact alignment and metadata exceed the 2 MiB input limit.');
  }
  return input;
}
export function resolveCompatibilityOptions(value: unknown, columns: number): CompatibilityOptions {
  if (value === undefined) return { start: 0, end: columns };
  if (!object(value)) throw new Error('An explicit alignment interval is required.');
  const bound = Object.hasOwn(value, 'minimumRecombination');
  if (bound && value.minimumRecombination !== true) throw new Error('minimumRecombination must be explicitly true or omitted.');
  const whole = bound && !Object.hasOwn(value, 'start') && !Object.hasOwn(value, 'end');
  keys(value, [...(whole ? [] : ['start', 'end']), ...(bound ? ['minimumRecombination'] : [])], 'Compatibility options');
  const start = whole ? 0 : value.start, end = whole ? columns : value.end;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)
      || Number(start) < 0 || Number(start) >= Number(end) || Number(end) > columns) {
    throw new Error('Alignment interval must be nonempty, zero-based and half-open within the original alignment.');
  }
  return { start: Number(start), end: Number(end), ...(bound ? { minimumRecombination: true as const } : {}) };
}
const bases = ['A', 'C', 'G', 'T'] as const;
function columnCounts(taxa: AlignedTaxon[], column: number): [number, number, number, number, number] {
  const counts: [number, number, number, number, number] = [0, 0, 0, 0, 0];
  for (const taxon of taxa) {
    const index = bases.indexOf(taxon.sequence[column] as typeof bases[number]);
    counts[index === -1 ? 4 : index]++;
  }
  return counts;
}
function exclusion(counts: ReturnType<typeof columnCounts>): CompatibilityExclusion | null {
  if (counts[4] > 0) return 'missing';
  const present = counts.slice(0, 4).filter(count => count > 0);
  if (present.length === 1) return 'monomorphic';
  if (present.length > 2) return 'multiallelic';
  if (present.some(count => count < 2)) return 'singleton';
  return null;
}
function prepare(raw: unknown, rawOptions?: unknown): { input: CompatibilityInput; taxa: AlignedTaxon[]; options: CompatibilityOptions } {
  const input = validateCompatibilityInput(raw), taxa = parseAlignedDNA(input.alignment.fasta);
  if (taxa.length < 4) throw new Error('Four-gamete evidence requires at least four aligned taxa.');
  return { input, taxa, options: resolveCompatibilityOptions(rawOptions, taxa[0].sequence.length) };
}
function evaluate(taxa: AlignedTaxon[], options: CompatibilityOptions): CompatibilityResult {
  const sites: CompatibilitySite[] = [], excluded: CompatibilityResult['excluded'] = { missing: [], monomorphic: [], multiallelic: [], singleton: [] };
  for (let column = options.start; column < options.end; column++) {
    const counts = columnCounts(taxa, column), reason = exclusion(counts);
    if (reason) { excluded[reason].push(column); continue; }
    if (sites.length === COMPATIBILITY_LIMITS.eligibleSites) {
      throw new Error('Selected interval exceeds 256 eligible columns. Choose a narrower alignment interval; no sites or pairs are sampled or silently omitted.');
    }
    const alleles = bases.filter((_, index) => counts[index] > 0) as [string, string];
    sites.push({ column, alleles, counts: alleles.map(allele => counts[bases.indexOf(allele as typeof bases[number])]) as [number, number],
      assignments: taxa.map(taxon => taxon.sequence[column] === alleles[0] ? '0' : '1').join('') });
  }
  const pairs: CompatibilityPair[] = []; let incompatiblePairs = 0;
  for (let left = 0; left < sites.length; left++) {
    for (let right = left + 1; right < sites.length; right++) {
      const pair: CompatibilityPair = [left, right, 0, 0, 0, 0];
      for (let taxon = 0; taxon < taxa.length; taxon++) {
        const code = (sites[left].assignments.charCodeAt(taxon) - 48) * 2 + sites[right].assignments.charCodeAt(taxon) - 48;
        pair[2 + code]++;
      }
      if (isIncompatiblePair(pair)) incompatiblePairs++;
      pairs.push(pair);
    }
  }
  const selectedColumns = options.end - options.start;
  return { options, taxa: taxa.map(taxon => taxon.id), alignmentColumns: taxa[0].sequence.length, sites, excluded, pairs,
    coverage: { selectedColumns, completeColumns: selectedColumns - excluded.missing.length, eligibleColumns: sites.length,
      comparedPairs: pairs.length, incompatiblePairs },
    status: sites.length < 2 ? 'insufficient-sites' : incompatiblePairs ? 'incompatibility-observed' : 'no-incompatibility-observed',
    warnings: [
      'Columns are declared homologous by the supplier; this workflow does not align sequences or validate their homology.',
      'A gap, ambiguity symbol or missing call in any taxon excludes that entire column. Only biallelic columns with each allele observed at least twice are compared.',
      'Four observed haplotypes are incompatible with a single tree under the infinite-sites assumption. Recurrent mutation and sequence or alignment errors are alternatives to recombination.',
      'Incompatible pairs are dependent observations, not recombination-event counts, donors, transfer times, breakpoint calls or p-values. No incompatible pairs does not establish absence of recombination.',
      'Coordinates refer to the original supplied alignment, including excluded columns; they are not mapped genomic coordinates.',
    ], ...(options.minimumRecombination ? { minimumRecombination: minimumRecombination(sites, pairs) } : {}) };
}
export function isIncompatiblePair(pair: CompatibilityPair): boolean { return pair[2] > 0 && pair[3] > 0 && pair[4] > 0 && pair[5] > 0; }

/** Hudson–Kaplan R_m: maximize disjoint open intervals whose endpoints have
 * four observed gametes. Earliest-finish interval scheduling is optimal: its
 * first interval can replace the first interval of any maximum solution without
 * reducing the remaining choices, then repeat. Endpoints may touch because the
 * intervening cut positions are disjoint. All comparisons retain original
 * column order and spacing; no cut position is reported as inferred.
 * Primary method: Hudson & Kaplan (1985), doi:10.1093/genetics/111.1.147.
 * Definition also in Bafna & Bansal, section 2.1, author manuscript:
 * https://cseweb.ucsd.edu/~vibansal/RecBounds/LowerBounds_JCB.pdf
 */
function minimumRecombination(sites: CompatibilitySite[], pairs: CompatibilityPair[]): CompatibilityMinimumRecombination {
  const intervals = pairs.filter(isIncompatiblePair).map(pair => ({ leftSite: pair[0], rightSite: pair[1],
    leftColumn: sites[pair[0]].column, rightColumn: sites[pair[1]].column }))
    .sort((a, b) => a.rightColumn - b.rightColumn || a.leftColumn - b.leftColumn);
  const witnesses: CompatibilityRecombinationWitness[] = [];
  let previousRight = -1;
  for (const interval of intervals) {
    if (interval.leftColumn < previousRight) continue;
    witnesses.push(interval); previousRight = interval.rightColumn;
  }
  return { method: 'hudson-kaplan-rm', status: sites.length < 2 ? 'insufficient-sites' : 'available',
    lowerBound: sites.length < 2 ? null : witnesses.length, witnesses,
    assumptions: [
      'Retained columns are correctly aligned homologous sites in the declared linear order, and supplied rows are observed haplotypes with accurate base calls.',
      'Infinite-sites, no-homoplasy model: each retained site mutates at most once in the sample history. This assumption is not verified by biallelic filtering.',
      'A model recombination event has one crossover point in the linear interval. The bound counts such events; it does not count biological transfer or gene-conversion episodes with multiple junctions.',
      'The calculation uses the same complete retained columns for every pair: ACGT in every taxon, exactly two alleles, each seen at least twice.',
    ], limitations: [
      'R_m is a conditional lower bound from the largest set of disjoint four-gamete intervals, not the exact historical count or the strongest possible lower bound from all haplotype information.',
      'Each witness supports at least one required crossover somewhere strictly between its original alignment columns under the model; it does not locate a breakpoint. Touching witness endpoints are allowed.',
      'Excluded columns and sequence outside the selected interval contribute no evidence. Gaps between retained sites preserve original coordinates and do not identify unobserved crossover positions.',
      'Recurrent or back mutation, sequencing error and incorrect homology can produce the same incompatibility. No donor, direction, time, rate, p-value or circular-origin event is inferred.',
      'A zero lower bound does not establish absence of recombination. Fewer than two eligible sites is uninformative and returns no bound.',
    ] };
}
/** Validate bounded transport shape, source witnesses and count conservation.
 * The worker remains responsible for numerical calculation; fresh replay still
 * recomputes every pair instead of treating these checks as a scientific proof. */
export function validateCompatibilityExperiment(value: CompatibilityExperiment): CompatibilityExperiment {
  if (!value || typeof value !== 'object') throw new Error('Missing compatibility result.');
  const input = validateCompatibilityInput(value.input), result = value.result, record = value.record;
  const taxa = parseAlignedDNA(input.alignment.fasta);
  const same = (left: unknown, right: unknown) => JSON.stringify(analysisJson(left)) === JSON.stringify(analysisJson(right));
  if (taxa.length < 4 || !result || result.alignmentColumns !== taxa[0].sequence.length
      || !same(result.taxa, taxa.map(taxon => taxon.id))) throw new Error('Invalid alignment dimensions or taxa.');
  const options = resolveCompatibilityOptions(value.options, result.alignmentColumns);
  if (!same(options, result.options) || !Array.isArray(result.sites) || result.sites.length > COMPATIBILITY_LIMITS.eligibleSites
      || !Array.isArray(result.pairs) || !Array.isArray(result.warnings) || !result.warnings.length || result.warnings.length > 32
      || result.warnings.some(warning => typeof warning !== 'string' || !warning.trim() || warning.length > 4000)) throw new Error('Invalid compatibility result shape.');
  const seen = new Set<number>();
  const column = (position: number) => {
    if (!Number.isSafeInteger(position) || position < options.start || position >= options.end || seen.has(position)) throw new Error('Invalid or duplicated alignment coordinate.');
    seen.add(position);
  };
  for (const [index, site] of result.sites.entries()) {
    if (!site || !Array.isArray(site.alleles) || site.alleles.length !== 2 || site.alleles.some(allele => typeof allele !== 'string' || !/^[ACGT]$/.test(allele))
        || site.alleles[0] >= site.alleles[1] || !Array.isArray(site.counts) || site.counts.length !== 2
        || site.counts.some(count => !Number.isSafeInteger(count) || count < 2) || site.counts[0] + site.counts[1] !== taxa.length
        || typeof site.assignments !== 'string' || site.assignments.length !== taxa.length || /[^01]/.test(site.assignments)
        || [...site.assignments].filter(allele => allele === '0').length !== site.counts[0]
        || index > 0 && result.sites[index - 1].column >= site.column) throw new Error('Invalid eligible-site evidence.');
    column(site.column);
    if (taxa.some((taxon, taxonIndex) => taxon.sequence[site.column] !== site.alleles[Number(site.assignments[taxonIndex])])) {
      throw new Error('Eligible-site assignments do not match the supplied alignment.');
    }
  }
  const selectedColumns = options.end - options.start;
  for (const reason of ['missing', 'monomorphic', 'multiallelic', 'singleton'] as const) {
    const excluded = result.excluded?.[reason];
    if (!Array.isArray(excluded) || excluded.length > selectedColumns) throw new Error('Missing or excessive exclusion coverage.');
    for (const [index, position] of excluded.entries()) {
      if (index > 0 && excluded[index - 1] >= position) throw new Error('Unordered exclusion coordinates.');
      column(position);
      if (exclusion(columnCounts(taxa, position)) !== reason) throw new Error('Excluded column classification does not match the supplied alignment.');
    }
  }
  if (seen.size !== selectedColumns || result.pairs.length !== result.sites.length * (result.sites.length - 1) / 2) throw new Error('Incomplete site or pair coverage.');
  let pairIndex = 0, incompatible = 0;
  for (let left = 0; left < result.sites.length; left++) for (let right = left + 1; right < result.sites.length; right++) {
    const pair = result.pairs[pairIndex++];
    if (!Array.isArray(pair) || pair.length !== 6 || pair[0] !== left || pair[1] !== right
        || pair.slice(2).some(count => !Number.isSafeInteger(count) || count < 0)
        || pair.slice(2).reduce((sum, count) => sum + count, 0) !== taxa.length
        || pair[2] + pair[3] !== result.sites[left].counts[0] || pair[4] + pair[5] !== result.sites[left].counts[1]
        || pair[2] + pair[4] !== result.sites[right].counts[0] || pair[3] + pair[5] !== result.sites[right].counts[1]) throw new Error('Invalid pair haplotypes.');
    if (isIncompatiblePair(pair)) incompatible++;
  }
  if (!same(result.coverage, { selectedColumns, completeColumns: selectedColumns - result.excluded.missing.length,
    eligibleColumns: result.sites.length, comparedPairs: result.pairs.length, incompatiblePairs: incompatible })
      || result.status !== (result.sites.length < 2 ? 'insufficient-sites' : incompatible ? 'incompatibility-observed' : 'no-incompatibility-observed')) throw new Error('Inconsistent compatibility summary.');
  if (options.minimumRecombination ? !same(result.minimumRecombination, minimumRecombination(result.sites, result.pairs))
    : Object.hasOwn(result, 'minimumRecombination')) throw new Error('Inconsistent conditional minimum-recombination bound or interval witnesses.');
  serializeAnalysisRecord(record);
  if (!same(record.method, compatibilityMethod(options)) || record.seed !== null || record.inputs.length !== 1 || record.inputs[0].id !== 'alignment'
      || record.inputs[0].source !== input.source.kind || !same(record.inputs[0].data, input) || !same(record.parameters, options)
      || Object.keys(record.fields).length !== 1 || !same(record.fields.compatibility?.value, result)
      || record.fields.compatibility.kind !== (input.source.kind === 'demo' ? 'demo' : 'sequence-score')) throw new Error('Unbound compatibility result.');
  return value;
}
export function analyzeAlignmentCompatibility(raw: unknown, options?: unknown): CompatibilityResult {
  const prepared = prepare(raw, options); return evaluate(prepared.taxa, prepared.options);
}
export async function createCompatibilityExperiment(raw: unknown, rawOptions?: unknown): Promise<CompatibilityExperiment> {
  const { input, taxa, options } = prepare(raw, rawOptions), result = evaluate(taxa, options);
  const context = { label: options.minimumRecombination ? 'Observed four-gamete evidence and conditional Hudson–Kaplan R_m lower bound'
    : 'Observed aligned-site haplotypes and four-gamete incompatibility', units: 'records' as const,
    value: analysisJson(result), coverage: { available: result.sites.length, total: result.coverage.selectedColumns, unit: 'bases' as const }, limitations: result.warnings };
  const record = await createAnalysisRecord({ method: compatibilityMethod(options),
    inputs: [{ id: 'alignment', accession: null, source: input.source.kind, description: 'Exact supplied aligned FASTA, provenance and explicit homology declaration.', data: analysisJson(input) }],
    parameters: { ...options }, seed: null,
    references: [{ id: 'doi:10.1093/genetics/111.1.147', version: '1985', description: options.minimumRecombination
      ? 'Hudson and Kaplan: R_m conditional lower bound from the maximum number of disjoint four-gamete intervals under an infinite-sites, single-crossover model; not an exact historical count or breakpoint estimate.'
      : 'Hudson and Kaplan: four-gamete incompatibility under the infinite-sites model. No recombination-event estimate is produced here.' }],
    fields: { compatibility: input.source.kind === 'demo'
      ? { ...context, kind: 'demo', assumptions: ['Synthetic aligned sequences explicitly supplied as a demonstration.'] }
      : { ...context, kind: 'sequence-score' } },
  });
  return { input, options, result, record };
}
export async function replayCompatibilityExperiment(content: string): Promise<CompatibilityExperiment> {
  if (typeof content !== 'string' || content.length > COMPATIBILITY_LIMITS.recordBytes
      || new TextEncoder().encode(content).length > COMPATIBILITY_LIMITS.recordBytes) throw new Error('Saved compatibility experiment exceeds the 10 MiB limit.');
  const saved = await parseAnalysisRecord(content.replace(/^\uFEFF/, ''), { methodId: COMPATIBILITY_METHOD.id });
  if (![COMPATIBILITY_METHOD.version, COMPATIBILITY_RECOMBINATION_METHOD.version].includes(saved.method.version as '1' | '2')
    || saved.inputs.length !== 1 || saved.inputs[0].id !== 'alignment' || saved.seed !== null) throw new Error('Unsupported compatibility record method, input or seed.');
  const experiment = await createCompatibilityExperiment(saved.inputs[0].data, saved.parameters);
  if (serializeAnalysisRecord(experiment.record) !== serializeAnalysisRecord(saved)) {
    throw new Error('Fresh aligned-site calculation differs from the saved output, provenance or method contract.');
  }
  return experiment;
}
export function compatibilityPairWitnesses(result: CompatibilityResult, pair: CompatibilityPair): Array<{ haplotype: string; taxa: string[]; count: number }> {
  const left = result.sites[pair[0]], right = result.sites[pair[1]];
  return [0, 1, 2, 3].map(code => {
    const a = Math.floor(code / 2), b = code % 2;
    return { haplotype: left.alleles[a] + right.alleles[b], count: pair[code + 2],
      taxa: result.taxa.filter((_, index) => left.assignments[index] === String(a) && right.assignments[index] === String(b)) };
  });
}
function tsv(value: string | number): string {
  const raw = String(value).replace(/[\t\r\n]/g, ' ');
  return /^[=+@-]/.test(raw) ? "'" + raw : raw;
}
export function exportCompatibilityPairsTsv(experiment: CompatibilityExperiment): string {
  const { result, record } = experiment;
  return ['# aligned-dna-site-compatibility v' + record.method.version + '; result_id=' + record.resultId,
    '# Counts are observed taxa, not events. Columns are 1-based original alignment positions.',
    'left_column\tright_column\tleft_allele0\tleft_allele1\tright_allele0\tright_allele1\tn00\tn01\tn10\tn11\tfour_gametes',
    ...result.pairs.map(pair => [result.sites[pair[0]].column + 1, result.sites[pair[1]].column + 1,
      ...result.sites[pair[0]].alleles, ...result.sites[pair[1]].alleles, ...pair.slice(2), isIncompatiblePair(pair) ? 'yes' : 'no'].map(tsv).join('\t'))].join('\n') + '\n';
}
export function exportCompatibilitySitesTsv(experiment: CompatibilityExperiment): string {
  const taxa = parseAlignedDNA(experiment.input.alignment.fasta), { start, end } = experiment.options;
  const lines = ['# aligned-dna-site-compatibility v' + experiment.record.method.version + '; result_id=' + experiment.record.resultId,
    '# One row per selected ORIGINAL alignment column; complete-column deletion precedes all other classifications.',
    'alignment_column\tstatus\tA\tC\tG\tT\tnon_ACGT'];
  for (let column = start; column < end; column++) {
    const counts = columnCounts(taxa, column);
    lines.push([column + 1, exclusion(counts) ?? 'eligible', ...counts].map(tsv).join('\t'));
  }
  return lines.join('\n') + '\n';
}

export function exportCompatibilityRecombinationTsv(experiment: CompatibilityExperiment): string {
  const bound = experiment.result.minimumRecombination;
  if (!bound || !experiment.options.minimumRecombination) throw new Error('Recombination interval export requires the opt-in conditional minimum-recombination calculation.');
  return ['# aligned-dna-site-compatibility v' + experiment.record.method.version + '; result_id=' + experiment.record.resultId,
    '# Hudson–Kaplan R_m; status=' + bound.status + '; lower_bound=' + (bound.lowerBound === null ? 'unavailable' : bound.lowerBound),
    '# Witness endpoints are 1-based ORIGINAL alignment columns; the open intervals between them are disjoint. They are not inferred breakpoint positions.',
    ...bound.assumptions.map(value => '# assumption: ' + value), ...bound.limitations.map(value => '# limitation: ' + value),
    'witness\tleft_column\tright_column\tleft_allele0\tleft_allele1\tright_allele0\tright_allele1\tn00\tn01\tn10\tn11',
    ...bound.witnesses.map((witness, index) => {
      const pair = experiment.result.pairs.find(value => value[0] === witness.leftSite && value[1] === witness.rightSite)!;
      return [index + 1, witness.leftColumn + 1, witness.rightColumn + 1,
        ...experiment.result.sites[witness.leftSite].alleles, ...experiment.result.sites[witness.rightSite].alleles, ...pair.slice(2)].map(tsv).join('\t');
    })].join('\n') + '\n';
}
