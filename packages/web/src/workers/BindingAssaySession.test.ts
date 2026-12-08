import { describe, expect, it } from 'bun:test';
import { createAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../../../core/src/analysis-result';
import { createBindingRecord, createBindingTemplate, type BindingFit } from '../../../core/src/analysis/equilibrium-binding';
import { BindingAssaySession, bindingDraftContent, bindingDraftFor, executeBindingRequest, readBindingFile,
  validateBindingRequest, type BindingRequest, type BindingWorker } from './BindingAssaySession';

const content = () => '\uFEFF' + JSON.stringify(createBindingTemplate(), null, 2) + '\r\n';
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
function latch<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; }
class Endpoint implements BindingWorker {
  onmessage: BindingWorker['onmessage'] = null; onerror: BindingWorker['onerror'] = null; onmessageerror: BindingWorker['onmessageerror'] = null;
  terminations = 0;
  constructor(private readonly reply: (request: BindingRequest) => Promise<unknown> = async request => ({ type: 'result', record: await executeBindingRequest(request) })) {}
  postMessage(value: unknown): void {
    const receiver = this.onmessage; // Deliberately retain callbacks to probe late replies.
    void this.reply(structuredClone(value) as BindingRequest).then(data => receiver?.call(this as unknown as Worker, { data } as MessageEvent),
      cause => receiver?.call(this as unknown as Worker, { data: { type: 'error', message: String(cause) } } as MessageEvent));
  }
  terminate(): void { this.terminations++; }
}
function session(factory = () => new Endpoint(), timeout = 60000) {
  const workers: Endpoint[] = [];
  const state = new BindingAssaySession(() => { const worker = factory(); workers.push(worker); return worker; }, timeout);
  state.activate(); return { state, workers };
}
async function resign(record: AnalysisRecord, change: (record: AnalysisRecord) => void) {
  const copy = structuredClone(record); change(copy);
  return createAnalysisRecord({ method: copy.method, parameters: copy.parameters, fields: copy.fields,
    references: copy.references, seed: copy.seed, inputs: copy.inputs.map(({ sha256: _hash, ...input }) => input) });
}

