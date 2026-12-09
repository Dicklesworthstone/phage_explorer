import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, stat, symlink, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importLocalGenomes, exportLocalGenomeBundle, GENOME_IMPORT_LIMITS, type GenomeImportResult } from '../../core/src/genome-import';
import type { PhageRepository } from '../../db-runtime/src/types';
import { TerminalGenomeSession, loadTerminalGenomeFile, loadTerminalGenomePair, terminalGenomeLabel, type TerminalGenomeAccepted } from './local-genome-session';
import { readTerminalGenomeFile, readTerminalGenomePair } from './local-genome-import.worker';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { BunSqliteRepository } from '../../db-runtime/src/bun-repository';
import { ActionIds } from '../../web/src/keyboard/actionRegistry';
import { TerminalResearchSession } from './terminal-research-session';

const genbank = `LOCUS       joined                    18 bp    DNA     linear
ACCESSION   joined
FEATURES             Location/Qualifiers
     CDS             complement(join(1..6,13..18))
                     /gene="reverse_join"
ORIGIN
        1 atgaaacccgggtttcat
//
`;
const parsed = () => importLocalGenomes({ name: 'reference.gb', text: genbank });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'phage-terminal-import-'));
  const source = join(directory, 'source with spaces.gb');
  await writeFile(source, genbank);
  return { directory, source };
}
describe('interactive terminal local genome sessions', () => {
  it('captures the real catalog into an independently replayable research workflow without changing the database', async () => {
    const dbPath = fileURLToPath(new URL('../../web/public/phage.db', import.meta.url));
    const hash = async () => createHash('sha256').update(await readFile(dbPath)).digest('hex');
    const before = await hash(), base = new BunSqliteRepository(dbPath, { readonly: true });
    const session = new TerminalGenomeSession(base), research = new TerminalResearchSession();
    try {
      const catalog = await base.listPhages(), phage = await base.getPhageBySlug('lambda');
      assert(phage && phage.genes.length > 0);
      const sequence = await base.getSequenceWindow(phage.id, 0, phage.genomeLength!);
      const view = { viewMode: 'aa' as const, readingFrame: -2 as const, scrollPosition: 3, geneId: phage.genes[0].id };
      assert.equal(await session.prepareCatalog(phage, view, () => true), true, session.getSnapshot().error ?? 'capture');
      const review = session.getSnapshot().review!, snapshot = review.genomes[0];
      assert.equal(session.getSnapshot().localCount, 0, 'capture stages review, never installs');
      assert.equal(snapshot.sequence, sequence);
      assert.equal(snapshot.phage.localGenome!.format, 'catalog-snapshot');
      assert.equal(snapshot.phage.localGenome!.topology, 'unknown');
      const source = JSON.parse(snapshot.original.text);
      assert.deepEqual(source.provenance, { phageId: phage.id, slug: phage.slug, contentVersion: null });
      assert.deepEqual(source.genome.genes, [...phage.genes].sort((a, b) => a.id - b.id));
      assert.deepEqual(snapshot.phage.pdbIds, []);
      assert.equal(snapshot.phage.codonUsage, null);
      assert.equal(session.getSnapshot().reviewGeneId, phage.genes[0].id);
      assert.equal(await session.accept(false, () => assert.fail('collision requires explicit acceptance')), false);
      assert.match(session.getSnapshot().error!, /Explicitly allow/);
      let installed: TerminalGenomeAccepted | undefined;
      assert.equal(await session.accept(true, value => { installed = value; }), true);
      assert.equal(installed!.phages.length, catalog.length + 1);
      assert.equal(await installed!.repository.getSequenceWindow(snapshot.phage.id, 0, sequence.length), sequence);
      assert.deepEqual(installed!.view, { viewMode: 'aa', readingFrame: -2, scrollPosition: 3,
        contentId: snapshot.phage.localGenome!.contentId, geneId: phage.genes[0].id });
      const bundle = session.exportBundle(installed!.view);
      const restored = await importLocalGenomes({ name: 'catalog-research.json', text: bundle });
      assert.deepEqual(restored.genomes, review.genomes);
      assert.deepEqual(restored.view, installed!.view);
      assert.equal(await research.createDraft('Captured catalog composition', bundle,
        { ...installed!.view, geneId: installed!.selectedGeneId ?? null }), true);
      research.setStep({ actionId: ActionIds.OverlayGCSkew, parameters: {
        contentId: snapshot.phage.localGenome!.contentId, windowSize: 1000, stepSize: 1000,
      } });
      assert.equal(await research.recordDraft(), true, research.getSnapshot().error ?? 'record');
      const recorded = research.analysis(2);
      assert.equal(recorded.inputs[0].data, sequence);
      assert.equal(recorded.inputs[0].accession, phage.accession);
      assert.equal(await research.replay(), true, research.getSnapshot().error ?? 'replay');
      assert.deepEqual(research.analysis(2), recorded);
      assert.equal(await hash(), before, 'capture, recording and replay leave catalog bytes untouched');
    } finally { research.cancel(); await session.close(); }
  }, 30_000);
  it('captures annotations before asynchronous reads and refuses changed selection or incomplete DNA', async () => {
    const local = (await parsed()).genomes[0];
    const phage = { ...local.phage, id: 1, slug: 'catalog-test', localGenome: undefined };
    const pending = deferred<number>();
    const base = { getFullGenomeLength: () => pending.promise, getSequenceWindow: async () => local.sequence,
      close: async () => {} } as unknown as PhageRepository;
    const session = new TerminalGenomeSession(base);
    const originalGenes = structuredClone(phage.genes);
    const capturing = session.prepareCatalog(phage, { viewMode: 'dna', readingFrame: 0, scrollPosition: 0, geneId: null }, () => true);
    phage.genes[0].product = 'later mutable annotation';
    pending.resolve(local.sequence.length);
    assert.equal(await capturing, true);
    assert.deepEqual(JSON.parse(session.getSnapshot().review!.genomes[0].original.text).genome.genes, originalGenes);
    session.discardReview();
    let current = true;
    const sequence = deferred<string>();
    base.getSequenceWindow = () => { current = false; return sequence.promise; };
    const stale = session.prepareCatalog(phage, { viewMode: 'dna', readingFrame: 0, scrollPosition: 0, geneId: null }, () => current);
    sequence.resolve(local.sequence);
    assert.equal(await stale, false);
    assert.match(session.getSnapshot().error!, /selected genome changed/);
    assert.equal(session.getSnapshot().review, null);
    current = true; base.getSequenceWindow = async () => local.sequence.slice(1);
    assert.equal(await session.prepareCatalog(phage, { viewMode: 'dna', readingFrame: 0, scrollPosition: 0, geneId: null }, () => current), false);
    assert.match(session.getSnapshot().error!, /complete catalog sequence/);
    assert.equal(session.getSnapshot().review, null);
    await session.close();
  });
  it('cancels a stuck catalog read promptly and never publishes it over a newer import', async () => {
    const imported = await parsed(), local = imported.genomes[0], length = deferred<number>();
    const phage = { ...local.phage, id: 1, localGenome: undefined };
    let sequenceReads = 0;
    const base = { getFullGenomeLength: () => length.promise, getSequenceWindow: async () => { sequenceReads++; return local.sequence; },
      close: async () => {} } as unknown as PhageRepository;
    const session = new TerminalGenomeSession(base, [], async () => imported);
    const old = session.prepareCatalog(phage, { viewMode: 'dna', readingFrame: 0, scrollPosition: 0, geneId: null }, () => true);
    session.cancel();
    assert.equal(await old, false, 'cancellation settles before the pending catalog read');
    await session.prepare('new-file');
    const review = session.getSnapshot().review;
    length.resolve(local.sequence.length); await Promise.resolve();
    assert.strictEqual(session.getSnapshot().review, review);
    assert.equal(sequenceReads, 0, 'abandoned length reply never starts sequence loading');
    assert.equal(session.getSnapshot().localCount, 0);
    await session.close();
  });
  it('rejects absent catalogs, local recapture and impossible views without staging a result', async () => {
    const local = (await parsed()).genomes[0], view = { viewMode: 'aa' as const, readingFrame: 0 as const, scrollPosition: 0, geneId: null };
    const missing = new TerminalGenomeSession(null);
    assert.equal(await missing.prepareCatalog(local.phage, view, () => true), false);
    assert.match(missing.getSnapshot().error!, /No catalog/);
    const base = { getFullGenomeLength: async () => local.sequence.length, getSequenceWindow: async () => local.sequence,
      close: async () => {} } as unknown as PhageRepository;
    const session = new TerminalGenomeSession(base);
    assert.equal(await session.prepareCatalog(local.phage, view, () => true), false);
    assert.match(session.getSnapshot().error!, /already available/);
    const phage = { ...local.phage, id: 1, localGenome: undefined };
    for (const invalid of [{ ...view, scrollPosition: 6 }, { ...view, geneId: 987654 }]) {
      assert.equal(await session.prepareCatalog(phage, invalid, () => true), false);
      assert.match(session.getSnapshot().error!, /view or selected feature/);
      assert.equal(session.getSnapshot().review, null);
    }
    await session.close(); await missing.close();
  });
  it('reads real files in an owned worker and stages them without changing the accepted repository', async () => {
    const { source } = await fixture();
    const session = new TerminalGenomeSession(null);
    const original = session.getSnapshot().repository;
    await session.prepare(source);
    assert.equal(session.getSnapshot().error, null);
    assert.equal(session.getSnapshot().localCount, 0);
    assert.strictEqual(session.getSnapshot().repository, original);
    assert.deepEqual(await original.listPhages(), []);
    const review = session.getSnapshot().review!;
    assert.equal(review.genomes[0].sequence, 'ATGAAACCCGGGTTTCAT');
    assert.equal(review.genomes[0].original.text, genbank);
    assert.deepEqual(review.genomes[0].phage.genes[0].qualifiers!._segments,
      [{ start: 12, end: 18, strand: '-' }, { start: 0, end: 6, strand: '-' }]);
    let installed: TerminalGenomeAccepted | undefined;
    assert.equal(await session.accept(false, value => { installed = value; }), true);
    assert.equal(installed!.view.scrollPosition, 0);
    assert.equal(installed!.selected.localGenome!.contentId, review.genomes[0].phage.localGenome!.contentId);
    assert.equal(await installed!.repository.getSequenceWindow(installed!.selected.id, 12, 18), 'TTTCAT');
    assert.equal(session.getSnapshot().localCount, 1);
    await session.close();
  });
  it('imports compressed GenBank and concatenated FASTA in real workers and preserves accepted data on gzip failure', async () => {
    const { directory } = await fixture();
    const compressed = join(directory, 'private source.gb.gz');
    await writeFile(compressed, gzipSync(genbank));
    const session = new TerminalGenomeSession(null);
    try {
      await session.prepare(compressed);
      assert.equal(session.getSnapshot().error, null);
      const review = session.getSnapshot().review!;
      assert.equal(review.genomes[0].original.name, 'private source.gb.gz');
      assert.equal(review.genomes[0].original.text, genbank);
      assert.equal(review.genomes[0].phage.genes[0].name, 'reverse_join');
      assert.equal(await session.accept(false, () => {}), true);
      const accepted = session.getSnapshot().repository;
      const restored = await importLocalGenomes({ name: 'bundle.json', text: session.exportBundle() });
      assert.deepEqual(restored.genomes, review.genomes);

      const multi = join(directory, 'multiple.fa.gz');
      await writeFile(multi, Buffer.concat([gzipSync('>one\nACGT\n'), gzipSync('>two\nTGCA\n')]));
      assert.deepEqual((await loadTerminalGenomeFile(multi, new AbortController().signal)).genomes.map(genome => genome.sequence), ['ACGT', 'TGCA']);
      const broken = gzipSync(genbank); broken[broken.length - 8] ^= 1;
      const bad = join(directory, 'broken.gb.gz'); await writeFile(bad, broken);
      await session.prepare(bad);
      assert.match(session.getSnapshot().error!, /gzip/);
      assert.equal(session.getSnapshot().review, null);
      assert.strictEqual(session.getSnapshot().repository, accepted);
      assert.equal(session.getSnapshot().localCount, 1);
      assert.deepEqual((await importLocalGenomes({ name: 'bundle.json', text: session.exportBundle() })).genomes, restored.genomes);
    } finally { await session.close(); }
  });
  it('reviews paired gzip GFF3 and FASTA in an owned worker and retains both originals after acceptance and bundle export', async () => {
    const { directory } = await fixture();
    const annotation = '\ufeff##gff-version 3\r\nc\ttool\tCDS\t1\t9\t.\t-\t0\tID=reverse;transl_table=11\r\n';
    const sequence = '\ufeff>c complete source\r\nTTATTTCAT\r\n';
    const gff = join(directory, 'annotations α.gff3.gz'), fasta = join(directory, 'genomic β.fna.gz');
    await writeFile(gff, gzipSync(annotation)); await writeFile(fasta, gzipSync(sequence));
    const expected = { format: 'phage-explorer-gff3-source', version: 1,
      annotation: { name: 'annotations α.gff3.gz', text: annotation }, sequence: { name: 'genomic β.fna.gz', text: sequence } };
    const direct = await readTerminalGenomePair(gff, fasta);
    const loaded = await loadTerminalGenomePair(gff, fasta, new AbortController().signal);
    // Worker structured cloning turns the parser's null-prototype attribute maps
    // into ordinary maps; every submitted value and content identity must match.
    assert.deepEqual(loaded, structuredClone(direct));
    const session = new TerminalGenomeSession(null), initial = session.getSnapshot().repository;
    try {
      await session.prepare(gff, fasta);
      assert.equal(session.getSnapshot().error, null);
      assert.equal(session.getSnapshot().localCount, 0);
      assert.strictEqual(session.getSnapshot().repository, initial);
      const review = session.getSnapshot().review!;
      assert.deepEqual(review.genomes, loaded.genomes);
      assert.deepEqual(JSON.parse(review.genomes[0].original.text), expected);
      assert.equal(review.genomes[0].phage.genes[0].strand, '-');
      assert.equal(await session.accept(false, () => {}), true);
      const accepted = session.getSnapshot().repository;
      const exported = session.exportBundle();
      assert.deepEqual(structuredClone((await importLocalGenomes({ name: 'portable.json', text: exported })).genomes), review.genomes);
      const broken = join(directory, 'broken.fna.gz'); await writeFile(broken, gzipSync(sequence).subarray(0, 12));
      await session.prepare(gff, broken);
      assert.match(session.getSnapshot().error!, /gzip/);
      assert.equal(session.getSnapshot().review, null);
      assert.strictEqual(session.getSnapshot().repository, accepted);
      assert.equal(session.getSnapshot().localCount, 1);
      assert.equal(session.exportBundle(), exported);
    } finally { await session.close(); }
  });
  it('cancels paired loading promptly and never replaces a newer review with an abandoned pair', async () => {
    const { source } = await fixture();
    const cancelled = new AbortController(); cancelled.abort();
    await assert.rejects(loadTerminalGenomePair(source, source, cancelled.signal), { name: 'AbortError' });
    const pending = deferred<GenomeImportResult>(), imported = await parsed();
    let pairSignal: AbortSignal | undefined;
    const session = new TerminalGenomeSession(null, [], async () => imported, async (annotationPath, sequencePath, signal) => {
      assert.equal(annotationPath, 'annotations.gff3'); assert.equal(sequencePath, 'sequence.fna');
      pairSignal = signal; return pending.promise;
    });
    try {
      const abandoned = session.prepare('annotations.gff3', 'sequence.fna');
      session.cancel(); assert.equal(pairSignal?.aborted, true);
      await session.prepare('new.gb');
      const review = session.getSnapshot().review;
      pending.resolve(await importLocalGenomes({ name: 'abandoned.fa', text: '>old\nCCCCCCCC\n' }));
      await abandoned;
      assert.strictEqual(session.getSnapshot().review, review);
      assert.equal(session.getSnapshot().localCount, 0);
    } finally { await session.close(); }
  });
  it('requires an explicit collision decision and never replaces a catalog or earlier private record', async () => {
    const imported = await parsed();
    const catalog = { ...imported.genomes[0].phage, id: 1, localGenome: undefined };
    let writes = 0;
    const base = { listPhages: async () => [catalog], close: async () => {},
      setPreference: async () => { writes++; }, getSequenceWindow: async () => 'CATALOG' } as unknown as PhageRepository;
    const session = new TerminalGenomeSession(base, [], async () => imported);
    await session.prepare('source');
    let installs = 0;
    assert.equal(await session.accept(false, () => { installs++; }), false);
    assert.match(session.getSnapshot().error!, /Explicitly allow/);
    assert.equal(installs, 0);
    assert.equal(session.getSnapshot().localCount, 0);
    assert(session.getSnapshot().review);
    assert.equal(await session.accept(true, () => { installs++; }), true);
    assert.equal((await session.getSnapshot().repository.listPhages()).length, 2);
    assert.equal(await session.getSnapshot().repository.getSequenceWindow(1, 0, 7), 'CATALOG');
    assert.equal(writes, 0);
    await session.prepare('again');
    await session.accept(true, () => { installs++; });
    assert.equal(session.getSnapshot().localCount, 1, 'reimport is content-deduplicated');
    assert.equal(catalog.name, imported.genomes[0].phage.name);
  });
  it('rechecks the live catalog on acceptance and keeps review after a catalog read failure', async () => {
    const imported = await parsed();
    let fail = true;
    const base = { listPhages: async () => { if (fail) throw new Error('catalog unavailable'); return []; }, close: async () => {} } as unknown as PhageRepository;
    const session = new TerminalGenomeSession(base, [], async () => imported);
    await session.prepare('source');
    assert.equal(await session.accept(false, () => assert.fail('must not install')), false);
    assert.match(session.getSnapshot().error!, /catalog unavailable/);
    fail = false;
    assert.equal(await session.accept(false, () => {}), true);
  });
  it('cancels late parsing without publishing its data over a newer review', async () => {
    const pending = deferred<GenomeImportResult>(), imported = await parsed();
    let requests = 0;
    const session = new TerminalGenomeSession(null, [], async () => ++requests === 1 ? pending.promise : imported);
    const old = session.prepare('old');
    session.cancel();
    await session.prepare('new');
    const review = session.getSnapshot().review;
    pending.resolve(await importLocalGenomes({ name: 'old.fa', text: '>old\nCCCCCCCC' }));
    await old;
    assert.strictEqual(session.getSnapshot().review, review);
    assert.equal(session.getSnapshot().localCount, 0);
  });
  it('cancels acceptance during a catalog read with no host or repository mutation', async () => {
    const pending = deferred<Awaited<ReturnType<PhageRepository['listPhages']>>>();
    const base = { listPhages: () => pending.promise, close: async () => {} } as unknown as PhageRepository;
    const session = new TerminalGenomeSession(base, [], parsed);
    await session.prepare('source');
    const repo = session.getSnapshot().repository;
    const adding = session.accept(false, () => assert.fail('cancelled install'));
    session.cancel(); pending.resolve([]);
    assert.equal(await adding, false);
    assert.strictEqual(session.getSnapshot().repository, repo);
    assert.equal(session.getSnapshot().localCount, 0);
    assert(session.getSnapshot().review);
  });
  it('returns promptly from an already-aborted native worker request and isolates concurrent calls', async () => {
    const { source } = await fixture();
    const aborted = new AbortController(); aborted.abort();
    await assert.rejects(loadTerminalGenomeFile(source, aborted.signal), { name: 'AbortError' });
    const cancelled = new AbortController();
    const old = loadTerminalGenomeFile(source, cancelled.signal);
    const current = loadTerminalGenomeFile(source, new AbortController().signal);
    cancelled.abort();
    await assert.rejects(old, { name: 'AbortError' });
    assert.equal((await current).genomes[0].original.text, genbank);
  });
  it('writes source-and-view bundles exclusively and reparses the exact reverse-frame residue view', async () => {
    const { directory } = await fixture();
    const imported = await parsed(), genome = imported.genomes[0];
    const view = { contentId: genome.phage.localGenome!.contentId, viewMode: 'aa' as const, readingFrame: -2 as const,
      scrollPosition: 3, geneId: genome.phage.genes[0].id };
    const session = new TerminalGenomeSession(null, imported.genomes);
    const target = join(directory, 'saved.json');
    assert.equal(await session.save(target, view), true);
    const content = await readFile(target, 'utf8');
    const replay = await importLocalGenomes({ name: 'saved.json', text: content });
    assert.deepEqual(replay.genomes, imported.genomes);
    assert.deepEqual(replay.view, view);
    if (process.platform !== 'win32') assert.equal((await stat(target)).mode & 0o777, 0o600);
    assert.equal(await session.save(target, view), false);
    assert.equal(await readFile(target, 'utf8'), content);
    const reopened = new TerminalGenomeSession(null);
    await reopened.prepare(target);
    let installed: TerminalGenomeAccepted | undefined;
    assert.equal(await reopened.accept(false, value => { installed = value; }), true);
    assert.deepEqual(installed!.view, view);
    assert.equal(installed!.selectedGeneId, view.geneId);
    const link = join(directory, 'existing-link.json');
    await symlink(target, link);
    assert.equal(await session.save(link, view), false);
    assert.equal(await readFile(target, 'utf8'), content);
  });
  it('validates residue coordinates before installing or creating an export', async () => {
    const { directory } = await fixture();
    const imported = await parsed(), genome = imported.genomes[0];
    const view = { contentId: genome.phage.localGenome!.contentId, viewMode: 'aa' as const, readingFrame: 0 as const, scrollPosition: 6 };
    const session = new TerminalGenomeSession(null, [], async () => ({ ...imported, view }));
    await session.prepare('bad view');
    assert.equal(await session.accept(false, () => assert.fail('invalid view')), false);
    assert.match(session.getSnapshot().error!, /outside/);
    const loaded = new TerminalGenomeSession(null, imported.genomes);
    assert.equal(await loaded.save(join(directory, 'invalid.json'), view), false);
    await assert.rejects(stat(join(directory, 'invalid.json')), { code: 'ENOENT' });
  });
  it('sanitizes display copies without changing original source, annotation or bundle identity', async () => {
    const imported = await importLocalGenomes({ name: 'safe.fa', text: '>escape\u001b[31m-name\nACGTACGT' });
    const session = new TerminalGenomeSession(null, imported.genomes);
    const display = await session.getSnapshot().repository.listPhages();
    assert.equal(display[0].name.includes('\u001b'), false);
    const exported = await importLocalGenomes({ name: 'bundle.json', text: session.exportBundle() });
    assert.deepEqual(exported.genomes, imported.genomes);
    assert.equal(terminalGenomeLabel('a\u001b[31mb\u0000c'), 'ab�c');
  });
  it('refuses invalid files, invalid UTF-8, oversized inputs and filesystem pipes/devices', async () => {
    const { directory } = await fixture();
    await assert.rejects(readTerminalGenomeFile(directory), /regular file/);
    await assert.rejects(readTerminalGenomeFile(join(directory, 'missing')), { code: 'ENOENT' });
    await assert.rejects(readTerminalGenomeFile('bad\u0000path'), /control/);
    const bad = join(directory, 'bad.fa');
    await writeFile(bad, Buffer.from([255, 254]));
    await assert.rejects(readTerminalGenomeFile(bad), /encoded data/);
    const large = join(directory, 'large.fa');
    await writeFile(large, Buffer.alloc(GENOME_IMPORT_LIMITS.bytes + 1, 65));
    await assert.rejects(readTerminalGenomeFile(large), /10 MiB/);
    if (process.platform !== 'win32') {
      await assert.rejects(readTerminalGenomeFile('/dev/null'), /regular file/);
      const { spawnSync } = await import('node:child_process');
      const fifo = join(directory, 'input-pipe');
      const made = spawnSync('mkfifo', [fifo]);
      assert.equal(made.status, 0, 'fixture pipe creation');
      await assert.rejects(readTerminalGenomeFile(fifo), /regular file/);
    }
    const session = new TerminalGenomeSession(null, [], parsed);
    await session.prepare('valid');
    const count = session.getSnapshot().localCount;
    // A failed source has no stale review attached to its filename.
    const failed = new TerminalGenomeSession(null);
    await failed.prepare(bad);
    assert.equal(failed.getSnapshot().review, null);
    assert.equal(failed.getSnapshot().localCount, count);
    await mkdir(join(directory, 'untouched'));
  });
  it('keeps the old repository if the host refuses installation and closes only its owned base once', async () => {
    let closed = 0;
    const base = { listPhages: async () => [], close: async () => { closed++; } } as unknown as PhageRepository;
    const session = new TerminalGenomeSession(base, [], parsed);
    await session.prepare('source');
    const previous = session.getSnapshot().repository;
    assert.equal(await session.accept(false, () => { throw new Error('host refused'); }), false);
    assert.strictEqual(session.getSnapshot().repository, previous);
    assert.equal(session.getSnapshot().localCount, 0);
    assert.equal(closed, 0);
    await session.close(); await session.close();
    assert.equal(closed, 1);
    await assert.rejects(session.prepare('source'), /closed/);
  });
  it('merges multiple sources and exports the entire accepted set, not just the latest import', async () => {
    const first = await parsed(), second = await importLocalGenomes({ name: 'other.fa', text: '>other\nGATTACAGATTACA' });
    const session = new TerminalGenomeSession(null, first.genomes, async () => second);
    await session.prepare('other');
    assert.equal(await session.accept(false, () => {}), true);
    const replay = await importLocalGenomes({ name: 'all.json', text: session.exportBundle() });
    assert.deepEqual(replay.genomes, [...first.genomes, ...second.genomes]);
    assert.equal(session.getSnapshot().localBases, 32); // 18 + two seven-base GATTACA units
    assert.equal(JSON.parse(session.exportBundle()).inputs.length, 2);
    const original = JSON.stringify(first);
    exportLocalGenomeBundle(first.genomes);
    assert.equal(JSON.stringify(first), original);
  });
});
