import { describe, expect, it } from 'bun:test';
import { resolvePeriodicityOptions, type PeriodicityRequest, type PeriodicityWorkResult } from '../../../core/src/analysis/periodicity';
import { serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { executePeriodicityWorkerRequest } from './periodicity.worker';
import { PeriodicitySession, type PeriodicityWorker, type PeriodicityWorkerRequest, type PeriodicityWorkerMessage } from './PeriodicitySession';

class WorkerStub implements PeriodicityWorker {
  onmessage: PeriodicityWorker['onmessage'] = null;
  onerror: PeriodicityWorker['onerror'] = null;
  onmessageerror: PeriodicityWorker['onmessageerror'] = null;
  sent: PeriodicityWorkerRequest[] = [];
  terminated = false;
  postMessage(message: PeriodicityWorkerRequest) { this.sent.push(message); }
  terminate() { this.terminated = true; }
  reply(result: PeriodicityWorkResult) {
    this.onmessage?.({ data: { kind: 'result', result } } as MessageEvent<PeriodicityWorkerMessage>);
  }
  fail(message: string) {
    this.onmessage?.({ data: { kind: 'error', message } } as MessageEvent<PeriodicityWorkerMessage>);
  }
}
const input = (): PeriodicityRequest => ({ sequence: 'AT'.repeat(128),
  source: { name: 'Alternating source', accession: 'LOCAL', source: 'local' },
  options: resolvePeriodicityOptions({ windowSize: 64, stepSize: 64, minPeriod: 1, maxPeriod: 4, minValidPairs: 10 }) });
const analyze = (request: PeriodicityRequest) => executePeriodicityWorkerRequest({ type: 'analyze', request });
function setup(timeoutMs?: number) {
  const workers: WorkerStub[] = [];
  const session = new PeriodicitySession(() => { const worker = new WorkerStub(); workers.push(worker); return worker; }, timeoutMs);
  session.activate();
  return { session, workers };
}

describe('Periodicity owned worker session', () => {
  it('captures the exact input and accepts genuine adapter output with literal lag scores', async () => {
    const { session, workers } = setup(), request = input(), owner = {};
    const expected = await analyze(request);
    const pending = session.run(request, owner);
    request.source.name = 'Changed after dispatch'; request.sequence = 'T'.repeat(256); request.options.stepSize = 1;
    expect(workers[0].sent[0]).toEqual({ type: 'analyze', request: expected.request });
    workers[0].reply(expected);
    expect(await pending).toBe(true);
    expect(session.getSnapshot().accepted).toEqual(expected);
    expect(session.getSnapshot().owner).toBe(owner);
    expect(session.getSnapshot().accepted!.analysis.spectrum.values.slice(0, 8)).toEqual([0, 0, 0, 0, 1, 1, 1, 1]);
    expect(session.getSnapshot().accepted!.analysis.spectrum.validPairs.slice(0, 8)).toEqual([63, 63, 63, 63, 62, 62, 62, 62]);
    expect(workers[0].terminated).toBe(true);
  });

  it('rejects mismatched sources, settings, or analysis while retaining accepted evidence', async () => {
    const { session, workers } = setup(), owner = {}, request = input(), first = await analyze(request);
    const initial = session.run(request, owner); workers[0].reply(first); expect(await initial).toBe(true);
    const replacements = [
      await analyze({ ...request, source: { ...request.source, name: 'Unrelated source' } }),
      await analyze({ ...request, options: { ...request.options, minValidPairs: 11 } }),
      structuredClone(first),
    ];
    replacements[2].analysis.spectrum.values[0] = 0.5;
    for (const result of replacements) {
      const pending = session.run(request, owner); workers.at(-1)!.reply(result);
      expect(await pending).toBe(false);
      expect(session.getSnapshot().accepted).toEqual(first);
      expect(session.getSnapshot().error).toContain('does not belong');
    }
  });

  it('isolates the expected request from the posted message and owns replies before asynchronous validation', async () => {
    const { session, workers } = setup(), request = input();
    const pending = session.run(request);
    const posted = workers[0].sent[0];
    if (posted.type !== 'analyze') throw new Error('Expected an analyze request.');
    posted.request.source.name = 'Mutated message';
    workers[0].reply(await analyze(posted.request));
    expect(await pending).toBe(false);
    expect(session.getSnapshot().accepted).toBe(null);
    const expected = await analyze(request), reply = structuredClone(expected);
    const next = session.run(request);
    workers[1].reply(reply);
    reply.request.source.name = 'Changed after reply'; reply.analysis.spectrum.values = [];
    expect(await next).toBe(true);
    expect(session.getSnapshot().accepted).toEqual(expected);
  });

  it('terminates superseded and cancelled work and ignores captured late callbacks', async () => {
    const { session, workers } = setup(), owner = {}, request = input(), result = await analyze(request);
    const old = session.run(request, owner), late = workers[0].onmessage!, lateError = workers[0].onerror!;
    const current = session.run(request, owner);
    expect(await old).toBe(false);
    expect(workers[0].terminated).toBe(true);
    late({ data: { kind: 'result', result } } as MessageEvent<PeriodicityWorkerMessage>);
    lateError({ message: 'Obsolete error' } as ErrorEvent);
    expect(session.getSnapshot().accepted).toBe(null);
    expect(session.getSnapshot().error).toBe(null);
    workers[1].reply(result); expect(await current).toBe(true);
    const cancelled = session.run(request, owner);
    session.cancel(); expect(await cancelled).toBe(false);
    expect(session.getSnapshot().accepted).toEqual(result);
    expect(session.getSnapshot().cancelled).toBe(true);
    expect(workers[2].terminated).toBe(true);
  });

  it('isolates owner objects even when phage IDs match and rejects all work after deactivation', async () => {
    const { session, workers } = setup(), request = input(), result = await analyze(request);
    const firstOwner = { phageId: 1 }, secondOwner = { phageId: 1 };
    const initial = session.run(request, firstOwner); workers[0].reply(result); await initial;
    const next = session.run(request, secondOwner);
    expect(session.getSnapshot().accepted).toBe(null);
    const late = workers[1].onmessage!;
    session.deactivate();
    late({ data: { kind: 'result', result } } as MessageEvent<PeriodicityWorkerMessage>);
    expect(await next).toBe(false);
    expect(session.getSnapshot().accepted).toBe(null);
    expect(await session.run(request)).toBe(false);
    expect(workers).toHaveLength(2);
    session.activate(); session.reset();
    expect(session.getSnapshot()).toEqual({ owner: null, requested: null, accepted: null, busy: false, error: null, cancelled: false });
  });

  it('settles startup, dispatch, cleanup, worker-error and invalid-response failures and allows retry', async () => {
    const request = input();
    const unavailable = new PeriodicitySession(() => { throw new Error('Worker unavailable'); }); unavailable.activate();
    expect(await unavailable.run(request)).toBe(false);
    expect(unavailable.getSnapshot().error).toBe('Worker unavailable');
    const broken = new WorkerStub();
    broken.postMessage = () => { throw new Error('Could not dispatch'); };
    broken.terminate = () => { throw new Error('Could not terminate'); };
    const posting = new PeriodicitySession(() => broken); posting.activate();
    expect(await posting.run(request)).toBe(false);
    expect(posting.getSnapshot().error).toBe('Could not dispatch');
    const { session, workers } = setup();
    const workerError = session.run(request); workers[0].fail('Resource limit reached');
    expect(await workerError).toBe(false); expect(session.getSnapshot().error).toBe('Resource limit reached');
    const malformed = session.run(request);
    workers[1].onmessage?.({ data: null } as unknown as MessageEvent<PeriodicityWorkerMessage>);
    expect(await malformed).toBe(false); expect(session.getSnapshot().error).toContain('Invalid');
    const unreadable = session.run(request); workers[2].onmessageerror?.({} as MessageEvent);
    expect(await unreadable).toBe(false); expect(session.getSnapshot().error).toContain('could not be read');
    const retry = session.run(request); workers[3].reply(await analyze(request));
    expect(await retry).toBe(true); expect(session.getSnapshot().error).toBe(null);
    expect(workers.every(worker => worker.terminated)).toBe(true);
  });

  it('terminates unresponsive work at the session deadline', async () => {
    const { session, workers } = setup(20);
    expect(await session.run(input())).toBe(false);
    expect(workers[0].terminated).toBe(true);
    expect(session.getSnapshot().busy).toBe(false);
    expect(session.getSnapshot().error).toContain('timed out');
  });

  it('rejects invalid settings and empty replay input without allocating a worker', async () => {
    const { session, workers } = setup(), request = input(); request.options.maxPeriod = 64;
    expect(await session.run(request)).toBe(false);
    expect(session.getSnapshot().error).toContain('Maximum period');
    expect(await session.restore('')).toBe(false);
    expect(workers).toHaveLength(0);
    expect(session.getSnapshot().busy).toBe(false);
  });

  it('snapshots before subscriber mutation and supports cancellation during the initial publication', async () => {
    const { session, workers } = setup(), request = input(), expected = await analyze(request);
    let edited = false;
    session.subscribe(() => {
      if (session.getSnapshot().busy && !edited) {
        edited = true; request.source.name = 'Changed by subscriber'; request.sequence = 'T'.repeat(256);
      }
    });
    const pending = session.run(request); workers[0].reply(expected);
    expect(await pending).toBe(true); expect(session.getSnapshot().accepted).toEqual(expected);
    const cancelled = setup();
    cancelled.session.subscribe(() => { if (cancelled.session.getSnapshot().busy) cancelled.session.cancel(); });
    expect(await cancelled.session.run(input())).toBe(false);
    expect(cancelled.workers).toHaveLength(0);
    expect(cancelled.session.getSnapshot().cancelled).toBe(true);
  });

  it('allows subscriber supersession without dispatching the obsolete request', async () => {
    const { session, workers } = setup(), replacement = input(); replacement.source.name = 'Replacement';
    const replacements: Promise<boolean>[] = []; let superseded = false;
    session.subscribe(() => {
      if (session.getSnapshot().busy && !superseded) { superseded = true; replacements.push(session.run(replacement)); }
    });
    expect(await session.run(input())).toBe(false);
    expect(workers).toHaveLength(1);
    expect(session.getSnapshot().requested!.source.name).toBe('Replacement');
    workers[0].reply(await analyze(replacement));
    expect(await replacements[0]).toBe(true);
    expect(session.getSnapshot().accepted!.request.source.name).toBe('Replacement');
  });

  it('ignores a reply cancelled during asynchronous checksum validation', async () => {
    const { session, workers } = setup(), request = input(), result = await analyze(request);
    const pending = session.run(request); workers[0].reply(result); session.cancel();
    expect(await pending).toBe(false);
    expect(workers[0].terminated).toBe(true);
    expect(session.getSnapshot().accepted).toBe(null);
  });

  it('restores only the exact saved evidence and keeps an accepted replay after a failed replacement', async () => {
    const { session, workers } = setup(), result = await analyze(input()), content = serializeAnalysisRecord(result.record);
    const pending = session.restore(content);
    expect(workers[0].sent[0]).toEqual({ type: 'replay', content });
    workers[0].reply(await executePeriodicityWorkerRequest({ type: 'replay', content }));
    expect(await pending).toBe(true);
    expect(session.getSnapshot().accepted).toEqual(result);
    const failed = session.restore(content), changed = input(); changed.options.stepSize = 32;
    workers[1].reply(await analyze(changed));
    expect(await failed).toBe(false);
    expect(session.getSnapshot().error).toContain('differs from the replayed');
    expect(session.getSnapshot().accepted).toEqual(result);
  });

  it('executes and replays through the actual dedicated worker', async () => {
    const session = new PeriodicitySession(() => new Worker(new URL('./periodicity.worker.ts', import.meta.url).href, { type: 'module' }), 10_000);
    session.activate();
    try {
      expect(await session.run(input())).toBe(true);
      const result = session.getSnapshot().accepted!;
      expect(result.analysis.spectrum.values.slice(0, 8)).toEqual([0, 0, 0, 0, 1, 1, 1, 1]);
      expect(await session.restore(serializeAnalysisRecord(result.record))).toBe(true);
      expect(session.getSnapshot().accepted).toEqual(result);
    } finally { session.deactivate(); }
  }, 20_000);
});
