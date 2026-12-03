/** Own the lifetime and acceptance boundary of an off-thread periodicity experiment. */
import { analysisJson, serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { PERIODICITY_LIMITS, validatePeriodicityRequest, parsePeriodicityRecord,
  type PeriodicityRequest, type PeriodicityWorkResult } from '../../../core/src/analysis/periodicity';

export type PeriodicityWorkerRequest = { type: 'analyze'; request: PeriodicityRequest } | { type: 'replay'; content: string };
export type PeriodicityWorkerMessage = { kind: 'result'; result: PeriodicityWorkResult } | { kind: 'error'; message: string };
export interface PeriodicityWorker {
  postMessage(message: PeriodicityWorkerRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<PeriodicityWorkerMessage>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
}
export interface PeriodicitySnapshot {
  owner: object | null;
  requested: PeriodicityRequest | null;
  accepted: PeriodicityWorkResult | null;
  busy: boolean;
  error: string | null;
  cancelled: boolean;
}
const same = (a: unknown, b: unknown) => JSON.stringify(analysisJson(a)) === JSON.stringify(analysisJson(b));
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const cancelled = () => new DOMException('Periodicity analysis cancelled.', 'AbortError');

export class PeriodicitySession {
  private active = false;
  private operation: AbortController | null = null;
  private generation = 0;
  private listeners = new Set<() => void>();
  private snapshot: PeriodicitySnapshot = { owner: null, requested: null, accepted: null, busy: false, error: null, cancelled: false };
  constructor(private readonly createWorker: () => PeriodicityWorker, private readonly timeoutMs = 300_000) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('The worker deadline must be a positive integer.');
  }
  getSnapshot = (): PeriodicitySnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(value: PeriodicitySnapshot): void {
    this.snapshot = value;
    this.listeners.forEach(listener => listener());
  }
  activate = (): void => { this.active = true; };
  deactivate = (): void => { this.active = false; this.cancel(); };
  cancel = (): void => {
    this.generation++;
    const running = this.operation; this.operation = null;
    running?.abort();
    if (this.snapshot.busy) this.publish({ ...this.snapshot, busy: false, error: null, cancelled: true });
  };
  reset = (): void => {
    this.generation++;
    const running = this.operation; this.operation = null;
    running?.abort();
    this.publish({ owner: null, requested: null, accepted: null, busy: false, error: null, cancelled: false });
  };
  private async perform(owner: object, work: (signal: AbortSignal) => Promise<PeriodicityWorkResult>): Promise<boolean> {
    if (!this.active) return false;
    const generation = ++this.generation;
    const previous = this.operation; this.operation = null;
    previous?.abort();
    if (!this.active || generation !== this.generation) return false;
    const operation = new AbortController();
    this.operation = operation;
    let timedOut = false;
    const deadline = setTimeout(() => { timedOut = true; operation.abort(); }, this.timeoutMs);
    this.publish({ owner, requested: null, accepted: this.snapshot.owner === owner ? this.snapshot.accepted : null,
      busy: true, error: null, cancelled: false });
    try {
      // Subscribers may cancel, deactivate, or supersede work during publication.
      if (!this.active || this.operation !== operation || operation.signal.aborted) return false;
      const result = await work(operation.signal);
      if (!this.active || this.operation !== operation || operation.signal.aborted) return false;
      this.publish({ ...this.snapshot, requested: result.request, accepted: result, busy: false, error: null, cancelled: false });
      return true;
    } catch (cause) {
      if (!this.active || this.operation !== operation || operation.signal.aborted && !timedOut) return false;
      this.publish({ ...this.snapshot, busy: false, cancelled: false,
        error: timedOut ? 'Periodicity analysis timed out. Try fewer lags, a larger window step, or a smaller genome.'
          : cause instanceof Error ? cause.message : String(cause) });
      return false;
    } finally {
      clearTimeout(deadline);
      if (this.operation === operation) this.operation = null;
    }
  }
  run = (input: PeriodicityRequest, owner: object = input): Promise<boolean> => {
    // Snapshot before cancel/publish: a subscriber may mutate the caller's draft synchronously.
    let request: PeriodicityRequest;
    try { request = structuredClone(validatePeriodicityRequest(input)); }
    catch (cause) { return this.perform(owner, async () => { throw cause; }); }
    const expected = structuredClone(request), posted = structuredClone(request);
    return this.perform(owner, async signal => {
      this.publish({ ...this.snapshot, requested: request });
      if (signal.aborted) throw cancelled();
      return this.worker({ type: 'analyze', request: posted }, signal, expected);
    });
  };
  restore = (content: string, owner: object = this): Promise<boolean> => this.perform(owner, async signal => {
    if (typeof content !== 'string' || content.length === 0 || content.length > PERIODICITY_LIMITS.recordBytes
      || new TextEncoder().encode(content).length > PERIODICITY_LIMITS.recordBytes) {
      throw new Error('Choose a periodicity experiment within the 10 MiB limit.');
    }
    return this.worker({ type: 'replay', content }, signal, null, content);
  });
  private worker(message: PeriodicityWorkerRequest, signal: AbortSignal, expected: PeriodicityRequest | null,
    savedContent?: string): Promise<PeriodicityWorkResult> {
    return new Promise((resolve, reject) => {
      let worker: PeriodicityWorker | null = null, done = false, validating = false;
      const finish = (result?: PeriodicityWorkResult, error?: unknown) => {
        if (done) return;
        done = true;
        signal.removeEventListener('abort', onAbort);
        if (worker) {
          worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null;
          try { worker.terminate(); } catch { /* Cleanup failure must not leave the operation unsettled. */ }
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
            finish(undefined, new Error('Invalid periodicity worker message.')); return;
          }
          if (data.kind === 'error') {
            finish(undefined, new Error(typeof data.message === 'string' ? data.message : 'Periodicity worker failed.')); return;
          }
          validating = true;
          void (async () => {
            // Take ownership before the first asynchronous checksum validation.
            const result = analysisJson(data.result);
            if (!object(result) || Object.keys(result).sort().join('|') !== 'analysis|record|request') {
              throw new Error('Invalid periodicity worker result.');
            }
            const request = validatePeriodicityRequest(result.request);
            const parsed = await parsePeriodicityRecord(serializeAnalysisRecord(result.record as unknown as PeriodicityWorkResult['record']), signal);
            if (!same(request, parsed.request) || expected && !same(request, expected)
              || !same(result.analysis, parsed.record.fields.analysis.value)) {
              throw new Error('Periodicity result does not belong to the requested sequence, source, or settings.');
            }
            if (savedContent !== undefined) {
              const saved = await parsePeriodicityRecord(savedContent, signal);
              if (!same(saved.record, parsed.record)) throw new Error('Saved periodicity evidence differs from the replayed result.');
            }
            if (signal.aborted) throw cancelled();
            return { request: parsed.request, record: parsed.record,
              analysis: analysisJson(parsed.record.fields.analysis.value) as unknown as PeriodicityWorkResult['analysis'] };
          })().then(result => finish(result)).catch(cause => finish(undefined, cause));
        };
        worker.onerror = event => { event.preventDefault?.(); finish(undefined, new Error(event.message || 'Periodicity worker failed.')); };
        worker.onmessageerror = () => finish(undefined, new Error('Periodicity worker response could not be read.'));
        worker.postMessage(message);
      } catch (cause) { finish(undefined, cause); }
    });
  }
}
