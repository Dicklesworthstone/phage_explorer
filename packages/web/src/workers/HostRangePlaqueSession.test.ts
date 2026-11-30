import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { createAnalysisRecord, serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { validatePlaqueEopInput, type PlaqueEopInput } from '../../../core/src/analysis/host-range-evidence';
import {
  HostRangePlaqueSession, executeHostRangePlaqueRequest, readHostRangePlaqueFile, HOST_RANGE_PLAQUE_FILE_LIMIT,
  type HostRangePlaqueWorker, type HostRangePlaqueRequest, type HostRangePlaqueMessage,
} from './HostRangePlaqueSession';

function fixture(): PlaqueEopInput {
  return {
    format: 'phage-explorer-plaque-eop-input', version: 1, title: 'PRIVATE_EOP_ARITHMETIC',
    provenance: { kind: 'user-supplied', source: 'Artificial arithmetic fixture', reference: null, license: 'CC0' },
    csv: [
      'plate_id,phage_id,batch_id,condition,host_id,plaque_count,dilution_fraction,volume_ml',
      'r1,P,stock,condition,Reference,30,0.001,0.1',
      'r2,P,stock,condition,Reference,30,0.001,0.1',
      't1,P,stock,condition,Target,15,0.0001,0.1',
      'z1,P,stock,condition,Zero,0,0.001,0.1',
      'c1,P,stock,condition,DeadControl,0,0.001,0.1',
      'other,P,other-stock,condition,Target,1000,0.001,0.1',
    ].join('\n'),
    comparisons: ['Target', 'Zero', 'Missing'].map(hostId => ({
      phageId: 'P', batchId: 'stock', condition: 'condition', hostId, referenceHostId: 'Reference',
    })).concat([{ phageId: 'P', batchId: 'stock', condition: 'condition', hostId: 'Target', referenceHostId: 'DeadControl' }]),
    options: { confidenceLevel: 0.95 },
  };
}

const request = (): HostRangePlaqueRequest => ({ kind: 'analyze', input: fixture() });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

class WorkerProbe implements HostRangePlaqueWorker {
  onmessage: HostRangePlaqueWorker['onmessage'] = null;
  onerror: HostRangePlaqueWorker['onerror'] = null;
  onmessageerror: HostRangePlaqueWorker['onmessageerror'] = null;
  requests: HostRangePlaqueRequest[] = [];
  terminated = 0;
  postMessage(value: HostRangePlaqueRequest) { this.requests.push(value); }
  terminate() { this.terminated++; }
  emit(message: HostRangePlaqueMessage) { this.onmessage?.({ data: message } as MessageEvent<HostRangePlaqueMessage>); }
}
function workspace() {
  const workers: WorkerProbe[] = [];
  const session = new HostRangePlaqueSession(() => { const worker = new WorkerProbe(); workers.push(worker); return worker; });
  session.activate(); return { workers, session };
}

describe('quantitative host-range worker operations', () => {
  it('imports exact plates and explicit comparisons without inventing an estimate', async () => {
    const imported = await executeHostRangePlaqueRequest({ kind: 'import', content: JSON.stringify(fixture()) });
    assert.deepEqual(imported.input, validatePlaqueEopInput(fixture()));
    assert.equal(imported.result, null); assert.equal(imported.record, null); assert.equal(imported.verified, false);
  });

  it('preserves exposure-corrected ratios above one, zero targets, missing controls and exact replay', async () => {
    const first = await executeHostRangePlaqueRequest(request());
    assert(first.result && first.record);
    const target = first.result.comparisons.find(row => row.hostId === 'Target' && row.referenceHostId === 'Reference')!;
    const zero = first.result.comparisons.find(row => row.hostId === 'Zero')!;
    const missing = first.result.comparisons.find(row => row.hostId === 'Missing')!;
    const control = first.result.comparisons.find(row => row.referenceHostId === 'DeadControl')!;
    assert(Math.abs(target.eop! - 5) < 1e-12); assert.equal(target.target.count, 15); assert.equal(target.reference.count, 60);
    assert.equal(zero.eop, 0); assert.equal(zero.status, 'zero-target');
    assert(zero.interval && zero.interval.lower === 0 && zero.interval.upper > 0 && Number.isFinite(zero.interval.upper));
    assert.equal(missing.eop, null); assert.equal(missing.status, 'missing-target');
    assert.equal(control.eop, null); assert.equal(control.status, 'zero-reference');
    assert.deepEqual(first.result.unusedPlateIds, ['other']);
    const replay = await executeHostRangePlaqueRequest({ kind: 'import', content: serializeAnalysisRecord(first.record) });
    assert.equal(replay.verified, true); assert.deepEqual(replay, { ...first, verified: true });
  });

  it('recomputes and rejects self-consistently rehashed fabricated EOP evidence', async () => {
    const first = await executeHostRangePlaqueRequest(request()), forged = structuredClone(first.record!);
    (forged.fields.eop.value as { comparisons: Array<{ eop: number }> }).comparisons[0].eop = 999;
    const rehashed = await createAnalysisRecord(forged);
    await assert.rejects(executeHostRangePlaqueRequest({ kind: 'replay', content: serializeAnalysisRecord(rehashed) }), /differ|recomput/i);
  });

  it('rejects oversized reads and malformed UTF-8 before launching analysis', async () => {
    await assert.rejects(readHostRangePlaqueFile({ size: HOST_RANGE_PLAQUE_FILE_LIMIT + 1,
      arrayBuffer: async () => { throw new Error('Must not read'); } }), /limit/);
    await assert.rejects(readHostRangePlaqueFile({ size: 2, arrayBuffer: async () => new Uint8Array([0xc3, 0x28]).buffer }));
    await assert.rejects(readHostRangePlaqueFile({ size: 1, arrayBuffer: async () => new ArrayBuffer(HOST_RANGE_PLAQUE_FILE_LIMIT + 1) }), /limit/);
    const text = JSON.stringify(fixture()), bytes = new TextEncoder().encode('\uFEFF' + text);
    assert.equal(await readHostRangePlaqueFile({ size: bytes.length, arrayBuffer: async () => bytes.buffer }), text);
  });
});

describe('owned quantitative host-range sessions', () => {
  it('captures the exact submission and rejects valid evidence for a different input', async () => {
    const { session, workers } = workspace(), input = request();
    const otherInput = fixture(); otherInput.options.confidenceLevel = 0.9;
    const other = await executeHostRangePlaqueRequest({ kind: 'analyze', input: otherInput });
    const pending = session.run(input);
    if (input.kind === 'analyze') input.input.title = 'Edited after submission';
    await tick();
    const captured = workers[0].requests[0];
    assert(captured.kind === 'analyze'); assert.equal(captured.input.title, fixture().title);
    workers[0].emit({ kind: 'result', result: other });
    assert.equal(await pending, false); assert.match(session.getSnapshot().error!, /submitted/);
    assert.equal(workers[0].terminated, 1); assert.equal(session.getSnapshot().accepted, null);
    session.deactivate();
  });

  it('retains accepted evidence on missing results, wrong displayed values or changed record sources', async () => {
    const { session, workers } = workspace(), input = request(), original = await executeHostRangePlaqueRequest(input);
    const first = session.run(input); await tick(); workers[0].emit({ kind: 'result', result: original });
    assert.equal(await first, true); const accepted = session.getSnapshot().accepted;
    for (const change of ['missing-result', 'source', 'seed', 'display', 'parameters', 'table', 'missing-table'] as const) {
      const changed = structuredClone(original);
      if (change === 'missing-result') changed.result = null;
      else if (change === 'source') changed.record!.inputs[0].accession = 'FOREIGN';
      else if (change === 'seed') changed.record!.seed = 7;
      else if (change === 'parameters') changed.record!.parameters.confidenceLevel = 0.8;
      else if (change === 'table') changed.tables!.plates += 'forged\trow\n';
      else if (change === 'missing-table') changed.tables = null;
      else changed.result!.comparisons[0].eop = 999;
      if (['source', 'seed', 'parameters'].includes(change)) changed.record = await createAnalysisRecord(changed.record!);
      const pending = session.run(input); await tick();
      workers.at(-1)!.emit({ kind: 'result', result: changed });
      assert.equal(await pending, false, change); assert.strictEqual(session.getSnapshot().accepted, accepted);
    }
    session.deactivate();
  });

  it('rejects a replay reply whose provenance metadata changed even when its numerical result is unchanged', async () => {
    const original = await executeHostRangePlaqueRequest(request());
    const changed = structuredClone(original);
    changed.record!.inputs[0].description += ' Changed transport metadata';
    changed.record = await createAnalysisRecord(changed.record!); changed.verified = true;
    const { session, workers } = workspace();
    const pending = session.run({ kind: 'replay', content: serializeAnalysisRecord(original.record!) }); await tick();
    workers[0].emit({ kind: 'result', result: changed });
    assert.equal(await pending, false); assert.equal(session.getSnapshot().accepted, null);
    session.deactivate();
  });

  it('cancels pending file reads and ignores superseded worker results after teardown', async () => {
    const { session, workers } = workspace();
    let release!: (value: HostRangePlaqueRequest) => void;
    const reading = session.run(() => new Promise(resolve => { release = resolve; }));
    session.cancel(); assert.equal(await reading, false); release(request()); await tick(); assert.equal(workers.length, 0);
    const prior = session.run(request()); await tick(); const late = workers[0].onmessage!;
    const next = session.run(request()); await tick(); assert.equal(await prior, false); assert.equal(workers[0].terminated, 1);
    late({ data: { kind: 'result', result: await executeHostRangePlaqueRequest(request()) } } as MessageEvent<HostRangePlaqueMessage>);
    assert.equal(session.getSnapshot().accepted, null);
    session.deactivate(); assert.equal(await next, false); assert.equal(workers[1].terminated, 1);
    assert.equal(await session.run(request()), false);
  });
});

it('imports, computes and verifies complete EOP evidence through actual browser workers', async () => {
  const session = new HostRangePlaqueSession(() => new Worker(new URL('./host-range-plaque.worker.ts', import.meta.url), { type: 'module' }));
  session.activate();
  try {
    assert.equal(await session.run({ kind: 'import', content: JSON.stringify(fixture()) }), true, session.getSnapshot().error ?? '');
    assert.equal(session.getSnapshot().accepted!.record, null);
    assert.equal(await session.run(request()), true, session.getSnapshot().error ?? '');
    const record = session.getSnapshot().accepted!.record!;
    assert.equal(await session.run({ kind: 'replay', content: serializeAnalysisRecord(record) }), true, session.getSnapshot().error ?? '');
    assert.equal(session.getSnapshot().accepted!.verified, true);
    assert.equal(session.getSnapshot().accepted!.record!.resultId, record.resultId);
  } finally { session.deactivate(); }
}, 20000);
