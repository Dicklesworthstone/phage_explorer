#!/usr/bin/env bun
/** Complete catalog annotation in a private candidate before publishing any live alias. */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve, sep } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { destinationIdentity, readPublicPhageCatalog } from './build-db';
import { publicCatalogProvenance, type CapturedPublicPhageCatalog } from './phage-catalog';
import { readProteinInputs, type ProteinInput } from './protein-inputs';
import { buildWebDatabase, checkWebDatabase, computeDatabaseContentDigest, publishImmutable } from '../../../scripts/build-web-db';
import type { DatabaseManifest } from '../../web/src/db/types';

const ROOT = resolve(import.meta.dir, '../../..');
const DEFAULT_MODEL = 'facebook/esm2_t6_8M_UR50D';
const POOLING = 'attention-mean-including-special-tokens-l2';
const HEX = /^[a-f0-9]{64}$/;
const hash = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export interface AnnotatedDatabaseOptions {
  esmRevision: string;
  pfamRelease: string;
  output?: string;
  webOutput?: string;
  esmModel?: string;
  pfam?: string;
  batchSize?: number;
  cpus?: number;
  eValue?: number;
  tropismPath?: string;
  catalogPath?: string;
}
interface Configuration {
  output: string;
  webOutput: string;
  esmModel: string;
  esmRevision: string;
  pfam: string;
  pfamRelease: string;
  batchSize: number;
  cpus: number;
  eValue: number;
  tropismPath?: string;
  catalogPath?: string;
}
export interface AnnotationStage {
  name: 'catalog' | 'esm2' | 'pfam' | 'atlas';
  database: string;
  command: readonly string[];
}
export interface AnnotatedDatabaseDependencies {
  /** Tests can supply literal annotations; production always runs the existing producers. */
  runStage?: (stage: AnnotationStage) => Promise<void>;
  /** Filesystem error injection does not replace validation or the rollback path. */
  replaceFile?: (source: string, destination: string) => Promise<void>;
}

function configure(options: AnnotatedDatabaseOptions): Configuration {
  if (!/^[a-f0-9]{40}$/.test(options.esmRevision ?? '')) {
    throw new Error('Supply --esm-revision with an immutable 40-character checkpoint commit.');
  }
  if (!/^\d+(?:\.\d+)?$/.test(options.pfamRelease ?? '')) {
    throw new Error('Supply --pfam-release with a numeric Pfam release.');
  }
  const esmModel = options.esmModel ?? DEFAULT_MODEL;
  const batchSize = options.batchSize ?? 8, cpus = options.cpus ?? 4, eValue = options.eValue ?? 1e-5;
  if (!esmModel.trim() || !Number.isSafeInteger(batchSize) || batchSize < 1
      || !Number.isSafeInteger(cpus) || cpus < 1 || !Number.isFinite(eValue) || eValue <= 0) {
    throw new Error('Model, batch size, CPU count and E-value must be valid positive settings.');
  }
  const output = resolve(options.output ?? 'phage.db');
  const webOutput = resolve(options.webOutput ?? 'packages/web/public');
  const artifactDirectory = join(webOutput, 'phage-data');
  if (output === artifactDirectory || output.startsWith(artifactDirectory + sep)) {
    throw new Error('The SQLite output cannot replace immutable dataset artifacts.');
  }
  if ([webOutput, join(webOutput, 'phage.db.gz'), join(webOutput, 'phage.db.manifest.json')].includes(output)) {
    throw new Error('The SQLite output cannot be a web directory, gzip or manifest publication path.');
  }
  return { output, webOutput, esmModel, esmRevision: options.esmRevision,
    pfamRelease: options.pfamRelease,
    pfam: options.pfam ? resolve(options.pfam.startsWith('~/') ? join(homedir(), options.pfam.slice(2)) : options.pfam)
      : join(homedir(), '.cache/phage-explorer/pfam', `Pfam-${options.pfamRelease}-A.hmm`),
    batchSize, cpus, eValue, tropismPath: options.tropismPath ? resolve(options.tropismPath) : undefined,
    catalogPath: options.catalogPath === undefined ? undefined : resolve(options.catalogPath) };
}

