import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { analyzeAbundanceComparison, createAbundanceComparisonRecord, replayAbundanceComparison,
  exportAbundanceComparisonTsv, resolveAbundanceComparisonOptions, abundanceComparisonMethod,
  type AbundanceComparisonResult } from './abundance-comparison';
import { createAnalysisRecord, serializeAnalysisRecord } from '../analysis-result';
import { replayAnalysisRecord } from '../analysis-replay';
import type { AbundanceDataset } from './abundance';

function dataset(rows: Array<Array<number | null>>, labels?: Array<string | number>): AbundanceDataset {
  return { format: 'phage-explorer-abundance', version: 2, name: 'Independent mathematical control', units: 'counts',
    source: { kind: 'local', description: 'Hand-derived controls, not experimental observations', reference: null, study: 'Numerical verification', license: 'CC0-1.0' },
    table: { samples: rows.map((_, i) => `S${i}`), taxa: rows[0].map((_, i) => `T${i}`), counts: rows[0].map((_, t) => rows.map(row => row[t])) },
    metadata: labels?.map((group, i) => ({ sampleId: `S${i}`, group })) ?? [] };
}
const fixture = () => dataset([[4, 0], [3, 1], [1, 3], [0, 4]], ['A', 'A', 'B', 'B']);
const close = (actual: number | null, expected: number, tolerance = 1e-10) => {
  assert.notEqual(actual, null); assert.ok(Math.abs(actual! - expected) <= tolerance, `${actual} != ${expected}`);
};
/** Independent centroid-space ANOVA oracle: no distance matrix or production
 * squared-pair partition formula is used. */
function centroidOracle(rows: number[][], groups: number[]) {
  const x = rows.map(row => row.map(value => Math.sqrt(value / row.reduce((a, b) => a + b, 0))));
  const center = (indices: number[]) => x[0].map((_, t) => indices.reduce((a, i) => a + x[i][t], 0) / indices.length);
  const overall = center(x.map((_, i) => i));
  const unique = [...new Set(groups)], centers = unique.map(group => center(groups.map((g, i) => g === group ? i : -1).filter(i => i >= 0)));
  let total = 0, within = 0;
  x.forEach((row, i) => row.forEach((value, t) => {
    total += (value - overall[t]) ** 2; within += (value - centers[unique.indexOf(groups[i])][t]) ** 2;
  }));
  return { total, within, f: ((total - within) / (unique.length - 1)) / (within / (x.length - unique.length)) };
}

