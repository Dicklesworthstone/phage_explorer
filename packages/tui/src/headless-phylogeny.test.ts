import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, open, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createAlignedPhylogenyExperiment, resolvePhylogenyOptions, PHYLOGENY_LIMITS } from '../../core/src/analysis/aligned-phylogeny';
import { createAnalysisRecord, serializeAnalysisRecord, type AnalysisJson } from '../../core/src/analysis-result';
import { executePhylogenyTask, parsePhylogenyCommand, performPhylogenyTask, runPhylogenyCommand, type PhylogenyTask } from './headless-phylogeny';

const fasta = '>A\nAAAACCCC\n>B\nAAAACCCA\n>C\nAATTCCCC\n>D\nAATTCCCA\n';
const source = { name: 'CLI fixture', reference: 'Explicit synthetic aligned columns', kind: 'demo' as const };
const inferArgs = ['infer', '--input', 'input.fa', '--alignment', 'provided', '--name', source.name, '--reference', source.reference, '--output', 'out.json'];
const task = (): PhylogenyTask => ({ type: 'infer', content: fasta, source, options: resolvePhylogenyOptions({ bootstrap: 20, seed: 17 }) });
const temporary = () => mkdtemp(join(tmpdir(), 'phage-phylogeny-'));
const fileArgs = (input: string, output: string) => ['infer', '--input', input, '--alignment', 'provided', '--name', source.name, '--reference', source.reference,
  '--source', 'demo', '--bootstrap', '20', '--seed', '17', '--output', output];

test('commands require explicit alignment and provenance and retain safe defaults', () => {
  assert.deepEqual(parsePhylogenyCommand([]), { type: 'help' });
  assert.deepEqual(parsePhylogenyCommand(['--help']), { type: 'help' });
  const command = parsePhylogenyCommand(inferArgs);
  assert.equal(command.type, 'infer');
  if (command.type !== 'infer') throw new Error('Wrong command');
  assert.deepEqual(command.options, resolvePhylogenyOptions());
  assert.equal(command.source.kind, 'local');
  assert.equal(command.timeoutMs, 300000);
  assert.deepEqual(parsePhylogenyCommand(['verify', '--experiment', 'saved.json']), { type: 'verify', experimentPath: 'saved.json', timeoutMs: 300000 });
});

test('parser rejects malformed, repeated, inapplicable and silently coercible options', () => {
  const rejected = [
    [...inferArgs, '--seed', '1e2'], [...inferArgs, '--seed', '-1'], [...inferArgs, '--seed', '4294967296'],
    [...inferArgs, '--bootstrap', '19'], [...inferArgs, '--bootstrap', '201'], [...inferArgs, '--bootstrap', '20.5'],
    [...inferArgs, '--timeout-ms', '0'], [...inferArgs, '--timeout-ms', '3600001'], [...inferArgs, '--source', 'external'],
    [...inferArgs, '--distance', 'mash'], [...inferArgs, '--output', 'again.json'], [...inferArgs, '--unknown', 'x'],
    [...inferArgs, '--seed'], [...inferArgs, '--seed', '1\n'], inferArgs.filter(value => !['--alignment', 'provided'].includes(value)),
    inferArgs.map(value => value === 'provided' ? 'automatic' : value), ['export', '--experiment', 'x', '--output', 'y', '--format', 'pdf'],
    ['verify', '--experiment', 'x', '--seed', '2'], ['inspect', '--input', 'x', '--output', 'y'], ['infer', '--input', 'x'],
  ];
  for (const args of rejected) assert.throws(() => parsePhylogenyCommand(args), args.join(' '));
});

test('inspection reports shared complete-column coverage without printing bases', async () => {
  const result = await performPhylogenyTask({ type: 'inspect', content: '>B\nAANN\n>A\nAACC\n>C\nAAT-\n' });
  assert.deepEqual(result.summary, { taxa: ['A', 'B', 'C'], alignmentSites: 4, completeColumns: 2, excludedColumns: 2, homologyVerified: false });
  assert.equal(result.output, undefined);
});

test('headless output has exactly the same identity as the browser/core experiment', async () => {
  const result = await performPhylogenyTask(task());
  const direct = await createAlignedPhylogenyExperiment({ ...source, fasta }, { bootstrap: 20, seed: 17 });
  assert.equal(result.output, serializeAnalysisRecord(direct.record));
  assert.equal(result.summary.resultId, direct.record.resultId);
  assert.ok(!JSON.stringify(result.summary).includes('AAAACCCC'));
  const replay = await performPhylogenyTask({ type: 'verify', content: result.output! });
  assert.deepEqual(replay, result);
});

