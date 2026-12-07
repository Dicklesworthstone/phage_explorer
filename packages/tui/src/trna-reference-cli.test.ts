import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getGeneticCode } from '../../core/src/codons';
import { parseAnalysisRecord, createAnalysisRecord, serializeAnalysisRecord } from '../../core/src/analysis-result';
import { replayAnalysisRecord } from '../../core/src/analysis-replay';
import { executeCodonReferenceCommand, parseCodonReferenceCommand, codonReferenceMain } from '../../../scripts/codon-reference';

function suppliedReference() {
  const codons = Object.fromEntries(Object.entries(getGeneticCode(11).codons).filter(([, aa]) => aa !== '*' && aa !== 'M')
    .map(([codon]) => [codon, [] as Array<{ trnaId: string; efficiency: number }>]));
  codons.AAA = [{ trnaId: 'lys-UUU', efficiency: 1 }];
  codons.AAG = [{ trnaId: 'lys-UUU', efficiency: 0.25 }, { trnaId: 'lys-CUU', efficiency: 0.5 }];
  return { format: 'phage-explorer-trna-reference', version: 1, name: 'Synthetic CLI reference', organism: 'Synthetic', geneticCode: 11,
    source: { citation: 'Numerical control, not a biological reference', version: '1', units: 'gene-copies', copyNumberDefinition: 'Synthetic literal copies' },
    isoacceptors: [{ id: 'lys-UUU', anticodon: 'UUU', aminoAcid: 'K', geneCopies: 4 }, { id: 'lys-CUU', anticodon: 'CUU', aminoAcid: 'K', geneCopies: 2 }],
    decoding: { citation: 'Explicit synthetic matrix', version: '1', codons }, zeroWeightPolicy: 'unavailable' };
}
const genome = 'LOCUS       TRNA_QUERY 12 bp DNA linear\nACCESSION   TRNA_QUERY\nFEATURES             Location/Qualifiers\n'
  + '     CDS             1..12\n                     /transl_table=11\nORIGIN\n        1 atgaaaaagtaa\n//\n';
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'phage-trna-cli-'));
  const paths = { query: join(dir, 'query.gb'), reference: join(dir, 'trna.json'), output: join(dir, 'experiment.json'), dir };
  await writeFile(paths.query, genome); await writeFile(paths.reference, JSON.stringify(suppliedReference()));
  return paths;
}

describe('source-backed tRNA native workflow', () => {
  it('parses the explicit analysis and evidence export without accepting CAI zero options', () => {
    assert.deepEqual(parseCodonReferenceCommand(['analyze-trna', '--genome', 'q.gb', '--reference', 't.json', '--output', 'e.json', '--gene-ids', '1']),
      { type: 'analyze-trna', genomePath: 'q.gb', referencePath: 't.json', outputPath: 'e.json', geneIds: [1] });
    assert.deepEqual(parseCodonReferenceCommand(['export-trna', '--experiment', 'e.json', '--output', 'e.tsv']),
      { type: 'export-trna', experimentPath: 'e.json', outputPath: 'e.tsv' });
    assert.throws(() => parseCodonReferenceCommand(['analyze-trna', '--genome', 'q.gb', '--reference', 't.json', '--output', 'e.json', '--zero-count', '0.5']), /Unsupported/);
  });

  it('imports real files, analyzes, privately saves, auto-verifies and exports replayable evidence', async () => {
    const paths = await fixture(); let stdout = '', stderr = '';
    assert.equal(await codonReferenceMain(['analyze-trna', '--genome', paths.query, '--reference', paths.reference, '--output', paths.output],
      value => { stdout += value; }, value => { stderr += value; }), 0);
    assert.equal(stderr, ''); const summary = JSON.parse(stdout);
    assert.equal(summary.method, 'reference-trna-adaptation'); assert(Math.abs(summary.tai - Math.SQRT1_2) < 1e-14);
    assert.equal(summary.scoredCodons, 2); assert.equal(summary.scoredGenes, 1);
    assert(!stdout.includes('ATGAAAAAGTAA')); assert(!stdout.includes('isoacceptors'));
    assert.equal((await stat(paths.output)).mode & 0o777, 0o600);
    const content = await readFile(paths.output, 'utf8');
    const copy = join(paths.dir, 'verified.json');
    const verified = await executeCodonReferenceCommand({ type: 'verify', experimentPath: paths.output, outputPath: copy });
    assert.equal(verified.verified, true); assert.equal(verified.resultId, summary.resultId);
    assert.equal(await readFile(copy, 'utf8'), content);
    const outputPath = join(paths.dir, 'evidence.tsv');
    await executeCodonReferenceCommand({ type: 'export-trna', experimentPath: paths.output, outputPath });
    const table = await readFile(outputPath, 'utf8');
    assert(table.includes('AAA')); assert(table.includes('lys-UUU')); assert(table.includes('TRNA_QUERY'));
    const generic = await replayAnalysisRecord('\uFEFF' + content, 'tsv');
    assert.deepEqual(generic.formats, ['json', 'tsv']); assert.equal(generic.exportText, table);
    assert.equal((await replayAnalysisRecord(content, 'json')).exportText, content);
    await assert.rejects(executeCodonReferenceCommand({ type: 'export-trna', experimentPath: paths.output, outputPath }), /EEXIST/);
  });

  it('preserves unavailable missing-reference results through file and replay boundaries', async () => {
    const paths = await fixture(), reference = suppliedReference(); delete reference.decoding.codons.TGC;
    await writeFile(paths.reference, JSON.stringify(reference));
    const result = await executeCodonReferenceCommand({ type: 'analyze-trna', genomePath: paths.query, referencePath: paths.reference,
      outputPath: paths.output, geneIds: null });
    assert.equal(result.tai, null); assert.equal(result.scoredGenes, 0);
    const verified = await executeCodonReferenceCommand({ type: 'verify', experimentPath: paths.output });
    assert.equal(verified.tai, null); assert.equal(verified.resultId, result.resultId);
  });

  it('rejects a rehashed false numerical claim before creating verification or table output', async () => {
    const paths = await fixture();
    await executeCodonReferenceCommand({ type: 'analyze-trna', genomePath: paths.query, referencePath: paths.reference,
      outputPath: paths.output, geneIds: null });
    const record = await parseAnalysisRecord(await readFile(paths.output, 'utf8'));
    record.fields.summary.value = { ...(record.fields.summary.value as Record<string, unknown>), tai: 0.99 };
    const forged = await createAnalysisRecord({ method: record.method, seed: record.seed, inputs: record.inputs,
      parameters: record.parameters, references: record.references, fields: record.fields });
    const falsePath = join(paths.dir, 'false.json'); await writeFile(falsePath, serializeAnalysisRecord(forged));
    for (const type of ['verify', 'export-trna'] as const) {
      const outputPath = join(paths.dir, type + '.out');
      await assert.rejects(executeCodonReferenceCommand({ type, experimentPath: falsePath, outputPath }));
      await assert.rejects(stat(outputPath), /ENOENT/);
    }
  });
});
