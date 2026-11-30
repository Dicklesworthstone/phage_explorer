import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePublicPhageCatalog, PUBLIC_CATALOG_LIMITS, type PhageCatalogEntry, type PublicPhageCatalog } from './phage-catalog';
import { buildDatabase, readPublicPhageCatalog } from './build-db';
import { parseGenBank } from './ncbi-fetcher';

const entry = (number = 1): PhageCatalogEntry => ({
  slug: 'public-fixture-' + number, name: 'Public catalog fixture Δ ' + number,
  accession: 'PUBLIC_FIXTURE_' + number + '.1', family: 'Unknown', genus: 'Unknown',
  host: 'Unknown fixture host', morphology: 'unknown', lifecycle: 'unknown',
  genomeType: 'dsDNA', baltimoreGroup: 'I', description: 'Synthetic catalog plumbing fixture, not biological reference evidence.',
});
const definition = (entries = [entry()]): PublicPhageCatalog => ({
  format: 'phage-explorer-public-catalog', version: 1, name: 'Independent public catalog fixture', entries,
});
const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
function genbank(accession: string): string {
  const base = accession.replace(/\.\d+$/, '');
  return [
    'LOCUS       ' + base + ' 12 bp DNA linear',
    'DEFINITION  Synthetic nucleotide fixture.',
    'ACCESSION   ' + base,
    'VERSION     ' + accession,
    'FEATURES             Location/Qualifiers',
    '     CDS             1..12',
    '                     /locus_tag="fixture-cds"',
    '                     /product="Synthetic test protein"',
    '                     /translation="MKA"',
    'ORIGIN',
    '        1 atgaaagcttaa',
    '//', '',
  ].join('\n');
}
async function workspace() {
  const directory = await mkdtemp(join(tmpdir(), 'public-phage-catalog-'));
  return { directory, catalogPath: join(directory, 'public-catalog.json'), output: join(directory, 'study.db') };
}

