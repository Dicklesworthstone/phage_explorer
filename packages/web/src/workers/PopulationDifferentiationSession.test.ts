import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { PopulationDifferentiationSession, executePopulationDifferentiationRequest, type PopulationDifferentiationRequest,
  type PopulationDifferentiationWorker, type PopulationDifferentiationMessage } from './PopulationDifferentiationSession';
import { serializeAnalysisRecord } from '../../../core/src/analysis-result';
import type { PopulationDifferentiationInput } from '../../../core/src/analysis/population-differentiation';

const input: PopulationDifferentiationInput = { format: 'phage-explorer-population-differentiation', version: 1, name: 'Assigned samples',
  source: { kind: 'demo', reference: 'Hand-enumerated haploid observations', version: '1', license: null },
  alignment: { fasta: '\ufeff>a\r\nAAA\r\n>b\r\nCAA\r\n>c\r\nACA\r\n>d\r\nCCA\r\n', homologous: true,
    method: 'Synthetic equal columns', reference: 'Shared, fixed and invariant sites' },
  sampling: { unit: 'haploid-genomes', description: 'Four synthetic sampled genomes' },
  populations: [{ id: 'A', description: 'First explicit group', samples: ['a', 'b'] }, { id: 'B', description: 'Second explicit group', samples: ['c', 'd'] }] };
class ControlledWorker implements PopulationDifferentiationWorker {
  onmessage: PopulationDifferentiationWorker['onmessage'] = null;
  onerror: PopulationDifferentiationWorker['onerror'] = null;
  onmessageerror: PopulationDifferentiationWorker['onmessageerror'] = null;
  request: PopulationDifferentiationRequest | null = null; terminated = false;
  postMessage(request: PopulationDifferentiationRequest) { this.request = request; }
  terminate() { this.terminated = true; }
  async complete() {
    assert(this.request); const value = await executePopulationDifferentiationRequest(this.request);
    this.onmessage?.({ data: { kind: 'result', value } } as MessageEvent<PopulationDifferentiationMessage>); return value;
  }
}
function setup(timeout = 30000) {
  const workers: ControlledWorker[] = [], session = new PopulationDifferentiationSession(() => { const worker = new ControlledWorker(); workers.push(worker); return worker; }, timeout);
  session.activate(); return { workers, session };
}
async function until(predicate: () => boolean) {
  const end = Date.now() + 3000;
  while (!predicate()) { if (Date.now() > end) throw new Error('Population worker not started'); await new Promise(resolve => setTimeout(resolve, 1)); }
}

test('prepared import and saved replay restore exact assignments, bytes, settings and negative estimates', async () => {
  const prepared = await executePopulationDifferentiationRequest({ kind: 'import', content: JSON.stringify(input) });
  assert.equal(prepared.verified, false); assert.equal(prepared.input.alignment.fasta, input.alignment.fasta);
  assert.equal(prepared.options.windowColumns, 1000); assert.equal(prepared.result.overall.fst.value, 1 / 3);
  const original = await executePopulationDifferentiationRequest({ kind: 'analyze', input, options: { windowColumns: 1, stepColumns: 1 } });
  assert.deepEqual(original.result.windows.map(row => row.fst.value), [-1, 1, null]);
  const { workers, session } = setup();
  const running = session.run({ kind: 'replay', content: serializeAnalysisRecord(original.record) }); await until(() => workers.length === 1); await workers[0].complete();
  assert.equal(await running, true); assert.equal(workers[0].terminated, true); assert.equal(session.getSnapshot().accepted?.verified, true);
  assert.deepEqual(session.getSnapshot().accepted?.input.populations, original.input.populations);
  assert.deepEqual(session.getSnapshot().accepted?.result.windows.map(row => row.fst.value), [-1, 1, null]); session.deactivate();
});

