import { test } from 'bun:test';
import { strict as assert } from 'node:assert';
import { mkdtemp, writeFile, readFile, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { executeAlignedPhylogenyRequest } from '../../web/src/workers/AlignedPhylogenySession';
import { replayRootedAncestralExperiment } from '../../core/src/analysis/phylogeny-rooting';
import { ancestralFasta } from '../../core/src/analysis/ancestral-reconstruction';
import { buildAlignmentPangenome, createAlignmentPangenomeRecord, type PangenomeInput } from '../../core/src/analysis/alignment-pangenome';
import { serializeAnalysisRecord } from '../../core/src/analysis-result';
import { parsePhylogenyCommand, executePhylogenyCommand, phylogenyMain, readPhylogenyInput } from '../../../scripts/phylogeny';
const alignment = '>A\nAAAAAAAA\n>B\nAAAAAAAA\n>C\nCCCCAAAA\n>D\nCCCCAAAA';
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'phage-phylogeny-test-'));
  const input = join(dir, 'aligned.fa'), output = join(dir, 'experiment.json');
  await writeFile(input, alignment, { flag: 'wx' });
  const args = ['infer', '--alignment', input, '--source', 'Synthetic regression fixture', '--output', output, '--demo', '--bootstrap', '20', '--seed', '0'];
  return { dir, input, output, args };
}
async function run(args: string[]) {
  let stdout = '', stderr = '';
  const code = await phylogenyMain(args, text => { stdout += text; }, text => { stderr += text; });
  return { code, stdout, stderr };
}
test('native launcher preserves a complete phiKZ-length alignment through inference, browser replay and export', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'phage-full-genome-launcher-'));
  const columns = 280334, background = 'ACGT'.repeat(Math.ceil(columns / 4)).slice(0, columns);
  const changed = 'GCGT'.repeat(5000) + background.slice(20000);
  const original = [background, background, changed, changed]
    .map((sequence, i) => `>${'ABCD'[i]} original description\r\n${sequence}\r\n`).join('');
  const input = join(dir, 'complete.fa'), output = join(dir, 'complete.json'), restored = join(dir, 'restored.fa');
  await writeFile(input, original, { flag: 'wx' });
  const inferred = launch(['phylogeny', 'infer', '--alignment', input, '--source', 'Synthetic long-genome capacity fixture',
    '--output', output, '--demo', '--distance', 'tn93', '--bootstrap', '20', '--bootstrap-block-size', '512', '--seed', '0'], dir);
  assert.equal(inferred.status, 0, inferred.stderr);
  const summary = JSON.parse(inferred.stdout); assert.equal(summary.alignmentSites, columns); assert.equal(summary.usedSites, columns);
  const accepted = await executeAlignedPhylogenyRequest({ kind: 'replay', content: await readFile(output, 'utf8') });
  assert.equal(accepted.record.resultId, summary.resultId); assert.equal(accepted.source.fasta, original);
  assert.equal(accepted.result.tn93Comparisons![1].comparedSites, columns);
  const exported = launch(['phylogeny', 'export', '--experiment', output, '--format', 'alignment-fasta', '--output', restored], dir);
  assert.equal(exported.status, 0, exported.stderr); assert.equal(await readFile(restored, 'utf8'), original);
});

test('native block bootstrap exchanges exact versioned records with the browser worker and rooted replay', async () => {
  const f = await fixture();
  assert.deepEqual(parsePhylogenyCommand([...f.args, '--bootstrap-block-size', '1']), parsePhylogenyCommand(f.args));
  const inferred = launch(['phylogeny', ...f.args, '--bootstrap-block-size', '3'], f.dir);
  assert.equal(inferred.status, 0, inferred.stderr);
  const content = await readFile(f.output, 'utf8');
  const accepted = await executeAlignedPhylogenyRequest({ kind: 'replay', content });
  assert.equal(accepted.record.method.version, '5.0.0');
  assert.equal(accepted.options.bootstrapBlockSize, 3);
  assert.deepEqual(accepted.result.blockResampling!.runs, [{ start: 0, end: 8, blockSize: 3 }]);
  assert.deepEqual(JSON.parse(inferred.stdout).blockResampling, accepted.result.blockResampling);
  const copy = join(f.dir, 'block-verified.json');
  const replay = launch(['phylogeny', 'replay', '--experiment', f.output, '--output', copy], f.dir);
  assert.equal(replay.status, 0, replay.stderr);
  assert.equal(await readFile(copy, 'utf8'), content);
  for (const format of ['distances', 'distances-tsv', 'splits-tsv']) {
    const tsv = join(f.dir, `block-${format}.tsv`);
    const exported = launch(['phylogeny', 'export', '--experiment', copy, '--format', format, '--output', tsv], f.dir);
    assert.equal(exported.status, 0, exported.stderr);
    assert.match(await readFile(tsv, 'utf8'), /# bootstrap_block_size\t3\n/);
  }
  const rootedPath = join(f.dir, 'block-rooted.json');
  const rooted = launch(['phylogeny', ...rootArgs(f.output, rootedPath)], f.dir);
  assert.equal(rooted.status, 0, rooted.stderr);
  assert.equal(JSON.parse(await readFile(rootedPath, 'utf8')).method.version, '5.0.0');
  const restored = launch(['phylogeny', 'replay', '--experiment', rootedPath], f.dir);
  assert.equal(restored.status, 0, restored.stderr);
  assert.equal(JSON.parse(restored.stdout).resultId, JSON.parse(rooted.stdout).resultId);
});

test('native block bootstrap rejects an entirely fixed design without writing an experiment', async () => {
  const f = await fixture();
  const rejected = launch(['phylogeny', ...f.args, '--bootstrap-block-size', '8'], f.dir);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /cannot vary site counts/);
  await assert.rejects(readFile(f.output), /ENOENT/);
});