describe('versioned public NCBI catalog definition', () => {
  test('accepts pinned public accessions, supplied Unicode metadata and explicit structure identifiers', () => {
    const document = definition([{ ...entry(), pdbIds: ['7VI9'] }, entry(2)]);
    expect(parsePublicPhageCatalog('\uFEFF' + JSON.stringify(document))).toEqual(document);
  });

  for (const [name, document, message] of [
    ['an unknown document format', { ...definition(), format: 'private-genome' }, 'version 1'],
    ['an unsupported schema version', { ...definition(), version: 2 }, 'version 1'],
    ['an unknown root field', { ...definition(), fetchUrl: 'https://example.invalid/' }, 'version 1'],
    ['an empty catalog', definition([]), '1–1000'],
    ['too many catalog entries', definition(Array.from({ length: 1001 }, (_, index) => entry(index + 1))), '1–1000'],
    ['an unpinned accession', definition([{ ...entry(), accession: 'NC_001416' }]), 'pinned'],
    ['a URL in the accession field', definition([{ ...entry(), accession: 'https://example.invalid/a.1' }]), 'pinned'],
    ['a duplicate accession', definition([entry(), { ...entry(2), accession: entry().accession }]), 'unique pinned'],
    ['a duplicate slug', definition([entry(), { ...entry(2), slug: entry().slug }]), 'unique lowercase'],
    ['a path instead of a slug', definition([{ ...entry(), slug: '../output' }]), 'unique lowercase'],
    ['an extra entry field', definition([{ ...entry(), sequence: 'ATGAAAGCTTAA' } as PhageCatalogEntry]), 'metadata fields'],
    ['missing metadata', definition([{ ...entry(), host: '' }]), 'metadata fields'],
    ['terminal controls in a name', definition([{ ...entry(), name: 'Hidden\u001b[2J' }]), 'metadata fields'],
    ['a structure URL', definition([{ ...entry(), pdbIds: ['https://example.invalid/7VI9'] }]), 'structure identifiers'],
    ['duplicate structure identifiers', definition([{ ...entry(), pdbIds: ['7VI9', '7VI9'] }]), 'structure identifiers'],
  ] as const) test('rejects ' + name + ' before acquiring genomes', () => {
    expect(() => parsePublicPhageCatalog(JSON.stringify(document))).toThrow(message);
  });

  test('bounds raw input bytes and rejects invalid JSON or invalid UTF-8', async () => {
    expect(() => parsePublicPhageCatalog(' '.repeat(PUBLIC_CATALOG_LIMITS.bytes + 1))).toThrow('1 MiB');
    expect(() => parsePublicPhageCatalog('{')).toThrow('valid JSON');
    const work = await workspace();
    await writeFile(work.catalogPath, Buffer.from([123, 0xff, 125]));
    await expect(readPublicPhageCatalog(work.catalogPath)).rejects.toThrow('valid UTF-8');
    await writeFile(work.catalogPath, ' '.repeat(PUBLIC_CATALOG_LIMITS.bytes + 1));
    await expect(readPublicPhageCatalog(work.catalogPath)).rejects.toThrow('1 MiB');
  });

  test('protects direct and directory-aliased source paths before fetching any genome', async () => {
    const work = await workspace();
    const original = JSON.stringify(definition());
    await writeFile(work.catalogPath, original);
    const alias = join(work.directory, 'directory-alias');
    await symlink(work.directory, alias, process.platform === 'win32' ? 'junction' : 'dir');
    let called = false;
    for (const catalogPath of [work.catalogPath, join(alias, 'public-catalog.json')]) {
      await expect(buildDatabase({ output: work.catalogPath, catalogPath, fetchSequence: async accession => {
        called = true; return parseGenBank(genbank(accession));
      } })).rejects.toThrow('separate from every publication target');
    }
    expect(called).toBe(false);
    expect(await readFile(work.catalogPath, 'utf8')).toBe(original);
    // A regular source and a fresh nested output remain supported.
    expect((await readPublicPhageCatalog(work.catalogPath, [join(work.directory, 'new/deeper/study.db')])).sourceText).toBe(original);
  });

  test.skipIf(process.platform === 'win32')('rejects a FIFO without a writer instead of hanging during admission', async () => {
    const work = await workspace(), fifo = join(work.directory, 'input.fifo');
    expect(Bun.spawnSync(['mkfifo', fifo]).exitCode).toBe(0);
    const child = Bun.spawn([process.execPath, join(import.meta.dir, 'build-db.ts'),
      '--catalog', fifo, '--output', work.output], { cwd: work.directory, stdout: 'pipe', stderr: 'pipe' });
    const watchdog = setTimeout(() => child.kill(), 5000);
    try {
      expect(await child.exited).toBe(1);
      expect(await new Response(child.stderr).text()).toContain('regular UTF-8 file');
    } finally { clearTimeout(watchdog); }
  });

  test('captures exact BOM-preserving UTF-8 bytes and a stable source digest', async () => {
    const work = await workspace();
    const original = '\uFEFF' + JSON.stringify(definition(), null, 2) + '\n';
    await writeFile(work.catalogPath, original);
    const captured = await readPublicPhageCatalog(work.catalogPath);
    expect(captured.sourceText).toBe(original);
    expect(captured.sha256).toBe(hash(Buffer.from(original)));
    expect(captured.document).toEqual(definition());
    await writeFile(work.catalogPath, JSON.stringify(definition([entry(2)])));
    expect(captured.document.entries[0].accession).toBe('PUBLIC_FIXTURE_1.1');
    expect(captured.sourceText).toBe(original);
  });
});

