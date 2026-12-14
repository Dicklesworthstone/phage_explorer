import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { importLocalGenomes, exportLocalGenomeBundle } from '../../core/src/genome-import';
import { analysisJson } from '../../core/src/analysis-result';
import { parseCommandTape, serializeCommandPlan, type CommandPlan } from '../../core/src/command-session';
import { parseWorkflowResults } from '../../core/src/workflow-results';
import { createGenomicSignatureExperiment, replayGenomicSignatureExperiment } from '../../core/src/analysis/genomic-signature-experiment';
import type { PCAResult } from '../../core/src/analysis/pca';
import { ActionIds } from '../../web/src/keyboard/actionRegistry';
import { ResearchWorkflow, researchGenomicSignatureParameters, researchGenomicSignatureSources,
  type ResearchEnvironment, type ResearchGenomicSignatureParameters } from '../../web/src/keyboard/ResearchWorkflow';
import { inspectResearchTape, recordResearchPlan, rebindResearchPlan, replayResearchTape, validateResearchPlan } from './research-replay';

async function fixture() {
  // Three orthogonal k=1 vectors: mean (1/3,1/3,1/3,0), two eigenvalues 1/2,
  // all complete-frequency distances sqrt(2). The unused T source is explicit.
  const { genomes } = await importLocalGenomes({ name: 'cohort.fa', text: '>A private\nAAAA\n>C private\nCCCC\n>G private\nGGGG\n>T replacement\nTTTT\n' });
  const contentIds = genomes.map(genome => genome.phage.localGenome!.contentId);
  const parameters = researchGenomicSignatureParameters(contentIds.slice(0, 3), { k: 1, includeReverseComplement: false });
  const plan: CommandPlan = { format: 'phage-explorer-command-plan', version: 1, name: 'Captured composition cohort',
    context: { bundle: exportLocalGenomeBundle(genomes) },
    commands: [{ actionId: ActionIds.OverlayGenomicSignaturePCA, parameters: analysisJson(parameters) }] };
  return { genomes, contentIds, parameters, plan, text: serializeCommandPlan(plan) };
}

