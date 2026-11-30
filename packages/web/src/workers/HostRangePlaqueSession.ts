/** Owned local plate-count jobs keep accepted evidence bound to exact inputs. */
import { analysisJson, parseAnalysisRecord, type AnalysisRecord } from '../../../core/src/analysis-result';
import {
  PLAQUE_EOP_METHOD, validatePlaqueEopInput, parsePlaqueEopInput,
  createPlaqueEopExperiment, replayPlaqueEopExperiment, exportPlaqueEopTsv, validatePlaqueEopTsvProjection,
  type PlaqueEopInput,
} from '../../../core/src/analysis/host-range-evidence';

export const HOST_RANGE_PLAQUE_FILE_LIMIT = 10 * 1024 * 1024;
export type HostRangePlaqueRequest =
  | { kind: 'import' | 'replay'; content: string }
  | { kind: 'analyze'; input: PlaqueEopInput };
export interface HostRangePlaqueResult {
  input: PlaqueEopInput;
  result: Awaited<ReturnType<typeof createPlaqueEopExperiment>>['result'] | null;
  record: AnalysisRecord | null;
  tables: { comparisons: string; plates: string } | null;
  verified: boolean;
}
export type HostRangePlaqueMessage =
  | { kind: 'progress'; phase: string }
  | { kind: 'result'; result: HostRangePlaqueResult }
  | { kind: 'error'; message: string };

export function hostRangePlaqueInputText(content: unknown): string {
  if (typeof content !== 'string' || content.length > HOST_RANGE_PLAQUE_FILE_LIMIT
    || new TextEncoder().encode(content).length > HOST_RANGE_PLAQUE_FILE_LIMIT) {
    throw new Error('Plaque EOP input exceeds the 10 MiB file limit.');
  }
  return content.replace(/^\uFEFF/, '');
}
export async function readHostRangePlaqueFile(file: Pick<File, 'size' | 'arrayBuffer'>): Promise<string> {
  if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > HOST_RANGE_PLAQUE_FILE_LIMIT) {
    throw new Error('Plaque EOP input exceeds the 10 MiB file limit.');
  }
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength > HOST_RANGE_PLAQUE_FILE_LIMIT) throw new Error('Plaque EOP input exceeds the 10 MiB file limit.');
  return hostRangePlaqueInputText(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

/** Shared browser/native worker producer. An input import performs no inference. */
export async function executeHostRangePlaqueRequest(request: HostRangePlaqueRequest,
  progress: (phase: string) => void = () => {}): Promise<HostRangePlaqueResult> {
  if (!request || typeof request !== 'object') throw new Error('Unsupported plaque EOP operation.');
  if (request.kind === 'analyze') {
    const input = validatePlaqueEopInput(request.input);
    progress('Estimating matched plaque titers and exact conditional EOP intervals');
    const experiment = await createPlaqueEopExperiment(input);
    progress('Preparing complete comparison and original-plate tables');
    return { ...experiment, tables: {
      comparisons: exportPlaqueEopTsv(experiment.record, 'comparisons'), plates: exportPlaqueEopTsv(experiment.record, 'plates'),
    }, verified: false };
  }
  if (request.kind !== 'import' && request.kind !== 'replay') throw new Error('Unsupported plaque EOP operation.');
  const content = hostRangePlaqueInputText(request.content), value: unknown = JSON.parse(content);
  if (request.kind === 'replay' || value && typeof value === 'object' && 'format' in value && value.format === 'phage-explorer-analysis') {
    progress('Recomputing EOP evidence from the exact saved plates and declared comparisons');
    const experiment = await replayPlaqueEopExperiment(content);
    progress('Preparing complete verified comparison and original-plate tables');
    return { ...experiment, tables: {
      comparisons: exportPlaqueEopTsv(experiment.record, 'comparisons'), plates: exportPlaqueEopTsv(experiment.record, 'plates'),
    }, verified: true };
  }
  progress('Checking plate identity, exposure, source and target/reference comparisons');
  return { input: parsePlaqueEopInput(content), result: null, record: null, tables: null, verified: false };
}

export interface HostRangePlaqueWorker {
  postMessage(request: HostRangePlaqueRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<HostRangePlaqueMessage>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
}
export interface HostRangePlaqueSnapshot {
  accepted: HostRangePlaqueResult | null;
  busy: boolean;
  phase: string | null;
  error: string | null;
  notice: string | null;
}
const cancelled = () => new DOMException('Plaque EOP operation cancelled.', 'AbortError');
const same = (a: unknown, b: unknown) => JSON.stringify(analysisJson(a)) === JSON.stringify(analysisJson(b));
function abortable<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(cancelled());
    signal.addEventListener('abort', abort, { once: true });
    pending.then(value => { signal.removeEventListener('abort', abort); resolve(value); },
      cause => { signal.removeEventListener('abort', abort); reject(cause); });
    if (signal.aborted) abort();
  });
}

