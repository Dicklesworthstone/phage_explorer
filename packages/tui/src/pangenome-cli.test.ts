import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pangenomeMain, parsePangenomeCommand } from '../../../scripts/pangenome';
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord } from '../../core/src/analysis-result';
import { parsePangenomeInput } from '../../core/src/analysis/alignment-pangenome';
import { replayPangenomeInversionExperiment } from '../../core/src/analysis/pangenome-inversions';
import { replayAnalysisRecord } from '../../core/src/analysis-replay';

async function run(args: string[]) {
  let stdout = '', stderr = '';
  const code = await pangenomeMain(args, text => { stdout += text; }, text => { stderr += text; });
  return { code, stdout, stderr };
}
async function fixture(sequence = 'ACGTCAGT', query = 'ACGTGCAGT') {
  const dir = await mkdtemp(join(tmpdir(), 'phage-pangenome-'));
  const input = join(dir, 'sequences.fasta'), output = join(dir, 'experiment.json');
  await writeFile(input, `>reference\n${sequence}\n>query\n${query}\n`);
  return { dir, input, output };
}
const build = (input: string, output: string, extra: string[] = []) =>
  ['build', '--input', input, '--output', output, '--reference', 'reference', '--alignment', 'wavefront', ...extra];
const absent = async (path: string) => { await assert.rejects(stat(path), { code: 'ENOENT' }); };
const inversions = (parent: string, output: string) => ['inversions', '--experiment', parent, '--output', output,
  '--minimum-length', '4', '--flank-length', '2', '--minimum-changed-bases', '2'];
async function inversionFixture() {
  // Reference gaps precede an independently known AAGC -> GCTT reverse complement.
  // It has unchanged GG/AA flanks, with different source/alignment coordinates.
  const f = await fixture('--GGGAAGCAAA', 'CCGGGGCTTAAA');
  const built = await run(['build', '--input', f.input, '--output', f.output, '--reference', 'reference', '--alignment', 'provided']);
  assert.equal(built.code, 0, built.stderr);
  const parent = await readFile(f.output, 'utf8');
  const parentContent = '\uFEFF\r\n' + JSON.stringify(JSON.parse(parent), null, 1).replaceAll('\n', '\r\n') + '\r\n';
  const parentPath = join(f.dir, 'original-parent.json'), childPath = join(f.dir, 'inversions.json');
  await writeFile(parentPath, parentContent);
  return { ...f, parentContent, parentPath, childPath };
}

