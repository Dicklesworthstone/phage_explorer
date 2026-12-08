import { describe, expect, it } from 'bun:test';
import { createAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../../../core/src/analysis-result';
import { createAdsorptionRecord, createAdsorptionTemplate, type AdsorptionFit } from '../../../core/src/analysis/adsorption-assay';
import { AdsorptionAssaySession, executeAdsorptionRequest, readAdsorptionFile, validateAdsorptionRequest,
  type AdsorptionRequest, type AdsorptionWorker } from './AdsorptionAssaySession';

const content = () => '\uFEFF' + JSON.stringify(createAdsorptionTemplate(), null, 2) + '\r\n';
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
function latch<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; }
class Endpoint implements AdsorptionWorker {
  onmessage: AdsorptionWorker['onmessage'] = null; onerror: AdsorptionWorker['onerror'] = null; onmessageerror: AdsorptionWorker['onmessageerror'] = null;
  terminations = 0;
  constructor(private readonly reply: (request: AdsorptionRequest) => Promise<unknown> = async request => ({ type: 'result', record: await executeAdsorptionRequest(request) })) {}
  postMessage(value: unknown): void {
    const receiver = this.onmessage;
    void this.reply(structuredClone(value) as AdsorptionRequest).then(data => receiver?.call(this as unknown as Worker, { data } as MessageEvent),
      cause => receiver?.call(this as unknown as Worker, { data: { type: 'error', message: String(cause) } } as MessageEvent));
  }
  terminate(): void { this.terminations++; }
}
function session(factory = () => new Endpoint(), timeout = 60000) {
  const workers: Endpoint[] = [];
  const state = new AdsorptionAssaySession(() => { const worker = factory(); workers.push(worker); return worker; }, timeout);
  state.activate(); return { state, workers };
}
async function resign(record: AnalysisRecord, change: (copy: AnalysisRecord) => void) {
  const copy = structuredClone(record); change(copy);
  return createAnalysisRecord({ method: copy.method, parameters: copy.parameters, fields: copy.fields, references: copy.references,
    seed: copy.seed, inputs: copy.inputs.map(({ sha256: _hash, ...input }) => input) });
}