/** Bind the transport result to the exact submitted input and complete saved evidence. */
async function validateReply(result: HostRangePlaqueResult, request: HostRangePlaqueRequest): Promise<void> {
  if (!result || typeof result !== 'object' || typeof result.verified !== 'boolean') throw new Error('Invalid plaque EOP worker reply.');
  const input = validatePlaqueEopInput(result.input);
  if (!same(input, result.input)) throw new Error('Plaque EOP worker input is not canonical.');
  if (request.kind === 'analyze' && !same(input, validatePlaqueEopInput(request.input))) {
    throw new Error('Plaque EOP reply changed the submitted plates, source, comparisons or settings.');
  }
  let saved: AnalysisRecord | null = null;
  if (request.kind === 'import' || request.kind === 'replay') {
    const content = hostRangePlaqueInputText(request.content), value = JSON.parse(content);
    if (value?.format === 'phage-explorer-analysis') {
      saved = await parseAnalysisRecord(content, { methodId: PLAQUE_EOP_METHOD.id, methodVersion: PLAQUE_EOP_METHOD.version });
      if (saved.inputs.length !== 1 || !same(saved.inputs[0].data, input)) throw new Error('Plaque EOP reply changed the saved input.');
    } else if (request.kind === 'replay' || !same(parsePlaqueEopInput(content), input)) {
      throw new Error('Plaque EOP reply does not match the imported input.');
    }
  }
  const expectedAnalysis = request.kind === 'analyze' || saved !== null;
  const hasResult = result.result !== null && typeof result.result === 'object' && !Array.isArray(result.result);
  const hasRecord = result.record !== null && typeof result.record === 'object' && !Array.isArray(result.record);
  const hasTables = result.tables !== null && typeof result.tables === 'object' && !Array.isArray(result.tables)
    && Object.keys(result.tables).sort().join(',') === 'comparisons,plates'
    && typeof result.tables.comparisons === 'string' && typeof result.tables.plates === 'string';
  if (result.verified !== (saved !== null) || (expectedAnalysis
    ? !hasResult || !hasRecord || !hasTables : result.result !== null || result.record !== null || result.tables !== null)) {
    throw new Error('Unexpected plaque EOP analysis state.');
  }
  if (result.record) {
    const record = await parseAnalysisRecord(JSON.stringify(result.record), { methodId: PLAQUE_EOP_METHOD.id, methodVersion: PLAQUE_EOP_METHOD.version });
    const demo = input.provenance.kind === 'synthetic', source = record.inputs[0];
    if (!same(record.method, PLAQUE_EOP_METHOD) || !same(record.parameters, input.options) || record.seed !== null
      || record.inputs.length !== 1 || source.id !== 'plaqueAssay' || source.accession !== null
      || source.source !== (demo ? 'demo' : 'local')
      || source.description !== 'Original supplied plaque-count table, explicit matched comparisons, attribution and confidence level.'
      || !same(source.data, input) || !same(record.fields.eop?.value, result.result)
      || record.fields.eop?.kind !== (demo ? 'demo' : 'fitted-estimate')
      || record.fields.plates?.kind !== (demo ? 'demo' : 'observation')
      || !same(record.fields.plates?.value, result.result?.plates)
      || !demo && (record.fields.eop?.kind !== 'fitted-estimate' || record.fields.eop.fit.dataInput !== 'plaqueAssay'
        || record.fields.plates?.kind !== 'observation' || record.fields.plates.sourceInput !== 'plaqueAssay')
      || saved !== null && !same(saved, record)) {
      throw new Error('Plaque EOP evidence differs from its source, method, displayed result or saved identity.');
    }
    for (const section of ['comparisons', 'plates'] as const) {
      const content = result.tables![section];
      if (new TextEncoder().encode(content).length > HOST_RANGE_PLAQUE_FILE_LIMIT) throw new Error('Plaque EOP table exceeds the export byte limit.');
      validatePlaqueEopTsvProjection(record, section, content);
    }
  }
}