describe('source-bound genomic signature PCA workflow', () => {
  it('authors a native PCA from captured sequences and replays the complete result independently of a catalog', async () => {
    const f = await fixture();
    assert.deepEqual(validateResearchPlan(f.text), f.plan);
    const recorded = await recordResearchPlan(f.text, { captureResults: true });
    assert.equal((await inspectResearchTape(recorded.tapeJson)).canReplay, true);
    const archive = await parseWorkflowResults(recorded.allResultsJson!);
    const record = archive.records[0], pca = record.fields.pca.value as unknown as PCAResult;
    assert.equal(record.method.id, 'sequence-genomic-signature-pca');
    assert.equal(record.inputs.length, 3);
    assert.deepEqual(record.inputs.map(input => (input.data as { sequence: string }).sequence).sort(), ['AAAA', 'CCCC', 'GGGG']);
    for (const [index, expected] of [1 / 3, 1 / 3, 1 / 3, 0].entries()) assert.ok(Math.abs(pca.mean[index] - expected) < 1e-7);
    assert.ok(Math.abs(pca.eigenvalues[0] - .5) < 1e-10);
    assert.ok(Math.abs(pca.eigenvalues[1] - .5) < 1e-10);
    const replayed = await replayResearchTape(recorded.tapeJson, { captureResults: true, repetitions: 2 });
    assert.equal(replayed.report.completed, 2);
    assert.deepEqual(replayed.lastAnalysis, record);
    assert.deepEqual((await parseWorkflowResults(replayed.allResultsJson!)).records, [record]);
    assert.deepEqual((await replayGenomicSignatureExperiment(JSON.stringify(record))).record, record);
  });

  it('rebinds the whole cohort into an unexecuted recipe and records a fresh baseline without mutating the original', async () => {
    const f = await fixture(), before = await recordResearchPlan(f.text, { captureResults: true });
    const rebound = await rebindResearchPlan(f.text, 'Replacement composition cohort',
      [{ fromContentId: f.contentIds[0], toContentId: f.contentIds[3] }]);
    assert.deepEqual(rebound.changedStepIndices, [0]);
    assert.deepEqual(rebound.plan.context, f.plan.context);
    const values = rebound.plan.commands[0].parameters as unknown as ResearchGenomicSignatureParameters;
    assert.deepEqual(values.contentIds, [f.contentIds[1], f.contentIds[2], f.contentIds[3]].sort());
    assert.deepEqual(values.options, f.parameters.options);
    assert.equal(Object.hasOwn(rebound.plan.commands[0], 'expected'), false);
    const after = await recordResearchPlan(serializeCommandPlan(rebound.plan), { captureResults: true });
    const [oldRecord, newRecord] = await Promise.all([before, after].map(async run => (await parseWorkflowResults(run.allResultsJson!)).records[0]));
    assert.notEqual(newRecord.cacheKey, oldRecord.cacheKey);
    assert.notEqual(newRecord.resultId, oldRecord.resultId);
    assert.deepEqual(newRecord.inputs.map(input => (input.data as { sequence: string }).sequence).sort(), ['CCCC', 'GGGG', 'TTTT']);
    assert.deepEqual((await replayResearchTape(before.tapeJson)).lastAnalysis, oldRecord);
    assert.deepEqual(parseCommandTape(before.tapeJson).commands[0].parameters, f.plan.commands[0].parameters);
    await assert.rejects(rebindResearchPlan(f.text, 'Duplicate cohort',
      [{ fromContentId: f.contentIds[0], toContentId: f.contentIds[1] }]), /distinct|collapse|same replacement|duplicat/i);
    await assert.rejects(rebindResearchPlan(before.tapeJson, 'Wrong input',
      [{ fromContentId: f.contentIds[0], toContentId: f.contentIds[3] }]), /plan/i);
  });

  it('rejects missing cohort members, unresolved settings and work outside the complete-neighbor bounds', async () => {
    const f = await fixture();
    assert.throws(() => researchGenomicSignatureParameters([f.contentIds[0], f.contentIds[1]]), /3–256/);
    assert.throws(() => researchGenomicSignatureParameters([f.contentIds[0], f.contentIds[1], f.contentIds[1]]), /distinct/);
    assert.throws(() => researchGenomicSignatureSources(f.genomes.slice(0, 2), f.parameters), /captured/);
    const missing = structuredClone(f.plan);
    missing.commands[0].parameters = { contentIds: f.parameters.contentIds, options: { k: 1 } };
    assert.throws(() => validateResearchPlan(serializeCommandPlan(missing)), /every effective/);
    const ids = Array.from({ length: 200 }, (_, i) => i.toString(16).padStart(64, '0'));
    assert.throws(() => researchGenomicSignatureParameters(ids, { k: 6 }), /work limit/);
    const unknown = structuredClone(f.plan);
    unknown.commands[0].parameters = analysisJson(researchGenomicSignatureParameters([f.contentIds[0], f.contentIds[1], 'f'.repeat(64)], { k: 1 }));
    await assert.rejects(recordResearchPlan(serializeCommandPlan(unknown)), /outside.*bundle|missing/i);
  });

  it('does not accept a valid PCA produced for different source metadata or settings', async () => {
    const f = await fixture();
    const environment: ResearchEnvironment = { genomes: () => f.genomes, bundle: () => exportLocalGenomeBundle(f.genomes),
      parseBundle: text => importLocalGenomes({ name: 'bundle.json', text }), currentView: () => null, applyView: async () => {},
      repeats: async () => { throw new Error('Unexpected repeat command'); }, codons: async () => { throw new Error('Unexpected codon command'); },
      signaturePca: async (sources, options) => {
        sources[0].name += ' changed';
        return (await createGenomicSignatureExperiment(sources, options)).record;
      } };
    const workflow = new ResearchWorkflow({ view: ActionIds.NavGoto, repeats: ActionIds.OverlayRepeats,
      codons: ActionIds.OverlayCodonAdaptation, signaturePca: ActionIds.OverlayGenomicSignaturePCA }, environment);
    workflow.start('Changed metadata');
    await assert.rejects(workflow.commands.dispatch(ActionIds.OverlayGenomicSignaturePCA, analysisJson(f.parameters)), /PCA evidence/);
    assert.equal(workflow.getSnapshot().lastAnalysis, null);
    assert.equal(workflow.commands.getSnapshot().tape.commands.length, 0);
  });
});
