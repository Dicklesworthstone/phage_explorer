import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeCodonReferenceCommand, parseCodonReferenceCommand } from '../../../scripts/codon-reference';
import { createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord } from '../../core/src/analysis-result';

const original = 'LOCUS       PAIRS 15 bp DNA linear\nACCESSION   PAIRS\nFEATURES             Location/Qualifiers\n'
  + '     CDS             1..15\n                     /locus_tag="pair-gene"\nORIGIN\n        1 atgaaaaaaaagtaa\n//\n';
const entrypoint = fileURLToPath(new URL('./index.tsx', import.meta.url));
async function execute(args: string[]) {
  const command = parseCodonReferenceCommand(args);
  if (command.type === 'help') throw new Error('Expected a computation');
  return executeCodonReferenceCommand(command);
}
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'phage-pair-reference-'));
  const genome = join(directory, 'source.gb'), corpus = join(directory, 'corpus.json'), result = join(directory, 'pairs.json');
  await writeFile(genome, original);
  await execute(['build-reference', '--genome', genome, '--output', corpus, '--name', 'Pair count fixture',
    '--organism', 'Synthetic arithmetic', '--citation', 'Hand-counted triplets and adjacencies', '--reference-version', '1', '--genetic-code', '1']);
  return { directory, genome, corpus, result };
}
function native(directory: string, args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entrypoint, ...args], { cwd: directory,
      env: { ...process.env, PHAGE_EXPLORER_DB_PATH: join(directory, 'no-catalog.db'), PHAGE_DB_PATH: join(directory, 'no-catalog.db') },
      stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timeout = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Codon-pair executable timed out')); }, 20000);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', value => { stdout += value; }); child.stderr.on('data', value => { stderr += value; });
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.once('close', code => { clearTimeout(timeout); resolve({ code, stdout, stderr }); });
  });
}

describe('source-backed codon-pair commands', () => {
  it('scores actual source adjacencies, verifies saved evidence and exports complete tables', async () => {
    const f = await fixture();
    const made = await execute(['analyze-pairs', '--genome', f.genome, '--reference', f.corpus, '--output', f.result]);
    // ATG AAA AAA AAG: observed pairs are MK=1 and KK=2. K uses AAA:AAG=2:1.
    const expected = (Math.log(3 / 2) + Math.log(9 / 8) + Math.log(9 / 4)) / 3;
    assert.equal(made.method, 'reference-codon-pair-adaptation'); assert.equal(made.scoredPairs, 3);
    assert(Math.abs(Number(made.cpb) - expected) < 1e-12);
    const saved = await readFile(f.result, 'utf8');
    const fresh = await execute(['verify', '--experiment', f.result]);
    assert.equal(fresh.resultId, made.resultId); assert.equal(fresh.verified, true);
    const table = join(f.directory, 'evidence.tsv');
    assert.equal((await execute(['export-pairs', '--experiment', f.result, '--output', table])).resultId, made.resultId);
    const text = await readFile(table, 'utf8');
    assert(text.includes('AAAAAG\tKK\t1\t')); assert(text.includes('unobserved-pair'));
    assert(text.includes('pair-gene')); assert(text.includes('NA'));
    await assert.rejects(execute(['export-pairs', '--experiment', f.result, '--output', table]), /EEXIST/);
    assert.equal(await readFile(f.result, 'utf8'), saved);
  });

  it('does not infer adjacency from count-only references or accept an ignored smoothing option', async () => {
    const f = await fixture(), counts = join(f.directory, 'counts.json');
    await execute(['export-reference', '--experiment', f.corpus, '--output', counts]);
    await assert.rejects(execute(['analyze-pairs', '--genome', f.genome, '--reference', counts, '--output', f.result]), /full source-backed|Count-only/);
    await assert.rejects(access(f.result));
    assert.throws(() => parseCodonReferenceCommand(['analyze-pairs', '--genome', f.genome, '--reference', f.corpus,
      '--output', f.result, '--zero-count', '0.5']), /Unsupported/);
  });

  it('rejects rehashed false pair scores before creating an export', async () => {
    const f = await fixture();
    await execute(['analyze-pairs', '--genome', f.genome, '--reference', f.corpus, '--output', f.result]);
    const record = await parseAnalysisRecord(await readFile(f.result, 'utf8'));
    const { format: _format, version: _version, cacheKey: _key, resultId: _id, ...source } = record;
    const rows = source.fields.referencePairs.value as Array<{ cps: number | null }>;
    rows.find(row => row.cps !== null)!.cps = 100;
    const forged = join(f.directory, 'forged.json'), output = join(f.directory, 'must-not-exist.tsv');
    await writeFile(forged, serializeAnalysisRecord(await createAnalysisRecord(source)));
    await assert.rejects(execute(['export-pairs', '--experiment', forged, '--output', output]), /Recomputed/);
    await assert.rejects(access(output));
  });

  it('runs the real native dispatcher and generic workflow replay without a database', async () => {
    const f = await fixture();
    const made = await native(f.directory, ['codon-reference', 'analyze-pairs', '--genome', f.genome,
      '--reference', f.corpus, '--output', f.result]);
    assert.equal(made.code, 0, made.stderr); assert.equal(made.stderr, '');
    const summary = JSON.parse(made.stdout); assert.equal(summary.scoredGenes, 1);
    assert(!made.stdout.includes('atgaaaaaaaagtaa'));
    const verified = await native(f.directory, ['codon-reference', 'verify', '--experiment', f.result]);
    assert.equal(verified.code, 0, verified.stderr); assert.equal(JSON.parse(verified.stdout).resultId, summary.resultId);
    const output = join(f.directory, 'replayed.json'), table = join(f.directory, 'workflow.tsv');
    for (const [format, destination] of [['json', output], ['tsv', table]]) {
      const replay = await native(f.directory, ['workflow', 'replay-experiment', '--input', f.result, '--output', destination, '--format', format]);
      assert.equal(replay.code, 0, replay.stderr); assert.equal(JSON.parse(replay.stdout).resultId, summary.resultId);
    }
    assert.equal(await readFile(output, 'utf8'), await readFile(f.result, 'utf8'));
    assert((await readFile(table, 'utf8')).includes('Reference codon pairs'));
    assert(!(await readdir(f.directory)).some(name => name.endsWith('.db')));
  }, 60000);
});
