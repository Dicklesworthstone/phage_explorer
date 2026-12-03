import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { analyzeCoalescentSkyline, createSkylineExperiment, exportSkylineTsv,
  replaySkylineExperiment, resolveSkylineOptions } from './coalescent-skyline';
import { createDatedTreeRecord, fitDatedTree, type DatedNode, type DatedTreeResult } from './strict-clock';
import { createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';
import type { TemporalDataset } from './temporal-signal';
import { createAlignedPhylogenyExperiment } from './aligned-phylogeny';
import { rootAlignedPhylogenyExperiment } from './phylogeny-rooting';
import { createRootedTemporalExperiment, createRootedDatingExperiment } from './phylogeny-temporal';

const close = (actual: number, expected: number, tolerance = 1e-9): void =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);

/** A dated genealogy is the independently specified numerical input for unit tests,
 * not an assertion that arbitrary fields pass portable-parent verification. */
function chronology(rows: Array<[id: string, parent: string | null, date: number]>): DatedTreeResult {
  const parents = new Map(rows.map(([id, parent, date]) => [id, { parent, date }]));
  const internal = new Set(rows.map(([, parent]) => parent));
  const nodes: DatedNode[] = rows.map(([id, parentId, date]) => {
    const duration = parentId === null ? 0 : date - parents.get(parentId)!.date;
    return { id, parentId, label: id, isTip: !internal.has(id), date, dateRange: internal.has(id) ? null : { lower: date, upper: date },
      dateSource: internal.has(id) ? null : 'Independent test chronology', sourceLength: duration * .01,
      fittedLength: duration * .01, residual: 0, duration, atDateBound: false };
  });
  return { options: { rateMode: 'fixed', fixedRate: .01, rateSource: 'Exact mathematical fixture', minimumRate: 1e-10, maximumRate: 1, maxIterations: 10000 },
    status: 'fitted', reason: null, rate: .01, rootDate: rows.find(([, parent]) => parent === null)![2], nodes,
    sumSquaredResiduals: 0, rootMeanSquaredResidual: 0, normalizedResidual: 0,
    exactTips: nodes.filter(node => node.isTip).length, intervalTips: 0,
    zeroDurationBranches: nodes.filter(node => node.parentId && node.duration === 0).length,
    certificate: { converged: true, iterations: 0, conditionNumber: 1, primalViolation: 0,
      stationarity: 0, complementarity: 0, roundoffAdjustment: 0 },
    clockValidated: false, uncertainty: 'not-estimated', warnings: ['Synthetic hand-derived calendar dates, not empirical evidence.'] };
}
function contemporaneous(): DatedTreeResult {
  return chronology([['R', null, 2015], ['X', 'R', 2018], ['A', 'X', 2020], ['B', 'X', 2020], ['C', 'R', 2020]]);
}
function serial(): DatedTreeResult {
  // Backwards: D(2006), C(2004), B(2002), Y(2001), A(2000), X(1998), R(1990).
  // Exposure until Y is
  // 0*2 + 1*2 + 3*1 = 5; Y->X is 1*1 + 3*2 = 7; X->R is 1*8 = 8.
  return chronology([['R', null, 1990], ['X', 'R', 1998], ['A', 'X', 2000], ['B', 'X', 2002],
    ['Y', 'R', 2001], ['C', 'Y', 2004], ['D', 'Y', 2006]]);
}