describe('binding worker ownership and exact portable source', () => {
  it('fits the independent arithmetic fixture through an actual dedicated Bun Worker', async () => {
    const workers: Worker[] = [];
    const state = new BindingAssaySession(() => {
      const worker = new Worker(new URL('./binding-assay.worker.ts', import.meta.url), { type: 'module' }); workers.push(worker); return worker;
    });
    state.activate();
    try {
      expect(await state.run('fit', content())).toBe(true);
      const accepted = state.getSnapshot().accepted!, fit = accepted.record.fields.fit.value as unknown as BindingFit;
      expect(fit.kdNm!).toBeCloseTo(5, 7); expect(accepted.inputText).toBe(content());
      expect(accepted.record.inputs[0].data).toBe(content()); expect(accepted.tsv).toContain('profile_Kd_nM');
      expect(await state.run('replay', accepted.json)).toBe(true);
      expect(state.getSnapshot().accepted!.json).toBe(accepted.json);
      expect(state.getSnapshot().accepted!.verifiedReplay).toBe(true);
      expect(workers.length).toBe(2);
    } finally { state.deactivate(); for (const worker of workers) worker.terminate(); }
  });

  it('keeps previous accepted evidence after invalid input or a rehashed false saved fit', async () => {
    const { state, workers } = session(); expect(await state.run('fit', content())).toBe(true);
    const first = state.getSnapshot().accepted!;
    const falseRecord = await resign(first.record, record => { (record.fields.fit.value as unknown as BindingFit).support.intervals = []; });
    expect(await state.run('replay', serializeAnalysisRecord(falseRecord))).toBe(false);
    expect(state.getSnapshot().accepted).toBe(first); expect(state.getSnapshot().error).toContain('differs');
    expect(await state.run('fit', '{')).toBe(false); expect(state.getSnapshot().accepted).toBe(first);
    expect(state.getSnapshot().busy).toBe(false); expect(workers.every(worker => worker.terminations === 1)).toBe(true);
  });

  it('replays original version-1 evidence and explicitly refits its input as version 2', async () => {
    const legacy = await Bun.file(new URL('../../../core/src/analysis/fixtures/equilibrium-binding-v1.json', import.meta.url)).text();
    const workers: Worker[] = [];
    const state = new BindingAssaySession(() => {
      const worker = new Worker(new URL('./binding-assay.worker.ts', import.meta.url), { type: 'module' }); workers.push(worker); return worker;
    });
    state.activate();
    try {
      expect(await state.run('replay', legacy)).toBe(true);
      const original = state.getSnapshot().accepted!;
      expect(original.record.method.version).toBe('1');
      expect(original.record.resultId).toBe('471fb900577d2a44fcb8de7585e7890e51d0b9c6d466bc27d6fab09253445448');
      expect(original.verifiedReplay).toBe(true);
      expect(await state.run('fit', original.inputText)).toBe(true);
      const current = state.getSnapshot().accepted!;
      expect(current.record.method.version).toBe('2'); expect(current.inputText).toBe(original.inputText);
      expect(current.record.resultId).not.toBe(original.record.resultId);
      expect(original.record.method.version).toBe('1');
      const unsupported = await resign(original.record, record => { record.method.version = '999'; });
      expect(await state.run('replay', serializeAnalysisRecord(unsupported))).toBe(false);
      expect(state.getSnapshot().accepted).toBe(current);
    } finally { state.deactivate(); for (const worker of workers) worker.terminate(); }
  });

  it('rejects worker output from different bytes and different evidence kinds', async () => {
    let fixture = await createBindingRecord(JSON.stringify(createBindingTemplate()));
    const { state } = session(() => new Endpoint(async () => ({ type: 'result', record: fixture })));
    expect(await state.run('fit', content())).toBe(false); expect(state.getSnapshot().error).toContain('differs');
    fixture = await resign(await createBindingRecord(content()), record => {
      record.fields.measurements = { ...record.fields.measurements, kind: 'simulation', assumptions: ['Forged evidence kind.'] } as AnalysisRecord['fields'][string];
    });
    expect(await state.run('fit', content())).toBe(false); expect(state.getSnapshot().accepted).toBeNull();
  });

  it('settles ignored-abort reads without creating workers or adopting late content', async () => {
    const delayed = latch<string>(), { state, workers } = session();
    const pending = state.run('fit', () => delayed.promise); await tick(); state.cancel();
    expect(await pending).toBe(false); expect(workers.length).toBe(0);
    delayed.resolve(content()); await tick(); expect(workers.length).toBe(0); expect(state.getSnapshot().accepted).toBeNull();
  });

  it('supersedes obsolete workers and discards callbacks queued before termination', async () => {
    const delayed = latch<unknown>(), started = latch<void>(); let calls = 0;
    const { state, workers } = session(() => new Endpoint(async request => {
      if (++calls === 1) { started.resolve(); return delayed.promise; }
      return { type: 'result', record: await executeBindingRequest(request) };
    }));
    const first = state.run('fit', content()); await started.promise;
    const next = JSON.stringify({ ...createBindingTemplate(), title: 'Second independently identified assay' });
    expect(await state.run('fit', next)).toBe(true); expect(await first).toBe(false);
    const accepted = state.getSnapshot().accepted;
    delayed.resolve({ type: 'result', record: await createBindingRecord(content()) }); await tick();
    expect(state.getSnapshot().accepted).toBe(accepted); expect(accepted!.input.title).toContain('Second');
    expect(workers[0].terminations).toBe(1); expect(state.getSnapshot().error).toBeNull();
  });

  it('times out stalled workers and deactivates safely through repeated effect setup', async () => {
    const never = latch<unknown>();
    const { state, workers } = session(() => new Endpoint(() => never.promise), 10);
    expect(await state.run('fit', content())).toBe(false);
    expect(state.getSnapshot().error).toContain('timed out'); expect(workers[0].terminations).toBe(1);
    state.deactivate(); expect(await state.run('fit', content())).toBe(false);
    const again = session(); again.state.deactivate(); again.state.activate();
    expect(await again.state.run('fit', content())).toBe(true); again.state.deactivate();
  });

  it('settles transport construction, decoding, and crash failures without losing accepted evidence', async () => {
    const { state } = session(); expect(await state.run('fit', content())).toBe(true);
    const factoryFailure = new BindingAssaySession(() => { throw new Error('Worker construction failed'); }); factoryFailure.activate();
    expect(await factoryFailure.run('fit', content())).toBe(false); expect(factoryFailure.getSnapshot().error).toContain('construction');
    for (const kind of ['decode', 'crash']) {
      class Broken extends Endpoint {
        postMessage() { queueMicrotask(() => kind === 'decode' ? this.onmessageerror?.call(this as unknown as Worker, {} as MessageEvent)
          : this.onerror?.call(this as unknown as Worker, { preventDefault() {} } as ErrorEvent)); }
      }
      const broken = session(() => new Broken()); expect(await broken.state.run('fit', content())).toBe(false);
      expect(broken.state.getSnapshot().busy).toBe(false); expect(broken.workers[0].terminations).toBe(1);
    }
  });

  it('bounds requests and file bytes, retains UTF-8 BOM, and cancels stalled file providers', async () => {
    for (const request of [null, { type: 'other', content: '{}' }, { type: 'fit', content: '', path: 'private' },
      { type: 'fit', content: 'α'.repeat(500001) }, { type: 'replay', content: 'x'.repeat(10485761) }]) {
      expect(() => validateBindingRequest(request)).toThrow();
    }
    const signal = new AbortController().signal;
    expect(await readBindingFile(new File([content()], 'private.json'), 1000000, signal)).toBe(content());
    await expect(readBindingFile(new File([new Uint8Array([255])], 'invalid.json'), 1000000, signal)).rejects.toThrow('UTF-8');
    let called = false;
    await expect(readBindingFile({ size: 1000001, arrayBuffer: async () => { called = true; return new ArrayBuffer(0); } }, 1000000, signal)).rejects.toThrow('limit');
    expect(called).toBe(false);
    const stalled = latch<ArrayBuffer>(), owner = new AbortController();
    const pending = readBindingFile({ size: 1, arrayBuffer: () => stalled.promise }, 1000000, owner.signal);
    owner.abort(); await expect(pending).rejects.toThrow('cancelled');
  });

  it('requires explicit numerical draft values and the equilibrium declaration', () => {
    const draft = bindingDraftFor(createBindingTemplate());
    expect(JSON.parse(bindingDraftContent(draft))).toEqual(createBindingTemplate());
    for (const patch of [{ receptorTotalNm: '' }, { temperatureC: '' }, { pH: 'NaN' }, { support: 'Infinity' }, { equilibrium: false }]) {
      expect(() => bindingDraftContent({ ...draft, ...patch })).toThrow();
    }
  });
});
