/** One source-bound binding experiment, computed in an owned disposable worker. */
import { analysisJson, parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../../../core/src/analysis-result';
import { BINDING_LIMITS, EQUILIBRIUM_BINDING_METHOD, bindingMethod, createBindingRecord, exportBindingTsv, parseBindingCSV,
  parseBindingInput, replayBindingRecord, type BindingInput } from '../../../core/src/analysis/equilibrium-binding';
import { readLocalTextFile } from '../utils/fileSystem';

export const BINDING_RECORD_LIMIT = 10 * 1024 * 1024;
export type BindingRequest = { type: 'fit' | 'replay'; content: string };
export type BindingResponse = { type: 'result'; record: AnalysisRecord } | { type: 'error'; message: string };
export type BindingWorker = Pick<Worker, 'onmessage' | 'onerror' | 'onmessageerror' | 'postMessage' | 'terminate'>;
export interface AcceptedBinding {
  input: BindingInput; inputText: string; record: AnalysisRecord; json: string; tsv: string; verifiedReplay: boolean;
}
export interface BindingSnapshot { busy: boolean; phase: string; error: string | null; accepted: AcceptedBinding | null }
const canonical = (value: unknown) => JSON.stringify(analysisJson(value));
const cancelled = () => new DOMException('Binding operation cancelled.', 'AbortError');
function check(signal: AbortSignal): void { if (signal.aborted) throw cancelled(); }
function abortable<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(cancelled());
    signal.addEventListener('abort', stop, { once: true });
    pending.then(value => { signal.removeEventListener('abort', stop); resolve(value); },
      cause => { signal.removeEventListener('abort', stop); reject(cause); });
    if (signal.aborted) stop();
  });
}
export function validateBindingRequest(value: unknown): asserts value is BindingRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid binding request.');
  const request = value as Record<string, unknown>;
  if (Object.keys(request).sort().join('|') !== 'content|type' || !['fit', 'replay'].includes(String(request.type))
    || typeof request.content !== 'string') throw new Error('Provide only a binding fit/replay operation and complete input JSON.');
  const limit = request.type === 'fit' ? BINDING_LIMITS.bytes : BINDING_RECORD_LIMIT;
  if (!request.content.length || request.content.length > limit || new TextEncoder().encode(request.content).length > limit) {
    throw new Error('Binding ' + (request.type === 'fit' ? 'input exceeds 1 MB.' : 'evidence exceeds 10 MiB.'));
  }
}
/** Imported records are numerically recomputed in this endpoint, never accepted from their hash alone. */
export async function executeBindingRequest(request: BindingRequest): Promise<AnalysisRecord> {
  validateBindingRequest(request);
  return request.type === 'fit' ? createBindingRecord(request.content) : replayBindingRecord(request.content.replace(/^\uFEFF/, ''));
}
export function readBindingFile(file: Pick<File, 'size' | 'arrayBuffer'>, limit: number, signal: AbortSignal): Promise<string> {
  return readLocalTextFile(file, limit, signal, true);
}