test('strict parser requires explicit input/source/output and forbids replay overrides', () => {
  for (const args of [[], ['unknown'], ['infer', '--alignment', 'a.fa'], ['replay', '--experiment', 'x', '--seed', '0'],
    ['infer', '--seed', '-1'], ['infer', '--seed', '0x10'], ['inspect', '--alignment', 'a', '--alignment', 'b'],
    ['export', '--experiment', 'x', '--format', 'xml', '--output', 'y']]) assert.throws(() => parsePhylogenyCommand(args));
});
test('public inference grammar accepts explicit branch fitting without changing signed NJ defaults', () => {
  const direct = ['infer', '--alignment', 'aligned.fa', '--source', 'Submitted homology', '--output', 'tree.json'];
  const pangenome = ['infer-pangenome', '--experiment', 'parent.json', '--column-policy', 'reference-backbone-complete',
    '--source', 'Submitted backbone homology', '--output', 'tree.json'];
  for (const args of [direct, pangenome]) {
    const original = parsePhylogenyCommand(args), fitted = parsePhylogenyCommand([...args, '--branch-lengths', 'nonnegative-least-squares']);
    assert.ok((original.type === 'infer' || original.type === 'infer-pangenome')
      && (fitted.type === 'infer' || fitted.type === 'infer-pangenome'));
    assert.equal(original.options.branchLengths, undefined);
    assert.equal(fitted.options.branchLengths, 'nonnegative-least-squares');
    assert.deepEqual(parsePhylogenyCommand([...args, '--branch-lengths', 'nj']), original);
    assert.throws(() => parsePhylogenyCommand([...args, '--branch-lengths', 'clip']), /branch-lengths/);
    assert.throws(() => parsePhylogenyCommand([...args, '--branch-lengths', 'nj', '--branch-lengths', 'nj']), /repeated/);
  }
  assert.throws(() => parsePhylogenyCommand(['replay', '--experiment', 'saved.json', '--branch-lengths', 'nonnegative-least-squares']), /Unsupported/);
  assert.deepEqual(parsePhylogenyCommand(['export', '--experiment', 'saved.json', '--format', 'branches-tsv', '--output', 'branches.tsv']),
    { type: 'export', experiment: 'saved.json', format: 'branches-tsv', output: 'branches.tsv' });
});
test('inspect needs no catalog and never prints private alignment bases', async () => {
  const f = await fixture(), result = await run(['inspect', '--alignment', f.input]);
  assert.equal(result.code, 0); assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout).taxa, ['A', 'B', 'C', 'D']);
  assert.ok(!result.stdout.includes('AAAAAAAA'));
});
test('infer saves source-bound output with seed zero and owner-only access', async () => {
  const f = await fixture(), result = await run(f.args);
  assert.equal(result.code, 0); assert.equal(result.stderr, '');
  const saved = JSON.parse(await readFile(f.output, 'utf8'));
  assert.equal(saved.parameters.seed, 0); assert.equal(saved.inputs[0].source, 'demo');
  assert.equal(saved.inputs[0].data.fasta, alignment);
  assert.equal(saved.fields.phylogeny.value.splits[0].support, 1);
  if (process.platform !== 'win32') assert.equal((await stat(f.output)).mode & 0o777, 0o600);
});
test('replay reproduces the exact experiment without option overrides', async () => {
  const f = await fixture(); assert.equal((await run(f.args)).code, 0);
  const copy = join(f.dir, 'verified.json');
  const result = await run(['replay', '--experiment', f.output, '--output', copy]);
  assert.equal(result.code, 0); assert.equal(JSON.parse(result.stdout).verified, true);
  assert.equal(await readFile(copy, 'utf8'), await readFile(f.output, 'utf8'));
});
test('Newick, split supports and distances exports all recompute from the same experiment', async () => {
  const f = await fixture(); assert.equal((await run(f.args)).code, 0);
  for (const format of ['newick', 'distances', 'splits']) {
    const output = join(f.dir, format);
    const result = await run(['export', '--experiment', f.output, '--format', format, '--output', output]);
    assert.equal(result.code, 0, result.stderr);
    const content = await readFile(output, 'utf8');
    if (format === 'newick') { assert.ok(content.endsWith(';\n')); assert.ok(content.includes("'A'")); }
    if (format === 'distances') assert.ok(content.includes('A\t0\t0\t0.5\t0.5'));
    if (format === 'splits') assert.deepEqual(JSON.parse(content).splits[0].side, ['A', 'B']);
  }
});
test('bad checksums cannot be laundered through a Newick export', async () => {
  const f = await fixture(); assert.equal((await run(f.args)).code, 0);
  const changed = JSON.parse(await readFile(f.output, 'utf8')); changed.fields.phylogeny.value.newick = '(forged);';
  const bad = join(f.dir, 'bad.json'), output = join(f.dir, 'forged.nwk');
  await writeFile(bad, JSON.stringify(changed), { flag: 'wx' });
  const result = await run(['export', '--experiment', bad, '--format', 'newick', '--output', output]);
  assert.equal(result.code, 1); assert.equal(result.stdout, '');
  await assert.rejects(stat(output), { code: 'ENOENT' });
});
test('inference never replaces an existing output or symlink', async () => {
  const f = await fixture(); await writeFile(f.output, 'keep me', { flag: 'wx' });
  assert.equal((await run(f.args)).code, 1); assert.equal(await readFile(f.output, 'utf8'), 'keep me');
  if (process.platform !== 'win32') {
    const link = join(f.dir, 'existing-link'); await symlink(f.output, link);
    assert.equal((await run(['infer', '--alignment', f.input, '--source', 'synthetic', '--output', link])).code, 1);
    assert.equal(await readFile(f.output, 'utf8'), 'keep me');
  }
});
test('input bounds, regular-file checks, and UTF-8 decoding fail explicitly', async () => {
  const f = await fixture(); await assert.rejects(readPhylogenyInput(f.input, 1), /limit/);
  await assert.rejects(readPhylogenyInput(f.dir, 1024), /regular file/);
  const bad = join(f.dir, 'bad.fa'); await writeFile(bad, new Uint8Array([0xff, 0xfe]), { flag: 'wx' });
  await assert.rejects(readPhylogenyInput(bad, 1024));
});
test('saturation returns an error without creating a partial experiment', async () => {
  const f = await fixture(), saturated = join(f.dir, 'saturated.fa');
  await writeFile(saturated, '>A\nAAAA\n>B\nCCCC\n>C\nTTTT', { flag: 'wx' });
  const result = await run(['infer', '--alignment', saturated, '--source', 'synthetic', '--distance', 'jc69', '--output', f.output]);
  assert.equal(result.code, 1); assert.match(result.stderr, /undefined/); await assert.rejects(stat(f.output), { code: 'ENOENT' });
});
test('help supports the launcher invocation name without any files', async () => {
  let output = '';
  assert.equal(await phylogenyMain(['--help'], text => { output += text; }, () => assert.fail('unexpected error'), 'phage-explorer phylogeny'), 0);
  assert.ok(output.includes('phage-explorer phylogeny infer')); assert.ok(!output.includes('bun scripts'));
});
test('the executor accepts validated commands directly', async () => {
  const f = await fixture(), command = parsePhylogenyCommand(['inspect', '--alignment', f.input]);
  assert.ok(command.type !== 'help');
  assert.equal((await executePhylogenyCommand(command)).alignmentSites, 8);
});