function stages(config: Configuration, database: string, catalogPath?: string): AnnotationStage[] {
  const python = (script: string, requirements: string[], args: string[]) => [
    'uv', 'run', '--python', '3.12', ...requirements.flatMap(value => ['--with', value]),
    'python', join(import.meta.dir, script), '--database', database, ...args,
  ];
  return [
    { name: 'catalog', database, command: [process.execPath, join(import.meta.dir, 'build-db.ts'), '--output', database,
      ...(config.tropismPath ? ['--tropism', config.tropismPath] : []),
      ...(catalogPath ? ['--catalog', catalogPath] : [])] },
    { name: 'esm2', database, command: python('generate-esm2-embeddings.py', ['torch>=2.7,<2.9', 'transformers>=4.50,<5'],
      ['--model', config.esmModel, '--revision', config.esmRevision, '--batch-size', String(config.batchSize)]) },
    { name: 'pfam', database, command: python('generate-pfam-domains.py', ['pyhmmer>=0.11,<0.12'],
      ['--pfam', config.pfam, '--pfam-release', config.pfamRelease, '--cpus', String(config.cpus), '--e-value', String(config.eValue)]) },
    { name: 'atlas', database, command: python('generate-latent-space-atlas.py', ['umap-learn>=0.5.7,<0.6', 'hdbscan>=0.8.40,<0.9'],
      ['--model', config.esmModel]) },
  ];
}

