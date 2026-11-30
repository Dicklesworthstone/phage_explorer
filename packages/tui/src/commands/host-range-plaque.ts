/** Native quantitative EOP shares the browser's owned worker and source binding. */
import { Worker } from 'node:worker_threads';
import { constants } from 'node:fs';
import { open, lstat } from 'node:fs/promises';
import { stripVTControlCharacters } from 'node:util';
import type { Readable, Writable } from 'node:stream';
import {
  HostRangePlaqueSession, HOST_RANGE_PLAQUE_FILE_LIMIT,
  type HostRangePlaqueWorker, type HostRangePlaqueMessage, type HostRangePlaqueRequest, type HostRangePlaqueResult,
} from '../../../web/src/workers/HostRangePlaqueSession';
import {
  PLAQUE_EOP_LIMITS, parsePlaqueEopInput, type PlaqueEopInput,
} from '../../../core/src/analysis/host-range-evidence';
import { serializeAnalysisRecord } from '../../../core/src/analysis-result';

declare const PHAGE_HOST_RANGE_PLAQUE_WORKER: string | undefined;

export const HOST_RANGE_PLAQUE_HELP = `Quantitative plaque-count host-range EOP (local input; no catalog/network required)

  phage-explorer host-range eop inspect INPUT [--metadata METADATA_JSON] [--output NEW_FILE]
  phage-explorer host-range eop analyze INPUT [--metadata METADATA_JSON]
    [--format json|tsv] [--section comparisons|plates] [--output NEW_FILE]
  phage-explorer host-range eop replay SAVED_ANALYSIS
    [--format json|tsv] [--section comparisons|plates] [--output NEW_FILE]

INPUT is a version-1 phage-explorer-plaque-eop-input JSON document containing
plate CSV, source attribution, explicit target/reference comparisons and options.
With --metadata, INPUT is raw CSV/TSV and METADATA_JSON contains every input
field except csv. Metadata must be a regular file; INPUT may be '-' for stdin.

Columns: plate_id,phage_id,batch_id,condition,host_id,plaque_count,dilution_fraction,volume_ml
Counts must be exact nonnegative integers; dilution is the plated fraction.
TNTC, censored counts and blank counts are not exact observations. Comparisons
match phage, batch and condition; different stocks/conditions are never pooled.
The reference host is explicit. Missing target/reference plates and a zero-count
reference remain unavailable. A zero-count target retains its finite upper bound.
EOP may exceed 1. No arbitrary host-range threshold or cocktail recommendation is applied.

inspect validates a canonical input without inference. analyze computes matched
Poisson titers and conditional ratio intervals using the input confidenceLevel.
replay recomputes exact embedded inputs and rejects changed evidence; metadata
and settings cannot override a saved result. JSON is complete replayable evidence.
TSV uses NA for unavailable values and is not a replayable evidence record;
--section comparisons (default) or plates exports the complete respective table.

JSON goes to stdout unless --output names a NEW file. Existing files are never
overwritten; files are owner-only. --timeout-ms defaults to 300000 (1–3600000).
Ctrl-C cancels before publication. Progress and errors go to stderr.
Count uncertainty is conditional on independent Poisson plates and exact exposure;
it does not represent between-experiment variability, therapeutic efficacy or safety.
`;

