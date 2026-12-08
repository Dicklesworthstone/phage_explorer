/** Native measured equilibrium binding with portable input and numerical replay. */
import { parseArgs, stripVTControlCharacters } from 'node:util';
import { resolve } from 'node:path';
import { lstat, writeFile } from 'node:fs/promises';
import type { Readable, Writable } from 'node:stream';
import { BINDING_LIMITS, createBindingRecord, createBindingTemplate, exportBindingTsv,
  parseBindingInput, replayBindingRecord } from '../../../core/src/analysis/equilibrium-binding';
import { serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { readAbundanceFile, readAbundanceStdin } from './abundance';

export const BINDING_HELP = `Measured soluble 1:1 equilibrium binding

  phage-explorer binding template
  phage-explorer binding inspect INPUT_JSON
  phage-explorer binding fit INPUT_JSON
  phage-explorer binding replay SAVED_EVIDENCE_JSON

  --format json|tsv     fit/replay output (default json)
  --output NEW_FILE     exclusive output; existing files are never overwritten
  -                     read the single input from stdin

template emits an explicitly synthetic, editable complete input. Replace its
identities, conditions, provenance and measurements for your own assay. inspect
validates the input without fitting. Input JSON embeds CSV with columns:
  ligand_total_nM,signal,signal_sd
and a fixed positive receptorTotalNm. Both concentrations and Kd use nM.

The observation model is background + nonnegative amplitude * receptor occupancy.
Known positive Gaussian SDs are required for independent signal observations.
The exact equilibrium equation accounts for finite ligand depletion. Background
and amplitude are reoptimized at every Kd; output includes the numerical profile,
all discovered support components, residuals, source data and explicit bounds.

A search-boundary endpoint is not an experimental affinity limit. Flat,
decreasing or poorly resolved tight-binding curves do not yield an identified Kd.
Likelihood support is not automatically a calibrated confidence interval.
This model does not infer affinity from structures, multivalent avidity, host
range, mutation effects or kinetic measurements. No external service is contacted.

Input limit 1 MB, evidence limit 10 MiB, at most 512 measurements and 20,000 profile
evaluations. replay recomputes the full fit from the exact retained original input.
JSON and TSV include all measurements and profile rows. Downloads may contain
private constructs and experimental data.
`;
export const bindingUsage = BINDING_HELP;
export interface BindingCommand {
  operation: 'template' | 'inspect' | 'fit' | 'replay'; input?: string; format: 'json' | 'tsv'; output?: string;
}
export interface BindingIO { stdin: Readable; stdout: Writable; stderr: Writable; signal?: AbortSignal }
const check = (signal?: AbortSignal) => { if (signal?.aborted) throw new DOMException('Binding operation cancelled.', 'AbortError'); };
export function parseBindingCommand(args: string[]): BindingCommand | null {
  const { values, positionals } = parseArgs({ args, strict: true, allowPositionals: true, options: {
    format: { type: 'string' }, output: { type: 'string' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help || !args.length) return null;
  const [operation, input] = positionals;
  if (!['template', 'inspect', 'fit', 'replay'].includes(operation)
    || positionals.length !== (operation === 'template' ? 1 : 2)) throw new Error('Expected binding template, or binding inspect|fit|replay INPUT.');
  if (input !== undefined && !input.trim() || values.output !== undefined && !values.output.trim()) throw new Error('Paths must not be empty.');
  const format = values.format ?? 'json';
  if (format !== 'json' && format !== 'tsv') throw new Error('--format must be json or tsv.');
  if ((operation === 'template' || operation === 'inspect') && format !== 'json') throw new Error('template and inspect emit input JSON; TSV requires fit or replay.');
  return { operation: operation as BindingCommand['operation'], input, format, output: values.output === '-' ? undefined : values.output };
}
function writeStream(stream: Writable, content: string): Promise<void> {
  return new Promise((resolveWrite, reject) => {
    const fail = (cause: Error) => { stream.off('error', fail); reject(cause); }; stream.once('error', fail);
    stream.write(content, cause => { stream.off('error', fail); if (cause) reject(cause); else resolveWrite(); });
  });
}
async function checkNewOutput(filename: string): Promise<void> {
  try { await lstat(filename); }
  catch (cause) { if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return; throw cause; }
  throw new Error('Output already exists; choose a new file. Existing files are never overwritten.');
}
const clean = (cause: unknown) => stripVTControlCharacters(cause instanceof Error ? cause.message : String(cause))
  .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');

export async function runBindingCommand(args: string[], io: BindingIO): Promise<number> {
  let command: BindingCommand | null;
  try { command = parseBindingCommand(args); }
  catch (cause) { await writeStream(io.stderr, 'Binding: ' + clean(cause) + '\n'); return 2; }
  if (!command) { await writeStream(io.stdout, BINDING_HELP); return 0; }
  try {
    check(io.signal);
    const destination = command.output ? resolve(command.output) : undefined;
    if (destination) await checkNewOutput(destination);
    let output: string;
    if (command.operation === 'template') output = JSON.stringify(createBindingTemplate(), null, 2) + '\n';
    else {
      const limit = command.operation === 'replay' ? 10 * 1024 * 1024 : BINDING_LIMITS.bytes;
      const content = command.input === '-' ? await readAbundanceStdin(io.stdin, limit, io.signal, true)
        : await readAbundanceFile(command.input!, limit, io.signal, true);
      check(io.signal);
      if (command.operation === 'inspect') output = JSON.stringify(parseBindingInput(content), null, 2) + '\n';
      else {
        const record = command.operation === 'fit' ? await createBindingRecord(content) : await replayBindingRecord(content.replace(/^\uFEFF/, ''));
        check(io.signal);
        output = command.format === 'tsv' ? exportBindingTsv(record) : serializeAnalysisRecord(record) + '\n';
      }
    }
    check(io.signal);
    if (destination) await writeFile(destination, output, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    else await writeStream(io.stdout, output);
    return 0;
  } catch (cause) {
    await writeStream(io.stderr, 'Binding: ' + clean(cause) + '\n');
    return io.signal?.aborted || cause instanceof Error && cause.name === 'AbortError' ? 130 : 1;
  }
}
export async function runBindingProcess(args: string[]): Promise<void> {
  const controller = new AbortController(); let terminated = false;
  const interrupt = () => controller.abort(), terminate = () => { terminated = true; controller.abort(); };
  process.on('SIGINT', interrupt); process.on('SIGTERM', terminate);
  try {
    const code = await runBindingCommand(args, { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr, signal: controller.signal });
    process.exitCode = code === 130 && terminated ? 143 : code;
  } finally { process.off('SIGINT', interrupt); process.off('SIGTERM', terminate); process.stdin.pause(); }
}
