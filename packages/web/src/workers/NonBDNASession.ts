/** Own the lifetime and acceptance boundary of a single off-thread Non-B experiment. */
import { analysisJson, serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { validateNonBDNARequest, parseNonBDNARecord, NON_B_DNA_LIMITS,
  type NonBDNARequest, type NonBDNAWorkResult } from '../../../core/src/analysis/non-b-dna';

export type NonBDNAWorkerRequest = { type: 'analyze'; request: NonBDNARequest } | { type: 'replay'; content: string };
export type NonBDNAWorkerMessage = { kind: 'result'; result: NonBDNAWorkResult } | { kind: 'error'; message: string };
export interface NonBDNAWorker {
  postMessage(message: NonBDNAWorkerRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<NonBDNAWorkerMessage>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
}
export interface NonBDNASnapshot {
  owner: object | null;
  requested: NonBDNARequest | null;
  accepted: NonBDNAWorkResult | null;
  busy: boolean;
  error: string | null;
  cancelled: boolean;
}
const same = (a: unknown, b: unknown) => JSON.stringify(analysisJson(a)) === JSON.stringify(analysisJson(b));
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const cancelled = () => new DOMException('Non-B DNA analysis cancelled.', 'AbortError');

export class NonBDNASession {
  private active = false;
  private operation: AbortController | null = null;
  private generation = 0;
  private listeners = new Set<() => void>();
  private snapshot: NonBDNASnapshot = { owner: null, requested: null, accepted: null, busy: false, error: null, cancelled: false };
  constructor(private readonly createWorker: () => NonBDNAWorker) {}
  getSnapshot = (): NonBDNASnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(value: NonBDNASnapshot): void {
    this.snapshot = value;
    this.listeners.forEach(listener => listener());
  }
  activate = (): void => { this.active = true; };
  deactivate = (): void => { this.active = false; this.cancel(); };
  cancel = (): void => {
    this.generation++;
    const running = this.operation;
    this.operation = null;
    running?.abort();
    if (this.snapshot.busy) this.publish({ ...this.snapshot, busy: false, error: null, cancelled: true });
  };
  reset = (): void => {
    this.generation++;
    const running = this.operation; this.operation = null;
    running?.abort();
    this.publish({ owner: null, requested: null, accepted: null, busy: false, error: null, cancelled: false });
  };
  private async perform(owner: object, work: (signal: AbortSignal) => Promise<NonBDNAWorkResult>): Promise<boolean> {
    if (!this.active) return false;
    const generation = ++this.generation;
    const previous = this.operation; this.operation = null;
    previous?.abort();
    if (!this.active || generation !== this.generation) return false;
    const operation = new AbortController();
    this.operation = operation;
    this.publish({ owner, requested: null, accepted: this.snapshot.owner === owner ? this.snapshot.accepted : null,
      busy: true, error: null, cancelled: false });
    try {
      // Subscribers may cancel, deactivate, or supersede this request during publication.
      if (!this.active || this.operation !== operation || operation.signal.aborted) return false;
      const result = await work(operation.signal);
      if (!this.active || this.operation !== operation || operation.signal.aborted) return false;
      this.publish({ ...this.snapshot, requested: result.request, accepted: result, busy: false, error: null, cancelled: false });
      return true;
    } catch (cause) {
      if (!this.active || this.operation !== operation || operation.signal.aborted) return false;
      this.publish({ ...this.snapshot, busy: false, error: cause instanceof Error ? cause.message : String(cause), cancelled: false });
      return false;
    } finally { if (this.operation === operation) this.operation = null; }
  }
  run = (input: NonBDNARequest, owner: object = input): Promise<boolean> => {
    // Snapshot before cancel/publish: subscribers can mutate the caller's draft synchronously.
    let request: NonBDNARequest;
    try { request = validateNonBDNARequest(input); }
    catch (cause) { return this.perform(owner, async () => { throw cause; }); }
    const expected = validateNonBDNARequest(request), posted = validateNonBDNARequest(request);
    return this.perform(owner, async signal => {
      this.publish({ ...this.snapshot, requested: request });
      if (signal.aborted) throw cancelled();
      return this.worker({ type: 'analyze', request: posted }, signal, expected);
    });
  };
  restore = (content: string, owner: object = this): Promise<boolean> => this.perform(owner, async signal => {
    if (typeof content !== 'string' || new TextEncoder().encode(content).length > NON_B_DNA_LIMITS.recordBytes) {
      throw new Error('Choose a non-B DNA experiment within the 10 MiB limit.');
    }
    return this.worker({ type: 'replay', content }, signal, null, content);
  });
  private worker(message: NonBDNAWorkerRequest, signal: AbortSignal, expected: NonBDNARequest | null,
    savedContent?: string): Promise<NonBDNAWorkResult> {
    return new Promise((resolve, reject) => {
      let worker: NonBDNAWorker | null = null, done = false, validating = false;
      const finish = (result?: NonBDNAWorkResult, error?: unknown) => {
        if (done) return;
        done = true;
        signal.removeEventListener('abort', onAbort);
        if (worker) {
          worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null;
          try { worker.terminate(); } catch { /* Cleanup must still settle the operation. */ }
        }
        if (error !== undefined) reject(error); else resolve(result!);
      };
      const onAbort = () => finish(undefined, cancelled());
      try {
        if (signal.aborted) { onAbort(); return; }
        worker = this.createWorker();
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) { onAbort(); return; }
        worker.onmessage = event => {
          if (done || validating) return;
          const data: unknown = event.data;
          if (!object(data) || !['result', 'error'].includes(data.kind as string)) {
            finish(undefined, new Error('Invalid Non-B DNA worker message.')); return;
          }
          if (data.kind === 'error') {
            finish(undefined, new Error(typeof data.message === 'string' ? data.message : 'Non-B DNA worker failed.')); return;
          }
          validating = true;
          void (async () => {
            const result = analysisJson(data.result);
            if (!object(result) || Object.keys(result).sort().join('|') !== 'analysis|record|request') {
              throw new Error('Invalid Non-B DNA worker result.');
            }
            const request = validateNonBDNARequest(result.request);
            const parsed = await parseNonBDNARecord(serializeAnalysisRecord(result.record as unknown as NonBDNAWorkResult['record']), signal);
            if (!same(request, parsed.request) || expected && !same(request, expected)
              || !same(result.analysis, parsed.record.fields.analysis.value)) {
              throw new Error('Non-B DNA result does not belong to the requested sequence, source, or settings.');
            }
            if (savedContent !== undefined) {
              const saved = await parseNonBDNARecord(savedContent, signal);
              if (!same(saved.record, parsed.record)) throw new Error('Saved Non-B DNA evidence differs from the replayed result.');
            }
            if (signal.aborted) throw cancelled();
            return { request: parsed.request, record: parsed.record,
              analysis: analysisJson(parsed.record.fields.analysis.value) as unknown as NonBDNAWorkResult['analysis'] };
          })().then(result => finish(result)).catch(cause => finish(undefined, cause));
        };
        worker.onerror = event => { event.preventDefault?.(); finish(undefined, new Error(event.message || 'Non-B DNA worker failed.')); };
        worker.onmessageerror = () => finish(undefined, new Error('Non-B DNA worker response could not be read.'));
        worker.postMessage(message);
      } catch (cause) { finish(undefined, cause); }
    });
  }
}
