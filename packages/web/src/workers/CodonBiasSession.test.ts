import { describe, expect, it } from 'bun:test';
import { serializeAnalysisRecord } from '../../../core/src/analysis-result';
import type { AnnotatedCodonBiasRequest, AnnotatedCodonBiasWorkResult } from '../../../core/src/analysis/codon-bias';
import { executeAnnotatedCodonBiasWorkerRequest } from './codon-bias.worker';
import { CodonBiasSession, type AnnotatedCodonBiasWorker, type AnnotatedCodonBiasWorkerRequest,
  type AnnotatedCodonBiasWorkerMessage } from './CodonBiasSession';

class WorkerStub implements AnnotatedCodonBiasWorker {
  onmessage: AnnotatedCodonBiasWorker['onmessage'] = null;
  onerror: AnnotatedCodonBiasWorker['onerror'] = null;
  onmessageerror: AnnotatedCodonBiasWorker['onmessageerror'] = null;
  sent: AnnotatedCodonBiasWorkerRequest[] = [];
  terminated = false;
  postMessage(message: AnnotatedCodonBiasWorkerRequest) { this.sent.push(message); }
  terminate() { this.terminated = true; }
  reply(result: AnnotatedCodonBiasWorkResult) {
    this.onmessage?.({ data: { kind: 'result', result } } as MessageEvent<AnnotatedCodonBiasWorkerMessage>);
  }
}
const input = (): AnnotatedCodonBiasRequest => ({
  sequence: 'ATGTTTTTCTAA',
  genes: [{ id: 1, name: 'Phe example', locusTag: null, startPos: 0, endPos: 12, strand: '+',
    product: null, type: 'CDS', qualifiers: { transl_table: 11 } }],
  source: { name: 'Hand-derived local CDS', accession: null, source: 'local' },
});
const analyze = (request: AnnotatedCodonBiasRequest) => executeAnnotatedCodonBiasWorkerRequest({ type: 'analyze', request });
function setup(timeoutMs?: number) {
  const workers: WorkerStub[] = [];
  const session = new CodonBiasSession(() => { const worker = new WorkerStub(); workers.push(worker); return worker; }, timeoutMs);
  session.activate();
  return { session, workers };
}