// Invoke the actual launcher, not just phylogenyMain with a substituted help prefix.
const launcher = fileURLToPath(new URL('./index.tsx', import.meta.url));
function launch(args: string[], cwd: string) {
  return spawnSync(process.execPath, [launcher, ...args], { cwd, encoding: 'utf8', timeout: 20000,
    env: { ...process.env, PHAGE_EXPLORER_DB_PATH: join(cwd, 'no-catalog.db'), PHAGE_DB_PATH: join(cwd, 'no-catalog.db') } });
}
test('actual launcher infers a reference-backbone tree, replays it and recovers the exact original pangenome', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'phage-pangenome-launcher-'));
  const input: PangenomeInput = { format: 'phage-explorer-pangenome', version: 1, source: 'demo', name: 'PRIVATE_PARENT',
    sequences: ['AAAA--CCCCGGGGTTTT', 'TAAATTCCCCGGGGTTTT', 'AAAAGGTTTTGGGGTTTT', 'AAAATTTTTTGGGGTTTA']
      .map((sequence, i) => ({ id: ['A', 'B', 'C', 'D'][i], description: '', sequence })) };
  const graph = buildAlignmentPangenome(input, { alignment: 'provided', referenceId: 'A', terminalGaps: 'missing' });
  const original = '\ufeff' + serializeAnalysisRecord(await createAlignmentPangenomeRecord(input, graph)).replace(/\n/g, '\r\n');
  await writeFile(join(dir, 'parent.json'), original, { flag: 'wx' });
  const args = ['phylogeny', 'infer-pangenome', '--experiment', 'parent.json', '--column-policy', 'reference-backbone-complete',
    '--source', 'PRIVATE_HOMOLOGY', '--name', 'PRIVATE_NAME', '--bootstrap', '20', '--seed', '0', '--output', 'tree.json'];
  const created = launch(args, dir);
  assert.equal(created.status, 0, created.stderr); assert.ok(!created.stdout.includes('PRIVATE_'));
  const summary = JSON.parse(created.stdout); assert.equal(summary.usedSites, 16); assert.equal(summary.pangenome.excludedReferenceGapColumns, 2);
  const replayed = launch(['phylogeny', 'replay', '--experiment', 'tree.json', '--output', 'verified.json'], dir);
  assert.equal(replayed.status, 0, replayed.stderr); assert.equal(JSON.parse(replayed.stdout).resultId, summary.resultId);
  assert.equal(await readFile(join(dir, 'verified.json'), 'utf8'), await readFile(join(dir, 'tree.json'), 'utf8'));
  const exported = launch(['phylogeny', 'export', '--experiment', 'tree.json', '--format', 'pangenome-experiment', '--output', 'original.json'], dir);
  assert.equal(exported.status, 0, exported.stderr); assert.equal(await readFile(join(dir, 'original.json'), 'utf8'), original);
  const bad = launch(args.filter((_, i) => i !== 4 && i !== 5), dir);
  assert.notEqual(bad.status, 0); assert.match(bad.stderr, /column-policy/);
});
test('real terminal entry point exposes phylogeny help and inspection without a catalog or Ink', async () => {
  const f = await fixture();
  const help = launch(['phylogeny', '--help'], f.dir);
  assert.equal(help.status, 0, help.stderr); assert.equal(help.stderr, '');
  assert.ok(help.stdout.includes('phage-explorer phylogeny infer'));
  const inspect = launch(['phylogeny', 'inspect', '--alignment', f.input], f.dir);
  assert.equal(inspect.status, 0, inspect.stderr); assert.deepEqual(JSON.parse(inspect.stdout).taxa, ['A','B','C','D']);
  assert.ok(!inspect.stdout.includes('AAAAAAAA'));
});
test('actual launcher and browser worker operation exchange identical source-bound experiments', async () => {
  const f = await fixture(); const inferred = launch(['phylogeny', ...f.args], f.dir);
  assert.equal(inferred.status, 0, inferred.stderr);
  const content = await readFile(f.output, 'utf8');
  const fromWorker = await executeAlignedPhylogenyRequest({ kind: 'replay', content });
  assert.equal(fromWorker.record.resultId, JSON.parse(inferred.stdout).resultId);
  assert.equal(fromWorker.source.fasta, alignment); assert.equal(fromWorker.options.seed, 0);
  const replay = launch(['phylogeny', 'replay', '--experiment', f.output], f.dir);
  assert.equal(replay.status, 0, replay.stderr); assert.equal(JSON.parse(replay.stdout).resultId, fromWorker.record.resultId);
  assert.equal(JSON.parse(replay.stdout).verified, true);
  const output = join(f.dir, 'tree.nwk');
  const exported = launch(['phylogeny', 'export', '--experiment', f.output, '--format', 'newick', '--output', output], f.dir);
  assert.equal(exported.status, 0, exported.stderr); assert.equal(await readFile(output, 'utf8'), fromWorker.result.newick + '\n');
  const repeated = launch(['phylogeny', ...f.args], f.dir);
  assert.equal(repeated.status, 1); assert.equal(await readFile(f.output, 'utf8'), content);
});

