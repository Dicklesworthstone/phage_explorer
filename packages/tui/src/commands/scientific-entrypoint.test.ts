import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, readFile, readdir, symlink, copyFile, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const entrypoint = fileURLToPath(new URL('../index.tsx', import.meta.url));
interface Output { code: number | null; stdout: string; stderr: string }
function run(cwd: string, args: string[], executable = process.execPath, prefix = [entrypoint], environment: NodeJS.ProcessEnv = {}, timeoutMs = 20000): Promise<Output> {
  return new Promise((resolve, reject) => {
    // No catalog, terminal, relative source-tree paths or shell are provided.
    const child = spawn(executable, [...prefix, ...args], { cwd, env: { ...process.env,
      PHAGE_EXPLORER_DB_PATH: join(cwd, 'catalog-must-not-be-opened.db'),
      PHAGE_DB_PATH: join(cwd, 'catalog-must-not-be-opened.db'), BUN_BE_BUN: '', ...environment,
    }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`Command did not settle: ${args.join(' ')}`)); }, timeoutMs);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (text: string) => { stdout += text; });
    child.stderr.on('data', (text: string) => { stderr += text; });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}
function json(result: Output): Record<string, unknown> {
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, '');
  // Multiple accidentally executed entrypoints, Ink output or banner text break this parse.
  return JSON.parse(result.stdout);
}
const fixture = () => mkdtemp(join(tmpdir(), 'phage-scientific-entrypoint-'));

