/** Sample community comparisons from the existing attributed abundance input.
 * Legendre & Gallagher (2001), doi:10.1007/s004420100716, equations 12–13:
 * Hellinger coordinates are square roots of sample-relative abundances.
 * Anderson (2001), doi:10.1111/j.1442-9993.2001.01070.pp.x, equations 1–3:
 * partition squared distances into total/within/among-group sums of squares.
 * Optional centered, unscaled PCA of these Hellinger coordinates describes
 * sample geometry. No imputation, pseudocount, or absolute-abundance inference.
 */
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';
import { describeAbundanceMissingness, validateAbundanceDataset, type AbundanceDataset,
  type AbundanceMissingness } from './abundance';
import { createSeededRng } from './metagenomic-niche';
import { computeMatrixPCA } from './pca';

export const ABUNDANCE_COMPARISON_METHOD = {
  id: 'abundance-community-permanova', version: '1',
  implementation: 'Complete nonempty samples; sample-relative Bray–Curtis and Hellinger distances; optional one-way Hellinger PERMANOVA with exact or seeded group-label permutations',
} as const;
export const ABUNDANCE_COMPARISON_ORDINATION_METHOD = {
  id: ABUNDANCE_COMPARISON_METHOD.id, version: '2',
  implementation: ABUNDANCE_COMPARISON_METHOD.implementation + '; explicit Hellinger ordination by centered unscaled sample covariance, deterministic Float64 Jacobi PCA, complete sample scores and taxon loadings',
} as const;
export const ABUNDANCE_COMPARISON_LIMITS = { samples: 200, pairOperations: 20_000_000 } as const;
export interface AbundanceComparisonOptions {
  groupField: string | null;
  permutationBlock: string | null;
  permutations: number;
  seed: number;
  /** Both declarations are required together. Omission preserves method v1. */
  ordinationDimensions?: 2 | 3;
  ordinationMetric?: 'hellinger';
}
export interface AbundanceHellingerOrdination {
  metric: 'hellinger';
  dimensions: 2 | 3;
  status: 'estimated' | 'no-variation';
  transformation: 'square-root-sample-relative-abundance';
  scaling: 'none';
  covarianceDivisor: number;
  solver: { backend: 'typescript-jacobi-f64'; maxIterations: number; tolerance: number };
  sampleOrder: string[];
  featureOrder: string[];
  /** Sample-major scores; all requested axes are present, including zero axes. */
  coordinates: number[][];
  /** Axis-major coefficients, in featureOrder. No taxon standardization. */
  loadings: number[][];
  mean: number[];
  /** Eigenvalues of sample covariance, divided by sample count minus one. */
  eigenvalues: number[];
  axisInertia: number[];
  /** Fractions of total centered Hellinger inertia; null when it is zero. */
  explainedInertia: Array<number | null>;
  totalInertia: number;
  residualInertia: number;
  /** Positive axes among those requested, not a claim about the full rank. */
  positiveAxes: number;
}
export function abundanceComparisonMethod(options: AbundanceComparisonOptions): typeof ABUNDANCE_COMPARISON_METHOD | typeof ABUNDANCE_COMPARISON_ORDINATION_METHOD {
  return options.ordinationDimensions === undefined ? ABUNDANCE_COMPARISON_METHOD : ABUNDANCE_COMPARISON_ORDINATION_METHOD;
}
type Label = string | number;
export interface AbundanceComparisonResult {
  options: AbundanceComparisonOptions;
  taxa: string[];
  samples: string[];
  /** Rows are samples; columns are the retained taxa, unlike the source table. */
  relativeAbundance: number[][];
  distances: { brayCurtis: number[][]; hellinger: number[][] };
  /** Absent from historical v1 results, never silently added during replay. */
  ordination?: AbundanceHellingerOrdination;
  exclusions: { taxa: string[]; samples: Array<{ id: string; reason: 'incomplete' | 'empty' }> };
  missingness: AbundanceMissingness;
  assignments: Array<{ sample: string; group: Label | null; block: Label | null; distanceToCentroid: number | null }>;
  groups: Array<{ value: Label; samples: string[]; meanDistanceToCentroid: number; rmsDistanceToCentroid: number }>;
  test: {
    status: 'not-requested' | 'unavailable' | 'estimated'; reason: string | null;
    totalSS: number; withinSS: number | null; betweenSS: number | null;
    betweenDf: number | null; withinDf: number | null;
    pseudoF: number | null; rSquared: number | null; pvalue: number | null;
  };
  permutation: null | {
    kind: 'unrestricted' | 'within-blocks';
    /** Distinct label assignments, including the observed one, not n! index permutations. */
    assignmentsPossible: string;
    blocks: Array<{ value: Label | null; samples: string[]; assignmentsPossible: string }>;
    mode: 'not-run' | 'exact' | 'monte-carlo'; used: number; extreme: number | null;
  };
  warnings: string[];
}
const REFERENCES = [
  { id: 'hellinger', version: 'Legendre-Gallagher-2001', description: 'doi:10.1007/s004420100716; equations 12–13. Euclidean distance between square roots of sample-relative abundances, range 0 to sqrt(2).' },
  { id: 'permanova', version: 'Anderson-2001', description: 'doi:10.1111/j.1442-9993.2001.01070.pp.x; squared-distance one-way sums of squares and pseudo-F. Within-group sums use each group size.' },
  { id: 'bray-curtis', version: 'Bray-Curtis-1957', description: 'doi:10.2307/1942268. Sum absolute coordinate differences divided by sum coordinate totals; applied here to sample-relative abundances.' },
  { id: 'random-permutation-group', version: 'Hemerik-Goeman-2018', description: 'doi:10.1007/s11749-017-0571-1. Exact full label orbit or uniform within-block index permutations with replacement; Monte Carlo p=(extreme+1)/(draws+1).' },
];
const ORDINATION_REFERENCES = [...REFERENCES, {
  id: 'hellinger-ordination', version: 'Legendre-Gallagher-2001',
  description: 'doi:10.1007/s004420100716. Centered, unscaled PCA of square-root sample-relative abundances represents Hellinger geometry; axes are descriptive. Covariance eigenvalues times n-1 give inertia, and the untruncated coordinate distances equal Hellinger distances.',
}];
const comparisonReferences = (options: AbundanceComparisonOptions) => options.ordinationDimensions === undefined ? REFERENCES : ORDINATION_REFERENCES;
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) &&
  (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const key = (value: Label): string => JSON.stringify([typeof value, value]);

export function resolveAbundanceComparisonOptions(value: unknown = {}): AbundanceComparisonOptions {
  if (!object(value) || Object.keys(value).some(k => !['groupField', 'permutationBlock', 'permutations', 'seed', 'ordinationDimensions', 'ordinationMetric'].includes(k))) {
    throw new Error('Community comparison parameters must contain only groupField, permutationBlock, permutations, seed, ordinationDimensions and ordinationMetric.');
  }
  const result = { groupField: null, permutationBlock: null, permutations: 199, seed: 42, ...value };
  for (const field of ['groupField', 'permutationBlock'] as const) {
    const item: unknown = result[field];
    if (item !== null && (typeof item !== 'string' || !item.trim() || item.length > 512 || /[\u0000-\u001f\u007f-\u009f]/.test(item))) {
      throw new Error(`${field} must be null or an exact nonempty metadata field name.`);
    }
  }
  if (!Number.isInteger(result.permutations) || Number(result.permutations) < 19 || Number(result.permutations) > 999 ||
      !Number.isInteger(result.seed) || Number(result.seed) < 0 || Number(result.seed) > 0xffffffff) {
    throw new Error('Community comparisons require 19–999 permutations and a uint32 seed.');
  }
  if (result.permutationBlock !== null && result.groupField === null) throw new Error('Select a grouping field before a permutation block.');
  if (Object.hasOwn(value, 'ordinationDimensions') || Object.hasOwn(value, 'ordinationMetric')) {
    if (value.ordinationMetric !== 'hellinger' || value.ordinationDimensions !== 2 && value.ordinationDimensions !== 3) {
      throw new Error('Ordination requires ordinationMetric: "hellinger" together with ordinationDimensions: 2 or 3. Bray–Curtis ordination is not supported. Omit both to retain distances and the optional group test without ordination.');
    }
  }
  return result as AbundanceComparisonOptions;
}

/** These are the very same retained square-root proportions used for distances.
 * No second filtering, feature weighting, or sample normalization is allowed. */
function hellingerOrdination(rows: number[][], samples: string[], taxa: string[], dimensions: 2 | 3): AbundanceHellingerOrdination {
  const solver = { backend: 'typescript-jacobi-f64' as const, maxIterations: 100, tolerance: 1e-10 };
  const pca = computeMatrixPCA(rows, { numComponents: dimensions, maxIterations: solver.maxIterations, tolerance: solver.tolerance });
  const mean = Array.from(pca.mean), covarianceDivisor = samples.length - 1;
  const loadings = Array.from({ length: dimensions }, (_, axis) => pca.loadings[axis]
    ? Array.from(pca.loadings[axis]) : Array<number>(taxa.length).fill(0));
  const eigenvalues = Array.from({ length: dimensions }, (_, axis) => pca.eigenvalues[axis] ?? 0);
  const coordinates = rows.map(row => loadings.map(loading => row.reduce((score, value, t) => score + (value - mean[t]) * loading[t], 0)));
  const totalInertia = pca.totalVariance * covarianceDivisor, axisInertia = eigenvalues.map(value => value * covarianceDivisor);
  return {
    metric: 'hellinger', dimensions, status: totalInertia === 0 ? 'no-variation' : 'estimated',
    transformation: 'square-root-sample-relative-abundance', scaling: 'none', covarianceDivisor, solver,
    sampleOrder: samples.slice(), featureOrder: taxa.slice(), coordinates, loadings, mean, eigenvalues, axisInertia,
    explainedInertia: axisInertia.map(value => totalInertia === 0 ? null : Math.max(0, Math.min(1, value / totalInertia))),
    totalInertia, residualInertia: Math.max(0, totalInertia - axisInertia.reduce((sum, value) => sum + value, 0)),
    positiveAxes: eigenvalues.filter(value => value > 0).length,
  };
}

function metadataLabels(dataset: AbundanceDataset, samples: string[], field: string): Label[] {
  const metadata = new Map(dataset.metadata.map(row => [row.sampleId, row]));
  return samples.map(sample => {
    const row = metadata.get(sample), value = row?.[field];
    if (!row || !Object.hasOwn(row, field) || typeof value !== 'string' && typeof value !== 'number') {
      throw new Error(`Metadata field "${field}" is missing for retained sample "${sample}". No sample is silently dropped for missing group or block metadata.`);
    }
    return value;
  });
}
function partition(labels: Label[]): { values: Label[]; indices: number[][]; assignment: number[] } {
  const values: Label[] = [], indices: number[][] = [], assignment: number[] = [];
  const ids = new Map<string, number>();
  labels.forEach((value, sample) => {
    const id = key(value);
    let index = ids.get(id);
    if (index === undefined) { index = values.length; ids.set(id, index); values.push(value); indices.push([]); }
    indices[index].push(sample); assignment.push(index);
  });
  return { values, indices, assignment };
}
function factorial(n: number): bigint { let value = 1n; for (let i = 2; i <= n; i++) value *= BigInt(i); return value; }
function countAssignments(indices: number[], labels: number[]): bigint {
  const counts = new Map<number, number>();
  for (const index of indices) counts.set(labels[index], (counts.get(labels[index]) ?? 0) + 1);
  let divisor = 1n;
  for (const count of counts.values()) divisor *= factorial(count);
  return factorial(indices.length) / divisor;
}
function withinSum(squared: number[][], assignment: number[], sizes: number[]): number {
  let sum = 0;
  for (let i = 0; i < assignment.length; i++) for (let j = 0; j < i; j++) {
    if (assignment[i] === assignment[j]) sum += squared[i][j] / sizes[assignment[i]];
  }
  return sum;
}

/** Enumerate distinct labels, not repeated index permutations. Each assignment
 * has the same multiplicity in the product of within-block symmetric groups.
 * Thus exact orbit enumeration and uniform Fisher–Yates index shuffles target
 * the same null distribution, including the observed assignment.
 */
function permutationTest(squared: number[][], assignment: number[], sizes: number[], blocks: number[][],
  possible: bigint, options: AbundanceComparisonOptions, observed: number, totalSS: number): {
    mode: 'exact' | 'monte-carlo'; used: number; extreme: number; pvalue: number;
  } {
  const used = possible <= BigInt(options.permutations) ? Number(possible) : options.permutations;
  if (assignment.length * (assignment.length - 1) / 2 * used > ABUNDANCE_COMPARISON_LIMITS.pairOperations) {
    throw new Error('Community permutation workload exceeds 20 million pair operations; reduce samples or permutations.');
  }
  let extreme = 0;
  // With fixed total SS, sizes and df, F is monotone decreasing in within SS.
  // Comparing SS also handles permutations with exactly zero residual SS.
  const evaluate = (labels: number[]) => {
    if (withinSum(squared, labels, sizes) <= observed + 64 * Number.EPSILON * totalSS) extreme++;
  };
  if (possible <= BigInt(options.permutations)) {
    const labels = [...assignment];
    const enumerateBlock = (b: number): void => {
      if (b === blocks.length) { evaluate(labels); return; }
      const indices = blocks[b], remaining = new Map<number, number>();
      for (const sample of indices) remaining.set(assignment[sample], (remaining.get(assignment[sample]) ?? 0) + 1);
      const values = [...remaining.keys()].sort((a, c) => a - c);
      const enumerateSample = (at: number): void => {
        if (at === indices.length) { enumerateBlock(b + 1); return; }
        for (const value of values) {
          const count = remaining.get(value)!;
          if (count === 0) continue;
          remaining.set(value, count - 1); labels[indices[at]] = value;
          enumerateSample(at + 1); remaining.set(value, count);
        }
      };
      enumerateSample(0);
    };
    enumerateBlock(0);
    return { mode: 'exact', used, extreme, pvalue: extreme / used };
  }
  const rng = createSeededRng(`abundance-community:${options.seed}`);
  for (let draw = 0; draw < used; draw++) {
    const labels = [...assignment];
    for (const indices of blocks) for (let i = indices.length - 1; i > 0; i--) {
      const j = Math.min(i, Math.floor(rng() * (i + 1))), a = indices[i], b = indices[j];
      [labels[a], labels[b]] = [labels[b], labels[a]];
    }
    evaluate(labels);
  }
  return { mode: 'monte-carlo', used, extreme, pvalue: (extreme + 1) / (used + 1) };
}

export function analyzeAbundanceComparison(input: AbundanceDataset, suppliedOptions: Partial<AbundanceComparisonOptions> = {}): AbundanceComparisonResult {
  const dataset = validateAbundanceDataset(input), options = resolveAbundanceComparisonOptions(suppliedOptions);
  const table = dataset.table, si: number[] = [];
  const excluded: AbundanceComparisonResult['exclusions']['samples'] = [];
  table.samples.forEach((id, index) => {
    if (table.counts.some(row => row[index] === null)) excluded.push({ id, reason: 'incomplete' });
    else if (table.counts.every(row => row[index] === 0)) excluded.push({ id, reason: 'empty' });
    else si.push(index);
  });
  if (si.length < 2 || si.length > ABUNDANCE_COMPARISON_LIMITS.samples) {
    throw new Error('Community comparisons require 2–200 complete nonempty samples. Incomplete or empty samples cannot be imputed into this analysis.');
  }
  const ti = table.taxa.map((_, t) => t).filter(t => si.some(s => table.counts[t][s]! > 0));
  const samples = si.map(s => table.samples[s]), taxa = ti.map(t => table.taxa[t]);
  const relativeAbundance = si.map(s => {
    const sum = ti.reduce((total, t) => total + table.counts[t][s]!, 0);
    return ti.map(t => table.counts[t][s]! / sum);
  });
  const coordinates = relativeAbundance.map(row => row.map(Math.sqrt));
  const matrix = () => samples.map(() => samples.map(() => 0));
  const squared = matrix(), hellinger = matrix(), brayCurtis = matrix();
  let totalSS = 0;
  for (let i = 0; i < samples.length; i++) for (let j = 0; j < i; j++) {
    let square = 0, absolute = 0, total = 0;
    for (let t = 0; t < taxa.length; t++) {
      square += (coordinates[i][t] - coordinates[j][t]) ** 2;
      absolute += Math.abs(relativeAbundance[i][t] - relativeAbundance[j][t]);
      total += relativeAbundance[i][t] + relativeAbundance[j][t];
    }
    squared[i][j] = squared[j][i] = square;
    hellinger[i][j] = hellinger[j][i] = Math.sqrt(square);
    brayCurtis[i][j] = brayCurtis[j][i] = absolute / total;
    totalSS += square / samples.length;
  }
  const groupLabels = options.groupField === null ? null : metadataLabels(dataset, samples, options.groupField);
  const blockLabels = options.permutationBlock === null ? null : metadataLabels(dataset, samples, options.permutationBlock);
  const result: AbundanceComparisonResult = {
    options, taxa, samples, relativeAbundance, distances: { brayCurtis, hellinger },
    exclusions: { samples: excluded, taxa: table.taxa.filter((_, t) => !ti.includes(t)) },
    missingness: describeAbundanceMissingness(dataset),
    assignments: samples.map((sample, i) => ({ sample, group: groupLabels?.[i] ?? null, block: blockLabels?.[i] ?? null, distanceToCentroid: null })),
    groups: [], test: { status: 'not-requested', reason: 'No metadata grouping was selected.', totalSS,
      withinSS: null, betweenSS: null, betweenDf: null, withinDf: null, pseudoF: null, rSquared: null, pvalue: null },
    permutation: null,
    warnings: [
      'Both distance matrices describe sample-relative composition of the submitted taxa. They do not compare absolute abundance, estimate unobserved taxa, or establish ecological mechanisms.',
      'Only samples observed for every submitted taxon are used; incomplete samples and then observed empty samples are excluded. Missingness is never treated as zero and no pseudocount is added. Selective missingness can bias this sample subset.',
      'PERMANOVA uses Hellinger distances only. Bray–Curtis distances are provided as a separate descriptive matrix. Hellinger ranges from 0 to sqrt(2); Bray–Curtis ranges from 0 to 1.',
      'A group test can respond to differences in dispersion as well as location, especially with unequal group sizes. Group centroid-distance summaries are descriptive, not a PERMDISP test or proof of equal dispersion.',
      'The grouping must be chosen independently of the observed separation. A permutation p-value is conditional on this design, not a confidence interval, causal effect, or correction for multiple exploratory comparisons.',
      ...(blockLabels ? [
        'Group labels are exchangeable only within the explicitly supplied blocks under the null. Within-block group counts stay fixed. This is a one-way statistic, not block-effect regression, whole-block permutation, or a general longitudinal/repeated-measures model.',
      ] : ['Unrestricted group-label permutations require exchangeable sample units under the null. Correlated, repeated or spatial samples need an appropriate declared design.']),
    ],
  };
  if (options.ordinationDimensions !== undefined) {
    result.ordination = hellingerOrdination(coordinates, samples, taxa, options.ordinationDimensions);
    result.warnings.push(
      'Ordination represents Hellinger geometry only, not Bray–Curtis. It centers square-root sample-relative abundances without standardizing taxa; covariance uses n-1. Requested axes can omit variation: axis fractions use total inertia and residual inertia is retained.',
      'Ordination axes are descriptive and depend on the submitted sample and taxon set. Signs are conventional and repeated eigenvalues admit rotated bases. Zero axes contain no resolved variation; no separation or taxon loading establishes a group effect, ecological interaction, or absolute-abundance difference.',
    );
  }
  if (groupLabels === null) return result;
  const grouping = partition(groupLabels), sizes = grouping.indices.map(group => group.length);
  for (let g = 0; g < grouping.indices.length; g++) {
    const indices = grouping.indices[g];
    const centroid = taxa.map((_, t) => indices.reduce((sum, i) => sum + coordinates[i][t], 0) / indices.length);
    const distances = indices.map(i => Math.sqrt(centroid.reduce((sum, value, t) => sum + (coordinates[i][t] - value) ** 2, 0)));
    indices.forEach((i, j) => { result.assignments[i].distanceToCentroid = distances[j]; });
    result.groups.push({ value: grouping.values[g], samples: indices.map(i => samples[i]),
      meanDistanceToCentroid: distances.reduce((a, b) => a + b, 0) / indices.length,
      rmsDistanceToCentroid: Math.sqrt(distances.reduce((a, b) => a + b * b, 0) / indices.length) });
  }
  const blocks = blockLabels ? partition(blockLabels) : { indices: [samples.map((_, i) => i)], values: [null] };
  const counts = blocks.indices.map(indices => countAssignments(indices, grouping.assignment));
  const possible = counts.reduce((a, b) => a * b, 1n);
  result.permutation = { kind: blockLabels ? 'within-blocks' : 'unrestricted', assignmentsPossible: possible.toString(),
    blocks: blocks.indices.map((indices, i) => ({ value: blocks.values[i], samples: indices.map(s => samples[s]), assignmentsPossible: counts[i].toString() })),
    mode: 'not-run', used: 0, extreme: null };
  const withinSS = withinSum(squared, grouping.assignment, sizes), betweenSS = Math.max(0, totalSS - withinSS);
  result.test = { ...result.test, status: 'unavailable', withinSS, betweenSS,
    betweenDf: sizes.length - 1, withinDf: samples.length - sizes.length,
    rSquared: totalSS > 0 ? betweenSS / totalSS : null };
  if (sizes.length < 2) result.test.reason = 'At least two metadata groups are required.';
  else if (sizes.some(size => size < 2)) result.test.reason = 'Every group needs at least two retained samples; singleton groups do not establish within-group dispersion.';
  else if (totalSS <= Number.EPSILON ** 2 * samples.length) {
    result.test.reason = 'Total Hellinger variation is zero at numerical precision; no group test is identifiable.';
    result.test.rSquared = null;
  }
  else if (withinSS <= 32 * Number.EPSILON * totalSS) result.test.reason = 'Within-group Hellinger variation is zero at numerical precision; a finite pseudo-F and supported group test are unavailable.';
  else if (possible === 1n) result.test.reason = 'The chosen blocks allow no distinct group-label assignment; grouping is confounded with the blocks.';
  else {
    const permutation = permutationTest(squared, grouping.assignment, sizes, blocks.indices, possible, options, withinSS, totalSS);
    result.permutation = { ...result.permutation, mode: permutation.mode, used: permutation.used, extreme: permutation.extreme };
    result.test = { ...result.test, status: 'estimated', reason: null,
      pseudoF: (betweenSS / (sizes.length - 1)) / (withinSS / (samples.length - sizes.length)), pvalue: permutation.pvalue };
  }
  return result;
}

function verifyResult(dataset: AbundanceDataset, supplied: AbundanceComparisonResult): AbundanceComparisonResult {
  const actual = analyzeAbundanceComparison(dataset, supplied.options);
  if (JSON.stringify(analysisJson(actual)) !== JSON.stringify(analysisJson(supplied))) throw new Error('Community comparison differs from freshly computed input observations and parameters.');
  return actual;
}
export async function createAbundanceComparisonRecord(dataset: AbundanceDataset, supplied: AbundanceComparisonResult): Promise<AnalysisRecord> {
  const data = validateAbundanceDataset(dataset), result = verifyResult(data, supplied);
  const common = { label: result.ordination ? 'Sample community distances, Hellinger ordination and optional group test'
    : 'Sample community distances and optional Hellinger group test', value: analysisJson(result),
    units: 'records' as const, coverage: { available: result.samples.length, total: data.table.samples.length, unit: 'records' as const },
    limitations: result.warnings };
  return createAnalysisRecord({ method: abundanceComparisonMethod(result.options),
    inputs: [{ id: 'abundanceData', accession: null, source: data.source.kind, description: data.source.description, data: analysisJson(data) }],
    parameters: analysisJson(result.options) as AnalysisRecord['parameters'], seed: result.options.seed, references: comparisonReferences(result.options),
    fields: { comparison: data.source.kind === 'demo' ? { ...common, kind: 'demo', assumptions: ['Explicitly selected synthetic abundance data.'] }
      : { ...common, kind: 'fitted-estimate', fit: { dataInput: 'abundanceData', objective: 'Compare supplied community compositions under the declared one-way group and permutation design.', uncertainty: { kind: 'not-estimated' } } } } });
}
export async function replayAbundanceComparison(content: string): Promise<{ dataset: AbundanceDataset; result: AbundanceComparisonResult; record: AnalysisRecord }> {
  const saved = await parseAnalysisRecord(content, { methodId: ABUNDANCE_COMPARISON_METHOD.id });
  if (saved.inputs.length !== 1 || saved.inputs[0].id !== 'abundanceData') throw new Error('Community comparison requires its exact abundance input.');
  const options = resolveAbundanceComparisonOptions(saved.parameters);
  if (saved.method.version !== abundanceComparisonMethod(options).version) throw new Error('Community comparison method version does not match its requested ordination.');
  const dataset = validateAbundanceDataset(saved.inputs[0].data);
  const result = analyzeAbundanceComparison(dataset, options);
  const record = await createAbundanceComparisonRecord(dataset, result);
  if (serializeAnalysisRecord(saved) !== serializeAnalysisRecord(record)) throw new Error('Recomputed community comparison differs from the saved method, evidence or result.');
  return { dataset, result, record };
}

/** Full long-form matrices, original observations, metadata and all diagnostics.
 * Text cells are JSON strings prefixed by a quote to prevent spreadsheet formulas;
 * numeric cells remain numeric. Empty numerical output means unavailable.
 */
export function exportAbundanceComparisonTsv(record: AnalysisRecord): string {
  if (record.method.id !== ABUNDANCE_COMPARISON_METHOD.id || !['1', '2'].includes(record.method.version) ||
      record.inputs.length !== 1 || record.inputs[0].id !== 'abundanceData' || !record.fields.comparison?.value) throw new Error('Unsupported community comparison record.');
  const dataset = validateAbundanceDataset(record.inputs[0].data);
  const result = verifyResult(dataset, record.fields.comparison.value as unknown as AbundanceComparisonResult);
  const method = abundanceComparisonMethod(result.options);
  if (JSON.stringify(analysisJson(result.options)) !== JSON.stringify(analysisJson(record.parameters)) || record.seed !== result.options.seed ||
      record.method.version !== method.version || record.method.implementation !== method.implementation ||
      JSON.stringify(analysisJson(record.references)) !== JSON.stringify(analysisJson(comparisonReferences(result.options)))) {
    throw new Error('Community comparison export contract differs.');
  }
  const text = (value: unknown) => `'${JSON.stringify(value)}`;
  const number = (value: number | null) => value === null ? '' : String(value);
  const lines = [
    '# Phage Explorer community comparison; text cells are apostrophe-prefixed JSON; blank numerical cells are unavailable, not zero.',
    '# method\t' + text(record.method), '# result_id\t' + text(record.resultId), '# parameters\t' + text(result.options),
    '# dataset\t' + text({ format: dataset.format, version: dataset.version, name: dataset.name }),
    '# source\t' + text(dataset.source), '# units\t' + text(dataset.units), '# normalization\t' + text(dataset.normalization ?? null),
    '# references\t' + text(record.references), '# missingness\t' + text(result.missingness),
    '# permutations\t' + text(result.permutation), ...result.warnings.map(warning => '# limitation\t' + text(warning)),
    'statistic\tvalue', ...Object.entries(result.test).map(([name, value]) => `${name}\t${typeof value === 'number' || value === null ? number(value) : text(value)}`),
    'sample\tgroup\tblock\tdistance_to_hellinger_centroid',
    ...result.assignments.map(row => [text(row.sample), text(row.group), text(row.block), number(row.distanceToCentroid)].join('\t')),
    'group\tsamples\tmean_distance_to_centroid\trms_distance_to_centroid',
    ...result.groups.map(group => [text(group.value), text(group.samples), group.meanDistanceToCentroid, group.rmsDistanceToCentroid].join('\t')),
    'sample_a\tsample_b\tbray_curtis_relative\thellinger',
  ];
  for (let i = 0; i < result.samples.length; i++) for (let j = 0; j < result.samples.length; j++) {
    lines.push([text(result.samples[i]), text(result.samples[j]), result.distances.brayCurtis[i][j], result.distances.hellinger[i][j]].join('\t'));
  }
  lines.push('excluded_sample\treason', ...result.exclusions.samples.map(row => `${text(row.id)}\t${text(row.reason)}`),
    'excluded_taxon', ...result.exclusions.taxa.map(text), 'sample\ttaxon\toriginal_value');
  for (let s = 0; s < dataset.table.samples.length; s++) for (let t = 0; t < dataset.table.taxa.length; t++) {
    lines.push([text(dataset.table.samples[s]), text(dataset.table.taxa[t]), number(dataset.table.counts[t][s])].join('\t'));
  }
  lines.push('sample\tmetadata', ...dataset.metadata.map(row => `${text(row.sampleId)}\t${text(row)}`));
  if (result.ordination) {
    const ordination = result.ordination;
    lines.push('# ordination\t' + text({ metric: ordination.metric, dimensions: ordination.dimensions, status: ordination.status,
      transformation: ordination.transformation, scaling: ordination.scaling, covarianceDivisor: ordination.covarianceDivisor,
      solver: ordination.solver, totalInertia: ordination.totalInertia, residualInertia: ordination.residualInertia, positiveAxes: ordination.positiveAxes,
      sampleOrder: ordination.sampleOrder, featureOrder: ordination.featureOrder }),
    'ordination_axis\tcovariance_eigenvalue\thellinger_inertia\texplained_inertia_fraction',
    ...ordination.eigenvalues.map((eigenvalue, axis) => [axis + 1, eigenvalue, ordination.axisInertia[axis], number(ordination.explainedInertia[axis])].join('\t')),
    'ordination_sample\taxis\thellinger_coordinate\tgroup\tblock');
    ordination.sampleOrder.forEach((sample, index) => ordination.coordinates[index].forEach((value, axis) => {
      const assignment = result.assignments[index];
      lines.push([text(sample), axis + 1, value, text(assignment.group), text(assignment.block)].join('\t'));
    }));
    lines.push('ordination_taxon\tmean_square_root_relative_abundance',
      ...ordination.featureOrder.map((taxon, index) => [text(taxon), ordination.mean[index]].join('\t')),
      'ordination_axis\ttaxon\tloading');
    ordination.loadings.forEach((axis, index) => axis.forEach((loading, feature) => {
      lines.push([index + 1, text(ordination.featureOrder[feature]), loading].join('\t'));
    }));
  }
  return lines.join('\n') + '\n';
}
