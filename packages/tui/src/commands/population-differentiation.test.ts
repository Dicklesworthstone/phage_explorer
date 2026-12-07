import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { Readable, Writable, PassThrough } from 'node:stream';
import { mkdtemp, readFile, writeFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parsePopulationDifferentiationCommand, runPopulationDifferentiationCommand, executePopulationDifferentiationJob,
  runPopulationDifferentiationJob, type PopulationDifferentiationIO } from './population-differentiation';
import { replayPopulationDifferentiationExperiment, exportPopulationDifferentiationTsv,
  exportPopulationDifferentiationSitesTsv, exportPopulationAssignmentsTsv } from '../../../core/src/analysis/population-differentiation';

const fasta = '\ufeff>a\r\nAAA\r\n>b\r\nCAA\r\n>c\r\nACA\r\n>d\r\nCCA\r\n';
const metadata = ['--name', 'Two sampled populations', '--source-kind', 'demo', '--source-reference', 'Hand-counted fixture', '--source-version', '1',
  '--alignment-method', 'Synthetic columns', '--alignment-reference', 'Declared homologous positions', '--homologous', '--haploid', '--sampling', 'Four synthetic haploid observations',
  '--population-a', 'A', '--population-a-description', 'First sampled group', '--samples-a', 'a,b',
  '--population-b', 'B', '--population-b-description', 'Second sampled group', '--samples-b', 'c,d'];
async function invoke(args: string[], source = '', extra: Partial<PopulationDifferentiationIO> = {}) {
  let stdout = '', stderr = '';
  const code = await runPopulationDifferentiationCommand(args, { stdin: Readable.from([Buffer.from(source)]),
    stdout: new Writable({ write(chunk, _encoding, next) { stdout += chunk.toString(); next(); } }),
    stderr: new Writable({ write(chunk, _encoding, next) { stderr += chunk.toString(); next(); } }), ...extra });
  return { code, stdout, stderr };
}
async function prepared() { const result = await invoke(['prepare', '-', ...metadata], fasta); assert.equal(result.code, 0, result.stderr); return result.stdout; }

test('actual native workers prepare exact source and groups, inspect, calculate and freshly replay every export', async () => {
  const input = await prepared(); assert.equal(JSON.parse(input).alignment.fasta, fasta);
  const inspection = await invoke(['inspect', '-'], input); assert.equal(inspection.code, 0, inspection.stderr);
  const info = JSON.parse(inspection.stdout); assert.equal(info.sampleSize, 4); assert.equal(info.columns, 3); assert.equal(info.analysisPerformed, false);
  assert.deepEqual(info.populations.map((population: { samples: string[] }) => population.samples), [['a', 'b'], ['c', 'd']]);
  assert.equal('fasta' in info.alignment, false);
  const calculated = await invoke(['analyze', '-', '--window-columns', '1'], input); assert.equal(calculated.code, 0, calculated.stderr);
  const experiment = await replayPopulationDifferentiationExperiment(calculated.stdout);
  assert.deepEqual(experiment.result.windows.map(row => row.fst.value), [-1, 1, null]);
  assert.equal(experiment.result.overall.fst.value, 1 / 3); assert.equal(experiment.result.overall.dxy, .5);
  for (const [format, expected] of [['json', calculated.stdout], ['tsv', exportPopulationDifferentiationTsv(experiment)],
    ['sites', exportPopulationDifferentiationSitesTsv(experiment)], ['assignments', exportPopulationAssignmentsTsv(experiment)], ['alignment-fasta', fasta]]) {
    const replayed = await invoke(['replay', '-', '--format', format], calculated.stdout); assert.equal(replayed.code, 0, replayed.stderr); assert.equal(replayed.stdout, expected);
  }
}, 20000);

test('public interval controls retain original coordinate exclusions and truncated windows', async () => {
  const input = JSON.parse(await prepared()); input.alignment.fasta = '>a\nAAAAAA\n>b\nCAAAAN\n>c\nACGAAA\n>d\nCCCAAA\n';
  const value = await invoke(['analyze', '-', '--start', '1', '--end', '6', '--window-columns', '3', '--step-columns', '2'], JSON.stringify(input));
  assert.equal(value.code, 0, value.stderr); const experiment = await replayPopulationDifferentiationExperiment(value.stdout);
  assert.equal(experiment.result.columnStates, 'RXRRM'); assert.equal(experiment.result.overall.retainedColumns, 3);
  assert.deepEqual(experiment.result.windows.map(row => [row.start, row.end]), [[1, 4], [3, 6]]);
  assert.equal(experiment.options.multiallelic, 'exclude');
});

