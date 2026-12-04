/** Owned, interruptible computation from captured complete genomic sources. */
import { analysisJson, parseAnalysisRecord, serializeAnalysisRecord } from '../../../core/src/analysis-result';
import type { PhageFull } from '../../../core/src/types';
import {
  COMPOSITION_ISLAND_METHOD, createCompositionIslandExperiment, replayCompositionIslandExperiment,
  parseCompositionIslandInput, validateCompositionIslandInput, resolveHGTOptions,
  compositionIslandResultFromRecord, type CompositionIslandExperiment, type CompositionIslandInput, type HGTOptions,
} from '../../../comparison/src';
import { readRepositoryMosaicDataset, type MosaicRepository } from './MosaicSession';

export type CompositionIslandRequest =
  | { kind: 'analyze'; input: CompositionIslandInput; options: HGTOptions }
  | { kind: 'import'; content: string; options: HGTOptions }
  | { kind: 'replay'; content: string };
export type CompositionIslandMessage =
  | { kind: 'progress'; phase: string }
  | { kind: 'result'; recordJson: string; requestSha256: string }
  | { kind: 'error'; message: string };
const json = (value: unknown) => JSON.stringify(analysisJson(value));
const cancelled = () => new DOMException('Composition-island operation cancelled.', 'AbortError');
async function requestDigest(request: CompositionIslandRequest): Promise<string> {
  const result = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json(request)));
  return Array.from(new Uint8Array(result), byte => byte.toString(16).padStart(2, '0')).join('');
}
function bounded(content: string): string {
  if (typeof content !== 'string' || !content.length || content.length > 10 * 1024 * 1024
    || new TextEncoder().encode(content).length > 10 * 1024 * 1024) throw new Error('Choose nonempty composition input or experiment JSON within 10 MiB.');
  return content;
}
export async function executeCompositionIslandRequest(request: CompositionIslandRequest): Promise<Extract<CompositionIslandMessage, { kind: 'result' }>> {
  const captured = structuredClone(request);
  let experiment: CompositionIslandExperiment;
  if (captured.kind === 'analyze') experiment = await createCompositionIslandExperiment(captured.input, captured.options);
  else if (captured.kind === 'import') experiment = await createCompositionIslandExperiment(parseCompositionIslandInput(bounded(captured.content)), captured.options);
  else if (captured.kind === 'replay') experiment = await replayCompositionIslandExperiment(bounded(captured.content));
  else throw new Error('Unsupported composition-island operation.');
  return { kind: 'result', recordJson: serializeAnalysisRecord(experiment.record), requestSha256: await requestDigest(captured) };
}

/** Capture annotations before reads. Repository object ownership is enforced by
 * the session; shared numeric catalogue IDs alone never identify a selection.
 */
export async function readRepositoryCompositionInput(repository: MosaicRepository, phage: PhageFull,
  signal: AbortSignal): Promise<CompositionIslandInput> {
  signal.throwIfAborted();
  const genes = structuredClone(phage.genes);
  const dataset = await readRepositoryMosaicDataset(repository, phage, signal);
  signal.throwIfAborted();
  if (phage.genomeLength !== null && phage.genomeLength !== dataset.query.sequence.length) throw new Error('Selected annotations and complete query length differ. Reload the genome.');
  if (phage.localGenome) {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(dataset.query.sequence.toUpperCase()));
    signal.throwIfAborted();
    if (Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('') !== phage.localGenome.sequenceSha256) {
      throw new Error('The private genome fingerprint does not match its accepted query.');
    }
  }
  return validateCompositionIslandInput({ format: 'phage-explorer-composition-islands', version: 1, dataset, genes });
}

/** Validate the complete source-bound worker reply without repeating its
 * numerical scan on the rendering thread. Uploaded experiments are recomputed
 * by the owned worker before this boundary accepts their canonical record.
 */
