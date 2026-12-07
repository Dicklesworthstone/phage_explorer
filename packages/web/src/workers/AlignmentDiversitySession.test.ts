import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { AlignmentDiversitySession, executeAlignmentDiversityRequest, type AlignmentDiversityRequest,
  type AlignmentDiversityWorker, type AlignmentDiversityMessage } from './AlignmentDiversitySession';
import { readCompatibilityFile } from './AlignmentCompatibilitySession';
import { serializeAnalysisRecord } from '../../../core/src/analysis-result';
import type { AlignmentDiversityInput } from '../../../core/src/analysis/alignment-diversity';

const input: AlignmentDiversityInput = { format: 'phage-explorer-alignment-diversity', version: 1, name: 'Owned cohort',
  source: { kind: 'demo', reference: 'Synthetic observations', version: '1', license: null },
  alignment: { fasta: '\uFEFF>a\r\nAAAAAAAA\r\n>b\r\nACAAAAAA\r\n>c\r\nACCAAAAA\r\n>d\r\nGCCAAAAA\r\n',
    homologous: true, method: 'Synthetic', reference: 'Hand-constructed homology' },
  sampling: { unit: 'haploid-genomes', description: 'Four synthetic sampled haploid genomes' } };
class ControlledWorker implements AlignmentDiversityWorker {
  onmessage: AlignmentDiversityWorker['onmessage'] = null;
  onerror: AlignmentDiversityWorker['onerror'] = null;
  onmessageerror: AlignmentDiversityWorker['onmessageerror'] = null;
  request: AlignmentDiversityRequest | null = null; terminated = false;
  postMessage(request: AlignmentDiversityRequest) { this.request = request; }
  terminate() { this.terminated = true; }
  async complete() { assert(this.request); const value = await executeAlignmentDiversityRequest(this.request);
    this.onmessage?.({ data: { kind: 'result', value } } as MessageEvent<AlignmentDiversityMessage>); return value; }
}
function setup(timeout = 30000) {
  const workers: ControlledWorker[] = [], session = new AlignmentDiversitySession(() => { const worker = new ControlledWorker(); workers.push(worker); return worker; }, timeout);
  session.activate(); return { workers, session };
}
async function until(predicate: () => boolean) {
  const end = Date.now() + 3000;
  while (!predicate()) { if (Date.now() > end) throw new Error('Worker not started'); await new Promise(resolve => setTimeout(resolve, 1)); }
}

test('prepared JSON imports exact source, saved replay restores every scientific setting and unavailable status', async () => {
  const prepared = await executeAlignmentDiversityRequest({ kind: 'import', content: JSON.stringify(input) });
  assert.equal(prepared.verified, false); assert.equal(prepared.input.alignment.fasta, input.alignment.fasta);
  assert.equal(prepared.options.windowColumns, 1000);
  const altered = structuredClone(input); altered.alignment.fasta = '>a\nAAAAA\n>b\nACAAA\n>c\nAGCAA\n>d\nGCCAA\n';
  const original = await executeAlignmentDiversityRequest({ kind: 'analyze', input: altered, options: { start: 1, end: 5, windowColumns: 3, stepColumns: 1 } });
  assert.equal(original.result.overall.tajimaD.status, 'multiallelic-sites');
  const { workers, session } = setup();
  const run = session.run({ kind: 'replay', content: serializeAnalysisRecord(original.record) }); await until(() => workers.length === 1); await workers[0].complete();
  assert.equal(await run, true); assert.equal(workers[0].terminated, true);
  assert.equal(session.getSnapshot().accepted?.verified, true); assert.deepEqual(session.getSnapshot().accepted?.options, original.options);
  assert.equal(session.getSnapshot().accepted?.result.overall.tajimaD.value, null); session.deactivate();
});

