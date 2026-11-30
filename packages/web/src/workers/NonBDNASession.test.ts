import { describe, expect, it } from 'bun:test';
import { executeNonBDNARequest, resolveNonBDNAOptions, type NonBDNARequest, type NonBDNAWorkResult } from '../../../core/src/analysis/non-b-dna';
import { serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { NonBDNASession, type NonBDNAWorker, type NonBDNAWorkerRequest, type NonBDNAWorkerMessage } from './NonBDNASession';

class WorkerStub implements NonBDNAWorker {
  onmessage: NonBDNAWorker['onmessage'] = null;
  onerror: NonBDNAWorker['onerror'] = null;
  onmessageerror: NonBDNAWorker['onmessageerror'] = null;
  sent: NonBDNAWorkerRequest[] = [];
  terminated = false;
  postMessage(message: NonBDNAWorkerRequest) { this.sent.push(message); }
  terminate() { this.terminated = true; }
  reply(result: NonBDNAWorkResult) {
    this.onmessage?.({ data: { kind: 'result', result } } as MessageEvent<NonBDNAWorkerMessage>);
  }
  fail(message: string) {
    this.onmessage?.({ data: { kind: 'error', message } } as MessageEvent<NonBDNAWorkerMessage>);
  }
}
const input = (): NonBDNARequest => ({ sequence: 'G'.repeat(30),
  source: { name: 'Genome A', accession: null, source: 'local' }, options: resolveNonBDNAOptions() });
function setup() {
  const workers: WorkerStub[] = [];
  const session = new NonBDNASession(() => { const worker = new WorkerStub(); workers.push(worker); return worker; });
  session.activate();
  return { session, workers };
}

describe('Non-B DNA owned worker session', () => {
  it('snapshots requests and accepts only the matching record/analysis/source', async () => {
    const { session, workers } = setup(), request = input(), owner = {};
    const expected = await executeNonBDNARequest(request);
    const pending = session.run(request, owner);
    request.source.name = 'Changed after dispatch'; request.sequence = 'T'.repeat(30);
    expect(workers[0].sent[0]).toEqual({ type: 'analyze', request: expected.request });
    workers[0].reply(expected);
    expect(await pending).toBe(true);
    expect(session.getSnapshot().accepted).toEqual(expected);
    expect(session.getSnapshot().owner).toBe(owner);
    expect(workers[0].terminated).toBe(true);
  });

  it('rejects a different source or altered analysis without replacing accepted evidence', async () => {
    const { session, workers } = setup(), owner = {}, request = input();
    const first = await executeNonBDNARequest(request);
    const accepted = session.run(request, owner); workers[0].reply(first); await accepted;
    const replacement = session.run(request, owner);
    const unrelated = await executeNonBDNARequest({ ...request, source: { ...request.source, name: 'Unrelated' } });
    workers[1].reply(unrelated);
    expect(await replacement).toBe(false);
    expect(session.getSnapshot().accepted).toEqual(first);
    expect(session.getSnapshot().error).toContain('does not belong');
    const attempt = session.run(request, owner);
    const altered = JSON.parse(JSON.stringify(first)) as NonBDNAWorkResult;
    altered.analysis.structures = [];
    workers[2].reply(altered);
    expect(await attempt).toBe(false);
    expect(session.getSnapshot().accepted).toEqual(first);
  });

  it('does not let posted-payload mutation rewrite the expected input', async () => {
    const { session, workers } = setup(), request = input();
    const pending = session.run(request);
    const posted = workers[0].sent[0];
    if (posted.type !== 'analyze') throw new Error('Expected analyze.');
    posted.request.source.name = 'Mutated message';
    workers[0].reply(await executeNonBDNARequest(posted.request));
    expect(await pending).toBe(false);
    expect(session.getSnapshot().accepted).toBe(null);
  });

  it('terminates cancelled and superseded work, ignoring late replies and failure events', async () => {
    const { session, workers } = setup(), owner = {}, request = input();
    const result = await executeNonBDNARequest(request);
    const old = session.run(request, owner);
    const late = workers[0].onmessage!;
    const current = session.run(request, owner);
    expect(await old).toBe(false);
    expect(workers[0].terminated).toBe(true);
    late({ data: { kind: 'result', result } } as MessageEvent<NonBDNAWorkerMessage>);
    expect(session.getSnapshot().accepted).toBe(null);
    workers[1].reply(result); expect(await current).toBe(true);
    const cancelled = session.run(request, owner);
    session.cancel(); expect(await cancelled).toBe(false);
    expect(session.getSnapshot().accepted).toEqual(result);
    expect(session.getSnapshot().cancelled).toBe(true);
    expect(workers[2].terminated).toBe(true);
  });

  it('clears evidence on owner changes and never installs a result after deactivation', async () => {
    const { session, workers } = setup(), request = input();
    const result = await executeNonBDNARequest(request);
    const initial = session.run(request, {}); workers[0].reply(result); await initial;
    const next = session.run(request, {});
    expect(session.getSnapshot().accepted).toBe(null);
    const late = workers[1].onmessage!;
    session.deactivate();
    late({ data: { kind: 'result', result } } as MessageEvent<NonBDNAWorkerMessage>);
    expect(await next).toBe(false);
    expect(session.getSnapshot().accepted).toBe(null);
    expect(await session.run(request)).toBe(false);
    session.activate(); session.reset();
    expect(session.getSnapshot().owner).toBe(null);
  });

  it('handles startup, postMessage, worker and malformed-message failures without hanging', async () => {
    const request = input();
    const unavailable = new NonBDNASession(() => { throw new Error('Worker unavailable'); });
    unavailable.activate();
    expect(await unavailable.run(request)).toBe(false);
    expect(unavailable.getSnapshot().error).toContain('Worker unavailable');
    const broken = new WorkerStub();
    broken.postMessage = () => { throw new Error('Could not dispatch'); };
    // Cleanup failure must also settle the public operation.
    broken.terminate = () => { throw new Error('Could not terminate'); };
    const posting = new NonBDNASession(() => broken); posting.activate();
    expect(await posting.run(request)).toBe(false);
    expect(posting.getSnapshot().error).toContain('Could not dispatch');
    const { session, workers } = setup();
    const workerError = session.run(request); workers[0].fail('Resource limit reached');
    expect(await workerError).toBe(false);
    expect(session.getSnapshot().error).toBe('Resource limit reached');
    const malformed = session.run(request);
    workers[1].onmessage?.({ data: null } as unknown as MessageEvent<NonBDNAWorkerMessage>);
    expect(await malformed).toBe(false);
    expect(session.getSnapshot().error).toContain('Invalid');
  });

  it('snapshots before subscriber mutation and cancels initial publication without allocating work', async () => {
    const { session, workers } = setup(), request = input();
    const expected = await executeNonBDNARequest(request);
    let edited = false;
    const unsubscribe = session.subscribe(() => {
      if (session.getSnapshot().busy && !edited) {
        edited = true; request.source.name = 'Mutated by subscriber'; request.sequence = 'T'.repeat(30);
      }
    });
    const pending = session.run(request);
    workers[0].reply(expected);
    expect(await pending).toBe(true);
    expect(session.getSnapshot().accepted!.request.source.name).toBe('Genome A');
    unsubscribe();
    const { session: cancelledSession, workers: cancelledWorkers } = setup();
    cancelledSession.subscribe(() => { if (cancelledSession.getSnapshot().busy) cancelledSession.cancel(); });
    expect(await cancelledSession.run(input())).toBe(false);
    expect(cancelledWorkers).toHaveLength(0);
    expect(cancelledSession.getSnapshot().cancelled).toBe(true);
  });

  it('allows a subscriber to supersede initial publication without an obsolete worker or draft', async () => {
    const { session, workers } = setup(), oldRequest = input(), replacement = input();
    replacement.source.name = 'Replacement';
    const replacementRuns: Promise<boolean>[] = [];
    let superseded = false;
    session.subscribe(() => {
      if (session.getSnapshot().busy && !superseded) {
        superseded = true; replacementRuns.push(session.run(replacement));
      }
    });
    expect(await session.run(oldRequest)).toBe(false);
    expect(workers).toHaveLength(1);
    expect(session.getSnapshot().requested!.source.name).toBe('Replacement');
    workers[0].reply(await executeNonBDNARequest(replacement));
    expect(replacementRuns).toHaveLength(1);
    expect(await replacementRuns[0]).toBe(true);
    expect(session.getSnapshot().accepted!.request.source.name).toBe('Replacement');
  });

  it('owns the reply snapshot before asynchronous checksum validation', async () => {
    const { session, workers } = setup(), request = input();
    const expected = await executeNonBDNARequest(request);
    const result = JSON.parse(JSON.stringify(expected)) as NonBDNAWorkResult;
    const pending = session.restore(serializeAnalysisRecord(expected.record));
    workers[0].reply(result);
    result.analysis.structures = [];
    result.request.source.name = 'Changed after reply';
    expect(await pending).toBe(true);
    expect(session.getSnapshot().accepted).toEqual(expected);
  });

  it('restores only exact matching replay evidence and retains an earlier accepted import on failure', async () => {
    const { session, workers } = setup();
    const result = await executeNonBDNARequest(input()), content = serializeAnalysisRecord(result.record);
    const pending = session.restore(content);
    expect(workers[0].sent[0]).toEqual({ type: 'replay', content });
    workers[0].reply(result);
    expect(await pending).toBe(true);
    const failed = session.restore(content);
    const changed = input(); changed.options.g4Window = 20;
    workers[1].reply(await executeNonBDNARequest(changed));
    expect(await failed).toBe(false);
    expect(session.getSnapshot().error).toContain('differs from the replayed');
    expect(session.getSnapshot().accepted).toEqual(result);
  });
});
