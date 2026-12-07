/** Owned workers for private haploid-cohort diversity and exact saved replay. */
import {
  ALIGNMENT_DIVERSITY_LIMITS, createAlignmentDiversityExperiment, replayAlignmentDiversityExperiment,
  validateAlignmentDiversityInput, resolveAlignmentDiversityOptions, validateAlignmentDiversityExperiment,
  type AlignmentDiversityInput, type AlignmentDiversityOptions, type AlignmentDiversityExperiment,
} from '../../../core/src/analysis/alignment-diversity';
import { analysisJson } from '../../../core/src/analysis-result';

export type AlignmentDiversityRequest =
  | { kind: 'analyze'; input: AlignmentDiversityInput; options?: Partial<AlignmentDiversityOptions> }
  | { kind: 'replay'; content: string }
  | { kind: 'import'; content: string };
export interface AlignmentDiversityWork extends AlignmentDiversityExperiment { verified: boolean }
export type AlignmentDiversityMessage = { kind: 'progress'; phase: string }
  | { kind: 'result'; value: AlignmentDiversityWork } | { kind: 'error'; message: string };
export interface AlignmentDiversityWorker {
  postMessage: (request: AlignmentDiversityRequest) => void; terminate: () => void;
  onmessage: ((event: MessageEvent<AlignmentDiversityMessage>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
}
const same = (left: unknown, right: unknown): boolean => JSON.stringify(analysisJson(left)) === JSON.stringify(analysisJson(right));
function imported(content: string): unknown {
  if (typeof content !== 'string' || new TextEncoder().encode(content).byteLength > ALIGNMENT_DIVERSITY_LIMITS.recordBytes) throw new Error('Imported diversity JSON exceeds 10 MiB.');
  return JSON.parse(content.replace(/^\uFEFF/, ''));
}
function isPrepared(value: unknown): value is AlignmentDiversityInput {
  return !!value && typeof value === 'object' && (value as { format?: unknown }).format === 'phage-explorer-alignment-diversity';
}
export async function executeAlignmentDiversityRequest(request: AlignmentDiversityRequest, progress: (phase: string) => void = () => {}): Promise<AlignmentDiversityWork> {
  if (!request || typeof request !== 'object' || !['analyze', 'replay', 'import'].includes(request.kind)
    || Object.keys(request).some(key => !(request.kind === 'analyze' ? ['kind', 'input', 'options'] : ['kind', 'content']).includes(key))) throw new Error('Unsupported aligned-diversity request.');
  if (request.kind === 'replay' || request.kind === 'import') {
    const value = imported(request.content);
    if (request.kind === 'import' && isPrepared(value)) {
      progress('Computing the imported prepared alignment with the displayed default site and window policies');
      return { ...await createAlignmentDiversityExperiment(value), verified: false };
    }
    progress('Recomputing every selected original column and verifying the complete saved experiment');
    return { ...await replayAlignmentDiversityExperiment(request.content), verified: true };
  }
  progress('Counting complete sampled-genome columns, pairwise differences and folded frequencies');
  return { ...await createAlignmentDiversityExperiment(request.input, request.options), verified: false };
}
/** Computation remains in the owned worker; display objects, method metadata and
 * source/settings are bound before publishing a completed result. */
async function checkedWork(value: AlignmentDiversityWork, request: AlignmentDiversityRequest): Promise<AlignmentDiversityWork> {
  if (!value || typeof value.verified !== 'boolean') throw new Error('Missing aligned-diversity result.');
  const checked = await validateAlignmentDiversityExperiment(value);
  if (request.kind === 'analyze') {
    if (value.verified || !same(validateAlignmentDiversityInput(request.input), checked.input)
      || !same(resolveAlignmentDiversityOptions(request.options, checked.result.alignmentColumns), checked.options)) throw new Error('Diversity worker returned a different alignment, sampling declaration or site policy.');
  } else {
    const saved = imported(request.content);
    if (request.kind === 'import' && isPrepared(saved)) {
      if (value.verified || !same(validateAlignmentDiversityInput(saved), checked.input)
        || !same(resolveAlignmentDiversityOptions(undefined, checked.result.alignmentColumns), checked.options)) throw new Error('Diversity worker returned a different prepared input or default policy.');
    } else if (!value.verified || !same(saved, checked.record)) throw new Error('Diversity worker returned a different saved experiment.');
  }
  return { ...checked, verified: value.verified };
}
const abort = () => new DOMException('Aligned diversity cancelled', 'AbortError');
function abortable<T>(promise: Promise<T>, signal: AbortSignal, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (value?: T, error?: Error) => {
      if (settled) return; settled = true; clearTimeout(deadline); signal.removeEventListener('abort', stop);
      if (error) reject(error); else resolve(value!);
    };
    const stop = () => finish(undefined, abort());
    const deadline = setTimeout(() => finish(undefined, new Error('Local diversity input read timed out. Retry the import.')), timeoutMs);
    if (signal.aborted) { void promise.catch(() => {}); stop(); return; }
    signal.addEventListener('abort', stop, { once: true });
    promise.then(value => finish(value), cause => finish(undefined, cause instanceof Error ? cause : new Error(String(cause))));
  });
}
export interface AlignmentDiversitySnapshot {
  accepted: AlignmentDiversityWork | null; busy: boolean; phase: string; error: string | null; notice: string | null;
}
export class AlignmentDiversitySession {
  private active = false;
  private operation: AbortController | null = null;
  private readonly listeners = new Set<() => void>();
  private snapshot: AlignmentDiversitySnapshot = { accepted: null, busy: false, phase: '', error: null, notice: null };
  constructor(private readonly factory: () => AlignmentDiversityWorker, private readonly readTimeoutMs = 30_000) {
    if (!Number.isSafeInteger(readTimeoutMs) || readTimeoutMs < 1 || readTimeoutMs > 30_000) throw new Error('Read timeout must be 1–30000 milliseconds.');
  }
  getSnapshot = (): AlignmentDiversitySnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(update: Partial<AlignmentDiversitySnapshot>): void {
    this.snapshot = { ...this.snapshot, ...update }; for (const listener of this.listeners) listener();
  }
  activate = (): void => { this.active = true; };
  deactivate = (): void => { this.active = false; this.cancel(); };
  cancel = (): void => {
    const previous = this.operation; this.operation = null; previous?.abort();
    this.publish({ busy: false, phase: '', ...(previous ? { notice: 'Diversity calculation cancelled; the last accepted experiment was preserved.' } : {}) });
  };
  run = async (input: AlignmentDiversityRequest | ((signal: AbortSignal) => Promise<AlignmentDiversityRequest>)): Promise<boolean> => {
    if (!this.active) return false;
    let captured: typeof input;
    try { captured = typeof input === 'function' ? input : structuredClone(input); }
    catch (cause) { this.cancel(); this.publish({ error: cause instanceof Error ? cause.message : String(cause) }); return false; }
    this.cancel(); const owner = new AbortController(); this.operation = owner;
    const current = () => this.active && this.operation === owner && !owner.signal.aborted;
    try {
      const pending = typeof captured === 'function' ? Promise.resolve().then(() => {
        if (!current()) throw abort(); return captured(owner.signal);
      }) : Promise.resolve(captured);
      const reading = abortable(pending.then(value => structuredClone(value)), owner.signal, this.readTimeoutMs);
      this.publish({ busy: true, phase: 'Reading exact local alignment or diversity JSON', error: null, notice: null });
      const request = await reading;
      if (!current()) return false;
      const value = await new Promise<AlignmentDiversityWork>((resolve, reject) => {
        const worker = this.factory(); let done = false, validating = false;
        const finish = (result?: AlignmentDiversityWork, error?: Error) => {
          if (done) return; done = true; clearTimeout(deadline); owner.signal.removeEventListener('abort', stop);
          worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null;
          try { worker.terminate(); } catch { /* Settlement must survive provider cleanup errors. */ }
          if (error) reject(error); else resolve(result!);
        };
        const stop = () => finish(undefined, abort());
        const deadline = setTimeout(() => finish(undefined, new Error('Diversity worker timed out. Choose a shorter interval and retry.')), 120_000);
        owner.signal.addEventListener('abort', stop, { once: true });
        worker.onmessage = event => {
          if (done || validating || !current()) return;
          const message = event.data;
          if (message?.kind === 'progress' && typeof message.phase === 'string') this.publish({ phase: message.phase });
          else if (message?.kind === 'result') {
            validating = true;
            void checkedWork(message.value, request).then(result => {
              if (current()) finish(result); else stop();
            }, cause => finish(undefined, new Error(cause instanceof Error ? cause.message : 'Unbound diversity worker response.')));
          } else if (message?.kind === 'error' && typeof message.message === 'string') finish(undefined, new Error(message.message));
          else finish(undefined, new Error('Unexpected diversity worker response.'));
        };
        worker.onerror = () => finish(undefined, new Error('Diversity worker failed; retry the local calculation.'));
        worker.onmessageerror = () => finish(undefined, new Error('Diversity worker response could not be read.'));
        try { if (owner.signal.aborted) stop(); else worker.postMessage(request); }
        catch (cause) { finish(undefined, cause instanceof Error ? cause : new Error(String(cause))); }
      });
      if (!current()) return false;
      this.publish({ accepted: value, notice: value.verified
        ? 'Fresh diversity calculation matches the complete saved experiment. Verified replay.'
        : 'Sampled-genome diversity calculated. Review retained columns, the folded spectrum and each Tajima D availability status.' });
      return true;
    } catch (cause) {
      if (current()) this.publish({ error: cause instanceof Error ? cause.message : String(cause) });
      return false;
    } finally {
      if (current()) { this.operation = null; owner.abort(); this.publish({ busy: false, phase: '' }); }
    }
  };
}
