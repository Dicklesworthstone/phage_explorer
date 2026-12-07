/** Public native access to the same sampled-genome diversity calculation as the browser. */
import { constants } from 'node:fs';
import { open, lstat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { parseArgs, stripVTControlCharacters } from 'node:util';
import type { Readable, Writable } from 'node:stream';
import { Worker } from 'node:worker_threads';
import { analysisJson, parseAnalysisRecord, serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { parseAlignedDNA } from '../../../core/src/analysis/aligned-phylogeny';
import { ALIGNMENT_DIVERSITY_LIMITS, ALIGNMENT_DIVERSITY_METHOD, validateAlignmentDiversityInput,
  resolveAlignmentDiversityOptions, createAlignmentDiversityExperiment, replayAlignmentDiversityExperiment,
  validateAlignmentDiversityExperiment, exportAlignmentDiversityTsv, exportAlignmentDiversitySpectrumTsv,
  exportAlignmentDiversitySitesTsv, type AlignmentDiversityInput, type AlignmentDiversityOptions,
  type AlignmentDiversityExperiment } from '../../../core/src/analysis/alignment-diversity';

type Format = 'json' | 'tsv' | 'sfs' | 'sites' | 'alignment-fasta';
// A complete 500 kb site table can exceed the saved JSON budget. This still
// bounds every native export while retaining all accepted original columns.
const EXPORT_BYTES = 32 * 1024 * 1024;
type Metadata = Omit<AlignmentDiversityInput, 'format' | 'version' | 'alignment'> & { alignment: Omit<AlignmentDiversityInput['alignment'], 'fasta'> };
export type AlignmentDiversityJob =
  | { operation: 'prepare'; content: string; metadata: Metadata }
  | { operation: 'inspect'; content: string }
  | { operation: 'analyze'; content: string; options?: Partial<AlignmentDiversityOptions>; format: Format }
  | { operation: 'replay'; content: string; format: Format };
export type AlignmentDiversityCommand =
  | { operation: 'prepare'; input: string; metadata: Metadata; output?: string }
  | { operation: 'inspect'; input: string; output?: string }
  | { operation: 'analyze'; input: string; options?: Partial<AlignmentDiversityOptions>; format: Format; output?: string }
  | { operation: 'replay'; input: string; format: Format; output?: string };
export interface AlignmentDiversityJobResult { operation: AlignmentDiversityJob['operation']; requestSha256: string; content: string; recordJson: string | null; verified: boolean }
export interface AlignmentDiversityIO { stdin: Readable; stdout: Writable; stderr: Writable; signal?: AbortSignal; execute?: typeof runAlignmentDiversityJob }
export const ALIGNMENT_DIVERSITY_HELP = `Aligned haploid-cohort diversity (local files; no catalog or network required)

  phage-explorer alignment-diversity prepare ALIGNED_FASTA
    --name NAME --source-kind local|external|demo --source-reference DESCRIPTION
    --source-version VERSION --alignment-method METHOD --alignment-reference EVIDENCE
    --homologous --haploid --sampling DESCRIPTION [--license LICENSE] [--output NEW_FILE]
  phage-explorer alignment-diversity inspect INPUT_JSON [--output NEW_FILE]
  phage-explorer alignment-diversity analyze INPUT_JSON
    [--start COLUMN --end COLUMN] [--window-columns 1000] [--step-columns 1000]
    [--multiallelic retain-descriptive|exclude]
    [--format json|tsv|sfs|sites|alignment-fasta] [--output NEW_FILE]
  phage-explorer alignment-diversity replay SAVED_ANALYSIS
    [--format json|tsv|sfs|sites|alignment-fasta] [--output NEW_FILE]

prepare preserves the exact UTF-8 FASTA, including BOM/case/line endings, plus
explicit homology and haploid sampling provenance. Each record is one sampled
genome; identical haplotypes count as separate samples. Supplied provenance and
homology are not independently verified. inspect reports dimensions and source
identity without printing sequences or computing diversity. Input requires 2–64
unique IDs, equal nonzero aligned lengths, at most 500000 columns and 2 MiB
including metadata. Existing results are independent of the catalog selection.

The complete-column policy removes any column containing a gap, missing call or
ambiguous base in any sample. Invariant complete sites remain in denominators.
The default retain-descriptive policy includes multiallelic columns in pi, S and
S/a1 but withholds Tajima D in each affected interval. Explicit exclude removes
whole multiallelic columns from every statistic and denominator; this is an
ascertained subset and can bias neutral interpretation. No site is collapsed to
an artificial biallelic call. The folded spectrum uses retained biallelic sites.

Tajima D is the conditional standardized contrast, without a calibrated p-value,
confidence interval, selection label or demographic inference. Its variance
assumes neutral, constant-size, random single-population sampling under an
infinite-sites/no-recombination model. At least four samples and segregating
retained sites are needed; unavailable values remain null/blank, never zero.

--start/--end are zero-based, half-open ORIGINAL alignment columns; supply both
or neither. Windows have regular starts and stop after the first window reaches
the selected interval end; that last window is truncated when needed. Step
defaults to window width and cannot exceed it. At most 1024 windows; overlapping
windows are not independent tests. Whole-interval estimates pool counts.

JSON retains exact inputs, original-column masks, all settings and results;
replay recomputes them and accepts no scientific overrides. tsv exports whole
and window statistics, sfs exports folded counts for every interval, and sites
exports all selected original columns with allele counts and exclusion status.
TSV coordinates are 1-based inclusive; missing numeric values are blank.
alignment-fasta recovers the exact original source, including excluded columns.
Saved records are limited to 10 MiB and complete text exports to 32 MiB.
Use - for stdin; output defaults to
stdout. New output files use owner-only permissions and never replace an existing
file or link. Ctrl-C cancels reads, workers and output; no partial result is
accepted, although an interrupted file write can leave a partial new file.
`;
const cancelled = () => new DOMException('Aligned diversity cancelled.', 'AbortError');
const check = (signal?: AbortSignal) => { if (signal?.aborted) throw cancelled(); };
const same = (a: unknown, b: unknown) => JSON.stringify(analysisJson(a)) === JSON.stringify(analysisJson(b));
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(analysisJson(value))).digest('hex');
function bounded(content: unknown, limit: number): asserts content is string {
  if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > limit) throw new Error(`Input or complete export exceeds the ${limit}-byte limit.`);
}
export function parseAlignmentDiversityCommand(args: string[]): AlignmentDiversityCommand | null {
  const { values, positionals, tokens } = parseArgs({ args, strict: true, allowPositionals: true, tokens: true, options: {
    name: { type: 'string' }, 'source-kind': { type: 'string' }, 'source-reference': { type: 'string' }, 'source-version': { type: 'string' },
    license: { type: 'string' }, 'alignment-method': { type: 'string' }, 'alignment-reference': { type: 'string' },
    homologous: { type: 'boolean' }, haploid: { type: 'boolean' }, sampling: { type: 'string' },
    start: { type: 'string' }, end: { type: 'string' }, 'window-columns': { type: 'string' }, 'step-columns': { type: 'string' },
    multiallelic: { type: 'string' }, format: { type: 'string' }, output: { type: 'string' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help || !args.length) return null;
  const flags = tokens.filter(token => token.kind === 'option').map(token => token.name);
  if (new Set(flags).size !== flags.length) throw new Error('Options must be supplied once.');
  const [operation, input] = positionals;
  if (positionals.length !== 2 || !['prepare', 'inspect', 'analyze', 'replay'].includes(operation)) throw new Error('Expected alignment-diversity prepare|inspect|analyze|replay INPUT; use --help.');
  if (!input.trim() || Object.values(values).some(value => typeof value === 'string' && (!value.trim() || /[\u0000-\u001f\u007f-\u009f]/.test(value)))) throw new Error('Paths and values require nonempty printable text.');
  const output = values.output === '-' ? undefined : values.output;
  const metadataKeys = ['name', 'source-kind', 'source-reference', 'source-version', 'license', 'alignment-method', 'alignment-reference', 'homologous', 'haploid', 'sampling'];
  const allowed = operation === 'prepare' ? [...metadataKeys, 'output'] : operation === 'inspect' ? ['output']
    : operation === 'replay' ? ['format', 'output'] : ['start', 'end', 'window-columns', 'step-columns', 'multiallelic', 'format', 'output'];
  if (flags.some(key => !allowed.includes(key))) throw new Error(operation === 'replay' ? 'Replay cannot override saved inputs or analysis settings.' : `Unsupported option for ${operation}.`);
  if (operation === 'prepare') {
    for (const key of metadataKeys.filter(key => key !== 'license')) if (values[key as keyof typeof values] === undefined) throw new Error(`prepare requires --${key}.`);
    if (!['local', 'external', 'demo'].includes(values['source-kind']!)) throw new Error('--source-kind must be local, external or demo.');
    return { operation, input, output, metadata: { name: values.name!,
      source: { kind: values['source-kind'] as AlignmentDiversityInput['source']['kind'], reference: values['source-reference']!, version: values['source-version']!, license: values.license ?? null },
      alignment: { homologous: true, method: values['alignment-method']!, reference: values['alignment-reference']! },
      sampling: { unit: 'haploid-genomes', description: values.sampling! } } };
  }
  if (operation === 'inspect') return { operation, input, output };
  const format = values.format ?? 'json';
  if (!['json', 'tsv', 'sfs', 'sites', 'alignment-fasta'].includes(format)) throw new Error('--format must be json, tsv, sfs, sites or alignment-fasta.');
  if (operation === 'replay') return { operation, input, output, format: format as Format };
  if ((values.start === undefined) !== (values.end === undefined)) throw new Error('Supply both --start and --end or neither.');
  const options: Partial<AlignmentDiversityOptions> = {};
  for (const [flag, field] of [['start', 'start'], ['end', 'end'], ['window-columns', 'windowColumns'], ['step-columns', 'stepColumns']] as const) {
    const value = values[flag];
    if (value === undefined) continue;
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < (field === 'start' ? 0 : 1)
      || Number(value) > ALIGNMENT_DIVERSITY_LIMITS.columns) throw new Error(`--${flag} requires an in-bounds integer alignment column/count.`);
    options[field] = Number(value);
  }
  if (values.multiallelic !== undefined) {
    if (values.multiallelic !== 'retain-descriptive' && values.multiallelic !== 'exclude') throw new Error('--multiallelic must be retain-descriptive or exclude.');
    options.multiallelic = values.multiallelic;
  }
  return { operation: 'analyze', input, output, format: format as Format, ...(Object.keys(options).length ? { options } : {}) };
}
const parsed = (content: string) => validateAlignmentDiversityInput(JSON.parse(content.replace(/^\uFEFF/, '')));
function prepared(job: Extract<AlignmentDiversityJob, { operation: 'prepare' }>): AlignmentDiversityInput {
  return validateAlignmentDiversityInput({ format: 'phage-explorer-alignment-diversity', version: 1, ...job.metadata,
    alignment: { ...job.metadata.alignment, fasta: job.content } });
}
function inspect(input: AlignmentDiversityInput) {
  const samples = parseAlignedDNA(input.alignment.fasta, 2);
  return { format: 'phage-explorer-alignment-diversity-inspection', version: 1, name: input.name, source: input.source, sampling: input.sampling,
    alignment: { homologous: true, method: input.alignment.method, reference: input.alignment.reference },
    samples: samples.map(sample => sample.id), sampleSize: samples.length, columns: samples[0].sequence.length,
    inputSha256: digest(input), analysisPerformed: false };
}
function exported(experiment: AlignmentDiversityExperiment, format: Format): string {
  if (format === 'json') return serializeAnalysisRecord(experiment.record) + '\n';
  if (format === 'tsv') return exportAlignmentDiversityTsv(experiment);
  if (format === 'sfs') return exportAlignmentDiversitySpectrumTsv(experiment);
  if (format === 'sites') return exportAlignmentDiversitySitesTsv(experiment);
  if (format === 'alignment-fasta') return experiment.input.alignment.fasta;
  throw new Error('Unsupported diversity export.');
}
export async function executeAlignmentDiversityJob(job: AlignmentDiversityJob): Promise<AlignmentDiversityJobResult> {
  if (!job || typeof job !== 'object' || !['prepare', 'inspect', 'analyze', 'replay'].includes(job.operation)) throw new Error('Invalid aligned-diversity operation.');
  bounded(job.content, job.operation === 'replay' ? ALIGNMENT_DIVERSITY_LIMITS.recordBytes : ALIGNMENT_DIVERSITY_LIMITS.inputBytes);
  const allowed = job.operation === 'prepare' ? ['operation', 'content', 'metadata'] : job.operation === 'inspect'
    ? ['operation', 'content'] : job.operation === 'analyze' ? ['operation', 'content', 'options', 'format'] : ['operation', 'content', 'format'];
  if (Object.keys(job).some(key => !allowed.includes(key))) throw new Error('Unsupported diversity job fields; replay cannot override settings.');
  let content: string, recordJson: string | null = null;
  if (job.operation === 'prepare') {
    const input = prepared(job); inspect(input); content = JSON.stringify(input) + '\n'; bounded(content, ALIGNMENT_DIVERSITY_LIMITS.inputBytes);
  } else if (job.operation === 'inspect') content = JSON.stringify(inspect(parsed(job.content)), null, 2) + '\n';
  else {
    const experiment = job.operation === 'replay' ? await replayAlignmentDiversityExperiment(job.content)
      : await createAlignmentDiversityExperiment(parsed(job.content), job.options);
    recordJson = serializeAnalysisRecord(experiment.record); content = exported(experiment, job.format);
  }
  bounded(content, EXPORT_BYTES);
  return { operation: job.operation, requestSha256: digest(job), content, recordJson, verified: job.operation === 'replay' };
}
async function checkedResult(job: AlignmentDiversityJob, value: AlignmentDiversityJobResult): Promise<string> {
  if (!value || value.operation !== job.operation || value.requestSha256 !== digest(job) || value.verified !== (job.operation === 'replay')) throw new Error('Unbound diversity worker response.');
  bounded(value.content, EXPORT_BYTES);
  if (job.operation === 'prepare' || job.operation === 'inspect') {
    const expected = job.operation === 'prepare' ? prepared(job) : inspect(parsed(job.content));
    if (value.recordJson !== null || !same(JSON.parse(value.content), expected)) throw new Error('Worker returned a different alignment or inspection.');
    return value.content;
  }
  bounded(value.recordJson, ALIGNMENT_DIVERSITY_LIMITS.recordBytes);
  const record = await parseAnalysisRecord(value.recordJson, { methodId: ALIGNMENT_DIVERSITY_METHOD.id, methodVersion: ALIGNMENT_DIVERSITY_METHOD.version });
  const input = validateAlignmentDiversityInput(record.inputs[0]?.data), options = resolveAlignmentDiversityOptions(record.parameters, inspect(input).columns);
  const experiment = await validateAlignmentDiversityExperiment({ input, options, record, result: record.fields.diversity?.value as unknown as AlignmentDiversityExperiment['result'] });
  if (job.operation === 'replay') {
    if (serializeAnalysisRecord(JSON.parse(job.content.replace(/^\uFEFF/, ''))) !== serializeAnalysisRecord(record)) throw new Error('Worker returned a different saved experiment.');
  } else if (!same(parsed(job.content), input) || !same(resolveAlignmentDiversityOptions(job.options, experiment.result.alignmentColumns), options)) throw new Error('Worker returned a different sampled alignment or site policy.');
  if (value.content !== exported(experiment, job.format)) throw new Error('Diversity export differs from its accepted evidence.');
  return value.content;
}

declare const PHAGE_ALIGNMENT_DIVERSITY_WORKER: string | undefined;
export function runAlignmentDiversityJob(job: AlignmentDiversityJob, signal?: AbortSignal): Promise<AlignmentDiversityJobResult> {
  if (signal?.aborted) return Promise.reject(cancelled());
  return new Promise((yes, no) => {
    const worker = new Worker(typeof PHAGE_ALIGNMENT_DIVERSITY_WORKER === 'string' ? new URL(PHAGE_ALIGNMENT_DIVERSITY_WORKER, import.meta.url)
      : new URL('../workers/alignment-diversity-worker.ts', import.meta.url));
    let settled = false;
    const finish = (cause?: Error, value?: AlignmentDiversityJobResult) => {
      if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort);
      void worker.terminate().catch(() => {}); if (cause) no(cause); else yes(value!);
    };
    const abort = () => finish(cancelled());
    const timer = setTimeout(() => finish(new Error('Diversity worker exceeded two minutes; select a shorter original interval.')), 120_000);
    worker.on('message', message => {
      if (signal?.aborted) { abort(); return; }
      if (message?.kind === 'result') finish(undefined, message.result);
      else if (message?.kind === 'error' && typeof message.message === 'string') finish(new Error(message.message));
      else finish(new Error('Unexpected diversity worker response.'));
    });
    worker.on('error', error => finish(error instanceof Error ? error : new Error(String(error)))); worker.on('exit', code => finish(new Error(`Diversity worker exited before returning evidence (${code}).`)));
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    try { worker.postMessage(job); } catch (cause) { finish(cause instanceof Error ? cause : new Error(String(cause))); }
  });
}
async function readFile(path: string, maximum: number, signal?: AbortSignal): Promise<string> {
  check(signal); const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maximum) throw new Error('Input must be a regular file within the size limit; use - for stdin.');
    const bytes = Buffer.alloc(maximum + 1); let offset = 0;
    while (offset < bytes.length) {
      check(signal); const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset); if (!bytesRead) break; offset += bytesRead;
    }
    if (offset > maximum) throw new Error('Input grew beyond its permitted size.');
    check(signal); return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, offset));
  } finally { await handle.close(); }
}
function readStdin(stream: Readable, maximum: number, signal?: AbortSignal): Promise<string> {
  return new Promise((yes, no) => {
    let settled = false, bytes = 0; const chunks: Buffer[] = [];
    const finish = (error?: Error) => {
      if (settled) return; settled = true; stream.pause(); stream.off('data', data); stream.off('end', end); stream.off('error', fail); stream.off('close', closed); signal?.removeEventListener('abort', abort);
      if (error) no(error); else { try { yes(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks, bytes))); } catch (cause) { no(cause); } }
    };
    const data = (chunk: Buffer | string) => { const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk; bytes += buffer.length;
      if (bytes > maximum) finish(new Error('stdin exceeds the permitted size.')); else chunks.push(buffer); };
    const end = () => finish(), fail = (error: Error) => finish(error), closed = () => finish(new Error('stdin closed before complete input.')), abort = () => finish(cancelled());
    if (signal?.aborted) { abort(); return; }
    if (stream.readableEnded || stream.destroyed) { finish(new Error('stdin is no longer readable.')); return; }
    stream.on('data', data); stream.once('end', end); stream.once('error', fail); stream.once('close', closed); signal?.addEventListener('abort', abort, { once: true });
  });
}
function writeStream(stream: Writable, content: string, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(cancelled());
  return new Promise((yes, no) => {
    let settled = false;
    const finish = (error?: Error) => { if (settled) return; settled = true; signal?.removeEventListener('abort', abort); if (error) no(error); else yes(); };
    const abort = () => finish(cancelled()), fail = (error: Error) => { stream.off('error', fail); finish(error); };
    stream.once('error', fail); signal?.addEventListener('abort', abort, { once: true });
    try { stream.write(content, error => { if (error) finish(error); else { stream.off('error', fail); finish(); } }); }
    catch (cause) { stream.off('error', fail); finish(cause instanceof Error ? cause : new Error(String(cause))); }
    if (signal?.aborted) abort();
  });
}
export async function runAlignmentDiversityCommand(args: string[], io: AlignmentDiversityIO): Promise<number> {
  let command: AlignmentDiversityCommand | null;
  const report = (cause: unknown) => writeStream(io.stderr, 'Alignment diversity: ' + stripVTControlCharacters(cause instanceof Error ? cause.message : String(cause)).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ') + '\n', io.signal).catch(() => {});
  try { command = parseAlignmentDiversityCommand(args); } catch (cause) { await report(cause); return io.signal?.aborted ? 130 : 2; }
  try {
    check(io.signal);
    if (!command) { await writeStream(io.stdout, ALIGNMENT_DIVERSITY_HELP, io.signal); return 0; }
    const destination = command.output ? resolve(command.output) : undefined;
    if (destination) {
      let exists = true; try { await lstat(destination); } catch (cause) { if ((cause as NodeJS.ErrnoException).code === 'ENOENT') exists = false; else throw cause; }
      if (exists) throw new Error('Output already exists; choose a new file.');
    }
    const maximum = command.operation === 'replay' ? ALIGNMENT_DIVERSITY_LIMITS.recordBytes : ALIGNMENT_DIVERSITY_LIMITS.inputBytes;
    const content = command.input === '-' ? await readStdin(io.stdin, maximum, io.signal) : await readFile(command.input, maximum, io.signal);
    check(io.signal);
    const job: AlignmentDiversityJob = command.operation === 'prepare' ? { operation: 'prepare', content, metadata: command.metadata }
      : command.operation === 'inspect' ? { operation: 'inspect', content } : command.operation === 'analyze'
        ? { operation: 'analyze', content, options: command.options, format: command.format } : { operation: 'replay', content, format: command.format };
    await writeStream(io.stderr, `Alignment diversity: ${command.operation === 'replay' ? 'recomputing the saved alignment and statistics' : command.operation === 'analyze' ? 'counting sampled genomes in original alignment columns' : 'validating attributed input'}\n`, io.signal);
    const result = await (io.execute ?? runAlignmentDiversityJob)(job, io.signal); check(io.signal);
    const output = await checkedResult(job, result); check(io.signal);
    if (destination) await writeFile(destination, output, { encoding: 'utf8', flag: 'wx', mode: 0o600, signal: io.signal }); else await writeStream(io.stdout, output, io.signal);
    check(io.signal); return 0;
  } catch (cause) { await report(cause); return io.signal?.aborted || cause instanceof Error && cause.name === 'AbortError' ? 130 : 1; }
}
export async function runAlignmentDiversityProcess(args: string[]): Promise<void> {
  const controller = new AbortController(); let terminated = false;
  const interrupt = () => controller.abort(), terminate = () => { terminated = true; controller.abort(); };
  process.on('SIGINT', interrupt); process.on('SIGTERM', terminate);
  try { const code = await runAlignmentDiversityCommand(args, { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr, signal: controller.signal });
    process.exitCode = code === 130 && terminated ? 143 : code;
  } finally { process.off('SIGINT', interrupt); process.off('SIGTERM', terminate); process.stdin.pause(); }
  if (controller.signal.aborted) process.exit(terminated ? 143 : 130);
}
