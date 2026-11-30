import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAnnotatedDatabase, type AnnotationStage } from './build-annotated-db';
import { buildDatabase } from './build-db';
import { readProteinInputs, type ProteinInput, type ProteinInputs } from './protein-inputs';
import { buildWebDatabase, checkWebDatabase } from '../../../scripts/build-web-db';

const MODEL = 'facebook/esm2_t6_8M_UR50D', REVISION = 'b'.repeat(40), RELEASE = '99.0';
const POOLING = 'attention-mean-including-special-tokens-l2';
type SnapshotBytes = Buffer<ArrayBuffer>;
const canonical = (value: unknown): string => JSON.stringify(value, (_key, item: unknown) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item);
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const identity = (item: ProteinInput) => ({ geneId: item.geneId, phageId: item.phageId,
  sourceGeneIds: item.sourceGeneIds, geneticCode: item.geneticCode, codonStart: item.codonStart,
  cdsSha256: item.cdsSha256, sequenceSha256: item.sequenceSha256 });
const metadataInput = (report: ProteinInputs) => ({ method: report.method, acceptedProteins: report.proteins.length,
  representedCdsRows: report.proteins.reduce((sum, item) => sum + item.sourceGeneIds.length, 0),
  excluded: report.excluded, warnings: report.warnings, proteins: report.proteins.map(identity) });
const upsert = (db: Database, key: string, value: unknown) => db.query('INSERT OR REPLACE INTO annotation_meta VALUES (?, ?, 1)').run(key, JSON.stringify(value));

/** Literal vectors/hits/coordinates test orchestration, not neural or HMM accuracy.
 * Base genomes and all SQLite/raw/gzip/manifest operations are the real producers.
 */
