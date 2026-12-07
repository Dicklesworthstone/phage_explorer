import { describe, test } from 'bun:test';
import assert from 'node:assert/strict';
import { fitNonnegativeTreeBranches } from './phylogeny-branch-fit';
import { createAlignedPhylogenyExperiment, createPangenomePhylogenyExperiment, inferAlignedPhylogeny,
  neighborJoining, replayAlignedPhylogenyExperiment, resolvePhylogenyOptions,
  type NeighborJoiningTree, type PhylogenySource } from './aligned-phylogeny';
import { rootAlignedPhylogenyExperiment, replayRootedPhylogenyExperiment,
  createRootedAncestralExperiment, replayRootedAncestralExperiment } from './phylogeny-rooting';
import { prepareRootedTemporalDataset } from './phylogeny-temporal';
import { buildAlignmentPangenome, createAlignmentPangenomeRecord, parsePangenomeInput } from './alignment-pangenome';
import { createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord } from '../analysis-result';
import { exportPhylogeny } from './phylogeny-export';

const near = (actual: number, expected: number, tolerance = 1e-10) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
const refit = 'nonnegative-least-squares' as const;
const source: PhylogenySource = { name: 'Nested synthetic changes', kind: 'demo',
  reference: 'Hand-counted eight-column alignment: AB and BC each differ once; AC differs twice.',
  fasta: '>A\nAAAAAAAA\n>B\nAAAAAAAC\n>C\nAAAAAACC\n' };
const rootDecision = { outgroup: ['A'], fractionFromOutgroup: 0.5,
  evidence: 'Synthetic date-independent outgroup and half-edge placement for handoff verification.', dateIndependent: true as const };
const budget = () => {
  let operations = 0;
  return (work: number) => { operations += work; if (operations > 100000000) throw new Error('Independent test work budget exceeded.'); };
};
function leafLengths(tree: NeighborJoiningTree): Record<string, number> {
  return Object.fromEntries(tree.edges.flatMap(edge => {
    const label = tree.nodes[edge.a].label ?? tree.nodes[edge.b].label;
    return label === null ? [] : [[label, edge.length]];
  }));
}
// Independent Floyd-Warshall oracle on the NONNEGATIVE fitted tree.
function paths(tree: NeighborJoiningTree, taxa: string[]): number[][] {
  const matrix = tree.nodes.map((_, i) => tree.nodes.map((__, j) => i === j ? 0 : Infinity));
  for (const edge of tree.edges) matrix[edge.a][edge.b] = matrix[edge.b][edge.a] = edge.length;
  for (let k = 0; k < matrix.length; k++) for (let i = 0; i < matrix.length; i++) for (let j = 0; j < matrix.length; j++) {
    matrix[i][j] = Math.min(matrix[i][j], matrix[i][k] + matrix[k][j]);
  }
  return taxa.map(a => taxa.map(b => matrix[tree.nodes.find(node => node.label === a)!.id][tree.nodes.find(node => node.label === b)!.id]));
}