describe('owned adsorption experiment worker', () => {
  it('runs the positive scientific oracle and exact replay through actual dedicated workers', async () => {
    const workers: Worker[] = [], state = new AdsorptionAssaySession(() => {
      const worker = new Worker(new URL('./adsorption-assay.worker.ts', import.meta.url), { type: 'module' }); workers.push(worker); return worker;
    });
    state.activate();
    try {
      expect(await state.run('fit', content())).toBe(true);
      const accepted = state.getSnapshot().accepted!, fit = accepted.record.fields.fit.value as unknown as AdsorptionFit;
      expect(Math.abs(fit.backgroundLossPerMin! - Math.LN2 / 10)).toBeLessThan(1e-11);
      expect(Math.abs(fit.adsorptionRateMlPerCellMin! - Math.LN2 / 1e9)).toBeLessThan(1e-19);
      expect(accepted.inputText).toBe(content()); expect(accepted.tsv).toContain('nuisance_rate');
      expect(await state.run('replay', accepted.json)).toBe(true);
      expect(state.getSnapshot().accepted!.json).toBe(accepted.json); expect(state.getSnapshot().accepted!.verifiedReplay).toBe(true);
    } finally { state.deactivate(); for (const worker of workers) worker.terminate(); }
  });

  it('retains accepted evidence when a rehashed saved fit or malformed input fails', async () => {
    const { state, workers } = session(); expect(await state.run('fit', content())).toBe(true);
    const first = state.getSnapshot().accepted!;
    const forgery = await resign(first.record, record => { (record.fields.fit.value as unknown as AdsorptionFit).support.adsorptionRate.upper = 2; });
    expect(await state.run('replay', serializeAnalysisRecord(forgery))).toBe(false);
    expect(state.getSnapshot().accepted).toBe(first); expect(state.getSnapshot().error).toContain('differs');
    expect(await state.run('fit', '{')).toBe(false); expect(state.getSnapshot().accepted).toBe(first);
    expect(workers.every(worker => worker.terminations === 1)).toBe(true);
  });

  it('replays published v1 evidence unchanged and explicitly refits its original input with v2', async () => {
    const original = await Bun.file(new URL('../../../core/src/analysis/fixtures/controlled-adsorption-v1.json', import.meta.url)).text();
    const state = new AdsorptionAssaySession(() => new Worker(new URL('./adsorption-assay.worker.ts', import.meta.url), { type: 'module' }));
    state.activate();
    try {
      expect(await state.run('replay', original)).toBe(true); const prior = state.getSnapshot().accepted!;
      expect(prior.record.method.version).toBe('1'); expect(prior.verifiedReplay).toBe(true);
      expect(await state.run('fit', prior.inputText)).toBe(true); const fresh = state.getSnapshot().accepted!;
      expect(fresh.record.method.version).toBe('2'); expect(fresh.inputText).toBe(prior.inputText);
      expect(fresh.record.resultId).not.toBe(prior.record.resultId); expect(prior.record.method.version).toBe('1');
    } finally { state.deactivate(); }
  });

  it('rejects mismatched source bytes and altered evidence classifications from a worker', async () => {
    let fixture = await createAdsorptionRecord(JSON.stringify(createAdsorptionTemplate()));
    const { state } = session(() => new Endpoint(async () => ({ type: 'result', record: fixture })));
    expect(await state.run('fit', content())).toBe(false); expect(state.getSnapshot().accepted).toBeNull();
    fixture = await resign(await createAdsorptionRecord(content()), record => {
      record.fields.measurements = { ...record.fields.measurements, kind: 'simulation', assumptions: ['Changed evidence kind.'] } as AnalysisRecord['fields'][string];
    });
    expect(await state.run('fit', content())).toBe(false); expect(state.getSnapshot().error).toContain('differs');
  });

  it('cancels uncooperative reads and discards stale worker replies', async () => {
    const delayed = latch<string>(), first = session();
    const reading = first.state.run('fit', () => delayed.promise); await tick(); first.state.cancel();
    expect(await reading).toBe(false); delayed.resolve(content()); await tick(); expect(first.workers).toHaveLength(0);
    const reply = latch<unknown>(), started = latch<void>(); let calls = 0;
    const second = session(() => new Endpoint(async request => {
      if (++calls === 1) { started.resolve(); return reply.promise; }
      return { type: 'result', record: await executeAdsorptionRequest(request) };
    }));
    const old = second.state.run('fit', content()); await started.promise;
    const updated = JSON.stringify({ ...createAdsorptionTemplate(), title: 'New source-owned experiment' });
    expect(await second.state.run('fit', updated)).toBe(true); expect(await old).toBe(false);
    const accepted = second.state.getSnapshot().accepted;
    reply.resolve({ type: 'result', record: await createAdsorptionRecord(content()) }); await tick();
    expect(second.state.getSnapshot().accepted).toBe(accepted); expect(second.workers[0].terminations).toBe(1);
  });

  it('settles timeout, construction, decode and crash failures', async () => {
    const never = latch<unknown>(), stalled = session(() => new Endpoint(() => never.promise), 10);
    expect(await stalled.state.run('fit', content())).toBe(false); expect(stalled.state.getSnapshot().error).toContain('timed out');
    expect(stalled.workers[0].terminations).toBe(1);
    const construction = new AdsorptionAssaySession(() => { throw new Error('Construction failure'); }); construction.activate();
    expect(await construction.run('fit', content())).toBe(false); expect(construction.getSnapshot().error).toContain('Construction');
    for (const kind of ['decode', 'crash']) {
      class Broken extends Endpoint { postMessage() { queueMicrotask(() => kind === 'decode'
        ? this.onmessageerror?.call(this as unknown as Worker, {} as MessageEvent)
        : this.onerror?.call(this as unknown as Worker, { preventDefault() {} } as ErrorEvent)); } }
      const broken = session(() => new Broken()); expect(await broken.state.run('fit', content())).toBe(false);
      expect(broken.state.getSnapshot().busy).toBe(false); expect(broken.workers[0].terminations).toBe(1);
    }
    stalled.state.deactivate(); expect(await stalled.state.run('fit', content())).toBe(false);
    const again = session(); again.state.deactivate(); again.state.activate(); expect(await again.state.run('fit', content())).toBe(true); again.state.deactivate();
  });

  it('bounds UTF-8 requests/files and preserves source bytes including BOM', async () => {
    for (const value of [null, { type: 'fit', content: '', path: 'extra' }, { type: 'other', content: '{}' },
      { type: 'fit', content: 'α'.repeat(500001) }, { type: 'replay', content: 'x'.repeat(10485761) }]) expect(() => validateAdsorptionRequest(value)).toThrow();
    const controller = new AbortController();
    expect(await readAdsorptionFile(new File([content()], 'assay.json'), 1000000, controller.signal)).toBe(content());
    await expect(readAdsorptionFile(new File([new Uint8Array([255])], 'bad.json'), 1000000, controller.signal)).rejects.toThrow('UTF-8');
    let read = false;
    await expect(readAdsorptionFile({ size: 1000001, arrayBuffer: async () => { read = true; return new ArrayBuffer(0); } }, 1000000, controller.signal)).rejects.toThrow('limit');
    expect(read).toBe(false);
    const blocked = latch<ArrayBuffer>(), pending = readAdsorptionFile({ size: 1, arrayBuffer: () => blocked.promise }, 1000000, controller.signal);
    controller.abort(); await expect(pending).rejects.toThrow('cancelled');
  });
});
