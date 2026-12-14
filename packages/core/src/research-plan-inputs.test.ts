import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { exportLocalGenomeBundle, importLocalGenomes, type GenomeImportResult } from './genome-import';
import { serializeCommandPlan, type CommandPlan } from './command-session';
import { extendResearchPlanInputs, rebindResearchPlanInputs, type ResearchPlanCommandRebinder } from './research-plan-inputs';

async function source(name: string, text: string) {
  const parsed = await importLocalGenomes({ name, text });
  return { ...parsed, bundle: exportLocalGenomeBundle(parsed.genomes) };
}
function plan(bundle: string | null): CommandPlan {
  return { format: 'phage-explorer-command-plan', version: 1, name: 'Preserve my research', context: { bundle }, commands: [] };
}

describe('research plan input extension', () => {
  it('preserves old originals, commands and view while stably appending exact new source records', async () => {
    const original = await source('original α.fa', '\uFEFF>ORIGINAL\r\nACGT\r\n');
    const duplicate = await source('renamed.fa', '>ORIGINAL\nacgt\n');
    const extra = await source('two records.fa', '>ORIGINAL\nACGT\n>SECOND\nAGGT\n');
    const id = original.genomes[0].phage.localGenome!.contentId;
    const view = { contentId: id, viewMode: 'dna' as const, readingFrame: 0 as const, scrollPosition: 1 };
    const initial = plan(exportLocalGenomeBundle(original.genomes, view));
    initial.commands = [{ actionId: 'nav.goto', parameters: { ...view, geneId: null } }];
    const before = serializeCommandPlan(initial);
    const extended = await extendResearchPlanInputs(before, exportLocalGenomeBundle([...duplicate.genomes, ...extra.genomes]));
    assert.equal(extended.added, 1); assert.equal(extended.duplicates, 1);
    assert.deepEqual(extended.plan.commands, initial.commands);
    assert.equal(serializeCommandPlan(initial), before);
    const captured = (extended.plan.context as { bundle: string }).bundle;
    const envelope = JSON.parse(captured);
    assert.deepEqual(envelope.inputs, [original.genomes[0].original, extra.genomes[1].original]);
    assert.deepEqual(envelope.view, view);
    const parsed = await importLocalGenomes({ name: 'extended.json', text: captured });
    assert.deepEqual(parsed.genomes[0], original.genomes[0]);
    assert.deepEqual(parsed.genomes[1], extra.genomes[1]);
    const repeated = await extendResearchPlanInputs(serializeCommandPlan(extended.plan), extra.bundle);
    assert.equal(repeated.added, 0); assert.equal(repeated.duplicates, 2);
    assert.deepEqual(repeated.plan, extended.plan, 'a duplicate-only extension retains original bundle bytes');
  });

  it('requires explicit new accession collisions while preserving legitimate preexisting distinct sources', async () => {
    const first = await source('first.fa', '>SAME\nACGT\n');
    const second = await source('second.fa', '>SAME\nAGGT\n');
    const third = await source('third.fa', '>THIRD\nTTTT\n');
    const initial = serializeCommandPlan(plan(first.bundle));
    await assert.rejects(extendResearchPlanInputs(initial, second.bundle), /Accession SAME.*Explicitly allow/);
    const accepted = await extendResearchPlanInputs(initial, second.bundle, { allowAccessionCollisions: true });
    assert.equal(accepted.added, 1);
    const more = await extendResearchPlanInputs(serializeCommandPlan(accepted.plan), third.bundle);
    const genomes = await importLocalGenomes({ name: 'more.json', text: (more.plan.context as { bundle: string }).bundle });
    assert.deepEqual(genomes.genomes.map(genome => genome.phage.localGenome!.contentId),
      [...first.genomes, ...second.genomes, ...third.genomes].map(genome => genome.phage.localGenome!.contentId));
    assert.equal(more.added, 1);
  });

  it('adds genome inputs to an experiment-only plan without altering its captured experiments', async () => {
    const first = await source('sample.fa', '>SAMPLE\nACGT\n');
    const initial = plan(null);
    // Parameter bytes remain opaque here; canonical action validation is the
    // frontend's next acceptance gate, not a reason to rewrite an experiment.
    initial.commands = [{ actionId: 'research.replayExperiment', parameters: { recordJson: 'original captured bytes' } }];
    const extended = await extendResearchPlanInputs(serializeCommandPlan(initial), first.bundle);
    assert.deepEqual(extended.plan.commands, initial.commands); assert.equal(extended.added, 1);
    assert.equal(JSON.parse((extended.plan.context as { bundle: string }).bundle).view, undefined);
  });

  it('checks combined raw-source limits, even when the unique genome count would fit', async () => {
    const multi = (start: number, end: number) => Array.from({ length: end - start }, (_, i) => `>GENOME_${i + start}\nACGT\n`).join('');
    const first = await source('first sixty.fa', multi(0, 60));
    const second = await source('overlapping sixty.fa', multi(40, 100));
    await assert.rejects(extendResearchPlanInputs(serializeCommandPlan(plan(first.bundle)), second.bundle), /1–100 records/);
  });

  it('rejects unsupported envelopes, versions, references and nonboolean collision decisions', async () => {
    const first = await source('sample.fa', '>SAMPLE\nACGT\n');
    const initial = serializeCommandPlan(plan(first.bundle));
    for (const bad of [JSON.stringify({ ...JSON.parse(first.bundle), version: 2 }),
      JSON.stringify({ ...JSON.parse(first.bundle), references: ['https://example.test/genome'] }),
      JSON.stringify({ format: 'phage-explorer-local-genomes', version: 1, inputs: [{ name: 'nested.json', text: first.bundle }] }),
      JSON.stringify({ format: 'phage-explorer-local-genomes', version: 1, inputs: [{ name: 'absent.fa', path: '/private/source' }] })]) {
      await assert.rejects(extendResearchPlanInputs(initial, bad));
    }
    await assert.rejects(extendResearchPlanInputs(JSON.stringify({ ...plan(first.bundle), version: 2 }), first.bundle));
    await assert.rejects(extendResearchPlanInputs(initial, first.bundle, { allowAccessionCollisions: 'yes' as unknown as boolean }));
  });

  it('cancels ignored provider work promptly and snapshots the collision choice before awaiting input parsing', async () => {
    const first = await source('one.fa', '>SAME\nACGT\n'), second = await source('two.fa', '>SAME\nAGGT\n');
    const initial = serializeCommandPlan(plan(first.bundle));
    let resolve!: (value: GenomeImportResult) => void;
    const held = new Promise<GenomeImportResult>(done => { resolve = done; });
    const controller = new AbortController();
    const pending = extendResearchPlanInputs(initial, second.bundle, { signal: controller.signal, parseBundle: () => held });
    controller.abort(); await assert.rejects(pending, { name: 'AbortError' }); resolve(first);
    const options = { allowAccessionCollisions: false };
    const changed = extendResearchPlanInputs(initial, second.bundle, options); options.allowAccessionCollisions = true;
    await assert.rejects(changed, /Explicitly allow/);
  });
});

