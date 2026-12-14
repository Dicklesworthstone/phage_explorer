import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analysisJson } from '../../core/src/analysis-result';
import { exportLocalGenomeBundle, importLocalGenomes, type GenomeImportResult } from '../../core/src/genome-import';
import { parseCommandPlan, serializeCommandPlan, type CommandPlan } from '../../core/src/command-session';
import { parseWorkflowResults } from '../../core/src/workflow-results';
import { researchPangenomeParameters, researchPhylogenyParameters, researchMosaicParameters, researchRNAParameters } from '../../web/src/keyboard/ResearchWorkflow';
import { ActionIds } from '../../web/src/keyboard/actionRegistry';
import { runResearchWorker } from '../../web/src/components/overlays/ResearchWorkflowPanel';
import { TerminalResearchSession } from './terminal-research-session';
import { loadTerminalGenomeBundle } from './local-genome-session';
import { rebindResearchPlan, recordResearchPlan, replayResearchTape } from './research-replay';
import { researchWorkflowMain, parseWorkflowCommand } from '../../../scripts/research-workflow';

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'phage-plan-inputs-'));
  const existing = await importLocalGenomes({ name: 'initial cohort.fa', text: '\uFEFF>REF\r\nATGAAATAA\r\n>QUERY\r\nATGAAGTAA\r\n' });
  const extra = await importLocalGenomes({ name: 'new sample.fa', text: '>THIRD\nATGAAATAG\n' });
  const ids = existing.genomes.map(genome => genome.phage.localGenome!.contentId);
  const graph = researchPangenomeParameters(ids, { alignment: 'provided', terminalGaps: 'alleles', referenceId: 'local-' + ids[0] });
  const plan: CommandPlan = { format: 'phage-explorer-command-plan', version: 1, name: 'Extend this cohort',
    context: { bundle: exportLocalGenomeBundle(existing.genomes) },
    commands: [{ actionId: ActionIds.OverlayPangenomeGraph, parameters: analysisJson(graph) }] };
  const file = join(directory, 'saved-plan.json');
  await writeFile(file, serializeCommandPlan(plan));
  return { existing, extra, ids, graph, plan, file };
}