test('native prepare requires complete assignments and outputs exclusive owner-only files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'phage-populations-')), source = join(directory, 'aligned.fasta'), output = join(directory, 'populations.json');
  await writeFile(source, fasta);
  const first = await invoke(['prepare', source, ...metadata, '--output', output]); assert.equal(first.code, 0, first.stderr); assert.equal(first.stdout, '');
  assert.equal(JSON.parse(await readFile(output, 'utf8')).alignment.fasta, fasta); assert.equal((await stat(output)).mode & 0o777, 0o600);
  const repeated = await invoke(['prepare', source, ...metadata, '--output', output]); assert.equal(repeated.code, 1); assert.equal(repeated.stdout, '');
  const invalid = metadata.map(value => value === 'c,d' ? 'b,d' : value);
  const wrong = await invoke(['prepare', '-', ...invalid], fasta); assert.equal(wrong.code, 1); assert.equal(wrong.stdout, ''); assert.match(wrong.stderr, /exactly one/);
});

test('replay rejects altered evidence and CLI rejects scientific overrides or malformed flags', async () => {
  assert.equal(parsePopulationDifferentiationCommand(['--help']), null);
  for (const args of [
    ['prepare', '-', ...metadata.filter(flag => flag !== '--haploid')], ['prepare', '-', ...metadata, '--homologous'],
    ['inspect', '-', '--window-columns', '1'], ['analyze', '-', '--start', '1'], ['analyze', '-', '--window-columns', '1.5'],
    ['analyze', '-', '--step-columns', '0'], ['analyze', '-', '--multiallelic', 'retain'],
    ['replay', '-', '--start', '0', '--end', '3'], ['replay', '-', '--format', 'png'],
  ]) assert.throws(() => parsePopulationDifferentiationCommand(args));
  const input = await prepared(), result = await invoke(['analyze', '-'], input); assert.equal(result.code, 0);
  const record = JSON.parse(result.stdout); record.fields.differentiation.value.overall.fst.value = .9;
  const altered = await invoke(['replay', '-'], JSON.stringify(record)); assert.equal(altered.code, 1); assert.equal(altered.stdout, '');
  const malformed = await invoke(['inspect', '-'], '', { stdin: Readable.from([Buffer.from([0xff, 0xfe])]) });
  assert.equal(malformed.code, 1); assert.equal(malformed.stdout, '');
});

test('worker binding and cancellation prevent unowned output', async () => {
  const input = await prepared();
  for (const mutate of [
    (value: Awaited<ReturnType<typeof executePopulationDifferentiationJob>>) => { value.requestSha256 = '0'.repeat(64); },
    (value: Awaited<ReturnType<typeof executePopulationDifferentiationJob>>) => { value.content += 'invented'; },
    (value: Awaited<ReturnType<typeof executePopulationDifferentiationJob>>) => { value.verified = true; },
  ]) {
    const result = await invoke(['analyze', '-'], input, { execute: async job => { const value = await executePopulationDifferentiationJob(job); mutate(value); return value; } });
    assert.equal(result.code, 1); assert.equal(result.stdout, '');
  }
  const controller = new AbortController(), pending = new PassThrough();
  const reading = invoke(['inspect', '-'], '', { stdin: pending, signal: controller.signal }); controller.abort();
  assert.equal((await reading).code, 130);
  await assert.rejects(runPopulationDifferentiationJob({ operation: 'analyze', content: input, format: 'json' }, controller.signal), { name: 'AbortError' });
  const late = new AbortController(); let complete: (() => void) | undefined;
  const running = invoke(['analyze', '-'], input, { signal: late.signal, execute: async job => {
    const value = await executePopulationDifferentiationJob(job); await new Promise<void>(resolve => { complete = resolve; }); return value;
  } });
  while (!complete) await new Promise(resolve => setTimeout(resolve, 1));
  late.abort(); complete(); const cancelled = await running; assert.equal(cancelled.code, 130); assert.equal(cancelled.stdout, '');
});
