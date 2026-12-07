/** Local native workflow for explicit two-population haploid comparisons. */
import { constants } from 'node:fs';
import { open, lstat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { parseArgs, stripVTControlCharacters } from 'node:util';
import type { Readable, Writable } from 'node:stream';
import { Worker } from 'node:worker_threads';
import { analysisJson, parseAnalysisRecord, serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { parseAlignedDNA } from '../../../core/src/analysis/aligned-phylogeny';
import { POPULATION_DIFFERENTIATION_LIMITS, POPULATION_DIFFERENTIATION_METHOD, validatePopulationDifferentiationInput,
  resolvePopulationDifferentiationOptions, createPopulationDifferentiationExperiment, replayPopulationDifferentiationExperiment,
  validatePopulationDifferentiationExperiment, exportPopulationDifferentiationTsv, exportPopulationDifferentiationSitesTsv,
  exportPopulationAssignmentsTsv, type PopulationDifferentiationInput, type PopulationDifferentiationOptions,
  type PopulationDifferentiationExperiment } from '../../../core/src/analysis/population-differentiation';

type Format = 'json' | 'tsv' | 'sites' | 'assignments' | 'alignment-fasta';
// Complete 500000-column evidence includes separate allele counts and several
// finite fractions per row. A text export may exceed the 10 MiB JSON budget.
const EXPORT_BYTES = 128 * 1024 * 1024;
type Metadata = Omit<PopulationDifferentiationInput, 'format' | 'version' | 'alignment'> & { alignment: Omit<PopulationDifferentiationInput['alignment'], 'fasta'> };
export type PopulationDifferentiationJob =
  | { operation: 'prepare'; content: string; metadata: Metadata }
  | { operation: 'inspect'; content: string }
  | { operation: 'analyze'; content: string; options?: Partial<PopulationDifferentiationOptions>; format: Format }
  | { operation: 'replay'; content: string; format: Format };
export type PopulationDifferentiationCommand =
  | { operation: 'prepare'; input: string; metadata: Metadata; output?: string }
  | { operation: 'inspect'; input: string; output?: string }
  | { operation: 'analyze'; input: string; options?: Partial<PopulationDifferentiationOptions>; format: Format; output?: string }
  | { operation: 'replay'; input: string; format: Format; output?: string };
export interface PopulationDifferentiationJobResult { operation: PopulationDifferentiationJob['operation']; requestSha256: string; content: string; recordJson: string | null; verified: boolean }
export interface PopulationDifferentiationIO { stdin: Readable; stdout: Writable; stderr: Writable; signal?: AbortSignal; execute?: typeof runPopulationDifferentiationJob }
export const POPULATION_DIFFERENTIATION_HELP = `Two-population haploid differentiation (local files; no catalog or network required)

  phage-explorer population-differentiation prepare ALIGNED_FASTA
    --name NAME --source-kind local|external|demo --source-reference DESCRIPTION
    --source-version VERSION --alignment-method METHOD --alignment-reference EVIDENCE
    --homologous --haploid --sampling DESCRIPTION [--license LICENSE]
    --population-a ID --population-a-description DESCRIPTION --samples-a ID,ID,...
    --population-b ID --population-b-description DESCRIPTION --samples-b ID,ID,...
    [--output NEW_FILE]
  phage-explorer population-differentiation inspect INPUT_JSON [--output NEW_FILE]
  phage-explorer population-differentiation analyze INPUT_JSON
    [--start COLUMN --end COLUMN] [--window-columns 1000] [--step-columns 1000]
    [--format json|tsv|sites|assignments|alignment-fasta] [--output NEW_FILE]
  phage-explorer population-differentiation replay SAVED_ANALYSIS
    [--format json|tsv|sites|assignments|alignment-fasta] [--output NEW_FILE]

prepare retains exact UTF-8 FASTA bytes, source and homology declarations,
haploid sampling provenance and two explicit population assignments. Every
FASTA ID must occur in exactly one group; each group needs at least two samples.
Identical sequences remain separate observations. No population assignment is
inferred. inspect reports source, exact membership and dimensions without
printing DNA or performing inference. At most 64 samples, 500000 columns and 2 MiB
including metadata are accepted; original sequences must have equal lengths.

All estimates share complete-column deletion across both populations. Complete
multiallelic columns are excluded; complete invariant columns are retained.
Within-population pi uses unordered unequal pairs divided by n(n-1)/2 and then
retained sites. Dxy uses unequal cross-population pairs divided by nA*nB and
retained sites. Hudson F_ST is the ratio of pooled between-minus-mean-within
components to pooled between components. Population means are equally weighted.
Negative estimates remain negative; zero between diversity is unavailable.
No site/window F_ST values are averaged, alleles collapsed, migration inferred,
or confidence interval, p-value, ancestry or selection label manufactured.

--start/--end are zero-based half-open ORIGINAL alignment columns; provide both
or neither. Windows start at regular steps until the first reaches the selected
end; the last can be truncated. Step defaults to width and cannot exceed it.
At most 1024 windows; overlapping windows and linked sites are not independent
replicates. The whole interval pools each selected original column once.

JSON retains the full original alignment, assignments, masks, settings and
results. Replay recomputes the complete experiment and takes no scientific
overrides. tsv includes every interval and numerator/denominator; sites includes
every selected original column, both allele counts and components; assignments
exports exact sample membership. TSV coordinates are 1-based inclusive and
missing numeric values are blank. alignment-fasta restores exact original bytes.
Saved JSON is limited to 10 MiB; full text exports to 128 MiB, never truncated.

Use - for stdin; output defaults to stdout. New output files use owner-only
permissions and never replace an existing file or link. Ctrl-C cancels reading,
worker computation and output. An interrupted write may leave a partial new file.
`;
const cancelled = () => new DOMException('Population comparison cancelled.', 'AbortError');
const check = (signal?: AbortSignal) => { if (signal?.aborted) throw cancelled(); };
const same = (a: unknown, b: unknown) => JSON.stringify(analysisJson(a)) === JSON.stringify(analysisJson(b));
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(analysisJson(value))).digest('hex');
function bounded(content: unknown, limit: number): asserts content is string {
  if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > limit) throw new Error(`Input or complete export exceeds the ${limit}-byte limit.`);
}
export function parsePopulationDifferentiationCommand(args: string[]): PopulationDifferentiationCommand | null {
  const { values, positionals, tokens } = parseArgs({ args, strict: true, allowPositionals: true, tokens: true, options: {
    name: { type: 'string' }, 'source-kind': { type: 'string' }, 'source-reference': { type: 'string' }, 'source-version': { type: 'string' },
    license: { type: 'string' }, 'alignment-method': { type: 'string' }, 'alignment-reference': { type: 'string' },
    homologous: { type: 'boolean' }, haploid: { type: 'boolean' }, sampling: { type: 'string' },
    'population-a': { type: 'string' }, 'population-a-description': { type: 'string' }, 'samples-a': { type: 'string' },
    'population-b': { type: 'string' }, 'population-b-description': { type: 'string' }, 'samples-b': { type: 'string' },
    start: { type: 'string' }, end: { type: 'string' }, 'window-columns': { type: 'string' }, 'step-columns': { type: 'string' },
    format: { type: 'string' }, output: { type: 'string' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help || !args.length) return null;
  const flags = tokens.filter(token => token.kind === 'option').map(token => token.name);
  if (new Set(flags).size !== flags.length) throw new Error('Options must be supplied once.');
  const [operation, input] = positionals;
  if (positionals.length !== 2 || !['prepare', 'inspect', 'analyze', 'replay'].includes(operation)) throw new Error('Expected population-differentiation prepare|inspect|analyze|replay INPUT; use --help.');
  if (!input.trim() || Object.values(values).some(value => typeof value === 'string' && (!value.trim() || /[\u0000-\u001f\u007f-\u009f]/.test(value)))) throw new Error('Paths and values require nonempty printable text.');
  const output = values.output === '-' ? undefined : values.output;
  const metadataKeys = ['name', 'source-kind', 'source-reference', 'source-version', 'license', 'alignment-method', 'alignment-reference', 'homologous', 'haploid', 'sampling',
    'population-a', 'population-a-description', 'samples-a', 'population-b', 'population-b-description', 'samples-b'];
  const allowed = operation === 'prepare' ? [...metadataKeys, 'output'] : operation === 'inspect' ? ['output']
    : operation === 'replay' ? ['format', 'output'] : ['start', 'end', 'window-columns', 'step-columns', 'format', 'output'];
  if (flags.some(key => !allowed.includes(key))) throw new Error(operation === 'replay' ? 'Replay cannot override saved inputs or analysis settings.' : `Unsupported option for ${operation}.`);
  if (operation === 'prepare') {
    for (const key of metadataKeys.filter(key => key !== 'license')) if (values[key as keyof typeof values] === undefined) throw new Error(`prepare requires --${key}.`);
    if (!['local', 'external', 'demo'].includes(values['source-kind']!)) throw new Error('--source-kind must be local, external or demo.');
    return { operation, input, output, metadata: { name: values.name!,
      source: { kind: values['source-kind'] as PopulationDifferentiationInput['source']['kind'], reference: values['source-reference']!, version: values['source-version']!, license: values.license ?? null },
      alignment: { homologous: true, method: values['alignment-method']!, reference: values['alignment-reference']! },
      sampling: { unit: 'haploid-genomes', description: values.sampling! },
      populations: [{ id: values['population-a']!, description: values['population-a-description']!, samples: values['samples-a']!.split(',').map(id => id.trim()) },
        { id: values['population-b']!, description: values['population-b-description']!, samples: values['samples-b']!.split(',').map(id => id.trim()) }] } };
  }
  if (operation === 'inspect') return { operation, input, output };
  const format = values.format ?? 'json';
  if (!['json', 'tsv', 'sites', 'assignments', 'alignment-fasta'].includes(format)) throw new Error('--format must be json, tsv, sites, assignments or alignment-fasta.');
  if (operation === 'replay') return { operation, input, output, format: format as Format };
  if ((values.start === undefined) !== (values.end === undefined)) throw new Error('Supply both --start and --end or neither.');
  const options: Partial<PopulationDifferentiationOptions> = {};
  for (const [flag, field] of [['start', 'start'], ['end', 'end'], ['window-columns', 'windowColumns'], ['step-columns', 'stepColumns']] as const) {
    const value = values[flag]; if (value === undefined) continue;
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < (field === 'start' ? 0 : 1)
      || Number(value) > POPULATION_DIFFERENTIATION_LIMITS.columns) throw new Error(`--${flag} requires an in-bounds integer alignment column/count.`);
    options[field] = Number(value);
  }
  return { operation: 'analyze', input, output, format: format as Format, ...(Object.keys(options).length ? { options } : {}) };
}
const parsed = (content: string) => validatePopulationDifferentiationInput(JSON.parse(content.replace(/^\uFEFF/, '')));
function prepared(job: Extract<PopulationDifferentiationJob, { operation: 'prepare' }>): PopulationDifferentiationInput {
  return validatePopulationDifferentiationInput({ format: 'phage-explorer-population-differentiation', version: 1, ...job.metadata,
    alignment: { ...job.metadata.alignment, fasta: job.content } });
}
function inspect(input: PopulationDifferentiationInput) {
  const samples = parseAlignedDNA(input.alignment.fasta, 2);
  return { format: 'phage-explorer-population-differentiation-inspection', version: 1, name: input.name, source: input.source, sampling: input.sampling,
    alignment: { homologous: true, method: input.alignment.method, reference: input.alignment.reference },
    populations: input.populations.map(population => ({ ...population, sampleSize: population.samples.length })),
    sampleSize: samples.length, columns: samples[0].sequence.length, inputSha256: digest(input), analysisPerformed: false };
}
function exported(experiment: PopulationDifferentiationExperiment, format: Format): string {
  if (format === 'json') return serializeAnalysisRecord(experiment.record) + '\n';
  if (format === 'tsv') return exportPopulationDifferentiationTsv(experiment);
  if (format === 'sites') return exportPopulationDifferentiationSitesTsv(experiment);
  if (format === 'assignments') return exportPopulationAssignmentsTsv(experiment);
  if (format === 'alignment-fasta') return experiment.input.alignment.fasta;
  throw new Error('Unsupported population comparison export.');
}
export async function executePopulationDifferentiationJob(job: PopulationDifferentiationJob): Promise<PopulationDifferentiationJobResult> {
  if (!job || typeof job !== 'object' || !['prepare', 'inspect', 'analyze', 'replay'].includes(job.operation)) throw new Error('Invalid population comparison operation.');
  bounded(job.content, job.operation === 'replay' ? POPULATION_DIFFERENTIATION_LIMITS.recordBytes : POPULATION_DIFFERENTIATION_LIMITS.inputBytes);
  const allowed = job.operation === 'prepare' ? ['operation', 'content', 'metadata'] : job.operation === 'inspect' ? ['operation', 'content']
    : job.operation === 'analyze' ? ['operation', 'content', 'options', 'format'] : ['operation', 'content', 'format'];
  if (Object.keys(job).some(key => !allowed.includes(key))) throw new Error('Unsupported population job fields; replay cannot override settings.');
  let content: string, recordJson: string | null = null;
  if (job.operation === 'prepare') { const input = prepared(job); content = JSON.stringify(input) + '\n'; bounded(content, POPULATION_DIFFERENTIATION_LIMITS.inputBytes); }
  else if (job.operation === 'inspect') content = JSON.stringify(inspect(parsed(job.content)), null, 2) + '\n';
  else {
    const experiment = job.operation === 'replay' ? await replayPopulationDifferentiationExperiment(job.content)
      : await createPopulationDifferentiationExperiment(parsed(job.content), job.options);
    recordJson = serializeAnalysisRecord(experiment.record); content = exported(experiment, job.format);
  }
  bounded(content, EXPORT_BYTES);
  return { operation: job.operation, requestSha256: digest(job), content, recordJson, verified: job.operation === 'replay' };
}
async function checkedResult(job: PopulationDifferentiationJob, value: PopulationDifferentiationJobResult): Promise<string> {
  if (!value || value.operation !== job.operation || value.requestSha256 !== digest(job) || value.verified !== (job.operation === 'replay')) throw new Error('Unbound population comparison worker response.');
  bounded(value.content, EXPORT_BYTES);
  if (job.operation === 'prepare' || job.operation === 'inspect') {
    const expected = job.operation === 'prepare' ? prepared(job) : inspect(parsed(job.content));
    if (value.recordJson !== null || !same(JSON.parse(value.content), expected)) throw new Error('Worker returned different population input or inspection.');
    return value.content;
  }
  bounded(value.recordJson, POPULATION_DIFFERENTIATION_LIMITS.recordBytes);
  const record = await parseAnalysisRecord(value.recordJson, { methodId: POPULATION_DIFFERENTIATION_METHOD.id, methodVersion: POPULATION_DIFFERENTIATION_METHOD.version });
  const input = validatePopulationDifferentiationInput(record.inputs[0]?.data), options = resolvePopulationDifferentiationOptions(record.parameters, inspect(input).columns);
  const experiment = await validatePopulationDifferentiationExperiment({ input, options, record, result: record.fields.differentiation?.value as unknown as PopulationDifferentiationExperiment['result'] });
  if (job.operation === 'replay') {
    if (serializeAnalysisRecord(JSON.parse(job.content.replace(/^\uFEFF/, ''))) !== serializeAnalysisRecord(record)) throw new Error('Worker returned a different saved population experiment.');
  } else if (!same(parsed(job.content), input) || !same(resolvePopulationDifferentiationOptions(job.options, experiment.result.alignmentColumns), options)) throw new Error('Worker returned different population assignments or analysis settings.');
  if (value.content !== exported(experiment, job.format)) throw new Error('Population export differs from its accepted evidence.');
  return value.content;
}
declare const PHAGE_POPULATION_DIFFERENTIATION_WORKER: string | undefined;
export function runPopulationDifferentiationJob(job: PopulationDifferentiationJob, signal?: AbortSignal): Promise<PopulationDifferentiationJobResult> {
  if (signal?.aborted) return Promise.reject(cancelled());
  return new Promise((resolve, reject) => {
    const worker = new Worker(typeof PHAGE_POPULATION_DIFFERENTIATION_WORKER === 'string' ? new URL(PHAGE_POPULATION_DIFFERENTIATION_WORKER, import.meta.url)
      : new URL('../workers/population-differentiation-worker.ts', import.meta.url));
    let settled = false;
    const finish = (error?: Error, value?: PopulationDifferentiationJobResult) => {
      if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort);
      void worker.terminate().catch(() => {}); if (error) reject(error); else resolve(value!);
    };
    const abort = () => finish(cancelled());
    const timer = setTimeout(() => finish(new Error('Population worker exceeded two minutes; select a shorter original interval.')), 120000);
    worker.on('message', message => {
      if (signal?.aborted) { abort(); return; }
      if (message?.kind === 'result') finish(undefined, message.result);
      else if (message?.kind === 'error' && typeof message.message === 'string') finish(new Error(message.message));
      else finish(new Error('Unexpected population worker response.'));
    });
    worker.on('error', error => finish(error instanceof Error ? error : new Error(String(error))));
    worker.on('exit', code => finish(new Error(`Population worker exited before returning evidence (${code}).`)));
    signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) { abort(); return; }
    try { worker.postMessage(job); } catch (cause) { finish(cause instanceof Error ? cause : new Error(String(cause))); }
  });
}
async function readFile(path: string, maximum: number, signal?: AbortSignal): Promise<string> {
  check(signal); const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maximum) throw new Error('Input must be a regular file within the size limit; use - for stdin.');
    const bytes = Buffer.alloc(maximum + 1); let offset = 0;
    while (offset < bytes.length) { check(signal); const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset); if (!bytesRead) break; offset += bytesRead; }
    if (offset > maximum) throw new Error('Input grew beyond its permitted size.');
    check(signal); return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, offset));
  } finally { await handle.close(); }
}
function readStdin(stream: Readable, maximum: number, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false, bytes = 0; const chunks: Buffer[] = [];
    const finish = (error?: Error) => {
      if (settled) return; settled = true; stream.pause(); stream.off('data', data); stream.off('end', end); stream.off('error', fail); stream.off('close', closed); signal?.removeEventListener('abort', abort);
      if (error) reject(error); else { try { resolve(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks, bytes))); } catch (cause) { reject(cause); } }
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
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => { if (settled) return; settled = true; signal?.removeEventListener('abort', abort); if (error) reject(error); else resolve(); };
    const abort = () => finish(cancelled()), fail = (error: Error) => { stream.off('error', fail); finish(error); };
    stream.once('error', fail); signal?.addEventListener('abort', abort, { once: true });
    try { stream.write(content, error => { if (error) finish(error); else { stream.off('error', fail); finish(); } }); }
    catch (cause) { stream.off('error', fail); finish(cause instanceof Error ? cause : new Error(String(cause))); }
    if (signal?.aborted) abort();
  });
}
export async function runPopulationDifferentiationCommand(args: string[], io: PopulationDifferentiationIO): Promise<number> {
  let command: PopulationDifferentiationCommand | null;
  const report = (cause: unknown) => writeStream(io.stderr, 'Population comparison: ' + stripVTControlCharacters(cause instanceof Error ? cause.message : String(cause)).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ') + '\n', io.signal).catch(() => {});
  try { command = parsePopulationDifferentiationCommand(args); } catch (cause) { await report(cause); return io.signal?.aborted ? 130 : 2; }
  try {
    check(io.signal); if (!command) { await writeStream(io.stdout, POPULATION_DIFFERENTIATION_HELP, io.signal); return 0; }
    const destination = command.output ? resolve(command.output) : undefined;
    if (destination) { let exists = true; try { await lstat(destination); } catch (cause) { if ((cause as NodeJS.ErrnoException).code === 'ENOENT') exists = false; else throw cause; }
      if (exists) throw new Error('Output already exists; choose a new file.'); }
    const maximum = command.operation === 'replay' ? POPULATION_DIFFERENTIATION_LIMITS.recordBytes : POPULATION_DIFFERENTIATION_LIMITS.inputBytes;
    const content = command.input === '-' ? await readStdin(io.stdin, maximum, io.signal) : await readFile(command.input, maximum, io.signal); check(io.signal);
    const job: PopulationDifferentiationJob = command.operation === 'prepare' ? { operation: 'prepare', content, metadata: command.metadata }
      : command.operation === 'inspect' ? { operation: 'inspect', content } : command.operation === 'analyze'
        ? { operation: 'analyze', content, options: command.options, format: command.format } : { operation: 'replay', content, format: command.format };
    await writeStream(io.stderr, `Population comparison: ${command.operation === 'replay' ? 'recomputing saved assignments and statistics' : command.operation === 'analyze' ? 'counting within and between population differences' : 'validating attributed population input'}\n`, io.signal);
    const result = await (io.execute ?? runPopulationDifferentiationJob)(job, io.signal); check(io.signal);
    const output = await checkedResult(job, result); check(io.signal);
    if (destination) await writeFile(destination, output, { encoding: 'utf8', flag: 'wx', mode: 0o600, signal: io.signal }); else await writeStream(io.stdout, output, io.signal);
    check(io.signal); return 0;
  } catch (cause) { await report(cause); return io.signal?.aborted || cause instanceof Error && cause.name === 'AbortError' ? 130 : 1; }
}
export async function runPopulationDifferentiationProcess(args: string[]): Promise<void> {
  const controller = new AbortController(); let terminated = false;
  const interrupt = () => controller.abort(), terminate = () => { terminated = true; controller.abort(); };
  process.on('SIGINT', interrupt); process.on('SIGTERM', terminate);
  try { const code = await runPopulationDifferentiationCommand(args, { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr, signal: controller.signal });
    process.exitCode = code === 130 && terminated ? 143 : code;
  } finally { process.off('SIGINT', interrupt); process.off('SIGTERM', terminate); process.stdin.pause(); }
  if (controller.signal.aborted) process.exit(terminated ? 143 : 130);
}
