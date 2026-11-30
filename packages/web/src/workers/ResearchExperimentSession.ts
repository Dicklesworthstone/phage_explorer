/** Standalone saved experiments retain their original bytes until explicit replay.
 * The owned worker executes shared methods; this host checks the complete reply
 * against the captured file without running numerical methods on the UI thread.
 */
import { parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../../../core/src/analysis-result';
import { readLocalTextFile } from '../utils/fileSystem';
import type { ResearchWorkerRequest, ResearchWorkerResult } from './research-workflow.worker';

export const RESEARCH_EXPERIMENT_LIMIT = 10 * 1024 * 1024;
export type ResearchExperimentFormat = 'json' | 'tsv' | 'fasta';
type ExperimentRequest = Extract<ResearchWorkerRequest, { type: 'experiment-inspect' | 'experiment-replay' }>;
type ExperimentReply = Extract<ResearchWorkerResult, { type: 'experiment-inspected' | 'experiment-replayed' }>;
export interface ResearchExperimentWorker {
  postMessage(request: ExperimentRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<{ type: 'result'; result: ResearchWorkerResult } | { type: 'error'; message: string }>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
}
export interface ResearchExperimentDocument {
  name: string;
  content: string;
  inputSha256: string;
  record: AnalysisRecord;
  verified: { record: AnalysisRecord; json: string; formats: ResearchExperimentFormat[] } | null;
}
export interface ResearchExperimentSnapshot {
  document: ResearchExperimentDocument | null;
  busy: boolean;
  phase: string | null;
  error: string | null;
  notice: string | null;
}
const cancelled = () => new DOMException('Standalone experiment operation cancelled.', 'AbortError');
function boundedText(content: unknown): string {
  if (typeof content !== 'string' || !content.length || content.length > RESEARCH_EXPERIMENT_LIMIT
    || new TextEncoder().encode(content).length > RESEARCH_EXPERIMENT_LIMIT) {
    throw new Error('Choose a nonempty standalone experiment within the 10 MiB limit.');
  }
  return content;
}
async function contentDigest(content: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}
function abortable<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(cancelled());
    signal.addEventListener('abort', stop, { once: true });
    pending.then(value => { signal.removeEventListener('abort', stop); resolve(value); },
      cause => { signal.removeEventListener('abort', stop); reject(cause); });
    if (signal.aborted) stop();
  });
}

/** Hashes identify the source, while complete canonical equality binds every
 * output, evidence label, coverage value, assumption, reference and input.
 */
async function validateReply(result: ResearchWorkerResult, request: ExperimentRequest): Promise<ExperimentReply> {
  const expectedType = request.type === 'experiment-inspect' ? 'experiment-inspected' : 'experiment-replayed';
  if (!result || result.type !== expectedType
    || result.type !== 'experiment-inspected' && result.type !== 'experiment-replayed') {
    throw new Error('Standalone experiment worker returned an unexpected response.');
  }
  const content = boundedText(request.content);
  if (result.inputSha256 !== await contentDigest(content)) throw new Error('Experiment reply belongs to different original input bytes.');
  const expected = await parseAnalysisRecord(content.replace(/^\uFEFF/, ''));
  const returned = await parseAnalysisRecord(serializeAnalysisRecord(result.record));
  if (serializeAnalysisRecord(expected) !== serializeAnalysisRecord(returned)) {
    throw new Error('Experiment reply differs from the complete captured record.');
  }
  if (request.type === 'experiment-replay' && result.type === 'experiment-replayed') {
    if (!Array.isArray(result.formats) || result.formats.length < 1 || result.formats.length > 3
      || !result.formats.includes('json') || new Set(result.formats).size !== result.formats.length
      || result.formats.some(format => !['json', 'tsv', 'fasta'].includes(format))) {
      throw new Error('Experiment worker returned unsupported export capabilities.');
    }
    if (request.format === 'none') {
      if (result.exportText !== null) throw new Error('Experiment inspection returned an unexpected export.');
    } else {
      boundedText(result.exportText);
      if (!result.formats.includes(request.format)) throw new Error('Experiment worker returned an unsupported export format.');
      if (request.format === 'json' && result.exportText !== serializeAnalysisRecord(returned)) {
        throw new Error('Verified JSON differs from the complete replayed record.');
      }
    }
  }
  return { ...result, record: returned };
}