async function fixtureStage(stage: AnnotationStage): Promise<void> {
  if (stage.name === 'catalog') {
    const sequence = 'ATGAAATAAATGCCCTAAATGGGGTAAATGTTTTAA';
    const catalogIndex = stage.command.indexOf('--catalog');
    await buildDatabase({ output: stage.database, tropismPath: stage.database + '.no-optional-tropism',
      ...(catalogIndex >= 0 ? { catalogPath: stage.command[catalogIndex + 1] } : {
        catalog: [{ slug: 'annotated-fixture', name: 'Synthetic Δ publication fixture', accession: 'ANNOTATED_FIXTURE.1',
          family: 'Synthetic', genus: 'Synthetic', host: 'Unknown fixture host', morphology: 'unknown',
          lifecycle: 'unknown', genomeType: 'dsDNA', baltimoreGroup: 'I', description: 'Synthetic publication control' }],
      }),
      fetchSequence: async () => ({ accession: 'ANNOTATED_FIXTURE', sequence, length: sequence.length, gcContent: 0,
        metadata: { version: 'ANNOTATED_FIXTURE.1', warnings: '[]' },
        features: ['MK', 'MP', 'MG', 'MF'].map((translation, index) => ({ type: 'CDS', start: index * 9, end: index * 9 + 9,
          location: `${index * 9 + 1}..${index * 9 + 9}`, strand: '+' as const, locusTag: `fixture-${index}`, product: 'Synthetic test protein',
          qualifiers: { translation }, segments: [{ start: index * 9, end: index * 9 + 9, strand: '+' as const }] })) }),
    });
    return;
  }
  const db = new Database(stage.database);
  try {
    const report = readProteinInputs(db), input = metadataInput(report);
    if (stage.name === 'esm2') {
      for (const [index, item] of report.proteins.entries()) {
        const vector = Buffer.alloc(16);
        vector.writeFloatLE(1, index * 4);
        const meta = { source: 'literal-orchestration-test', checkpoint: MODEL, revision: REVISION,
          pooling: POOLING, normalized: true, sequenceLength: item.sequence.length, truncated: false,
          encodedResidues: item.sequence.length, encodedSequenceSha256: sha(item.sequence), inputMethod: report.method,
          sourceGeneIds: item.sourceGeneIds, sequenceSha256: item.sequenceSha256, cdsSha256: item.cdsSha256,
          geneticCode: item.geneticCode, codonStart: item.codonStart };
        db.query('INSERT INTO fold_embeddings (phage_id, gene_id, model, dims, vector, meta, created_at) VALUES (?, ?, ?, 4, ?, ?, 1)')
          .run(item.phageId, item.geneId, MODEL, vector, JSON.stringify(meta));
      }
      upsert(db, 'esm2_embeddings', { model: MODEL, count: report.proteins.length, partial: false, input, atlasNeedsRebuild: true });
    } else if (stage.name === 'pfam') {
      const reference = { release: RELEASE, hmmSha256: 'a'.repeat(64), eValue: 1e-5,
        sourceStatus: 'versioned-download', thresholdPolicy: 'target-and-independent-domain-evalue-v1', toolVersion: 'literal-fixture' };
      const item = report.proteins[0];
      db.query(`INSERT INTO protein_domains (phage_id, gene_id, locus_tag, domain_id, domain_name, domain_type, start, end, score, e_value)
        VALUES (?, ?, ?, 'PF_LITERAL', 'Synthetic publication hit', 'Pfam', 1, 2, 30, 0.00000001)`).run(item.phageId, item.geneId, item.locusTag);
      upsert(db, 'pfam_domains', { ...reference, hits: 1, partial: false, scannedProteins: report.proteins.length, input,
        processedGeneIds: report.proteins.map(item => item.geneId), tool: 'pyhmmer.hmmer.hmmscan', database: 'Pfam-A' });
      for (const item of report.proteins) upsert(db, `pfam_input:${item.geneId}`, { ...reference,
        input: identity(item), inputMethod: report.method });
    } else {
      const digest = createHash('sha256').update(canonical({ model: MODEL, input }));
      for (const row of db.query<{ gene_id: number; phage_id: number; dims: number; vector: Uint8Array; meta: string }, [string]>(
        'SELECT gene_id, phage_id, dims, vector, meta FROM fold_embeddings WHERE model=? ORDER BY gene_id').all(MODEL)) {
        digest.update(canonical([row.gene_id, row.phage_id, row.dims, Buffer.from(row.vector).toString('hex'), row.meta]) + '\n');
      }
      const inputSha256 = digest.digest('hex');
      db.exec(`CREATE TABLE fold_embedding_coords (gene_id INTEGER NOT NULL REFERENCES genes(id), phage_id INTEGER NOT NULL REFERENCES phages(id),
        model TEXT NOT NULL, x REAL, y REAL, cluster_id INTEGER, outlier_score REAL, UNIQUE(gene_id, model))`);
      for (const [index, item] of report.proteins.entries()) db.query('INSERT INTO fold_embedding_coords VALUES (?, ?, ?, ?, ?, 0, 0.25)')
        .run(item.geneId, item.phageId, MODEL, index, index * 2);
      const atlas = { model: MODEL, count: report.proteins.length, inputSha256,
        coverage: { eligibleProteins: report.proteins.length, embeddedProteins: report.proteins.length },
        embeddingSpace: { model: MODEL, revision: REVISION, dimensions: 4, pooling: POOLING, normalized: true, encoding: 'first-1022-residues-v1' } };
      upsert(db, 'latent_space_atlas', atlas); upsert(db, `latent_space_atlas:${MODEL}`, atlas);
      upsert(db, 'esm2_embeddings', { model: MODEL, count: report.proteins.length, partial: false, input,
        atlasNeedsRebuild: false, atlasInputSha256: inputSha256 });
    }
  } finally { db.close(); }
}

