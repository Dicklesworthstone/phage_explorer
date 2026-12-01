import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { gzipSync } from 'node:zlib';
import { importLocalGenomes } from '../../core/src/genome-import';

const entry = fileURLToPath(new URL('./index.tsx', import.meta.url));
async function command(args: string[], cwd: string) {
  const child = Bun.spawn([process.execPath, entry, ...args], { cwd, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
    env: { ...process.env, PHAGE_EXPLORER_DB_PATH: join(cwd, 'no-catalog.db') } });
  const [code, output, errors] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code, output, errors };
}

describe('paired GFF3 startup import', () => {
  it('requires explicit complementary paths and rejects ambiguous flags before catalog initialization', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'phage-startup-pair-flags-'));
    const help = await command(['--help'], directory);
    assert.equal(help.code, 0, help.errors);
    assert.match(help.output, /--import-gff3 ANNOTATIONS --import-fasta GENOMIC_FASTA/);
    assert.match(help.output, /genome-cds inspect\|prepare\|export\|replay/);
    for (const args of [
      ['--import-gff3', 'annotation.gff3'], ['--import-fasta', 'genomic.fna'],
      ['--import', 'one.gb', '--import-gff3', 'annotation.gff3', '--import-fasta', 'genomic.fna'],
      ['--import-gff3', '', '--import-fasta', 'genomic.fna'], ['--allow-accession-collisions'],
    ]) {
      const rejected = await command(args, directory);
      assert.equal(rejected.code, 1);
      assert.match(rejected.errors, /supplied together|not both|must not be empty|requires --import/);
      assert.ok(!rejected.errors.includes('Cannot use catalog'), 'flag validation precedes catalog selection');
    }
    assert.deepEqual(await readdir(directory), []);
  });

  it('starts the real explorer from a gzip pair without a catalog and exports both exact originals on normal exit', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'phage-startup-pair-'));
    const annotation = '\ufeff##gff-version 3\r\nPAIR\ttool\tCDS\t1\t9\t.\t-\t0\tID=reverse;transl_table=11\r\n';
    const sequence = '\ufeff>PAIR private startup genome\r\nTTATTTCAT\r\n';
    const gff = join(directory, 'annotations α.gff3.gz'), fasta = join(directory, 'genomic β.fna.gz'), saved = join(directory, 'portable.json');
    await writeFile(gff, gzipSync(annotation)); await writeFile(fasta, gzipSync(sequence));
    let output = '';
    const decoder = new TextDecoder();
    const child = Bun.spawn([process.execPath, entry, '--import-gff3', gff, '--import-fasta', fasta, '--no-catalog', '--export-bundle', saved], {
      cwd: directory, env: { ...process.env, PHAGE_EXPLORER_DB_PATH: join(directory, 'no-catalog.db') },
      terminal: { cols: 100, rows: 32, data: (_terminal, bytes) => { output += decoder.decode(bytes, { stream: true }); } },
    });
    const waitFor = async (predicate: () => boolean) => {
      const deadline = Date.now() + 8000;
      while (!predicate()) {
        if (Date.now() > deadline) throw new Error('Startup did not reach the expected terminal state: ' + stripVTControlCharacters(output).slice(-4000));
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    };
    try {
      await waitFor(() => stripVTControlCharacters(output).includes('PAIR private') && stripVTControlCharacters(output).includes('DNA Sequence') || child.exitCode !== null);
      assert.equal(child.exitCode, null, stripVTControlCharacters(output));
      child.terminal!.write('q');
      await waitFor(() => stripVTControlCharacters(output).includes('Press Esc or Q again to quit') || child.exitCode !== null);
      assert.equal(child.exitCode, null, stripVTControlCharacters(output));
      child.terminal!.write('q');
      await waitFor(() => child.exitCode !== null);
      assert.equal(await child.exited, 0, stripVTControlCharacters(output));
      assert.equal((await stat(saved)).mode & 0o777, 0o600);
      const restored = await importLocalGenomes({ name: 'portable.json', text: await readFile(saved, 'utf8') });
      assert.equal(restored.genomes.length, 1);
      assert.equal(restored.genomes[0].phage.localGenome!.format, 'gff3');
      assert.equal(restored.genomes[0].phage.genes[0].strand, '-');
      assert.deepEqual(JSON.parse(restored.genomes[0].original.text), { format: 'phage-explorer-gff3-source', version: 1,
        annotation: { name: 'annotations α.gff3.gz', text: annotation }, sequence: { name: 'genomic β.fna.gz', text: sequence } });
      assert.equal(restored.view?.contentId, restored.genomes[0].phage.localGenome!.contentId);
      assert.deepEqual((await readdir(directory)).sort(), ['annotations α.gff3.gz', 'genomic β.fna.gz', 'portable.json']);
      const retry = await command(['--import-gff3', gff, '--import-fasta', fasta, '--no-catalog', '--export-bundle', saved], directory);
      assert.equal(retry.code, 1); assert.match(retry.errors, /refusing to overwrite/);
    } finally {
      if (child.exitCode === null) child.kill();
      await child.exited; child.terminal?.close();
    }
  }, 20_000);
});