test('every export rejects a forged result even after its checksums are regenerated', async () => {
  const original = await createAlignedPhylogenyExperiment({ ...source, fasta });
  const record = structuredClone(original.record);
  record.fields.phylogeny.value = { ...(record.fields.phylogeny.value as Record<string, AnalysisJson>), variableSites: 999 };
  const forged = await createAnalysisRecord({ method: record.method, parameters: record.parameters, seed: record.seed, references: record.references,
    fields: record.fields, inputs: record.inputs.map(input => ({ id: input.id, accession: input.accession, source: input.source, description: input.description, data: input.data })) });
  const content = serializeAnalysisRecord(forged);
  for (const format of ['newick', 'distances-tsv', 'splits-tsv', 'alignment-fasta'] as const) {
    await assert.rejects(performPhylogenyTask({ type: 'export', content, format }), /Recomputed phylogeny differs/);
  }
  await assert.rejects(performPhylogenyTask({ type: 'verify', content }), /Recomputed phylogeny differs/);
});

test('a real worker computes the same result and terminates on success or failure', async () => {
  assert.deepEqual(await executePhylogenyTask(task(), 10000), await performPhylogenyTask(task()));
  await assert.rejects(executePhylogenyTask({ type: 'inspect', content: '>A\nATG\n' }, 10000), /at least three/);
});

test('a real worker retains a finite TN93 distance next to the large-genome saturation boundary', async () => {
  // Same independently counted 500,000-site table as the numerical oracle:
  // the purine logarithm's exact positive numerator is 63, not floating-point 64.
  const first = 'A'.repeat(112560) + 'C'.repeat(25273) + 'G'.repeat(220214) + 'T'.repeat(141953);
  const second = 'C'.repeat(74263) + 'G'.repeat(38297) + 'C'.repeat(25273 + 159096) + 'G'.repeat(61118) + 'T'.repeat(141953);
  const content = [first, first, second, second].map((sequence, i) => `>${'ABCD'[i]}\n${sequence}\n`).join('');
  const result = await executePhylogenyTask({ type: 'infer', content, source, options: resolvePhylogenyOptions({ distance: 'tn93' }) }, 10000);
  const record = JSON.parse(result.output!);
  assert.equal(result.summary.usedSites, 500000);
  assert.ok(Math.abs(record.fields.phylogeny.value.distances[0][2] - 6.492322731409131) < 2e-14);
  const replay = await executePhylogenyTask({ type: 'verify', content: result.output! }, 10000);
  assert.equal(replay.output, result.output);
});

test('worker cancellation and deadlines reject without returning a partial result', async () => {
  const controller = new AbortController(); controller.abort();
  await assert.rejects(executePhylogenyTask(task(), 10000, controller.signal), { name: 'AbortError' });
  const expensive: PhylogenyTask = { type: 'infer', content: ['A', 'B', 'C'].map(id => `>${id}\n${'A'.repeat(100000)}\n`).join(''),
    source, options: resolvePhylogenyOptions({ bootstrap: 200 }) };
  await assert.rejects(executePhylogenyTask(expensive, 1), /exceeded 1 ms/);
  const active = new AbortController();
  const running = executePhylogenyTask(expensive, 10000, active.signal);
  active.abort();
  await assert.rejects(running, { name: 'AbortError' });
});

test('files round-trip through inference, verification and export without overwriting', async () => {
  const directory = await temporary(), input = join(directory, 'aligned.fa'), output = join(directory, 'experiment.json'), copy = join(directory, 'copy.json');
  await writeFile(input, fasta);
  const summary = await runPhylogenyCommand(fileArgs(input, output));
  assert.equal(typeof summary, 'object');
  const first = await readFile(output, 'utf8');
  if (process.platform !== 'win32') assert.equal((await stat(output)).mode & 0o077, 0);
  await runPhylogenyCommand(['verify', '--experiment', output, '--output', copy]);
  assert.equal(await readFile(copy, 'utf8'), first);
  const tree = join(directory, 'tree.nwk');
  await runPhylogenyCommand(['export', '--experiment', copy, '--format', 'newick', '--output', tree]);
  assert.ok((await readFile(tree, 'utf8')).startsWith('[&U]'));
  const original = join(directory, 'original.fa');
  await runPhylogenyCommand(['export', '--experiment', copy, '--format', 'alignment-fasta', '--output', original]);
  assert.equal(await readFile(original, 'utf8'), fasta);
  await assert.rejects(runPhylogenyCommand(fileArgs(input, output)), /EEXIST/);
  assert.equal(await readFile(output, 'utf8'), first);
  if (process.platform !== 'win32') {
    const link = join(directory, 'linked-output.json');
    await symlink(output, link);
    await assert.rejects(runPhylogenyCommand(fileArgs(input, link)), /EEXIST/);
    assert.equal(await readFile(output, 'utf8'), first);
  }
});