describe('sample community distances and Hellinger PERMANOVA', () => {
  it('matches Legendre and Gallagher Table 1 Hellinger values and direct Bray–Curtis fractions', () => {
    const result = analyzeAbundanceComparison(dataset([[0, 1, 1], [1, 0, 0], [0, 4, 8]]));
    close(result.distances.hellinger[0][1], Math.SQRT2);
    close(result.distances.hellinger[0][2], .169714114595759, 1e-12);
    close(result.distances.hellinger[1][2], Math.SQRT2);
    close(result.distances.brayCurtis[0][2], 1 / 6);
    assert.equal(result.distances.brayCurtis[0][1], 1);
    assert.equal(result.test.status, 'not-requested'); assert.equal(result.test.pvalue, null);
    for (const matrix of Object.values(result.distances)) for (let i = 0; i < 3; i++) {
      assert.equal(matrix[i][i], 0); for (let j = 0; j < 3; j++) assert.equal(matrix[i][j], matrix[j][i]);
    }
  });
  it('is invariant to per-sample depth and does not add a pseudocount to zeros', () => {
    const input = fixture(), actual = analyzeAbundanceComparison(input, { groupField: 'group' });
    const scaled = fixture(); scaled.table.counts = scaled.table.counts.map(row => row.map((x, i) => x! * (i + 1) * 100));
    assert.deepEqual(analyzeAbundanceComparison(scaled, { groupField: 'group' }), actual);
    assert.equal(actual.relativeAbundance[0][1], 0);
    const relative = structuredClone(input); relative.units = 'relative-abundance';
    relative.table.counts = relative.table.counts.map(row => row.map(x => x! / 4));
    assert.deepEqual(analyzeAbundanceComparison(relative, { groupField: 'group' }), actual);
  });
  it('matches independent centroid SS, F, R² and all six distinct label assignments', () => {
    const rows = [[4, 0], [3, 1], [1, 3], [0, 4]], oracle = centroidOracle(rows, [0, 0, 1, 1]);
    const result = analyzeAbundanceComparison(fixture(), { groupField: 'group' });
    close(result.test.totalSS, oracle.total); close(result.test.withinSS, oracle.within);
    close(result.test.betweenSS, oracle.total - oracle.within); close(result.test.pseudoF, oracle.f);
    close(result.test.rSquared, 1 - oracle.within / oracle.total);
    const allF: number[] = [];
    for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) allF.push(centroidOracle(rows, [0, 1, 2, 3].map(i => i === a || i === b ? 0 : 1)).f);
    const extreme = allF.filter(f => f >= oracle.f - 1e-10).length;
    assert.equal(result.permutation!.assignmentsPossible, '6'); assert.equal(result.permutation!.used, 6);
    assert.equal(result.permutation!.mode, 'exact'); assert.equal(result.permutation!.extreme, extreme);
    assert.equal(result.test.pvalue, 2 / 6); assert.equal(result.test.pvalue, extreme / allF.length);
    assert.equal(result.test.betweenDf, 1); assert.equal(result.test.withinDf, 2);
    close(result.groups[0].rmsDistanceToCentroid, Math.sqrt(2 - Math.sqrt(3)) / 2);
  });
  it('uses actual group sizes for an unbalanced three-group design', () => {
    const rows = [[9, 1, 0], [8, 1, 1], [6, 3, 1], [1, 8, 1], [2, 7, 1], [0, 2, 8], [1, 1, 8]];
    const result = analyzeAbundanceComparison(dataset(rows, ['A', 'A', 'A', 'B', 'B', 'C', 'C']), { groupField: 'group', permutations: 999 });
    const oracle = centroidOracle(rows, [0, 0, 0, 1, 1, 2, 2]);
    close(result.test.withinSS, oracle.within); close(result.test.totalSS, oracle.total); close(result.test.pseudoF, oracle.f);
    assert.equal(result.permutation!.assignmentsPossible, '210'); assert.equal(result.permutation!.used, 210);
    assert.equal(result.test.withinDf, 4); assert.equal(result.test.betweenDf, 2);
  });
  it('enumerates within-block assignments and keeps singleton blocks fixed', () => {
    const input = fixture(); input.metadata.forEach((row, i) => { row.batch = i % 2; });
    const result = analyzeAbundanceComparison(input, { groupField: 'group', permutationBlock: 'batch' });
    assert.equal(result.permutation!.kind, 'within-blocks'); assert.equal(result.permutation!.assignmentsPossible, '4');
    assert.equal(result.permutation!.used, 4); assert.equal(result.permutation!.extreme, 2); assert.equal(result.test.pvalue, .5);
    assert.deepEqual(result.permutation!.blocks.map(block => block.samples), [['S0', 'S2'], ['S1', 'S3']]);
    input.metadata[3].batch = 2;
    const singleton = analyzeAbundanceComparison(input, { groupField: 'group', permutationBlock: 'batch' });
    assert.equal(singleton.permutation!.assignmentsPossible, '2');
    assert.equal(singleton.permutation!.blocks[2].assignmentsPossible, '1');
    assert.deepEqual(singleton.assignments.map(row => row.block), [0, 1, 0, 2]);
  });
  it('withholds significance when grouping is confounded with the blocks', () => {
    const input = fixture(); input.metadata.forEach(row => { row.batch = row.group; });
    const result = analyzeAbundanceComparison(input, { groupField: 'group', permutationBlock: 'batch' });
    assert.equal(result.test.status, 'unavailable'); assert.match(result.test.reason!, /no distinct/);
    assert.equal(result.test.pvalue, null); assert.equal(result.test.pseudoF, null);
    assert.equal(result.permutation!.mode, 'not-run'); assert.equal(result.permutation!.assignmentsPossible, '1');
  });
  it('preserves typed labels and joins by exact sample ID', () => {
    const input = fixture(); input.metadata = [3, 1, 0, 2].map(i => ({ sampleId: `S${i}`, group: i < 2 ? 1 : '1' }));
    const result = analyzeAbundanceComparison(input, { groupField: 'group' });
    assert.deepEqual(result.groups.map(group => group.value), [1, '1']); assert.equal(result.test.pvalue, 1 / 3);
    assert.deepEqual(result.assignments.map(row => row.group), [1, 1, '1', '1']);
  });
  it('uses reproducible Monte Carlo with the observed assignment added', () => {
    const input = dataset(Array.from({ length: 10 }, (_, i) => [i + 1, 11 - i]), Array.from({ length: 10 }, (_, i) => i < 5 ? 'A' : 'B'));
    const result = analyzeAbundanceComparison(input, { groupField: 'group', permutations: 19, seed: 0 });
    assert.equal(result.permutation!.mode, 'monte-carlo'); assert.equal(result.permutation!.assignmentsPossible, '252');
    assert.equal(result.test.pvalue, (result.permutation!.extreme! + 1) / 20);
    assert.ok(result.test.pvalue! >= 1 / 20 && result.test.pvalue! <= 1);
    assert.deepEqual(analyzeAbundanceComparison(input, result.options), result);
    const exact = analyzeAbundanceComparison(input, { ...result.options, permutations: 999 });
    assert.equal(exact.permutation!.mode, 'exact'); assert.equal(exact.permutation!.used, 252);
    assert.deepEqual(exact.distances, result.distances); assert.equal(exact.test.pseudoF, result.test.pseudoF);
  });
  it('excludes incomplete samples before zero taxa and keeps observed zero separate', () => {
    const input = dataset([[4, 0, 0], [3, 1, 0], [1, 3, 0], [0, 4, 0], [null, 2, 0], [0, 0, 0]], ['A', 'A', 'B', 'B', 'unobserved', 'empty']);
    const result = analyzeAbundanceComparison(input, { groupField: 'group' });
    assert.deepEqual(result.samples, ['S0', 'S1', 'S2', 'S3']); assert.deepEqual(result.taxa, ['T0', 'T1']);
    assert.deepEqual(result.exclusions, { taxa: ['T2'], samples: [{ id: 'S4', reason: 'incomplete' }, { id: 'S5', reason: 'empty' }] });
    assert.equal(result.missingness.missingCells, 1);
    assert.deepEqual(result.distances, analyzeAbundanceComparison(fixture()).distances);
    const unobservedTaxon = fixture(); unobservedTaxon.table.taxa.push('Unknown'); unobservedTaxon.table.counts.push([null, null, null, null]);
    assert.throws(() => analyzeAbundanceComparison(unobservedTaxon), /complete nonempty samples/);
  });
  it('requires complete grouping and blocking only for retained samples', () => {
    const input = fixture(); input.metadata.pop();
    assert.throws(() => analyzeAbundanceComparison(input, { groupField: 'group' }), /missing.*S3/);
    assert.throws(() => analyzeAbundanceComparison(fixture(), { groupField: 'group', permutationBlock: 'absent' }), /missing.*S0/);
    assert.throws(() => resolveAbundanceComparisonOptions({ permutationBlock: 'batch' }), /grouping field/);
    assert.doesNotThrow(() => analyzeAbundanceComparison(input));
  });
  it('withholds degenerate tests while keeping distances and explanations', () => {
    for (const [input, reason] of [
      [dataset([[1, 1], [2, 2], [3, 3], [4, 4]], ['A', 'A', 'B', 'B']), /Total/],
      [dataset([[1, 0], [2, 0], [0, 3], [0, 4]], ['A', 'A', 'B', 'B']), /Within-group/],
      [dataset([[4, 0], [3, 1], [1, 3], [0, 4]], ['A', 'B', 'B', 'B']), /two retained/],
      [dataset([[4, 0], [3, 1], [1, 3], [0, 4]], ['A', 'A', 'A', 'A']), /two metadata/],
    ] as const) {
      const result = analyzeAbundanceComparison(input, { groupField: 'group' });
      assert.equal(result.test.status, 'unavailable'); assert.match(result.test.reason!, reason);
      assert.equal(result.test.pvalue, null); assert.equal(result.test.pseudoF, null); assert.equal(result.permutation!.used, 0);
      assert.equal(result.distances.hellinger.length, 4); assert.doesNotThrow(() => JSON.stringify(result));
    }
  });
  it('is invariant to sample/taxon reordering under exact tests', () => {
    const input = fixture(), original = analyzeAbundanceComparison(input, { groupField: 'group' });
    const order = [2, 0, 3, 1];
    input.table.samples = order.map(i => input.table.samples[i]);
    input.table.counts = input.table.counts.toReversed().map(row => order.map(i => row[i])); input.table.taxa.reverse();
    const result = analyzeAbundanceComparison(input, { groupField: 'group' });
    close(result.test.pseudoF, original.test.pseudoF!); assert.equal(result.test.pvalue, original.test.pvalue);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) close(result.distances.hellinger[i][j], original.distances.hellinger[order[i]][order[j]]);
  });
  it('bounds dimensions and rejects malformed or ignored parameters', () => {
    assert.throws(() => analyzeAbundanceComparison(dataset(Array.from({ length: 201 }, () => [1, 2]))), /2–200/);
    assert.throws(() => analyzeAbundanceComparison(dataset([[1, 2]])), /2–200/);
    for (const options of [null, [], { unexpected: true }, { seed: -1 }, { seed: NaN }, { permutations: 1000 }, { permutations: 1 }, { groupField: '' }, { groupField: undefined }, { groupField: 2 }]) {
      assert.throws(() => resolveAbundanceComparisonOptions(options));
    }
  });
});