function rootArgs(input: string, output: string): string[] {
  return ['root', '--experiment', input, '--outgroup', 'A,B', '--fraction', '0.25',
    '--rooting-evidence', 'Synthetic AB outgroup and explicit quarter-edge placement; not a biological claim.', '--date-independent', '--output', output];
}
test('root parser requires all explicit decisions and forbids rooting overrides during replay', () => {
  const args = rootArgs('original.json', 'rooted.json');
  const parsed = parsePhylogenyCommand(args);
  assert.ok(parsed.type === 'root'); assert.equal(parsed.rooting.fractionFromOutgroup, 0.25);
  for (const flag of ['--outgroup', '--fraction', '--rooting-evidence', '--date-independent']) {
    const missing = [...args]; const i = missing.indexOf(flag); missing.splice(i, flag === '--date-independent' ? 1 : 2);
    assert.throws(() => parsePhylogenyCommand(missing));
  }
  for (const value of ['', 'NaN', 'Infinity', '0x1', '1e-1', '-0.5', '0', '1']) {
    const invalid = [...args]; invalid[invalid.indexOf('--fraction') + 1] = value;
    assert.throws(() => parsePhylogenyCommand(invalid));
  }
  for (const outgroup of ['A,A', 'A,,B', ',A', 'A B']) {
    const invalid = [...args]; invalid[invalid.indexOf('--outgroup') + 1] = outgroup;
    assert.throws(() => parsePhylogenyCommand(invalid));
  }
  assert.throws(() => parsePhylogenyCommand([...args, '--date-independent']));
  assert.throws(() => parsePhylogenyCommand(['replay', '--experiment', 'rooted.json', '--fraction', '0.5']));
});
test('real launcher creates, replays and exports a source-bound explicit root without modifying its original', async () => {
  const f = await fixture(); assert.equal(launch(['phylogeny', ...f.args], f.dir).status, 0);
  const original = await readFile(f.output, 'utf8'), originalRecord = JSON.parse(original);
  const rootedPath = join(f.dir, 'rooted.json');
  const root = launch(['phylogeny', ...rootArgs(f.output, rootedPath)], f.dir);
  assert.equal(root.status, 0, root.stderr); assert.equal(root.stderr, '');
  const summary = JSON.parse(root.stdout), saved = await readFile(rootedPath, 'utf8'), record = JSON.parse(saved);
  assert.equal(summary.method.id, 'explicit-outgroup-rooted-nj'); assert.equal(summary.sourceResultId, originalRecord.resultId);
  assert.deepEqual(summary.distancePreservation, { pairs: 6, maxAbsoluteDifference: 0 });
  assert.ok(!root.stdout.includes('CCCCAAAA')); assert.equal(record.inputs[0].source, 'demo');
  assert.equal(record.inputs[0].data.fasta, alignment); assert.equal(record.seed, 0);
  const copy = join(f.dir, 'rooted-copy.json');
  const replay = launch(['phylogeny', 'replay', '--experiment', rootedPath, '--output', copy], f.dir);
  assert.equal(replay.status, 0, replay.stderr); assert.equal(JSON.parse(replay.stdout).verified, true);
  assert.equal(await readFile(copy, 'utf8'), saved); assert.equal(await readFile(f.output, 'utf8'), original);
  if (process.platform !== 'win32') assert.equal((await stat(rootedPath)).mode & 0o777, 0o600);
  for (const format of ['newick', 'distances', 'splits']) {
    const output = join(f.dir, `rooted-${format}`);
    const exported = launch(['phylogeny', 'export', '--experiment', rootedPath, '--format', format, '--output', output], f.dir);
    assert.equal(exported.status, 0, exported.stderr);
    const text = await readFile(output, 'utf8');
    if (format === 'newick') assert.equal(text, "(('A':0,'B':0):0.125,('C':0,'D':0):0.375);\n");
    if (format === 'distances') assert.ok(text.includes('A\t0\t0\t0.5\t0.5'));
    if (format === 'splits') {
      const splits = JSON.parse(text);
      assert.deepEqual(splits.splits, originalRecord.fields.phylogeny.value.splits);
      assert.equal(splits.sourceResultId, originalRecord.resultId); assert.match(splits.supportScope, /no root-placement support/);
    }
  }
});
test('rooting rejects absent, nonseparable and zero-length outgroups without creating output', async () => {
  const f = await fixture(); assert.equal((await run(f.args)).code, 0);
  for (const outgroup of ['missing', 'A,C', 'A']) {
    const output = join(f.dir, `rejected-${outgroup}.json`), args = rootArgs(f.output, output);
    args[args.indexOf('--outgroup') + 1] = outgroup;
    const rejected = await run(args);
    assert.equal(rejected.code, 1); assert.equal(rejected.stdout, ''); await assert.rejects(stat(output), { code: 'ENOENT' });
  }
});
test('negative NJ branches cannot be laundered into a rooted downstream tree', async () => {
  const f = await fixture(), input = join(f.dir, 'negative.fa'), original = join(f.dir, 'negative.json'), output = join(f.dir, 'negative-rooted.json');
  await writeFile(input, '>A\nAAAAAAAA\n>B\nAAAAAAAC\n>C\nAAAAAACC', { flag: 'wx' });
  assert.equal((await run(['infer', '--alignment', input, '--source', 'Synthetic JC69 negative-limb fixture', '--distance', 'jc69', '--output', original, '--demo'])).code, 0);
  const args = rootArgs(original, output); args[args.indexOf('--outgroup') + 1] = 'A';
  const rejected = await run(args); assert.equal(rejected.code, 1); assert.match(rejected.stderr, /nonnegative original/);
  await assert.rejects(stat(output), { code: 'ENOENT' });
});
test('actual launcher carries explicit branch fitting through rooting, ancestry, dating and evidence exports', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'phage-public-fit-'));
  const original = '>A original description\r\nAAAAAAAA\r\n>B\r\nAAAAAAAC\r\n>C\r\nAAAAAACC\r\n';
  await writeFile(join(dir, 'aligned.fa'), original, { flag: 'wx' });
  const command = (...args: string[]) => {
    const result = launch(['phylogeny', ...args], dir);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    return JSON.parse(result.stdout);
  };
  const infer = ['infer', '--alignment', 'aligned.fa', '--source', 'Synthetic nested substitutions; supplied alignment',
    '--name', 'Branch fitting regression fixture', '--demo', '--distance', 'jc69'];
  const signed = command(...infer, '--output', 'signed.json');
  command(...infer, '--branch-lengths', 'nj', '--output', 'explicit-nj.json');
  assert.equal(signed.negativeEdges, 1);
  assert.equal(await readFile(join(dir, 'explicit-nj.json'), 'utf8'), await readFile(join(dir, 'signed.json'), 'utf8'));
  const fitted = command(...infer, '--branch-lengths', 'nonnegative-least-squares', '--output', 'fitted.json');
  assert.equal(fitted.method.version, '7.0.0'); assert.equal(fitted.negativeEdges, 0);
  assert.equal(fitted.branchFit.originalNegativeEdges, 1); assert.ok(fitted.branchFit.residualRMSE > 0);
  assert.ok(fitted.branchFit.certificate.normalizedDualViolation <= fitted.branchFit.certificate.tolerance);
  const saved = await readFile(join(dir, 'fitted.json'), 'utf8');
  const browser = await executeAlignedPhylogenyRequest({ kind: 'replay', content: saved });
  assert.equal(browser.record.resultId, fitted.resultId); assert.equal(browser.source.fasta, original);
  assert.equal(browser.options.branchLengths, 'nonnegative-least-squares');
  command('replay', '--experiment', 'fitted.json', '--output', 'verified.json');
  assert.equal(await readFile(join(dir, 'verified.json'), 'utf8'), saved);
  command('export', '--experiment', 'fitted.json', '--format', 'newick', '--output', 'fitted.nwk');
  assert.equal(await readFile(join(dir, 'fitted.nwk'), 'utf8'), '[&U]' + browser.result.newick + '\n');
  const rooted = command('root', '--experiment', 'fitted.json', '--outgroup', 'A', '--fraction', '0.5',
    '--rooting-evidence', 'Synthetic date-independent half-edge root', '--date-independent', '--output', 'rooted.json');
  assert.equal(rooted.method.version, '7.0.0'); assert.equal(rooted.branchFit.originalNegativeEdges, 1);
  assert.equal(command('replay', '--experiment', 'rooted.json').resultId, rooted.resultId);
  const ancestors = command('ancestral', '--experiment', 'rooted.json', '--license', 'CC0 synthetic fixture', '--output', 'ancestors.json');
  const restoredAncestors = await replayRootedAncestralExperiment(await readFile(join(dir, 'ancestors.json'), 'utf8'));
  assert.equal(restoredAncestors.record.resultId, ancestors.resultId);
  assert.match(restoredAncestors.input.tree.method, /nonnegative least-squares/);
  await writeFile(join(dir, 'dates.tsv'), 'sampleId\tcollectionDate\tdateSource\nA\t2020.0\tSynthetic notebook\nB\t2021.0\tSynthetic notebook\nC\t2022.0\tSynthetic notebook\n', { flag: 'wx' });
  const temporal = command('temporal', '--experiment', 'rooted.json', '--dates', 'dates.tsv', '--name', 'Synthetic dated cohort',
    '--source', 'Analytic dates independent of alignment and root choices', '--license', 'CC0 synthetic fixture',
    '--date-independent', '--demo-dates', '--permutations', '19', '--seed', '0', '--output', 'temporal.json');
  const dated = command('date', '--experiment', 'temporal.json', '--output', 'dated.json');
  // Independent three-tip normal equations: pendant t=(dAB+dAC)/3,
  // constrained clock rate 4t/7, and root date 2019.375 at this explicit root.
  const t = (-.75 * Math.log(5 / 6) - .75 * Math.log(2 / 3)) / 3;
  assert.equal(dated.status, 'fitted'); assert.ok(Math.abs(dated.rate - 4 * t / 7) < 1e-8);
  assert.ok(Math.abs(dated.rootDate - 2019.375) < 1e-7);
  command('replay', '--experiment', 'dated.json', '--output', 'dated-copy.json');
  assert.equal(await readFile(join(dir, 'dated-copy.json'), 'utf8'), await readFile(join(dir, 'dated.json'), 'utf8'));
  for (const [name, summary] of [['fitted', fitted], ['rooted', rooted], ['ancestors', ancestors], ['temporal', temporal], ['dated', dated]] as const) {
    command('export', '--experiment', `${name}.json`, '--format', 'branches-tsv', '--output', `${name}.tsv`);
    const branches = await readFile(join(dir, `${name}.tsv`), 'utf8');
    assert.ok(branches.includes(`# result_id\t${fitted.resultId}\n`));
    assert.ok(branches.includes('# branch_lengths\tnonnegative-least-squares\n'));
    if (name === 'rooted') assert.ok(branches.includes(`# rooted_result_id\t${rooted.resultId}\n`));
    if (name === 'ancestors' || name === 'temporal' || name === 'dated') assert.ok(branches.includes(`# selected_result_id\t${summary.resultId}\n`));
    const b = branches.split('\n').filter(line => !line.startsWith('#')).map(line => line.split('\t'))
      .find(row => row[2] === '"B"' || row[3] === '"B"')!;
    assert.ok(Number(b[4]) < 0); assert.equal(Number(b[5]), 0);
  }
  command('export', '--experiment', 'dated.json', '--format', 'alignment-fasta', '--output', 'restored.fa');
  assert.equal(await readFile(join(dir, 'restored.fa'), 'utf8'), original);
  if (process.platform !== 'win32') assert.equal((await stat(join(dir, 'fitted.json'))).mode & 0o777, 0o600);
}, 30000);