describe('extended cohort workflow journey', () => {
  it('reopens, extends and reruns the same private pangenome plan in native and actual browser workers', async () => {
    const f = await fixture(), native = new TerminalResearchSession();
    try {
      assert(await native.load(f.file));
      assert(await native.recordDraft(), native.getSnapshot().error ?? '');
      assert(await native.replay(), native.getSnapshot().error ?? '');
      const previous = native.getSnapshot(), oldBytes = await readFile(f.file, 'utf8');
      const bundle = exportLocalGenomeBundle([...f.existing.genomes, ...f.extra.genomes]);
      assert(await native.extendDraftInputs(bundle), native.getSnapshot().error ?? '');
      assert.equal(native.getSnapshot().draft!.sources.length, 3);
      assert.deepEqual(native.getSnapshot().draft!.plan.commands, f.plan.commands);
      assert.strictEqual(native.getSnapshot().document, previous.document);
      assert.strictEqual(native.getSnapshot().completedRun, previous.completedRun);
      const browser = await runResearchWorker({ type: 'plan-add-genomes', content: oldBytes, bundle, allowAccessionCollisions: false }, new AbortController().signal);
      if (browser.type !== 'plan-reviewed') throw new Error('Expected extended browser plan.');
      assert.deepEqual(browser.inputExtension, { added: 1, duplicates: 2 });
      assert.deepEqual(browser.plan, native.getSnapshot().draft!.plan);
      const ids = [...f.ids, f.extra.genomes[0].phage.localGenome!.contentId];
      const updated = { actionId: ActionIds.OverlayPangenomeGraph,
        parameters: analysisJson(researchPangenomeParameters(ids, f.graph.options)) };
      native.setStep(updated, 0);
      const edited = await runResearchWorker({ type: 'plan-edit', content: serializeCommandPlan(browser.plan),
        edit: { kind: 'set-step', index: 0, actionId: updated.actionId, parametersText: JSON.stringify(updated.parameters) } }, new AbortController().signal);
      if (edited.type !== 'plan-reviewed') throw new Error('Expected updated cohort.');
      const browserRun = await runResearchWorker({ type: 'plan-record', content: serializeCommandPlan(edited.plan) }, new AbortController().signal);
      if (browserRun.type !== 'plan-recorded') throw new Error('Expected browser cohort results.');
      assert(await native.recordDraft(), native.getSnapshot().error ?? '');
      assert.equal(native.getSnapshot().document!.tapeJson, browserRun.result.tapeJson);
      assert.equal(native.availableResults()!.json, browserRun.result.allResultsJson);
      assert.notEqual(native.analysis(1).resultId, previous.completedRun!.archive.records[0].resultId);
      const source = native.analysis(1).inputs[0].data as { sequences: Array<{ id: string }> };
      assert.equal(source.sequences.length, 3);
      assert(await native.replay(), native.getSnapshot().error ?? '');
      assert.deepEqual((await parseWorkflowResults(native.availableResults()!.json)).records,
        (await parseWorkflowResults(browserRun.result.allResultsJson)).records);
      assert.equal(await readFile(f.file, 'utf8'), oldBytes);
    } finally { native.cancel(); }
  }, 30000);

  it('retains the accepted draft and verified output on collisions, rejected commands and cancelled late parsing', async () => {
    const f = await fixture();
    let hold = false, entered = false, release!: (value: GenomeImportResult) => void;
    const blocked = new Promise<GenomeImportResult>(resolve => { release = resolve; });
    const native = new TerminalResearchSession({ parseBundle: (content, signal) => {
      if (hold) { entered = true; return blocked; }
      return loadTerminalGenomeBundle(content, signal);
    } });
    try {
      assert(await native.load(f.file)); assert(await native.recordDraft()); assert(await native.replay());
      const before = native.getSnapshot();
      const conflict = await importLocalGenomes({ name: 'conflicting.fa', text: '>REF\nATGCCCTAA\n' });
      assert.equal(await native.extendDraftInputs(exportLocalGenomeBundle(conflict.genomes)), false);
      assert.match(native.getSnapshot().error ?? '', /Explicitly allow/);
      assert.strictEqual(native.getSnapshot().draft, before.draft);
      assert.strictEqual(native.getSnapshot().completedRun, before.completedRun);
      const bad = structuredClone(f.plan); bad.commands[0].parameters = { foreign: true };
      await assert.rejects(runResearchWorker({ type: 'plan-add-genomes', content: serializeCommandPlan(bad),
        bundle: exportLocalGenomeBundle(f.extra.genomes), allowAccessionCollisions: false }, new AbortController().signal));
      hold = true;
      const pending = native.extendDraftInputs(exportLocalGenomeBundle(f.extra.genomes));
      const end = Date.now() + 3000;
      while (!entered) { if (Date.now() > end) throw new Error('Extension did not begin parsing.'); await new Promise(resolve => setTimeout(resolve, 5)); }
      native.cancel(); assert.equal(await pending, false);
      native.setStep({ actionId: ActionIds.NavGoto, parameters: { contentId: f.ids[0], geneId: null, viewMode: 'dna', readingFrame: 0, scrollPosition: 1 } });
      const changed = native.getSnapshot().draft;
      release(f.existing); await new Promise(resolve => setTimeout(resolve, 20));
      assert.strictEqual(native.getSnapshot().draft, changed);
      assert.strictEqual(native.getSnapshot().document, before.document);
      assert.strictEqual(native.getSnapshot().completedRun, before.completedRun);
      assert.equal(native.getSnapshot().busy, null);
    } finally { native.cancel(); }
  }, 30000);
});