describe('explicit fixed-topology nonnegative branch estimation', () => {
  test('solves the analytic boundary optimum instead of clipping a negative NJ limb', () => {
    const taxa = ['A', 'B', 'C'], distances = [[0, 1, 1], [1, 0, 4], [1, 4, 0]];
    const original = neighborJoining(taxa, distances), before = JSON.stringify(original);
    const accepted = fitNonnegativeTreeBranches(original, taxa, distances, budget());
    assert.deepEqual(leafLengths(original), { A: -1, B: 2, C: 2 });
    const fitted = leafLengths(accepted.tree);
    near(fitted.A, 0); near(fitted.B, 5 / 3); near(fitted.C, 5 / 3);
    // A=0 gives exact normal equations 2B+C=5 and B+2C=5. Clipped NJ
    // would keep B=C=2 and SSE=2; the constrained optimum has SSE=4/3.
    near(accepted.fit.sumSquaredResiduals, 4 / 3); near(accepted.fit.residualRMSE, 2 / 3);
    near(accepted.fit.originalResidualRMSE, 0);
    assert.equal(accepted.fit.originalNegativeEdges, 1);
    assert.deepEqual(accepted.fit.originalEdges, original.edges);
    assert.equal(JSON.stringify(original), before);
    assert.deepEqual(accepted.tree.edges.map(({ a, b }) => [a, b]), original.edges.map(({ a, b }) => [a, b]));
    assert.ok(accepted.fit.certificate.normalizedStationarity < 1e-12);
    assert.equal(accepted.fit.certificate.normalizedDualViolation, 0);
  });
  test('recovers all independently specified paths of an additive five-taxon tree', () => {
    const taxa = ['A', 'B', 'C', 'D', 'E'];
    // Pendant A=2,B=3,C=4,D=2,E=1; the two internal branches are 3 and 2.
    const distances = [[0,5,9,9,8],[5,0,10,10,9],[9,10,0,8,7],[9,10,8,0,3],[8,9,7,3,0]];
    const result = fitNonnegativeTreeBranches(neighborJoining(taxa, distances), taxa, distances, budget());
    const inferred = paths(result.tree, taxa);
    distances.forEach((row, i) => row.forEach((distance, j) => near(inferred[i][j], distance)));
    near(result.fit.sumSquaredResiduals, 0);
    assert.ok(result.tree.edges.every(edge => edge.length >= 0));
  });
  test('handles all 64 supported taxa and a star with multiple unresolved branches', () => {
    const taxa = Array.from({ length: 64 }, (_, i) => `T${String(i).padStart(2, '0')}`);
    const distances = taxa.map((_, i) => taxa.map((__, j) => i === j ? 0 : 2));
    const result = fitNonnegativeTreeBranches(neighborJoining(taxa, distances), taxa, distances, budget());
    assert.equal(result.fit.pairs, 2016); near(result.fit.residualRMSE, 0, 1e-8);
    const lengths = leafLengths(result.tree);
    for (const id of taxa) near(lengths[id], 1, 1e-8);
    for (const edge of result.tree.edges) if (result.tree.nodes[edge.a].label === null && result.tree.nodes[edge.b].label === null) near(edge.length, 0, 1e-8);
  });
  test('respects taxa permutation and tiny/large distance scaling without mutating evidence', () => {
    const taxa = ['A', 'B', 'C'], matrix = [[0, 1, 1], [1, 0, 4], [1, 4, 0]], order = [2, 0, 1];
    const original = JSON.stringify(matrix);
    const baseline = fitNonnegativeTreeBranches(neighborJoining(taxa, matrix), taxa, matrix, budget());
    const ids = order.map(i => taxa[i]), permuted = order.map(i => order.map(j => matrix[i][j]));
    const reordered = fitNonnegativeTreeBranches(neighborJoining(ids, permuted), ids, permuted, budget());
    for (const id of taxa) near(leafLengths(reordered.tree)[id], leafLengths(baseline.tree)[id]);
    for (const scale of [1e-12, 1e-7, 1000]) {
      const distances = matrix.map(row => row.map(value => value * scale));
      const fitted = fitNonnegativeTreeBranches(neighborJoining(taxa, distances), taxa, distances, budget());
      for (const id of taxa) near(leafLengths(fitted.tree)[id] / scale, leafLengths(baseline.tree)[id]);
      near(fitted.fit.sumSquaredResiduals / scale ** 2, 4 / 3);
    }
    assert.equal(JSON.stringify(matrix), original);
  });
  test('preserves an all-zero tree, rejects negative distances and obeys the caller work budget', () => {
    const taxa = ['A', 'B', 'C'], matrix = taxa.map(() => [0, 0, 0]), tree = neighborJoining(taxa, matrix);
    const fitted = fitNonnegativeTreeBranches(tree, taxa, matrix, budget());
    assert.ok(fitted.tree.edges.every(edge => edge.length === 0));
    assert.equal(fitted.fit.iterations, 0); assert.equal(fitted.fit.residualRMSE, 0);
    assert.throws(() => fitNonnegativeTreeBranches(tree, taxa, matrix, () => { throw new Error('Stopped work budget'); }), /Stopped work budget/);
    for (const invalid of [[[0,1,0],[0,0,0],[0,0,0]], [[0,-1e-15,0],[-1e-15,0,0],[0,0,0]]]) {
      assert.throws(() => fitNonnegativeTreeBranches(tree, taxa, invalid, budget()), /symmetric nonnegative/);
    }
  });
});