async function fixture(existing = true) {
  const directory = await mkdtemp(join(tmpdir(), 'phage-annotated-pipeline-'));
  const output = join(directory, 'phage.db'), webOutput = join(directory, 'public');
  await mkdir(webOutput);
  await writeFile(join(webOutput, 'app-asset.txt'), 'unrelated public asset');
  let oldManifest;
  if (existing) {
    const db = new Database(output);
    db.exec("CREATE TABLE preserved (value TEXT); INSERT INTO preserved VALUES ('previous complete annotated generation')"); db.close();
    oldManifest = await buildWebDatabase({ source: output, outputDirectory: webOutput, immutable: true });
  }
  const targets = [output, join(webOutput, 'phage.db'), join(webOutput, 'phage.db.gz'), join(webOutput, 'phage.db.manifest.json')];
  const before = new Map<string, SnapshotBytes | null>();
  for (const target of targets) before.set(target, existsSync(target) ? await readFile(target) : null);
  return { directory, targets, before, oldManifest, options: { output, webOutput, esmRevision: REVISION, pfamRelease: RELEASE } };
}
async function expectUnchanged(before: Map<string, SnapshotBytes | null>): Promise<void> {
  for (const [target, bytes] of before) {
    if (bytes === null) expect(existsSync(target)).toBe(false);
    else expect(await readFile(target)).toEqual(bytes);
  }
}

const publicCatalog = () => ({
  format: 'phage-explorer-public-catalog', version: 1, name: 'Staged public catalog fixture',
  entries: [{ slug: 'custom-study', name: 'Custom public fixture Δ', accession: 'ANNOTATED_FIXTURE.1',
    family: 'Synthetic', genus: 'Synthetic', host: 'Unknown fixture host', morphology: 'unknown',
    lifecycle: 'unknown', genomeType: 'dsDNA', baltimoreGroup: 'I', description: 'Synthetic publication control' }],
});