describe('main executable research commands', () => {
  it('authors supplied attachment and excision products without a database, terminal or browser', async () => {
    const cwd = await fixture();
    for (const [kind, expected] of [['attachment', ['TTACAACCACGG']], ['excision', ['GACGTT', 'CCGATTAA']]] as const) {
      const template = json(await run(cwd, ['workflow', `${kind}-template`]));
      const input = join(cwd, kind + '-source.json'), output = join(cwd, kind + '-fresh.json');
      const fasta = join(cwd, kind + '-products.fasta'), replayed = join(cwd, kind + '-verified.json');
      await writeFile(input, JSON.stringify(template));
      const made = json(await run(cwd, ['workflow', `analyze-${kind}`, '--input', input, '--flank', '2', '--output', output]));
      assert.equal(made.format, 'phage-explorer-attachment-analysis'); assert.equal(made.verified, undefined);
      const verified = json(await run(cwd, ['workflow', 'replay-experiment', '--input', output, '--output', replayed]));
      assert.equal(verified.verified, true); assert.equal(verified.resultId, made.resultId);
      assert.equal(await readFile(output, 'utf8'), await readFile(replayed, 'utf8'));
      json(await run(cwd, ['workflow', `analyze-${kind}`, '--input', input, '--flank', '2', '--output', fasta, '--format', 'fasta']));
      const products = (await readFile(fasta, 'utf8')).trimEnd().split(/^>/m).filter(Boolean)
        .map(record => record.split('\n').slice(1).join(''));
      assert.deepEqual(products, expected);
      for (const sequence of expected) assert(!JSON.stringify(made).includes(sequence));
    }
    assert(!(await readdir(cwd)).some(name => name.endsWith('.db')));
  });

  it('runs native attachment and excision replay through the source executable without a catalog or terminal', async () => {
    const { reconstructAttachment, createAttachmentExperimentRecord, reconstructProphageExcision, createProphageExcisionRecord } =
      await import('../../../core/src/analysis/prophage-excision');
    const { serializeAnalysisRecord } = await import('../../../core/src/analysis-result');
    const source = { kind: 'local' as const, reference: 'Synthetic hand-written sequence arithmetic; no activity claim', version: '1', license: null };
    const integration = { format: 'phage-explorer-attachment-reconstruction' as const, version: 1 as const,
      host: { name: 'Host control', accession: null, sequence: 'TTACGG', topology: 'linear' as const, source },
      phage: { name: 'Phage control', accession: null, sequence: 'CCACAA', topology: 'circular' as const, source },
      attB: { start: 2, end: 4, strand: '+' as const, evidence: 'Declared synthetic AC core' },
      attP: { start: 2, end: 4, strand: '+' as const, evidence: 'Declared synthetic AC core' },
      circularization: 'already-circular' as const };
    const excision = { format: 'phage-explorer-prophage-excision' as const, version: 1 as const,
      locus: { name: 'Integrated control', accession: null, sequence: 'CCGACGTTGATTAA', topology: 'linear' as const, source },
      attL: { start: 2, end: 4, strand: '+' as const, evidence: 'Declared synthetic left GA core' },
      attR: { start: 8, end: 10, strand: '+' as const, evidence: 'Declared synthetic right GA core' } };
    const records = [
      await createAttachmentExperimentRecord(integration, reconstructAttachment(integration, { flankLength: 2 })),
      await createProphageExcisionRecord(excision, reconstructProphageExcision(excision, { flankLength: 2 })),
    ];
    const cwd = await fixture();
    for (const record of records) {
      const input = join(cwd, record.method.id + ' saved.json'), output = join(cwd, record.method.id + ' verified.json');
      const table = join(cwd, record.method.id + '.tsv'), content = serializeAnalysisRecord(record);
      await writeFile(input, content);
      const verified = json(await run(cwd, ['workflow', 'replay-experiment', '--input', input, '--output', output]));
      assert.equal(verified.verified, true); assert.equal(verified.resultId, record.resultId);
      assert.equal(await readFile(output, 'utf8'), content);
      const recovered = JSON.parse(await readFile(output, 'utf8')).fields.reconstruction.value;
      if (record.method.id === 'attachment-reconstruction') assert.equal(recovered.integratedSequence, 'TTACAACCACGG');
      else assert.deepEqual([recovered.excisedPhage.sequence, recovered.restoredHost.sequence], ['GACGTT', 'CCGATTAA']);
      const unsupported = await run(cwd, ['workflow', 'replay-experiment', '--input', input, '--output', table, '--format', 'tsv']);
      assert.equal(unsupported.code, 1); assert.equal(unsupported.stdout, ''); assert.match(unsupported.stderr, /TSV.*--format json/);
      assert(!(await readdir(cwd)).includes(record.method.id + '.tsv'));
    }
    assert(!(await readdir(cwd)).some(name => name.endsWith('.db')));
  });

  it('runs the standalone native RNA inspect/analyze/replay journey without a catalog or terminal', async () => {
    const cwd = await fixture(), input = join(cwd, 'private RNA.fa'), output = join(cwd, 'rna.json'), verified = join(cwd, 'verified.json');
    await writeFile(input, '>RNA\nTTGGGTTTCCCAA\n');
    const inspection = json(await run(cwd, ['workflow', 'inspect-rna', '--input', input]));
    assert.equal((inspection.source as { sourceLength: number }).sourceLength, 13);
    const made = json(await run(cwd, ['workflow', 'analyze-rna', '--input', input, '--start', '3', '--end', '11',
      '--strand', '-', '--window', '9', '--step', '9', '--wobble', 'false', '--output', output]));
    assert.equal(made.format, 'phage-explorer-rna-analysis');
    assert.deepEqual(made.summary, { windows: 1, pairedWindows: 1, analyzedBases: 9 });
    const record = JSON.parse(await readFile(output, 'utf8'));
    assert.equal(record.fields.analysis.value.windows[0].structure, '(((...)))');
    assert.deepEqual(record.fields.analysis.value.windows[0].pairs, [[0, 8], [1, 7], [2, 6]]);
    const replayed = json(await run(cwd, ['workflow', 'replay-experiment', '--input', output, '--output', verified]));
    assert.equal(replayed.verified, true); assert.equal(replayed.resultId, made.resultId);
    assert.equal(await readFile(output, 'utf8'), await readFile(verified, 'utf8'));
    assert(!(await readdir(cwd)).some(name => name.endsWith('.db')));
  });

  it('serves version and command-specific help without a catalog or terminal', async () => {
    const cwd = await fixture();
    const version = await run(cwd, ['--version']);
    assert.equal(version.code, 0); assert.match(version.stdout, /^phage-explorer \d+\.\d+\.\d+\n$/); assert.equal(version.stderr, '');
    for (const command of ['pangenome', 'codon-reference', 'workflow']) {
      const help = await run(cwd, [command, '--help']);
      assert.equal(help.code, 0, help.stderr); assert.equal(help.stderr, '');
      assert(help.stdout.includes(`phage-explorer ${command} `));
      assert(!help.stdout.includes('bun scripts/') && !help.stdout.includes('bun run workflow'), 'installed help must not require a checkout-only path');
    }
    const help = await run(cwd, ['--help']);
    assert.equal(help.code, 0); assert(help.stdout.includes('phage-explorer pangenome'));
    assert(help.stdout.includes('phage-explorer codon-reference'));
    assert.deepEqual(await readdir(cwd), []);
  });

  it('builds, verifies and exports a real affine graph through the main entrypoint', async () => {
    const cwd = await fixture(), input = join(cwd, 'literal name ; input.fasta');
    await writeFile(input, '>ref\nACGTACGT\n>query\nACGTTCGT\n');
    const inspected = json(await run(cwd, ['pangenome', 'inspect', '--input', input]));
    assert(Array.isArray(inspected.sequences)); assert.equal(inspected.sequences.length, 2); assert.equal(inspected.hasGaps, false);
    const output = join(cwd, 'graph.json');
    const built = json(await run(cwd, ['pangenome', 'build', '--input', input, '--reference', 'ref',
      '--alignment', 'affine', '--terminal-gaps', 'alleles', '--output', output]));
    assert.equal(built.variants, 1); assert.equal((built.options as { alignment: string }).alignment, 'affine');
    const verified = json(await run(cwd, ['pangenome', 'verify', '--experiment', output]));
    assert.equal(verified.verified, true); assert.equal(verified.resultId, built.resultId);
    const original = join(cwd, 'recovered.fasta');
    json(await run(cwd, ['pangenome', 'export', '--experiment', output, '--format', 'original-fasta', '--output', original]));
    const fasta = await readFile(original, 'utf8');
    assert(fasta.includes('>query\nACGTTCGT\n')); assert(fasta.includes('>ref\nACGTACGT\n'));
    const bytes = await readFile(output);
    const duplicate = await run(cwd, ['pangenome', 'build', '--input', input, '--reference', 'ref', '--alignment', 'global', '--output', output]);
    assert.equal(duplicate.code, 1); assert.equal(duplicate.stdout, ''); assert.deepEqual(await readFile(output), bytes);
    assert(!(await readdir(cwd)).some(name => name.endsWith('.db')));
  });

  it('runs reference-codon scoring and fresh verification rather than illustrative host analysis', async () => {
    const cwd = await fixture(), genome = join(cwd, 'query.gb'), reference = join(cwd, 'counts.json'), output = join(cwd, 'codons.json');
    // Met/stop are excluded. AAA weight=1 and AAG weight=1/4 yield sqrt(1/4)=0.5.
    await writeFile(genome, 'LOCUS       QUERY 12 bp DNA linear\nACCESSION   QUERY\nFEATURES             Location/Qualifiers\n     CDS             1..12\n                     /locus_tag="gene1"\n                     /transl_table=11\nORIGIN\n        1 atgaaaaagtaa\n//\n');
    await writeFile(reference, JSON.stringify({ format: 'phage-explorer-codon-reference', version: 1,
      name: 'Hand-derived count reference', organism: 'Synthetic control', geneticCode: 11,
      source: { citation: 'Explicit test counts, not biological observations', version: '1' }, counts: { AAA: 4, AAG: 1 } }));
    const inspected = json(await run(cwd, ['codon-reference', 'inspect', '--genome', genome]));
    assert.equal((inspected.records as Array<{ cds: unknown[] }>)[0].cds.length, 1);
    const built = json(await run(cwd, ['codon-reference', 'analyze', '--genome', genome, '--reference', reference, '--output', output]));
    assert.equal(built.method, 'reference-codon-adaptation'); assert.equal(built.cai, 0.5); assert.equal(built.scoredGenes, 1);
    const verified = json(await run(cwd, ['codon-reference', 'verify', '--experiment', output]));
    assert.equal(verified.verified, true); assert.equal(verified.resultId, built.resultId);
    assert.equal(verified.cai, 0.5); assert(!JSON.stringify(verified).includes('ATGAAAAAGTAA'));
    const link = join(cwd, 'do-not-replace.json');
    if (process.platform !== 'win32') {
      await symlink(output, link);
      const failed = await run(cwd, ['codon-reference', 'verify', '--experiment', output, '--output', link]);
      assert.equal(failed.code, 1); assert.equal(failed.stdout, '');
      assert.equal(json(await run(cwd, ['codon-reference', 'verify', '--experiment', output])).resultId, built.resultId);
    }
  });

  it('rejects non-regular codon inputs without blocking on a FIFO', async () => {
    const cwd = await fixture();
    const directory = await run(cwd, ['codon-reference', 'inspect', '--genome', cwd]);
    assert.equal(directory.code, 1); assert.equal(directory.stdout, ''); assert.match(directory.stderr, /regular files/);
    if (process.platform !== 'win32') {
      const pipe = join(cwd, 'never-opened-by-writer'); execFileSync('mkfifo', [pipe]);
      const result = await run(cwd, ['codon-reference', 'inspect', '--genome', pipe]);
      assert.equal(result.code, 1); assert.equal(result.stdout, ''); assert.match(result.stderr, /regular files/);
    }
  });

  it('keeps invalid research arguments on the CLI failure path, never the interactive path', async () => {
    const cwd = await fixture();
    for (const args of [['pangenome'], ['codon-reference'], ['workflow'], ['workflow', 'inspect', '--no-catalog'], ['pangenome', 'inspect', '--no-catalog'],
      ['codon-reference', 'analyze', '--reference'], ['not-a-command']]) {
      const result = await run(cwd, args);
      assert.equal(result.code, 1); assert.equal(result.stdout, '');
      assert(!result.stderr.includes('database not found')); assert(!result.stderr.includes('raw mode'));
    }
    assert.deepEqual(await readdir(cwd), []);
  });
});