describe('conditional serial-sample coalescent skyline', () => {
  it('matches the independent contemporaneous three-tip exposure oracle without a unit floor', () => {
    const result = analyzeCoalescentSkyline(contemporaneous());
    assert.deepEqual(result.groups.map(group => [group.startTime, group.endTime, group.coalescentEvents, group.populationScaleYears]),
      [[0, 2, 1, 6], [2, 5, 1, 3]]);
    assert.equal(result.totalLineagePairYears, 9);
    assert.equal(result.scale, 'Ne-times-generation-time'); assert.equal(result.units, 'years');
    assert.equal(result.model, 'haploid-kingman'); assert.equal(result.coalescentModelValidated, false);
    const tiny = chronology([['R', null, 0], ['A', 'R', .1], ['B', 'R', .1]]);
    close(analyzeCoalescentSkyline(tiny).groups[0].populationScaleYears!, .1);
  });
  it('integrates sampled lineages only after their collection dates and never fabricates sample-ended estimates', () => {
    const result = analyzeCoalescentSkyline(serial());
    assert.deepEqual(result.groups.map(group => group.populationScaleYears), [5, 7, 8]);
    assert.deepEqual(result.groups.map(group => [group.startTime, group.endTime]), [[0, 5], [5, 8], [8, 16]]);
    assert.equal(result.totalLineagePairYears, 20);
    assert.deepEqual(result.events.map(event => [event.date, event.lineagesBeforeSamples, event.lineagesAfterSamples,
      event.lineagesAfterCoalescence, event.lineagePairYears]), [
      [2006, 0, 1, 1, 0], [2004, 1, 2, 2, 0], [2002, 2, 3, 3, 2], [2001, 3, 3, 2, 3],
      [2000, 2, 3, 3, 1], [1998, 3, 3, 2, 6], [1990, 2, 2, 1, 8],
    ]);
    for (const event of result.events) assert.equal(event.lineagesAfterCoalescence,
      event.lineagesBeforeSamples + event.sampleNodeIds.length - event.coalescentNodeIds.length);
    assert.equal(result.events.at(-1)!.lineagesAfterCoalescence, 1);
    assert.equal(result.coalescentEvents, result.tipCount - 1);
  });
  it('maximizes the grouped likelihood using exposure per event, including the final partial group', () => {
    const result = analyzeCoalescentSkyline(serial(), { eventsPerGroup: 2 });
    assert.deepEqual(result.groups.map(group => [group.coalescentEvents, group.lineagePairYears, group.populationScaleYears]), [[2, 12, 6], [1, 8, 8]]);
    const whole = analyzeCoalescentSkyline(serial(), { eventsPerGroup: 127 });
    assert.equal(whole.groups.length, 1); close(whole.groups[0].populationScaleYears!, 20 / 3);
    const logLikelihood = (theta: number) => -3 * Math.log(theta) - 20 / theta;
    assert.ok(logLikelihood(20 / 3) > logLikelihood(20 / 3 * .9));
    assert.ok(logLikelihood(20 / 3) > logLikelihood(20 / 3 * 1.1));
  });
  it('keeps equal-time coalescences atomic without jitter or arbitrary zero-width groups', () => {
    const tree = chronology([['R', null, 2010], ['X', 'R', 2015], ['A', 'X', 2020], ['B', 'X', 2020],
      ['Y', 'R', 2015], ['C', 'Y', 2020], ['D', 'Y', 2020]]);
    const result = analyzeCoalescentSkyline(tree);
    assert.equal(result.tiedCoalescentDates, 1);
    assert.deepEqual(result.groups.map(group => [group.startTime, group.endTime, group.coalescentEvents, group.populationScaleYears]),
      [[0, 5, 2, 15], [5, 10, 1, 5]]);
    assert.equal(result.groups[0].coalescentEvents, 2);
    assert.ok(result.warnings.some(warning => warning.includes('unresolved time ties')));
  });
  it('processes same-date sampled children before their ancestors and retains zero-exposure unavailability', () => {
    const tree = chronology([['R', null, 2000], ['X', 'R', 2001], ['A', 'X', 2001], ['B', 'X', 2001], ['C', 'R', 2000]]);
    const result = analyzeCoalescentSkyline(tree);
    assert.deepEqual(result.groups.map(group => [group.lineagePairYears, group.populationScaleYears, group.status]),
      [[0, null, 'zero-exposure'], [0, null, 'zero-exposure']]);
    assert.equal(result.zeroExposureGroups, 2);
    assert.deepEqual(result.events.map(event => event.lineagesAfterCoalescence), [1, 1]);
    assert.ok(result.warnings.some(warning => warning.includes('samples enter first')));
  });
  it('consumes tied nested binary ancestors descendants first even when input order is reversed', () => {
    const tree = chronology([['R', null, 2010], ['X', 'R', 2010], ['A', 'X', 2020], ['B', 'X', 2020], ['C', 'R', 2020]]);
    const result = analyzeCoalescentSkyline(tree);
    assert.deepEqual(result.groups[0].coalescentNodeIds, ['X', 'R']);
    assert.equal(result.groups[0].populationScaleYears, 15);
    tree.nodes.reverse(); assert.deepEqual(analyzeCoalescentSkyline(tree), result);
  });
  it('preserves exact input chronology and event counts under calendar translation and scaling', () => {
    const tree = serial(), before = structuredClone(tree), original = analyzeCoalescentSkyline(tree);
    const shifted = chronology(tree.nodes.map(node => [node.id, node.parentId, node.date + 1000]));
    const rescaled = chronology(tree.nodes.map(node => [node.id, node.parentId, 2006 + (node.date - 2006) * 2]));
    assert.deepEqual(analyzeCoalescentSkyline(shifted).groups.map(g => g.populationScaleYears), [5, 7, 8]);
    assert.deepEqual(analyzeCoalescentSkyline(rescaled).groups.map(g => g.populationScaleYears), [10, 14, 16]);
    original.groups[0].coalescentNodeIds.push('unrelated'); assert.deepEqual(tree, before);
  });
  it('refuses unresolved fits, polytomies, changed topology, reversed dates and unsupported groupings', () => {
    for (const options of [null, [], { eventsPerGroup: null }, { eventsPerGroup: 0 }, { eventsPerGroup: 128 }, { eventsPerGroup: 1.2 },
      { eventsPerGroup: Infinity }, { eventsPerGroup: '2' }, { confidence: .95 }]) assert.throws(() => resolveSkylineOptions(options));
    for (const change of [
      (tree: DatedTreeResult) => { tree.status = 'rate-boundary'; },
      (tree: DatedTreeResult) => { tree.certificate.converged = false; },
      (tree: DatedTreeResult) => { tree.rootDate = null; },
      (tree: DatedTreeResult) => { tree.nodes[2].date = 1900; },
      (tree: DatedTreeResult) => { tree.nodes[2].date = NaN; },
      (tree: DatedTreeResult) => { tree.nodes[1].parentId = 'absent'; },
      (tree: DatedTreeResult) => { tree.nodes[2].parentId = null; },
      (tree: DatedTreeResult) => { tree.nodes[1].id = tree.nodes[0].id; },
      (tree: DatedTreeResult) => { tree.nodes[1].isTip = true; },
      (tree: DatedTreeResult) => { tree.nodes[1].parentId = tree.nodes[1].id; },
    ]) { const tree = contemporaneous(); change(tree); assert.throws(() => analyzeCoalescentSkyline(tree)); }
    const polytomy = chronology([['R', null, 2000], ['A', 'R', 2002], ['B', 'R', 2003], ['C', 'R', 2004]]);
    assert.throws(() => analyzeCoalescentSkyline(polytomy), /Polytomies/);
  });
});