export interface HostRangePlaqueCommand {
  operation: 'inspect' | 'analyze' | 'replay';
  input: string;
  metadata?: string;
  output?: string;
  format: 'json' | 'tsv';
  section: 'comparisons' | 'plates';
  timeoutMs: number;
}
function path(value: string): void {
  if (!value.trim() || value.length > 8192 || /[\u0000-\u001f\u007f-\u009f]/.test(value)) {
    throw new Error('Provide a file path without control characters (at most 8192 characters).');
  }
}
export function parseHostRangePlaqueCommand(args: readonly string[]): HostRangePlaqueCommand | null {
  if (!args.length || args.length === 1 && ['--help', '-h', 'help'].includes(args[0])) return null;
  const [operation, input, ...argsOptions] = args;
  if (!['inspect', 'analyze', 'replay'].includes(operation) || !input || input.startsWith('--')) {
    throw new Error('Expected host-range eop inspect|analyze|replay INPUT. See host-range eop --help.');
  }
  path(input);
  const values = new Map<string, string>();
  for (let i = 0; i < argsOptions.length; i += 2) {
    const key = argsOptions[i], value = argsOptions[i + 1];
    if (!['--output', '--metadata', '--format', '--section', '--timeout-ms'].includes(key) || values.has(key)) {
      throw new Error('Unsupported or repeated option: ' + key);
    }
    if (value === undefined || !value.trim() || value.startsWith('--')) throw new Error('Provide a value for ' + key + '.');
    values.set(key, value);
  }
  const metadata = values.get('--metadata');
  if (metadata !== undefined) {
    path(metadata);
    if (metadata === '-' || operation === 'replay') throw new Error('--metadata requires a regular file and is available only for inspect/analyze.');
  }
  const format = values.get('--format') ?? 'json';
  if (format !== 'json' && format !== 'tsv' || format === 'tsv' && operation === 'inspect') {
    throw new Error('--format must be json, or tsv for analyze/replay.');
  }
  const section = values.get('--section') ?? 'comparisons';
  if (!['comparisons', 'plates'].includes(section) || values.has('--section') && format !== 'tsv') {
    throw new Error('--section comparisons|plates requires --format tsv.');
  }
  const timeout = values.get('--timeout-ms') ?? '300000';
  if (!/^[1-9][0-9]*$/.test(timeout) || !Number.isSafeInteger(Number(timeout)) || Number(timeout) > 3600000) {
    throw new Error('--timeout-ms must be an integer from 1 to 3600000.');
  }
  const output = values.get('--output'); if (output !== undefined) path(output);
  return { operation: operation as HostRangePlaqueCommand['operation'], input,
    format, section: section as HostRangePlaqueCommand['section'], timeoutMs: Number(timeout),
    ...(metadata === undefined ? {} : { metadata }), ...(output === undefined || output === '-' ? {} : { output }) };
}
function check(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException('Plaque EOP operation cancelled.', 'AbortError');
}

/** A CSV import requires the original source, explicit comparisons and uncertainty setting. */
export function parseHostRangePlaqueCommandInput(content: string, metadata?: string): PlaqueEopInput {
  if (metadata === undefined) return parsePlaqueEopInput(content);
  if (new TextEncoder().encode(metadata).length > PLAQUE_EOP_LIMITS.bytes) throw new Error('Plaque EOP metadata exceeds the input byte limit.');
  const parsed: unknown = JSON.parse(metadata.replace(/^\uFEFF/, ''));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || 'csv' in parsed) {
    throw new Error('Metadata must contain the complete input definitions without a csv field.');
  }
  return parsePlaqueEopInput(JSON.stringify({ ...parsed, csv: content }));
}

