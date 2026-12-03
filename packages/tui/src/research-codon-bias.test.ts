import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importLocalGenomes } from '../../core/src/genome-import';
import { parseAnnotatedCodonBiasRecord, exportAnnotatedCodonBiasTsv } from '../../core/src/analysis/codon-bias';
import { parseWorkflowCommand, researchWorkflowMain, runTerminalResearchWorker, type TerminalWorker } from '../../../scripts/research-workflow';
import { executeTerminalResearchRequest, terminalAnalysisRequestSha256, validateTerminalResearchRequest,
  type TerminalResearchRequest, type TerminalResearchResult } from './research-replay.worker';

// Plus transcript: ATG TTT TTC TTT TAA. Minus: GTG TTC TTC TTT TAG.
// Six elongation codons have TTT=3, TTC=3, GC=1/6 and GC3=1/2.
const sequence = 'CC' + 'ATGTTTTTCTTTTAA' + 'CCC' + 'CTAAAAGAAGAACAC' + 'CC';
const genbank = 'LOCUS       PRIVATE 37 bp DNA linear\nACCESSION   PRIVATE\nFEATURES             Location/Qualifiers\n'
  + '     CDS             join(3..8,9..17)\n                     /locus_tag="plus"\n                     /transl_table=11\n'
  + '     CDS             complement(join(21..26,27..35))\n                     /locus_tag="minus"\n                     /transl_table=11\n'
  + '     CDS             3..17\n                     /locus_tag="excluded"\n                     /pseudo\n'
  + 'ORIGIN\n        1 ' + sequence.toLowerCase() + '\n//\n';
const request = (content = genbank): Extract<TerminalResearchRequest, { type: 'analyze-experiment' }> => ({
  type: 'analyze-experiment', content, contentId: null, analysis: { method: 'annotated-codon-bias' }, outputFormat: 'json',
});
const run = (value: TerminalResearchRequest) => runTerminalResearchWorker(value, new AbortController().signal);
async function cli(args: string[], options: Parameters<typeof researchWorkflowMain>[3] = {}) {
  let output = '', error = '';
  const code = await researchWorkflowMain(args, text => { output += text; }, text => { error += text; }, options);
  return { code, output, error };
}
/** Inject only the transport reply; numerical oracles use the real native worker. */
class ReplyWorker extends EventEmitter {
  terminations = 0;
  constructor(private readonly reply: TerminalResearchResult) { super(); }
  postMessage() { queueMicrotask(() => this.emit('message', this.reply)); }
  terminate() { this.terminations++; return Promise.resolve(0); }
}