test('actual launcher forwards pangenome branch fitting and replays its original parent and accepted branches', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'phage-public-pangenome-fit-'));
  const input: PangenomeInput = { format: 'phage-explorer-pangenome', version: 1, source: 'demo', name: 'Synthetic backbone fixture',
    sequences: ['AAAAAAAA', 'AAAAAAAC', 'AAAAAACC'].map((sequence, i) => ({ id: ['A', 'B', 'C'][i], description: '', sequence })) };
  const graph = buildAlignmentPangenome(input, { alignment: 'provided', referenceId: 'A', terminalGaps: 'missing' });
  const original = '\ufeff' + serializeAnalysisRecord(await createAlignmentPangenomeRecord(input, graph)).replace(/\n/g, '\r\n');
  await writeFile(join(dir, 'parent.json'), original, { flag: 'wx' });
  const created = launch(['phylogeny', 'infer-pangenome', '--experiment', 'parent.json', '--column-policy', 'reference-backbone-complete',
    '--source', 'Synthetic reference backbone homology', '--distance', 'jc69', '--branch-lengths', 'nonnegative-least-squares',
    '--output', 'fitted.json'], dir);
  assert.equal(created.status, 0, created.stderr);
  const summary = JSON.parse(created.stdout), saved = await readFile(join(dir, 'fitted.json'), 'utf8');
  assert.equal(summary.method.version, '8.0.0'); assert.equal(summary.branchFit.originalNegativeEdges, 1);
  const accepted = await executeAlignedPhylogenyRequest({ kind: 'replay', content: saved });
  assert.equal(accepted.record.resultId, summary.resultId); assert.equal(accepted.options.branchLengths, 'nonnegative-least-squares');
  const replayed = launch(['phylogeny', 'replay', '--experiment', 'fitted.json', '--output', 'verified.json'], dir);
  assert.equal(replayed.status, 0, replayed.stderr);
  assert.equal(await readFile(join(dir, 'verified.json'), 'utf8'), saved);
  for (const [format, output] of [['pangenome-experiment', 'original.json'], ['branches-tsv', 'branches.tsv']]) {
    const exported = launch(['phylogeny', 'export', '--experiment', 'fitted.json', '--format', format, '--output', output], dir);
    assert.equal(exported.status, 0, exported.stderr);
  }
  assert.equal(await readFile(join(dir, 'original.json'), 'utf8'), original);
  assert.match(await readFile(join(dir, 'branches.tsv'), 'utf8'), /# branch_lengths\tnonnegative-least-squares\n/);
}, 20000);
test('rooted replay and export reject tampering before creating a verified copy', async () => {
  const f = await fixture(); assert.equal((await run(f.args)).code, 0);
  const output = join(f.dir, 'rooted.json'); assert.equal((await run(rootArgs(f.output, output))).code, 0);
  const saved = JSON.parse(await readFile(output, 'utf8')); saved.fields.rooting.value.newick = '(forged);';
  const forged = join(f.dir, 'forged.json'); await writeFile(forged, JSON.stringify(saved), { flag: 'wx' });
  for (const kind of ['replay', 'export']) {
    const destination = join(f.dir, `rejected-${kind}`);
    const args = [kind, '--experiment', forged, '--output', destination]; if (kind === 'export') args.push('--format', 'newick');
    assert.equal((await run(args)).code, 1); await assert.rejects(stat(destination), { code: 'ENOENT' });
  }
});
test('rooted exports refuse existing files and existing symlinks', async () => {
  const f = await fixture(); assert.equal((await run(f.args)).code, 0);
  const original = await readFile(f.output, 'utf8');
  assert.equal((await run(rootArgs(f.output, f.output))).code, 1); assert.equal(await readFile(f.output, 'utf8'), original);
  if (process.platform !== 'win32') {
    const link = join(f.dir, 'root-link'); await symlink(f.output, link);
    assert.equal((await run(rootArgs(f.output, link))).code, 1); assert.equal(await readFile(f.output, 'utf8'), original);
  }
});
test('root requires an original inference instead of accumulating rerooting edits', async () => {
  const f = await fixture(); assert.equal((await run(f.args)).code, 0);
  const rooted = join(f.dir, 'rooted.json'), output = join(f.dir, 'second-root.json');
  assert.equal((await run(rootArgs(f.output, rooted))).code, 0);
  const rejected = await run(rootArgs(rooted, output)); assert.equal(rejected.code, 1); assert.match(rejected.stderr, /incompatible/);
  await assert.rejects(stat(output), { code: 'ENOENT' });
});