export function createTerminalHostRangePlaqueWorker(): HostRangePlaqueWorker {
  const worker = new Worker(new URL(typeof PHAGE_HOST_RANGE_PLAQUE_WORKER === 'string'
    ? PHAGE_HOST_RANGE_PLAQUE_WORKER : '../workers/host-range-plaque-worker.ts', import.meta.url));
  let stopped = false, returned = false;
  const adapter: HostRangePlaqueWorker = {
    onmessage: null, onerror: null, onmessageerror: null,
    postMessage: request => worker.postMessage(request),
    terminate: () => { if (!stopped) { stopped = true; void worker.terminate().catch(() => {}); } },
  };
  const fail = (message: string) => {
    if (!stopped) adapter.onmessage?.({ data: { kind: 'error', message } } as MessageEvent<HostRangePlaqueMessage>);
  };
  worker.on('message', (data: HostRangePlaqueMessage) => {
    if (stopped) return;
    if (data?.kind === 'result' || data?.kind === 'error') returned = true;
    adapter.onmessage?.({ data } as MessageEvent<HostRangePlaqueMessage>);
  });
  worker.on('error', error => fail(error instanceof Error ? error.message : 'Plaque EOP worker failed.'));
  worker.on('messageerror', () => fail('Plaque EOP worker response could not be decoded.'));
  worker.on('exit', code => { if (!returned) fail('Plaque EOP worker exited (' + code + ') before returning a result.'); });
  return adapter;
}
export async function runHostRangePlaqueRequest(request: HostRangePlaqueRequest, signal: AbortSignal,
  progress: (phase: string) => void = () => {}, factory: () => HostRangePlaqueWorker = createTerminalHostRangePlaqueWorker): Promise<HostRangePlaqueResult> {
  check(signal);
  const session = new HostRangePlaqueSession(factory); session.activate();
  let phase: string | null = null;
  const unsubscribe = session.subscribe(() => {
    const next = session.getSnapshot().phase;
    if (next !== null && next !== phase) { phase = next; progress(next); }
  });
  const cancel = () => session.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    check(signal);
    const accepted = await session.run(request); check(signal);
    if (!accepted || !session.getSnapshot().accepted) throw new Error(session.getSnapshot().error ?? 'No plaque EOP result was accepted.');
    return session.getSnapshot().accepted!;
  } finally { signal.removeEventListener('abort', cancel); unsubscribe(); session.deactivate(); }
}