export class BindingAssaySession {
  private active = false;
  private owner: AbortController | null = null;
  private snapshot: BindingSnapshot = { busy: false, phase: 'No binding experiment accepted.', error: null, accepted: null };
  private listeners = new Set<() => void>();
  constructor(private readonly createWorker: () => BindingWorker, private readonly timeoutMs = 60000) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('Binding timeout must be a positive integer.');
  }
  getSnapshot = (): BindingSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  activate = (): void => { this.active = true; };
  deactivate = (): void => { this.active = false; this.cancel(); };
  private publish(update: Partial<BindingSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...update }; for (const listener of this.listeners) listener();
  }
  cancel = (): void => {
    const prior = this.owner; this.owner = null; prior?.abort();
    if (prior) this.publish({ busy: false, phase: 'Cancelled. The previously accepted binding experiment is unchanged.' });
  };
  private compute(request: BindingRequest, signal: AbortSignal): Promise<AnalysisRecord> {
    return new Promise((resolve, reject) => {
      check(signal);
      const worker = this.createWorker(); let settled = false;
      const finish = (record?: AnalysisRecord, error?: Error) => {
        if (settled) return; settled = true;
        signal.removeEventListener('abort', stop);
        worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null;
        try { worker.terminate(); } catch { /* Teardown cannot prevent settlement. */ }
        if (error) reject(error); else resolve(record!);
      };
      const stop = () => finish(undefined, cancelled());
      signal.addEventListener('abort', stop, { once: true });
      worker.onmessage = (event: MessageEvent<BindingResponse>) => {
        if (settled || signal.aborted) return;
        try {
          const response = event.data;
          if (response?.type === 'result' && response.record) finish(structuredClone(response.record));
          else finish(undefined, new Error(response?.type === 'error' && typeof response.message === 'string'
            ? response.message : 'Unexpected binding worker response.'));
        } catch (cause) { finish(undefined, cause instanceof Error ? cause : new Error(String(cause))); }
      };
      worker.onerror = event => { event.preventDefault(); finish(undefined, new Error('Binding worker failed.')); };
      worker.onmessageerror = () => finish(undefined, new Error('Binding worker response could not be decoded.'));
      try { check(signal); worker.postMessage(request); }
      catch (cause) { finish(undefined, cause instanceof Error ? cause : new Error(String(cause))); }
    });
  }
  run = async (type: BindingRequest['type'], source: string | ((signal: AbortSignal) => Promise<string>)): Promise<boolean> => {
    if (!this.active) return false;
    this.cancel();
    const owner = new AbortController(); this.owner = owner; let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; owner.abort(); }, this.timeoutMs);
    const signal = owner.signal;
    this.publish({ busy: true, error: null, phase: typeof source === 'string' ? 'Checking binding input…' : 'Reading local binding JSON…' });
    try {
      const content = typeof source === 'string' ? source
        : await abortable(Promise.resolve().then(() => { check(signal); return source(signal); }), signal);
      check(signal); const request: BindingRequest = { type, content }; validateBindingRequest(request);
      const saved = type === 'replay' ? await abortable(parseAnalysisRecord(content.replace(/^\uFEFF/, ''), {
        methodId: EQUILIBRIUM_BINDING_METHOD.id,
      }), signal) : null;
      check(signal);
      const method = bindingMethod(saved?.method.version ?? EQUILIBRIUM_BINDING_METHOD.version);
      const inputText = saved ? saved.inputs[0]?.data : content;
      if (typeof inputText !== 'string' || saved && (saved.inputs.length !== 1 || saved.inputs[0].id !== 'experiment')) {
        throw new Error('Binding evidence must embed one complete original experiment.');
      }
      const input = parseBindingInput(inputText);
      this.publish({ phase: type === 'fit' ? 'Fitting finite depletion and profiling Kd in a worker…' : 'Recomputing binding fit and every support boundary…' });
      const response = await this.compute(request, signal); check(signal);
      const json = serializeAnalysisRecord(response), record = await abortable(parseAnalysisRecord(json), signal); check(signal);
      const demo = input.provenance.kind === 'synthetic';
      // No second numerical fit on the UI thread. Bind the trusted worker result
      // to exact captured input bytes, observation rows, model and evidence kind.
      if (canonical(record.method) !== canonical(method) || record.inputs.length !== 1
        || record.inputs[0].id !== 'experiment' || record.inputs[0].data !== inputText || record.inputs[0].accession !== null
        || record.inputs[0].source !== (demo ? 'demo' : 'local') || canonical(record.parameters) !== canonical(input.options)
        || record.seed !== null || Object.keys(record.fields).sort().join('|') !== 'fit|measurements'
        || record.fields.fit.kind !== (demo ? 'demo' : 'fitted-estimate')
        || record.fields.measurements.kind !== (demo ? 'demo' : 'observation')
        || canonical(record.fields.measurements.value) !== canonical(parseBindingCSV(input.csv))
        || saved && serializeAnalysisRecord(saved) !== json) throw new Error('Binding worker evidence differs from the captured experiment or saved record.');
      const accepted = { input, inputText, record, json, tsv: exportBindingTsv(record), verifiedReplay: type === 'replay' };
      check(signal); if (!this.active || this.owner !== owner) return false;
      this.owner = null;
      this.publish({ busy: false, accepted, error: null, phase: type === 'replay'
        ? 'Saved binding evidence verified by fresh numerical replay.' : 'Binding fit accepted. Inspect the likelihood support and model assumptions.' });
      return true;
    } catch (cause) {
      if (this.active && this.owner === owner) {
        this.owner = null;
        this.publish({ busy: false, error: timedOut ? 'Binding operation timed out. The previous result is unchanged.'
          : cause instanceof Error ? cause.message : 'Binding operation failed.', phase: 'Operation failed. The previous binding result is unchanged.' });
      }
      return false;
    } finally { clearTimeout(timer); }
  };
}