test('a replaced worker or cancelled slow file cannot publish stale results', async () => {
  const { workers, session } = setup();
  const first = session.run({ kind: 'analyze', input }); await until(() => workers.length === 1);
  const deliver = workers[0].onmessage!;
  const second = session.run({ kind: 'analyze', input, options: { windowColumns: 4, stepColumns: 2 } }); await until(() => workers.length === 2);
  assert.equal(await first, false); assert.equal(workers[0].terminated, true);
  const old = await executeAlignmentDiversityRequest(workers[0].request!); deliver({ data: { kind: 'result', value: old } } as MessageEvent<AlignmentDiversityMessage>);
  assert.equal(session.getSnapshot().accepted, null);
  await workers[1].complete(); assert.equal(await second, true);
  const accepted = session.getSnapshot().accepted;
  let finish!: (value: AlignmentDiversityRequest) => void;
  const slow = session.run(() => new Promise(resolve => { finish = resolve; })); await until(() => !!finish);
  session.cancel(); assert.equal(await slow, false); finish({ kind: 'analyze', input });
  assert.equal(session.getSnapshot().accepted, accepted); assert.equal(workers.length, 2); session.deactivate();
});

test('direct requests are captured before mutable subscribers run and caller edits cannot change source', async () => {
  const { workers, session } = setup(), request: AlignmentDiversityRequest = { kind: 'analyze', input: structuredClone(input) };
  const unsubscribe = session.subscribe(() => { request.input.name = 'Mutation during notification'; });
  const run = session.run(request); await until(() => workers.length === 1);
  assert.equal(workers[0].request?.kind === 'analyze' && workers[0].request.input.name, 'Owned cohort');
  await workers[0].complete(); assert.equal(await run, true); assert.equal(session.getSnapshot().accepted?.input.name, 'Owned cohort'); unsubscribe(); session.deactivate();
});

test('display evidence from another source and a false verified flag are rejected', async () => {
  for (const altered of ['source', 'flag'] as const) {
    const { workers, session } = setup();
    const run = session.run({ kind: 'analyze', input }); await until(() => workers.length === 1);
    const value = await executeAlignmentDiversityRequest({ kind: 'analyze', input: altered === 'source' ? { ...input, name: 'Other source' } : input });
    if (altered === 'flag') value.verified = true;
    workers[0].onmessage?.({ data: { kind: 'result', value } } as MessageEvent<AlignmentDiversityMessage>);
    assert.equal(await run, false); assert.equal(session.getSnapshot().accepted, null); assert.ok(session.getSnapshot().error); session.deactivate();
  }
});

test('unmount, read timeout and worker failure settle ownership without replacing prior evidence', async () => {
  const { workers, session } = setup(10);
  const stalled = session.run(() => new Promise(() => {})); assert.equal(await stalled, false); assert.match(session.getSnapshot().error!, /timed out/);
  const failed = session.run({ kind: 'analyze', input }); await until(() => workers.length === 1);
  workers[0].onerror?.({} as ErrorEvent); assert.equal(await failed, false); assert.equal(workers[0].terminated, true);
  const closing = session.run({ kind: 'analyze', input }); await until(() => workers.length === 2); session.deactivate();
  assert.equal(await closing, false); assert.equal(workers[1].terminated, true); assert.equal(session.getSnapshot().busy, false);
});

test('browser reads preserve exact UTF-8 BOM and reject oversized, changing or invalid files', async () => {
  const signal = new AbortController().signal, file = new File([input.alignment.fasta], 'aligned.fasta');
  assert.equal(await readCompatibilityFile(file, signal), input.alignment.fasta);
  await assert.rejects(readCompatibilityFile({ size: 11, arrayBuffer: async () => new ArrayBuffer(11) }, signal, 10), /exceeds/);
  await assert.rejects(readCompatibilityFile({ size: 10, arrayBuffer: async () => new ArrayBuffer(9) }, signal, 10), /changed/);
  await assert.rejects(readCompatibilityFile(new File([new Uint8Array([255])], 'invalid'), signal), /UTF-8/);
});
