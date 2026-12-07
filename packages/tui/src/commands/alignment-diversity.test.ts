import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { Readable, Writable, PassThrough } from 'node:stream';
import { mkdtemp, readFile, writeFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseAlignmentDiversityCommand, runAlignmentDiversityCommand, executeAlignmentDiversityJob,
  runAlignmentDiversityJob, type AlignmentDiversityIO } from './alignment-diversity';
import { replayAlignmentDiversityExperiment, exportAlignmentDiversityTsv, exportAlignmentDiversitySpectrumTsv, exportAlignmentDiversitySitesTsv } from '../../../core/src/analysis/alignment-diversity';

const fasta = '\uFEFF>a\r\nAAAAAAAA\r\n>b\r\nACAAAAAA\r\n>c\r\nACCAAAAA\r\n>d\r\nGCCAAAAA\r\n';
const metadata = ['--name', 'Four sampled genomes', '--source-kind', 'demo', '--source-reference', 'Hand-counted fixture', '--source-version', '1',
  '--alignment-method', 'Synthetic columns', '--alignment-reference', 'Declared homologous positions', '--homologous', '--haploid', '--sampling', 'Four independent synthetic haploid observations'];
async function invoke(args: string[], source = '', extra: Partial<AlignmentDiversityIO> = {}) {
  let stdout = '', stderr = '';
  const code = await runAlignmentDiversityCommand(args, { stdin: Readable.from([Buffer.from(source)]),
    stdout: new Writable({ write(chunk, _encoding, next) { stdout += chunk.toString(); next(); } }),
    stderr: new Writable({ write(chunk, _encoding, next) { stderr += chunk.toString(); next(); } }), ...extra });
  return { code, stdout, stderr };
}
async function prepared() {
  const value = await invoke(['prepare', '-', ...metadata], fasta); assert.equal(value.code, 0, value.stderr); return value.stdout;
}

test('actual native worker prepares exact BOM/CRLF FASTA, inspects, calculates all exports and freshly replays', async () => {
  const input = await prepared(); assert.equal(JSON.parse(input).alignment.fasta, fasta);
  const inspection = await invoke(['inspect', '-'], input); assert.equal(inspection.code, 0, inspection.stderr);
  const info = JSON.parse(inspection.stdout); assert.equal(info.sampleSize, 4); assert.equal(info.columns, 8); assert.equal(info.analysisPerformed, false);
  assert.equal('fasta' in info.alignment, false); assert.equal('result' in info, false);
  const calculated = await invoke(['analyze', '-', '--window-columns', '4', '--step-columns', '2'], input);
  assert.equal(calculated.code, 0, calculated.stderr);
  const experiment = await replayAlignmentDiversityExperiment(calculated.stdout);
  assert.equal(experiment.input.alignment.fasta, fasta); assert.equal(experiment.result.sampleSize, 4);
  assert.equal(experiment.result.overall.segregatingSites, 3); assert.equal(experiment.result.overall.nucleotideDiversity, 5 / 24);
  assert.deepEqual(experiment.result.overall.foldedSpectrum, [2, 1]); assert.equal(experiment.result.windows.length, 3);
  for (const [format, expected] of [['json', calculated.stdout], ['tsv', exportAlignmentDiversityTsv(experiment)],
    ['sfs', exportAlignmentDiversitySpectrumTsv(experiment)], ['sites', exportAlignmentDiversitySitesTsv(experiment)], ['alignment-fasta', fasta]]) {
    const replayed = await invoke(['replay', '-', '--format', format], calculated.stdout);
    assert.equal(replayed.code, 0, replayed.stderr); assert.equal(replayed.stdout, expected);
  }
}, 20000);

test('public command options preserve zero-based original intervals and explicit multiallelic exclusion', async () => {
  const input = JSON.parse(await prepared()); input.alignment.fasta = '>a\nAAAAA\n>b\nACAAA\n>c\nAGCAA\n>d\nGCCAA\n';
  const value = await invoke(['analyze', '-', '--start', '1', '--end', '5', '--window-columns', '3', '--step-columns', '2', '--multiallelic', 'exclude'], JSON.stringify(input));
  assert.equal(value.code, 0, value.stderr);
  const experiment = await replayAlignmentDiversityExperiment(value.stdout);
  assert.deepEqual(experiment.options, { start: 1, end: 5, windowColumns: 3, stepColumns: 2, missing: 'complete', multiallelic: 'exclude' });
  assert.equal(experiment.result.columnStates, 'XRRR'); assert.equal(experiment.result.overall.retainedColumns, 3);
  assert.deepEqual(experiment.result.windows.map(row => [row.start, row.end]), [[1, 4], [3, 5]]);
});

test('a supported 500 kb conserved alignment exports every original site beyond the JSON-record byte limit', async () => {
  const input = JSON.parse(await prepared());
  input.alignment.fasta = ['a', 'b', 'c', 'd'].map(id => `>${id}\n${'A'.repeat(500000)}\n`).join('');
  const value = await invoke(['analyze', '-', '--format', 'sites'], JSON.stringify(input));
  assert.equal(value.code, 0, value.stderr); assert.ok(Buffer.byteLength(value.stdout) > 10 * 1024 * 1024);
  assert.match(value.stdout, /\n1\tretained\t4\t0\t0\t0\t0\n/); assert.ok(value.stdout.endsWith('500000\tretained\t4\t0\t0\t0\t0\n'));
  assert.equal(value.stdout.split('\n').filter(line => /^\d+\t/.test(line)).length, 500000);
}, 15000);

