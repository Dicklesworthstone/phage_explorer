import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../../core/src/analysis-result';
import { replayAnalysisRecord } from '../../core/src/analysis-replay';
import { createEpistasisAssayExperiment, type EpistasisAssayDataset, type EpistasisAssayResult } from '../../core/src/analysis/epistasis-evidence';
import { createRestrictionDigestRecord } from '../../core/src/analysis/restriction-digest';
import { importLocalGenomes, exportLocalGenomeBundle } from '../../core/src/genome-import';
import { COMMAND_LIMITS, parseCommandPlan, parseCommandTape, serializeCommandPlan, serializeCommandTape, type CommandPlan } from '../../core/src/command-session';
import { parseWorkflowResults, workflowResultIndex } from '../../core/src/workflow-results';
import { ActionIds } from '../../web/src/keyboard/actionRegistry';
import { ResearchWorkflow, validateResearchExperiment, type ResearchEnvironment } from '../../web/src/keyboard/ResearchWorkflow';
import { executeResearchRequest } from '../../web/src/workers/research-workflow.worker';
import { inspectResearchTape, recordResearchPlan, replayResearchTape, validateResearchPlan } from './research-replay';
import { TerminalResearchSession } from './terminal-research-session';
import { runTerminalResearchWorker, researchWorkflowMain } from '../../../scripts/research-workflow';

