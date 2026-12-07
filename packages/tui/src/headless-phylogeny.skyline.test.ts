import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rename, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord } from '../../core/src/analysis-result';
import { createDatedTreeRecord, exportDatedNewick, fitDatedTree } from '../../core/src/analysis/strict-clock';
import type { TemporalDataset } from '../../core/src/analysis/temporal-signal';
import { createAlignedPhylogenyExperiment } from '../../core/src/analysis/aligned-phylogeny';
import { rootAlignedPhylogenyExperiment } from '../../core/src/analysis/phylogeny-rooting';
import { createRootedDatingExperiment, createRootedTemporalExperiment } from '../../core/src/analysis/phylogeny-temporal';
import { createSkylineExperiment, replaySkylineExperiment, exportSkylineTsv } from '../../core/src/analysis/coalescent-skyline';
import { executePhylogenyTask, parsePhylogenyCommand, performPhylogenyTask, runPhylogenyCommand } from './headless-phylogeny';
import { parsePhylogenyCommand as parseInstalledCommand, executePhylogenyCommand } from '../../../scripts/phylogeny';
import { executableBuildOptions, executableCompileArgs } from '../../../scripts/build';

const directory = () => mkdtemp(join(tmpdir(), 'phage-skyline-native-'));
const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} differs from ${expected}`);
const absent = (path: string) => assert.rejects(stat(path), { code: 'ENOENT' });
function datedInput(): TemporalDataset {
  // Independently chosen dates: root 2000, X 2002, A 2003, B 2004, C 2006.
  // Every branch is 0.01 substitutions/site/year times its duration.
  return { format: 'phage-explorer-temporal-signal', version: 1, name: 'PRIVATE_COHORT',
    source: { kind: 'demo', description: 'PRIVATE_PROVENANCE', reference: null, license: 'CC0' },
    tree: { newick: '(A:.03,(B:.02,C:.04)X:.02)R;', units: 'substitutions/site', inferredWithoutDates: true,
      method: 'Analytical synthetic branches', rooting: 'Known synthetic root', alignmentProvenance: 'Not a measured alignment' },
    samples: ['A', 'B', 'C'].map((id, index) => ({ id, accession: null, collectionDate: [2003, 2004, 2006][index],
      dateSource: 'PRIVATE_DATE_NOTE', permutationGroup: null })) };
}
async function standaloneParent() {
  const dataset = datedInput();
  const dating = fitDatedTree(dataset, { rateMode: 'fixed', fixedRate: .01, rateSource: 'Independent synthetic fixture rate' });
  assert.equal(dating.status, 'fitted');
  const record = await createDatedTreeRecord(dataset, dating);
  return { dataset, dating, record, content: serializeAnalysisRecord(record) };
}
async function linkedParent() {
  const fasta = ['A', 'B', 'C', 'D'].map((id, i) =>
    `>${id} private original header\r\n${'A'.repeat(i * 5)}${'G'.repeat(i + 1)}${'A'.repeat(99 - i * 6)}\r\n`).join('');
  const original = await createAlignedPhylogenyExperiment({ name: 'Linked synthetic control', kind: 'demo',
    reference: 'Explicit synthetic homology assumption', fasta }, { distance: 'jc69' });
  const rooted = await rootAlignedPhylogenyExperiment(serializeAnalysisRecord(original.record), {
    outgroup: ['A'], fractionFromOutgroup: .25, evidence: 'Explicit synthetic root independent of dates', dateIndependent: true });
  const metadata = { name: 'Linked dated control', kind: 'demo' as const, description: 'Synthetic independent dates',
    reference: null, license: 'CC0', dateIndependent: true as const,
    sampleTable: 'sampleId,collectionDate,dateSource\nA,2000.0,synthetic\nB,2001.0,synthetic\nC,2002.0,synthetic\nD,2003.0,synthetic\n' };
  const temporal = await createRootedTemporalExperiment(serializeAnalysisRecord(rooted.record), metadata, { permutations: 24, seed: 0 });
  const parent = await createRootedDatingExperiment(serializeAnalysisRecord(temporal.record), {
    rateMode: 'fixed', fixedRate: .005, rateSource: 'Synthetic conditional rate, not an estimate' });
  assert.equal(parent.dating.status, 'fitted');
  return { parent, fasta, content: serializeAnalysisRecord(parent.datingRecord) };
}
const args = (input: string, output: string, size = '1') => ['skyline', '--experiment', input,
  '--events-per-group', size, '--output', output];

describe('native conditional coalescent skyline', () => {
  it('requires explicit dating/output paths and bounded grouping without replay overrides', () => {
    assert.deepEqual(parsePhylogenyCommand(args('dated.json', 'skyline.json', '2')), {
      type: 'skyline', experimentPath: 'dated.json', outputPath: 'skyline.json', timeoutMs: 300000, options: { eventsPerGroup: 2 } });
    assert.deepEqual(parseInstalledCommand(args('dated.json', 'skyline.json', '2')), {
      type: 'skyline', experiment: 'dated.json', output: 'skyline.json', timeoutMs: 300000, options: { eventsPerGroup: 2 } });
    for (const cutoff of ['.01', '2', '1e2']) {
      const argv = [...args('dated.json', 'skyline.json', '2'), '--support-deviance', cutoff];
      const native = parsePhylogenyCommand(argv), installed = parseInstalledCommand(argv);
      assert.equal(native.type, 'skyline'); assert.equal(installed.type, 'skyline');
      if (native.type !== 'skyline' || installed.type !== 'skyline') throw new Error('Expected skyline parsers.');
      assert.deepEqual(native.options, { eventsPerGroup: 2, supportDeviance: Number(cutoff) });
      assert.deepEqual(installed.options, native.options);
    }
    for (const cutoff of ['0', '-1', '.009', '100.01', 'NaN', 'Infinity', '0x2', '2junk', ' 2', '1e1000']) {
      const argv = [...args('a', 'b'), '--support-deviance', cutoff];
      assert.throws(() => parsePhylogenyCommand(argv)); assert.throws(() => parseInstalledCommand(argv));
    }
    for (const size of ['0', '-1', '1.5', '128', 'NaN', 'Infinity', '0x2']) {
      assert.throws(() => parsePhylogenyCommand(args('a', 'b', size)));
      assert.throws(() => parseInstalledCommand(args('a', 'b', size)));
    }
    for (const invalid of [args('a', 'b').slice(0, 3), [...args('a', 'b'), '--events-per-group', '3'],
      [...args('a', 'b'), '--population-size', '1000'], [...args('a', 'b'), '--timeout-ms', '0']]) {
      assert.throws(() => parsePhylogenyCommand(invalid)); assert.throws(() => parseInstalledCommand(invalid));
    }
    assert.throws(() => parsePhylogenyCommand(['verify', '--experiment', 'x', '--events-per-group', '2']));
    assert.throws(() => parseInstalledCommand(['replay', '--experiment', 'x', '--events-per-group', '2']));
    assert.throws(() => parsePhylogenyCommand(['verify', '--experiment', 'x', '--support-deviance', '2']));
    assert.throws(() => parseInstalledCommand(['replay', '--experiment', 'x', '--support-deviance', '2']));
  });

  it('integrates serial-sampling exposure through the actual worker and preserves complete parent evidence', async () => {
    const parent = await standaloneParent();
    const actual = await executePhylogenyTask({ type: 'skyline', content: parent.content, options: { eventsPerGroup: 1 } }, 30000);
    const restored = await replaySkylineExperiment(actual.output!);
    assert.deepEqual(restored.parentRecord, parent.record);
    assert.equal(restored.result.groups.length, 2);
    // Backwards: C alone 2006–2004; B+C for 2004–2003; A+B+C for
    // 2003–2002, then A+X for 2002–2000. Exposure is 1+3, then 2.
    close(restored.result.groups[0].lineagePairYears, 4);
    close(restored.result.groups[1].lineagePairYears, 2);
    close(restored.result.totalLineagePairYears, 6);
    close(restored.result.groups[0].populationScaleYears!, 4);
    assert.equal(actual.summary.populationCounts, false); assert.equal(actual.summary.clockValidated, false);
    assert.equal(actual.summary.datingResultId, parent.record.resultId);
    assert.ok(!JSON.stringify(actual.summary).includes('PRIVATE_'));
    const grouped = await executePhylogenyTask({ type: 'skyline', content: parent.content, options: { eventsPerGroup: 2, supportDeviance: 2 } }, 30000);
    const result = await replaySkylineExperiment(grouped.output!);
    assert.equal(result.result.groups.length, 1); close(result.result.groups[0].populationScaleYears!, 3);
    assert.equal(result.record.method.version, '2.0.0');
    close(result.result.groups[0].likelihoodSupport!.lowerScaleYears!, 3 * .4241463687751388);
    close(result.result.groups[0].likelihoodSupport!.upperScaleYears!, 3 * 3.3144458236686757);
    assert.equal(grouped.summary.uncertainty, 'conditional-likelihood-support');
    assert.deepEqual(grouped.summary.likelihoodSupport, result.result.likelihoodSupport);
    assert.notEqual(result.record.resultId, restored.record.resultId);
  });

  it('writes private JSON, verifies it, and exports exact groups, original dating and dated Newick', async () => {
    const parent = await standaloneParent(), dir = await directory(), input = join(dir, 'dated.json'), output = join(dir, 'skyline.json');
    await writeFile(input, '\uFEFF' + parent.content, { flag: 'wx' });
    const summary = await runPhylogenyCommand([...args(input, output), '--support-deviance', '2']);
    const content = await readFile(output, 'utf8'), experiment = await replaySkylineExperiment(content);
    assert.equal((summary as Record<string, unknown>).resultId, experiment.record.resultId);
    if (process.platform !== 'win32') assert.equal((await stat(output)).mode & 0o777, 0o600);
    const copy = join(dir, 'verified.json');
    await runPhylogenyCommand(['verify', '--experiment', output, '--output', copy]);
    assert.equal(await readFile(copy, 'utf8'), content);
    for (const [format, expected] of [['skyline-tsv', exportSkylineTsv(experiment.record)],
      ['dating-experiment', parent.content], ['dated-newick', exportDatedNewick(parent.dating)]] as const) {
      const path = join(dir, format + '.txt');
      await runPhylogenyCommand(['export', '--experiment', output, '--format', format, '--output', path]);
      assert.equal(await readFile(path, 'utf8'), expected);
    }
    await assert.rejects(runPhylogenyCommand(['export', '--experiment', output, '--format', 'alignment-fasta',
      '--output', join(dir, 'invented.fa')]), /absent|requires/);
    await absent(join(dir, 'invented.fa'));
  });

  it('preserves the linked alignment/date chain and original parent exports without dropping diagnostics', async () => {
    const linked = await linkedParent();
    const actual = await executePhylogenyTask({ type: 'skyline', content: linked.content, options: { eventsPerGroup: 2, supportDeviance: 2 } }, 30000);
    const experiment = await replaySkylineExperiment(actual.output!);
    assert.deepEqual(experiment.parentRecord, linked.parent.datingRecord);
    assert.deepEqual(experiment.temporal?.result.options, linked.parent.result.options);
    const verified = await executePhylogenyTask({ type: 'verify', content: actual.output! }, 30000);
    assert.equal(verified.output, actual.output);
    const fasta = await executePhylogenyTask({ type: 'export', content: actual.output!, format: 'alignment-fasta' }, 30000);
    assert.equal(fasta.output, linked.fasta);
    const samples = await performPhylogenyTask({ type: 'export', content: actual.output!, format: 'samples-table' });
    assert.equal(samples.output, linked.parent.rootedSource.metadata.sampleTable);
    const dates = await performPhylogenyTask({ type: 'export', content: actual.output!, format: 'dates-tsv' });
    assert.ok(dates.output!.includes(`# skyline_result_id\t${experiment.record.resultId}`));
    assert.ok(dates.output!.includes(`# selected_result_id\t${linked.parent.datingRecord.resultId}`));
  });

  it('rejects rehashed fabricated evidence and inappropriate parents before any output', async () => {
    const parent = await standaloneParent(), dir = await directory();
    const experiment = await createSkylineExperiment(parent.content);
    const record = structuredClone(experiment.record);
    const field = Object.values(record.fields).find(value => value.value && typeof value.value === 'object'
      && 'groups' in value.value)!;
    assert.ok(field, 'The result record must contain the derived groups.');
    (field.value as { groups: Array<{ lineagePairYears: number }> }).groups[0].lineagePairYears += 1;
    const forged = serializeAnalysisRecord(await createAnalysisRecord({ ...record,
      inputs: record.inputs.map(({ sha256: _sha, ...input }) => input) }));
    await parseAnalysisRecord(forged); // Hash-valid does not make the fabricated exposure valid.
    await writeFile(join(dir, 'forged.json'), forged, { flag: 'wx' });
    await assert.rejects(runPhylogenyCommand(['export', '--experiment', join(dir, 'forged.json'), '--format', 'skyline-tsv',
      '--output', join(dir, 'forged.tsv')]), /differs|recomputed|replay/i);
    await absent(join(dir, 'forged.tsv'));
    await assert.rejects(performPhylogenyTask({ type: 'export', content: parent.content, format: 'skyline-tsv' }), /skyline experiment/);
    await assert.rejects(performPhylogenyTask({ type: 'skyline', content: JSON.stringify(parent.dataset), options: { eventsPerGroup: 1 } }));
    const unresolved = fitDatedTree(parent.dataset, { minimumRate: .1 });
    assert.notEqual(unresolved.status, 'fitted');
    await assert.rejects(executePhylogenyTask({ type: 'skyline',
      content: serializeAnalysisRecord(await createDatedTreeRecord(parent.dataset, unresolved)), options: { eventsPerGroup: 1 } }, 30000), /fitted|unavailable|certified/i);
  });

  it('retains files and symbolic-link targets and leaves no output after timeout or cancellation', async () => {
    const { content } = await standaloneParent(), dir = await directory(), input = join(dir, 'parent.json');
    await writeFile(input, content, { flag: 'wx' });
    const existing = join(dir, 'existing.json'); await writeFile(existing, 'keep this file', { flag: 'wx' });
    await assert.rejects(runPhylogenyCommand(args(input, existing)), { code: 'EEXIST' });
    const link = join(dir, 'linked.json'); await symlink(existing, link);
    await assert.rejects(runPhylogenyCommand(args(input, link)), { code: 'EEXIST' });
    assert.equal(await readFile(existing, 'utf8'), 'keep this file');
    const controller = new AbortController();
    const pending = executePhylogenyTask({ type: 'skyline', content, options: { eventsPerGroup: 1 } }, 30000, controller.signal);
    controller.abort(); await assert.rejects(pending, { name: 'AbortError' });
    await assert.rejects(runPhylogenyCommand(args(input, join(dir, 'cancelled.json')), controller.signal), { name: 'AbortError' });
    await absent(join(dir, 'cancelled.json'));
    await assert.rejects(runPhylogenyCommand([...args(input, join(dir, 'timeout.json')), '--timeout-ms', '1']), /exceeded/);
    await absent(join(dir, 'timeout.json'));
    await writeFile(join(dir, 'bad.json'), Buffer.from([0xff, 0xfe]), { flag: 'wx' });
    await assert.rejects(runPhylogenyCommand(args(join(dir, 'bad.json'), join(dir, 'bad-out.json'))));
    await absent(join(dir, 'bad-out.json'));
  });

  it('uses the same creation and replay worker through the installed command parser', async () => {
    const parent = await standaloneParent(), dir = await directory(), input = join(dir, 'dated.json'), output = join(dir, 'skyline.json');
    await writeFile(input, parent.content, { flag: 'wx' });
    const command = parseInstalledCommand([...args(input, output, '2'), '--support-deviance', '2']);
    assert.equal(command.type, 'skyline');
    if (command.type !== 'skyline') throw new Error('Expected skyline command.');
    const summary = await executePhylogenyCommand(command);
    const expected = await createSkylineExperiment(parent.content, { eventsPerGroup: 2, supportDeviance: 2 });
    assert.equal(summary.resultId, expected.record.resultId);
    assert.equal(await readFile(output, 'utf8'), serializeAnalysisRecord(expected.record));
    const replay = await executePhylogenyCommand({ type: 'replay', experiment: output, output: join(dir, 'verified.json') });
    assert.equal(replay.verified, true); assert.equal(replay.resultId, expected.record.resultId);
    await executePhylogenyCommand({ type: 'export', experiment: output, output: join(dir, 'groups.tsv'), format: 'skyline-tsv' });
    assert.equal(await readFile(join(dir, 'groups.tsv'), 'utf8'), exportSkylineTsv(expected.record));
  });
});

