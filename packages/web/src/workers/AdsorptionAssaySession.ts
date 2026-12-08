/** Exact-source controlled adsorption computed in one owned disposable worker. */
import { analysisJson, parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../../../core/src/analysis-result';
import { ADSORPTION_LIMITS, ADSORPTION_METHOD, adsorptionMethod, adsorptionMeasurements, createAdsorptionRecord, exportAdsorptionTsv,
  parseAdsorptionInput, replayAdsorptionRecord, type AdsorptionInput } from '../../../core/src/analysis/adsorption-assay';
import { readLocalTextFile } from '../utils/fileSystem';

export const ADSORPTION_RECORD_LIMIT = 10 * 1024 * 1024;
export type AdsorptionRequest = { type: 'fit' | 'replay'; content: string };
export type AdsorptionResponse = { type: 'result'; record: AnalysisRecord } | { type: 'error'; message: string };
export type AdsorptionWorker = Pick<Worker, 'onmessage' | 'onerror' | 'onmessageerror' | 'postMessage' | 'terminate'>;
export interface AcceptedAdsorption {
  input: AdsorptionInput; inputText: string; record: AnalysisRecord; json: string; tsv: string; verifiedReplay: boolean;
}
export interface AdsorptionSnapshot { busy: boolean; phase: string; error: string | null; accepted: AcceptedAdsorption | null }
const canonical = (value: unknown) => JSON.stringify(analysisJson(value));
const cancelled = () => new DOMException('Adsorption operation cancelled.', 'AbortError');
function check(signal: AbortSignal): void { if (signal.aborted) throw cancelled(); }
function abortable<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(cancelled()); signal.addEventListener('abort', stop, { once: true });
    pending.then(value => { signal.removeEventListener('abort', stop); resolve(value); },
      cause => { signal.removeEventListener('abort', stop); reject(cause); });
    if (signal.aborted) stop();
  });
}
export function validateAdsorptionRequest(value: unknown): asserts value is AdsorptionRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid adsorption request.');
  const request = value as Record<string, unknown>;
  if (Object.keys(request).sort().join('|') !== 'content|type' || !['fit', 'replay'].includes(String(request.type))
    || typeof request.content !== 'string') throw new Error('Provide only an adsorption fit/replay operation and complete input JSON.');
  const limit = request.type === 'fit' ? ADSORPTION_LIMITS.bytes : ADSORPTION_RECORD_LIMIT;
  if (!request.content.length || request.content.length > limit || new TextEncoder().encode(request.content).length > limit) throw new Error('Adsorption ' + (request.type === 'fit' ? 'input exceeds 1 MB.' : 'evidence exceeds 10 MiB.'));
}
export async function executeAdsorptionRequest(request: AdsorptionRequest): Promise<AnalysisRecord> {
  validateAdsorptionRequest(request);
  return request.type === 'fit' ? createAdsorptionRecord(request.content) : replayAdsorptionRecord(request.content);
}
export function readAdsorptionFile(file: Pick<File, 'size' | 'arrayBuffer'>, limit: number, signal: AbortSignal): Promise<string> {
  return readLocalTextFile(file, limit, signal, true);
}