describe('public catalog database construction', () => {
  test('builds real SQLite from the captured entries and retains exact source and actual returned versions', async () => {
    const work = await workspace();
    const document = definition([{ ...entry(), name: 'https://example.invalid/metadata-only' }, entry(2)]);
    const original = '\uFEFF' + JSON.stringify(document, null, 2) + '\n';
    await writeFile(work.catalogPath, original);
    const requested: string[] = [];
    await buildDatabase({ output: work.output, catalogPath: work.catalogPath, fetchSequence: async accession => {
      requested.push(accession);
      // An edit after capture cannot replace the second requested genome or the
      // provenance of this build. No URL in a display label becomes a fetch target.
      if (requested.length === 1) await writeFile(work.catalogPath, JSON.stringify(definition([entry(3)])));
      return parseGenBank(genbank(accession));
    } });
    expect(requested).toEqual(['PUBLIC_FIXTURE_1.1', 'PUBLIC_FIXTURE_2.1']);
    const db = new Database(work.output, { readonly: true });
    try {
      expect(db.query('PRAGMA quick_check').get()).toEqual({ quick_check: 'ok' });
      expect(db.query('SELECT slug, accession, name FROM phages ORDER BY id').all()).toEqual(
        document.entries.map(({ slug, accession, name }) => ({ slug, accession, name })));
      expect(db.query('SELECT sequence FROM sequences ORDER BY phage_id, chunk_index').all()).toEqual([
        { sequence: 'ATGAAAGCTTAA' }, { sequence: 'ATGAAAGCTTAA' },
      ]);
      expect(db.query('SELECT COUNT(*) AS count FROM genes').get()).toEqual({ count: 2 });
      const retained = JSON.parse(db.query<{ value: string }, []>("SELECT value FROM annotation_meta WHERE key='public_catalog'").get()!.value);
      expect(retained.original).toBe(original);
      expect(retained.definitionSha256).toBe(hash(original));
      expect(retained.definition).toEqual(document);
      expect(retained.source).toBe('NCBI nuccore EFetch');
      expect(retained.metadataOrigin).toBe('catalog-author');
      const versions = [1, 2].map(id => JSON.parse(db.query<{ value: string }, [string]>(
        'SELECT value FROM annotation_meta WHERE key=?').get('catalog_features:' + id)!.value).metadata.version);
      expect(versions).toEqual(requested);
    } finally { db.close(); }
  });

  test('rejects an actual returned accession-version mismatch without replacing the previous database', async () => {
    const work = await workspace();
    await writeFile(work.catalogPath, JSON.stringify(definition()));
    const old = new Database(work.output);
    old.exec("CREATE TABLE previous (value TEXT); INSERT INTO previous VALUES ('last usable catalog')"); old.close();
    const before = await readFile(work.output);
    let failure: unknown;
    try {
      await buildDatabase({ output: work.output, catalogPath: work.catalogPath,
        fetchSequence: async () => parseGenBank(genbank('PUBLIC_FIXTURE_1.2')) });
    } catch (cause) { failure = cause; }
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain('Failed to fetch complete catalog record');
    expect(((failure as Error).cause as Error).message).toContain('accession/version');
    expect(await readFile(work.output)).toEqual(before);
  });

  test('rejects conflicting API catalogs and malformed CLI definitions before any fetch', async () => {
    const work = await workspace(); let called = false;
    await writeFile(work.catalogPath, JSON.stringify(definition()));
    await expect(buildDatabase({ output: work.output, catalog: [entry()], catalogPath: work.catalogPath,
      fetchSequence: async accession => { called = true; return parseGenBank(genbank(accession)); } })).rejects.toThrow('not both');
    expect(called).toBe(false);
    await writeFile(work.catalogPath, JSON.stringify(definition([{ ...entry(), accession: 'NC_001416' }])));
    const child = Bun.spawnSync([process.execPath, join(import.meta.dir, 'build-db.ts'),
      '--catalog', work.catalogPath, '--output', work.output], { cwd: work.directory });
    expect(child.exitCode).toBe(1);
    expect(child.stderr.toString()).toContain('pinned uppercase accession.version');
  });

  test('the real CLI skips bundled slug-matched tropism for custom catalogs and accepts an explicit supplied file', async () => {
    const work = await workspace();
    await mkdir(join(work.directory, 'data'));
    await writeFile(work.catalogPath, JSON.stringify(definition([{ ...entry(), slug: 'lambda' }])));
    const predictions = join(work.directory, 'data/tropism-embeddings.json');
    await writeFile(predictions, JSON.stringify([{ phageSlug: 'lambda', receptor: 'supplied-fixture-receptor',
      confidence: 0.5, source: 'explicit test input' }]));
    const preload = join(work.directory, 'ncbi-fixture.preload.js');
    await writeFile(preload, [
      'globalThis.fetch = async (input) => {',
      '  const url = new URL(String(input));',
      "  if (url.origin !== 'https://eutils.ncbi.nlm.nih.gov' || url.pathname !== '/entrez/eutils/efetch.fcgi'",
      "      || url.searchParams.get('db') !== 'nuccore' || url.searchParams.get('id') !== 'PUBLIC_FIXTURE_1.1'",
      "      || url.searchParams.get('rettype') !== 'gbwithparts') throw new Error('Unexpected network request in catalog fixture');",
      '  return new Response(' + JSON.stringify(genbank('PUBLIC_FIXTURE_1.1')) + ', { status: 200 });',
      '};',
    ].join('\n'));
    for (const explicit of [false, true]) {
      const output = join(work.directory, explicit ? 'explicit.db' : 'implicit.db');
      const child = Bun.spawnSync([process.execPath, '--preload', preload, join(import.meta.dir, 'build-db.ts'),
        '--catalog', work.catalogPath, '--output', output, ...(explicit ? ['--tropism', predictions] : [])],
      { cwd: work.directory });
      expect(child.exitCode).toBe(0);
      const db = new Database(output, { readonly: true });
      try {
        expect(db.query('SELECT receptor, source FROM tropism_predictions').all()).toEqual(
          explicit ? [{ receptor: 'supplied-fixture-receptor', source: 'explicit test input' }] : []);
        expect(db.query('SELECT accession FROM phages').all()).toEqual([{ accession: 'PUBLIC_FIXTURE_1.1' }]);
      } finally { db.close(); }
    }
  });
});
