/** Owned computation for an explicitly assigned two-population alignment. */
import { POPULATION_DIFFERENTIATION_LIMITS, createPopulationDifferentiationExperiment, replayPopulationDifferentiationExperiment,
  validatePopulationDifferentiationInput, resolvePopulationDifferentiationOptions, validatePopulationDifferentiationExperiment,
  type PopulationDifferentiationInput, type PopulationDifferentiationOptions, type PopulationDifferentiationExperiment,
} from '../../../core/src/analysis/population-differentiation';
import { analysisJson } from '../../../core/src/analysis-result';

export type PopulationDifferentiationRequest =
  | { kind: 'analyze'; input: PopulationDifferentiationInput; options?: Partial<PopulationDifferentiationOptions> }
  | { kind: 'replay'; content: string } | { kind: 'import'; content: string };
export interface PopulationDifferentiationWork extends PopulationDifferentiationExperiment { verified: boolean }
export type PopulationDifferentiationMessage = { kind: 'progress'; phase: string }
  | { kind: 'result'; value: PopulationDifferentiationWork } | { kind: 'error'; message: string };
export interface PopulationDifferentiationWorker {
  postMessage: (request: PopulationDifferentiationRequest) => void; terminate: () => void;
  onmessage: ((event: MessageEvent<PopulationDifferentiationMessage>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null; onmessageerror: ((event: MessageEvent) => void) | null;
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(analysisJson(a)) === JSON.stringify(analysisJson(b));
function imported(content: string): unknown {
  if (typeof content !== 'string' || content.length > POPULATION_DIFFERENTIATION_LIMITS.recordBytes
    || new TextEncoder().encode(content).length > POPULATION_DIFFERENTIATION_LIMITS.recordBytes) throw new Error('Imported population comparison exceeds 10 MiB.');
  return JSON.parse(content.replace(/^\uFEFF/, ''));
}
function prepared(value: unknown): value is PopulationDifferentiationInput {
  return !!value && typeof value === 'object' && (value as { format?: unknown }).format === 'phage-explorer-population-differentiation';
}
export async function executePopulationDifferentiationRequest(request: PopulationDifferentiationRequest,
  progress: (phase: string) => void = () => {}): Promise<PopulationDifferentiationWork> {
  if (!request || typeof request !== 'object' || !['analyze', 'import', 'replay'].includes(request.kind)
    || Object.keys(request).some(key => !(request.kind === 'analyze' ? ['kind', 'input', 'options'] : ['kind', 'content']).includes(key))) throw new Error('Unsupported population comparison request.');
  if (request.kind === 'analyze') {
    progress('Counting within- and between-population differences on shared complete biallelic columns');
    return { ...await createPopulationDifferentiationExperiment(request.input, request.options), verified: false };
  }
  const value = imported(request.content);
  if (request.kind === 'import' && prepared(value)) {
    progress('Computing the imported alignment and population assignments with default windows');
    return { ...await createPopulationDifferentiationExperiment(value), verified: false };
  }
  progress('Recomputing the complete saved population comparison and original-column evidence');
  return { ...await replayPopulationDifferentiationExperiment(request.content), verified: true };
}
async function checkedWork(value: PopulationDifferentiationWork, request: PopulationDifferentiationRequest): Promise<PopulationDifferentiationWork> {
  if (!value || typeof value.verified !== 'boolean') throw new Error('Missing population comparison result.');
  const checked = await validatePopulationDifferentiationExperiment(value);
  if (request.kind === 'analyze') {
    if (value.verified || !same(validatePopulationDifferentiationInput(request.input), checked.input)
      || !same(resolvePopulationDifferentiationOptions(request.options, checked.result.alignmentColumns), checked.options)) throw new Error('Worker returned different population assignments, alignment or window settings.');
  } else {
    const original = imported(request.content);
    if (request.kind === 'import' && prepared(original)) {
      if (value.verified || !same(validatePopulationDifferentiationInput(original), checked.input)
        || !same(resolvePopulationDifferentiationOptions(undefined, checked.result.alignmentColumns), checked.options)) throw new Error('Worker returned different prepared population input or defaults.');
    } else if (!value.verified || !same(original, checked.record)) throw new Error('Worker returned a different saved population comparison.');
  }
  return { ...checked, verified: value.verified };
}
const cancelled = () => new DOMException('Population comparison cancelled.', 'AbortError');
function abortable<T>(pending: Promise<T>, signal: AbortSignal, milliseconds: number): Promise<T> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (value?: T, error?: Error) => {
      if (settled) return; settled = true; clearTimeout(timer); signal.removeEventListener('abort', stop);
      if (error) reject(error); else resolve(value!);
    };
    const stop = () => finish(undefined, cancelled());
    const timer = setTimeout(() => finish(undefined, new Error('Local population input read timed out. Retry the import.')), milliseconds);
    pending.then(value => finish(value), cause => finish(undefined, cause instanceof Error ? cause : new Error(String(cause))));
    signal.addEventListener('abort', stop, { once: true }); if (signal.aborted) stop();
  });
}
export interface PopulationDifferentiationSnapshot {
  accepted: PopulationDifferentiationWork | null; busy: boolean; phase: string; error: string | null; notice: string | null;
}
export class PopulationDifferentiationSession {
  private active = false; private owner: AbortController | null = null;
  private readonly listeners = new Set<() => void>();
  private snapshot: PopulationDifferentiationSnapshot = { accepted: null, busy: false, phase: '', error: null, notice: null };
  constructor(private readonly factory: () => PopulationDifferentiationWorker, private readonly readTimeoutMs = 30000) {
    if (!Number.isSafeInteger(readTimeoutMs) || readTimeoutMs < 1 || readTimeoutMs > 30000) throw new Error('Read timeout must be 1–30000 milliseconds.');
  }
  getSnapshot = (): PopulationDifferentiationSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(update: Partial<PopulationDifferentiationSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...update }; for (const listener of this.listeners) listener();
  }
  activate = (): void => { this.active = true; };
  deactivate = (): void => { this.active = false; this.cancel(); };
  cancel = (): void => {
    const previous = this.owner; this.owner = null; previous?.abort();
    this.publish({ busy: false, phase: '', ...(previous ? { notice: 'Population comparison cancelled; the last accepted experiment was preserved.' } : {}) });
  };
  run = async (input: PopulationDifferentiationRequest | ((signal: AbortSignal) => Promise<PopulationDifferentiationRequest>)): Promise<boolean> => {
    if (!this.active) return false;
    let captured: typeof input;
    try { captured = typeof input === 'function' ? input : structuredClone(input); }
    catch (cause) { this.cancel(); this.publish({ error: cause instanceof Error ? cause.message : String(cause) }); return false; }
    this.cancel(); const owner = new AbortController(); this.owner = owner;
    const current = () => this.active && this.owner === owner && !owner.signal.aborted;
    try {
      const pending = typeof captured === 'function' ? Promise.resolve().then(() => {
        if (!current()) throw cancelled(); return captured(owner.signal);
      }) : Promise.resolve(captured);
      const reading = abortable(pending.then(value => structuredClone(value)), owner.signal, this.readTimeoutMs);
      this.publish({ busy: true, phase: 'Reading exact local alignment and population assignments', error: null, notice: null });
      const request = await reading; if (!current()) return false;
      const value = await new Promise<PopulationDifferentiationWork>((resolve, reject) => {
        const worker = this.factory(); let settled = false, validating = false;
        const finish = (result?: PopulationDifferentiationWork, error?: Error) => {
          if (settled) return; settled = true; clearTimeout(timer); owner.signal.removeEventListener('abort', stop);
          worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null;
          try { worker.terminate(); } catch { /* Preserve settled work if provider cleanup fails. */ }
          if (error) reject(error); else resolve(result!);
        };
        const stop = () => finish(undefined, cancelled());
        const timer = setTimeout(() => finish(undefined, new Error('Population worker timed out. Select a shorter original interval.')), 120000);
        owner.signal.addEventListener('abort', stop, { once: true });
        worker.onmessage = event => {
          if (settled || validating || !current()) return;
          const message = event.data;
          if (message?.kind === 'progress' && typeof message.phase === 'string') this.publish({ phase: message.phase });
          else if (message?.kind === 'result') {
            validating = true;
            void checkedWork(message.value, request).then(result => { if (current()) finish(result); else stop(); },
              cause => finish(undefined, cause instanceof Error ? cause : new Error(String(cause))));
          } else if (message?.kind === 'error' && typeof message.message === 'string') finish(undefined, new Error(message.message));
          else finish(undefined, new Error('Unexpected population worker response.'));
        };
        worker.onerror = () => finish(undefined, new Error('Population worker failed; retry the local comparison.'));
        worker.onmessageerror = () => finish(undefined, new Error('Population worker response could not be read.'));
        try { if (owner.signal.aborted) stop(); else worker.postMessage(request); }
        catch (cause) { finish(undefined, cause instanceof Error ? cause : new Error(String(cause))); }
      });
      if (!current()) return false;
      this.publish({ accepted: value, notice: value.verified ? 'Fresh population comparison matches the complete saved experiment. Verified replay.'
        : 'Population comparison calculated. Review the explicit assignments, retained columns and Hudson F_ST availability.' });
      return true;
    } catch (cause) { if (current()) this.publish({ error: cause instanceof Error ? cause.message : String(cause) }); return false; }
    finally { if (current()) { this.owner = null; owner.abort(); this.publish({ busy: false, phase: '' }); } }
  };
}