test('actual launcher infers K80 and browser replay preserves its source, model and result identity', async () => {
  const f = await fixture(), input = join(f.dir, 'k80.fa');
  const content = ['A', 'B', 'C', 'D'].map((id, i) => '>' + id + '\n' + (i < 2 ? 'A'.repeat(80) : 'G'.repeat(10) + 'A'.repeat(70))).join('\n');
  await writeFile(input, content, { flag: 'wx' });
  const args = [...f.args.map(value => value === f.input ? input : value), '--distance', 'k80'];
  const inferred = launch(['phylogeny', ...args], f.dir);
  assert.equal(inferred.status, 0, inferred.stderr);
  const saved = await readFile(f.output, 'utf8'), record = JSON.parse(saved);
  const accepted = await executeAlignedPhylogenyRequest({ kind: 'replay', content: saved });
  assert.equal(accepted.options.distance, 'k80');
  assert.equal(accepted.source.fasta, content);
  assert.equal(accepted.record.resultId, JSON.parse(inferred.stdout).resultId);
  assert.equal(record.parameters.distance, 'k80');
  assert.ok(record.references.some((reference: { id: string }) => reference.id === '10.1007/BF01731581'));
  assert.equal(accepted.result.k80Comparisons?.find(pair => pair.taxonA === 'A' && pair.taxonB === 'C')?.transitions, 10);
  const replayed = launch(['phylogeny', 'replay', '--experiment', f.output], f.dir);
  assert.equal(replayed.status, 0, replayed.stderr);
  assert.equal(JSON.parse(replayed.stdout).resultId, accepted.record.resultId);
});