export class ResearchExperimentSession {
  private active = false;
  private operation: AbortController | null = null;
  private snapshot: ResearchExperimentSnapshot = { document: null, busy: false, phase: null, error: null, notice: null };
  private readonly listeners = new Set<() => void>();
  constructor(
    private readonly factory: () => ResearchExperimentWorker = () => new Worker(new URL('./research-workflow.worker.ts', import.meta.url), { type: 'module' }),
    private readonly timeoutMs = 300000,
  ) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('Experiment timeout must be a positive integer.');
  }
  getSnapshot = (): ResearchExperimentSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  activate = (): void => { this.active = true; };
  deactivate = (): void => { this.active = false; this.cancel(); };
  private publish(update: Partial<ResearchExperimentSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...update };
    for (const listener of this.listeners) listener();
  }
  cancel = (): void => {
    const prior = this.operation; this.operation = null; prior?.abort();
    this.publish({ busy: false, phase: null, ...(prior ? { notice: 'Cancelled. The original experiment and any verified output are unchanged.' } : {}) });
  };
  private async operate<T>(phase: string, task: (signal: AbortSignal) => Promise<{
    value: T; update: Partial<ResearchExperimentSnapshot>;
  }>, externalSignal?: AbortSignal): Promise<T | null> {
    if (!this.active || externalSignal?.aborted) return null;
    this.cancel();
    const owner = new AbortController(); this.operation = owner;
    const owns = () => this.active && this.operation === owner;
    const stop = () => owner.abort();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; owner.abort(); }, this.timeoutMs);
    externalSignal?.addEventListener('abort', stop, { once: true });
    this.publish({ busy: true, phase, error: null, notice: null });
    try {
      const result = await abortable(Promise.resolve().then(() => {
        if (owner.signal.aborted) throw cancelled();
        return task(owner.signal);
      }), owner.signal);
      if (!owns() || owner.signal.aborted) return null;
      this.publish(result.update);
      return result.value;
    } catch (cause) {
      if (owns()) this.publish(timedOut
        ? { error: 'Standalone experiment operation timed out. The original experiment and any verified output are unchanged.' }
        : owner.signal.aborted ? { notice: 'Cancelled. The original experiment and any verified output are unchanged.' }
        : { error: cause instanceof Error ? cause.message : 'Standalone experiment operation failed.' });
      return null;
    } finally {
      clearTimeout(timer); externalSignal?.removeEventListener('abort', stop);
      if (owns()) { this.operation = null; this.publish({ busy: false, phase: null }); }
    }
  }
  private async request(request: ExperimentRequest, signal: AbortSignal): Promise<ExperimentReply> {
    boundedText(request.content);
    const reply = await new Promise<ResearchWorkerResult>((resolve, reject) => {
      if (signal.aborted) { reject(cancelled()); return; }
      const worker = this.factory(); let settled = false;
      const finish = (result?: ResearchWorkerResult, error?: Error) => {
        if (settled) return; settled = true;
        signal.removeEventListener('abort', stop);
        worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null;
        try { worker.terminate(); } catch { /* Preserve the owned computation outcome. */ }
        if (error) reject(error); else resolve(result!);
      };
      const stop = () => finish(undefined, cancelled());
      signal.addEventListener('abort', stop, { once: true });
      worker.onmessage = event => {
        if (settled || signal.aborted) return;
        try {
          if (event.data?.type === 'error' && typeof event.data.message === 'string') finish(undefined, new Error(event.data.message));
          else if (event.data?.type === 'result') finish(structuredClone(event.data.result));
          else finish(undefined, new Error('Standalone experiment worker returned unreadable data.'));
        } catch (cause) { finish(undefined, cause instanceof Error ? cause : new Error(String(cause))); }
      };
      worker.onerror = event => { event.preventDefault(); finish(undefined, new Error('Standalone experiment worker failed. Try verification again.')); };
      worker.onmessageerror = () => finish(undefined, new Error('Standalone experiment worker response could not be decoded.'));
      try { if (signal.aborted) stop(); else worker.postMessage(request); }
      catch (cause) { finish(undefined, cause instanceof Error ? cause : new Error(String(cause))); }
    });
    return abortable(validateReply(reply, request), signal);
  }
  private async open(content: string | ((signal: AbortSignal) => Promise<string>), name: string, signal?: AbortSignal): Promise<boolean> {
    return await this.operate('Checking the original experiment and its captured inputs', async reading => {
      const text = boundedText(typeof content === 'function' ? await content(reading) : content);
      if (reading.aborted) throw cancelled();
      const result = await this.request({ type: 'experiment-inspect', content: text }, reading);
      if (result.type !== 'experiment-inspected') throw new Error('Expected an experiment inspection.');
      return { value: true, update: { document: { name: name.trim().slice(0, 200) || 'Standalone experiment',
        content: text, inputSha256: result.inputSha256, record: result.record, verified: null },
        notice: 'Original experiment loaded for inspection. Integrity checked; numerical results have not been recomputed.' } };
    }, signal) ?? false;
  }
  openText = (content: string, name = 'Standalone experiment', signal?: AbortSignal): Promise<boolean> => this.open(content, name, signal);
  openFile = (file: Pick<File, 'name' | 'size' | 'arrayBuffer'>): Promise<boolean> =>
    this.open(signal => readLocalTextFile(file, RESEARCH_EXPERIMENT_LIMIT, signal, true), file.name);
  verify = async (): Promise<boolean> => {
    const document = this.snapshot.document;
    return await this.operate('Recomputing the saved method from its exact captured inputs', async signal => {
      if (!document) throw new Error('Open a standalone experiment before verifying it.');
      const result = await this.request({ type: 'experiment-replay', content: document.content, format: 'json' }, signal);
      if (result.type !== 'experiment-replayed' || typeof result.exportText !== 'string') throw new Error('Expected complete verified experiment output.');
      return { value: true, update: { document: { ...document, verified: { record: result.record, json: result.exportText, formats: result.formats } },
        notice: 'Fresh numerical replay verified the complete experiment. The original file is retained. Replay verifies reproducibility, not biological calibration or source authenticity.' } };
    }) ?? false;
  };
  export = async (format: 'original' | ResearchExperimentFormat): Promise<string | null> => {
    const document = this.snapshot.document;
    return this.operate('Preparing experiment ' + (format === 'original' ? 'original JSON' : format.toUpperCase()), async signal => {
      if (!document) throw new Error('Open a standalone experiment before exporting.');
      if (format === 'original') return { value: document.content, update: { notice: 'Prepared the exact original JSON, including its whitespace and byte-order mark when present.' } };
      if (!document.verified) throw new Error('Explicitly verify the standalone experiment before exporting verified output.');
      if (!document.verified.formats.includes(format)) throw new Error('This method does not support the requested export format.');
      if (format === 'json') return { value: document.verified.json, update: { notice: 'Prepared the complete verified experiment JSON.' } };
      const result = await this.request({ type: 'experiment-replay', content: document.content, format }, signal);
      if (result.type !== 'experiment-replayed' || typeof result.exportText !== 'string') throw new Error('Expected a complete verified experiment export.');
      return { value: result.exportText, update: { notice: 'Recomputed the saved experiment and prepared its verified ' + format.toUpperCase() + ' export.' } };
    });
  };
}