async function runProcess(args: string[], cwd: string, isolated = false) {
  const child = Bun.spawn(args, { cwd, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
    ...(isolated ? { env: { ...process.env, PATH: cwd, NODE_PATH: '', NODE_OPTIONS: '',
      PHAGE_EXPLORER_DB_PATH: join(cwd, 'absent.db'), PHAGE_DB_PATH: join(cwd, 'absent.db') } } : {}) });
  const timer = setTimeout(() => child.kill('SIGKILL'), 90000);
  try {
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { code, stdout, stderr };
  } finally { clearTimeout(timer); }
}

it('creates, replays and exports a skyline inside the relocated production executable with its embedded worker', async () => {
  const staging = await directory(), cwd = await directory(), retained = await directory();
  const bundled = await Bun.build(executableBuildOptions(staging));
  assert.equal(bundled.success, true, bundled.logs.map(String).join('\n'));
  const name = process.platform === 'win32' ? 'phage-explorer.exe' : 'phage-explorer';
  const built = await runProcess([process.execPath, ...executableCompileArgs(staging, join(staging, name)).slice(1)], staging);
  assert.equal(built.code, 0, built.stderr);
  const binary = join(cwd, name); await copyFile(join(staging, name), binary);
  await rename(staging, join(retained, 'retained-build'));
  const parent = await standaloneParent(); await writeFile(join(cwd, 'dating.json'), parent.content, { flag: 'wx' });
  const result = await runProcess([binary, 'phylogeny', ...args('dating.json', 'skyline.json', '2'), '--support-deviance', '2'], cwd, true);
  assert.equal(result.code, 0, result.stderr);
  const saved = await readFile(join(cwd, 'skyline.json'), 'utf8');
  const record = await parseAnalysisRecord(saved);
  assert.equal(JSON.parse(result.stdout).resultId, record.resultId);
  assert.equal(JSON.parse(result.stdout).groups, 1);
  assert.equal(record.method.version, '2.0.0');
  assert.equal(JSON.parse(result.stdout).likelihoodSupport.minimumRelativeLikelihood, Math.exp(-1));
  const replay = await runProcess([binary, 'phylogeny', 'replay', '--experiment', 'skyline.json', '--output', 'copy.json'], cwd, true);
  assert.equal(replay.code, 0, replay.stderr); assert.equal(await readFile(join(cwd, 'copy.json'), 'utf8'), saved);
  const exported = await runProcess([binary, 'phylogeny', 'export', '--experiment', 'skyline.json', '--format', 'skyline-tsv', '--output', 'groups.tsv'], cwd, true);
  assert.equal(exported.code, 0, exported.stderr);
  assert.equal(await readFile(join(cwd, 'groups.tsv'), 'utf8'), exportSkylineTsv(record));
}, 120000);
