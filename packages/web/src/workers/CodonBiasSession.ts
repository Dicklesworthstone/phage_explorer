/** Own exact annotation/sequence identities and the lifetime of off-thread codon work. */
import { analysisJson, serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { ANNOTATED_CODON_BIAS_LIMITS, validateAnnotatedCodonBiasRequest, parseAnnotatedCodonBiasRecord,
  type AnnotatedCodonBiasRequest, type AnnotatedCodonBiasWorkResult } from '../../../core/src/analysis/codon-bias';

export type AnnotatedCodonBiasWorkerRequest = { type: 'analyze'; request: AnnotatedCodonBiasRequest } | { type: 'replay'; content: string };
export type AnnotatedCodonBiasWorkerMessage = { kind: 'result'; result: AnnotatedCodonBiasWorkResult } | { kind: 'error'; message: string };
export interface AnnotatedCodonBiasWorker {
  postMessage(message: AnnotatedCodonBiasWorkerRequest): void; terminate(): void;
  onmessage: ((event: MessageEvent<AnnotatedCodonBiasWorkerMessage>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
}
export interface CodonBiasSnapshot {
  owner: object | null; accepted: AnnotatedCodonBiasWorkResult | null;
  busy: boolean; error: string | null; cancelled: boolean;
}
const same = (a: unknown, b: unknown) => JSON.stringify(analysisJson(a)) === JSON.stringify(analysisJson(b));
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const aborted = () => new DOMException('Annotated codon analysis cancelled.', 'AbortError');

export class CodonBiasSession {
  private active = false;
  private operation: AbortController | null = null;
  private generation = 0;
  private listeners = new Set<() => void>();
  private snapshot: CodonBiasSnapshot = { owner: null, accepted: null, busy: false, error: null, cancelled: false };
  constructor(private readonly factory: () => AnnotatedCodonBiasWorker, private readonly timeoutMs = 300000) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('Codon worker deadline must be a positive integer.');
  }
  getSnapshot = (): CodonBiasSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(snapshot: CodonBiasSnapshot): void { this.snapshot = snapshot; this.listeners.forEach(listener => listener()); }
  activate = (): void => { this.active = true; };
  deactivate = (): void => { this.active = false; this.cancel(); };
  cancel = (): void => {
    this.generation++;
    const operation = this.operation; this.operation = null; operation?.abort();
    if (this.snapshot.busy) this.publish({ ...this.snapshot, busy: false, cancelled: true, error: null });
  };
  reset = (): void => {
    this.cancel();
    this.publish({ owner: null, accepted: null, busy: false, error: null, cancelled: false });
  };
  private async perform(owner: object, prepare: () => AnnotatedCodonBiasWorkerRequest): Promise<boolean> {
    if (!this.active) return false;
    const generation = ++this.generation;
    const previous = this.operation; this.operation = null; previous?.abort();
    if (!this.active || generation !== this.generation) return false;
    const operation = new AbortController(); this.operation = operation;
    let timedOut = false;
    const deadline = setTimeout(() => { timedOut = true; operation.abort(); }, this.timeoutMs);
    this.publish({ owner, accepted: this.snapshot.owner === owner ? this.snapshot.accepted : null,
      busy: true, error: null, cancelled: false });
    try {
      if (!this.active || this.operation !== operation || operation.signal.aborted) return false;
      const message = prepare();
      const result = await this.worker(message, operation.signal);
      if (!this.active || this.operation !== operation || operation.signal.aborted) return false;
      this.publish({ owner, accepted: result, busy: false, error: null, cancelled: false }); return true;
    } catch (cause) {
      if (!this.active || this.operation !== operation || operation.signal.aborted && !timedOut) return false;
      this.publish({ ...this.snapshot, busy: false, cancelled: false,
        error: timedOut ? 'Annotated codon analysis timed out. Try a smaller annotation source.'
          : cause instanceof Error ? cause.message : String(cause) });
      return false;
    } finally { clearTimeout(deadline); if (this.operation === operation) this.operation = null; }
  }
  run = (input: AnnotatedCodonBiasRequest, owner: object = input): Promise<boolean> => {
    let request: AnnotatedCodonBiasRequest;
    try { request = validateAnnotatedCodonBiasRequest(input); }
    catch (cause) { return this.perform(owner, () => { throw cause; }); }
    return this.perform(owner, () => ({ type: 'analyze', request }));
  };
  restore = (content: string, owner: object = this): Promise<boolean> => this.perform(owner, () => {
    if (typeof content !== 'string' || !content.length || content.length > ANNOTATED_CODON_BIAS_LIMITS.recordBytes
      || new TextEncoder().encode(content).length > ANNOTATED_CODON_BIAS_LIMITS.recordBytes) {
      throw new Error('Choose a nonempty annotated codon experiment within the 10 MiB limit.');
    }
    return { type: 'replay', content: content.replace(/^\uFEFF/, '') };
  });
  private worker(message: AnnotatedCodonBiasWorkerRequest, signal: AbortSignal): Promise<AnnotatedCodonBiasWorkResult> {
    // Keep the expected value separate from the object handed to the worker.
    const expected = structuredClone(message);
    return new Promise((resolve, reject) => {
      let worker: AnnotatedCodonBiasWorker | null = null, done = false, validating = false;
      const finish = (result?: AnnotatedCodonBiasWorkResult, error?: unknown) => {
        if (done) return; done = true; signal.removeEventListener('abort', cancel);
        if (worker) {
          worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null;
          try { worker.terminate(); } catch { /* Cleanup cannot prevent settlement. */ }
        }
        if (error !== undefined) reject(error); else resolve(result!);
      };
      const cancel = () => finish(undefined, aborted());
      try {
        if (signal.aborted) { cancel(); return; }
        worker = this.factory();
        signal.addEventListener('abort', cancel, { once: true });
        if (signal.aborted) { cancel(); return; }
        worker.onmessage = event => {
          if (done || validating) return;
          const data: unknown = event.data;
          if (!object(data)) { finish(undefined, new Error('Invalid annotated codon worker message.')); return; }
          if (data.kind === 'error') { finish(undefined, new Error(typeof data.message === 'string' ? data.message : 'Codon worker failed.')); return; }
          if (data.kind !== 'result') { finish(undefined, new Error('Invalid annotated codon worker message.')); return; }
          validating = true;
          void (async () => {
            const result = analysisJson(data.result);
            if (!object(result) || Object.keys(result).sort().join('|') !== 'analysis|record|request') throw new Error('Invalid annotated codon worker result.');
            const parsed = await parseAnnotatedCodonBiasRecord(serializeAnalysisRecord(result.record as unknown as AnnotatedCodonBiasWorkResult['record']), signal);
            if (!same(result.request, parsed.request) || !same(result.analysis, parsed.record.fields.analysis.value)
              || expected.type === 'analyze' && !same(parsed.request, expected.request)) {
              throw new Error('Annotated codon result does not belong to the requested genome and annotations.');
            }
            if (expected.type === 'replay') {
              const saved = await parseAnnotatedCodonBiasRecord(expected.content, signal);
              if (!same(saved.record, parsed.record)) throw new Error('Saved annotated codon evidence differs from the worker replay.');
            }
            if (signal.aborted) throw aborted();
            return { request: parsed.request, record: parsed.record,
              analysis: analysisJson(parsed.record.fields.analysis.value) as unknown as AnnotatedCodonBiasWorkResult['analysis'] };
          })().then(result => finish(result)).catch(cause => finish(undefined, cause));
        };
        worker.onerror = event => { event.preventDefault?.(); finish(undefined, new Error(event.message || 'Annotated codon worker failed.')); };
        worker.onmessageerror = () => finish(undefined, new Error('Annotated codon worker response could not be read.'));
        worker.postMessage(structuredClone(message));
      } catch (cause) { finish(undefined, cause); }
    });
  }
}