export async function readHostRangePlaqueInput(filename: string, signal: AbortSignal): Promise<string> {
  path(filename); check(signal);
  const file = await open(filename, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    check(signal);
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error('Plaque EOP input must be a regular UTF-8 file; use - for stdin.');
    if (stat.size > HOST_RANGE_PLAQUE_FILE_LIMIT) throw new Error('Plaque EOP input exceeds the 10 MiB file limit.');
    const chunks: Buffer[] = []; let bytes = 0;
    for (;;) {
      check(signal);
      const chunk = Buffer.alloc(Math.min(65536, HOST_RANGE_PLAQUE_FILE_LIMIT + 1 - bytes));
      const { bytesRead } = await file.read(chunk, 0, chunk.length, null); check(signal);
      if (!bytesRead) break;
      bytes += bytesRead;
      if (bytes > HOST_RANGE_PLAQUE_FILE_LIMIT) throw new Error('Plaque EOP input exceeds the 10 MiB file limit.');
      chunks.push(chunk.subarray(0, bytesRead));
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes));
  } finally { await file.close(); }
}
function readStdin(stream: Readable, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false, bytes = 0; const chunks: Buffer[] = [];
    const finish = (error?: Error) => {
      if (settled) return; settled = true;
      stream.pause(); stream.off('data', data); stream.off('end', end); stream.off('close', closed); stream.off('error', failed);
      signal.removeEventListener('abort', aborted);
      if (error) reject(error);
      else try { resolve(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes))); } catch (cause) { reject(cause); }
    };
    const data = (chunk: Buffer | string) => {
      const value = typeof chunk === 'string' ? Buffer.from(chunk) : chunk; bytes += value.length;
      if (bytes > HOST_RANGE_PLAQUE_FILE_LIMIT) finish(new Error('Plaque EOP stdin exceeds the 10 MiB limit.'));
      else chunks.push(value);
    };
    const end = () => finish();
    const closed = () => finish(new Error('Plaque EOP stdin closed before the complete input was read.'));
    const failed = (cause: Error) => finish(cause);
    const aborted = () => { try { check(signal); } catch (cause) { finish(cause as Error); } };
    if (signal.aborted) { aborted(); return; }
    if (stream.destroyed || stream.readableEnded) { finish(new Error('stdin is no longer readable.')); return; }
    signal.addEventListener('abort', aborted, { once: true });
    stream.on('data', data); stream.once('end', end); stream.once('close', closed); stream.once('error', failed);
  });
}
function write(stream: Writable, content: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const failed = (cause: Error) => reject(cause);
    stream.once('error', failed);
    stream.write(content, cause => {
      if (cause) { reject(cause); return; }
      stream.off('error', failed); resolve();
    });
  });
}
export interface HostRangePlaqueCommandIO {
  stdin: Readable; stdout: Writable; stderr: Writable; signal?: AbortSignal;
  factory?: () => HostRangePlaqueWorker;
}
export async function runHostRangePlaqueCommand(args: readonly string[], io: HostRangePlaqueCommandIO): Promise<number> {
  const error = (cause: unknown) => write(io.stderr, 'Plaque EOP: ' + stripVTControlCharacters(cause instanceof Error ? cause.message : String(cause))
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, 2000) + '\n');
  let command: HostRangePlaqueCommand | null;
  try { command = parseHostRangePlaqueCommand(args); } catch (cause) { await error(cause); return 2; }
  if (!command) { await write(io.stdout, HOST_RANGE_PLAQUE_HELP); return 0; }
  const controller = new AbortController();
  const cancel = () => controller.abort(io.signal?.reason ?? new DOMException('Plaque EOP operation cancelled.', 'AbortError'));
  io.signal?.addEventListener('abort', cancel, { once: true }); if (io.signal?.aborted) cancel();
  const timer = setTimeout(() => controller.abort(new DOMException('Plaque EOP operation timed out.', 'TimeoutError')), command.timeoutMs);
  const signal = controller.signal;
  try {
    check(signal);
    if (command.output) {
      const existing = await lstat(command.output).catch((cause: NodeJS.ErrnoException) => { if (cause.code === 'ENOENT') return null; throw cause; });
      if (existing) throw new Error('Output already exists; choose a new file.');
    }
    const writes: Promise<void>[] = [];
    const progress = (phase: string) => {
      const pending = write(io.stderr, JSON.stringify({ operation: command.operation, phase }) + '\n');
      void pending.catch(() => {}); writes.push(pending);
    };
    progress('reading-inputs');
    const text = await (command.input === '-' ? readStdin(io.stdin, signal) : readHostRangePlaqueInput(command.input, signal));
    const metadata = command.metadata ? await readHostRangePlaqueInput(command.metadata, signal) : undefined;
    check(signal);
    const request: HostRangePlaqueRequest = command.operation === 'replay' ? { kind: 'replay', content: text }
      : command.operation === 'analyze' ? { kind: 'analyze', input: parseHostRangePlaqueCommandInput(text, metadata) }
      : { kind: 'import', content: JSON.stringify(parseHostRangePlaqueCommandInput(text, metadata)) };
    const result = await runHostRangePlaqueRequest(request, signal, progress, io.factory);
    check(signal);
    const content = command.format === 'tsv' ? result.tables![command.section]
      : result.record ? serializeAnalysisRecord(result.record) : JSON.stringify(result.input, null, 2);
    progress('publishing'); await Promise.all(writes); check(signal);
    // After this commit point finish the complete write; cancellation cannot truncate an accepted result.
    if (command.output) {
      const file = await open(command.output, 'wx', 0o600);
      try { await file.writeFile(content + (content.endsWith('\n') ? '' : '\n'), 'utf8'); await file.sync(); }
      finally { await file.close(); }
    } else await write(io.stdout, content + (content.endsWith('\n') ? '' : '\n'));
    return 0;
  } catch (cause) {
    await error(cause);
    return signal.reason instanceof Error && signal.reason.name === 'TimeoutError' ? 124 : signal.aborted ? 130 : 1;
  } finally { clearTimeout(timer); io.signal?.removeEventListener('abort', cancel); }
}
export async function runHostRangePlaqueProcess(args: readonly string[]): Promise<void> {
  const controller = new AbortController(); let terminated = false;
  const interrupt = () => controller.abort();
  const terminate = () => { terminated = true; controller.abort(); };
  process.on('SIGINT', interrupt); process.on('SIGTERM', terminate);
  try {
    const code = await runHostRangePlaqueCommand(args, { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr, signal: controller.signal });
    process.exitCode = code === 130 && terminated ? 143 : code;
  } finally { process.off('SIGINT', interrupt); process.off('SIGTERM', terminate); process.stdin.pause(); }
}