export class HostRangePlaqueSession {
  private active = false;
  private operation: AbortController | null = null;
  private snapshot: HostRangePlaqueSnapshot = { accepted: null, busy: false, phase: null, error: null, notice: null };
  private readonly listeners = new Set<() => void>();
  constructor(private readonly factory: () => HostRangePlaqueWorker) {}
  getSnapshot = (): HostRangePlaqueSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  activate = (): void => { this.active = true; };
  deactivate = (): void => { this.active = false; this.cancel(); };
  private publish(update: Partial<HostRangePlaqueSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...update };
    for (const listener of this.listeners) listener();
  }
  cancel = (): void => {
    const prior = this.operation; this.operation = null; prior?.abort();
    this.publish({ busy: false, phase: null, ...(prior ? { notice: 'Cancelled. The accepted plates and result are unchanged.' } : {}) });
  };
  importFile = (file: Pick<File, 'size' | 'arrayBuffer'>): Promise<boolean> =>
    this.run(async () => ({ kind: 'import', content: await readHostRangePlaqueFile(file) }));

  run = async (input: HostRangePlaqueRequest | ((signal: AbortSignal) => Promise<HostRangePlaqueRequest>)): Promise<boolean> => {
    if (!this.active) return false;
    this.cancel();
    const owner = new AbortController(); this.operation = owner;
    const current = () => this.active && this.operation === owner && !owner.signal.aborted;
    this.publish({ busy: true, phase: 'Reading local assay input', error: null, notice: null });
    try {
      const captured = typeof input === 'function' ? input : structuredClone(input);
      const request = await abortable(typeof captured === 'function'
        ? captured(owner.signal).then(value => structuredClone(value)) : Promise.resolve(captured), owner.signal);
      if (!current()) return false;
      const result = await new Promise<HostRangePlaqueResult>((resolve, reject) => {
        const worker = this.factory(); let done = false, validating = false;
        const finish = (value?: HostRangePlaqueResult, error?: Error) => {
          if (done) return; done = true;
          owner.signal.removeEventListener('abort', abort);
          worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null;
          try { worker.terminate(); } catch { /* The job still relinquishes ownership. */ }
          if (error) reject(error); else resolve(value!);
        };
        const abort = () => finish(undefined, cancelled());
        owner.signal.addEventListener('abort', abort, { once: true });
        worker.onmessage = event => {
          if (done || validating || !current()) return;
          const message = event.data;
          if (message?.kind === 'progress' && typeof message.phase === 'string') { this.publish({ phase: message.phase }); return; }
          if (message?.kind === 'error' && typeof message.message === 'string') { finish(undefined, new Error(message.message)); return; }
          if (message?.kind !== 'result') { finish(undefined, new Error('Unsupported plaque EOP worker response.')); return; }
          validating = true;
          void validateReply(message.result, request).then(() => {
            if (!done && current()) finish(message.result);
          }, cause => finish(undefined, cause instanceof Error ? cause : new Error(String(cause))));
        };
        worker.onerror = event => { event.preventDefault(); finish(undefined, new Error('Plaque EOP worker failed: ' + event.message)); };
        worker.onmessageerror = () => finish(undefined, new Error('Plaque EOP worker response could not be decoded.'));
        try { if (owner.signal.aborted) abort(); else worker.postMessage(request); }
        catch (cause) { finish(undefined, cause instanceof Error ? cause : new Error(String(cause))); }
      });
      if (!current()) return false;
      this.publish({ accepted: result, notice: result.verified
        ? 'Verified replay: the supplied plates reproduce the saved EOP evidence and complete identity.'
        : result.result ? 'Analysis complete. Results and exports belong to the accepted plates and declared comparisons.'
        : 'Plate data loaded. Review each target/reference comparison, batch, condition and source before analyzing.' });
      return true;
    } catch (cause) {
      if (current()) this.publish({ error: cause instanceof Error ? cause.message : 'Plaque EOP operation failed.' });
      return false;
    } finally {
      if (current()) { this.operation = null; this.publish({ busy: false, phase: null }); }
    }
  };
}
