import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { importLocalGenomes } from '../packages/core/src/genome-import';
import { parseAnalysisRecord } from '../packages/core/src/analysis-result';
import { resolveGenomicSignatureOptions, replayGenomicSignatureExperiment } from '../packages/core/src/analysis/genomic-signature-experiment';
import { executeTerminalResearchRequest, terminalGenomicSignatureRequestSha256, validateTerminalResearchRequest,
  type TerminalResearchRequest, type TerminalResearchResult } from '../packages/tui/src/research-replay.worker';
import { executeWorkflowCommand, parseWorkflowCommand, runTerminalResearchWorker,
  type TerminalWorker, type WorkflowRuntime } from './research-workflow';

// Independently known orthogonal composition vectors. With k=1 and no reverse
// complements, the three fitted vectors have two eigenvalues 1/2 and distances sqrt(2).
const cohort = '>A private label\r\nAAAA\r\n>C private label\r\nCCCC\r\n>G private label\r\nGGGG\r\n>empty kmer source\r\nNNNN\r\n';
const options = resolveGenomicSignatureOptions({ k: 1, includeReverseComplement: false });
const request = (outputFormat: Extract<TerminalResearchRequest, { type: 'analyze-signature' }>['outputFormat'] = 'json'):
  Extract<TerminalResearchRequest, { type: 'analyze-signature' }> => ({ type: 'analyze-signature', content: cohort, contentIds: null, options, outputFormat });
async function cli(args: string[], runtime?: WorkflowRuntime) {
  const parsed = parseWorkflowCommand(args); assert.notEqual(parsed.type, 'help');
  return executeWorkflowCommand(parsed as Exclude<typeof parsed, { type: 'help' }>, runtime);
}
class ReplyWorker extends EventEmitter {
  terminations = 0;
  constructor(private readonly reply: TerminalResearchResult) { super(); }
  postMessage() { queueMicrotask(() => this.emit('message', this.reply)); }
  terminate() { this.terminations++; return Promise.resolve(0); }
}