describe('research recipe source integrity', () => {
  const rebind: ResearchPlanCommandRebinder = (command, replace) => {
    const parameters = command.parameters as { contentId: string; referenceText: string };
    return { ...command, parameters: { ...parameters, contentId: replace(parameters.contentId) } };
  };
  async function recipe() {
    const captured = await source('private originals.fa', '\uFEFF>A\r\nAAAACCCCTTTT\r\n>B\r\nGGGGTTTTCCCC\r\n>C\r\nACGTACGTACGT\r\n');
    const ids = captured.genomes.map(genome => genome.phage.localGenome!.contentId);
    const initial = plan(captured.bundle);
    initial.commands = [{ actionId: 'overlay.gcSkew', parameters: { contentId: ids[0], referenceText: `retain exact ${ids[0]} evidence` } }];
    return { captured, ids, initial, content: serializeCommandPlan(initial) };
  }
  it('preserves complete original bytes and opaque references in a separately named draft', async () => {
    const f = await recipe();
    const output = await rebindResearchPlanInputs(f.content, 'New sample', [{ fromContentId: f.ids[0], toContentId: f.ids[1] }], rebind);
    assert.deepEqual(output.plan.context, f.initial.context);
    assert.deepEqual(output.changedStepIndices, [0]);
    assert.deepEqual(output.plan.commands[0].parameters, { contentId: f.ids[1], referenceText: `retain exact ${f.ids[0]} evidence` });
    assert.equal(serializeCommandPlan(f.initial), f.content);
    assert.equal(Object.hasOwn(output.plan.commands[0], 'expected'), false);
  });
  it('applies swaps simultaneously and rejects partial collapse onto an unchanged recipe source', async () => {
    const f = await recipe();
    f.initial.commands.push({ actionId: 'overlay.gcSkew', parameters: { contentId: f.ids[1], referenceText: 'separate' } });
    const content = serializeCommandPlan(f.initial);
    const output = await rebindResearchPlanInputs(content, 'Swapped controls', [
      { fromContentId: f.ids[0], toContentId: f.ids[1] }, { fromContentId: f.ids[1], toContentId: f.ids[0] },
    ], rebind);
    assert.deepEqual(output.plan.commands.map(command => (command.parameters as { contentId: string }).contentId), [f.ids[1], f.ids[0]]);
    await assert.rejects(rebindResearchPlanInputs(content, 'Collapsed', [{ fromContentId: f.ids[0], toContentId: f.ids[1] }], rebind), /collapse distinct/);
  });
  it('refuses ambiguous, absent, unused and unchanged bindings before producing a draft', async () => {
    const f = await recipe(), valid = { fromContentId: f.ids[0], toContentId: f.ids[1] };
    for (const bindings of [[], [valid, valid], [valid, { fromContentId: f.ids[2], toContentId: f.ids[1] }],
      [{ fromContentId: f.ids[0], toContentId: f.ids[0] }], [{ fromContentId: f.ids[0], toContentId: 'f'.repeat(64) }],
      [{ fromContentId: f.ids[2], toContentId: f.ids[1] }]]) {
      await assert.rejects(rebindResearchPlanInputs(f.content, 'Invalid mapping', bindings, rebind));
    }
    await assert.rejects(rebindResearchPlanInputs(f.content, f.initial.name, [valid], rebind), /different name/);
    await assert.rejects(rebindResearchPlanInputs(JSON.stringify({ ...f.initial, format: 'phage-explorer-commands',
      commands: f.initial.commands.map(command => ({ ...command, expected: null })) }), 'Tape rewrite', [valid], rebind), /Unsupported command plan/);
    assert.equal(serializeCommandPlan(f.initial), f.content);
  });
  it('snapshots mapping choices before parsing and cancels a late parser without returning a draft', async () => {
    const f = await recipe();
    let release!: (value: GenomeImportResult) => void;
    const held = new Promise<GenomeImportResult>(resolve => { release = resolve; });
    const bindings = [{ fromContentId: f.ids[0], toContentId: f.ids[1] }];
    const pending = rebindResearchPlanInputs(f.content, 'Snapshot', bindings, rebind, { parseBundle: () => held });
    bindings[0].toContentId = f.ids[2]; release(f.captured);
    assert.equal(((await pending).plan.commands[0].parameters as { contentId: string }).contentId, f.ids[1]);
    const controller = new AbortController();
    const cancelled = rebindResearchPlanInputs(f.content, 'Cancelled', bindings, rebind,
      { signal: controller.signal, parseBundle: () => new Promise(() => {}) });
    controller.abort(); await assert.rejects(cancelled, { name: 'AbortError' });
  });
});
