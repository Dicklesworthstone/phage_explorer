/** Database-free controlled adsorption with interruptible numerical workers. */
import { parseArgs, stripVTControlCharacters } from 'node:util';
import { resolve } from 'node:path';
import { lstat, writeFile } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import type { Readable, Writable } from 'node:stream';
import { ADSORPTION_LIMITS, createAdsorptionRecord, createAdsorptionTemplate, exportAdsorptionTsv,
  parseAdsorptionInput, replayAdsorptionRecord } from '../../../core/src/analysis/adsorption-assay';
import { serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { readAbundanceFile, readAbundanceStdin } from './abundance';

const RECORD_LIMIT = 10 * 1024 * 1024;
export const ADSORPTION_HELP = `Controlled free-phage adsorption from raw plaque counts

  phage-explorer adsorption template
  phage-explorer adsorption inspect INPUT_JSON
  phage-explorer adsorption fit INPUT_JSON
  phage-explorer adsorption replay SAVED_EVIDENCE_JSON

  --format json|tsv     fit/replay output (default json)
  --output NEW_FILE     exclusive output; existing files are never overwritten
  -                     read the single input from stdin

template emits an explicit synthetic arithmetic example. Replace its preparation,
conditions, declarations, provenance, host densities and original plate data with
your own assay. inspect validates without fitting. Each run embeds CSV columns:
  time_min,plaque_count,dilution_fraction,volume_ml

At least one host-free control and a positive-density run are required. Host
density is independently measured cells/mL and constant during the pre-replication
interval. Counts must describe separated free extracellular infectious phage, with
independent plate aliquots and matched buffer, temperature and handling. Known
dilution fractions and plated mL volumes define exposure; bounds/TNTC and corrected
PFU/mL are different observation models and are not accepted as raw counts.

The joint Poisson model estimates adsorption in mL/(cell*minute) and background
loss per minute, with a separately profiled reference concentration for every run.
Output includes identifiability diagnostics, conditional likelihood support,
residuals and bounded sampled profile ordinates. Support is not a calibrated
confidence percentage. Uninformative and unbounded fits do not invent finite rates.
These measurements do not establish receptor affinity, host range or therapy.

Input limit 1 MB, evidence limit 10 MiB, 2–16 runs and 2048 total independent plates.
Positive host densities are 1e-12..1e12 cells/mL, times are 0..1e6 minutes, and
distinct times must differ by at least 1e-9 minute. replay recomputes complete
evidence from exact retained source bytes. No database or external service is used.
Exports include the supplied preparation, source and experimental measurements.
`;
export const adsorptionUsage = ADSORPTION_HELP;
export interface AdsorptionCommand { operation: 'template' | 'inspect' | 'fit' | 'replay'; input?: string; format: 'json' | 'tsv'; output?: string }
export interface AdsorptionJob { operation: 'inspect' | 'fit' | 'replay'; content: string }
export interface AdsorptionJobResult { content: string; tsv: string | null; identity: string | null; verified: boolean }
export type AdsorptionJobMessage = { kind: 'result'; result: AdsorptionJobResult } | { kind: 'error'; message: string };
export interface AdsorptionIO { stdin: Readable; stdout: Writable; stderr: Writable; signal?: AbortSignal; execute?: typeof runAdsorptionJob }
const cancelled = () => new DOMException('Adsorption operation cancelled.', 'AbortError');
const check = (signal?: AbortSignal) => { if (signal?.aborted) throw cancelled(); };

export function parseAdsorptionCommand(args: string[]): AdsorptionCommand | null {
  const { values, positionals } = parseArgs({ args, strict: true, allowPositionals: true, options: {
    format: { type: 'string' }, output: { type: 'string' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help || !args.length) return null;
  const [operation, input] = positionals;
  if (!['template', 'inspect', 'fit', 'replay'].includes(operation) || positionals.length !== (operation === 'template' ? 1 : 2)) throw new Error('Expected adsorption template, or adsorption inspect|fit|replay INPUT.');
  if (input !== undefined && !input.trim() || values.output !== undefined && !values.output.trim()) throw new Error('Paths must not be empty.');
  const format = values.format ?? 'json';
  if (format !== 'json' && format !== 'tsv') throw new Error('--format must be json or tsv.');
  if ((operation === 'template' || operation === 'inspect') && format !== 'json') throw new Error('template and inspect emit input JSON; TSV requires fit or replay.');
  return { operation: operation as AdsorptionCommand['operation'], input, format, output: values.output === '-' ? undefined : values.output };
}
export async function executeAdsorptionJob(job: AdsorptionJob): Promise<AdsorptionJobResult> {
  if (!job || typeof job !== 'object' || Array.isArray(job) || Object.keys(job).sort().join('|') !== 'content|operation'
    || !['inspect', 'fit', 'replay'].includes(job.operation) || typeof job.content !== 'string') throw new Error('Unsupported adsorption job.');
  const limit = job.operation === 'replay' ? RECORD_LIMIT : ADSORPTION_LIMITS.bytes;
  if (!job.content.length || job.content.length > limit || new TextEncoder().encode(job.content).length > limit) throw new Error('Adsorption input exceeds its nonempty byte bound.');
  if (job.operation === 'inspect') return { content: JSON.stringify(parseAdsorptionInput(job.content), null, 2), tsv: null, identity: null, verified: false };
  const record = job.operation === 'fit' ? await createAdsorptionRecord(job.content) : await replayAdsorptionRecord(job.content);
  return { content: serializeAnalysisRecord(record), tsv: exportAdsorptionTsv(record), identity: record.resultId, verified: job.operation === 'replay' };
}

declare const PHAGE_ADSORPTION_WORKER: string | undefined;
export function runAdsorptionJob(job: AdsorptionJob, signal?: AbortSignal): Promise<AdsorptionJobResult> {
  if (signal?.aborted) return Promise.reject(cancelled());
  return new Promise((resolveResult, reject) => {
    let settled = false;
    const url = typeof PHAGE_ADSORPTION_WORKER === 'string' ? new URL(PHAGE_ADSORPTION_WORKER, import.meta.url)
      : new URL('../workers/adsorption-worker.ts', import.meta.url);
    const worker = new Worker(url);
    const finish = (error: Error | null, result?: AdsorptionJobResult) => {
      if (settled) return; settled = true;
      signal?.removeEventListener('abort', abort); clearTimeout(timer);
      void worker.terminate().catch(() => {});
      if (error) reject(error); else resolveResult(result!);
    };
    const abort = () => finish(cancelled());
    const timer = setTimeout(() => finish(new Error('Adsorption worker exceeded its 60-second time budget; no partial result was accepted.')), 60000);
    worker.on('message', (message: AdsorptionJobMessage) => {
      if (settled) return; if (signal?.aborted) { abort(); return; }
      if (message?.kind === 'result' && message.result && typeof message.result.content === 'string') finish(null, message.result);
      else finish(new Error(message?.kind === 'error' && typeof message.message === 'string' ? message.message : 'Invalid adsorption worker response.'));
    });
    worker.on('error', cause => finish(cause instanceof Error ? cause : new Error(String(cause))));
    worker.on('exit', code => finish(new Error('Adsorption worker exited before returning a result (code ' + code + ').')));
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    try { worker.postMessage(job); } catch (cause) { finish(cause instanceof Error ? cause : new Error(String(cause))); }
  });
}
function writeStream(stream: Writable, content: string): Promise<void> {
  return new Promise((resolveWrite, reject) => {
    const fail = (cause: Error) => { stream.off('error', fail); reject(cause); }; stream.once('error', fail);
    stream.write(content, cause => { stream.off('error', fail); if (cause) reject(cause); else resolveWrite(); });
  });
}
async function checkNewOutput(filename: string): Promise<void> {
  try { await lstat(filename); } catch (cause) { if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return; throw cause; }
  throw new Error('Output already exists; choose a new file. Existing files are never overwritten.');
}
const clean = (cause: unknown) => stripVTControlCharacters(cause instanceof Error ? cause.message : String(cause)).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
export async function runAdsorptionCommand(args: string[], io: AdsorptionIO): Promise<number> {
  let command: AdsorptionCommand | null;
  try { command = parseAdsorptionCommand(args); } catch (cause) { await writeStream(io.stderr, 'Adsorption: ' + clean(cause) + '\n'); return 2; }
  if (!command) { await writeStream(io.stdout, ADSORPTION_HELP); return 0; }
  try {
    check(io.signal);
    const destination = command.output ? resolve(command.output) : undefined;
    if (destination) await checkNewOutput(destination);
    let output: string;
    if (command.operation === 'template') output = JSON.stringify(createAdsorptionTemplate(), null, 2) + '\n';
    else {
      const limit = command.operation === 'replay' ? RECORD_LIMIT : ADSORPTION_LIMITS.bytes;
      const content = command.input === '-' ? await readAbundanceStdin(io.stdin, limit, io.signal, true) : await readAbundanceFile(command.input!, limit, io.signal, true);
      check(io.signal);
      const result = await (io.execute ?? runAdsorptionJob)({ operation: command.operation, content }, io.signal); check(io.signal);
      if (command.format === 'tsv' && result.tsv === null) throw new Error('TSV requires fitted or replayed evidence.');
      output = command.format === 'tsv' ? result.tsv! : result.content + '\n';
    }
    check(io.signal);
    if (destination) await writeFile(destination, output, { encoding: 'utf8', flag: 'wx', mode: 0o600 }); else await writeStream(io.stdout, output);
    return 0;
  } catch (cause) {
    await writeStream(io.stderr, 'Adsorption: ' + clean(cause) + '\n');
    return io.signal?.aborted || cause instanceof Error && cause.name === 'AbortError' ? 130 : 1;
  }
}
export async function runAdsorptionProcess(args: string[]): Promise<void> {
  const controller = new AbortController(); let terminated = false;
  const interrupt = () => controller.abort(), terminate = () => { terminated = true; controller.abort(); };
  process.on('SIGINT', interrupt); process.on('SIGTERM', terminate);
  try {
    const code = await runAdsorptionCommand(args, { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr, signal: controller.signal });
    process.exitCode = code === 130 && terminated ? 143 : code;
  } finally { process.off('SIGINT', interrupt); process.off('SIGTERM', terminate); process.stdin.pause(); }
}