describe('reusable research recipes', () => {
  async function recipe() {
    const parsed = await importLocalGenomes({ name: 'private samples.fa',
      text: '\uFEFF>OLD_A\r\nAAAACCCCTTTT\r\n>OLD_B\r\nAAAAGGGGTTTT\r\n>NEW_A\r\nGGGGTTTTCCCC\r\n>NEW_B\r\nGGGGAAAACCCC\r\n' });
    const ids = parsed.genomes.map(genome => genome.phage.localGenome!.contentId);
    const plan: CommandPlan = { format: 'phage-explorer-command-plan', version: 1, name: 'Original recipe',
      context: { bundle: exportLocalGenomeBundle(parsed.genomes) }, commands: [
        { actionId: ActionIds.OverlayGCSkew, parameters: { contentId: ids[0], windowSize: 4, stepSize: 4 } },
        { actionId: ActionIds.OverlayGel, parameters: { contentId: ids[0], enzymes: [], topology: 'linear' } },
        { actionId: ActionIds.NavGoto, parameters: { contentId: ids[0], geneId: null, viewMode: 'dna', readingFrame: 0, scrollPosition: 0 } },
      ] };
    const bindings = [{ fromContentId: ids[0], toContentId: ids[2] }];
    return { parsed, ids, plan, bindings, content: serializeCommandPlan(plan) };
  }
  it('records a new sample baseline with literal counts, while the original tape still verifies', async () => {
    const f = await recipe();
    const original = await recordResearchPlan(f.content, { captureResults: true });
    const rebound = await rebindResearchPlan(f.content, 'New sample recipe', f.bindings);
    assert.deepEqual(rebound.changedStepIndices, [0, 1, 2]);
    assert.deepEqual(rebound.plan.context, f.plan.context);
    const fresh = await recordResearchPlan(serializeCommandPlan(rebound.plan), { captureResults: true });
    const oldRecord = (await parseWorkflowResults(original.allResultsJson!)).records.find(record => record.method.id === 'sequence-gc-skew')!;
    const newRecord = (await parseWorkflowResults(fresh.allResultsJson!)).records.find(record => record.method.id === 'sequence-gc-skew')!;
    assert.deepEqual((oldRecord.fields.windows.value as Array<{ g: number; c: number }>).map(({ g, c }) => [g, c]), [[0, 0], [0, 4], [0, 0]]);
    assert.deepEqual((newRecord.fields.windows.value as Array<{ g: number; c: number }>).map(({ g, c }) => [g, c]), [[4, 0], [0, 0], [0, 4]]);
    assert.equal(oldRecord.inputs[0].data, 'AAAACCCCTTTT');
    assert.equal(newRecord.inputs[0].data, 'GGGGTTTTCCCC');
    assert.notEqual(newRecord.resultId, oldRecord.resultId);
    assert.equal((await replayResearchTape(original.tapeJson)).report.verified, true);
    assert.equal((await replayResearchTape(fresh.tapeJson)).report.verified, true);
    assert.equal(serializeCommandPlan(f.plan), f.content);
  }, 30000);
  it('maps ordered comparisons, mosaic roles and nested phylogeny reference identities exactly once', async () => {
    const f = await recipe();
    const graph = researchPangenomeParameters([f.ids[0], f.ids[1], f.ids[3]], {
      referenceId: 'local-' + f.ids[0], alignment: 'provided', terminalGaps: 'alleles',
    });
    f.plan.commands = [
      { actionId: ActionIds.OverlayDotPlot, parameters: { contentId: f.ids[0], comparisonContentId: f.ids[1], bins: 3, window: 4 } },
      { actionId: ActionIds.OverlayMosaicRadar, parameters: analysisJson(researchMosaicParameters(f.ids[0], [f.ids[1]])) },
      { actionId: ActionIds.OverlayPangenomeGraph, parameters: analysisJson(graph) },
      { actionId: ActionIds.OverlayPhylodynamics, parameters: analysisJson(researchPhylogenyParameters(graph, 'Recorded tree',
        'Explicit same-column experimental assumption', { seed: 19, bootstrap: 0 })) },
    ];
    const mapped = await rebindResearchPlan(serializeCommandPlan(f.plan), 'Mapped cohort', f.bindings);
    const pair = mapped.plan.commands[0].parameters as { contentId: string; comparisonContentId: string };
    assert.equal(pair.contentId, f.ids[2]); assert.equal(pair.comparisonContentId, f.ids[1]);
    const mosaic = mapped.plan.commands[1].parameters as { queryContentId: string; referenceContentIds: string[] };
    assert.equal(mosaic.queryContentId, f.ids[2]); assert.deepEqual(mosaic.referenceContentIds, [f.ids[1]]);
    const mappedGraph = mapped.plan.commands[2].parameters as unknown as typeof graph;
    assert.deepEqual(mappedGraph.contentIds, [f.ids[2], f.ids[1], f.ids[3]].sort());
    assert.equal(mappedGraph.options.referenceId, 'local-' + f.ids[2]);
    const tree = mapped.plan.commands[3].parameters as { pangenome: unknown; reference: string; options: { seed: number } };
    assert.deepEqual(tree.pangenome, mappedGraph); assert.equal(tree.options.seed, 19);
    assert.equal(tree.reference, 'Explicit same-column experimental assumption');
    const computed = await recordResearchPlan(serializeCommandPlan(mapped.plan));
    assert.equal((await replayResearchTape(computed.tapeJson)).report.verified, true);
  }, 30000);
  it('refuses source-specific coordinates, annotation IDs, topology conflicts and incompatible axes before running anything', async () => {
    const f = await recipe();
    const check = (parameters: CommandPlan['commands'][number], reason: RegExp) => assert.rejects(
      rebindResearchPlan(serializeCommandPlan({ ...f.plan, commands: [parameters] }), 'Invalid reuse', f.bindings), reason);
    await check({ actionId: ActionIds.NavGoto, parameters: { contentId: f.ids[0], geneId: null, viewMode: 'dna', readingFrame: 0, scrollPosition: 2 } }, /Step 1.*source-specific/);
    await check({ actionId: ActionIds.OverlayRNAStructure, parameters: analysisJson(researchRNAParameters(f.ids[0],
      { geneId: null, start: 0, end: 9, strand: '+' }, { windowSize: 9, stepSize: 9, includeSynonymousStress: false })) }, /Step 1.*RNA intervals/);
    const annotated = (accession: string) => `LOCUS       ${accession} 9 bp DNA linear\nACCESSION   ${accession}\nFEATURES             Location/Qualifiers\n     CDS             1..9\n                     /locus_tag="cds1"\nORIGIN\n        1 atgaaataa\n//\n`;
    const a = await importLocalGenomes({ name: 'old.gb', text: annotated('OLD') });
    const b = await importLocalGenomes({ name: 'new.gb', text: annotated('NEW') });
    const oldId = a.genomes[0].phage.localGenome!.contentId, newId = b.genomes[0].phage.localGenome!.contentId;
    const selected: CommandPlan = { ...f.plan, context: { bundle: exportLocalGenomeBundle([...a.genomes, ...b.genomes]) },
      commands: [{ actionId: ActionIds.OverlayCodonAdaptation, parameters: { contentId: oldId, geneId: a.genomes[0].phage.genes[0].id } }] };
    await assert.rejects(rebindResearchPlan(serializeCommandPlan(selected), 'Different CDS', [{ fromContentId: oldId, toContentId: newId }]), /Step 1.*Selected CDS IDs/);
    const circle = await importLocalGenomes({ name: 'circle.fa', text: '>CIRCLE [topology=circular]\nACGT\n' });
    const combined = { ...f.plan, context: { bundle: exportLocalGenomeBundle([...f.parsed.genomes, ...circle.genomes]) } };
    const circularBinding = [{ fromContentId: f.ids[0], toContentId: circle.genomes[0].phage.localGenome!.contentId }];
    await assert.rejects(rebindResearchPlan(serializeCommandPlan(combined), 'Conflicting topology', circularBinding), /Step 2.*topology/);
    combined.commands = [{ actionId: ActionIds.OverlayDotPlot, parameters: { contentId: f.ids[0], comparisonContentId: null, bins: 3, window: 8 } }];
    await assert.rejects(rebindResearchPlan(serializeCommandPlan(combined), 'Short axis', circularBinding), /Step 1.*window must fit/);
  });
  it('provides a usable native command with no-overwrite and metadata-only stdout', async () => {
    const f = await recipe(), directory = await mkdtemp(join(tmpdir(), 'phage-rebind-cli-'));
    const input = join(directory, 'original.json'), bindings = join(directory, 'map.json'), output = join(directory, 'new-plan.json');
    await writeFile(input, f.content); await writeFile(bindings, JSON.stringify(f.bindings));
    const args = ['rebind-plan', '--input', input, '--name', 'Native new sample', '--bindings', bindings, '--output', output];
    assert.equal(parseWorkflowCommand(args).type, 'rebind-plan');
    let stdout = '', stderr = '';
    assert.equal(await researchWorkflowMain(args, text => { stdout += text; }, text => { stderr += text; }), 0, stderr);
    const report = JSON.parse(stdout), saved = parseCommandPlan(await readFile(output, 'utf8'));
    assert.deepEqual(report.changedSteps, [1, 2, 3]); assert.equal(report.name, 'Native new sample');
    assert.equal(stdout.includes('AAAACCCCTTTT'), false); assert.equal(stdout.includes('GGGGTTTTCCCC'), false);
    assert.equal(saved.name, 'Native new sample'); assert.deepEqual(saved.context, f.plan.context);
    assert.equal((await stat(output)).mode & 0o777, 0o600);
    assert.equal(await readFile(input, 'utf8'), f.content);
    const before = await readFile(output, 'utf8');
    assert.equal(await researchWorkflowMain(args, () => {}, () => {}), 1);
    assert.equal(await readFile(output, 'utf8'), before);
    const controller = new AbortController(); controller.abort();
    assert.equal(await researchWorkflowMain([...args.slice(0, -1), join(directory, 'cancelled.json')], () => {}, () => {}, { signal: controller.signal }), 130);
    await assert.rejects(stat(join(directory, 'cancelled.json')), { code: 'ENOENT' });
    const computed = await recordResearchPlan(before);
    assert.equal((await replayResearchTape(computed.tapeJson)).report.verified, true);
    for (const invalid of [args.filter((_, index) => index !== 3 && index !== 4), [...args, '--results'], [...args, '--name', 'Again']]) {
      assert.throws(() => parseWorkflowCommand(invalid));
    }
  }, 30000);
});