function dataset(kind: 'local' | 'demo' = 'local'): TemporalDataset {
  return { format: 'phage-explorer-temporal-signal', version: 1, name: 'Analytical serial quartet',
    source: { kind, description: 'Hand-derived synthetic branch/date fixture, not empirical data', reference: null, license: 'CC0' },
    tree: { newick: '((A:.02,B:.04)X:.08,(C:.03,D:.05)Y:.11)R;', units: 'substitutions/site', inferredWithoutDates: true,
      method: 'Independent arithmetic fixture', rooting: 'Known test root', alignmentProvenance: 'Synthetic tree with rate 0.01' },
    samples: ['A', 'B', 'C', 'D'].map((id, i) => ({ id, accession: null, collectionDate: 2000 + 2 * i,
      dateSource: 'Exact synthetic year', permutationGroup: null })) };
}
async function parent(kind: 'local' | 'demo' = 'local'): Promise<AnalysisRecord> {
  const data = dataset(kind); return createDatedTreeRecord(data, fitDatedTree(data));
}
const rehash = (record: AnalysisRecord) => createAnalysisRecord({ ...record,
  inputs: record.inputs.map(({ sha256: _sha, ...input }) => input) });

describe('portable verified skyline experiments', () => {
  it('fully replays a standalone dating parent and independently known skyline through export and import', async () => {
    const source = await parent(), result = await createSkylineExperiment(serializeAnalysisRecord(source));
    assert.deepEqual(result.parentRecord, source); assert.equal(result.temporal, null);
    assert.deepEqual(result.result.groups.map(group => group.populationScaleYears), [5, 7, 8]);
    assert.deepEqual(result.record.inputs[0].data, analysisJsonForTest(source));
    assert.equal(result.record.fields.skyline.kind, 'fitted-estimate'); assert.equal(result.record.seed, null);
    assert.deepEqual(await replaySkylineExperiment('\uFEFF' + serializeAnalysisRecord(result.record)), result);
    const lines = exportSkylineTsv(result.record).trim().split('\n');
    assert.equal(lines.length, 4); assert.match(lines[0], /Ne_times_generation_time_years/);
    assert.equal(lines[1].split('\t')[7], '5'); assert.equal(lines[1].split('\t')[10], source.resultId);
    assert.equal(lines[1].split('\t')[11], result.record.resultId);
  });
  it('retains synthetic evidence as demo and explicit limitations after replay', async () => {
    const result = await createSkylineExperiment(serializeAnalysisRecord(await parent('demo')), { eventsPerGroup: 2 });
    assert.equal(result.record.inputs[0].source, 'demo'); assert.equal(result.record.fields.skyline.kind, 'demo');
    assert.match(result.result.warnings[0], /Synthetic demonstration/);
    assert.deepEqual(await replaySkylineExperiment(serializeAnalysisRecord(result.record)), result);
    assert.equal(exportSkylineTsv(result.record).trim().split('\n').length, 3);
  });
  it('preserves interval-tip conditioning and every parent assumption', async () => {
    const data = dataset(); data.samples[1].collectionDate = { lower: 2001, upper: 2005 };
    const source = await createDatedTreeRecord(data, fitDatedTree(data));
    const result = await createSkylineExperiment(serializeAnalysisRecord(source));
    close(result.dating.nodes.find(node => node.label === 'B')!.date, 2002);
    assert.equal(result.dating.intervalTips, 1);
    assert.ok(result.result.warnings.some(warning => warning.includes('not newly chosen midpoints')));
    assert.deepEqual(result.dataset.samples[1].collectionDate, { lower: 2001, upper: 2005 });
  });
  it('detects hash-valid forged scale, parent fit, grouping, source or evidence claims by recomputation', async () => {
    const experiment = await createSkylineExperiment(serializeAnalysisRecord(await parent()));
    for (const alter of [
      (saved: AnalysisRecord) => { (saved.fields.skyline.value as never as { groups: { populationScaleYears: number }[] }).groups[0].populationScaleYears = 123; },
      (saved: AnalysisRecord) => { saved.parameters.eventsPerGroup = 2; },
      (saved: AnalysisRecord) => { saved.inputs[0].source = 'external'; },
      (saved: AnalysisRecord) => { saved.fields.skyline.label = 'Observed population counts'; },
      (saved: AnalysisRecord) => { saved.references[0].description = 'Forged scientific reference'; },
    ]) {
      const saved = structuredClone(experiment.record); alter(saved);
      const changed = await rehash(saved); await parseAnalysisRecord(serializeAnalysisRecord(changed));
      await assert.rejects(replaySkylineExperiment(serializeAnalysisRecord(changed)));
    }
    const forgedParent = structuredClone(experiment.parentRecord);
    (forgedParent.fields.dating.value as unknown as DatedTreeResult).nodes[0].date -= 1;
    const changedParent = await rehash(forgedParent), saved = structuredClone(experiment.record);
    saved.inputs[0].data = analysisJsonForTest(changedParent);
    await assert.rejects(replaySkylineExperiment(serializeAnalysisRecord(await rehash(saved))), /Fresh strict-clock/);
    const projection = structuredClone(experiment.record);
    (projection.fields.skyline.value as never as { groups: { populationScaleYears: number }[] }).groups[0].populationScaleYears = 123;
    assert.throws(() => exportSkylineTsv(projection), /TSV values differ/);
  });
  it('refuses unsupported parent methods, unresolved fits and interrupted work without returning a partial record', async () => {
    const source = await parent(), incompatible = await createAnalysisRecord({ ...source, method: { ...source.method, id: 'arbitrary-tree' },
      inputs: source.inputs.map(({ sha256: _sha, ...input }) => input) });
    await assert.rejects(createSkylineExperiment(serializeAnalysisRecord(incompatible)), /strict-clock dating experiment/);
    const data = dataset(), boundary = await createDatedTreeRecord(data, fitDatedTree(data, { maximumRate: .005 }));
    await assert.rejects(createSkylineExperiment(serializeAnalysisRecord(boundary)), /certified fitted/);
    const control = new AbortController(); control.abort();
    await assert.rejects(createSkylineExperiment(serializeAnalysisRecord(source), {}, control.signal), /cancelled/);
    const later = new AbortController();
    await assert.rejects(createSkylineExperiment(serializeAnalysisRecord(source), {}, later.signal, phase => {
      if (phase.includes('Accumulating')) later.abort();
    }), /cancelled/);
    const options = { eventsPerGroup: 2 }, pending = createSkylineExperiment(serializeAnalysisRecord(source), options);
    options.eventsPerGroup = 1; assert.equal((await pending).result.options.eventsPerGroup, 2);
  });
  it('refuses unsupported top-level biological claims even though ordinary content hashes omit them', async () => {
    const source = await parent(), savedParent = { ...source, biologicalValidation: true };
    await parseAnalysisRecord(JSON.stringify(savedParent));
    await assert.rejects(createSkylineExperiment(JSON.stringify(savedParent)), /unsupported fields/);
    const result = await createSkylineExperiment(serializeAnalysisRecord(source));
    const savedSkyline = { ...result.record, biologicalValidation: true };
    await parseAnalysisRecord(JSON.stringify(savedSkyline));
    await assert.rejects(replaySkylineExperiment(JSON.stringify(savedSkyline)), /Recomputed/);
  });
  it('retains and recomputes the full alignment/root/temporal/dating chain', async () => {
    const fasta = ['A', 'B', 'C', 'D'].map((id, i) => `>${id}\n${'A'.repeat(i * 5)}${'G'.repeat(i + 1)}${'A'.repeat(99 - i * 6)}\n`).join('');
    const aligned = await createAlignedPhylogenyExperiment({ name: 'Synthetic quartet', kind: 'demo', reference: 'Synthetic control', fasta },
      { distance: 'jc69', bootstrap: 20, seed: 4 });
    const rooted = await rootAlignedPhylogenyExperiment(serializeAnalysisRecord(aligned.record), {
      outgroup: ['A'], fractionFromOutgroup: .25, evidence: 'Prespecified synthetic root', dateIndependent: true });
    const diagnostic = await createRootedTemporalExperiment(serializeAnalysisRecord(rooted.record), {
      name: 'Synthetic dates', kind: 'demo', description: 'Independent date labels', reference: null, license: 'CC0', dateIndependent: true,
      sampleTable: 'sampleId,collectionDate,dateSource\nA,2000.25,fixture\nB,2002.25,fixture\nC,2004.25,fixture\nD,2006.25,fixture\n',
    }, { permutations: 24, seed: 0 });
    const dating = await createRootedDatingExperiment(serializeAnalysisRecord(diagnostic.record), {
      rateMode: 'fixed', fixedRate: .005, rateSource: 'Synthetic supplied rate' });
    const result = await createSkylineExperiment(serializeAnalysisRecord(dating.datingRecord), { eventsPerGroup: 3 });
    assert.equal(result.temporal!.record.resultId, diagnostic.record.resultId);
    assert.deepEqual(result.temporal!.rootedSource, diagnostic.rootedSource);
    assert.equal(result.record.inputs[0].source, 'demo');
    assert.equal(result.result.coalescentEvents, 3); assert.equal(result.result.groups.length, 1);
    const replay = await replaySkylineExperiment(serializeAnalysisRecord(result.record));
    assert.deepEqual(replay, result);
    assert.equal(replay.temporal!.rootedSource.content, diagnostic.rootedSource.content);
  });
});

function analysisJsonForTest(value: AnalysisRecord): AnalysisRecord['inputs'][number]['data'] {
  return JSON.parse(JSON.stringify(value));
}
