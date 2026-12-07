import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { analyzeAbundanceComparison, createAbundanceComparisonRecord, replayAbundanceComparison,
  exportAbundanceComparisonTsv, resolveAbundanceComparisonOptions } from './abundance-comparison';
import { createAnalysisRecord, serializeAnalysisRecord } from '../analysis-result';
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