describe('explicit Hellinger community ordination', () => {
  const ordination = { ordinationDimensions: 3, ordinationMetric: 'hellinger' } as const;
  it('matches a literal two-community covariance oracle and pads unresolved axes with zero', () => {
    // X = [[1,0],[0,1]], mean = [.5,.5], covariance = [[.5,-.5],[-.5,.5]].
    // Eigenvalues are 1 and 0; scores have magnitude sqrt(.5), distance sqrt(2).
    const result = analyzeAbundanceComparison(dataset([[1, 0], [0, 1]]), ordination), actual = result.ordination!;
    assert.deepEqual(actual.mean, [.5, .5]); close(actual.eigenvalues[0], 1);
    assert.deepEqual(actual.eigenvalues.slice(1), [0, 0]); assert.equal(actual.positiveAxes, 1);
    close(Math.abs(actual.loadings[0][0]), Math.SQRT1_2); close(Math.abs(actual.loadings[0][1]), Math.SQRT1_2);
    close(actual.loadings[0][0] + actual.loadings[0][1], 0);
    close(Math.abs(actual.coordinates[0][0]), Math.SQRT1_2); close(actual.coordinates[0][0] + actual.coordinates[1][0], 0);
    assert.deepEqual(actual.coordinates.map(row => row.slice(1)), [[0, 0], [0, 0]]);
    assert.deepEqual(actual.loadings.slice(1), [[0, 0], [0, 0]]);
    close(actual.axisInertia[0], 1); close(actual.totalInertia, 1); close(actual.residualInertia, 0);
    close(actual.explainedInertia[0], 1); assert.deepEqual(actual.explainedInertia.slice(1), [0, 0]);
    assert.equal(actual.covarianceDivisor, 1); assert.equal(actual.metric, 'hellinger');
    assert.equal(actual.scaling, 'none'); assert.equal(actual.solver.backend, 'typescript-jacobi-f64');
    assert.equal(abundanceComparisonMethod(result.options).version, '2');
  });
  it('retains tied eigenspaces and measures omitted inertia against all dimensions', () => {
    // Four unit communities: centered SS = 3 and all three positive covariance
    // eigenvalues = 1/3. Two axes retain 2/3 of inertia, not 100% of the plot.
    const input = dataset([[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]);
    const partial = analyzeAbundanceComparison(input, { ...ordination, ordinationDimensions: 2 }).ordination!;
    close(partial.totalInertia, 3); close(partial.residualInertia, 1);
    partial.eigenvalues.forEach(value => close(value, 1 / 3));
    partial.axisInertia.forEach(value => close(value, 1)); partial.explainedInertia.forEach(value => close(value, 1 / 3));
    const full = analyzeAbundanceComparison(input, ordination), actual = full.ordination!;
    close(actual.totalInertia, full.test.totalSS); close(actual.residualInertia, 0);
    assert.equal(actual.positiveAxes, 3);
    for (let i = 0; i < 4; i++) for (let j = 0; j < i; j++) {
      const distance = Math.hypot(...actual.coordinates[i].map((x, axis) => x - actual.coordinates[j][axis]));
      close(distance, Math.SQRT2); close(distance, full.distances.hellinger[i][j]);
    }
    assert.deepEqual(analyzeAbundanceComparison(input, ordination), full);
  });
  it('uses exactly the accepted retained sample/taxon order and observed normalization', () => {
    const input = dataset([[4, 0, 0], [3, 1, 0], [1, 3, 0], [0, 4, 0], [null, 2, 0], [0, 0, 0]], ['A', 'A', 'B', 'B', 'unobserved', 'empty']);
    const result = analyzeAbundanceComparison(input, { ...ordination, groupField: 'group' }), actual = result.ordination!;
    assert.deepEqual(actual.sampleOrder, ['S0', 'S1', 'S2', 'S3']); assert.deepEqual(actual.featureOrder, ['T0', 'T1']);
    assert.deepEqual(actual.sampleOrder, result.samples); assert.deepEqual(actual.featureOrder, result.taxa);
    close(actual.totalInertia, result.test.totalSS);
    const baseline = analyzeAbundanceComparison(input, { groupField: 'group' });
    assert.deepEqual(result.test, baseline.test); assert.deepEqual(result.distances, baseline.distances);
    assert.deepEqual(result.permutation, baseline.permutation);
    for (let i = 0; i < result.samples.length; i++) for (let j = 0; j < i; j++) {
      close(Math.hypot(...actual.coordinates[i].map((x, axis) => x - actual.coordinates[j][axis])), result.distances.hellinger[i][j]);
    }
    const scaled = structuredClone(input); scaled.table.counts = scaled.table.counts.map(row => row.map((value, i) => value === null ? null : value * (i + 1)));
    assert.deepEqual(analyzeAbundanceComparison(scaled, { ...ordination, groupField: 'group' }).ordination, actual);
  });
  it('has an explicit finite no-variation result even when only one observed taxon remains', () => {
    for (const input of [dataset([[1, 1], [2, 2], [3, 3]]), dataset([[1, 0], [2, 0]])]) {
      const result = analyzeAbundanceComparison(input, ordination).ordination!;
      assert.equal(result.status, 'no-variation'); assert.equal(result.totalInertia, 0); assert.equal(result.residualInertia, 0);
      assert.equal(result.positiveAxes, 0); assert.deepEqual(result.eigenvalues, [0, 0, 0]);
      assert.deepEqual(result.explainedInertia, [null, null, null]);
      result.coordinates.forEach(row => assert.deepEqual(row, [0, 0, 0]));
      assert.ok(!JSON.stringify(result).includes('NaN'));
    }
  });
  it('requires an explicit Hellinger metric and bounded dimensions together', () => {
    for (const value of [
      { ordinationDimensions: 2 }, { ordinationMetric: 'hellinger' },
      { ordinationDimensions: 2, ordinationMetric: 'bray-curtis' },
      { ordinationDimensions: '2', ordinationMetric: 'hellinger' },
      { ordinationDimensions: 1, ordinationMetric: 'hellinger' },
      { ordinationDimensions: 4, ordinationMetric: 'hellinger' },
      { ordinationDimensions: undefined, ordinationMetric: undefined },
      { ordinationDimensions: null, ordinationMetric: null },
    ]) assert.throws(() => resolveAbundanceComparisonOptions(value), /Ordination requires/);
    assert.deepEqual(resolveAbundanceComparisonOptions(), { groupField: null, permutationBlock: null, permutations: 199, seed: 42 });
  });
});

describe('portable Hellinger ordination evidence', () => {
  const options = { ordinationDimensions: 3, ordinationMetric: 'hellinger', groupField: 'group' } as const;
  it('preserves a version-1 fingerprint captured before ordination was implemented', async () => {
    const input: AbundanceDataset = { format: 'phage-explorer-abundance', version: 2, name: 'Legacy Hellinger record', units: 'counts',
      source: { kind: 'local', description: 'Independent legacy control', reference: null },
      table: { taxa: ['A', 'B'], samples: ['S1', 'S2'], counts: [[1, 0], [0, 1]] }, metadata: [] };
    const result = analyzeAbundanceComparison(input), record = await createAbundanceComparisonRecord(input, result);
    assert.equal(record.method.version, '1'); assert.equal(Object.hasOwn(result, 'ordination'), false);
    assert.equal(record.cacheKey, '7a55fce5d8f642b61fef377d0926f21ae08903545082caafc6db18cf2c66730b');
    assert.equal(record.resultId, 'a0310f5f9026ad19e515798f780376ea8f4d4cedc8930c0360b4d8f726984318');
    assert.equal(serializeAnalysisRecord((await replayAbundanceComparison(serializeAnalysisRecord(record))).record), serializeAnalysisRecord(record));
    assert.ok(!exportAbundanceComparisonTsv(record).includes('ordination_axis'));
  });
  it('replays complete version-2 geometry and exports every coordinate/loading through standalone replay', async () => {
    const input = fixture(); input.table.samples[0] = '=private'; input.metadata[0].sampleId = '=private';
    const result = analyzeAbundanceComparison(input, options), record = await createAbundanceComparisonRecord(input, result);
    const content = serializeAnalysisRecord(record), replay = await replayAbundanceComparison(content);
    assert.equal(record.method.version, '2'); assert.deepEqual(replay.result, result); assert.equal(serializeAnalysisRecord(replay.record), content);
    const tsv = exportAbundanceComparisonTsv(record), standalone = await replayAnalysisRecord(content, 'tsv');
    assert.equal(standalone.exportText, tsv); assert.equal(standalone.record.resultId, record.resultId);
    const scores = tsv.split('ordination_sample\taxis\thellinger_coordinate\tgroup\tblock\n')[1].split('\nordination_taxon')[0].split('\n');
    assert.equal(scores.length, 12);
    assert.ok(scores[0].startsWith('\'"=private"\t1\t')); assert.ok(!tsv.includes('\n=private'));
    const loadings = tsv.split('ordination_axis\ttaxon\tloading\n')[1].trimEnd().split('\n');
    assert.equal(loadings.length, 6); assert.ok(tsv.includes('covariance_eigenvalue\thellinger_inertia\texplained_inertia_fraction'));
    assert.ok(tsv.includes('featureOrder')); assert.ok(tsv.includes('residualInertia'));
    assert.ok(tsv.includes('Numerical verification')); assert.ok(tsv.includes('original_value'));
    const zero = dataset([[1], [2]]), zeroRecord = await createAbundanceComparisonRecord(zero,
      analyzeAbundanceComparison(zero, { ordinationMetric: 'hellinger', ordinationDimensions: 2 }));
    assert.ok(exportAbundanceComparisonTsv(zeroRecord).includes('1\t0\t0\t\n'));
  });
  it('rejects fully rehashed coordinate, loading, metric, source-order, eigenvalue and provenance tampering', async () => {
    const input = fixture(), result = analyzeAbundanceComparison(input, options), record = await createAbundanceComparisonRecord(input, result);
    const value = (copy: typeof record) => copy.fields.comparison.value as unknown as AbundanceComparisonResult;
    for (const mutate of [
      (copy: typeof record) => { value(copy).ordination!.coordinates[0][0] += .1; },
      (copy: typeof record) => { value(copy).ordination!.loadings[0][0] += .1; },
      (copy: typeof record) => { value(copy).ordination!.mean[0] += .1; },
      (copy: typeof record) => { value(copy).ordination!.eigenvalues[0] += .1; },
      (copy: typeof record) => { value(copy).ordination!.axisInertia[0] += .1; },
      (copy: typeof record) => { value(copy).ordination!.explainedInertia[0] = .999; },
      (copy: typeof record) => { value(copy).ordination!.sampleOrder.reverse(); },
      (copy: typeof record) => { value(copy).ordination!.featureOrder.reverse(); },
      (copy: typeof record) => { value(copy).ordination!.residualInertia += .1; },
      (copy: typeof record) => { value(copy).ordination!.solver.tolerance = .01; },
      (copy: typeof record) => { (value(copy).ordination as unknown as { metric: string }).metric = 'bray-curtis'; },
      (copy: typeof record) => { copy.parameters.ordinationMetric = 'bray-curtis'; },
      (copy: typeof record) => { copy.parameters.ordinationDimensions = 2; },
      (copy: typeof record) => { copy.method.version = '1'; },
      (copy: typeof record) => { copy.references.at(-1)!.description = 'forged geometry'; },
      (copy: typeof record) => { (copy.inputs[0].data as unknown as AbundanceDataset).metadata[0].group = 'changed'; },
      (copy: typeof record) => { delete value(copy).ordination; },
    ]) {
      const copy = structuredClone(record); mutate(copy);
      const forged = await createAnalysisRecord(copy);
      await assert.rejects(replayAbundanceComparison(serializeAnalysisRecord(forged)));
      assert.throws(() => exportAbundanceComparisonTsv(forged));
    }
  });
});

describe('portable community comparison evidence', () => {
  it('binds complete source and design, replays freshly and keeps demo distinct', async () => {
    const input = fixture(), result = analyzeAbundanceComparison(input, { groupField: 'group', seed: 0 });
    const record = await createAbundanceComparisonRecord(input, result);
    const restored = await replayAbundanceComparison(serializeAnalysisRecord(record));
    assert.deepEqual(restored.result, result); assert.deepEqual(restored.dataset, input); assert.equal(restored.record.resultId, record.resultId);
    assert.equal(record.fields.comparison.kind, 'fitted-estimate');
    const demo = { ...input, source: { ...input.source, kind: 'demo' as const } };
    const teaching = await createAbundanceComparisonRecord(demo, analyzeAbundanceComparison(demo, result.options));
    assert.equal(teaching.fields.comparison.kind, 'demo'); assert.notEqual(teaching.cacheKey, record.cacheKey);
  });
  it('rejects stale results and correctly rehashed forged distances, tests, metadata or methods', async () => {
    const input = fixture(), result = analyzeAbundanceComparison(input, { groupField: 'group' });
    const record = await createAbundanceComparisonRecord(input, result);
    for (const mutate of [
      (copy: typeof record) => { (copy.fields.comparison.value as unknown as typeof result).test.pvalue = .0001; },
      (copy: typeof record) => { (copy.fields.comparison.value as unknown as typeof result).distances.hellinger[0][1] = .999; },
      (copy: typeof record) => { (copy.inputs[0].data as unknown as AbundanceDataset).metadata[0].group = 'changed'; },
      (copy: typeof record) => { copy.method.implementation = 'invented estimator'; },
      (copy: typeof record) => { copy.method.version = '999'; },
      (copy: typeof record) => { copy.references[0].description = 'invented reference'; },
      (copy: typeof record) => { (copy as unknown as Record<string, unknown>).confidence = { calibrated: true, pvalue: .0001 }; },
    ]) {
      const copy = structuredClone(record); mutate(copy); const forged = await createAnalysisRecord(copy);
      await assert.rejects(replayAbundanceComparison(serializeAnalysisRecord(forged)));
    }
    // Change a mixed sample's composition, not just the depth of a pure sample.
    input.table.counts[0][1] = 1;
    await assert.rejects(createAbundanceComparisonRecord(input, result), /differs from freshly/);
  });
  it('exports every ordered distance, original missing/zero value, attribution and formula-safe label', async () => {
    const input = fixture(); input.table.samples[0] = '=private'; input.metadata[0].sampleId = '=private';
    input.table.samples.push('unobserved'); input.table.counts[0].push(null); input.table.counts[1].push(0);
    const result = analyzeAbundanceComparison(input, { groupField: 'group' });
    const record = await createAbundanceComparisonRecord(input, result), tsv = exportAbundanceComparisonTsv(record);
    const matrix = tsv.split('sample_a\tsample_b\tbray_curtis_relative\thellinger\n')[1].split('\nexcluded_sample')[0].split('\n');
    assert.equal(matrix.length, 16);
    assert.ok(tsv.includes('\'"=private"')); assert.ok(!tsv.includes('\n=private'));
    assert.ok(tsv.includes('\'"unobserved"\t\'"T0"\t\n')); assert.ok(tsv.includes('\'"unobserved"\t\'"T1"\t0\n'));
    assert.ok(tsv.includes('Numerical verification')); assert.ok(tsv.includes('assignmentsPossible'));
    const wrong = structuredClone(record); (wrong.fields.comparison.value as unknown as typeof result).test.pvalue = 0;
    assert.throws(() => exportAbundanceComparisonTsv(wrong), /differs from freshly/);
  });
});