describe('pangenome command-line workflow', () => {
  it('requires explicit alignment/reference settings and rejects unsupported, repeated or malformed options', () => {
    assert.deepEqual(parsePangenomeCommand(['--help']), { type: 'help' });
    assert.deepEqual(parsePangenomeCommand(build('a', 'b')), { type: 'build', inputPath: 'a', outputPath: 'b',
      options: { referenceId: 'reference', alignment: 'wavefront', terminalGaps: 'missing' } });
    for (const args of [[], ['unknown'], ['build', '--input', 'a', '--output', 'b'],
      ['build', '--alignment', 'global', '--input', 'a', '--output', 'b'],
      [...build('a', 'b'), '--alignment', 'global'], [...build('a', 'b'), '--terminal-gaps', 'infer'],
      ['inspect', '--input'], ['inspect', '--input', 'a', '--force', 'true'], ['inspect', '--input', 'x\u001b[31m'],
      ['export', '--experiment', 'a', '--format', 'unsupported', '--output', 'b'], ['verify', '--experiment', '--output'],
    ]) assert.throws(() => parsePangenomeCommand(args));
    // VCF and its exact reference FASTA are supported exports since 4286c84.
    // Keep the unknown-format negative control above; reject neither real format.
    for (const format of ['vcf', 'reference-fasta'] as const) {
      assert.deepEqual(parsePangenomeCommand(['export', '--experiment', 'a', '--format', format, '--output', 'b']),
        { type: 'export', experimentPath: 'a', outputPath: 'b', format });
    }
  });
  it('builds, verifies and exports a genome-scale graph using actual local files and safe summaries', async () => {
    const a = 'ACGT'.repeat(5000), b = a.slice(0, 10000) + 'T' + a.slice(10001);
    const f = await fixture(a, b);
    const inspected = await run(['inspect', '--input', f.input]);
    assert.equal(inspected.code, 0); assert.equal(inspected.stderr, '');
    assert.deepEqual(JSON.parse(inspected.stdout).sequences.map((s: { id: string; ungappedLength: number }) => [s.id, s.ungappedLength]), [['query', 20000], ['reference', 20000]]);
    const built = await run(build(f.input, f.output));
    assert.equal(built.code, 0, built.stderr);
    const summary = JSON.parse(built.stdout);
    assert.equal(summary.variants, 1); assert.equal(summary.referenceLength, 20000); assert.equal(summary.method.version, '3');
    assert.equal(summary.verified, false); assert.equal(summary.wavefront.pairs[0].distance, 1);
    assert(!built.stdout.includes(a.slice(0, 40))); assert(!inspected.stdout.includes(a.slice(0, 40)));
    const saved = await readFile(f.output, 'utf8'), record = await parseAnalysisRecord(saved);
    assert.equal(record.resultId, summary.resultId);
    if (process.platform !== 'win32') assert.equal((await stat(f.output)).mode & 0o777, 0o600);
    const copy = join(f.dir, 'verified.json');
    const verified = await run(['verify', '--experiment', f.output, '--output', copy]);
    assert.equal(verified.code, 0, verified.stderr); assert.equal(JSON.parse(verified.stdout).verified, true);
    assert.equal(JSON.parse(verified.stdout).resultId, record.resultId);
    assert.equal(await readFile(copy, 'utf8'), saved);
    const gfaPath = join(f.dir, 'graph.gfa'), fastaPath = join(f.dir, 'aligned.fasta'), datasetPath = join(f.dir, 'dataset.json');
    for (const [format, output] of [['gfa', gfaPath], ['fasta', fastaPath], ['dataset', datasetPath]]) {
      const result = await run(['export', '--experiment', f.output, '--format', format, '--output', output]);
      assert.equal(result.code, 0, result.stderr); assert.equal(JSON.parse(result.stdout).verified, true);
      assert(!result.stdout.includes(a.slice(0, 40)));
    }
    // Independent GFA reader checks that the exported paths still spell both genomes.
    const segments = new Map<string, string>(), spellings: string[] = [];
    for (const line of (await readFile(gfaPath, 'utf8')).split('\n')) {
      const parts = line.split('\t');
      if (parts[0] === 'S') segments.set(parts[1], parts[2]);
      if (parts[0] === 'P') spellings.push(parts[2].split(',').map(id => { assert(id.endsWith('+')); return segments.get(id.slice(0, -1)); }).join(''));
    }
    assert.deepEqual(spellings.sort(), [a, b].sort());
    assert.deepEqual(parsePangenomeInput(await readFile(fastaPath, 'utf8')).sequences.map(s => s.sequence.replaceAll('-', '')).sort(), [a, b].sort());
    const dataset = parsePangenomeInput(await readFile(datasetPath, 'utf8'));
    assert.deepEqual(dataset.sequences.map(s => s.sequence).sort(), [a, b].sort());
    const rebuilt = join(f.dir, 'rebuilt.json');
    assert.equal((await run(build(datasetPath, rebuilt))).code, 0);
    assert.equal((await parseAnalysisRecord(await readFile(rebuilt, 'utf8'))).resultId, record.resultId);
  });
  it('refuses existing output files and symlinks without altering them', async () => {
    const f = await fixture();
    assert.equal((await run(build(f.input, f.output))).code, 0);
    const original = await readFile(f.output, 'utf8');
    assert.equal((await run(build(f.input, f.output))).code, 1);
    assert.equal((await run(['verify', '--experiment', f.output, '--output', f.output])).code, 1);
    assert.equal((await run(['export', '--experiment', f.output, '--format', 'gfa', '--output', f.output])).code, 1);
    assert.equal(await readFile(f.output, 'utf8'), original);
    const source = await readFile(f.input, 'utf8');
    assert.equal((await run(build(f.input, f.input))).code, 1); assert.equal(await readFile(f.input, 'utf8'), source);
    if (process.platform !== 'win32') {
      const link = join(f.dir, 'existing-link'); await symlink(f.input, link);
      assert.equal((await run(build(f.input, link))).code, 1);
      assert.equal(await readFile(f.input, 'utf8'), source);
    }
  });
  it('returns an error without creating outputs for invalid UTF-8, oversized, nonregular or malformed inputs', async () => {
    const f = await fixture();
    const invalid = join(f.dir, 'invalid'), big = join(f.dir, 'oversized');
    await writeFile(invalid, new Uint8Array([0xff, 0xfe, 0x80]));
    await writeFile(big, Buffer.alloc(4 * 1024 * 1024 + 1, 65));
    for (const input of [invalid, big, f.dir]) {
      const result = await run(build(input, f.output));
      assert.equal(result.code, 1); assert.equal(result.stdout, ''); assert(result.stderr.trim()); await absent(f.output);
    }
    const malformed = join(f.dir, 'malformed'); await writeFile(malformed, '>onlyone\nACGT');
    assert.equal((await run(build(malformed, f.output))).code, 1); await absent(f.output);
  });
  it('refuses an exhausted exact-alignment budget and permits the next valid invocation', async () => {
    const f = await fixture('A'.repeat(2100), 'C'.repeat(2100));
    const result = await run(build(f.input, f.output));
    assert.equal(result.code, 1); assert.match(result.stderr, /state budget/); await absent(f.output);
    const good = await fixture();
    assert.equal((await run(build(good.input, good.output))).code, 0);
  });
  it('keeps existing supplied/global workflows and explicit terminal-gap semantics', async () => {
    const f = await fixture('ACGT--', 'ACGTAA');
    for (const [policy, variants] of [['missing', 0], ['alleles', 1]] as const) {
      const output = join(f.dir, `${policy}.json`);
      const result = await run(['build', '--input', f.input, '--output', output, '--reference', 'reference', '--alignment', 'provided', '--terminal-gaps', policy]);
      assert.equal(result.code, 0, result.stderr); assert.equal(JSON.parse(result.stdout).variants, variants);
      assert.equal(JSON.parse(result.stdout).method.version, '2');
      assert.equal((await run(['verify', '--experiment', output])).code, 0);
    }
    const small = await fixture();
    const global = await run(['build', '--input', small.input, '--output', small.output, '--reference', 'reference', '--alignment', 'global']);
    assert.equal(global.code, 0, global.stderr); assert.equal(JSON.parse(global.stdout).method.version, '2');
  });
  it('refuses forged graph content even when its checksums are recomputed, before creating an export', async () => {
    const f = await fixture(); assert.equal((await run(build(f.input, f.output))).code, 0);
    const saved = await parseAnalysisRecord(await readFile(f.output, 'utf8'));
    const fields = structuredClone(saved.fields); fields.variants.value = [];
    const forged = await createAnalysisRecord({ ...saved, fields });
    const path = join(f.dir, 'forged.json'), exported = join(f.dir, 'forged.gfa');
    await writeFile(path, serializeAnalysisRecord(forged));
    const result = await run(['export', '--experiment', path, '--format', 'gfa', '--output', exported]);
    assert.equal(result.code, 1); assert.match(result.stderr, /Recomputed/); await absent(exported);
    assert.equal((await run(['verify', '--experiment', path])).code, 1);
  });
  it('shows help without opening any files and sanitizes error control characters', async () => {
    assert.equal((await run(['--help'])).code, 0);
    const error = await run(['inspect', '--\u001b[31munknown', 'x']);
    assert.equal(error.code, 1); assert.equal(error.stdout, ''); assert(!error.stderr.includes('\u001b'));
    const f = await fixture(); const before = await readdir(f.dir);
    const missing = await run(build(f.input, f.output).map(value => value === 'reference' ? 'absent' : value));
    assert.equal(missing.code, 1); assert.deepEqual(await readdir(f.dir), before);
  });
  it('requires bounded, explicit inversion options without accepting partial numbers or unrelated flags', () => {
    const basic = ['inversions', '--experiment', 'parent.json', '--output', 'child.json'];
    assert.deepEqual(parsePangenomeCommand(basic), { type: 'inversions', experimentPath: 'parent.json', outputPath: 'child.json',
      options: { minimumLength: 20, flankLength: 10, minimumChangedBases: 2 } });
    assert.deepEqual(parsePangenomeCommand(inversions('p', 'c')), { type: 'inversions', experimentPath: 'p', outputPath: 'c',
      options: { minimumLength: 4, flankLength: 2, minimumChangedBases: 2 } });
    for (const [flag, value] of [
      ['--minimum-length', '1'], ['--minimum-length', '250001'], ['--flank-length', '0'], ['--flank-length', '257'],
      ['--minimum-changed-bases', '0'], ['--minimum-changed-bases', '250001'],
      ['--minimum-length', '4.5'], ['--minimum-length', '4bp'], ['--minimum-length', '4e1'],
      ['--minimum-length', '-4'], ['--minimum-length', 'NaN'], ['--minimum-length', '9007199254740993'],
      ['--alignment', 'provided'], ['--reference', 'reference'], ['--minimum-length', ' 4'],
    ]) assert.throws(() => parsePangenomeCommand([...basic, flag, value]), `${flag} ${value}`);
    for (const args of [['inversions', '--experiment', 'p'], ['inversions', '--output', 'c'],
      [...basic, '--flank-length'], [...inversions('p', 'c'), '--flank-length', '3']]) {
      assert.throws(() => parsePangenomeCommand(args));
    }
    for (const format of ['json', 'inversions-tsv'] as const) {
      assert.deepEqual(parsePangenomeCommand(['export', '--experiment', 'p', '--output', 'e', '--format', format]),
        { type: 'export', experimentPath: 'p', outputPath: 'e', format });
    }
  });
  it('derives inversion evidence, preserves the exact parent bytes and replays portable JSON and TSV exports', async () => {
    const f = await inversionFixture();
    const created = await run(inversions(f.parentPath, f.childPath));
    assert.equal(created.code, 0, created.stderr);
    const summary = JSON.parse(created.stdout);
    assert.equal(summary.method.id, 'pangenome-aligned-inversions'); assert.equal(summary.method.version, '1.0.0');
    assert.equal(summary.inversionCandidates, 1); assert.equal(summary.verified, false);
    assert.equal(summary.referenceLength, 10); assert.equal(summary.columns, 12);
    assert.equal(summary.comparisons[0].gapColumns, 2); assert.equal(summary.comparisons[0].resolvedColumns, 10);
    assert.equal(summary.comparisons[0].changedColumns, 4); assert.equal(summary.comparisons[0].candidateCount, 1);
    assert(!created.stdout.includes('GGGAAGCAAA')); assert(!created.stdout.includes('CCGGGGCTTAAA'));
    const content = await readFile(f.childPath, 'utf8'), experiment = await replayPangenomeInversionExperiment(content);
    assert.equal(experiment.parentContent, f.parentContent);
    assert.equal(experiment.record.inputs[0].data, f.parentContent);
    assert.equal(summary.parentResultId, experiment.parent.record.resultId);
    assert.deepEqual(experiment.result.candidates, [{ id: 'inv1', sequenceId: 'query', alignmentStart: 5, alignmentEnd: 9,
      referenceStart: 3, referenceEnd: 7, queryStart: 5, queryEnd: 9, length: 4, changedBases: 4,
      maximalTractStart: 5, maximalTractEnd: 9 }]);
    if (process.platform !== 'win32') assert.equal((await stat(f.childPath)).mode & 0o777, 0o600);
    const uploaded = join(f.dir, 'uploaded-child.json'); await writeFile(uploaded, '\uFEFF\r\n' + content + '\r\n');
    const verifiedPath = join(f.dir, 'verified-child.json');
    const verified = await run(['verify', '--experiment', uploaded, '--output', verifiedPath]);
    assert.equal(verified.code, 0, verified.stderr); assert.equal(JSON.parse(verified.stdout).verified, true);
    assert.equal(await readFile(verifiedPath, 'utf8'), content);
    const jsonPath = join(f.dir, 'exported-child.json'), tablePath = join(f.dir, 'inversions.tsv');
    for (const [format, output] of [['json', jsonPath], ['inversions-tsv', tablePath]]) {
      const exported = await run(['export', '--experiment', uploaded, '--format', format, '--output', output]);
      assert.equal(exported.code, 0, exported.stderr); assert.equal(JSON.parse(exported.stdout).verified, true);
      assert.equal(JSON.parse(exported.stdout).exportedFormat, format);
    }
    assert.equal(await readFile(jsonPath, 'utf8'), content);
    const table = await readFile(tablePath, 'utf8');
    assert(table.includes(`# parent_result_id\t${experiment.parent.record.resultId}\n`));
    assert(table.includes('# coordinates\tzero-based-half-open;'));
    const rows = table.trim().split('\n').filter(line => !line.startsWith('#'));
    assert.deepEqual(rows, ['candidate\tsequence_id\talignment_start\talignment_end\treference_start\treference_end\tquery_start\tquery_end\tlength\tchanged_bases\tmaximal_tract_start\tmaximal_tract_end',
      'inv1\tquery\t5\t9\t3\t7\t5\t9\t4\t4\t5\t9']);
    const shared = await replayAnalysisRecord(await readFile(uploaded, 'utf8'), 'tsv');
    assert.equal(shared.record.resultId, experiment.record.resultId); assert.deepEqual(shared.formats, ['json', 'tsv']);
    assert.equal(shared.exportText, table);
    const parentJson = join(f.dir, 'parent-export.json');
    const parentExport = await run(['export', '--experiment', f.parentPath, '--format', 'json', '--output', parentJson]);
    assert.equal(parentExport.code, 0, parentExport.stderr);
    assert.equal(await readFile(parentJson, 'utf8'), await readFile(f.output, 'utf8'));
  });
  it('keeps an empty inversion search reproducible when the explicit changed-base threshold excludes every candidate', async () => {
    const f = await inversionFixture();
    const args = inversions(f.parentPath, f.childPath); args[args.length - 1] = '5';
    const created = await run(args); assert.equal(created.code, 0, created.stderr);
    assert.equal(JSON.parse(created.stdout).inversionCandidates, 0);
    const replayed = await replayPangenomeInversionExperiment(await readFile(f.childPath, 'utf8'));
    assert.equal(replayed.result.options.minimumChangedBases, 5); assert.deepEqual(replayed.result.candidates, []);
    const table = join(f.dir, 'empty.tsv');
    const exported = await run(['export', '--experiment', f.childPath, '--format', 'inversions-tsv', '--output', table]);
    assert.equal(exported.code, 0, exported.stderr);
    assert.equal((await readFile(table, 'utf8')).trim().split('\n').filter(line => !line.startsWith('#')).length, 1);
  });
  it('never overwrites inversion parents, existing results or symlink targets', async () => {
    const f = await inversionFixture();
    const created = await run(inversions(f.parentPath, f.childPath)); assert.equal(created.code, 0, created.stderr);
    const saved = await readFile(f.childPath, 'utf8');
    for (const destination of [f.parentPath, f.childPath]) {
      const result = await run(inversions(f.parentPath, destination));
      assert.equal(result.code, 1); assert.equal(result.stdout, '');
    }
    assert.equal((await run(['verify', '--experiment', f.childPath, '--output', f.childPath])).code, 1);
    assert.equal((await run(['export', '--experiment', f.childPath, '--format', 'inversions-tsv', '--output', f.parentPath])).code, 1);
    if (process.platform !== 'win32') {
      const link = join(f.dir, 'parent-link'); await symlink(f.parentPath, link);
      assert.equal((await run(inversions(f.parentPath, link))).code, 1);
    }
    assert.equal(await readFile(f.parentPath, 'utf8'), f.parentContent);
    assert.equal(await readFile(f.childPath, 'utf8'), saved);
  });
  it('rejects computed alignments and unsupported inversion export or annotation requests before creating files', async () => {
    const computed = await fixture(); assert.equal((await run(build(computed.input, computed.output))).code, 0);
    const invalidChild = join(computed.dir, 'invalid-child.json');
    const rejected = await run(inversions(computed.output, invalidChild));
    assert.equal(rejected.code, 1); assert.match(rejected.stderr, /provided coordinate alignment/); await absent(invalidChild);
    const f = await inversionFixture();
    const created = await run(inversions(f.parentPath, f.childPath)); assert.equal(created.code, 0, created.stderr);
    const forbidden = join(f.dir, 'forbidden');
    for (const format of ['gfa', 'fasta', 'dataset', 'consequences-tsv']) {
      const result = await run(['export', '--experiment', f.childPath, '--format', format, '--output', forbidden]);
      assert.equal(result.code, 1); assert.match(result.stderr, /original parent experiment/); await absent(forbidden);
    }
    assert.equal((await run(['export', '--experiment', f.parentPath, '--format', 'inversions-tsv', '--output', forbidden])).code, 1);
    await absent(forbidden);
    const annotated = await run(['annotate', '--experiment', f.childPath, '--annotation', join(f.dir, 'absent.gb'), '--output', forbidden]);
    assert.equal(annotated.code, 1); assert.match(annotated.stderr, /original parent graph/); await absent(forbidden);
  });
  it('rejects rehashed false candidates, forged nested parents and incompatible versions before any inversion export', async () => {
    const f = await inversionFixture();
    const created = await run(inversions(f.parentPath, f.childPath)); assert.equal(created.code, 0, created.stderr);
    const experiment = await replayPangenomeInversionExperiment(await readFile(f.childPath, 'utf8'));
    const saved = experiment.record, fields = structuredClone(saved.fields), changed = structuredClone(experiment.result);
    changed.candidates[0].queryEnd++;
    fields.inversions.value = analysisJson(changed);
    const falseCandidate = await createAnalysisRecord({ ...saved, fields });
    const parentFields = structuredClone(experiment.parent.record.fields); parentFields.variants.value = [];
    const falseParent = await createAnalysisRecord({ ...experiment.parent.record, fields: parentFields });
    const nested = await createAnalysisRecord({ ...saved,
      inputs: [{ ...saved.inputs[0], data: serializeAnalysisRecord(falseParent) }] });
    const future = await createAnalysisRecord({ ...saved, method: { ...saved.method, version: '99.0.0' } });
    for (const [index, record] of [falseCandidate, nested, future].entries()) {
      const path = join(f.dir, `forged-${index}.json`), destination = join(f.dir, `forged-${index}.tsv`);
      const content = serializeAnalysisRecord(record); await parseAnalysisRecord(content); await writeFile(path, content);
      const result = await run(['export', '--experiment', path, '--format', 'inversions-tsv', '--output', destination]);
      assert.equal(result.code, 1); assert.equal(result.stdout, ''); await absent(destination);
      assert.match(result.stderr, index === 2 ? /incompatible/ : /Recomputed/);
      await assert.rejects(replayAnalysisRecord(content, 'tsv'), index === 2 ? /incompatible/ : /Recomputed/);
    }
  });
});