test('replacement and cancelled slow file reads cannot publish stale population evidence', async () => {
  const { workers, session } = setup();
  const first = session.run({ kind: 'analyze', input }); await until(() => workers.length === 1); const oldHandler = workers[0].onmessage!;
  const second = session.run({ kind: 'analyze', input, options: { windowColumns: 1 } }); await until(() => workers.length === 2);
  assert.equal(await first, false); assert.equal(workers[0].terminated, true);
  oldHandler({ data: { kind: 'result', value: await executePopulationDifferentiationRequest(workers[0].request!) } } as MessageEvent<PopulationDifferentiationMessage>);
  assert.equal(session.getSnapshot().accepted, null); await workers[1].complete(); assert.equal(await second, true);
  const previous = session.getSnapshot().accepted; let finish!: (value: PopulationDifferentiationRequest) => void;
  const reading = session.run(() => new Promise(resolve => { finish = resolve; })); await until(() => !!finish);
  session.cancel(); assert.equal(await reading, false); finish({ kind: 'analyze', input });
  assert.equal(session.getSnapshot().accepted, previous); assert.equal(workers.length, 2); session.deactivate();
});

test('capture precedes subscriber mutations and different membership or false verification is rejected', async () => {
  const { workers, session } = setup(), request: PopulationDifferentiationRequest = { kind: 'analyze', input: structuredClone(input) };
  const unsubscribe = session.subscribe(() => { request.input.populations[0].samples.reverse(); });
  const running = session.run(request); await until(() => workers.length === 1); await workers[0].complete();
  assert.equal(await running, true); assert.deepEqual(session.getSnapshot().accepted?.input.populations[0].samples, ['a', 'b']); unsubscribe(); session.deactivate();
  for (const variation of ['assignments', 'flag']) {
    const { workers: group, session: local } = setup(), run = local.run({ kind: 'analyze', input }); await until(() => group.length === 1);
    const changed = structuredClone(input);
    if (variation === 'assignments') { changed.populations[0].samples = ['a', 'c']; changed.populations[1].samples = ['b', 'd']; }
    const value = await executePopulationDifferentiationRequest({ kind: 'analyze', input: changed }); if (variation === 'flag') value.verified = true;
    group[0].onmessage?.({ data: { kind: 'result', value } } as MessageEvent<PopulationDifferentiationMessage>);
    assert.equal(await run, false); assert.equal(local.getSnapshot().accepted, null); assert.ok(local.getSnapshot().error); local.deactivate();
  }
});

test('timeouts, worker failure and unmount settle owned work', async () => {
  const { workers, session } = setup(10);
  assert.equal(await session.run(() => new Promise(() => {})), false); assert.match(session.getSnapshot().error!, /timed out/);
  const failure = session.run({ kind: 'analyze', input }); await until(() => workers.length === 1); workers[0].onerror?.({} as ErrorEvent);
  assert.equal(await failure, false); assert.equal(workers[0].terminated, true);
  const closing = session.run({ kind: 'analyze', input }); await until(() => workers.length === 2); session.deactivate();
  assert.equal(await closing, false); assert.equal(workers[1].terminated, true); assert.equal(session.getSnapshot().busy, false);
});

test('the actual browser worker computes the shared numeric method and portable record', async () => {
  const worker = new Worker(new URL('./population-differentiation.worker.ts', import.meta.url), { type: 'module' });
  try {
    const value = await new Promise<Awaited<ReturnType<typeof executePopulationDifferentiationRequest>>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Actual population worker timed out')), 10000);
      worker.onmessage = event => {
        if (event.data.kind === 'result') { clearTimeout(timer); resolve(event.data.value); }
        else if (event.data.kind === 'error') { clearTimeout(timer); reject(new Error(event.data.message)); }
      };
      worker.onerror = event => { clearTimeout(timer); reject(new Error(event.message)); };
      worker.postMessage({ kind: 'analyze', input, options: { windowColumns: 1 } });
    });
    assert.deepEqual(value.result.windows.map(row => row.fst.value), [-1, 1, null]);
    const expected = await executePopulationDifferentiationRequest({ kind: 'analyze', input, options: { windowColumns: 1 } });
    assert.equal(serializeAnalysisRecord(value.record), serializeAnalysisRecord(expected.record));
  } finally { worker.terminate(); }
}, 15000);
