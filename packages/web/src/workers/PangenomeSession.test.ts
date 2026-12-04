import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { createAnalysisRecord, serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { importLocalGenomes } from '../../../core/src/genome-import';
import { PangenomeSession, executePangenomeRequest, pangenomeLocalLocus, pangenomeVariantNode, pangenomeRequestFromLocalGenomes, pangenomeRequestFromFile,
  type PangenomeWorker, type PangenomeRequest, type PangenomeMessage } from './PangenomeSession';

const content = '>ref\nACGT--ACGT\n>q1\nACGTGGAC-T\n>q2\nATGT--ACGT';
const request: PangenomeRequest = { kind: 'import', content, filename: 'private.fasta' };
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (cause: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function flush() { for (let i = 0; i < 12; i++) await Promise.resolve(); }
class FakeWorker implements PangenomeWorker {
  onmessage: Worker['onmessage'] = null;
  onerror: Worker['onerror'] = null;
  onmessageerror: Worker['onmessageerror'] = null;
  terminated = 0;
  submitted: PangenomeRequest | null = null;
  constructor(private auto = true) {}
  terminate() { this.terminated++; }
  postMessage(value: PangenomeRequest) { this.submitted = structuredClone(value); if (this.auto) void this.complete(); }
  send(message: PangenomeMessage) { this.onmessage?.call(this as unknown as Worker, { data: message } as MessageEvent); }
  async complete() {
    try { this.send({ kind: 'result', result: await executePangenomeRequest(this.submitted!, phase => this.send({ kind: 'progress', phase })) }); }
    catch (cause) { this.send({ kind: 'error', message: cause instanceof Error ? cause.message : String(cause) }); }
  }
}
function fixture(auto = true) {
  const workers: FakeWorker[] = [];
  const session = new PangenomeSession(() => { const worker = new FakeWorker(auto); workers.push(worker); return worker; });
  session.activate();
  return { session, workers };
}
async function analyzed() {
  const f = fixture();
  await f.session.run(request);
  const accepted = f.session.getSnapshot().accepted!;
  await f.session.run({ kind: 'analyze', input: accepted.input, options: { ...accepted.options, referenceId: 'ref' } });
  return f;
}

describe('private sequence graph workspace', () => {
  it('preserves uploaded UTF-8 source formatting and rejects invalid encoding or oversized files before acceptance', async () => {
    const content = '\uFEFF>ref\r\nACGT\r\n>query\r\nACGT\r\n';
    const imported = await pangenomeRequestFromFile(new File([content], 'original.fa'));
    assert.equal(imported.content, content); assert.equal(imported.filename, 'original.fa');
    await assert.rejects(pangenomeRequestFromFile(new File([new Uint8Array([0xc3, 0x28])], 'invalid.fa')));
    let reads = 0;
    await assert.rejects(pangenomeRequestFromFile({ name: 'large.fa', size: 10 * 1024 * 1024 + 1,
      arrayBuffer: async () => { reads++; return new ArrayBuffer(0); } }), /10 MiB/);
    assert.equal(reads, 0);
  });
  it('selects the actual alternate allele or deleted reference at half-open block boundaries', async () => {
    const f = await analyzed(), graph = f.session.getSnapshot().accepted!.graph!;
    for (const [id, sequence, source] of [['v1', 'T', 'q2'], ['v2', 'GG', 'q1'], ['v3', 'G', 'ref']]) {
      const selected = pangenomeVariantNode(graph, id)!;
      assert.equal(graph.nodes.find(node => node.id === selected.nodeId)!.sequence, sequence);
      assert.equal(graph.paths.find(path => path.id === selected.pathId)!.sequenceId, source);
    }
    assert.equal(pangenomeVariantNode(graph, 'absent'), null);
    f.session.deactivate();
  });
  it('finds the supporting insertion node when suffix trimming moves its reference boundary', async () => {
    const loaded = await executePangenomeRequest({ kind: 'import', filename: 'trimmed-insertion.fa', content: '>ref\nA--C\n>alt\n-AAC' });
    const accepted = await executePangenomeRequest({ kind: 'analyze', input: loaded.input,
      options: { ...loaded.options, referenceId: 'ref', terminalGaps: 'alleles' } });
    const graph = accepted.graph!;
    assert.equal(graph.variants.length, 1);
    const variant = graph.variants[0];
    assert.deepEqual([variant.type, variant.referenceStart, variant.referenceEnd, variant.reference, variant.alternate],
      ['insertion', 0, 0, '', 'A']);
    const selected = pangenomeVariantNode(graph, variant.id)!;
    assert.ok(selected);
    const node = graph.nodes.find(value => value.id === selected.nodeId)!;
    assert.deepEqual([node.sequence, node.alignmentStart, node.alignmentEnd, node.referenceStart, node.referenceEnd],
      ['AA', 1, 3, 1, 1]);
    assert.equal(graph.paths.find(path => path.id === selected.pathId)!.sequenceId, 'alt');
  });
  it('skips an adjacent insertion removed by prefix trimming when selecting a substitution', async () => {
    const loaded = await executePangenomeRequest({ kind: 'import', filename: 'trimmed-substitution.fa', content: '>ref\nA-C\n>alt\n-AA' });
    const accepted = await executePangenomeRequest({ kind: 'analyze', input: loaded.input,
      options: { ...loaded.options, referenceId: 'ref', terminalGaps: 'alleles' } });
    const graph = accepted.graph!;
    assert.equal(graph.variants.length, 1);
    const variant = graph.variants[0];
    assert.deepEqual([variant.type, variant.referenceStart, variant.referenceEnd, variant.reference, variant.alternate],
      ['snv', 1, 2, 'C', 'A']);
    const selected = pangenomeVariantNode(graph, variant.id)!;
    assert.ok(selected);
    const node = graph.nodes.find(value => value.id === selected.nodeId)!;
    assert.deepEqual([node.sequence, node.alignmentStart, node.alignmentEnd, node.referenceStart, node.referenceEnd],
      ['A', 2, 3, 1, 2]);
    assert.equal(graph.paths.find(path => path.id === selected.pathId)!.sequenceId, 'alt');
  });
  it('opens only the exact imported reference and treats terminal insertions as boundaries', async () => {
    const first = await importLocalGenomes({ name: 'first.fa', text: '>same\nACGT' });
    const second = await importLocalGenomes({ name: 'second.fa', text: '>same\nACGTGG' });
    const genomes = [...first.genomes, ...second.genomes];
    const loaded = await executePangenomeRequest(pangenomeRequestFromLocalGenomes(genomes, genomes.map(g => g.phage.localGenome!.contentId)));
    const accepted = await executePangenomeRequest({ kind: 'analyze', input: loaded.input,
      options: { ...loaded.options, referenceId: `local-${genomes[0].phage.localGenome!.contentId}`, terminalGaps: 'alleles' } });
    assert.equal(accepted.graph!.variants.length, 1);
    const locus = { kind: 'variant' as const, variantId: accepted.graph!.variants[0].id };
    const target = pangenomeLocalLocus(accepted, genomes, locus);
    assert.equal(target.genome, genomes[0]);
    assert.deepEqual([target.start, target.end, target.strand], [4, 4, '+']);
    assert.deepEqual(target.view, { contentId: genomes[0].phage.localGenome!.contentId, viewMode: 'dna', readingFrame: 0, scrollPosition: 3 });
    assert.throws(() => pangenomeLocalLocus(accepted, second.genomes, locus), /exact original local genome is unavailable/);
    assert.throws(() => pangenomeLocalLocus(accepted, [...genomes, genomes[0]], locus), /unavailable/);
    const replaced = structuredClone(genomes); replaced[0].sequence = 'TGCA';
    assert.throws(() => pangenomeLocalLocus(accepted, replaced, locus), /bases differ/);
    assert.equal(genomes[0].sequence, 'ACGT');
  });
  it('maps reverse and origin-wrapping nodes to each original source span without relabeling the displayed DNA strand', async () => {
    const reference = 'ACGTTGCAAGTCCTAGGATC';
    const complements: Record<string, string> = { A: 'T', C: 'G', G: 'C', T: 'A' };
    const rc = (sequence: string) => [...sequence].reverse().map(base => complements[base]).join('');
    for (const reverse of [false, true]) {
      const oriented = reverse ? rc(reference) : reference;
      const query = oriented.slice(5) + oriented.slice(0, 5);
      const { genomes } = await importLocalGenomes({ name: 'circular.fa', text: `>ref [topology=circular]\n${reference}\n>query [topology=circular]\n${query}` });
      const loaded = await executePangenomeRequest(pangenomeRequestFromLocalGenomes(genomes, genomes.map(g => g.phage.localGenome!.contentId)));
      const accepted = await executePangenomeRequest({ kind: 'analyze', input: loaded.input, options: { ...loaded.options,
        referenceId: `local-${genomes[0].phage.localGenome!.contentId}`, terminalGaps: 'alleles', normalization: 'circular' } });
      const graph = accepted.graph!, path = graph.paths.find(p => p.sequenceId === `local-${genomes[1].phage.localGenome!.contentId}`)!;
      assert.equal(path.nodes.length, 1);
      const spans = [0, 1].map(segmentIndex => pangenomeLocalLocus(accepted, genomes,
        { kind: 'node', pathId: path.id, nodeId: path.nodes[0], segmentIndex }));
      assert.equal(spans.map(span => span.strand === '-' ? rc(query.slice(span.start, span.end)) : query.slice(span.start, span.end)).join(''), reference);
      for (const span of spans) {
        assert.equal(span.genome, genomes[1]); assert.equal(span.view.scrollPosition, span.start);
        assert.equal(span.strand, reverse ? '-' : '+'); assert.equal(span.view.viewMode, 'dna'); assert.equal(span.view.readingFrame, 0);
      }
      assert.throws(() => pangenomeLocalLocus(accepted, genomes, { kind: 'node', pathId: path.id, nodeId: path.nodes[0], segmentIndex: 2 }), /Choose an original-coordinate span/);
    }
  });
  it('refuses to guess an explorer genome from unrelated FASTA names or demo records', async () => {
    const f = await analyzed(), accepted = f.session.getSnapshot().accepted!;
    const { genomes } = await importLocalGenomes({ name: 'same-names.fa', text: '>ref\nACGTACGT\n>q1\nACGTGGACT' });
    assert.throws(() => pangenomeLocalLocus(accepted, genomes, { kind: 'variant', variantId: 'v1' }), /not linked to an imported genome/);
    const demo = await executePangenomeRequest({ kind: 'demo' });
    const computed = await executePangenomeRequest({ kind: 'analyze', input: demo.input, options: demo.options });
    assert.throws(() => pangenomeLocalLocus(computed, genomes, { kind: 'variant', variantId: 'v1' }), /imported local genomes/);
    f.session.deactivate();
  });
  it('separates local ingestion from explicit graph computation', async () => {
    const f = fixture(); await f.session.run(request);
    const accepted = f.session.getSnapshot().accepted!;
    assert.equal(accepted.input.source, 'local'); assert.equal(accepted.graph, null); assert.equal(accepted.record, null);
    assert.equal(f.session.getSnapshot().busy, false); assert.equal(f.workers[0].terminated, 1);
    await f.session.run({ kind: 'analyze', input: accepted.input, options: { ...accepted.options, referenceId: 'ref' } });
    assert.deepEqual(f.session.getSnapshot().accepted!.graph!.variants.map(v => [v.type, v.referenceStart, v.alternate]),
      [['snv', 1, 'T'], ['insertion', 4, 'GG'], ['deletion', 6, '']]);
    assert.equal(f.workers[1].terminated, 1); f.session.deactivate();
  });
  it('preserves known shared bases on either side of ambiguous sequence through the worker record', async () => {
    const loaded = await executePangenomeRequest({ kind: 'import', filename: 'ambiguity.fa', content: '>a\nACNNGT\n>b\nACNNGT' });
    const result = await executePangenomeRequest({ kind: 'analyze', input: loaded.input, options: loaded.options });
    assert.equal(result.graph!.diagnostics.sharedUnambiguousBases, 4);
    assert.deepEqual(result.graph!.nodes.map(node => [node.sequence, node.core, node.ambiguous]),
      [['AC', true, false], ['NN', false, true], ['GT', true, false]]);
    assert.equal((result.record!.fields.diagnostics.value as Record<string, unknown>).sharedUnambiguousBases, 4);
  });
  it('does not load demo data unless explicitly requested', async () => {
    const f = fixture(); assert.equal(f.session.getSnapshot().accepted, null);
    await f.session.run({ ...request, content: 'broken' });
    assert.equal(f.session.getSnapshot().accepted, null); assert.ok(f.session.getSnapshot().error);
    await f.session.run({ kind: 'demo' });
    assert.equal(f.session.getSnapshot().accepted!.input.source, 'demo');
    assert.equal(f.session.getSnapshot().accepted!.graph, null); f.session.deactivate();
  });
  it('preserves accepted data and results after malformed replacement or incompatible alignment', async () => {
    const f = await analyzed(), accepted = f.session.getSnapshot().accepted;
    await f.session.run({ ...request, content: '>one\nRNA\n>two\nUUU' });
    assert.strictEqual(f.session.getSnapshot().accepted, accepted); assert.ok(f.session.getSnapshot().error);
    await f.session.run({ kind: 'analyze', input: accepted!.input, options: { ...accepted!.options, alignment: 'global' } });
    assert.strictEqual(f.session.getSnapshot().accepted, accepted); assert.match(f.session.getSnapshot().error!, /ungapped/);
    f.session.deactivate();
  });
  it('captures parameters and input before a caller can mutate a queued request', async () => {
    const f = fixture();
    const pending: PangenomeRequest = { ...request };
    const running = f.session.run(pending); pending.content = '>changed\nA';
    await running;
    assert.equal(f.session.getSnapshot().accepted!.input.sequences.length, 3);
    const accepted = f.session.getSnapshot().accepted!;
    const work: PangenomeRequest = { kind: 'analyze', input: structuredClone(accepted.input), options: { ...accepted.options, referenceId: 'ref' } };
    const task = f.session.run(work); work.options.referenceId = 'q1'; work.input.sequences[0].sequence = 'AAAA';
    await task;
    assert.equal(f.session.getSnapshot().accepted!.graph!.options.referenceId, 'ref');
    assert.equal(f.session.getSnapshot().accepted!.graph!.referenceLength, 8); f.session.deactivate();
  });
  it('settles cancellation immediately without waiting for a file read and starts no worker', async () => {
    const f = fixture(), read = deferred<PangenomeRequest>();
    const pending = f.session.run(read.promise); f.session.cancel(); await pending;
    assert.equal(f.workers.length, 0); assert.equal(f.session.getSnapshot().busy, false);
    read.resolve(request); await flush(); assert.equal(f.workers.length, 0); f.session.deactivate();
  });
  it('ignores errors from a cancelled file after a newer dataset is accepted', async () => {
    const f = fixture(), read = deferred<PangenomeRequest>();
    const pending = f.session.run(read.promise); f.session.cancel();
    await f.session.run(request); const accepted = f.session.getSnapshot().accepted;
    read.reject(new Error('obsolete read error')); await pending; await flush();
    assert.strictEqual(f.session.getSnapshot().accepted, accepted); assert.equal(f.session.getSnapshot().error, null); f.session.deactivate();
  });
  it('terminates an executing worker and prevents its captured late response overwriting a newer result', async () => {
    const f = fixture(false); const old = f.session.run(request); await flush();
    const first = f.workers[0], stale = first.onmessage!;
    f.session.cancel(); await old; assert.equal(first.terminated, 1);
    const fresh = f.session.run({ ...request, filename: 'replacement.fasta' }); await flush();
    stale.call(first as unknown as Worker, { data: { kind: 'result', result: await executePangenomeRequest(request) } } as MessageEvent);
    assert.equal(f.session.getSnapshot().busy, true); assert.equal(f.session.getSnapshot().accepted, null);
    await f.workers[1].complete(); await fresh;
    assert.equal(f.session.getSnapshot().accepted!.input.name, 'replacement.fasta'); f.session.deactivate();
  });
  it('recovers from construction, transport and worker errors without leaving the workspace busy', async () => {
    const broken = new PangenomeSession(() => { throw new Error('construction failed'); }); broken.activate();
    await broken.run(request); assert.equal(broken.getSnapshot().busy, false); assert.match(broken.getSnapshot().error!, /construction failed/);
    broken.deactivate();
    for (const kind of ['error', 'messageerror', 'unexpected'] as const) {
      const f = fixture(false), running = f.session.run(request); await flush();
      const worker = f.workers[0];
      if (kind === 'error') worker.onerror?.call(worker as unknown as Worker, new Event('error') as ErrorEvent);
      else if (kind === 'messageerror') worker.onmessageerror?.call(worker as unknown as Worker, {} as MessageEvent);
      else worker.onmessage?.call(worker as unknown as Worker, { data: { kind: 'unknown' } } as MessageEvent);
      await running; assert.equal(f.session.getSnapshot().busy, false); assert.ok(f.session.getSnapshot().error); assert.equal(worker.terminated, 1);
      const retry = f.session.run(request); await flush(); await f.workers[1].complete(); await retry;
      assert.ok(f.session.getSnapshot().accepted); assert.equal(f.session.getSnapshot().error, null); f.session.deactivate();
    }
  });
  it('retains accepted experiments across close/reopen while cancelling unfinished work', async () => {
    const f = await analyzed(), accepted = f.session.getSnapshot().accepted;
    f.session.deactivate(); assert.strictEqual(f.session.getSnapshot().accepted, accepted);
    await f.session.run(request); assert.strictEqual(f.session.getSnapshot().accepted, accepted);
    f.session.activate(); await f.session.run({ ...request, filename: 'new.fasta' });
    assert.equal(f.session.getSnapshot().accepted!.input.name, 'new.fasta'); f.session.deactivate();
  });
  it('recognizes saved analysis, recomputes it and verifies exact graph identity', async () => {
    const source = await analyzed(), original = source.session.getSnapshot().accepted!;
    const target = fixture();
    await target.session.run({ kind: 'import', filename: 'record.json', content: serializeAnalysisRecord(original.record!) });
    const restored = target.session.getSnapshot().accepted!;
    assert.equal(restored.verified, true); assert.deepEqual(restored.graph, original.graph);
    assert.equal(restored.record!.resultId, original.record!.resultId); assert.match(target.session.getSnapshot().notice!, /Verified/);
    source.session.deactivate(); target.session.deactivate();
  });
  it('scans a supplied inversion, retains its exact parent and restores both results through the worker', async () => {
    const f = fixture();
    await f.session.run({ kind: 'import', filename: 'inversion.fa', content: '>ref\nGGTAAACGTCAGCGAC\n>query\nGGTACTGACGTTCGAC' });
    const imported = f.session.getSnapshot().accepted!;
    await f.session.run({ kind: 'analyze', input: imported.input, options: { ...imported.options, alignment: 'provided', referenceId: 'ref' } });
    const parent = f.session.getSnapshot().accepted!;
    const parentContent = '\uFEFF' + JSON.stringify(parent.record, null, 2).replaceAll('\n', '\r\n') + '\r\n';
    await f.session.run({ kind: 'inversions', parentContent, options: { minimumLength: 8, flankLength: 4, minimumChangedBases: 2 } });
    const accepted = f.session.getSnapshot().accepted!, experiment = accepted.inversions!;
    assert.equal(f.session.getSnapshot().error, null);
    assert.equal(experiment.parentContent, parentContent);
    assert.equal(accepted.recordContent, parentContent);
    assert.equal(experiment.record.inputs[0].data, parentContent);
    assert.equal(experiment.record.method.id, 'pangenome-aligned-inversions');
    assert.equal(accepted.record!.resultId, parent.record!.resultId);
    assert.deepEqual(accepted.graph, parent.graph);
    assert.deepEqual(experiment.result.candidates.map(candidate => [candidate.sequenceId, candidate.alignmentStart,
      candidate.alignmentEnd, candidate.referenceStart, candidate.referenceEnd, candidate.queryStart, candidate.queryEnd, candidate.changedBases]),
    [['query', 4, 12, 4, 12, 4, 12, 8]]);
    assert.match(f.session.getSnapshot().notice!, /inversion-compatible/);
    const saved = '\uFEFF' + serializeAnalysisRecord(experiment.record);
    f.session.deactivate(); f.session.activate();
    await f.session.run({ kind: 'import', filename: 'inversions.json', content: saved });
    const restored = f.session.getSnapshot().accepted!;
    assert.equal(restored.verified, true);
    assert.equal(restored.inversions!.record.resultId, experiment.record.resultId);
    assert.equal(restored.inversions!.parentContent, parentContent);
    assert.equal(restored.recordContent, parentContent);
    assert.deepEqual(restored.graph, parent.graph);
    assert.match(f.session.getSnapshot().notice!, /Verified/);
    await f.session.run({ kind: 'analyze', input: restored.input, options: restored.options });
    assert.equal(f.session.getSnapshot().accepted!.inversions, undefined);
    assert.equal(f.session.getSnapshot().accepted!.recordContent, undefined);
    f.session.deactivate();
  });
  it('preserves the accepted graph when an inversion scan or a checksum-valid child fails verification', async () => {
    const f = await analyzed(), parent = f.session.getSnapshot().accepted!;
    await f.session.run({ kind: 'inversions', parentContent: serializeAnalysisRecord(parent.record!), options: { flankLength: 0 } });
    assert.strictEqual(f.session.getSnapshot().accepted, parent);
    assert.match(f.session.getSnapshot().error!, /flankLength/);
    await f.session.run({ kind: 'inversions', parentContent: serializeAnalysisRecord(parent.record!), options: { minimumLength: 2, flankLength: 1 } });
    const accepted = f.session.getSnapshot().accepted!, record = structuredClone(accepted.inversions!.record);
    (record.fields.inversions.value as Record<string, unknown>).referenceLength = 999;
    const forged = await createAnalysisRecord({ ...record, inputs: record.inputs.map(({ sha256: _sha, ...value }) => value) });
    await f.session.run({ kind: 'import', filename: 'forged-inversions.json', content: serializeAnalysisRecord(forged) });
    assert.strictEqual(f.session.getSnapshot().accepted, accepted);
    assert.match(f.session.getSnapshot().error!, /Recomputed/);
    const imported = await executePangenomeRequest({ kind: 'import', filename: 'unaligned.fa', content: '>ref\nACGTACGT\n>query\nACGTTCGT' });
    const computed = await executePangenomeRequest({ kind: 'analyze', input: imported.input, options: { ...imported.options, alignment: 'global' } });
    await f.session.run({ kind: 'inversions', parentContent: serializeAnalysisRecord(computed.record!) });
    assert.strictEqual(f.session.getSnapshot().accepted, accepted);
    assert.match(f.session.getSnapshot().error!, /provided coordinate alignment/);
    f.session.deactivate();
  });
  it('cancels an inversion worker without allowing its late child result to replace a newer graph', async () => {
    const source = await analyzed(), parent = source.session.getSnapshot().accepted!;
    const inversion: PangenomeRequest = { kind: 'inversions', parentContent: serializeAnalysisRecord(parent.record!),
      options: { minimumLength: 2, flankLength: 1 } };
    const f = fixture(false), pending = f.session.run(inversion); await flush();
    const oldWorker = f.workers[0], stale = oldWorker.onmessage!;
    f.session.cancel(); await pending;
    assert.equal(oldWorker.terminated, 1);
    const replacement = f.session.run({ ...request, filename: 'replacement.fa' }); await flush();
    await f.workers[1].complete(); await replacement;
    const accepted = f.session.getSnapshot().accepted;
    stale.call(oldWorker as unknown as Worker, { data: { kind: 'result', result: await executePangenomeRequest(inversion) } } as MessageEvent);
    assert.strictEqual(f.session.getSnapshot().accepted, accepted);
    assert.equal(accepted!.inversions, undefined);
    source.session.deactivate(); f.session.deactivate();
  });
  it('does not install a valid-checksum forged graph even when it has compatible inputs and method', async () => {
    const f = await analyzed(), accepted = f.session.getSnapshot().accepted!;
    const record = structuredClone(accepted.record!);
    (record.fields.variants.value as Array<Record<string, unknown>>)[0].referenceStart = 0;
    const forged = await createAnalysisRecord({ ...record, inputs: record.inputs.map(({ sha256: _sha, ...value }) => value) });
    await f.session.run({ kind: 'import', content: serializeAnalysisRecord(forged), filename: 'forged.json' });
    assert.strictEqual(f.session.getSnapshot().accepted, accepted); assert.match(f.session.getSnapshot().error!, /Recomputed/);
    f.session.deactivate();
  });
  it('rejects oversized imports without silently truncating or replacing accepted data', async () => {
    const f = await analyzed(), accepted = f.session.getSnapshot().accepted;
    await f.session.run({ ...request, content: 'X'.repeat(10 * 1024 * 1024 + 1) });
    assert.strictEqual(f.session.getSnapshot().accepted, accepted); assert.match(f.session.getSnapshot().error!, /10 MiB/); f.session.deactivate();
  });
});
