import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { executeWorkflowCommand, parseWorkflowCommand, type WorkflowRuntime } from './research-workflow';
import { GENOME_IMPORT_LIMITS } from '../packages/core/src/genome-import';

function run(args: string[], runtime?: WorkflowRuntime): Promise<object> {
  const command = parseWorkflowCommand(args);
  assert(command.type !== 'help');
  return executeWorkflowCommand(command, runtime);
}

describe('genome-source workflow files', () => {
  it('uses identical source identities, reports and analysis exports for plain and gzip input', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'phage-workflow-genome-'));
    const source = '>sample\r\nACGTACGTACGTACGTACGTACGT\r\n';
    const plain = join(directory, 'source.fa'), compressed = join(directory, 'download');
    await writeFile(plain, '\uFEFF' + source);
    // A concatenated gzip with an extensionless name supplies one logical genome.
    await writeFile(compressed, Buffer.concat([gzipSync('\uFEFF' + source.slice(0, 15)), gzipSync(source.slice(15))]));
    const expectedHash = createHash('sha256').update(source).digest('hex');

    for (const [verb, ...options] of [
      ['inspect-genomes'],
      ['inspect-rna'],
      ['analyze-rna', '--start', '1', '--end', '24', '--strand', '+'],
      ['analyze-experiment', '--method', 'dot-plot', '--bins', '4', '--window', '4'],
    ]) {
      const reports = [];
      const exports: string[] = [];
      for (const input of [plain, compressed]) {
        const args = [verb, '--input', input, ...options];
        if (verb.startsWith('analyze-')) {
          const output = join(directory, verb + '-' + exports.length + '.json');
          exports.push(output);
          args.push('--output', output);
        }
        const report = await run(args);
        assert('inputFileSha256' in report);
        assert.equal(report.inputFileSha256, expectedHash);
        reports.push(report);
      }
      assert.deepEqual(reports[0], reports[1], verb);
      if (exports.length) assert.deepEqual(await readFile(exports[0]), await readFile(exports[1]), verb);
    }
  }, 60_000);

  it('rejects malformed, oversized and invalid UTF-8 sources before worker creation or output', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'phage-workflow-invalid-'));
    const output = join(directory, 'result.json');
    const badCrc = gzipSync('>sample\nACGT\n');
    badCrc[badCrc.length - 8] ^= 1;
    const cases: [string, Uint8Array, RegExp][] = [
      ['plain.fa.gz', Buffer.from('>sample\nACGT\n'), /gzip.*header/i],
      ['damaged', badCrc, /gzip/i],
      ['invalid.fa.gz', gzipSync(Uint8Array.of(255)), /UTF-8/i],
      ['expanded.fa.gz', gzipSync(Buffer.alloc(GENOME_IMPORT_LIMITS.bytes + 1, 65)), /expanded.*10 MiB/i],
      ['oversized.fa', Buffer.alloc(GENOME_IMPORT_LIMITS.bytes + 1), /exceeds 10 MiB/i],
    ];
    const runtime: WorkflowRuntime = { createWorker: () => assert.fail('Invalid source reached the research worker') };
    for (const [name, bytes, reason] of cases) {
      const input = join(directory, name);
      await writeFile(input, bytes);
      await assert.rejects(run(['analyze-experiment', '--method', 'dot-plot', '--input', input, '--output', output], runtime), reason);
      await assert.rejects(stat(output), { code: 'ENOENT' });
    }
  }, 30_000);

  it('continues to read command tapes as plain UTF-8', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'phage-workflow-text-'));
    const input = join(directory, 'tape.json.gz');
    await writeFile(input, gzipSync('{}'));
    let started = false;
    await assert.rejects(run(['inspect', '--input', input], {
      createWorker: () => { started = true; return assert.fail('Compressed command tape reached the worker'); },
    }));
    assert.equal(started, false);
  });
});