async function runStage(stage: AnnotationStage): Promise<void> {
  console.log(`Annotating staged catalog: ${stage.name}`);
  const child = Bun.spawn([...stage.command], { cwd: ROOT, stdout: 'inherit', stderr: 'inherit',
    // Python's validated CDS producer must use the same Bun that started this build.
    env: { ...process.env, PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ''}` } });
  const status = await child.exited;
  if (status !== 0) throw new Error(`${stage.name} producer exited with status ${status}.`);
}

/** A child must use the captured document, not a later edit to its input path. */
async function verifyCapturedCatalog(database: string, snapshotPath: string, catalog: CapturedPublicPhageCatalog): Promise<void> {
  if (hash(await readFile(snapshotPath)) !== catalog.sha256) {
    throw new Error('Captured public catalog changed during annotation; no dataset was published.');
  }
  const db = new Database(database, { readonly: true });
  try {
    const row = db.query<{ value: string }, [string]>('SELECT value FROM annotation_meta WHERE key = ?').get('public_catalog');
    if (!row || !isDeepStrictEqual(JSON.parse(row.value), publicCatalogProvenance(catalog))) {
      throw new Error('Catalog producer did not preserve the exact captured public catalog definition.');
    }
    const actual = db.query<{ slug: string; accession: string }, []>('SELECT slug, accession FROM phages ORDER BY id').all();
    const expected = catalog.document.entries.map(({ slug, accession }) => ({ slug, accession }));
    if (!isDeepStrictEqual(actual, expected)) throw new Error('Built catalog differs from its captured public accession list.');
  } finally { db.close(); }
}

const proteinIdentity = (input: ProteinInput) => ({ geneId: input.geneId, phageId: input.phageId,
  sourceGeneIds: input.sourceGeneIds, geneticCode: input.geneticCode, codonStart: input.codonStart,
  cdsSha256: input.cdsSha256, sequenceSha256: input.sequenceSha256 });

/** Match Python's sorted-key, UTF-8 JSON encoding for its discrete annotation inputs. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (object(value)) return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error('Annotation identity contains an unsupported value.');
  return encoded;
}

/** Verify actual source ownership, full producer coverage and the declared reference versions. */
function validateAnnotatedDatabase(path: string, config: Configuration): string {
  const db = new Database(path, { readonly: true });
  try {
    const check = db.query<{ quick_check: string }, []>('PRAGMA quick_check').all();
    if (check.length !== 1 || check[0].quick_check !== 'ok' || db.query('PRAGMA foreign_key_check').all().length) {
      throw new Error('Annotated database failed SQLite integrity or annotation ownership checks.');
    }
    const report = readProteinInputs(db);
    const proteins = new Map(report.proteins.map(item => [item.geneId, item]));
    if (proteins.size < 4) throw new Error('A complete annotated atlas requires at least four validated proteins.');
    const inputMetadata = { method: report.method, acceptedProteins: proteins.size,
      representedCdsRows: report.proteins.reduce((sum, item) => sum + item.sourceGeneIds.length, 0),
      excluded: report.excluded, warnings: report.warnings, proteins: report.proteins.map(proteinIdentity) };
    const metadata = (key: string): Record<string, unknown> => {
      const row = db.query<{ value: string }, [string]>('SELECT value FROM annotation_meta WHERE key = ?').get(key);
      const value: unknown = row ? JSON.parse(row.value) : null;
      if (!object(value)) throw new Error(`Missing complete annotation metadata: ${key}.`);
      return value;
    };
    const esm = metadata('esm2_embeddings'), pfam = metadata('pfam_domains');
    if (esm.model !== config.esmModel || esm.count !== proteins.size || esm.partial !== false || esm.atlasNeedsRebuild !== false
        || !isDeepStrictEqual(esm.input, inputMetadata)) throw new Error('ESM2 coverage or current input metadata is incomplete.');
    if (pfam.release !== config.pfamRelease || pfam.eValue !== config.eValue || pfam.partial !== false
        || pfam.sourceStatus !== 'versioned-download' || typeof pfam.hmmSha256 !== 'string' || !HEX.test(pfam.hmmSha256)
        || pfam.tool !== 'pyhmmer.hmmer.hmmscan' || pfam.database !== 'Pfam-A'
        || pfam.scannedProteins !== proteins.size || !isDeepStrictEqual(pfam.input, inputMetadata)
        || !isDeepStrictEqual(pfam.processedGeneIds, [...proteins.keys()].sort((a, b) => a - b))) {
      throw new Error('Pfam reference identity or complete scanned-protein coverage is invalid.');
    }

    const vectors = db.query<{ gene_id: number; phage_id: number; dims: number; vector: Uint8Array; meta: string }, [string]>(
      'SELECT gene_id, phage_id, dims, vector, meta FROM fold_embeddings WHERE model = ? ORDER BY gene_id').all(config.esmModel);
    if (vectors.length !== proteins.size || new Set(vectors.map(row => row.gene_id)).size !== proteins.size) {
      throw new Error('ESM2 vectors do not cover every eligible protein exactly once.');
    }
    const atlasHash = createHash('sha256').update(canonical({ model: config.esmModel, input: inputMetadata }));
    const dimensions = vectors[0].dims;
    for (const row of vectors) {
      const item = proteins.get(row.gene_id), meta: unknown = JSON.parse(row.meta);
      if (!item || item.phageId !== row.phage_id || !object(meta) || meta.inputMethod !== report.method
          || !['sourceGeneIds', 'sequenceSha256', 'cdsSha256', 'geneticCode', 'codonStart'].every(key =>
            isDeepStrictEqual(meta[key], Reflect.get(item, key)))
          || meta.checkpoint !== config.esmModel || meta.revision !== config.esmRevision || meta.pooling !== POOLING
          || meta.normalized !== true || meta.sequenceLength !== item.sequence.length || meta.truncated !== (item.sequence.length > 1022)
          || meta.encodedResidues !== Math.min(1022, item.sequence.length) || meta.encodedSequenceSha256 !== hash(item.sequence.slice(0, 1022))
          || !Number.isSafeInteger(row.dims) || row.dims < 1 || row.dims !== dimensions || row.vector.length !== row.dims * 4) {
        throw new Error('ESM2 vectors contain stale inputs, mixed revisions or invalid encoded-residue provenance.');
      }
      const view = new DataView(row.vector.buffer, row.vector.byteOffset, row.vector.byteLength);
      let norm = 0;
      for (let offset = 0; offset < row.vector.byteLength; offset += 4) norm += view.getFloat32(offset, true) ** 2;
      if (!Number.isFinite(norm) || Math.abs(Math.sqrt(norm) - 1) > 1e-4) throw new Error('ESM2 vectors must be finite and normalized.');
      atlasHash.update(canonical([row.gene_id, row.phage_id, row.dims, Buffer.from(row.vector).toString('hex'), row.meta]) + '\n');
      const scanned = metadata(`pfam_input:${item.geneId}`);
      if (!isDeepStrictEqual(scanned.input, proteinIdentity(item)) || scanned.inputMethod !== report.method
          || !['hmmSha256', 'release', 'eValue', 'thresholdPolicy', 'toolVersion'].every(key => scanned[key] === pfam[key])) {
        throw new Error('Pfam per-protein reference evidence is missing or stale.');
      }
    }
    const domains = db.query<{ phage_id: number; gene_id: number; start: number; end: number; score: number; e_value: number }, []>(
      "SELECT phage_id, gene_id, start, end, score, e_value FROM protein_domains WHERE domain_type='Pfam'").all();
    if (domains.length !== pfam.hits || domains.some(row => {
      const item = proteins.get(row.gene_id);
      return !item || item.phageId !== row.phage_id || !Number.isSafeInteger(row.start) || !Number.isSafeInteger(row.end)
        || row.start < 1 || row.end < row.start || row.end > item.sequence.length || !Number.isFinite(row.score)
        || !Number.isFinite(row.e_value) || row.e_value < 0 || row.e_value > config.eValue;
    })) throw new Error('Pfam hit counts, ownership or residue coordinates are invalid.');
    for (const [key, table, predicate] of [
      ['domain_defense', 'defense_systems', "source='pfam-domain'"],
      ['domain_amg', 'amg_annotations', "CASE WHEN json_valid(evidence) THEN json_extract(evidence, '$.source') END='pfam-domain'"],
    ]) {
      const actual = db.query<{ count: number; phages: number }, []>(`SELECT COUNT(*) AS count, COUNT(DISTINCT phage_id) AS phages FROM ${table} WHERE ${predicate}`).get()!;
      const declared = metadata(key);
      if (declared.count !== actual.count || declared.phages !== actual.phages) throw new Error('Derived annotation coverage does not match its final tables.');
    }
    const atlas = metadata(`latent_space_atlas:${config.esmModel}`);
    const coordinates = db.query<{ gene_id: number; phage_id: number; x: number; y: number; cluster_id: number; outlier_score: number }, [string]>(
      'SELECT gene_id, phage_id, x, y, cluster_id, outlier_score FROM fold_embedding_coords WHERE model = ?').all(config.esmModel);
    const inputHash = atlasHash.digest('hex');
    if (atlas.model !== config.esmModel || atlas.count !== proteins.size || atlas.inputSha256 !== inputHash || esm.atlasInputSha256 !== inputHash
        || !isDeepStrictEqual(atlas.coverage, { eligibleProteins: proteins.size, embeddedProteins: proteins.size })
        || !isDeepStrictEqual(atlas.embeddingSpace, { model: config.esmModel, revision: config.esmRevision, dimensions,
          pooling: POOLING, normalized: true, encoding: 'first-1022-residues-v1' })
        || coordinates.length !== proteins.size || new Set(coordinates.map(row => row.gene_id)).size !== proteins.size
        || coordinates.some(row => proteins.get(row.gene_id)?.phageId !== row.phage_id || !Number.isFinite(row.x) || !Number.isFinite(row.y)
          || !Number.isSafeInteger(row.cluster_id) || row.cluster_id < -1 || !Number.isFinite(row.outlier_score) || row.outlier_score < 0 || row.outlier_score > 1)) {
      throw new Error('Atlas coordinates or exact embedding-input identity are incomplete or stale.');
    }
    if (config.esmModel === DEFAULT_MODEL && !isDeepStrictEqual(metadata('latent_space_atlas'), atlas)) {
      throw new Error('Default atlas metadata differs from the verified model-specific result.');
    }
    return computeDatabaseContentDigest(db);
  } finally { db.close(); }
}

async function fileIdentity(path: string): Promise<string | null> {
  try {
    if (!(await lstat(path)).isFile()) throw new Error(`Publication target must be a regular file: ${path}`);
    return hash(await readFile(path));
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}
interface Replacement { target: string; prepared: string; backup: string; previous: string | null; next: string; database: boolean }

/** Conventional aliases are recoverable; immutable web readers switch on the last manifest rename. */
async function publish(replacements: Replacement[], replaceFile: NonNullable<AnnotatedDatabaseDependencies['replaceFile']>): Promise<void> {
  const identity = (item: Replacement) => item.database ? destinationIdentity(item.target) : fileIdentity(item.target);
  for (const item of replacements) {
    if (await identity(item) !== item.previous) throw new Error(`Publication target changed during annotation: ${item.target}`);
    if (item.previous !== null) {
      await copyFile(item.target, item.backup, constants.COPYFILE_EXCL);
      if (await fileIdentity(item.backup) !== item.previous) throw new Error(`Publication target changed while preparing recovery: ${item.target}`);
    }
  }
  const installed: Replacement[] = [];
  try {
    for (const item of replacements) {
      if (await identity(item) !== item.previous) throw new Error(`Publication target changed before replacement: ${item.target}`);
      await replaceFile(item.prepared, item.target);
      installed.push(item);
    }
  } catch (error) {
    const errors: unknown[] = [error];
    for (const item of installed.reverse()) {
      try {
        if (await identity(item) !== item.next) throw new Error(`Cannot restore a concurrently changed publication: ${item.target}`);
        // An originally absent alias is moved back, never deleted; successful
        // candidates and old snapshots remain available for diagnosis.
        if (item.previous === null) await rename(item.target, item.prepared);
        else await rename(item.backup, item.target);
      } catch (recoveryError) { errors.push(recoveryError); }
    }
    if (errors.length > 1) throw new AggregateError(errors, 'Publication failed and needs recovery from the retained staging directories.');
    throw error;
  }
}

export async function buildAnnotatedDatabase(options: AnnotatedDatabaseOptions,
  dependencies: AnnotatedDatabaseDependencies = {}): Promise<{ output: string; webOutput: string; manifest: DatabaseManifest }> {
  const config = configure(options);
  const targets = [...new Set([config.output, join(config.webOutput, 'phage.db'),
    join(config.webOutput, 'phage.db.gz'), join(config.webOutput, 'phage.db.manifest.json')])];
  // Snapshot the user's definition before any network/model work. The subprocess
  // sees only a private staged copy, so editing the original cannot change this run.
  const capturedCatalog = config.catalogPath === undefined ? null : await readPublicPhageCatalog(config.catalogPath, targets);
  const previous = new Map<string, string | null>();
  for (const target of targets) previous.set(target, target === config.output || target.endsWith('.db') ? await destinationIdentity(target) : await fileIdentity(target));
  await mkdir(dirname(config.output), { recursive: true });
  await mkdir(dirname(config.webOutput), { recursive: true });
  const stage = await mkdtemp(join(config.output.startsWith(config.webOutput + sep)
    ? dirname(config.webOutput) : dirname(config.output), '.phage-annotated-'));
  const webStage = await mkdtemp(join(dirname(config.webOutput), '.phage-annotated-web-'));
  const candidate = join(stage, 'phage.db');
  try {
    const catalogPath = capturedCatalog ? join(stage, 'public-catalog.json') : undefined;
    if (capturedCatalog && catalogPath) {
      await writeFile(catalogPath, capturedCatalog.sourceText, { encoding: 'utf8', flag: 'wx' });
    }
    for (const command of stages(config, candidate, catalogPath)) {
      await (dependencies.runStage ?? runStage)(command);
      if (command.name === 'catalog' && capturedCatalog && catalogPath) {
        await verifyCapturedCatalog(candidate, catalogPath, capturedCatalog);
      }
    }
    if (capturedCatalog && catalogPath) await verifyCapturedCatalog(candidate, catalogPath, capturedCatalog);
    const contentVersion = validateAnnotatedDatabase(candidate, config);
    const manifest = await buildWebDatabase({ source: candidate, outputDirectory: webStage, immutable: true });
    await checkWebDatabase(webStage);
    if (manifest.contentVersion !== contentVersion) throw new Error('Annotated database changed while preparing web artifacts.');

    // Prepare aliases on their own destination filesystems. Source/TUI and web
    // receive exactly the same verified SQLite bytes, not separate rebuilds.
    const raw = join(webStage, 'phage.db');
    const preparedDb = join(stage, 'publish.db');
    await copyFile(raw, preparedDb, constants.COPYFILE_EXCL);
    const prepared = new Map([
      [join(config.webOutput, 'phage.db'), raw],
      [join(config.webOutput, 'phage.db.gz'), join(webStage, 'phage.db.gz')],
      [join(config.webOutput, 'phage.db.manifest.json'), join(webStage, 'phage.db.manifest.json')],
    ]);
    prepared.set(config.output, preparedDb);
    const replacements: Replacement[] = [];
    for (const [index, target] of targets.entries()) {
      const source = prepared.get(target)!;
      const database = target === config.output || target.endsWith('.db');
      const next = hash(await readFile(source));
      if (database && next !== manifest.sha256 || target === join(config.webOutput, 'phage.db.gz') && next !== manifest.artifacts!.gzip.sha256) {
        throw new Error('Prepared publication bytes differ from the verified database manifest.');
      }
      replacements.push({ target, prepared: source, backup: join(dirname(source), `previous-${index}`),
        previous: previous.get(target)!, next, database });
    }
    await mkdir(config.webOutput, { recursive: true });
    await publishImmutable(join(webStage, manifest.artifacts!.sqlite.path), config.webOutput, manifest.artifacts!.sqlite);
    await publishImmutable(join(webStage, manifest.artifacts!.gzip.path), config.webOutput, manifest.artifacts!.gzip);
    await checkWebDatabase(config.webOutput, manifest);
    await publish(replacements, dependencies.replaceFile ?? rename);
    return { output: config.output, webOutput: config.webOutput, manifest };
  } catch (error) {
    throw new Error(`Annotated build failed; candidates retained at ${stage} and ${webStage}. ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ args: Bun.argv.slice(2), strict: true, allowPositionals: false, options: {
      'esm-revision': { type: 'string' }, 'pfam-release': { type: 'string' }, 'esm-model': { type: 'string' },
      output: { type: 'string' }, 'web-output': { type: 'string' }, pfam: { type: 'string' }, tropism: { type: 'string' },
      catalog: { type: 'string' },
      'batch-size': { type: 'string' }, cpus: { type: 'string' }, 'e-value': { type: 'string' }, help: { type: 'boolean' },
    } });
    if (values.help) {
      console.log('bun run build:db:annotated --esm-revision <40-hex-commit> --pfam-release <version>\n'
        + '  [--catalog public-catalog.json] [--output phage.db] [--web-output packages/web/public] [--esm-model MODEL]\n'
        + '  [--pfam /path/to/versioned/Pfam-A.hmm] [--batch-size 8] [--cpus 4] [--e-value 0.00001] [--tropism PATH]\n'
        + 'Builds and validates a complete staged catalog before publishing. Failed candidates and prior snapshots are retained.');
    } else {
      const result = await buildAnnotatedDatabase({ esmRevision: values['esm-revision'] ?? '', pfamRelease: values['pfam-release'] ?? '',
        output: values.output, webOutput: values['web-output'], esmModel: values['esm-model'], pfam: values.pfam, tropismPath: values.tropism,
        catalogPath: values.catalog,
        batchSize: values['batch-size'] === undefined ? undefined : Number(values['batch-size']),
        cpus: values.cpus === undefined ? undefined : Number(values.cpus),
        eValue: values['e-value'] === undefined ? undefined : Number(values['e-value']) });
      console.log(`Verified annotated catalog published: ${result.output}\nWeb dataset: ${result.webOutput}\nContent version: ${result.manifest.contentVersion}`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Annotated database build failed.');
    process.exitCode = 1;
  }
}