describe('Annotated CDS codon worker ownership', () => {
  it('owns the input and reply before asynchronous validation and accepts literal codon evidence', async () => {
    const { session, workers } = setup(), request = input(), owner = {}, expected = await analyze(request);
    const pending = session.run(request, owner);
    request.sequence = 'ATGTTCTTCTAA'; request.genes[0].qualifiers!.transl_table = 4; request.source.name = 'Relabeled';
    expect(workers[0].sent[0]).toEqual({ type: 'analyze', request: expected.request });
    const reply = structuredClone(expected); workers[0].reply(reply);
    reply.request.genes[0].name = 'Changed after reply'; reply.analysis.groups[0].codonCounts.TTT = 100;
    expect(await pending).toBe(true);
    expect(session.getSnapshot().owner).toBe(owner);
    expect(session.getSnapshot().accepted).toEqual(expected);
    const group = session.getSnapshot().accepted!.analysis.groups[0];
    expect(group.codonCounts.TTT).toBe(1); expect(group.codonCounts.TTC).toBe(1);
    expect(group.senseCodons).toBe(2); expect(group.gcContent).toBeCloseTo(1 / 6, 12);
    expect(group.gc3Content).toBe(0.5); expect(group.nc.value).toBe(null);
    expect(workers[0].terminated).toBe(true);
  });

  it('rejects different annotations or posted-message mutations while retaining accepted evidence', async () => {
    const { session, workers } = setup(), owner = {}, request = input(), expected = await analyze(request);
    const initial = session.run(request, owner); workers[0].reply(expected); expect(await initial).toBe(true);
    const changed = input(); changed.genes[0].qualifiers!.transl_table = 4;
    const mismatched = session.run(request, owner); workers[1].reply(await analyze(changed));
    expect(await mismatched).toBe(false);
    expect(session.getSnapshot().error).toContain('does not belong');
    expect(session.getSnapshot().accepted).toEqual(expected);
    const mutated = session.run(request, owner), posted = workers[2].sent[0];
    if (posted.type !== 'analyze') throw new Error('Expected analysis request.');
    posted.request.source.name = 'Forged posted source';
    workers[2].reply(await analyze(posted.request));
    expect(await mutated).toBe(false);
    expect(session.getSnapshot().accepted).toEqual(expected);
    const malformed = session.run(request, owner), falseAnalysis = structuredClone(expected);
    falseAnalysis.analysis.groups[0].senseCodons = 3;
    workers[3].reply(falseAnalysis);
    expect(await malformed).toBe(false);
    expect(session.getSnapshot().accepted).toEqual(expected);
  });

  it('terminates superseded/cancelled work and isolates different repository owners', async () => {
    const { session, workers } = setup(), request = input(), expected = await analyze(request), owner = { phageId: 1 };
    const old = session.run(request, owner), late = workers[0].onmessage!;
    const next = session.run(request, owner);
    expect(await old).toBe(false); expect(workers[0].terminated).toBe(true);
    late({ data: { kind: 'result', result: expected } } as MessageEvent<AnnotatedCodonBiasWorkerMessage>);
    expect(session.getSnapshot().accepted).toBe(null);
    workers[1].reply(expected); expect(await next).toBe(true);
    const validating = session.run(request, owner); workers[2].reply(expected); session.cancel();
    expect(await validating).toBe(false); expect(workers[2].terminated).toBe(true);
    expect(session.getSnapshot().accepted).toEqual(expected);
    const replacement = session.run(request, { phageId: 1 });
    expect(session.getSnapshot().accepted).toBe(null);
    session.deactivate(); expect(await replacement).toBe(false);
    expect(workers[3].terminated).toBe(true); expect(await session.run(request)).toBe(false);
  });

  it('handles startup, dispatch, decode and timeout failures, then permits retry', async () => {
    const request = input(), unavailable = new CodonBiasSession(() => { throw new Error('Worker unavailable'); });
    unavailable.activate(); expect(await unavailable.run(request)).toBe(false);
    expect(unavailable.getSnapshot().error).toBe('Worker unavailable');
    const broken = new WorkerStub();
    broken.postMessage = () => { throw new Error('Could not dispatch'); };
    broken.terminate = () => { throw new Error('Cleanup failure'); };
    const dispatch = new CodonBiasSession(() => broken); dispatch.activate();
    expect(await dispatch.run(request)).toBe(false); expect(dispatch.getSnapshot().error).toBe('Could not dispatch');
    const { session, workers } = setup();
    const unreadable = session.run(request); workers[0].onmessageerror?.({} as MessageEvent);
    expect(await unreadable).toBe(false); expect(session.getSnapshot().error).toContain('could not be read');
    const malformed = session.run(request);
    workers[1].onmessage?.({ data: null } as unknown as MessageEvent<AnnotatedCodonBiasWorkerMessage>);
    expect(await malformed).toBe(false); expect(session.getSnapshot().error).toContain('Invalid');
    const retry = session.run(request); workers[2].reply(await analyze(request));
    expect(await retry).toBe(true); expect(session.getSnapshot().error).toBe(null);
    const timeout = setup(20);
    expect(await timeout.session.run(request)).toBe(false);
    expect(timeout.workers[0].terminated).toBe(true); expect(timeout.session.getSnapshot().error).toContain('timed out');
  });

  it('snapshots before subscriber mutation and settles cancellation during initial publication', async () => {
    const { session, workers } = setup(), request = input(), expected = await analyze(request);
    let changed = false;
    session.subscribe(() => { if (session.getSnapshot().busy && !changed) {
      changed = true; request.sequence = 'ATGTTCTTCTAA'; request.genes[0].name = 'Subscriber mutation';
    } });
    const pending = session.run(request); workers[0].reply(expected);
    expect(await pending).toBe(true); expect(session.getSnapshot().accepted).toEqual(expected);
    const cancelled = setup();
    cancelled.session.subscribe(() => { if (cancelled.session.getSnapshot().busy) cancelled.session.cancel(); });
    expect(await cancelled.session.run(input())).toBe(false);
    expect(cancelled.workers).toHaveLength(0);
    expect(cancelled.session.getSnapshot().cancelled).toBe(true);
    const invalid = setup(), bad = input(); bad.genes.push(structuredClone(bad.genes[0]));
    expect(await invalid.session.run(bad)).toBe(false); expect(await invalid.session.restore('')).toBe(false);
    expect(invalid.workers).toHaveLength(0);
  });

  it('restores exact saved evidence and rejects replacement output from another valid record', async () => {
    const { session, workers } = setup(), expected = await analyze(input()), content = serializeAnalysisRecord(expected.record);
    const pending = session.restore(content);
    expect(workers[0].sent[0]).toEqual({ type: 'replay', content });
    workers[0].reply(await executeAnnotatedCodonBiasWorkerRequest({ type: 'replay', content }));
    expect(await pending).toBe(true); expect(session.getSnapshot().accepted).toEqual(expected);
    const request = input(); request.source.name = 'Different source';
    const mismatch = session.restore(content); workers[1].reply(await analyze(request));
    expect(await mismatch).toBe(false); expect(session.getSnapshot().error).toContain('differs');
    expect(session.getSnapshot().accepted).toEqual(expected);
  });

  it('preserves the selected-genome result when importing a bad file or cancelling an import', async () => {
    const { session, workers } = setup(), owner = {}, request = input(), expected = await analyze(request);
    const initial = session.run(request, owner); workers[0].reply(expected);
    expect(await initial).toBe(true);
    const malformed = session.restore('{}', owner);
    expect(session.getSnapshot().accepted).toEqual(expected);
    workers[1].onmessage?.({ data: { kind: 'error', message: 'Invalid analysis record.' } } as MessageEvent<AnnotatedCodonBiasWorkerMessage>);
    expect(await malformed).toBe(false);
    expect(session.getSnapshot().accepted).toEqual(expected);
    expect(session.getSnapshot().owner).toBe(owner);
    const cancelled = session.restore(serializeAnalysisRecord(expected.record), owner);
    expect(session.getSnapshot().accepted).toEqual(expected);
    session.cancel();
    expect(await cancelled).toBe(false);
    expect(workers[2].terminated).toBe(true);
    expect(session.getSnapshot().accepted).toEqual(expected);
    expect(session.getSnapshot().owner).toBe(owner);
    expect(session.getSnapshot().cancelled).toBe(true);
  });

  it('computes and restores through the actual dedicated worker transport', async () => {
    const session = new CodonBiasSession(() => new Worker(new URL('./codon-bias.worker.ts', import.meta.url).href, { type: 'module' }), 10_000);
    session.activate();
    try {
      expect(await session.run(input())).toBe(true);
      const expected = session.getSnapshot().accepted!;
      expect(expected.analysis.groups[0].codonCounts.TTT).toBe(1);
      expect(expected.analysis.groups[0].codonCounts.TTC).toBe(1);
      expect(await session.restore(serializeAnalysisRecord(expected.record))).toBe(true);
      expect(session.getSnapshot().accepted).toEqual(expected);
    } finally { session.deactivate(); }
  }, 20_000);
});