/** A portable browser-format recording; expectations come from the existing producer,
 * with independently specified circular pair coordinates checked before export.
 */
async function recordedPairs(cwd: string) {
  const { importLocalGenomes, exportLocalGenomeBundle } = await import('../../../core/src/genome-import');
  const { createExactRepeatRecord } = await import('../../../core/src/analysis/exact-repeat-pairs');
  const { serializeCommandTape } = await import('../../../core/src/command-session');
  const parsed = await importLocalGenomes({ name: 'circle.fasta', text: '>circle\nACGTNNNNACGT' });
  const genome = parsed.genomes[0], options = { armLength: 4, maxGap: 4, maxPairs: 20, topology: 'circular' as const };
  const record = await createExactRepeatRecord(genome.sequence, options, { accession: genome.phage.accession, source: 'local' });
  assert.deepEqual(record.fields.pairs.value, [
    { type: 'direct', leftStart: 8, leftEnd: 12, rightStart: 0, rightEnd: 4, gap: 0 },
    { type: 'inverted', leftStart: 8, leftEnd: 12, rightStart: 0, rightEnd: 4, gap: 0 },
  ]);
  const tape = { format: 'phage-explorer-commands' as const, version: 1 as const, name: 'bun run workflow is user metadata, not help',
    context: { bundle: exportLocalGenomeBundle(parsed.genomes) }, commands: [{ actionId: 'overlay.repeats',
      parameters: { method: 'exact-pairs', contentId: genome.phage.localGenome!.contentId, ...options },
      expected: { method: record.method, cacheKey: record.cacheKey, resultId: record.resultId } }] };
  const input = join(cwd, 'workflow.json'); await writeFile(input, serializeCommandTape(tape));
  return { input, tape, record };
}

it('replays a portable circular-repeat workflow through the launcher and its owned thread', async () => {
  const cwd = await fixture(), { input, record, tape } = await recordedPairs(cwd), output = join(cwd, 'analysis.json');
  assert.equal(json(await run(cwd, ['workflow', 'inspect', '--input', input])).canReplay, true);
  const report = json(await run(cwd, ['workflow', 'replay', '--input', input, '--output', output]));
  assert.equal(report.verified, true); assert.equal(report.completed, 1); assert.equal(report.name, tape.name);
  const saved = JSON.parse(await readFile(output, 'utf8'));
  assert.equal(saved.resultId, record.resultId); assert.deepEqual(saved.fields.pairs.value, record.fields.pairs.value);
  tape.commands[0].expected.resultId = 'f'.repeat(64);
  await writeFile(join(cwd, 'forged.json'), JSON.stringify(tape));
  const rejected = await run(cwd, ['workflow', 'replay', '--input', join(cwd, 'forged.json'), '--output', join(cwd, 'rejected.json')]);
  assert.equal(rejected.code, 1); assert.equal(rejected.stdout, ''); assert.match(rejected.stderr, /differs/);
  assert(!(await readdir(cwd)).includes('rejected.json'));
});

/** Analytic controls through the actual public launcher and its owned workers.
 * Expected values come from pair counting, literal geometry and a closed-form
 * one-stage release model, independently of the corresponding producers.
 */