describe('native genomic signature authoring', () => {
  it('parses complete explicit options and rejects ambiguous cohorts or unrelated flags', () => {
    const parsed = parseWorkflowCommand(['analyze-signature', '--input', 'cohort.fa']);
    assert.equal(parsed.type, 'analyze-signature');
    if (parsed.type !== 'analyze-signature') return;
    assert.deepEqual(parsed.options, resolveGenomicSignatureOptions());
    assert.equal(parsed.contentIds, null);
    for (const extra of [['--k', '0'], ['--k', '7'], ['--reverse-complement', 'yes'], ['--components', '4'],
      ['--tolerance', 'NaN'], ['--tolerance', '0'], ['--max-iterations', '1001'], ['--format', 'matrix'],
      ['--record', 'a'.repeat(64)], ['--records', ['a'.repeat(64), 'b'.repeat(64), 'a'.repeat(64)].join(',')]]) {
      assert.throws(() => parseWorkflowCommand(['analyze-signature', '--input', 'cohort.fa', ...extra]));
    }
    assert.throws(() => validateTerminalResearchRequest({ ...request(), options: { k: 1 } }), /every|all effective/);
  });

  it('inspects and fits plain/gzip cohorts with identical identities and useful complete exports', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'phage-native-signature-'));
    const plain = join(directory, 'cohort.fa'), compressed = join(directory, 'extensionless');
    await writeFile(plain, '\uFEFF' + cohort);
    await writeFile(compressed, gzipSync('\uFEFF' + cohort));
    const base = ['--k', '1', '--reverse-complement', 'false'];
    const inspection = await cli(['inspect-signature', '--input', plain, ...base]) as { usableGenomes: number; canFit: boolean; genomes: unknown[] };
    assert.equal(inspection.usableGenomes, 3); assert.equal(inspection.canFit, true); assert.equal(inspection.genomes.length, 4);
    assert.deepEqual(await cli(['inspect-signature', '--input', compressed, ...base]), inspection);
    const json = join(directory, 'result.json');
    const report = await cli(['analyze-signature', '--input', plain, ...base, '--output', json]) as {
      resultId: string; summary: { genomes: number; projectedGenomes: number; excludedPhageIds: number[]; eigenvalues: number[] } };
    assert.equal(report.summary.genomes, 4); assert.equal(report.summary.projectedGenomes, 3); assert.equal(report.summary.excludedPhageIds.length, 1);
    assert.ok(Math.abs(report.summary.eigenvalues[0] - .5) < 1e-10); assert.ok(Math.abs(report.summary.eigenvalues[1] - .5) < 1e-10);
    assert.equal(JSON.stringify(report).includes('AAAA'), false);
    const saved = await readFile(json, 'utf8'), experiment = await replayGenomicSignatureExperiment(saved);
    assert.equal(experiment.record.resultId, report.resultId);
    assert.deepEqual(experiment.sources.map(source => source.sequence).sort(), ['AAAA', 'CCCC', 'GGGG', 'NNNN']);
    for (const neighborhood of experiment.neighborhoods) for (const neighbor of neighborhood.neighbors) {
      assert.ok(Math.abs(neighbor.featureDistance - Math.SQRT2) < 1e-12);
    }
    for (const format of ['json', 'tsv', 'matrix', 'fasta'] as const) {
      const file = join(directory, 'compressed-' + format);
      const actual = await cli(['analyze-signature', '--input', compressed, ...base, '--format', format, '--output', file]) as { resultId: string };
      assert.equal(actual.resultId, report.resultId);
      const text = await readFile(file, 'utf8');
      if (format === 'json') assert.equal(text, saved);
      else if (format === 'tsv') {
        const rows = text.split('\n').filter(line => line.startsWith('genome\t'));
        assert.equal(rows.length, 4); assert.match(text, /No counted k-mers/);
        assert.match(text, /feature_distance\tplot_distance/);
      } else if (format === 'matrix') {
        const rows = text.split('\n').filter(line => /^[ACGT]\t/.test(line));
        assert.equal(rows.length, 4);
        assert.ok(Math.abs(Number(rows[0].split('\t')[1]) - 1 / 3) < 1e-7);
        assert.equal(Number(rows[3].split('\t')[1]), 0);
      } else {
        for (const sequence of ['AAAA', 'CCCC', 'GGGG', 'NNNN']) assert.ok(text.includes(sequence));
      }
      if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
    }
  }, 30_000);

  it('selects exact content IDs and reports unavailable PCA without discarding ambiguous sequences', async () => {
    const { genomes } = await importLocalGenomes({ name: 'cohort.fa', text: cohort });
    const contentIds = [genomes[0], genomes[1], genomes[3]].map(genome => genome.phage.localGenome!.contentId);
    const result = await runTerminalResearchWorker({ ...request(), contentIds }, new AbortController().signal);
    assert.equal(result.type, 'signature-analyzed'); if (result.type !== 'signature-analyzed') return;
    const saved = await parseAnalysisRecord(result.recordJson);
    assert.equal(saved.inputs.length, 3); assert.equal(saved.fields.pca.kind, 'unavailable');
    assert.deepEqual(saved.inputs.map(input => (input.data as { sequence: string }).sequence).sort(), ['AAAA', 'CCCC', 'NNNN']);
    const unexpected = { ...request(), contentIds: [contentIds[0], contentIds[1], 'f'.repeat(64)] };
    await assert.rejects(runTerminalResearchWorker(unexpected, new AbortController().signal, undefined,
      () => assert.fail('Missing cohort reached worker allocation')), /captured/);
  });

  it('rejects substituted cohorts and export text at the worker boundary before any result is accepted', async () => {
    const submitted = request('matrix'), original = await executeTerminalResearchRequest(submitted);
    assert.equal(original.type, 'signature-analyzed'); if (original.type !== 'signature-analyzed') return;
    const alternate = await executeTerminalResearchRequest({ ...submitted, content: cohort.replace('AAAA', 'TTTT') });
    assert.equal(alternate.type, 'signature-analyzed'); if (alternate.type !== 'signature-analyzed') return;
    for (const [reply, reason] of [
      [{ ...alternate, inputFileSha256: original.inputFileSha256, requestSha256: terminalGenomicSignatureRequestSha256(submitted) }, /exact selected cohort/],
      [{ ...original, exportText: 'invented\t0\n' }, /export differs/],
    ] as const) {
      const worker = new ReplyWorker(reply);
      await assert.rejects(runTerminalResearchWorker(submitted, new AbortController().signal, undefined,
        () => worker as unknown as TerminalWorker), reason);
      assert.equal(worker.terminations, 1);
    }
  });

  it('preserves existing files and creates nothing for invalid sources or cancellation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'phage-signature-exclusive-'));
    const input = join(directory, 'input.fa'), existing = join(directory, 'existing.json'), output = join(directory, 'new.json');
    await writeFile(input, cohort); await writeFile(existing, 'keep existing');
    const args = ['analyze-signature', '--input', input, '--k', '1', '--output'];
    await assert.rejects(cli([...args, existing]), /exist/i);
    assert.equal(await readFile(existing, 'utf8'), 'keep existing');
    if (process.platform !== 'win32') {
      const link = join(directory, 'link.json'); await symlink(existing, link);
      await assert.rejects(cli([...args, link]), /exist/i);
      assert.equal(await readFile(existing, 'utf8'), 'keep existing');
    }
    await writeFile(input, '>Only one\nACGT\n');
    await assert.rejects(cli([...args, output], { createWorker: () => assert.fail('Invalid cohort reached worker') }), /3–256/);
    await assert.rejects(stat(output), { code: 'ENOENT' });
    const controller = new AbortController(); controller.abort(new DOMException('Stopped test', 'AbortError'));
    await assert.rejects(cli([...args, output], { signal: controller.signal }), /Stopped test/);
    await assert.rejects(stat(output), { code: 'ENOENT' });
  }, 30_000);
});