describe('complete annotated catalog publication', () => {
  test('runs one staged database through each producer and publishes identical verified source, raw and gzip data', async () => {
    const work = await fixture();
    const called: AnnotationStage[] = [];
    const result = await buildAnnotatedDatabase({ ...work.options, pfam: join(work.directory, 'pinned Pfam-A.hmm'),
      batchSize: 3, cpus: 2 }, { runStage: async stage => {
      called.push(stage);
      await expectUnchanged(work.before);
      expect(stage.database).not.toBe(work.options.output);
      await fixtureStage(stage);
    } });
    expect(called.map(stage => stage.name)).toEqual(['catalog', 'esm2', 'pfam', 'atlas']);
    expect(new Set(called.map(stage => stage.database)).size).toBe(1);
    for (const stage of called.slice(1)) expect(stage.command[stage.command.indexOf('--database') + 1]).toBe(stage.database);
    expect(called[1].command[called[1].command.indexOf('--revision') + 1]).toBe(REVISION);
    expect(called[1].command[called[1].command.indexOf('--batch-size') + 1]).toBe('3');
    expect(called[2].command[called[2].command.indexOf('--pfam-release') + 1]).toBe(RELEASE);
    expect(called[2].command[called[2].command.indexOf('--pfam') + 1]).toBe(join(work.directory, 'pinned Pfam-A.hmm'));
    expect(called[2].command[called[2].command.indexOf('--cpus') + 1]).toBe('2');
    const verified = await checkWebDatabase(work.options.webOutput);
    expect(verified).toEqual(result.manifest);
    const bytes = await readFile(work.options.output);
    expect(bytes).toEqual(await readFile(join(work.options.webOutput, 'phage.db')));
    expect(sha(bytes)).toBe(verified.sha256);
    expect(await readFile(join(work.options.webOutput, work.oldManifest!.artifacts!.sqlite.path))).toEqual(work.before.get(join(work.options.webOutput, 'phage.db'))!);
    expect(await readFile(join(work.options.webOutput, 'app-asset.txt'), 'utf8')).toBe('unrelated public asset');
    const db = new Database(work.options.output, { readonly: true });
    try {
      expect(db.query('SELECT COUNT(*) AS count FROM genes').get()).toEqual({ count: 4 });
      expect(db.query('SELECT COUNT(*) AS count FROM fold_embedding_coords').get()).toEqual({ count: 4 });
      expect(db.query("SELECT name FROM sqlite_master WHERE name='preserved'").get()).toBeNull();
    } finally { db.close(); }
  });

  for (const failure of ['catalog', 'esm2', 'pfam', 'atlas'] as const) test(`${failure} failure preserves every previously published file`, async () => {
    const work = await fixture();
    const stages: string[] = [];
    await expect(buildAnnotatedDatabase(work.options, { runStage: async stage => {
      stages.push(stage.name); await fixtureStage(stage);
      if (stage.name === failure) throw new Error(`controlled ${failure} failure after writing candidate`);
    } })).rejects.toThrow(`controlled ${failure} failure`);
    expect(stages.at(-1)).toBe(failure);
    await expectUnchanged(work.before);
    expect(await checkWebDatabase(work.options.webOutput)).toEqual(work.oldManifest!);
  });

  for (const [name, mutation, error] of [
    ['wrong model revision', "UPDATE fold_embeddings SET meta=json_set(meta, '$.revision', 'cccccccccccccccccccccccccccccccccccccccc') WHERE model='" + MODEL + "'", 'mixed revisions'],
    ['missing zero-hit protein', "UPDATE annotation_meta SET value='{}' WHERE key='pfam_input:4'", 'per-protein reference'],
    ['stale atlas identity', "UPDATE annotation_meta SET value=json_set(value, '$.inputSha256', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') WHERE key LIKE 'latent_space_atlas%'", 'embedding-input identity'],
    ['false Pfam coverage', "UPDATE annotation_meta SET value=json_set(value, '$.hits', 99) WHERE key='pfam_domains'", 'hit counts'],
  ]) test(`rejects ${name} before replacing the annotated dataset`, async () => {
    const work = await fixture();
    await expect(buildAnnotatedDatabase(work.options, { runStage: async stage => {
      await fixtureStage(stage);
      if (stage.name === 'atlas') { const db = new Database(stage.database); try { db.exec(mutation); } finally { db.close(); } }
    } })).rejects.toThrow(error);
    await expectUnchanged(work.before);
  });

  for (const existing of [true, false]) test(`publication error restores ${existing ? 'previous' : 'absent'} source and web aliases`, async () => {
    const work = await fixture(existing);
    const replaced: string[] = [];
    await expect(buildAnnotatedDatabase(work.options, { runStage: fixtureStage, replaceFile: async (source, target) => {
      if (target.endsWith('.manifest.json')) throw new Error('controlled manifest publication failure');
      await rename(source, target); replaced.push(target);
    } })).rejects.toThrow('controlled manifest publication failure');
    expect(replaced).toHaveLength(3);
    await expectUnchanged(work.before);
    if (existing) expect(await checkWebDatabase(work.options.webOutput)).toEqual(work.oldManifest!);
  });

  test('refuses a destination changed during annotation without overwriting the other writer', async () => {
    const work = await fixture();
    let other: SnapshotBytes | undefined;
    await expect(buildAnnotatedDatabase(work.options, { runStage: async stage => {
      await fixtureStage(stage);
      if (stage.name === 'atlas') {
        const db = new Database(work.options.output); db.exec("UPDATE preserved SET value='another complete generation'"); db.close();
        other = await readFile(work.options.output);
      }
    } })).rejects.toThrow('Publication target changed');
    expect(other).toBeDefined();
    work.before.set(work.options.output, other!);
    await expectUnchanged(work.before);
  });

  test('refuses live database sidecars before any expensive producer starts', async () => {
    const work = await fixture(); let called = false;
    await writeFile(work.options.output + '-wal', 'active writer');
    await expect(buildAnnotatedDatabase(work.options, { runStage: async () => { called = true; } })).rejects.toThrow('sidecar');
    expect(called).toBe(false); await expectUnchanged(work.before);
  });

  test('supports one destination for source and web SQLite without double replacement', async () => {
    const work = await fixture();
    const output = join(work.options.webOutput, 'phage.db');
    const result = await buildAnnotatedDatabase({ ...work.options, output }, { runStage: fixtureStage });
    expect(sha(await readFile(output))).toBe(result.manifest.sha256);
    expect(await checkWebDatabase(work.options.webOutput)).toEqual(result.manifest);
    expect(await readFile(work.options.output)).toEqual(work.before.get(work.options.output)!);
  });

  test('treats a custom source filename ending in .db.gz as SQLite', async () => {
    const work = await fixture();
    const output = join(work.directory, 'custom.db.gz');
    const result = await buildAnnotatedDatabase({ ...work.options, output }, { runStage: fixtureStage });
    const bytes = await readFile(output);
    expect(bytes.subarray(0, 16).toString()).toBe('SQLite format 3\0');
    expect(bytes).toEqual(await readFile(join(work.options.webOutput, 'phage.db')));
    expect(sha(bytes)).toBe(result.manifest.sha256);
    expect(await checkWebDatabase(work.options.webOutput)).toEqual(result.manifest);
    expect(await readFile(work.options.output)).toEqual(work.before.get(work.options.output)!);
  });

  test('refuses using immutable artifact paths as the writable SQLite output', async () => {
    const work = await fixture(); let called = false;
    const output = join(work.options.webOutput, work.oldManifest!.artifacts!.sqlite.path);
    await expect(buildAnnotatedDatabase({ ...work.options, output }, { runStage: async () => { called = true; } })).rejects.toThrow('immutable dataset artifacts');
    expect(called).toBe(false); await expectUnchanged(work.before);
    expect(await checkWebDatabase(work.options.webOutput)).toEqual(work.oldManifest!);
  });

  test('captures a custom catalog before producer work and forwards only the staged immutable definition', async () => {
    const work = await fixture(), catalogPath = join(work.directory, 'selected-public-catalog.json');
    const original = '\uFEFF' + JSON.stringify(publicCatalog(), null, 2) + '\n';
    await writeFile(catalogPath, original);
    const called: string[] = [];
    const result = await buildAnnotatedDatabase({ ...work.options, catalogPath }, { runStage: async stage => {
      called.push(stage.name);
      await expectUnchanged(work.before);
      if (stage.name === 'catalog') {
        const index = stage.command.indexOf('--catalog');
        expect(index).toBeGreaterThan(0);
        const stagedPath = stage.command[index + 1];
        expect(stagedPath).not.toBe(catalogPath);
        expect(await readFile(stagedPath, 'utf8')).toBe(original);
        const changed = publicCatalog(); changed.entries[0].accession = 'CHANGED_SOURCE.1';
        await writeFile(catalogPath, JSON.stringify(changed));
      }
      await fixtureStage(stage);
    } });
    expect(called).toEqual(['catalog', 'esm2', 'pfam', 'atlas']);
    expect(await checkWebDatabase(work.options.webOutput)).toEqual(result.manifest);
    const db = new Database(work.options.output, { readonly: true });
    try {
      const stored = JSON.parse(db.query<{ value: string }, []>("SELECT value FROM annotation_meta WHERE key='public_catalog'").get()!.value);
      expect(stored.original).toBe(original);
      expect(stored.definitionSha256).toBe(sha(original));
      expect(stored.definition).toEqual(publicCatalog());
      expect(db.query('SELECT slug, accession, name FROM phages').all()).toEqual([
        { slug: 'custom-study', accession: 'ANNOTATED_FIXTURE.1', name: 'Custom public fixture Δ' },
      ]);
    } finally { db.close(); }
    expect(JSON.parse(await readFile(catalogPath, 'utf8')).entries[0].accession).toBe('CHANGED_SOURCE.1');
  });

  for (const tamper of ['snapshot', 'metadata'] as const) test('refuses changed catalog ' + tamper + ' before model inference', async () => {
    const work = await fixture(), catalogPath = join(work.directory, 'selected-public-catalog.json');
    const original = JSON.stringify(publicCatalog());
    await writeFile(catalogPath, original);
    const called: string[] = [];
    await expect(buildAnnotatedDatabase({ ...work.options, catalogPath }, { runStage: async stage => {
      called.push(stage.name); await fixtureStage(stage);
      if (stage.name === 'catalog') {
        if (tamper === 'snapshot') {
          const stagedPath = stage.command[stage.command.indexOf('--catalog') + 1];
          await writeFile(stagedPath, original + ' ');
        } else {
          const db = new Database(stage.database);
          try { db.query("UPDATE annotation_meta SET value=json_set(value, '$.definitionSha256', ?) WHERE key='public_catalog'").run('0'.repeat(64)); }
          finally { db.close(); }
        }
      }
    } })).rejects.toThrow(tamper === 'snapshot' ? 'Captured public catalog changed' : 'exact captured public catalog definition');
    expect(called).toEqual(['catalog']);
    await expectUnchanged(work.before);
  });

  for (const target of ['source', 'sqlite', 'gzip', 'manifest'] as const) test('protects a catalog source occupying the ' + target + ' publication path', async () => {
    const work = await fixture(false);
    const catalogPath = target === 'source' ? work.options.output : join(work.options.webOutput,
      target === 'sqlite' ? 'phage.db' : target === 'gzip' ? 'phage.db.gz' : 'phage.db.manifest.json');
    const original = JSON.stringify(publicCatalog()); let called = false;
    await writeFile(catalogPath, original); work.before.set(catalogPath, Buffer.from(original));
    await expect(buildAnnotatedDatabase({ ...work.options, catalogPath }, { runStage: async () => { called = true; } }))
      .rejects.toThrow('separate from every publication target');
    expect(called).toBe(false);
    await expectUnchanged(work.before);
  });

  test('validates custom catalog CLI input before any producer executes', async () => {
    const work = await fixture(), catalogPath = join(work.directory, 'invalid-public-catalog.json');
    const invalid = publicCatalog(); invalid.entries[0].accession = 'NC_001416';
    await writeFile(catalogPath, JSON.stringify(invalid)); let called = false;
    await expect(buildAnnotatedDatabase({ ...work.options, catalogPath }, { runStage: async () => { called = true; } })).rejects.toThrow('pinned');
    expect(called).toBe(false); await expectUnchanged(work.before);
    const child = Bun.spawnSync([process.execPath, join(import.meta.dir, 'build-annotated-db.ts'),
      '--catalog', catalogPath, '--esm-revision', REVISION, '--pfam-release', RELEASE,
      '--output', work.options.output, '--web-output', work.options.webOutput], { cwd: work.directory });
    expect(child.exitCode).toBe(1);
    expect(child.stderr.toString()).toContain('pinned uppercase accession.version');
    await expectUnchanged(work.before);
  });

  test('rejects missing or mutable reference versions before executing any producer', async () => {
    const work = await fixture(); let called = false;
    for (const settings of [{ esmRevision: 'main', pfamRelease: RELEASE }, { esmRevision: REVISION, pfamRelease: 'current' }]) {
      await expect(buildAnnotatedDatabase({ ...work.options, ...settings }, { runStage: async () => { called = true; } })).rejects.toThrow('Supply --');
    }
    expect(called).toBe(false); await expectUnchanged(work.before);
    const child = Bun.spawnSync([process.execPath, join(import.meta.dir, 'build-annotated-db.ts'), '--esm-revision', 'main', '--pfam-release', RELEASE], { cwd: work.directory });
    expect(child.exitCode).toBe(1);
    expect(child.stderr.toString()).toContain('immutable 40-character checkpoint');
  });
});