test('invalid computation and aborted requests create no output file', async () => {
  const directory = await temporary(), input = join(directory, 'bad.fa'), output = join(directory, 'must-not-exist.json');
  await writeFile(input, '>A\nNNNN\n>B\nNNNN\n>C\nNNNN\n');
  await assert.rejects(runPhylogenyCommand(fileArgs(input, output)), /No complete/);
  await assert.rejects(access(output), /ENOENT/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(runPhylogenyCommand(fileArgs(input, output), controller.signal), { name: 'AbortError' });
  await assert.rejects(access(output), /ENOENT/);
});

test('bounded reader rejects oversized files, directories and invalid UTF-8', async () => {
  const directory = await temporary(), large = join(directory, 'large.fa'), invalid = join(directory, 'invalid.fa');
  const file = await open(large, 'wx');
  try { await file.truncate(2 * 1024 * 1024 + 1); } finally { await file.close(); }
  await assert.rejects(runPhylogenyCommand(['inspect', '--input', large]), /exceeds/);
  await assert.rejects(runPhylogenyCommand(['inspect', '--input', directory]), /regular file|EISDIR/);
  await writeFile(invalid, Buffer.from([0xff, 0xfe, 0x41]));
  await assert.rejects(runPhylogenyCommand(['inspect', '--input', invalid]));
});


test('physical FASTA import/export preserves a UTF-8 BOM while saved JSON accepts one', async () => {
  const directory = await temporary(), input = join(directory, 'bom.fa'), output = join(directory, 'bom.json'), original = join(directory, 'original.fa');
  const text = '\uFEFF' + fasta.replaceAll('\n', '\r\n');
  await writeFile(input, text);
  await runPhylogenyCommand(fileArgs(input, output));
  const saved = await readFile(output, 'utf8');
  assert.equal(JSON.parse(saved).inputs[0].data.fasta, text);
  const withBom = join(directory, 'bom-experiment.json');
  await writeFile(withBom, '\uFEFF' + saved);
  await runPhylogenyCommand(['export', '--experiment', withBom, '--format', 'alignment-fasta', '--output', original]);
  assert.deepEqual(await readFile(original), await readFile(input));
});

test('K80 parses, runs in the headless worker and exports the original model with verified identity', async () => {
  const parsed = parsePhylogenyCommand([...inferArgs, '--distance', 'k80']);
  assert.ok(parsed.type === 'infer');
  assert.equal(parsed.options.distance, 'k80');
  const content = ['A', 'B', 'C', 'D'].map((id, i) => '>' + id + '\n' + (i < 2 ? 'A'.repeat(80) : 'G'.repeat(10) + 'A'.repeat(70))).join('\n');
  const options = resolvePhylogenyOptions({ distance: 'k80', bootstrap: 20, seed: 0 });
  const request: PhylogenyTask = { type: 'infer', content, source, options };
  const direct = await createAlignedPhylogenyExperiment({ ...source, fasta: content }, options);
  const performed = await performPhylogenyTask(request);
  assert.equal(performed.output, serializeAnalysisRecord(direct.record));
  assert.deepEqual(await executePhylogenyTask(request, 10000), performed);
  assert.deepEqual(await performPhylogenyTask({ type: 'verify', content: performed.output! }), performed);
  const exported = await performPhylogenyTask({ type: 'export', content: performed.output!, format: 'distances-tsv' });
  assert.match(exported.output!, /# distance_method\tk80\n/);
  assert.ok(Math.abs(direct.result.distances[0][2] - 0.14384103622589045) < 1e-12);
  await assert.rejects(executePhylogenyTask({ ...request, content: '>A\nAAAA\n>B\nGGAA\n>C\nAAAA\n' }, 10000), /K80 is undefined/);
});

test('TN93 survives headless worker inference, verified replay and annotated exports', async () => {
  const parsed = parsePhylogenyCommand([...inferArgs, '--distance', 'tn93']);
  assert.ok(parsed.type === 'infer'); assert.equal(parsed.options.distance, 'tn93');
  const content = ['A', 'B', 'C', 'D'].map((id, i) => `>${id}\n${i < 2 ? 'ACGT'.repeat(20) : 'GCGT'.repeat(4) + 'ACGT'.repeat(16)}\n`).join('');
  const options = resolvePhylogenyOptions({ distance: 'tn93', bootstrap: 20, seed: 0 });
  const direct = await createAlignedPhylogenyExperiment({ ...source, fasta: content }, options);
  const request: PhylogenyTask = { type: 'infer', content, source, options };
  const performed = await executePhylogenyTask(request, 10000);
  assert.equal(performed.output, serializeAnalysisRecord(direct.record));
  assert.deepEqual(await performPhylogenyTask({ type: 'verify', content: performed.output! }), performed);
  const evidence = direct.result.tn93Comparisons!.find(pair => pair.taxonA === 'A' && pair.taxonB === 'C')!;
  assert.deepEqual(evidence.pooledBaseCounts, { A: 36, C: 40, G: 44, T: 40 });
  assert.equal(evidence.purineTransitions, 4); assert.equal(evidence.pyrimidineTransitions, 0);
  for (const format of ['distances-tsv', 'splits-tsv'] as const) {
    const exported = await performPhylogenyTask({ type: 'export', content: performed.output!, format });
    assert.match(exported.output!, /# distance_method\ttn93\n/);
    assert.match(exported.output!, /# tn93_frequency_policy\tpairwise pooled over retained columns; re-estimated per bootstrap\n/);
    assert.match(exported.output!, /# bootstrap_missing_composition\t0\n/);
  }
  await assert.rejects(executePhylogenyTask({ ...request, content: '>A\nAAAA\n>B\nGAAA\n>C\nAAAA\n' }, 10000), /all four pooled/);
});

test('block bootstrap parsing is explicit, bounded and canonical at one site', () => {
  const legacy = parsePhylogenyCommand([...inferArgs, '--bootstrap', '20']);
  const oneSite = parsePhylogenyCommand([...inferArgs, '--bootstrap', '20', '--bootstrap-block-size', '1']);
  assert.deepEqual(oneSite, legacy);
  const block = parsePhylogenyCommand([...inferArgs, '--bootstrap', '20', '--bootstrap-block-size', '3']);
  assert.ok(block.type === 'infer');
  assert.equal(block.options.bootstrapBlockSize, 3);
  for (const value of ['0', '-1', '1.5', '1e2', String(PHYLOGENY_LIMITS.sites + 1), 'NaN', '2\n']) {
    assert.throws(() => parsePhylogenyCommand([...inferArgs, '--bootstrap', '20', '--bootstrap-block-size', value]));
  }
  assert.throws(() => parsePhylogenyCommand([...inferArgs, '--bootstrap-block-size', '2']), /bootstrap/i);
  assert.throws(() => parsePhylogenyCommand(['verify', '--experiment', 'saved.json', '--bootstrap-block-size', '2']));
});

test('block bootstrap runs in a real headless worker and verifies the exact core record', async () => {
  const options = resolvePhylogenyOptions({ bootstrap: 40, seed: 17, bootstrapBlockSize: 2,
    excludedRegions: [{ start: 3, end: 4 }] });
  const request: PhylogenyTask = { type: 'infer', content: fasta, source, options };
  const direct = await createAlignedPhylogenyExperiment({ ...source, fasta }, options);
  const performed = await performPhylogenyTask(request);
  assert.equal(direct.record.method.version, '5.0.0');
  assert.equal(performed.output, serializeAnalysisRecord(direct.record));
  assert.deepEqual(performed.summary.blockResampling, direct.result.blockResampling);
  assert.deepEqual(direct.result.blockResampling!.runs, [
    { start: 0, end: 3, blockSize: 2 }, { start: 4, end: 8, blockSize: 2 },
  ]);
  assert.deepEqual(await executePhylogenyTask(request, 10000), performed);
  assert.deepEqual(await performPhylogenyTask({ type: 'verify', content: performed.output! }), performed);
  for (const format of ['distances-tsv', 'splits-tsv'] as const) {
    const exported = await performPhylogenyTask({ type: 'export', content: performed.output!, format });
    assert.match(exported.output!, /# bootstrap_resampling\tstratified-circular-block\n/);
    assert.match(exported.output!, /# bootstrap_block_size\t2\n/);
    assert.match(exported.output!, /# bootstrap_run_coordinates\toriginal-source-alignment; zero-based; end-exclusive\n/);
  }
  await assert.rejects(executePhylogenyTask({ ...request, options: resolvePhylogenyOptions({ bootstrap: 20, bootstrapBlockSize: 8 }) }, 10000), /cannot vary site counts/);
});
