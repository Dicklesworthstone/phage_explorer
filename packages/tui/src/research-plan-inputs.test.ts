import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analysisJson } from '../../core/src/analysis-result';
import { exportLocalGenomeBundle, importLocalGenomes, type GenomeImportResult } from '../../core/src/genome-import';
import { serializeCommandPlan, type CommandPlan } from '../../core/src/command-session';
import { parseWorkflowResults } from '../../core/src/workflow-results';
import { researchPangenomeParameters } from '../../web/src/keyboard/ResearchWorkflow';
import { ActionIds } from '../../web/src/keyboard/actionRegistry';
import { runResearchWorker } from '../../web/src/components/overlays/ResearchWorkflowPanel';
import { TerminalResearchSession } from './terminal-research-session';
import { loadTerminalGenomeBundle } from './local-genome-session';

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