test('output files are exclusive, owner-only and recover the exact source', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'phage-diversity-')), source = join(directory, 'aligned.fasta'), output = join(directory, 'input.json');
  await writeFile(source, fasta);
  const result = await invoke(['prepare', source, ...metadata, '--output', output]); assert.equal(result.code, 0, result.stderr); assert.equal(result.stdout, '');
  assert.equal(JSON.parse(await readFile(output, 'utf8')).alignment.fasta, fasta); assert.equal((await stat(output)).mode & 0o777, 0o600);
  const again = await invoke(['prepare', source, ...metadata, '--output', output]); assert.equal(again.code, 1); assert.equal(again.stdout, '');
  assert.equal(JSON.parse(await readFile(output, 'utf8')).alignment.fasta, fasta);
});

test('invalid, repeated or scientifically overriding flags fail before accepting output', async () => {
  assert.equal(parseAlignmentDiversityCommand(['--help']), null);
  for (const args of [
    ['prepare', '-', ...metadata.filter(flag => flag !== '--haploid')],
    ['prepare', '-', ...metadata, '--homologous'],
    ['inspect', '-', '--multiallelic', 'exclude'], ['analyze', '-', '--start', '1'],
    ['analyze', '-', '--window-columns', '1.5'], ['analyze', '-', '--step-columns', '0'],
    ['analyze', '-', '--multiallelic', 'major-alleles'], ['replay', '-', '--start', '0', '--end', '8'],
    ['replay', '-', '--format', 'png'], ['analyze', '-', '--output', 'one', '--output', 'two'],
  ]) { assert.throws(() => parseAlignmentDiversityCommand(args), Error, args.join(' ')); }
  const invalid = await invoke(['analyze', '-'], '{"format":"phage-explorer-alignment-diversity"}'); assert.equal(invalid.code, 1); assert.equal(invalid.stdout, '');
  const input = await prepared();
  const bounds = await invoke(['analyze', '-', '--end', '9', '--start', '0'], input); assert.equal(bounds.code, 1); assert.equal(bounds.stdout, '');
  const malformedUtf8 = await invoke(['inspect', '-'], '', { stdin: Readable.from([Buffer.from([0xff, 0xfe])]) });
  assert.equal(malformedUtf8.code, 1); assert.equal(malformedUtf8.stdout, '');
});

test('fresh replay rejects changed evidence and unknown saved claims', async () => {
  const input = await prepared(), result = await invoke(['analyze', '-'], input); assert.equal(result.code, 0);
  const record = JSON.parse(result.stdout); record.inventedPopulationInference = 'proven positive selection';
  const unknown = await invoke(['replay', '-'], JSON.stringify(record)); assert.equal(unknown.code, 1); assert.equal(unknown.stdout, '');
  record.fields.diversity.value.overall.segregatingSites++;
  const altered = await invoke(['replay', '-'], JSON.stringify(record)); assert.equal(altered.code, 1); assert.equal(altered.stdout, '');
});

test('bound response checks reject wrong source, result and exported text without stdout', async () => {
  const input = await prepared();
  for (const mutate of [
    (value: Awaited<ReturnType<typeof executeAlignmentDiversityJob>>) => { value.requestSha256 = '0'.repeat(64); },
    (value: Awaited<ReturnType<typeof executeAlignmentDiversityJob>>) => { value.content += 'fabricated'; },
    (value: Awaited<ReturnType<typeof executeAlignmentDiversityJob>>) => { value.verified = true; },
  ]) {
    const result = await invoke(['analyze', '-'], input, { execute: async job => { const value = await executeAlignmentDiversityJob(job); mutate(value); return value; } });
    assert.equal(result.code, 1); assert.equal(result.stdout, '');
  }
});

test('cancellation stops stdin, workers and late executor results before publication', async () => {
  const pendingInput = new PassThrough(), controller = new AbortController();
  const running = invoke(['inspect', '-'], '', { stdin: pendingInput, signal: controller.signal });
  controller.abort(); const stopped = await running; assert.equal(stopped.code, 130); assert.equal(stopped.stdout, '');
  const input = await prepared(), abortWorker = new AbortController();
  abortWorker.abort(); await assert.rejects(runAlignmentDiversityJob({ operation: 'analyze', content: input, format: 'json' }, abortWorker.signal), { name: 'AbortError' });
  const late = new AbortController(); let complete: (() => void) | undefined;
  const run = invoke(['analyze', '-'], input, { signal: late.signal, execute: async job => {
    const value = await executeAlignmentDiversityJob(job); await new Promise<void>(resolve => { complete = resolve; }); return value;
  } });
  while (!complete) await new Promise(resolve => setTimeout(resolve, 1));
  late.abort(); complete(); const cancelled = await run; assert.equal(cancelled.code, 130); assert.equal(cancelled.stdout, '');
});