async function advancedResearchCommands(cwd: string, invoke: (args: string[]) => Promise<Output>): Promise<void> {
  const path = (name: string) => join(cwd, name);
  const writeJson = (name: string, value: unknown) => writeFile(path(name), JSON.stringify(value), { flag: 'wx' });
  const accepted = async (args: string[]) => {
    const result = await invoke(args);
    assert.equal(result.code, 0, result.stderr);
    return result;
  };
  const readJson = async (name: string) => JSON.parse(await readFile(path(name), 'utf8'));
  const close = (actual: number, expected: number, tolerance = 1e-9) => {
    assert(Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);
  };

  await writeJson('diversity-input.json', {
    format: 'phage-explorer-alignment-diversity', version: 1, name: 'Four sampled haploid arithmetic controls',
    source: { kind: 'demo', reference: 'Hand-counted columns; not a biological sample', version: '1', license: 'CC0' },
    sampling: { unit: 'haploid-genomes', description: 'Four separately named synthetic sampled genomes' },
    alignment: { fasta: '>a\nAAAAAAAA\n>b\nACAAAAAA\n>c\nACCAAAAA\n>d\nGCCAAAAA\n',
      homologous: true, method: 'Explicit synthetic columns', reference: 'Literal arithmetic control' },
  });
  await accepted(['alignment-diversity', 'analyze', path('diversity-input.json'), '--window-columns', '4',
    '--step-columns', '4', '--output', path('diversity.json')]);
  const diversityRecord = await readJson('diversity.json'), diversity = diversityRecord.fields.diversity.value;
  assert.equal(diversityRecord.method.id, 'aligned-dna-cohort-diversity');
  assert.equal(diversity.sampleSize, 4); assert.equal(diversity.overall.segregatingSites, 3);
  close(diversity.overall.meanPairwiseDifferences, 5 / 3);
  close(diversity.overall.nucleotideDiversity, 5 / 24);
  close(diversity.overall.wattersonTheta, 18 / 11);
  // n=4,S=3: Tajima's contrast numerator=1/33, estimated variance=336/10285.
  close(diversity.overall.tajimaD.value, 0.16765579503394926);
  assert.deepEqual(diversity.overall.foldedSpectrum, [2, 1]);
  assert.equal(diversity.windows.length, 2);
  assert.equal(diversity.windows[1].nucleotideDiversity, 0);
  assert.equal(diversity.windows[1].tajimaD.value, null);
  await accepted(['alignment-diversity', 'replay', path('diversity.json'), '--format', 'sfs', '--output', path('diversity-sfs.tsv')]);

  const { prepareProteinCoordinateInput, parseProteinAlignmentFasta } = await import('../../../core/src/protein-reference');
  const source = { kind: 'demo' as const, description: 'Hand-written Cartesian geometry; not a biological structure', reference: null };
  const headers = ['group_PDB', 'type_symbol', 'label_atom_id', 'label_alt_id', 'label_comp_id', 'label_asym_id',
    'label_seq_id', 'auth_asym_id', 'auth_seq_id', 'pdbx_PDB_ins_code', 'Cartn_x', 'Cartn_y', 'Cartn_z', 'occupancy', 'pdbx_PDB_model_num'];
  const coordinateInput = (id: string, points: number[][]) => prepareProteinCoordinateInput(
    'data_' + id + '\nloop_\n' + headers.map(name => '_atom_site.' + name).join('\n') + '\n'
      + points.map((point, i) => `ATOM C CA . ALA A ${i + 1} X ${i + 10} ? ${point.join(' ')} 1 1`).join('\n') + '\n#\n',
    '>' + id + '\nAAAAA\n', id, { labelAsymId: 'A', proteinStart: 1 }, source);
  await writeJson('superposition-input.json', {
    format: 'phage-explorer-protein-superposition', version: 1, name: 'Rigid core and displaced fifth residue',
    reference: coordinateInput('reference', [[0, 0, 0], [2, 0, 0], [0, 3, 0], [0, 0, 5], [1, 1, 1]]),
    mobile: coordinateInput('mobile', [[10, -4, 3], [10, -2, 3], [7, -4, 3], [10, -4, 8], [9, -3, 5]]),
    alignment: { input: parseProteinAlignmentFasta('>reference\nAAAAA\n>mobile\nAAAAA\n', 'Declared pair correspondence', source),
      referenceProteinId: 'reference', mobileProteinId: 'mobile' },
  });
  await accepted(['protein-structure', 'compare', path('superposition-input.json'), '--fit-columns', '1,2,3,4',
    '--output', path('superposition.json')]);
  const structureRecord = await readJson('superposition.json'), structure = structureRecord.fields.comparison.value;
  assert.equal(structureRecord.method.id, 'supplied-protein-rigid-superposition');
  assert.equal(structure.status, 'available'); close(structure.fitRmsdAngstrom, 0);
  close(structure.matchedRmsdAngstrom, 1 / Math.sqrt(5)); close(structure.transform.determinant, 1);
  close(structure.residues[4].displacementAngstrom, 1);
  assert.equal(structure.coverage.fitObservedPairs, 4); assert.equal(structure.coverage.matchedCoordinatePairs, 5);
  await accepted(['protein-structure', 'replay', path('superposition.json'), '--format', 'residues', '--output', path('superposition-residues.tsv')]);

  const growthSource = { kind: 'demo', description: 'Closed-form independent one-stage release controls', reference: null };
  await writeJson('joint-growth-input.json', {
    format: 'phage-explorer-growth', version: 2, name: 'Shared burst size across different measured initial cohorts', source: growthSource,
    sharedParameters: { assumption: 'The synthetic cohorts share the same kinetic parameters', reference: 'Closed-form stage-1 release arithmetic' },
    errorModel: 'independent-observations',
    experiments: [1000, 2000].map((initialInfected, i) => ({ id: 'cohort-' + (i + 1), name: 'Initial cohort ' + initialInfected, source: growthSource,
      conditions: { initialBacteria: 0, initialPhage: 0, initialInfected, bacterialGrowthRate: 0, phageDecayRate: 0, odCellsPerMl: 8e8, stages: 1 },
      observations: [10, 20, 30].map(timeMin => ({ timeMin, type: 'PFU', value: 50 * initialInfected * (1 - Math.exp(-timeMin / 10)), sigma: 0.1 })),
    })),
  });
  await writeJson('joint-growth-params.json', { initial: { adsorptionRate: 1e-9, latentPeriod: 10, burstSize: 30 },
    freeParameters: ['burstSize'], seed: 7, starts: 1, maxIterations: 60 });
  await accepted(['growth', 'fit', path('joint-growth-input.json'), '--params', path('joint-growth-params.json'), '--output', path('joint-growth.json')]);
  const growthRecord = await readJson('joint-growth.json'), growth = growthRecord.fields.fit.value;
  assert.equal(growthRecord.method.id, 'joint-mechanistic-growth-fit');
  assert.equal(growth.converged, true); close(growth.parameters.burstSize, 50, 0.001);
  assert.equal(growth.degreesOfFreedom, 5); assert.equal(growth.sensitivityRank, 1);
  assert.equal(growth.experimentResults.length, 2); assert.equal(growth.trajectory.length, 0);
  assert.equal(growth.residuals.length, 6);
  assert.deepEqual([...new Set(growth.residuals.map((row: { experimentId: string }) => row.experimentId))], ['cohort-1', 'cohort-2']);
  assert(growth.objective < 1e-7);
  await accepted(['growth', 'profile', path('joint-growth.json'), '--parameter', 'burstSize', '--output', path('joint-profile.json')]);
  const profileRecord = await readJson('joint-profile.json'), profile = profileRecord.fields.profile.value;
  assert.equal(profileRecord.method.id, 'joint-mechanistic-growth-profile');
  assert.equal(profile.baselineResultId, growthRecord.resultId); assert(profile.interval95);
  const halfWidth = Math.sqrt(3.841458820694124) * 0.1 / Math.sqrt(6);
  close(profile.interval95[0], 50 * 10 ** -halfWidth, 0.01);
  close(profile.interval95[1], 50 * 10 ** halfWidth, 0.01);
  await accepted(['growth', 'replay', path('joint-growth.json'), '--format', 'residuals', '--output', path('joint-residuals.csv')]);
  assert((await readFile(path('joint-residuals.csv'), 'utf8')).includes('cohort-2'));

  for (const name of ['diversity', 'superposition', 'joint-growth', 'joint-profile']) {
    const verified = await accepted(['workflow', 'replay-experiment', '--input', path(name + '.json'),
      '--output', path(name + '-verified.json')]);
    assert.equal(JSON.parse(verified.stdout).verified, true);
    assert.deepEqual(await readJson(name + '-verified.json'), await readJson(name + '.json'));
    if (name === 'diversity' || name === 'superposition') {
      await accepted(['workflow', 'replay-experiment', '--input', path(name + '.json'), '--format', 'tsv', '--output', path(name + '-evidence.tsv')]);
      assert((await readFile(path(name + '-evidence.tsv'), 'utf8')).length > 200);
    }
  }
  const forged = { ...structureRecord, claimedBindingAffinity: 0.99 };
  await writeJson('superposition-forged.json', forged);
  const rejected = await invoke(['workflow', 'replay-experiment', '--input', path('superposition-forged.json'), '--output', path('forgery-rejected.json')]);
  assert.equal(rejected.code, 1); assert.equal(rejected.stdout, '');
  assert(!(await readdir(cwd)).includes('forgery-rejected.json'));
  assert(!(await readdir(cwd)).some(name => name.endsWith('.db')));
}

