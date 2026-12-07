import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { analysisJson, createAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';
import { hostGeneWorkflowFixture } from './host-gene-knockout.fixture';
import { analyzeHostGeneInteractions, createHostGeneInteractionRecord, exportHostGeneInteractionsTsv,
  replayHostGeneInteractionRecord, resolveHostGeneInteractionOptions, analyzeHostGeneKnockouts, createHostGeneRecord } from './host-gene-knockout';

const settings = (genes = ['a', 'b', 'c', 'd'], extra: Record<string, unknown> = {}) => ({ genes,
  reference: 'Independent capacity oracle: min(9, 6*AND(a,b) + 4*OR(c,d))', lossThreshold: 0.01, ...extra });
const close = (actual: number | null, expected: number, tolerance = 1e-7) => {
  assert.notEqual(actual, null); assert.ok(Math.abs(actual! - expected) <= tolerance, `${actual} != ${expected}`);
};
const resign = async (record: AnalysisRecord) => serializeAnalysisRecord(await createAnalysisRecord({ ...record,
  inputs: record.inputs.map(({ sha256: _sha256, ...input }) => input) }));
function redundantRoutes() {
  const input = hostGeneWorkflowFixture(), cobra = input.cobra as any;
  cobra.reactions[1].gene_reaction_rule = 'a'; cobra.reactions[2].gene_reaction_rule = 'b';
  input.source.reference = 'Independent optimum min(9, 6*I(a present) + 4*I(b present)); no biological calibration.';
  return input;
}

describe('complete conditional model-gene pair screens', () => {
  it('agrees with the independent supply/AND-complex/OR-alternative capacity oracle for every pair', () => {
    const result = analyzeHostGeneInteractions(hostGeneWorkflowFixture(), settings());
    close(result.scenarios[0].scenario.objective, 9);
    assert.deepEqual(result.singles.map(run => result.scenarios[run.scenarioIndex].scenario.objective), [4, 4, 9, 9]);
    assert.deepEqual(result.pairs.map(pair => pair.genes), [['a','b'],['a','c'],['a','d'],['b','c'],['b','d'],['c','d']]);
    const objectives = [4,4,4,4,4,6], contrasts = [20/81,0,0,0,0,-1/3];
    result.pairs.forEach((pair, i) => {
      close(result.scenarios[pair.scenarioIndex].scenario.objective, objectives[i]); close(pair.interaction, contrasts[i]);
      assert.equal(pair.syntheticLoss, false); assert.deepEqual(pair.unavailableReasons, []);
    });
  });
  it('finds positive individual objectives with zero pair objective using two substitute routes', () => {
    const result = analyzeHostGeneInteractions(redundantRoutes(), settings(['a','b']));
    close(result.singles[0].relativeObjective, 4/9); close(result.singles[1].relativeObjective, 6/9);
    close(result.pairs[0].relativeObjective, 0); close(result.pairs[0].expectedRelativeObjective, 8/27);
    close(result.pairs[0].interaction, -8/27); assert.equal(result.pairs[0].syntheticLoss, true);
    assert.deepEqual(result.scenarios[result.pairs[0].scenarioIndex].disabled.map(r => r.reactionId), ['complex','alternative']);
  });
  it('uses the declared threshold rather than assuming biological lethality or significance', () => {
    const low = analyzeHostGeneInteractions(hostGeneWorkflowFixture(), settings(['c','d'], { lossThreshold: 0.5 }));
    const high = analyzeHostGeneInteractions(hostGeneWorkflowFixture(), settings(['c','d'], { lossThreshold: 0.7 }));
    assert.equal(low.pairs[0].syntheticLoss, false); assert.equal(high.pairs[0].syntheticLoss, true);
    close(low.pairs[0].interaction, high.pairs[0].interaction!);
    const singleBelow = analyzeHostGeneInteractions(redundantRoutes(), settings(['a','b'], { lossThreshold: 0.5 }));
    assert.equal(singleBelow.pairs[0].syntheticLoss, false);
  });
  it('discloses numerical threshold slack and treats an optimal near-zero residual consistently', () => {
    const input = redundantRoutes();
    (input.cobra as any).reactions.push({ id: 'tiny-background', metabolites: { S: -1, P: 1 }, lower_bound: 0, upper_bound: 1e-12 });
    const tiny = analyzeHostGeneInteractions(input, settings(['a','b'], { lossThreshold: 0 }));
    const zero = analyzeHostGeneInteractions(redundantRoutes(), settings(['a','b'], { lossThreshold: 0 }));
    assert.ok(tiny.pairs[0].relativeObjective! >= 0 && tiny.pairs[0].relativeObjective! < 1e-10);
    close(tiny.pairs[0].lossThresholdTolerance, 1e-7);
    assert.equal(tiny.pairs[0].syntheticLoss, true); assert.equal(zero.pairs[0].syntheticLoss, true);
    assert.match(tiny.warnings.join(' '), /numerical tolerance/);
  });
  it('stores and solves identical inactive-reaction sets once without omitting pair rows', () => {
    const result = analyzeHostGeneInteractions(hostGeneWorkflowFixture(), settings());
    assert.deepEqual(result.work, { requestedScenarios: 11, uniqueScenarios: 3, cachedScenarios: 8, lpSolveUpperBound: 11, lpSolves: 3 });
    assert.equal(result.pairs.length, 6); assert.equal(result.singles[0].scenarioIndex, result.singles[1].scenarioIndex);
    assert.equal(result.singles[2].scenarioIndex, 0); assert.equal(result.singles[3].scenarioIndex, 0);
  });
  it('retains missing GPR coverage and withholds interactions for an unassociated selected gene', () => {
    const result = analyzeHostGeneInteractions(hostGeneWorkflowFixture(), settings(['a','unused']));
    assert.deepEqual(result.index.unassociatedReactions, ['supply','objective']);
    assert.deepEqual(result.pairs[0].unassociatedGenes, ['unused']);
    close(result.pairs[0].relativeObjective, 4/9);
    assert.equal(result.pairs[0].expectedRelativeObjective, null); assert.equal(result.pairs[0].interaction, null);
    assert.equal(result.pairs[0].syntheticLoss, null); assert.match(result.pairs[0].unavailableReasons.join(' '), /No reaction association/);
  });
  it('keeps infeasible deletion evidence distinct from an optimal zero objective', () => {
    const input = redundantRoutes(); input.medium.bounds = [{ reactionId: 'objective', lowerBound: 1, upperBound: 20 }];
    const result = analyzeHostGeneInteractions(input, settings(['a','b'])), pair = result.pairs[0];
    assert.equal(result.scenarios[pair.scenarioIndex].scenario.status, 'infeasible');
    assert.equal(pair.relativeObjective, null); assert.equal(pair.interaction, null); assert.equal(pair.syntheticLoss, null);
    assert.match(pair.unavailableReasons.join(' '), /failure is not zero/);
  });
  it('requires a positive baseline and propagates an infeasible baseline', () => {
    const input = redundantRoutes(); input.medium.bounds = [{ reactionId: 'supply', lowerBound: 0, upperBound: 0 }];
    const zero = analyzeHostGeneInteractions(input, settings(['a','b']));
    close(zero.scenarios[0].scenario.objective, 0); assert.equal(zero.pairs[0].interaction, null); assert.equal(zero.pairs[0].syntheticLoss, null);
    assert.match(zero.pairs[0].unavailableReasons.join(' '), /baseline objective/);
    input.medium.bounds.push({ reactionId: 'objective', lowerBound: 1, upperBound: 20 });
    const failed = analyzeHostGeneInteractions(input, settings(['a','b']));
    assert.equal(failed.scenarios[0].scenario.status, 'infeasible'); assert.equal(failed.pairs[0].interaction, null);
  });
  it('does not clip objective increases caused by overriding forced flux', () => {
    const input = hostGeneWorkflowFixture(), cobra = input.cobra as any;
    cobra.reactions[1].gene_reaction_rule = 'a'; cobra.reactions[2].gene_reaction_rule = '';
    cobra.reactions.push({ id: 'forced-waste', metabolites: { S: -1 }, lower_bound: 4, upper_bound: 4, gene_reaction_rule: 'b' });
    const result = analyzeHostGeneInteractions(input, settings(['a','b']));
    close(result.scenarios[0].scenario.objective, 5); close(result.singles[1].relativeObjective, 9/5);
    const disabled = result.scenarios[result.singles[1].scenarioIndex].disabled[0];
    assert.equal(disabled.previousLowerBound, 4); assert.equal(disabled.previousUpperBound, 4);
    assert.ok(result.pairs[0].interaction !== null);
  });
  it('zeros both reverse-only bounds while preserving the original forced-flux evidence', () => {
    const input = hostGeneWorkflowFixture(), reaction = (input.cobra as any).reactions[1];
    reaction.metabolites = { S: 1, P: -1 }; reaction.lower_bound = -6; reaction.upper_bound = -1;
    const result = analyzeHostGeneInteractions(input, settings(['a','b']));
    const together = result.scenarios[result.pairs[0].scenarioIndex];
    close(together.scenario.objective, 4); assert.equal(together.disabled[0].previousLowerBound, -6);
    assert.equal(together.disabled[0].previousUpperBound, -1);
    assert.deepEqual(together.scenario.bounds.find(b => b.reactionId === 'complex'), { reactionId: 'complex', lowerBound: 0, upperBound: 0 });
  });
  it('retains independent optimal-face ranges and counts their actual solves', () => {
    const result = analyzeHostGeneInteractions(hostGeneWorkflowFixture(), settings(['a','b'], { variability: ['complex','alternative'] }));
    const baseline = result.scenarios[0].scenario;
    close(baseline.ranges[0].minimum.value, 5, 2e-6); close(baseline.ranges[0].maximum.value, 6);
    const pair = result.scenarios[result.pairs[0].scenarioIndex].scenario;
    close(pair.ranges[0].minimum.value, 0); close(pair.ranges[0].maximum.value, 0);
    close(pair.ranges[1].minimum.value, 4, 2e-6); close(pair.ranges[1].maximum.value, 4);
    assert.equal(result.work.lpSolveUpperBound, 20); assert.equal(result.work.lpSolves, 10);
  });
  it('does not mutate the input or let independent screens inherit deletions', () => {
    const input = redundantRoutes(), before = structuredClone(input);
    analyzeHostGeneInteractions(input, settings(['a','b'])); assert.deepEqual(input, before);
    const again = analyzeHostGeneInteractions(input, settings(['a','b'])); close(again.scenarios[0].scenario.objective, 9);
  });
  it('rejects malformed GPRs and unknown genes/ranges before any solve', () => {
    for (const [input, options] of [
      [hostGeneWorkflowFixture(), settings(['a','missing'])], [hostGeneWorkflowFixture(), settings(['a','b'], { variability: ['missing'] })],
    ] as const) { let calls = 0; assert.throws(() => analyzeHostGeneInteractions(input, options, () => calls++)); assert.equal(calls, 0); }
    const input = hostGeneWorkflowFixture(); (input.cobra as any).reactions[2].gene_reaction_rule = 'd and unknown';
    let calls = 0; assert.throws(() => analyzeHostGeneInteractions(input, settings(['a','b']), () => calls++), /undeclared/); assert.equal(calls, 0);
  });
  it('bounds the complete uncached work without truncating or relying on favorable GPR caching', () => {
    for (const invalid of [settings(['a']), settings(['a','a']), settings(['a','b'], { lossThreshold: undefined }),
      settings(['a','b'], { lossThreshold: -1 }), settings(['a','b'], { lossThreshold: 1 }), settings(['a','b'], { lossThreshold: NaN }),
      settings(['a','b'], { mode: 'single' }), settings(Array.from({ length: 23 }, (_, i) => 'g' + i)),
      settings(Array.from({ length: 13 }, (_, i) => 'g' + i), { variability: ['complex'] })]) {
      assert.throws(() => resolveHostGeneInteractionOptions(invalid));
    }
    assert.equal(resolveHostGeneInteractionOptions(settings(Array.from({ length: 22 }, (_, i) => 'g' + i))).genes.length, 22);
    assert.equal(resolveHostGeneInteractionOptions(settings(['b','a'], { lossThreshold: 0 })).lossThreshold, 0);
  });
});

describe('portable pair-screen evidence and tabular results', () => {
  const run = async () => {
    const input = redundantRoutes(), result = analyzeHostGeneInteractions(input, settings(['a','b']));
    return { input, result, record: await createHostGeneInteractionRecord(input, result) };
  };
  it('freshly recomputes the exact complete canonical record', async () => {
    const { record, result } = await run(), fresh = await replayHostGeneInteractionRecord(serializeAnalysisRecord(record));
    assert.deepEqual(fresh.result, result); assert.deepEqual(fresh.record, record);
  });
  it('normalizes gene order but binds the threshold and keeps old knockout identity separate', async () => {
    const { input, record } = await run();
    const reordered = await createHostGeneInteractionRecord(input, analyzeHostGeneInteractions(input, settings(['b','a'])));
    assert.equal(record.resultId, reordered.resultId);
    const changed = await createHostGeneInteractionRecord(input, analyzeHostGeneInteractions(input, settings(['a','b'], { lossThreshold: 0.2 })));
    assert.notEqual(changed.resultId, record.resultId);
    const old = await createHostGeneRecord(input, analyzeHostGeneKnockouts(input, { genes: ['a','b'], reference: 'joint test' }));
    assert.equal(old.method.id, 'host-gene-knockout'); assert.equal(old.method.version, '1');
    assert.notEqual(old.resultId, record.resultId);
  });
  it('rejects rehashed falsified outputs, method metadata, added metadata and source descriptions', async () => {
    for (const mutate of [
      (r: AnalysisRecord) => { (r.fields.experiment.value as any).pairs[0].interaction = 0; },
      (r: AnalysisRecord) => { r.method.implementation = 'A different algorithm'; },
      (r: AnalysisRecord) => { r.inputs[0].description = 'A different source description'; },
      (r: AnalysisRecord) => { r.references[2].description = 'Measured lethality'; },
      (r: AnalysisRecord) => { r.fields.experiment.label = 'Measured host fitness'; },
      (r: AnalysisRecord) => { r.parameters.genes = ['b','a']; },
      (r: AnalysisRecord) => { (r as any).unexpected = 'unbound top-level metadata'; },
    ]) {
      const { record } = await run(); mutate(record);
      await assert.rejects(replayHostGeneInteractionRecord(await resign(record)), /contract|Fresh gene-pair/);
    }
  });
  it('captures model, options and evidence before asynchronous hashing', async () => {
    const input = redundantRoutes(), result = analyzeHostGeneInteractions(input, settings(['a','b']));
    const pending = createHostGeneInteractionRecord(input, result);
    (input.cobra as any).reactions[1].upper_bound = 99; result.options.genes.push('c'); result.pairs[0].interaction = 123;
    const record = await pending; assert.deepEqual(record.parameters.genes, analysisJson(['a','b']));
    await replayHostGeneInteractionRecord(serializeAnalysisRecord(record));
  });
  it('exports identity, source, statuses, component objectives, contrast and conditional classification', async () => {
    const { record } = await run(), output = exportHostGeneInteractionsTsv(record);
    assert.ok(output.includes(record.resultId)); assert.ok(output.includes(record.inputs[0].sha256));
    assert.match(output, /relative_loss_threshold/); assert.match(output, /single_a_status/);
    const rows = output.split('\n').filter(line => line && !line.startsWith('#')), header = rows[0].split('\t'), row = rows[1].split('\t');
    const cell = (column: string) => row[header.indexOf(column)];
    assert.equal(cell('gene_a'), 'a'); assert.equal(cell('gene_b'), 'b'); assert.equal(cell('pair_status'), 'optimal');
    assert.equal(cell('pair_objective'), '0'); assert.equal(cell('synthetic_objective_loss'), 'true');
    close(Number(cell('interaction')), -8/27); assert.equal(rows.length, 2);
  });
  it('exports explicit NA and failure status instead of false zero/false classifications', async () => {
    const input = redundantRoutes(); input.medium.bounds = [{ reactionId: 'objective', lowerBound: 1, upperBound: 20 }];
    const record = await createHostGeneInteractionRecord(input, analyzeHostGeneInteractions(input, settings(['a','b'])));
    const rows = exportHostGeneInteractionsTsv(record).split('\n').filter(line => line && !line.startsWith('#'));
    const header = rows[0].split('\t'), row = rows[1].split('\t');
    assert.equal(row[header.indexOf('pair_status')], 'infeasible'); assert.equal(row[header.indexOf('pair_objective')], 'NA');
    assert.equal(row[header.indexOf('interaction')], 'NA'); assert.equal(row[header.indexOf('synthetic_objective_loss')], 'NA');
  });
});