test('K80 transition saturation creates no partial terminal experiment', async () => {
  const f = await fixture(), input = join(f.dir, 'k80-saturated.fa');
  await writeFile(input, '>A\nAAAA\n>B\nGGAA\n>C\nAAAA\n', { flag: 'wx' });
  const result = await run(['infer', '--alignment', input, '--source', 'Synthetic transition saturation', '--distance', 'k80', '--output', f.output]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /K80 is undefined/);
  await assert.rejects(stat(f.output), { code: 'ENOENT' });
});

test('actual launcher and browser worker replay TN93 composition without changing model or source identity', async () => {
  const f = await fixture(), input = join(f.dir, 'tn93.fa');
  const content = ['A', 'B', 'C', 'D'].map((id, i) => `>${id}\n${i < 2 ? 'ACGT'.repeat(20) : 'GCGT'.repeat(4) + 'ACGT'.repeat(16)}\n`).join('');
  await writeFile(input, content, { flag: 'wx' });
  const inferred = launch(['phylogeny', ...f.args.map(value => value === f.input ? input : value), '--distance', 'tn93'], f.dir);
  assert.equal(inferred.status, 0, inferred.stderr);
  const saved = await readFile(f.output, 'utf8');
  const accepted = await executeAlignedPhylogenyRequest({ kind: 'replay', content: saved });
  assert.equal(accepted.options.distance, 'tn93'); assert.equal(accepted.source.fasta, content);
  assert.equal(accepted.record.resultId, JSON.parse(inferred.stdout).resultId);
  assert.deepEqual(accepted.result.tn93Comparisons?.find(pair => pair.taxonA === 'A' && pair.taxonB === 'C')?.pooledBaseCounts,
    { A: 36, C: 40, G: 44, T: 40 });
  const replay = launch(['phylogeny', 'replay', '--experiment', f.output], f.dir);
  assert.equal(replay.status, 0, replay.stderr); assert.equal(JSON.parse(replay.stdout).resultId, accepted.record.resultId);
  const bad = join(f.dir, 'missing-composition.fa'), output = join(f.dir, 'must-not-exist.json');
  await writeFile(bad, '>A\nAAAA\n>B\nGAAA\n>C\nAAAA\n', { flag: 'wx' });
  const rejected = await run(['infer', '--alignment', bad, '--source', 'Synthetic missing composition', '--distance', 'tn93', '--output', output]);
  assert.equal(rejected.code, 1); assert.match(rejected.stderr, /all four pooled/);
  await assert.rejects(stat(output), { code: 'ENOENT' });
});