async function quantitativeResearchCommands(cwd: string, invoke: (args: string[]) => Promise<Output>): Promise<void> {
  const path = (name: string) => join(cwd, name);
  const writeJson = (name: string, value: unknown) => writeFile(path(name), JSON.stringify(value), { flag: 'wx' });
  const accepted = async (args: string[]) => {
    const result = await invoke(args);
    assert.equal(result.code, 0, result.stderr);
    return result;
  };
  const readJson = async (name: string) => JSON.parse(await readFile(path(name), 'utf8'));
  const close = (actual: number, expected: number, tolerance = 1e-9) => {
    assert(Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);
  };

  // The first column has Fst=-1, the second Fst=1, and the third is invariant.
  // Pooled numerator=.5 and denominator=1.5 give 1/3, not the mean site ratio 0.
  await writeJson('population-input.json', {
    format: 'phage-explorer-population-differentiation', version: 1, name: 'Literal two-population arithmetic',
    source: { kind: 'demo', reference: 'Hand-counted within and between pairs; no biological sample', version: '1', license: 'CC0' },
    sampling: { unit: 'haploid-genomes', description: 'Two independently named synthetic haploid observations in each group' },
    alignment: { fasta: '>a1\nAAA\n>a2\nCAA\n>b1\nACA\n>b2\nCCA\n',
      homologous: true, method: 'Explicit synthetic columns', reference: 'Literal arithmetic control' },
    populations: [{ id: 'a', description: 'First declared synthetic population', samples: ['a1', 'a2'] },
      { id: 'b', description: 'Second declared synthetic population', samples: ['b1', 'b2'] }],
  });
  await accepted(['population-differentiation', 'analyze', path('population-input.json'), '--window-columns', '1',
    '--step-columns', '1', '--output', path('population.json')]);
  const populationRecord = await readJson('population.json'), population = populationRecord.fields.differentiation.value;
  assert.equal(populationRecord.method.id, 'aligned-dna-population-differentiation');
  assert.equal(population.overall.retainedColumns, 3);
  assert.deepEqual(population.overall.withinDifferenceSums, [1, 1]);
  assert.equal(population.overall.betweenDifferenceSum, 6);
  close(population.overall.nucleotideDiversity[0], 1 / 3); close(population.overall.nucleotideDiversity[1], 1 / 3);
  close(population.overall.dxy, 0.5); close(population.overall.fst.numerator, 0.5);
  close(population.overall.fst.denominator, 1.5); close(population.overall.fst.value, 1 / 3);
  assert.deepEqual(population.windows.map((window: { fst: { value: number | null } }) => window.fst.value), [-1, 1, null]);
  assert.equal(population.uncertainty, 'not-estimated');
  await accepted(['population-differentiation', 'replay', path('population.json'), '--format', 'sites', '--output', path('population-sites.tsv')]);
  assert((await readFile(path('population-sites.tsv'), 'utf8')).includes('hudson_numerator'));

  // Independent LP oracle: supply 9, alternate gene-controlled routes of 6 and 4.
  // Baseline=9, singles=4 and 6, pair=0, multiplicative contrast=-8/27.
  await writeJson('gene-pair-input.json', {
    format: 'phage-explorer-host-model', version: 1,
    source: { kind: 'demo', name: 'Two-route capacity oracle', version: '1', organism: 'synthetic', strain: 'none',
      accession: 'pair-oracle', reference: 'Independent capacity arithmetic; no organism measurements', license: 'CC0',
      fluxUnits: 'arbitrary', objectiveUnits: 'arbitrary' },
    medium: { name: 'Supply nine', reference: 'Hand-derived mass balance', bounds: [] },
    cobra: { id: 'pair-oracle', metabolites: [{ id: 'S', compartment: 'c' }, { id: 'P', compartment: 'c' }],
      genes: [{ id: 'a' }, { id: 'b' }], reactions: [
        { id: 'supply', metabolites: { S: 1 }, lower_bound: 0, upper_bound: 9 },
        { id: 'route_a', metabolites: { S: -1, P: 1 }, lower_bound: 0, upper_bound: 6, gene_reaction_rule: 'a' },
        { id: 'route_b', metabolites: { S: -1, P: 1 }, lower_bound: 0, upper_bound: 4, gene_reaction_rule: 'b' },
        { id: 'objective', metabolites: { P: -1 }, lower_bound: 0, upper_bound: 20, objective_coefficient: 1 },
      ] },
  });
  await writeJson('gene-pair-settings.json', { genes: ['a', 'b'], reference: 'Explicit synthetic pair deletion',
    lossThreshold: 0.01, variability: [], objectiveLoss: 0 });
  await accepted(['host-metabolism', 'interactions', path('gene-pair-input.json'), '--params', path('gene-pair-settings.json'),
    '--require-optimal', '--output', path('gene-pair.json')]);
  const geneRecord = await readJson('gene-pair.json'), genes = geneRecord.fields.experiment.value;
  assert.equal(geneRecord.method.id, 'host-gene-interactions');
  close(genes.scenarios[0].scenario.objective, 9); assert.equal(genes.pairs.length, 1);
  close(genes.singles[0].relativeObjective, 4 / 9); close(genes.singles[1].relativeObjective, 2 / 3);
  close(genes.pairs[0].relativeObjective, 0); close(genes.pairs[0].expectedRelativeObjective, 8 / 27);
  close(genes.pairs[0].interaction, -8 / 27); assert.equal(genes.pairs[0].syntheticLoss, true);
  assert.equal(genes.scenarios[genes.pairs[0].scenarioIndex].scenario.status, 'optimal');

  // Literal inverse mass-action oracle with R=10, Kd=2, background=1,
  // amplitude=3. These total ligand concentrations prescribe occupancies
  // 0,.2,.5,.8,.9 independently of the production forward model or template.
  const bindingInput = {
    format: 'phage-explorer-binding-input', version: 1,
    measurement: 'equilibrium-binding-signal', concentrationUnits: 'nM', stoichiometry: '1:1',
    signalModel: 'baseline-plus-receptor-occupancy', equilibriumDeclared: true,
    title: 'Independent literal finite-depletion control',
    provenance: { kind: 'synthetic', source: 'Inverse mass action and prescribed occupancies; no experimental data', reference: null, license: 'CC0' },
    ligand: { id: 'literal-ligand', accession: null, construct: 'Invented soluble monovalent ligand' },
    receptor: { id: 'literal-receptor', accession: null, construct: 'Invented soluble monovalent receptor' },
    receptorTotalNm: 10,
    conditions: { temperatureC: 25, pH: null, buffer: 'Synthetic control', signalUnits: 'arbitrary',
      sigmaSource: 'Prescribed independent known SD 0.01; no sampled noise', description: 'Hand-derived synthetic equilibrium titration' },
    csv: 'ligand_total_nM,signal,signal_sd\n0,1,.01\n2.5,1.6,.01\n7,2.5,.01\n16,3.4,.01\n27,3.7,.01\n',
    options: { kdMinNm: .01, kdMaxNm: 1000, gridPoints: 129, supportDeltaChiSquare: 3.841458820694124 },
  };
  const bindingSource = '\uFEFF' + JSON.stringify(bindingInput, null, 2) + '\n';
  await writeFile(path('binding-input.json'), bindingSource, { flag: 'wx' });
  await accepted(['binding', 'fit', path('binding-input.json'), '--output', path('binding.json')]);
  const bindingRecord = await readJson('binding.json'), binding = bindingRecord.fields.fit.value;
  assert.equal(bindingRecord.method.id, 'equilibrium-binding');
  assert.equal(bindingRecord.method.version, '2');
  assert.equal(bindingRecord.inputs[0].data, bindingSource);
  assert.equal(binding.status, 'estimated'); close(binding.kdNm, 2, 1e-7);
  close(binding.bestWithinBounds.background, 1, 1e-8); close(binding.bestWithinBounds.amplitude, 3, 1e-8);
  assert(binding.bestWithinBounds.chiSquare < 1e-12); assert.equal(binding.fitted.length, 5);
  assert.equal(binding.support.intervals.length, 1);
  assert.equal(binding.support.intervals[0].lowerStatus, 'crossed'); assert.equal(binding.support.intervals[0].upperStatus, 'crossed');
  await accepted(['binding', 'replay', path('binding.json'), '--format', 'tsv', '--output', path('binding-profile.tsv')]);
  assert((await readFile(path('binding-profile.tsv'), 'utf8')).includes('profile_Kd_nM'));

  // Independent integer trajectories: background ln(2)/10, and an extra
  // ln(2)/10 per 1e8 host cells/mL. Each expected plate equals its literal count.
  const adsorptionInput = {
    format: 'phage-explorer-adsorption-input', version: 1, measurement: 'separated-free-phage-plaque-counts',
    constantHostDensityDeclared: true, preReplicationDeclared: true, independentPlatesDeclared: true,
    title: 'Independent raw-count adsorption control',
    provenance: { kind: 'synthetic', source: 'Literal integer halving trajectories; no biological measurements', reference: null, license: 'CC0' },
    preparation: { phageId: 'literal-phage', accession: null, batchId: 'literal-preparation' },
    conditions: { hostId: 'literal-host', assayHost: 'literal-assay-host', temperatureC: 25, pH: null,
      buffer: 'Synthetic shared buffer', separationMethod: 'Synthetic free-phage endpoint',
      densityMethod: 'Prescribed independently known constant densities', description: 'Analytic pre-replication count oracle' },
    runs: [
      { id: 'control', hostCellsPerMl: 0, csv: 'time_min,plaque_count,dilution_fraction,volume_ml\n0,256,.001,.1\n10,128,.001,.1\n20,64,.001,.1\n' },
      { id: 'host-1', hostCellsPerMl: 1e8, csv: 'time_min,plaque_count,dilution_fraction,volume_ml\n0,256,.001,.1\n10,64,.001,.1\n20,16,.001,.1\n' },
      { id: 'host-2', hostCellsPerMl: 2e8, csv: 'time_min,plaque_count,dilution_fraction,volume_ml\n0,256,.001,.1\n10,32,.001,.1\n20,4,.001,.1\n' },
    ], options: { supportDeviance: 3.841458820694124 },
  };
  const adsorptionSource = '\uFEFF' + JSON.stringify(adsorptionInput, null, 2) + '\r\n';
  await writeFile(path('adsorption-input.json'), adsorptionSource, { flag: 'wx' });
  await accepted(['adsorption', 'fit', path('adsorption-input.json'), '--output', path('adsorption.json')]);
  const adsorptionRecord = await readJson('adsorption.json'), adsorption = adsorptionRecord.fields.fit.value;
  assert.equal(adsorptionRecord.method.id, 'controlled-adsorption'); assert.equal(adsorptionRecord.method.version, '2');
  assert.equal(adsorptionRecord.inputs[0].data, adsorptionSource);
  assert.equal(adsorption.status, 'estimated'); close(adsorption.backgroundLossPerMin, Math.log(2) / 10, 1e-11);
  close(adsorption.adsorptionRateMlPerCellMin, Math.log(2) / 1e9, 1e-19);
  assert(adsorption.deviance < 1e-15); assert.equal(adsorption.fitted.length, 9); assert.equal(adsorption.identifiability.rank, 2);
  for (const support of [adsorption.support.adsorptionRate, adsorption.support.backgroundLoss]) {
    assert.equal(support.lowerStatus, 'crossed'); assert.equal(support.upperStatus, 'crossed');
  }
  for (const row of adsorption.fitted) close(row.expectedCount, row.count, 1e-7);
  await accepted(['adsorption', 'replay', path('adsorption.json'), '--format', 'tsv', '--output', path('adsorption-profile.tsv')]);
  assert((await readFile(path('adsorption-profile.tsv'), 'utf8')).includes('deviance_residual'));

  // Two-tip JC69 has an analytic total-path optimum: 10 differences among
  // 100 complete columns imply -.75*log(1-4*.1/3). Invariant sites must count.
  const ancestralInput = {
    format: 'phage-explorer-ancestral', version: 1, name: 'Independent two-tip branch-length oracle',
    source: { kind: 'demo', description: 'Literal synthetic pair with ten differences and ninety matches', reference: 'Analytic JC69 two-tip likelihood', license: 'CC0' },
    tree: { newick: '(a:0.1,b:0.3)Root;', units: 'substitutions/site', method: 'Deliberately nonoptimal prescribed branches', rooting: 'Fixed synthetic quarter-edge placement' },
    alignment: { fasta: '>a\n' + 'A'.repeat(100) + '\n>b\n' + 'G'.repeat(10) + 'A'.repeat(90) + '\n',
      homologous: true, method: 'Explicit full synthetic alignment', reference: 'All one hundred literal columns are included' },
  };
  await writeJson('branch-fit-input.json', ancestralInput);
  await writeJson('branch-fit-options.json', { startColumn: 1, endColumn: 100, maxBranchLength: 3, maxIterations: 50, tolerance: 1e-10 });
  await accepted(['ancestral', 'fit-branches', path('branch-fit-input.json'), '--params', path('branch-fit-options.json'), '--output', path('branch-fit.json')]);
  const branchRecord = await readJson('branch-fit.json'), branchFit = branchRecord.fields.branchFit.value;
  const expectedPath = -.75 * Math.log(1 - 4 * .1 / 3);
  assert.equal(branchRecord.method.id, 'jc69-fixed-topology-branch-fit'); assert.equal(branchRecord.method.version, '1');
  assert.equal(branchFit.analyzedColumns, 100); assert.equal(branchFit.patterns.length, 2);
  assert.equal(branchFit.patterns.reduce((sum: number, pattern: { weight: number }) => sum + pattern.weight, 0), 100);
  assert.equal(branchFit.edges.length, 1); close(branchFit.edges[0].fittedLength, expectedPath, 1e-9);
  close(branchFit.fittedLogLikelihood, 90 * Math.log(.9 / 4) + 10 * Math.log(.1 / 12), 1e-9);
  assert(branchFit.fittedLogLikelihood > branchFit.originalLogLikelihood); assert.equal(branchFit.stopReason, 'converged');
  assert.equal(branchFit.rootConstraint.kind, 'degree-two'); assert.equal(branchFit.rootConstraint.firstFraction, .25);
  assert.equal(branchRecord.inputs[0].data.alignment.fasta, ancestralInput.alignment.fasta);
  await accepted(['ancestral', 'replay', path('branch-fit.json'), '--format', 'newick', '--output', path('fitted-tree.nwk')]);
  assert.equal((await readFile(path('fitted-tree.nwk'), 'utf8')).trim(), branchFit.fittedNewick);
  await writeJson('fitted-ancestor-options.json', { minPosterior: .5 });
  await accepted(['ancestral', 'reconstruct-fitted', path('branch-fit.json'), '--params', path('fitted-ancestor-options.json'), '--output', path('fitted-ancestors.json')]);
  const fittedAncestors = await readJson('fitted-ancestors.json');
  assert.equal(fittedAncestors.method.id, 'jc69-fitted-ancestral');
  assert.equal(fittedAncestors.fields.lineage.value.branchFitResultId, branchRecord.resultId);
  assert.deepEqual(fittedAncestors.inputs[0].data, branchRecord);
  await accepted(['workflow', 'replay-experiment', '--input', path('fitted-ancestors.json'), '--output', path('fitted-ancestors-verified.json')]);
  assert.deepEqual(await readJson('fitted-ancestors-verified.json'), fittedAncestors);
  await accepted(['workflow', 'replay-experiment', '--input', path('fitted-ancestors.json'), '--format', 'fasta', '--output', path('fitted-ancestors.fa')]);
  const fittedFasta = await readFile(path('fitted-ancestors.fa'), 'utf8');
  assert(fittedFasta.includes('conditional-JC69')); assert.equal(fittedFasta.trim().split('\n').filter(line => !line.startsWith('>')).join(''), 'A'.repeat(100));

  for (const name of ['population', 'gene-pair', 'binding', 'adsorption', 'branch-fit']) {
    const verified = await accepted(['workflow', 'replay-experiment', '--input', path(name + '.json'),
      '--output', path(name + '-verified.json')]);
    assert.equal(JSON.parse(verified.stdout).verified, true);
    assert.deepEqual(await readJson(name + '-verified.json'), await readJson(name + '.json'));
    await accepted(['workflow', 'replay-experiment', '--input', path(name + '.json'), '--format', 'tsv', '--output', path(name + '-evidence.tsv')]);
    assert((await readFile(path(name + '-evidence.tsv'), 'utf8')).length > 200);
  }
  const { createAnalysisRecord } = await import('../../../core/src/analysis-result');
  const altered: import('../../../core/src/analysis-result').AnalysisRecord = structuredClone(bindingRecord);
  (altered.fields.fit.value as { kdNm: number }).kdNm = 200;
  const forged = await createAnalysisRecord({ method: altered.method,
    inputs: altered.inputs.map(({ sha256: _sha, ...input }) => input), parameters: altered.parameters,
    seed: altered.seed, references: altered.references, fields: altered.fields });
  await writeJson('binding-forged.json', forged);
  const rejected = await invoke(['workflow', 'replay-experiment', '--input', path('binding-forged.json'), '--output', path('binding-forgery-output.json')]);
  assert.equal(rejected.code, 1); assert.equal(rejected.stdout, '');
  assert(!(await readdir(cwd)).includes('binding-forgery-output.json'));
  assert(!(await readdir(cwd)).some(name => name.endsWith('.db')));
}