const actionId = ActionIds.ResearchReplayExperiment;
const signal = () => new AbortController().signal;
async function fixtures() {
  const dataset: EpistasisAssayDataset = {
    format: 'phage-explorer-epistasis-assay', version: 1, name: 'Independent workflow assay',
    source: { kind: 'demo', description: 'Hand-derived arithmetic, not biological measurements', reference: null, license: 'CC0-1.0' },
    protein: { id: 'Private workflow peptide', accession: null, sequence: 'ACD' },
    assay: { name: 'Synthetic response', units: 'response units', conditions: 'Two independent observations per genotype',
      scale: 'identity', replicateDesign: 'independent' },
    observations: ['WT', 'A1V', 'C2S', 'A1V:C2S'].flatMap((variant, index) => [-1, 1].map((delta, replicate) => ({
      variant, replicateId: 'rep-' + replicate, value: [10, 12, 13, 18][index] + delta,
    }))),
  };
  const assay = (await createEpistasisAssayExperiment(dataset, { bootstrapSamples: 200, seed: 17 })).record;
  const digest = await createRestrictionDigestRecord('GAATTCAA', { enzymes: ['EcoRI'], topology: 'circular' },
    { accession: 'PRIVATE.WORKFLOW', source: 'local' });
  const originals = [assay, digest].map(record => '\uFEFF\n' + JSON.stringify(record, null, 1) + '\n');
  const plan: CommandPlan = { format: 'phage-explorer-command-plan', version: 1, name: 'Assay and sequence evidence',
    context: { bundle: null }, commands: originals.map(recordJson => ({ actionId, parameters: { recordJson } })) };
  return { assay, digest, originals, plan, content: serializeCommandPlan(plan) };
}
function fixtureHost(experiment: NonNullable<ResearchEnvironment['experiment']>) {
  const unexpected = async (): Promise<never> => { throw new Error('An experiment-only workflow must not load or navigate a genome.'); };
  return new ResearchWorkflow({ view: ActionIds.NavGoto, repeats: ActionIds.OverlayRepeats,
    codons: ActionIds.OverlayCodonAdaptation, experiment: actionId }, {
    genomes: () => [], bundle: () => { throw new Error('No genome bundle exists.'); }, parseBundle: unexpected,
    currentView: () => null, applyView: unexpected, repeats: unexpected, codons: unexpected, experiment,
  });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe('composable captured experiments', () => {
  it('replays seeded browser simulation exports in native standalone and complete workflow workers', async () => {
    const { createSimulationAPI } = await import('../../web/src/workers/simulation-runtime');
    const { getAllSimulations } = await import('../../core/src/simulation-implementations');
    const { createSimulationExperimentRecord } = await import('../../core/src/simulation-experiment');
    const api = createSimulationAPI(getAllSimulations());
    const records: AnalysisRecord[] = [];
    for (const simId of ['plaque-automata', 'packaging-motor'] as const) {
      const initial = await api.init({ simId, seed: 17 }), stepDeltas = [.25, .5, 1];
      let state = initial;
      for (const dt of stepDeltas) state = await api.step({ state, dt });
      records.push(await createSimulationExperimentRecord({ simId, phage: null, seed: 17,
        parameters: initial.params, stepDeltas, initialState: initial, finalState: state }));
    }
    const content = serializeCommandPlan({ format: 'phage-explorer-command-plan', version: 1,
      name: 'Portable stochastic and motor runs', context: { bundle: null },
      commands: records.map(record => ({ actionId, parameters: { recordJson: serializeAnalysisRecord(record) } })) });
    const browser = await executeResearchRequest({ type: 'plan-record', content });
    const native = await runTerminalResearchWorker({ type: 'record', content, captureResults: true }, signal());
    if (browser.type !== 'plan-recorded' || native.type !== 'recorded') throw new Error('Expected complete simulation recordings.');
    assert.equal(browser.result.tapeJson, native.tapeJson);
    assert.equal(browser.result.allResultsJson, native.allResultsJson);
    const archive = await parseWorkflowResults(native.allResultsJson!);
    assert.deepEqual(archive.records, records);
    assert.equal(archive.records[1].fields.finalState.kind, 'simulation');
    assert.equal((archive.records[1].fields.finalState.value as { time: number }).time, 1.75);
    const checked = await runTerminalResearchWorker({ type: 'replay-results', content: native.allResultsJson! }, signal());
    if (checked.type !== 'results-replayed') throw new Error('Expected verified simulation results.');
    assert.equal(checked.archiveJson, native.allResultsJson);
    const standalone = await runTerminalResearchWorker({ type: 'replay-experiment', content: serializeAnalysisRecord(records[0]), outputFormat: 'json' }, signal());
    assert.equal(standalone.type, 'experiment-replayed');
    if (standalone.type === 'experiment-replayed') assert.equal(standalone.exportText, serializeAnalysisRecord(records[0]));
  }, 30000);

  it('carries region coordinates, dated-tree skyline and growth uncertainty through complete browser/native archives', async () => {
    const { createRegionComparisonExperiment } = await import('../../comparison/src/region-comparison-experiment');
    const { createDatedTreeRecord, fitDatedTree } = await import('../../core/src/analysis/strict-clock');
    const { createSkylineExperiment } = await import('../../core/src/analysis/coalescent-skyline');
    const { DEFAULT_GROWTH_CONDITIONS, resolveGrowthOptions } = await import('../../core/src/analysis/growth-inference');
    const { profileGrowthDataset } = await import('../../core/src/analysis/growth-profile');
    const region = await createRegionComparisonExperiment({ name: 'left.fa', text: '>LEFT\nCCCTTACGTAAA\n' },
      { name: 'right.fa', text: '>RIGHT\nGGGTTAGCGTTT\n' }, {
        regionA: { start: 3, end: 9, strand: '-' }, regionB: { start: 3, end: 10, strand: '-' },
      });
    const chronology = {
      format: 'phage-explorer-temporal-signal' as const, version: 1 as const, name: 'Analytical serial quartet',
      source: { kind: 'demo' as const, description: 'Hand-derived synthetic chronology, not biological evidence', reference: null, license: 'CC0' },
      tree: { newick: '((A:.02,B:.04)X:.08,(C:.03,D:.05)Y:.11)R;', units: 'substitutions/site' as const,
        inferredWithoutDates: true as const, method: 'Exact rate 0.01 fixture', rooting: 'Known fixture root',
        alignmentProvenance: 'Explicit synthetic branches' },
      samples: ['A', 'B', 'C', 'D'].map((id, index) => ({ id, accession: null, collectionDate: 2000 + index * 2,
        dateSource: 'Exact synthetic year', permutationGroup: null })),
    };
    const parent = await createDatedTreeRecord(chronology, fitDatedTree(chronology));
    const skyline = await createSkylineExperiment(serializeAnalysisRecord(parent));
    const growth = await profileGrowthDataset({
      format: 'phage-explorer-growth', version: 1, name: 'No susceptible cells control',
      source: { kind: 'demo', description: 'Exact constant-PFU control, not measured data', reference: null },
      conditions: { ...DEFAULT_GROWTH_CONDITIONS, initialBacteria: 0, initialPhage: 1000 },
      observations: [0, 5, 10, 20, 40, 80].map(timeMin => ({ timeMin, type: 'PFU', value: 1000, sigma: .03 })),
    }, resolveGrowthOptions({ freeParameters: ['burstSize'], starts: 1, seed: 0 }), 'burstSize');
    const records = [region.record, skyline.record, growth.record, growth.profileRecord];
    const originals = records.map(record => '\uFEFF\n' + JSON.stringify(record, null, 1) + '\r\n');
    const plan = serializeCommandPlan({ format: 'phage-explorer-command-plan', version: 1,
      name: 'Integrated region, chronology and uncertainty', context: { bundle: null },
      commands: originals.map(recordJson => ({ actionId, parameters: { recordJson } })) });
    const browser = await executeResearchRequest({ type: 'plan-record', content: plan });
    if (browser.type !== 'plan-recorded') throw new Error('Expected browser-host recording');
    const native = await runTerminalResearchWorker({ type: 'record', content: plan, captureResults: true }, signal());
    if (native.type !== 'recorded') throw new Error('Expected native recording');
    assert.equal(native.tapeJson, browser.result.tapeJson);
    assert.equal(native.allResultsJson, browser.result.allResultsJson);
    const replay = await replayResearchTape(native.tapeJson, { repetitions: 2, captureResults: true });
    const archive = await parseWorkflowResults(replay.allResultsJson!);
    assert.deepEqual(archive.records, records);
    assert.deepEqual(parseCommandTape(archive.tapeJson).commands.map(command => command.parameters),
      originals.map(recordJson => ({ recordJson })));
    assert.deepEqual(workflowResultIndex(archive.tapeJson, 2).map(row => row.analysis!.resultId),
      [...records, ...records].map(record => record.resultId));
    assert.equal(replay.report.completed, 8); assert.equal(replay.report.lastAnalysisExecution, 8);
    assert.equal(replay.lastAnalysis!.method.id, 'mechanistic-growth-profile');
    assert.equal(replay.lastAnalysis!.parameters.baselineResultId, growth.record.resultId);
    assert.equal(region.result.stats.distance, 1);
    assert.deepEqual(region.result.runs.map(run => [run.sourceStartA, run.sourceEndA]), [[6, 9], [6, 6], [3, 6]]);
    assert.deepEqual(skyline.result.groups.map(group => group.populationScaleYears), [5, 7, 8]);
    assert.equal(growth.result.sensitivityRank, 0); assert.equal(growth.profile.interval95, null);
    const checked = await runTerminalResearchWorker({ type: 'replay-results', content: replay.allResultsJson! }, signal());
    if (checked.type !== 'results-replayed') throw new Error('Expected complete native verification');
    assert.equal(checked.archiveJson, replay.allResultsJson);
    const forged = structuredClone(region.record);
    (forged.fields.comparison.value as { stats: { distance: number } }).stats.distance = 0;
    const badPlan = JSON.parse(plan) as CommandPlan;
    badPlan.commands[0].parameters = { recordJson: serializeAnalysisRecord(await createAnalysisRecord(forged)) };
    await assert.rejects(runTerminalResearchWorker({ type: 'record', content: serializeCommandPlan(badPlan), captureResults: true }, signal()),
      /Step 1.*Recomputed region/);
  }, 30000);

  it('records unrelated self-contained methods and replays their complete evidence in browser and native hosts without imported genomes', async () => {
    const f = await fixtures();
    const reviewed = await executeResearchRequest({ type: 'plan-review', content: f.content });
    assert.equal(reviewed.type, 'plan-reviewed');
    if (reviewed.type !== 'plan-reviewed') throw new Error('Expected review');
    assert.deepEqual(reviewed.genomes, []); assert.deepEqual(reviewed.plan, f.plan);
    const browser = await executeResearchRequest({ type: 'plan-record', content: f.content });
    if (browser.type !== 'plan-recorded') throw new Error('Expected recording');
    const native = await runTerminalResearchWorker({ type: 'record', content: f.content, captureResults: true }, signal());
    if (native.type !== 'recorded') throw new Error('Expected native recording');
    assert.equal(native.tapeJson, browser.result.tapeJson);
    assert.equal(native.allResultsJson, browser.result.allResultsJson);
    const tape = parseCommandTape(native.tapeJson);
    assert.deepEqual(tape.context, { bundle: null });
    assert.deepEqual(tape.commands.map(command => command.parameters), f.originals.map(recordJson => ({ recordJson })));
    const inspection = await inspectResearchTape(native.tapeJson);
    assert(inspection.canReplay); assert.deepEqual(inspection.genomes, []);
    assert(inspection.steps.every(step => step.supported));
    const replay = await replayResearchTape(native.tapeJson, { repetitions: 2, captureResults: true });
    const archive = await parseWorkflowResults(replay.allResultsJson!);
    assert.deepEqual(archive.records, [f.assay, f.digest]);
    assert.deepEqual(workflowResultIndex(archive.tapeJson, 2).map(row => row.analysis!.resultId),
      [f.assay.resultId, f.digest.resultId, f.assay.resultId, f.digest.resultId]);
    assert.equal(replay.report.completed, 4); assert.equal(replay.report.finalView, null);
    const measured = archive.records[0].fields.result.value as unknown as EpistasisAssayResult;
    // Independent arithmetic: 18 - 12 - 13 + 10 = 3; four mean variances of 1 give SE 2.
    assert.equal(measured.pairs[0].contrast, 3); assert.equal(measured.pairs[0].standardError, 2);
    assert.equal(measured.pairs[0].expectedDouble, 15); assert.equal(measured.pairs[0].interval95, null);
    assert.deepEqual(archive.records[1].fields.cutSites.value, [1]);
    assert.deepEqual(archive.records[1].fields.fragments.value, [{ start: 1, end: 1, length: 8, wrapsOrigin: true }]);
    const verified = await runTerminalResearchWorker({ type: 'replay-results', content: replay.allResultsJson! }, signal());
    assert.equal(verified.type, 'results-replayed');
    if (verified.type === 'results-replayed') assert.equal(verified.archiveJson, replay.allResultsJson);
    assert(!JSON.stringify(replay.report).includes('Private workflow peptide'));
    assert(!JSON.stringify(replay.report).includes('GAATTCAA'));
  });

  it('composes captured assays with source-bound genome actions while keeping every original input identity', async () => {
    const f = await fixtures();
    const imported = await importLocalGenomes({ name: 'private.fa', text: '>private\nAAAACCGGGGGG\n' });
    const contentId = imported.genomes[0].phage.localGenome!.contentId;
    const bundle = exportLocalGenomeBundle(imported.genomes);
    const plan = { ...f.plan, context: { bundle }, commands: [
      { actionId: ActionIds.OverlayGCSkew, parameters: { contentId, windowSize: 4, stepSize: 4 } },
      f.plan.commands[0],
    ] };
    const result = await recordResearchPlan(serializeCommandPlan(plan), { captureResults: true });
    const replay = await replayResearchTape(result.tapeJson, { captureResults: true });
    assert.equal(replay.allResultsJson, result.allResultsJson);
    const archive = await parseWorkflowResults(replay.allResultsJson!);
    assert.deepEqual((archive.records[0].fields.windows.value as unknown as Array<{ skew: number | null }>).map(row => row.skew), [null, 0, 1]);
    assert.deepEqual(archive.records[1], f.assay);
    assert.deepEqual(parseCommandTape(result.tapeJson).context, { bundle });
    assert.equal((parseCommandTape(result.tapeJson).commands[1].parameters as { recordJson: string }).recordJson, f.originals[0]);
  });

  it('edits and forks experiment-only browser plans without rewriting original files or executing them', async () => {
    const f = await fixtures();
    const empty = serializeCommandPlan({ ...f.plan, commands: [] });
    const added = await executeResearchRequest({ type: 'plan-edit', content: empty, edit: {
      kind: 'set-step', index: null, actionId, parametersText: JSON.stringify({ recordJson: f.originals[0] }),
    } });
    assert.equal(added.type, 'plan-reviewed');
    if (added.type !== 'plan-reviewed') throw new Error('Expected edited plan');
    assert.deepEqual(added.plan.commands, [f.plan.commands[0]]);
    assert.deepEqual(added.genomes, []);
    const record = await recordResearchPlan(f.content);
    const forked = await executeResearchRequest({ type: 'plan-fork', content: record.tapeJson, name: 'Independent copy' });
    assert.equal(forked.type, 'plan-reviewed');
    if (forked.type !== 'plan-reviewed') throw new Error('Expected copied plan');
    assert.deepEqual(forked.plan.commands, f.plan.commands);
    assert.deepEqual(forked.plan.context, { bundle: null });
  });

  it('fails a rehashed false numerical result at its exact step and never regenerates it as a new baseline', async () => {
    const f = await fixtures(), forged = structuredClone(f.assay);
    (forged.fields.result.value as unknown as EpistasisAssayResult).pairs[0].contrast = 99;
    const falseJson = serializeAnalysisRecord(await createAnalysisRecord(forged));
    await parseAnalysisRecord(falseJson); // Hash integrity alone passes.
    const content = serializeCommandPlan({ ...f.plan, commands: [f.plan.commands[1], { actionId, parameters: { recordJson: falseJson } }] });
    validateResearchPlan(content);
    await assert.rejects(recordResearchPlan(content, { captureResults: true }), /Step 2.*differ/i);
    await assert.rejects(executeResearchRequest({ type: 'plan-record', content }), /Step 2.*differ/i);
    const recording = await recordResearchPlan(f.content);
    const tape = parseCommandTape(recording.tapeJson);
    tape.commands[1].expected = analysisJson({ ...f.assay.method, resultId: f.assay.resultId });
    await assert.rejects(replayResearchTape(serializeCommandTape(tape)), /Step 2.*differs/);
    assert.equal(serializeCommandPlan(f.plan), f.content);
  });

  it('rejects malformed, oversized, path, tape and unsupported-method inputs rather than resolving ambient sources', async () => {
    const f = await fixtures();
    for (const parameters of [{ recordJson: '/private/assay.json' }, { recordJson: 'https://example.test/assay.json' },
      { recordJson: f.content }, { recordJson: f.originals[0], path: 'ignored' }, { recordJson: '' }, {}]) {
      assert.throws(() => validateResearchExperiment(analysisJson(parameters)));
    }
    assert.throws(() => validateResearchExperiment({ recordJson: 'é'.repeat(COMMAND_LIMITS.bytes / 2 + 1) }), /10 MiB/);
    const unsupported = structuredClone(f.assay); unsupported.method.version = 'unsupported-future-version';
    const content = serializeCommandPlan({ ...f.plan, commands: [{ actionId,
      parameters: { recordJson: serializeAnalysisRecord(await createAnalysisRecord(unsupported)) } }] });
    await assert.rejects(recordResearchPlan(content), /Step 1/);
    const broken = JSON.parse(f.originals[0].replace(/^\uFEFF/, '')) as AnalysisRecord;
    broken.resultId = '0'.repeat(64);
    await assert.rejects(executeResearchRequest({ type: 'plan-review', content: serializeCommandPlan({ ...f.plan,
      commands: [{ actionId, parameters: { recordJson: JSON.stringify(broken) } }] }) }), /Step 1/);
    const missingGenome = serializeCommandPlan({ ...f.plan, commands: [{ actionId: ActionIds.OverlayGCSkew,
      parameters: { contentId: 'a'.repeat(64), windowSize: 4, stepSize: 4 } }] });
    await assert.rejects(executeResearchRequest({ type: 'plan-review', content: missingGenome }), /Step 1.*captured input bundle/);
    await assert.rejects(recordResearchPlan(missingGenome), /Step 1.*outside the recorded input bundle/);
    for (const context of [{}, { bundle: null, filename: 'private.fa' }, { bundle: 1 }]) {
      assert.throws(() => validateResearchPlan(serializeCommandPlan({ ...f.plan, context })));
    }
  });

  it('binds browser provider replies to the entire submitted experiment and refuses substituted valid records', async () => {
    const f = await fixtures();
    const workflow = fixtureHost(async () => f.digest);
    workflow.start('Captured assay');
    await assert.rejects(workflow.commands.dispatch(actionId, { recordJson: f.originals[0] }), /exact input, method, settings or complete result/);
    assert.equal(workflow.getSnapshot().result, null);
    assert.equal(workflow.commands.getSnapshot().tape.commands.length, 0);
    const record = fixtureHost(async json => (await replayAnalysisRecord(json, 'none')).record);
    record.start('Captured assay');
    await record.commands.dispatch(actionId, { recordJson: f.originals[0] });
    assert.deepEqual(record.getSnapshot().result, f.assay);
    record.commands.stop();
    assert.deepEqual(await record.bundledInputs(signal()), { genomes: [] });
    const copy = fixtureHost(async json => (await replayAnalysisRecord(json, 'none')).record);
    assert.deepEqual(await copy.loadAndReview(record.commands.export(), signal()), { genomes: [] });
    await copy.commands.replay();
    assert.deepEqual(copy.getSnapshot().result, f.assay);

    // Exercise the actual browser adapter's byte-bound worker contract, not
    // only the shared adapter's comparison of canonical analysis contents.
    const { createBrowserResearchWorkflow } = await import('../../web/src/components/overlays/ResearchWorkflowPanel');
    const { useLocalGenomes } = await import('../../web/src/db/local-genomes');
    const reply = await executeResearchRequest({ type: 'experiment-replay', content: f.originals[0], format: 'none' });
    if (reply.type !== 'experiment-replayed') throw new Error('Expected standalone replay reply');
    let response = reply;
    const previousWorker = globalThis.Worker, previousGenomes = useLocalGenomes.getState();
    const workers: ControlledWorker[] = [];
    class ControlledWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      onmessageerror: ((event: MessageEvent) => void) | null = null;
      terminated = false;
      constructor() { workers.push(this); }
      postMessage(request: unknown) {
        assert.deepEqual(request, { type: 'experiment-replay', content: f.originals[0], format: 'none' });
        const result = structuredClone(response);
        queueMicrotask(() => this.onmessage?.({ data: { type: 'result', result } } as MessageEvent));
      }
      terminate() { this.terminated = true; }
    }
    globalThis.Worker = ControlledWorker as unknown as typeof Worker;
    useLocalGenomes.setState({ genomes: [] });
    const binding = createBrowserResearchWorkflow(async () => { assert.fail('Captured experiments must not navigate the explorer.'); });
    try {
      binding.workflow.start('Exact original bytes');
      for (const substitution of [{ ...reply, inputSha256: '0'.repeat(64) }, { ...reply, exportText: f.originals[0] }]) {
        response = substitution;
        await assert.rejects(binding.workflow.commands.dispatch(actionId, { recordJson: f.originals[0] }),
          /original input bytes or requested output/);
        assert.equal(binding.workflow.commands.getSnapshot().tape.commands.length, 0);
        assert.equal(binding.workflow.getSnapshot().result, null);
      }
      response = reply;
      await binding.workflow.commands.dispatch(actionId, { recordJson: f.originals[0] });
      assert.equal(binding.workflow.commands.getSnapshot().tape.commands.length, 1);
      assert.deepEqual(binding.workflow.getSnapshot().result, f.assay);
      assert(workers.every(worker => worker.terminated));
    } finally {
      binding.dispose(); globalThis.Worker = previousWorker; useLocalGenomes.setState(previousGenomes);
    }
  });

  it('cancels an unresponsive provider promptly and ignores its late result after another experiment succeeds', async () => {
    const f = await fixtures(), pending = deferred<AnalysisRecord>(), entered = deferred<void>();
    let calls = 0;
    const workflow = fixtureHost(async json => {
      if (calls++ === 0) { entered.resolve(); return pending.promise; }
      return (await replayAnalysisRecord(json, 'none')).record;
    });
    workflow.start('Owned experiment steps');
    const first = workflow.commands.dispatch(actionId, { recordJson: f.originals[0] });
    const rejected = assert.rejects(first, { name: 'AbortError' });
    await entered.promise; workflow.commands.cancel(); await rejected;
    await workflow.commands.dispatch(actionId, { recordJson: f.originals[1] });
    const accepted = workflow.getSnapshot().result;
    pending.resolve(f.assay);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    assert.strictEqual(workflow.getSnapshot().result, accepted);
    assert.deepEqual(accepted, f.digest);
    assert.equal(workflow.commands.getSnapshot().tape.commands.length, 1);
    workflow.commands.stop();
    assert.equal((parseCommandTape(workflow.commands.export()).commands[0].parameters as { recordJson: string }).recordJson, f.originals[1]);
  });

  it('authors, exports and verifies a native experiment-only draft without altering the opened originals', async () => {
    const f = await fixtures(), directory = await mkdtemp(join(tmpdir(), 'phage-captured-workflow-'));
    const requests: string[] = [];
    const session = new TerminalResearchSession({ run: (...args) => {
      requests.push(args[0].type); return runTerminalResearchWorker(...args);
    } });
    try {
      assert(await session.createDraft('Native assay and digest', null), session.getSnapshot().error ?? '');
      assert.deepEqual(session.getSnapshot().draft!.sources, []);
      assert.throws(session.appendExperiment, /Open a standalone experiment/);
      for (const [index, content] of f.originals.entries()) {
        const file = join(directory, 'experiment-' + index + '.json');
        await writeFile(file, content, { flag: 'wx', mode: 0o600 });
        assert(await session.load(file), session.getSnapshot().error ?? '');
        session.appendExperiment();
        assert.equal(session.getSnapshot().experiment!.verified, null);
        assert.equal(await readFile(file, 'utf8'), content);
      }
      assert.deepEqual(requests, [], 'Opening and appending must not recompute evidence');
      const planFile = join(directory, 'draft.json');
      assert(await session.save(planFile, 'plan'));
      const exported = parseCommandPlan(await readFile(planFile, 'utf8'));
      assert.deepEqual(exported.context, { bundle: null });
      assert.deepEqual(exported.commands, f.plan.commands);
      assert(await session.recordDraft(), session.getSnapshot().error ?? '');
      assert.deepEqual(session.availableResults()!.archive.records, [f.assay, f.digest]);
      assert(await session.replay(), session.getSnapshot().error ?? '');
      assert.equal(session.availableResults()!.provenance, 'verified');
      assert.deepEqual(requests, ['record', 'inspect', 'replay-results']);
      assert.equal(session.getSnapshot().experiment!.json, f.originals[1]);
      assert.equal(session.getSnapshot().experiment!.verified, null);
      const experimentFile = join(directory, 'experiment-1.json');
      const originalBytes = await readFile(experimentFile);
      const originalSha256 = createHash('sha256').update(originalBytes).digest('hex');
      assert(await session.replayExperiment(), session.getSnapshot().error ?? '');
      assert.equal(session.getSnapshot().experiment!.verified!.report.inputRecordSha256, originalSha256);
      const originalCopy = join(directory, 'retained-original.json');
      assert(await session.saveExperiment(originalCopy, 'original'));
      assert.deepEqual(await readFile(originalCopy), originalBytes);
      let report = '';
      assert.equal(await researchWorkflowMain(['replay-experiment', '--input', experimentFile],
        value => { report += value; }, error => assert.fail(error)), 0);
      assert.equal(JSON.parse(report).inputRecordSha256, originalSha256);
    } finally { session.cancel(); }
    let help = '';
    assert.equal(await researchWorkflowMain(['--help'], value => { help += value; }, error => assert.fail(error)), 0);
    assert.match(help, /research\.replayExperiment/); assert.match(help, /bundle: null/);
  });
});