export interface BindingDraft {
  title: string; kind: 'user-supplied' | 'synthetic'; source: string; reference: string; license: string;
  ligandId: string; ligandAccession: string; ligandConstruct: string;
  receptorId: string; receptorAccession: string; receptorConstruct: string; receptorTotalNm: string;
  temperatureC: string; pH: string; buffer: string; signalUnits: string; sigmaSource: string; description: string;
  equilibrium: boolean; csv: string; kdMinNm: string; kdMaxNm: string; gridPoints: string; support: string;
}
export function bindingDraftFor(input: BindingInput): BindingDraft {
  return { title: input.title, ...input.provenance, reference: input.provenance.reference ?? '',
    ligandId: input.ligand.id, ligandAccession: input.ligand.accession ?? '', ligandConstruct: input.ligand.construct,
    receptorId: input.receptor.id, receptorAccession: input.receptor.accession ?? '', receptorConstruct: input.receptor.construct,
    receptorTotalNm: String(input.receptorTotalNm), ...input.conditions, temperatureC: String(input.conditions.temperatureC),
    pH: input.conditions.pH === null ? '' : String(input.conditions.pH), equilibrium: true, csv: input.csv,
    kdMinNm: String(input.options.kdMinNm), kdMaxNm: String(input.options.kdMaxNm), gridPoints: String(input.options.gridPoints),
    support: String(input.options.supportDeltaChiSquare) };
}
export function bindingDraftContent(draft: BindingDraft): string {
  if (!draft.equilibrium) throw new Error('Declare that these measurements describe equilibrium soluble 1:1 binding with a fixed active receptor concentration and an increasing occupancy signal.');
  const numeric = (raw: string, label: string): number => {
    if (!raw.trim() || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw.trim()) || !Number.isFinite(Number(raw))) {
      throw new Error('Provide an explicit finite ' + label + '.');
    }
    return Number(raw);
  };
  const input: BindingInput = { format: 'phage-explorer-binding-input', version: 1, measurement: 'equilibrium-binding-signal',
    concentrationUnits: 'nM', stoichiometry: '1:1', signalModel: 'baseline-plus-receptor-occupancy', equilibriumDeclared: true,
    title: draft.title, provenance: { kind: draft.kind, source: draft.source, reference: draft.reference.trim() || null, license: draft.license },
    ligand: { id: draft.ligandId, accession: draft.ligandAccession.trim() || null, construct: draft.ligandConstruct },
    receptor: { id: draft.receptorId, accession: draft.receptorAccession.trim() || null, construct: draft.receptorConstruct },
    receptorTotalNm: numeric(draft.receptorTotalNm, 'total receptor concentration in nM'),
    conditions: { temperatureC: numeric(draft.temperatureC, 'temperature in Celsius'), pH: draft.pH.trim() ? numeric(draft.pH, 'pH') : null,
      buffer: draft.buffer, signalUnits: draft.signalUnits, sigmaSource: draft.sigmaSource, description: draft.description }, csv: draft.csv,
    options: { kdMinNm: numeric(draft.kdMinNm, 'lower Kd bound'), kdMaxNm: numeric(draft.kdMaxNm, 'upper Kd bound'),
      gridPoints: numeric(draft.gridPoints, 'grid point count'), supportDeltaChiSquare: numeric(draft.support, 'likelihood support cutoff') } };
  const content = JSON.stringify(input, null, 2); parseBindingInput(content); return content;
}