describe('source-backed refit, rooting, replay and export', () => {
  test('fits hand-counted JC69 distances and retains the unchanged default NJ record', async () => {
    const legacy = await createAlignedPhylogenyExperiment(source, { distance: 'jc69' });
    const explicitNj = await createAlignedPhylogenyExperiment(source, { distance: 'jc69', branchLengths: 'nj' });
    assert.equal(serializeAnalysisRecord(explicitNj.record), serializeAnalysisRecord(legacy.record));
    assert.equal(legacy.record.method.version, '1.0.0'); assert.equal(legacy.result.branchFit, undefined);
    const fitted = await createAlignedPhylogenyExperiment(source, { distance: 'jc69', branchLengths: refit });
    assert.equal(fitted.record.method.version, '7.0.0');
    const short = -.75 * Math.log(5 / 6), long = -.75 * Math.log(2 / 3), lengths = leafLengths(fitted.result.tree);
    near(lengths.A, (short + long) / 3); near(lengths.C, (short + long) / 3); near(lengths.B, 0);
    near(fitted.result.branchFit!.sumSquaredResiduals, (long - 2 * short) ** 2 / 3);
    assert.equal(fitted.result.branchFit!.originalNegativeEdges, 1);
    assert.deepEqual(fitted.result.distances, legacy.result.distances);
    assert.deepEqual(await replayAlignedPhylogenyExperiment(serializeAnalysisRecord(fitted.record)), fitted);
    assert.throws(() => resolvePhylogenyOptions({ branchLengths: 'clip' as 'nj' }), /Choose nj/);
  });
  test('refits every bootstrap sample and preserves source exclusions and block resampling', async () => {
    const input = { ...source, fasta: '>A\nAAAAAAAA\n>B\nAAAAAAAA\n>C\nCCCCCCCC\n>D\nCCCCCCCC\n' };
    const experiment = await createAlignedPhylogenyExperiment(input, { branchLengths: refit, bootstrap: 20, seed: 7,
      bootstrapBlockSize: 2, excludedRegions: [{ start: 2, end: 3 }] });
    assert.equal(experiment.result.branchFit!.bootstrapFits, 20);
    assert.equal(experiment.result.bootstrap.supportAvailable, true);
    assert.equal(experiment.result.splits.length, 1); assert.deepEqual(experiment.result.splits[0].side, ['A', 'B']);
    near(experiment.result.splits[0].length, 1); assert.equal(experiment.result.splits[0].support, 1);
    assert.equal(experiment.result.usedSites, 7);
    assert.deepEqual(await replayAlignedPhylogenyExperiment(serializeAnalysisRecord(experiment.record)), experiment);
    const rooted = await rootAlignedPhylogenyExperiment(serializeAnalysisRecord(experiment.record), { ...rootDecision, outgroup: ['A', 'B'] });
    assert.equal(rooted.record.method.version, '7.0.0');
    assert.deepEqual(await replayRootedPhylogenyExperiment(serializeAnalysisRecord(rooted.record)), rooted);
  });
  test('unlocks explicit rooting and conditional ancestors while retaining original signed NJ evidence', async () => {
    const legacy = await createAlignedPhylogenyExperiment(source, { distance: 'jc69' });
    await assert.rejects(rootAlignedPhylogenyExperiment(serializeAnalysisRecord(legacy.record), rootDecision), /Negative NJ limbs/);
    const fitted = await createAlignedPhylogenyExperiment(source, { distance: 'jc69', branchLengths: refit });
    const rooted = await rootAlignedPhylogenyExperiment(serializeAnalysisRecord(fitted.record), rootDecision);
    const content = serializeAnalysisRecord(rooted.record);
    assert.equal(rooted.record.method.version, '7.0.0'); near(rooted.result.distancePreservation.maxAbsoluteDifference, 0);
    assert.deepEqual(await replayRootedPhylogenyExperiment(content), rooted);
    const ancestors = await createRootedAncestralExperiment(content, 'Synthetic alignment; unrestricted reuse.');
    assert.ok(Number.isFinite(ancestors.result.logLikelihood)); assert.match(ancestors.input.tree.method, /nonnegative least-squares/);
    assert.deepEqual(await replayRootedAncestralExperiment(serializeAnalysisRecord(ancestors.record)), ancestors);
    const temporal = await prepareRootedTemporalDataset(content, { name: 'Synthetic dated cohort', kind: 'demo',
      description: 'Hand-supplied dates for a handoff test.', reference: 'Synthetic notebook', license: 'Unrestricted reuse', dateIndependent: true,
      sampleTable: 'sampleId,collectionDate,dateSource\nA,2020,notebook\nB,2021,notebook\nC,2022,notebook\n' });
    assert.equal(temporal.dataset.tree.newick, rooted.result.newick); assert.match(temporal.dataset.tree.method, /nonnegative least-squares/);
    await assert.rejects(rootAlignedPhylogenyExperiment(serializeAnalysisRecord(fitted.record), { ...rootDecision, outgroup: ['B'] }), /zero length|numerically zero/);
  });
  test('reconstructs and refits a pangenome parent, including the explicit root', async () => {
    const input = parsePangenomeInput(source.fasta, source.name);
    const graph = buildAlignmentPangenome(input, { alignment: 'provided', referenceId: 'A' });
    const parent = await createAlignmentPangenomeRecord(input, graph);
    const experiment = await createPangenomePhylogenyExperiment({ name: source.name, reference: source.reference,
      experiment: serializeAnalysisRecord(parent) }, { distance: 'jc69', branchLengths: refit });
    assert.equal(experiment.record.method.version, '8.0.0'); assert.equal(experiment.pangenome!.parentResultId, parent.resultId);
    assert.equal(experiment.result.branchFit!.originalNegativeEdges, 1);
    assert.deepEqual(await replayAlignedPhylogenyExperiment(serializeAnalysisRecord(experiment.record)), experiment);
    const rooted = await rootAlignedPhylogenyExperiment(serializeAnalysisRecord(experiment.record), rootDecision);
    assert.equal(rooted.record.method.version, '8.0.0');
    assert.deepEqual(await replayRootedPhylogenyExperiment(serializeAnalysisRecord(rooted.record)), rooted);
  });
  test('exports original and accepted lengths with residuals and numerical certificate', async () => {
    const experiment = await createAlignedPhylogenyExperiment(source, { distance: 'jc69', branchLengths: refit });
    const text = exportPhylogeny(experiment, 'branches-tsv');
    assert.ok(text.includes(`# result_id\t${experiment.record.resultId}\n`));
    assert.ok(text.includes('# branch_lengths\tnonnegative-least-squares\n'));
    assert.ok(text.includes('# original_nj_rmse\t')); assert.ok(text.includes('# fit_certificate_json\t'));
    const rows = text.trim().split('\n').filter(line => !line.startsWith('#')).map(line => line.split('\t'));
    assert.equal(rows[0][4], 'original_nj_length'); assert.equal(rows.length, 4);
    const b = rows.slice(1).find(row => row[2] === '"B"' || row[3] === '"B"')!;
    assert.ok(Number(b[4]) < 0); assert.equal(Number(b[5]), 0); near(Number(b[6]), -Number(b[4]));
    assert.ok(!exportPhylogeny(experiment, 'newick').includes(':-'));
  });
  test('rejects independently rehashed false refit results and missing estimator declarations', async () => {
    const experiment = await createAlignedPhylogenyExperiment(source, { distance: 'jc69', branchLengths: refit });
    const saved = structuredClone(experiment.record), field = saved.fields.phylogeny;
    assert.equal(field.kind, 'sequence-score');
    (field.value as unknown as { branchFit: { originalNegativeEdges: number } }).branchFit.originalNegativeEdges = 0;
    const forged = await createAnalysisRecord({ method: saved.method, seed: saved.seed, inputs: saved.inputs,
      parameters: saved.parameters, references: saved.references, fields: saved.fields });
    await assert.rejects(replayAlignedPhylogenyExperiment(serializeAnalysisRecord(forged)), /differs/);
    const { branchLengths: _branchLengths, ...parameters } = experiment.record.parameters;
    const missing = await createAnalysisRecord({ method: experiment.record.method, seed: experiment.record.seed,
      inputs: experiment.record.inputs, parameters, references: experiment.record.references, fields: experiment.record.fields });
    await assert.rejects(replayAlignedPhylogenyExperiment(serializeAnalysisRecord(missing)), /explicit nonnegative/);
  });
  test('requires full canonical fitted records and parents, including claims outside checksum fields', async () => {
    const direct = await createAlignedPhylogenyExperiment(source, { distance: 'jc69', branchLengths: refit });
    const unknownClaim = (record: unknown) => JSON.stringify({ ...record as object, biologicalConfidence: 'independently validated' });
    const forged = unknownClaim(direct.record);
    await parseAnalysisRecord(forged); // Existing checksums deliberately ignore unknown top-level fields.
    await assert.rejects(replayAlignedPhylogenyExperiment(forged), /differs/);
    const rooted = await rootAlignedPhylogenyExperiment(serializeAnalysisRecord(direct.record), rootDecision);
    await assert.rejects(replayRootedPhylogenyExperiment(unknownClaim(rooted.record)), /differs/);
    const input = parsePangenomeInput(source.fasta, source.name);
    const parent = await createAlignmentPangenomeRecord(input, buildAlignmentPangenome(input, { alignment: 'provided', referenceId: 'A' }));
    const pangenome = { name: source.name, reference: source.reference, experiment: serializeAnalysisRecord(parent) };
    const linked = await createPangenomePhylogenyExperiment(pangenome, { distance: 'jc69', branchLengths: refit });
    await assert.rejects(replayAlignedPhylogenyExperiment(unknownClaim(linked.record)), /differs/);
    const linkedRoot = await rootAlignedPhylogenyExperiment(serializeAnalysisRecord(linked.record), rootDecision);
    await assert.rejects(replayRootedPhylogenyExperiment(unknownClaim(linkedRoot.record)), /differs/);
    await assert.rejects(createPangenomePhylogenyExperiment({ ...pangenome, experiment: unknownClaim(parent) },
      { distance: 'jc69', branchLengths: refit }), /canonical pangenome parent/);
  });
  test('zero-distance bootstrap results remain unresolved after the explicit fit', () => {
    const result = inferAlignedPhylogeny('>A\nAAAA\n>B\nAAAA\n>C\nAAAA\n>D\nAAAA\n', { branchLengths: refit, bootstrap: 20 });
    assert.equal(result.branchFit!.bootstrapFits, 20); assert.equal(result.splits.length, 0);
    assert.equal(result.zeroEdges, 5); assert.equal(result.distanceResidualRMSE, 0);
  });
  test('does not turn a fitted star resolution into a positive root-placement claim', async () => {
    const experiment = await createAlignedPhylogenyExperiment({ ...source, fasta: '>A\nCAAA\n>B\nACAA\n>C\nAACA\n>D\nAAAC\n' }, { branchLengths: refit });
    assert.equal(experiment.result.splits.length, 0);
    await assert.rejects(rootAlignedPhylogenyExperiment(serializeAnalysisRecord(experiment.record),
      { ...rootDecision, outgroup: ['A', 'B'] }), /zero length|numerically zero/);
  });
  test('aborts the complete inference when repeated refits exhaust the shared work budget', () => {
    const fasta = Array.from({ length: 64 }, (_, i) => `>T${String(i).padStart(2, '0')}\n${'A'.repeat(i)}C${'A'.repeat(63 - i)}`).join('\n');
    assert.throws(() => inferAlignedPhylogeny(fasta, { bootstrap: 200, branchLengths: refit }), /branch fitting and bootstrap exceed the computation budget/);
  });
});
