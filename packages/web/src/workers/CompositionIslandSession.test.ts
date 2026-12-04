import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { createAnalysisRecord, serializeAnalysisRecord, parseAnalysisRecord } from '../../../core/src/analysis-result';
import { importLocalGenomes } from '../../../core/src/genome-import';
import { serializeCompositionIslandInput, type CompositionIslandInput } from '../../../comparison/src/hgt-tracer';
import { CompositionIslandSession, executeCompositionIslandRequest, readRepositoryCompositionInput,
  type CompositionIslandRequest, type CompositionIslandMessage, type CompositionIslandWorker } from './CompositionIslandSession';

const sequence = 'A'.repeat(80) + 'G'.repeat(80) + 'A'.repeat(80);
function request(): Extract<CompositionIslandRequest, { kind: 'analyze' }> {
  const source = (id: string, bases: string) => ({ id, label: id, accession: null, sequence: bases, source: 'demo' as const,
    sourceDescription: 'Literal arithmetic test control', sourceReference: null, sourceLicense: null, sourceStart: 0, sourceLength: bases.length });
  const input: CompositionIslandInput = { format: 'phage-explorer-composition-islands', version: 1, genes: [],
    dataset: { format: 'phage-explorer-mosaic-dataset', version: 1, name: 'GC control', query: source('query', sequence),
      references: [source('complement', 'C'.repeat(80)), source('unrelated', 'A'.repeat(80))], excludedReferences: [] } };
  return { kind: 'analyze', input, options: { window: 80, step: 80, zThreshold: 1 } };
}
class Probe implements CompositionIslandWorker {
  onmessage: CompositionIslandWorker['onmessage'] = null; onerror: CompositionIslandWorker['onerror'] = null;
  onmessageerror: CompositionIslandWorker['onmessageerror'] = null;
  requests: CompositionIslandRequest[] = []; terminated = 0;
  postMessage(value: CompositionIslandRequest) { this.requests.push(value); }
  terminate() { this.terminated++; }
  emit(value: CompositionIslandMessage) { this.onmessage?.({ data: value } as MessageEvent<CompositionIslandMessage>); }
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
function session() {
  const scope = {}, workers: Probe[] = [], value = new CompositionIslandSession(() => { const worker = new Probe(); workers.push(worker); return worker; });
  value.activate(); value.setScope(scope); return { scope, workers, value };
}
describe('complete composition-island browser workflow', () => {
  it('imports real supplied bases and replays every numerical field while rejecting rehashed forged output', async () => {
    const input = request(), result = await executeCompositionIslandRequest({ kind: 'import', content: '\uFEFF' + serializeCompositionIslandInput(input.input), options: input.options });
    const record = await parseAnalysisRecord(result.recordJson);
    const evidence = record.fields.analysis.value as { islands: Array<{ start: number; end: number; closestReference: string }> };
    assert.deepEqual(evidence.islands.map(region => [region.start, region.end, region.closestReference]), [[80, 160, 'complement']]);
    const replay = await executeCompositionIslandRequest({ kind: 'replay', content: '\uFEFF' + result.recordJson });
    assert.equal(replay.recordJson, result.recordJson);
    const forged = await createAnalysisRecord({ ...record, fields: { ...record.fields, coverage: { ...record.fields.coverage, label: 'Invented complete-reference coverage' } } });
    await assert.rejects(executeCompositionIslandRequest({ kind: 'replay', content: serializeAnalysisRecord(forged) }), /differs/);
  });
  it('captures matching annotations and complete private query; excludes itself and rejects incomplete/fingerprint-mismatched reads', async () => {
    const imported = await importLocalGenomes({ name: 'private.fa', text: '>query\n' + sequence });
    const phage = imported.genomes[0].phage;
    const repository = { listPhages: async () => [phage], getFullGenomeLength: async () => sequence.length,
      getSequenceWindow: async (_id: number, start: number, end: number) => sequence.slice(start, end) };
    const input = await readRepositoryCompositionInput(repository, phage, new AbortController().signal);
    assert.equal(input.dataset.query.sequence, sequence); assert.deepEqual(input.dataset.references, []);
    assert.equal(input.dataset.query.source, 'local'); assert.deepEqual(input.genes, phage.genes);
    await assert.rejects(readRepositoryCompositionInput({ ...repository, getSequenceWindow: async () => sequence.slice(1) }, phage, new AbortController().signal), /incomplete/);
    await assert.rejects(readRepositoryCompositionInput({ ...repository, getSequenceWindow: async () => 'T' + sequence.slice(1) }, phage, new AbortController().signal), /fingerprint/);
    const controller = new AbortController();
    await assert.rejects(readRepositoryCompositionInput({ ...repository, getFullGenomeLength: async () => { controller.abort(); return 240; } }, phage, controller.signal), /cancel|abort/i);
  });
  it('stops delayed reads and old worker replies after source replacement, even when numeric IDs are reused', async () => {
    const { value, scope, workers } = session();
    let release!: (input: CompositionIslandRequest) => void;
    const pending = value.run(scope, () => new Promise(done => { release = done; }));
    value.cancel(); assert.equal(await pending, false); release(request()); await tick(); assert.equal(workers.length, 0);
    const old = value.run(scope, request()); await tick(); const late = workers[0].onmessage!;
    value.setScope({}); assert.equal(await old, false); assert.equal(workers[0].terminated, 1);
    late({ data: await executeCompositionIslandRequest(request()) } as MessageEvent<CompositionIslandMessage>);
    await tick(); assert.equal(value.getSnapshot().accepted, null); value.deactivate();
  });
  it('binds the complete reply to request bases and settings, preserving prior accepted evidence on failure', async () => {
    const { value, scope, workers } = session();
    const first = value.run(scope, request()); await tick(); workers[0].emit(await executeCompositionIslandRequest(workers[0].requests[0]));
    assert.equal(await first, true); const accepted = value.getSnapshot().accepted;
    const changed = request(); changed.input.dataset.references[0].sequence = 'A'.repeat(80);
    const pending = value.run(scope, changed); changed.input.dataset.query.label = 'mutated after call'; await tick();
    assert.equal(workers[1].requests[0].kind === 'analyze' && workers[1].requests[0].input.dataset.query.label, 'query');
    workers[1].emit(await executeCompositionIslandRequest(request()));
    assert.equal(await pending, false); assert.equal(value.getSnapshot().accepted, accepted); assert.match(value.getSnapshot().error!, /different inputs/);
    const retry = value.run(scope, request()); await tick(); workers[2].onmessageerror?.({} as MessageEvent);
    assert.equal(await retry, false); assert.equal(value.getSnapshot().busy, false); assert.equal(workers[2].terminated, 1); value.deactivate();
  });
  it('rejects a wrong source record even if the worker echoes the expected request identity', async () => {
    const { value, scope, workers } = session();
    const original = request(), expected = await executeCompositionIslandRequest(original), changed = request();
    changed.input.dataset.query.label = 'Wrong supplied query'; const wrong = await executeCompositionIslandRequest(changed);
    const pending = value.run(scope, original); await tick(); workers[0].emit({ ...wrong, requestSha256: expected.requestSha256 });
    assert.equal(await pending, false); assert.equal(value.getSnapshot().accepted, null); assert.match(value.getSnapshot().error!, /changed captured sources/); value.deactivate();
  });
  it('rejects hash-valid malformed numerical records before either renderer can access them', async () => {
    const { value, scope, workers } = session(), submitted = request(), reply = await executeCompositionIslandRequest(submitted);
    const record = await parseAnalysisRecord(reply.recordJson);
    const forged = await createAnalysisRecord({ ...record, fields: { ...record.fields, analysis: { ...record.fields.analysis,
      value: { windows: [], islands: [], diagnostics: {}, referencePanel: {} } } } });
    const pending = value.run(scope, submitted); await tick(); workers[0].emit({ ...reply, recordJson: serializeAnalysisRecord(forged) });
    assert.equal(await pending, false); assert.equal(value.getSnapshot().accepted, null);
    assert.match(value.getSnapshot().error!, /malformed numerical evidence/); assert.equal(workers[0].terminated, 1); value.deactivate();
  });
  it('cancels a superseded parameter request and verifies an actual replay acceptance', async () => {
    const { value, scope, workers } = session();
    const old = value.run(scope, request()); await tick(); const stale = workers[0].onmessage!;
    const changed = request(); changed.options.zThreshold = 2;
    const replacement = value.run(scope, changed); await tick(); assert.equal(await old, false);
    stale({ data: await executeCompositionIslandRequest(request()) } as MessageEvent<CompositionIslandMessage>);
    workers[1].emit(await executeCompositionIslandRequest(changed)); assert.equal(await replacement, true);
    assert.equal(value.getSnapshot().accepted!.result.islands.length, 0);
    const content = serializeAnalysisRecord(value.getSnapshot().accepted!.record), replay = value.run(scope, { kind: 'replay', content }); await tick();
    workers[2].emit(await executeCompositionIslandRequest({ kind: 'replay', content })); assert.equal(await replay, true); assert.equal(value.getSnapshot().verified, true); value.deactivate();
  });
});