it('computes quantitative research through the public launcher without a catalog', async () => {
  const cwd = await fixture();
  await advancedResearchCommands(cwd, args => run(cwd, args));
  await quantitativeResearchCommands(cwd, args => run(cwd, args));
}, 90000);

it('embeds research workers in a relocated executable using the production two-stage configuration', async () => {
  const { executableBuildOptions, executableCompileArgs } = await import('../../../../scripts/build');
  const staging = await fixture(), cwd = await fixture();
  const built = await Bun.build(executableBuildOptions(staging));
  assert.equal(built.success, true, built.logs.map(log => String(log)).join('\n'));
  const binaryName = process.platform === 'win32' ? 'phage-explorer.exe' : 'phage-explorer';
  const stagedExecutable = join(staging, binaryName);
  const compileArgs = executableCompileArgs(staging, stagedExecutable);
  // Use the actual test runner's Bun; do not assume a second binary on PATH.
  const compiled = await run(staging, compileArgs.slice(1), process.execPath, [], {}, 90000);
  assert.equal(compiled.code, 0, compiled.stderr);
  const executable = join(cwd, binaryName); await copyFile(stagedExecutable, executable);
  // Retain build artifacts elsewhere so an absolute path back to staging cannot mask a missing embedded worker.
  const retained = await fixture(); await rename(staging, join(retained, 'build-artifacts'));
  const isolated = { PATH: cwd, NODE_PATH: '', NODE_OPTIONS: '', HOME: cwd, USERPROFILE: cwd };
  const { input, record } = await recordedPairs(cwd);
  for (const command of ['workflow', 'pangenome', 'codon-reference']) {
    const help = await run(cwd, [command, '--help'], executable, [], isolated);
    assert.equal(help.code, 0, help.stderr); assert(help.stdout.includes(`phage-explorer ${command} `));
  }
  const output = join(cwd, 'from-embedded-worker.json');
  const report = json(await run(cwd, ['workflow', 'replay', '--input', input, '--output', output], executable, [], isolated));
  assert.equal(report.verified, true);
  assert.equal(JSON.parse(await readFile(output, 'utf8')).resultId, record.resultId);
  // Only the executable and user input/output were copied: no source or sidecar worker.
  assert.deepEqual((await readdir(cwd)).sort(), [binaryName, 'from-embedded-worker.json', 'workflow.json'].sort());
  await advancedResearchCommands(cwd, args => run(cwd, args, executable, [], isolated));
  await quantitativeResearchCommands(cwd, args => run(cwd, args, executable, [], isolated));
}, 120000);