describe('native annotated-CDS codon-bias authoring', () => {
  it('uses source annotations exclusively and refuses unrelated settings', () => {
    const args = ['analyze-experiment', '--input', 'genomes.gb', '--method', 'annotated-codon-bias'];
    const parsed = parseWorkflowCommand(args); assert(parsed.type === 'analyze-experiment');
    assert.deepEqual(parsed.analysis, { method: 'annotated-codon-bias' }); assert.equal(parsed.contentId, null);
    for (const flags of [['--window', '3'], ['--bins', '2'], ['--topology', 'linear'], ['--encoding', 'gc'],
      ['--enzymes', 'EcoRI'], ['--compare-record', 'a'.repeat(64)], ['--record', 'PRIVATE'], ['--format', 'tsv']]) {
      assert.throws(() => parseWorkflowCommand([...args, ...flags]));
    }
    assert.throws(() => validateTerminalResearchRequest({ ...request(), analysis: { method: 'annotated-codon-bias', geneticCode: 11 } }));
    const original = terminalAnalysisRequestSha256(request());
    assert.notEqual(original, terminalAnalysisRequestSha256(request(genbank.replaceAll('/transl_table=11', '/transl_table=4'))));
    assert.notEqual(original, terminalAnalysisRequestSha256({ ...request(), contentId: 'a'.repeat(64) }));
  });

  it('counts exact joined and reverse CDS in a real worker and preserves every imported annotation', async () => {
    const result = await run(request()); assert(result.type === 'experiment-analyzed');
    const parsed = await parseAnnotatedCodonBiasRecord(result.recordJson!);
    const imported = (await importLocalGenomes({ name: 'workflow-input', text: genbank })).genomes[0];
    assert.equal(parsed.request.sequence, sequence);
    assert.deepEqual(parsed.request.genes, imported.phage.genes);
    const analysis = parsed.record.fields.analysis.value as unknown as {
      groups: Array<{ codonCounts: Record<string, number>; gcContent: number; gc3Content: number;
        genes: Array<{ segments: Array<{ start: number; end: number; strand: string }> }> }>;
      excludedCds: Array<{ reasons: string[] }>;
    };
    assert.equal(analysis.groups[0].codonCounts.TTT, 3); assert.equal(analysis.groups[0].codonCounts.TTC, 3);
    assert.equal(analysis.groups[0].gcContent, 1 / 6); assert.equal(analysis.groups[0].gc3Content, 0.5);
    assert.deepEqual(analysis.groups[0].genes.map(gene => gene.segments), [
      [{ start: 2, end: 8, strand: '+' }, { start: 8, end: 17, strand: '+' }],
      [{ start: 26, end: 35, strand: '-' }, { start: 20, end: 26, strand: '-' }],
    ]);
    assert.match(analysis.excludedCds[0].reasons.join(' '), /pseudo/);
    assert.deepEqual(result.report.summary, { kind: 'annotated-codon-bias', annotatedCds: 3, includedCds: 2,
      excludedCds: 1, senseCodons: 6, geneticCodes: [11] });
    assert.equal(result.recordJson, result.exportText); assert(!JSON.stringify(result.report).includes(sequence));
    const empty = await run(request('>unannotated\nATGTTTTTCTAA\n')); assert(empty.type === 'experiment-analyzed');
    assert.deepEqual(empty.report.summary, { kind: 'annotated-codon-bias', annotatedCds: 0, includedCds: 0,
      excludedCds: 0, senseCodons: 0, geneticCodes: [] });
  });

  it('requires exact content selection when records share DNA/accession but differ in annotations', async () => {
    const alternate = genbank.replaceAll('/transl_table=11', '/transl_table=4'), content = genbank + alternate;
    const { genomes } = await importLocalGenomes({ name: 'workflow-input', text: content });
    assert.equal(genomes.length, 2); assert.equal(genomes[0].sequence, genomes[1].sequence);
    const contentId = genomes[1].phage.localGenome!.contentId;
    assert.notEqual(contentId, genomes[0].phage.localGenome!.contentId);
    await assert.rejects(run(request(content)), /Select exactly one genome/);
    const result = await run({ ...request(content), contentId }); assert(result.type === 'experiment-analyzed');
    assert.equal(result.report.genome.contentId, contentId);
    assert.deepEqual(result.report.summary?.kind === 'annotated-codon-bias' ? result.report.summary.geneticCodes : null, [4]);
    const selected = (await parseAnnotatedCodonBiasRecord(result.recordJson!)).request;
    assert.deepEqual(selected.genes, genomes[1].phage.genes);
    await assert.rejects(run({ ...request(content.replaceAll('/transl_table=4', '/transl_table=25')), contentId }), /Select exactly one genome/);
  });

  it('rejects same-sequence annotation substitution and changed projections even for summary-only work', async () => {
    const alternate = genbank.replaceAll('/transl_table=11', '/transl_table=4');
    for (const outputFormat of ['json', 'tsv', 'none'] as const) {
      const submitted = { ...request(), outputFormat }, original = await executeTerminalResearchRequest(submitted);
      const changed = await executeTerminalResearchRequest({ ...submitted, content: alternate });
      assert(original.type === 'experiment-analyzed'); assert(changed.type === 'experiment-analyzed');
      // Retain a plausible original file, selection and settings report while
      // substituting a complete valid record with altered translation tables.
      const forged = { ...original, recordJson: changed.recordJson, exportText: changed.exportText,
        report: { ...original.report, cacheKey: changed.report.cacheKey, resultId: changed.report.resultId,
          summary: changed.report.summary } };
      const worker = new ReplyWorker(forged);
      await assert.rejects(runTerminalResearchWorker(submitted, new AbortController().signal, undefined,
        () => worker as unknown as TerminalWorker), /differs from the selected source, annotations/);
      assert.equal(worker.terminations, 1);
      const missing = { ...original }; delete missing.recordJson;
      await assert.rejects(runTerminalResearchWorker(submitted, new AbortController().signal, undefined,
        () => new ReplyWorker(missing) as unknown as TerminalWorker), /missing complete worker record/);
    }
    const submitted = { ...request(), outputFormat: 'tsv' as const }, original = await executeTerminalResearchRequest(submitted);
    assert(original.type === 'experiment-analyzed');
    await assert.rejects(runTerminalResearchWorker(submitted, new AbortController().signal, undefined,
      () => new ReplyWorker({ ...original, exportText: 'invented\t0\n' }) as unknown as TerminalWorker), /complete experiment/);
  });

  it('authors replayable JSON and identical fresh/replayed TSV through the actual CLI worker path', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'phage-cds-bias-'));
    const input = join(directory, 'source.gb'), json = join(directory, 'bias.json');
    const table = join(directory, 'counts.tsv'), replayed = join(directory, 'replayed.tsv');
    await writeFile(input, genbank, { flag: 'wx', mode: 0o600 });
    const args = ['analyze-experiment', '--input', input, '--method', 'annotated-codon-bias'];
    const made = await cli([...args, '--output', json]); assert.equal(made.code, 0, made.error);
    assert.equal(JSON.parse(made.output).summary.includedCds, 2);
    assert(!made.output.includes(sequence));
    const content = await readFile(json, 'utf8'), record = (await parseAnnotatedCodonBiasRecord(content)).record;
    const direct = await cli([...args, '--output', table, '--format', 'tsv']); assert.equal(direct.code, 0, direct.error);
    const replay = await cli(['replay-experiment', '--input', json, '--output', replayed, '--format', 'tsv']);
    assert.equal(replay.code, 0, replay.error);
    assert.equal(await readFile(table, 'utf8'), exportAnnotatedCodonBiasTsv(record));
    assert.equal(await readFile(replayed, 'utf8'), await readFile(table, 'utf8'));
    const summaryOnly = await cli(args); assert.equal(summaryOnly.code, 0, summaryOnly.error);
    assert.equal(JSON.parse(summaryOnly.output).summary.senseCodons, 6);
    const badOutput = join(directory, 'not-created.tsv');
    const valid = await executeTerminalResearchRequest({ ...request(), outputFormat: 'tsv' }); assert(valid.type === 'experiment-analyzed');
    const failed = await cli([...args, '--output', badOutput, '--format', 'tsv'], {
      createWorker: () => new ReplyWorker({ ...valid, exportText: 'invented\t0\n' }) as unknown as TerminalWorker,
    });
    assert.notEqual(failed.code, 0);
    await assert.rejects(stat(badOutput), { code: 'ENOENT' });
    const help = await cli(['--help']);
    assert.match(help.output, /--method annotated-codon-bias/); assert.match(help.output, /No method-specific flags or code overrides/);
  });
});