async function acceptReply(reply: Extract<CompositionIslandMessage, { kind: 'result' }>, request: CompositionIslandRequest): Promise<CompositionIslandExperiment> {
  if (reply.requestSha256 !== await requestDigest(request)) throw new Error('Composition-island reply belongs to different inputs or settings.');
  const record = await parseAnalysisRecord(bounded(reply.recordJson), { methodId: COMPOSITION_ISLAND_METHOD.id, methodVersion: COMPOSITION_ISLAND_METHOD.version });
  if (json(record.method) !== json(COMPOSITION_ISLAND_METHOD) || record.inputs.length !== 1 || record.inputs[0].id !== 'composition-input') {
    throw new Error('Composition-island reply has an incompatible method or source.');
  }
  const input = validateCompositionIslandInput(record.inputs[0].data), options = resolveHGTOptions(record.parameters);
  if (request.kind === 'replay') {
    const original = await parseAnalysisRecord(request.content.replace(/^\uFEFF/, ''));
    if (serializeAnalysisRecord(original) !== serializeAnalysisRecord(record)) throw new Error('Replayed evidence differs from the complete captured record.');
  } else {
    const expected = request.kind === 'analyze' ? validateCompositionIslandInput(request.input) : parseCompositionIslandInput(request.content);
    if (json(expected) !== json(input) || json(resolveHGTOptions(request.options)) !== json(options)) throw new Error('Composition-island reply changed captured sources or settings.');
  }
  const result = compositionIslandResultFromRecord(record);
  return { input, options, result, record };
}
export interface CompositionIslandWorker {
  postMessage(request: CompositionIslandRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<CompositionIslandMessage>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
}
export interface CompositionIslandSnapshot {
  scope: object | null; accepted: CompositionIslandExperiment | null; busy: boolean;
  verified: boolean; phase: string; error: string | null;
}
function abortable<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(cancelled());
    signal.addEventListener('abort', abort, { once: true });
    pending.then(value => { signal.removeEventListener('abort', abort); resolve(value); }, cause => { signal.removeEventListener('abort', abort); reject(cause); });
    if (signal.aborted) abort();
  });
}
export class CompositionIslandSession {
  private active = false;
  private scope: object | null = null;
  private operation: AbortController | null = null;
  private readonly listeners = new Set<() => void>();
  private snapshot: CompositionIslandSnapshot = { scope: null, accepted: null, busy: false, verified: false, phase: '', error: null };
  constructor(private readonly factory: () => CompositionIslandWorker = () => new Worker(new URL('./composition-island.worker.ts', import.meta.url), { type: 'module' })) {}
  getSnapshot = (): CompositionIslandSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(update: Partial<CompositionIslandSnapshot>) { this.snapshot = { ...this.snapshot, ...update }; for (const listener of this.listeners) listener(); }
  activate = () => { this.active = true; };
  deactivate = () => { this.active = false; this.cancel(); };
  setScope = (scope: object) => {
    if (scope === this.scope) return;
    this.scope = scope; this.cancel(); this.publish({ scope, accepted: null, verified: false, phase: '', error: null });
  };
  cancel = () => {
    const previous = this.operation; this.operation = null; previous?.abort();
    this.publish({ busy: false, phase: previous ? 'Cancelled. No partial result was accepted.' : '' });
  };
  run = async (scope: object, input: CompositionIslandRequest | ((signal: AbortSignal) => Promise<CompositionIslandRequest>)): Promise<boolean> => {
    if (!this.active || scope !== this.scope) return false;
    this.cancel(); const owner = new AbortController(); this.operation = owner;
    const current = () => this.active && this.scope === scope && this.operation === owner && !owner.signal.aborted;
    const timer = setTimeout(() => owner.abort(), 300000);
    try {
      const captured = typeof input === 'function' ? input : structuredClone(input);
      this.publish({ busy: true, error: null, phase: 'Reading complete sequence, annotations and explicit reference coverage' });
      const request = await abortable(typeof captured === 'function' ? captured(owner.signal).then(value => structuredClone(value)) : Promise.resolve(captured), owner.signal);
      if (!current()) return false;
      const reply = await new Promise<Extract<CompositionIslandMessage, { kind: 'result' }>>((resolve, reject) => {
        const worker = this.factory(); let done = false;
        const finish = (value?: Extract<CompositionIslandMessage, { kind: 'result' }>, error?: Error) => {
          if (done) return; done = true; owner.signal.removeEventListener('abort', abort);
          worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null;
          try { worker.terminate(); } catch { /* A failed cleanup must not strand a request. */ }
          if (error) reject(error); else resolve(value!);
        };
        const abort = () => finish(undefined, cancelled()); owner.signal.addEventListener('abort', abort, { once: true });
        worker.onmessage = event => {
          if (done || !current()) return;
          const value = event.data;
          if (value?.kind === 'progress' && typeof value.phase === 'string') this.publish({ phase: value.phase });
          else if (value?.kind === 'result' && typeof value.recordJson === 'string' && typeof value.requestSha256 === 'string') finish(value);
          else finish(undefined, new Error(value?.kind === 'error' ? value.message : 'Unexpected composition-island worker response.'));
        };
        worker.onerror = () => finish(undefined, new Error('Composition-island worker failed. Retry the captured input.'));
        worker.onmessageerror = () => finish(undefined, new Error('Composition-island worker reply could not be decoded.'));
        try { if (owner.signal.aborted) abort(); else worker.postMessage(request); }
        catch (cause) { finish(undefined, cause instanceof Error ? cause : new Error(String(cause))); }
      });
      const accepted = await abortable(acceptReply(reply, request), owner.signal);
      if (!current()) return false;
      this.publish({ accepted, verified: request.kind === 'replay', phase: request.kind === 'replay' ? 'Replay verified by fresh calculation of the complete captured experiment.' : 'Complete. Inspect windows, source ranges and candidate evidence.' });
      return true;
    } catch (cause) {
      if (this.active && this.scope === scope && this.operation === owner) this.publish({ error: owner.signal.aborted ? 'Composition-island operation timed out. No partial result was accepted.' : cause instanceof Error ? cause.message : String(cause), phase: '' });
      return false;
    } finally {
      clearTimeout(timer);
      if (this.operation === owner) { this.operation = null; this.publish({ busy: false }); }
    }
  };
}
