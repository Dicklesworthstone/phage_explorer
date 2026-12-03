import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { importLocalGenomes } from '../../core/src/genome-import';
import { createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../../core/src/analysis-result';
import { PERIODICITY_METHOD, exportPeriodicityTsv, parsePeriodicityRecord, resolvePeriodicityOptions,
  type PeriodicityAnalysis, type PeriodicityOptions } from '../../core/src/analysis/periodicity';
import { executeTerminalResearchRequest, terminalAnalysisRequestSha256, validateTerminalResearchRequest,
  type TerminalAnalysis, type TerminalResearchRequest, type TerminalResearchResult } from './research-replay.worker';
import { parseWorkflowCommand, researchWorkflowMain, runTerminalResearchWorker,
  type TerminalWorker } from '../../../scripts/research-workflow';

const sequence = 'AT'.repeat(32) + 'N'.repeat(64);
const settings = (changes: Partial<PeriodicityOptions> = {}): Extract<TerminalAnalysis, { method: 'periodicity' }> => ({
  method: 'periodicity', ...resolvePeriodicityOptions({ windowSize: 64, stepSize: 64,
    minPeriod: 1, maxPeriod: 4, minValidPairs: 1, candidateThreshold: 0.75, maxTopPeriods: 4, ...changes }),
});
const request = (bases = sequence, changes: Partial<PeriodicityOptions> = {}): Extract<TerminalResearchRequest, { type: 'analyze-experiment' }> => ({
  type: 'analyze-experiment', content: `>private exact authoring source [topology=circular]\n${bases}\n`,
  contentId: null, analysis: settings(changes), outputFormat: 'json',
});
const flags = ['--method', 'periodicity', '--window', '64', '--step', '64', '--min-period', '1',
  '--max-period', '4', '--min-valid-pairs', '1', '--candidate-threshold', '0.75', '--max-top-periods', '4'];
const run = (value: TerminalResearchRequest) => runTerminalResearchWorker(value, new AbortController().signal);
async function cli(args: string[], options: Parameters<typeof researchWorkflowMain>[3] = {}) {
  let output = '', error = '';
  const code = await researchWorkflowMain(args, text => { output += text; }, text => { error += text; }, options);
  return { code, output, error };
}
/** Transport fixture only; numerical cases execute the real owned worker. */
class ReplyWorker extends EventEmitter {
  terminations = 0;
  constructor(private readonly reply: TerminalResearchResult) { super(); }
  postMessage() { queueMicrotask(() => this.emit('message', this.reply)); }
  terminate() { this.terminations++; return Promise.resolve(0); }
}
async function resign(record: AnalysisRecord): Promise<string> {
  return serializeAnalysisRecord(await createAnalysisRecord({ method: record.method, parameters: record.parameters,
    seed: record.seed, references: record.references, fields: record.fields,
    inputs: record.inputs.map(({ sha256: _hash, ...input }) => input) }));
}

describe('native fresh periodicity experiments', () => {
  it('resolves every core default, permits zero candidates and keeps flags method-specific', () => {
    const base = ['analyze-experiment', '--input', 'source.fa', '--method', 'periodicity'];
    const defaults = parseWorkflowCommand(base); assert(defaults.type === 'analyze-experiment');
    assert.deepEqual(defaults.analysis, { method: 'periodicity', ...resolvePeriodicityOptions() });
    const small = parseWorkflowCommand([...base, '--window', '2', '--max-candidates', '0', '--candidate-threshold', '.5']);
    assert(small.type === 'analyze-experiment');
    assert.deepEqual(small.analysis, { method: 'periodicity', ...resolvePeriodicityOptions({ windowSize: 2, maxCandidates: 0, candidateThreshold: 0.5 }) });
    for (const suffix of [['--encoding', 'GC'], ['--window', '1'], ['--step', '0'], ['--min-period', '2.5'],
      ['--min-period', '5', '--max-period', '4'], ['--window', '4', '--max-period', '4'], ['--min-valid-pairs', '0'],
      ['--candidate-threshold', 'NaN'], ['--candidate-threshold', '1.1'], ['--candidate-threshold', '-1'],
      ['--max-top-periods', '0'], ['--max-candidates', '-1'], ['--max-candidates', '1001'],
      ['--max-candidates', '0', '--max-candidates', '1'], ['--bins', '2'], ['--topology', 'linear'], ['--enzymes', 'none']]) {
      assert.throws(() => parseWorkflowCommand([...base, ...suffix]));
    }
    for (const method of ['gc-skew', 'dot-plot', 'pairwise-dot-plot', 'exact-repeats', 'restriction-digest']) {
      assert.throws(() => parseWorkflowCommand(['analyze-experiment', '--input', 'x', '--method', method, '--encoding', 'purine']));
    }
    assert.throws(() => parseWorkflowCommand(['replay-experiment', '--input', 'x', '--max-candidates', '0']));
  });

  it('requires a complete explicit worker contract and binds every option plus file and selection', () => {
    const original = request(), digest = terminalAnalysisRequestSha256(original);
    const alternatives: Partial<PeriodicityOptions>[] = [{ encoding: 'gc' }, { windowSize: 32 }, { stepSize: 32 },
      { minPeriod: 2 }, { maxPeriod: 3 }, { minValidPairs: 2 }, { candidateThreshold: 0.5 }, { maxTopPeriods: 3 }, { maxCandidates: 0 }];
    for (const changed of alternatives) assert.notEqual(digest, terminalAnalysisRequestSha256({ ...original, analysis: settings(changed) }));
    assert.notEqual(digest, terminalAnalysisRequestSha256({ ...original, content: original.content + '\n' }));
    assert.notEqual(digest, terminalAnalysisRequestSha256({ ...original, contentId: '0'.repeat(64) }));
    const missing = { ...settings() } as Partial<TerminalAnalysis>; delete (missing as Partial<PeriodicityOptions>).minValidPairs;
    for (const analysis of [missing, { ...settings(), unknown: true }, { ...settings(), minValidPairs: null },
      { ...settings(), stepSize: '64' }, { ...settings(), candidateThreshold: Infinity }]) {
      assert.throws(() => validateTerminalResearchRequest({ ...original, analysis }));
    }
  });

  it('computes literal AT/ambiguity cells in a real worker with exact imported source metadata', async () => {
    const submitted = request(), result = await run(submitted); assert(result.type === 'experiment-analyzed');
    const { record, request: captured } = await parsePeriodicityRecord(result.exportText!);
    const imported = (await importLocalGenomes({ name: 'workflow-input', text: submitted.content })).genomes[0];
    assert.deepEqual(captured.source, { name: imported.phage.name, accession: imported.phage.accession, source: 'local' });
    assert.equal(captured.sequence, sequence); assert.deepEqual(record.method, PERIODICITY_METHOD);
    const analysis = record.fields.analysis.value as unknown as PeriodicityAnalysis;
    // Purine AT alternation has negative odd-lag products and positive even-lag
    // products. The second complete window has no resolved pairs at any lag.
    assert.deepEqual(analysis.spectrum.values, [0, null, 1, null, 0, null, 1, null]);
    assert.deepEqual(analysis.spectrum.validPairs, [63, 0, 62, 0, 61, 0, 60, 0]);
    assert.deepEqual(analysis.spectrum.windowStarts, [0, 64]);
    assert.deepEqual(analysis.candidates, [{ period: 2, start: 0, end: 64, peakScore: 1 }]);
    assert.deepEqual(result.report.summary, { kind: 'periodicity', sampledWindows: 2, sampledLags: 4,
      totalCells: 8, availableCells: 4, unavailableCells: 4, rankedPeriods: 4,
      candidateCount: 1, retainedCandidates: 1, omittedCandidates: 0 });
    assert.equal(result.report.genome.resolvedBases, 64); assert.equal(result.report.genome.topology, 'circular');
    assert.equal(result.report.inputFileSha256, createHash('sha256').update(submitted.content).digest('hex'));
    assert.equal(result.recordJson, result.exportText); assert(!('verified' in result.report));
    assert(!JSON.stringify(result.report).includes(sequence)); assert(!JSON.stringify(result.report).includes('exact authoring source'));
    assert.match(result.report.interpretation, /Complete linear windows/);
  });

  it('keeps missing coverage, short-window results and an explicit zero-candidate cap', async () => {
    for (const submitted of [request('N'.repeat(128)), request('ACGT')]) {
      const result = await run(submitted); assert(result.type === 'experiment-analyzed');
      const summary = result.report.summary; assert(summary?.kind === 'periodicity');
      assert.equal(summary.availableCells, 0); assert.equal(summary.rankedPeriods, 0); assert.equal(summary.candidateCount, 0);
      const parsed = await parsePeriodicityRecord(result.recordJson!);
      assert.equal(parsed.request.options.windowSize, 64);
      if (submitted.content.includes('ACGT')) assert.equal(summary.sampledWindows, 0);
      else { assert.equal(summary.unavailableCells, 8); assert.equal(summary.sampledWindows, 2); }
    }
    const none = await run(request(sequence, { maxCandidates: 0 })); assert(none.type === 'experiment-analyzed');
    assert.deepEqual(none.report.summary, { kind: 'periodicity', sampledWindows: 2, sampledLags: 4,
      totalCells: 8, availableCells: 4, unavailableCells: 4, rankedPeriods: 4,
      candidateCount: 1, retainedCandidates: 0, omittedCandidates: 1 });
    const noneRecord = (await parsePeriodicityRecord(none.recordJson!)).record;
    assert.deepEqual((noneRecord.fields.analysis.value as unknown as PeriodicityAnalysis).candidates, []);
  });

  it('requires content-based selection across same-accession records and rejects stale selection', async () => {
    const content = '>same\n' + sequence + '\n>same\n' + 'G'.repeat(64) + '\n';
    const { genomes } = await importLocalGenomes({ name: 'workflow-input', text: content });
    await assert.rejects(run({ ...request(), content }), /Select exactly one/);
    const selected = { ...request(), content, contentId: genomes[1].phage.localGenome!.contentId };
    const result = await run(selected); assert(result.type === 'experiment-analyzed');
    assert.equal((await parsePeriodicityRecord(result.recordJson!)).request.sequence, 'G'.repeat(64));
    assert.equal(result.report.genome.contentId, selected.contentId);
    await assert.rejects(run({ ...selected, content: content.replace('G'.repeat(64), 'C'.repeat(64)) }), /Select exactly one/);
  });

  it('snapshots caller-owned source and options before importer hashing or worker dispatch', async () => {
    const submitted = request(), pending = run(submitted);
    submitted.content = '>replacement\nAAAA'; submitted.analysis = settings({ encoding: 'gc' });
    const result = await pending; assert(result.type === 'experiment-analyzed');
    const parsed = await parsePeriodicityRecord(result.recordJson!);
    assert.equal(parsed.request.sequence, sequence); assert.equal(parsed.request.options.encoding, 'purine');
  });

  it('rejects stale, mismatched and impossible worker reports before accepting any result', async () => {
    const submitted = request(), valid = await executeTerminalResearchRequest(submitted); assert(valid.type === 'experiment-analyzed');
    for (const change of [
      (r: typeof valid) => { r.report.requestSha256 = '0'.repeat(64); },
      (r: typeof valid) => { r.report.inputFileSha256 = '0'.repeat(64); },
      (r: typeof valid) => { r.report.method.version = '999'; },
      (r: typeof valid) => { r.report.parameters.encoding = 'gc'; },
      (r: typeof valid) => { r.report.genome.resolvedBases = 128; },
      (r: typeof valid) => { r.report.summary = undefined; },
      (r: typeof valid) => { if (r.report.summary?.kind === 'periodicity') r.report.summary.totalCells = 7; },
      (r: typeof valid) => { if (r.report.summary?.kind === 'periodicity') r.report.summary.availableCells = 9; },
      (r: typeof valid) => { if (r.report.summary?.kind === 'periodicity') r.report.summary.omittedCandidates = 1; },
      (r: typeof valid) => { delete r.recordJson; },
    ]) {
      const changed = structuredClone(valid); change(changed); const worker = new ReplyWorker(changed);
      await assert.rejects(runTerminalResearchWorker(submitted, new AbortController().signal, undefined,
        () => worker as unknown as TerminalWorker), /Unexpected/);
      assert.equal(worker.terminations, 1);
    }
  });

  it('rejects validly rehashed source substitution and substituted TSV even with plausible reports', async () => {
    const submitted = request(), valid = await executeTerminalResearchRequest(submitted); assert(valid.type === 'experiment-analyzed');
    const altered = await parseAnalysisRecord(valid.recordJson!);
    altered.inputs[0].description = 'Substituted source';
    (altered.inputs[0].data as { source: { name: string } }).source.name = 'Substituted source';
    const alteredText = await resign(altered), alteredRecord = await parseAnalysisRecord(alteredText);
    const forged = { ...valid, recordJson: alteredText, exportText: alteredText,
      report: { ...valid.report, cacheKey: alteredRecord.cacheKey, resultId: alteredRecord.resultId } };
    await assert.rejects(runTerminalResearchWorker(submitted, new AbortController().signal, undefined,
      () => new ReplyWorker(forged) as unknown as TerminalWorker), /differs from the selected source/);
    const tableRequest = { ...submitted, outputFormat: 'tsv' as const };
    const table = await executeTerminalResearchRequest(tableRequest); assert(table.type === 'experiment-analyzed');
    const directory = await mkdtemp(join(tmpdir(), 'phage-periodicity-forged-')), input = join(directory, 'source.fa'), output = join(directory, 'not-created.tsv');
    await writeFile(input, submitted.content);
    const failed = await cli(['analyze-experiment', '--input', input, ...flags, '--output', output, '--format', 'tsv'], {
      createWorker: () => new ReplyWorker({ ...table, exportText: 'invented\t0\n' }) as unknown as TerminalWorker,
    });
    assert.equal(failed.code, 1); assert.equal(failed.output, ''); assert.match(failed.error, /complete experiment/);
    await assert.rejects(stat(output), { code: 'ENOENT' });
  });

  it('authors and replays complete JSON/TSV with literal cells and never overwrites existing files', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'phage-periodicity-cli-')), input = join(directory, 'source.fa');
    const output = join(directory, 'record.json'), replay = join(directory, 'verified.json');
    const direct = join(directory, 'direct.tsv'), table = join(directory, 'verified.tsv');
    await writeFile(input, request().content);
    const made = await cli(['analyze-experiment', '--input', input, ...flags, '--output', output]); assert.equal(made.code, 0, made.error);
    for (const args of [['replay-experiment', '--input', output, '--output', replay],
      ['replay-experiment', '--input', output, '--output', table, '--format', 'tsv'],
      ['analyze-experiment', '--input', input, ...flags, '--output', direct, '--format', 'tsv']]) {
      const result = await cli(args); assert.equal(result.code, 0, result.error);
    }
    const saved = await readFile(output, 'utf8'); assert.equal(saved, await readFile(replay, 'utf8'));
    const tsv = await readFile(direct, 'utf8'); assert.equal(tsv, await readFile(table, 'utf8'));
    assert.equal(tsv, exportPeriodicityTsv((await parsePeriodicityRecord(saved)).record));
    assert.deepEqual(tsv.split('\n').filter(line => line && !line.startsWith('#')).slice(1), [
      '0\t64\t1\t63\t63\t0', '64\t128\t1\t0\t63\t',
      '0\t64\t2\t62\t62\t1', '64\t128\t2\t0\t62\t',
      '0\t64\t3\t61\t61\t0', '64\t128\t3\t0\t61\t',
      '0\t64\t4\t60\t60\t1', '64\t128\t4\t0\t60\t',
    ]);
    const refused = await cli(['analyze-experiment', '--input', input, ...flags, '--output', output]);
    assert.equal(refused.code, 1); assert.equal(refused.output, ''); assert.equal(await readFile(output, 'utf8'), saved);
    if (process.platform !== 'win32') assert.equal((await stat(output)).mode & 0o777, 0o600);
    const help = await cli(['--help']); assert.match(help.output, /workflow analyze-experiment --input genome.fa --method periodicity/);
    assert.match(help.output, /insufficient cells are null/);
  });

  it('rejects sequence, cell, work and serialized-record excess before worker allocation or output creation', async () => {
    for (const submitted of [request('A'.repeat(1_000_001)),
      request('A'.repeat(15000), { windowSize: 16, stepSize: 1, minPeriod: 1, maxPeriod: 15 }),
      request('A'.repeat(300000), { windowSize: 65536, stepSize: 65536, minPeriod: 1, maxPeriod: 1024 }),
      request('A'.repeat(18000), { windowSize: 16, stepSize: 1, minPeriod: 1, maxPeriod: 9 })]) {
      let allocated = 0;
      await assert.rejects(runTerminalResearchWorker(submitted, new AbortController().signal, undefined,
        () => { allocated++; throw new Error('Must not allocate a worker'); }), /1,000,000|matrix limit|work limit|record budget/);
      assert.equal(allocated, 0);
    }
    const directory = await mkdtemp(join(tmpdir(), 'phage-periodicity-limit-')), input = join(directory, 'source.fa'), output = join(directory, 'not-created.json');
    await writeFile(input, '>large\n' + 'A'.repeat(20002));
    const failed = await cli(['analyze-experiment', '--input', input, '--method', 'periodicity', '--window', '2', '--step', '1', '--output', output]);
    assert.equal(failed.code, 1); assert.equal(failed.output, ''); assert.match(failed.error, /matrix limit/);
    await assert.rejects(stat(output), { code: 'ENOENT' });
  });

  it('terminates an allocated worker on cancellation, publishes no output and permits a fresh retry', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'phage-periodicity-cancel-')), input = join(directory, 'source.fa'), output = join(directory, 'not-created.json');
    await writeFile(input, request().content);
    const controller = new AbortController(); let exited: Promise<number> | undefined;
    const cancelled = await cli(['analyze-experiment', '--input', input, ...flags, '--output', output], {
      signal: controller.signal, createWorker: () => {
        const worker = new Worker(new URL('./research-replay.worker.ts', import.meta.url));
        exited = new Promise(resolve => worker.once('exit', resolve));
        const send = worker.postMessage.bind(worker);
        worker.postMessage = value => { send(value); controller.abort(new DOMException('Cancelled', 'AbortError')); };
        return worker;
      },
    });
    assert.equal(cancelled.code, 130); assert.equal(cancelled.output, ''); assert(exited); await exited;
    await assert.rejects(stat(output), { code: 'ENOENT' });
    const retried = await cli(['analyze-experiment', '--input', input, ...flags]); assert.equal(retried.code, 0, retried.error);
  });
});