export class AdsorptionAssaySession {
  private active = false;
  private owner: AbortController | null = null;
  private snapshot: AdsorptionSnapshot = { busy: false, phase: 'No adsorption experiment accepted.', error: null, accepted: null };
  private listeners = new Set<() => void>();
  constructor(private readonly createWorker: () => AdsorptionWorker, private readonly timeoutMs = 60000) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('Adsorption timeout must be a positive integer.');
  }
  getSnapshot = (): AdsorptionSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  activate = (): void => { this.active = true; };
  deactivate = (): void => { this.active = false; this.cancel(); };
  private publish(update: Partial<AdsorptionSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...update }; for (const listener of this.listeners) listener();
  }
  cancel = (): void => {
    const prior = this.owner; this.owner = null; prior?.abort();
    if (prior) this.publish({ busy: false, phase: 'Cancelled. The previously accepted adsorption experiment is unchanged.' });
  };
  private compute(request: AdsorptionRequest, signal: AbortSignal): Promise<AnalysisRecord> {
    return new Promise((resolve, reject) => {
      check(signal);
      const worker = this.createWorker(); let settled = false;
      const finish = (record?: AnalysisRecord, error?: Error) => {
        if (settled) return; settled = true; signal.removeEventListener('abort', stop);
        worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null;
        try { worker.terminate(); } catch { /* Teardown cannot prevent settlement. */ }
        if (error) reject(error); else resolve(record!);
      };
      const stop = () => finish(undefined, cancelled()); signal.addEventListener('abort', stop, { once: true });
      worker.onmessage = (event: MessageEvent<AdsorptionResponse>) => {
        if (settled || signal.aborted) return;
        try {
          const response = event.data;
          if (response?.type === 'result' && response.record) finish(structuredClone(response.record));
          else finish(undefined, new Error(response?.type === 'error' && typeof response.message === 'string' ? response.message : 'Unexpected adsorption worker response.'));
        } catch (cause) { finish(undefined, cause instanceof Error ? cause : new Error(String(cause))); }
      };
      worker.onerror = event => { event.preventDefault(); finish(undefined, new Error('Adsorption worker failed.')); };
      worker.onmessageerror = () => finish(undefined, new Error('Adsorption worker response could not be decoded.'));
      try { check(signal); worker.postMessage(request); } catch (cause) { finish(undefined, cause instanceof Error ? cause : new Error(String(cause))); }
    });
  }
  run = async (type: AdsorptionRequest['type'], source: string | ((signal: AbortSignal) => Promise<string>)): Promise<boolean> => {
    if (!this.active) return false;
    this.cancel(); const owner = new AbortController(); this.owner = owner; let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; owner.abort(); }, this.timeoutMs), signal = owner.signal;
    this.publish({ busy: true, error: null, phase: typeof source === 'string' ? 'Checking adsorption input…' : 'Reading local adsorption JSON…' });
    try {
      const content = typeof source === 'string' ? source : await abortable(Promise.resolve().then(() => { check(signal); return source(signal); }), signal);
      check(signal); const request: AdsorptionRequest = { type, content }; validateAdsorptionRequest(request);
      const saved = type === 'replay' ? await abortable(parseAnalysisRecord(content.replace(/^\uFEFF/, ''), {
        methodId: ADSORPTION_METHOD.id,
      }), signal) : null;
      check(signal);
      const method = adsorptionMethod(saved?.method.version ?? ADSORPTION_METHOD.version);
      const inputText = saved ? saved.inputs[0]?.data : content;
      if (typeof inputText !== 'string' || saved && (saved.inputs.length !== 1 || saved.inputs[0].id !== 'experiment')) throw new Error('Adsorption evidence must embed one complete original experiment.');
      const input = parseAdsorptionInput(inputText);
      this.publish({ phase: type === 'fit' ? 'Separating adsorption and background loss in a worker…' : 'Recomputing adsorption rates and likelihood support…' });
      const response = await this.compute(request, signal); check(signal);
      const json = serializeAnalysisRecord(response), record = await abortable(parseAnalysisRecord(json), signal); check(signal);
      const demo = input.provenance.kind === 'synthetic';
      // The owned numerical worker is the producer. The UI checks its complete
      // source/measurement binding without duplicating a fit on the main thread.
      if (canonical(record.method) !== canonical(method) || record.inputs.length !== 1
        || record.inputs[0].id !== 'experiment' || record.inputs[0].data !== inputText || record.inputs[0].accession !== null
        || record.inputs[0].source !== (demo ? 'demo' : 'local') || canonical(record.parameters) !== canonical(input.options)
        || record.seed !== null || Object.keys(record.fields).sort().join('|') !== 'fit|measurements'
        || record.fields.fit.kind !== (demo ? 'demo' : 'fitted-estimate') || record.fields.measurements.kind !== (demo ? 'demo' : 'observation')
        || canonical(record.fields.measurements.value) !== canonical(adsorptionMeasurements(input))
        || saved && serializeAnalysisRecord(saved) !== json) throw new Error('Adsorption worker evidence differs from the captured experiment or saved record.');
      const accepted: AcceptedAdsorption = { input, inputText, record, json, tsv: exportAdsorptionTsv(record), verifiedReplay: type === 'replay' };
      check(signal); if (!this.active || this.owner !== owner) return false;
      this.owner = null;
      this.publish({ busy: false, accepted, error: null, phase: type === 'replay' ? 'Saved adsorption evidence verified by fresh numerical replay.' : 'Adsorption fit accepted. Inspect support, residuals and control assumptions.' });
      return true;
    } catch (cause) {
      if (this.active && this.owner === owner) {
        this.owner = null; this.publish({ busy: false, error: timedOut ? 'Adsorption operation timed out. The previous result is unchanged.'
          : cause instanceof Error ? cause.message : 'Adsorption operation failed.', phase: 'Operation failed. The previous adsorption result is unchanged.' });
      }
      return false;
    } finally { clearTimeout(timer); }
  };
}