test('actual launcher connects rooted phylogeny to ancestry and both replay commands retain its full lineage', async () => {
  const f = await fixture(), input = join(f.dir, 'ancestry.fa'), rootedPath = join(f.dir, 'rooted.json');
  const original = ['A', 'B', 'C', 'D'].map((id, i) => `>${id} original description\r\n${i < 2 ? 'A'.repeat(80) : 'G'.repeat(10) + 'A'.repeat(70)}${['N-', 'RN', '--', 'AA'][i]}\r\n`).join('');
  await writeFile(input, original, { flag: 'wx' });
  const infer = launch(['phylogeny', ...f.args.map(value => value === f.input ? input : value), '--distance', 'k80'], f.dir);
  assert.equal(infer.status, 0, infer.stderr);
  const rooted = launch(['phylogeny', ...rootArgs(f.output, rootedPath)], f.dir);
  assert.equal(rooted.status, 0, rooted.stderr);
  const settings = join(f.dir, 'ancestral-settings.json'), output = join(f.dir, 'ancestral.json');
  await writeFile(settings, JSON.stringify({ startColumn: 2, endColumn: 82, gapPolicy: 'missing', minPosterior: .75 }), { flag: 'wx' });
  const args = ['phylogeny', 'ancestral', '--experiment', rootedPath, '--license', 'CC0 synthetic terminal fixture', '--options', settings, '--output', output];
  const ancestral = launch(args, f.dir);
  assert.equal(ancestral.status, 0, ancestral.stderr);
  const content = await readFile(output, 'utf8'), summary = JSON.parse(ancestral.stdout);
  const accepted = await replayRootedAncestralExperiment(content);
  assert.equal(summary.resultId, accepted.record.resultId); assert.equal(summary.conditionalModel, 'JC69');
  assert.equal(accepted.result.alignmentColumns, 82); assert.equal(accepted.result.analyzedColumns, 81);
  assert.match(accepted.input.tree.method, /K80/); assert.equal(accepted.rootedSource.license, 'CC0 synthetic terminal fixture');
  assert.deepEqual(accepted.record.inputs[1].data, JSON.parse(await readFile(rootedPath, 'utf8')));
  for (const command of [['phylogeny', 'replay', '--experiment', output], ['ancestral', 'replay', output]]) {
    const copy = join(f.dir, `${command[0]}-verified.json`);
    const replayed = launch([...command, '--output', copy], f.dir);
    assert.equal(replayed.status, 0, replayed.stderr);
    assert.deepEqual(JSON.parse(await readFile(copy, 'utf8')), accepted.record);
  }
  for (const format of ['ancestral-fasta', 'alignment-fasta', 'splits']) {
    const destination = join(f.dir, `ancestral-${format}`);
    const exported = launch(['phylogeny', 'export', '--experiment', output, '--format', format, '--output', destination], f.dir);
    assert.equal(exported.status, 0, exported.stderr);
    const value = await readFile(destination, 'utf8');
    if (format === 'ancestral-fasta') assert.equal(value, ancestralFasta(accepted.result));
    if (format === 'alignment-fasta') assert.equal(value, original);
    if (format === 'splits') {
      const table = JSON.parse(value); assert.equal(table.selectedResultId, accepted.record.resultId);
      assert.deepEqual(table.splits, JSON.parse(await readFile(f.output, 'utf8')).fields.phylogeny.value.splits);
    }
  }
  assert.equal(launch(args, f.dir).status, 1); assert.equal(await readFile(output, 'utf8'), content);
}, 20000);

test('launcher ancestry rejects missing license, unrooted or p-distance parents, invalid settings and deadlines without output', async () => {
  const f = await fixture(); assert.equal((await run(f.args)).code, 0);
  const root = join(f.dir, 'rooted.json'); assert.equal((await run(rootArgs(f.output, root))).code, 0);
  const output = join(f.dir, 'must-not-exist.json');
  const args = ['ancestral', '--experiment', root, '--license', 'CC0 synthetic fixture', '--output', output];
  const badSettings = join(f.dir, 'bad-settings.json'); await writeFile(badSettings, '[]', { flag: 'wx' });
  for (const rejected of [args.filter(value => value !== '--license' && value !== 'CC0 synthetic fixture'),
    args.map(value => value === root ? f.output : value), args, [...args, '--options', badSettings], [...args, '--timeout-ms', '1']]) {
    const result = await run(rejected);
    assert.equal(result.code, 1); assert.equal(result.stdout, ''); await assert.rejects(stat(output), { code: 'ENOENT' });
  }
});
