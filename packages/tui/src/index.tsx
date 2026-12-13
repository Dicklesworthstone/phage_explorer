#!/usr/bin/env bun

// Keep the launcher free of UI, catalog and analysis initialization. In particular,
// JSX here would inject an eager react/jsx-runtime import even with lazy React below.
import type { LocalGenome } from '@phage-explorer/core';
import { parseArgs, stripVTControlCharacters } from 'node:util';
import { lstat, stat } from 'node:fs/promises';
import path from 'path';
import { homedir } from 'os';
import { version } from '../../../package.json';
import { contentVersion as buildContentVersion } from '../../web/public/phage.db.manifest.json';

const terminalLabel = (value: string): string =>
  stripVTControlCharacters(value).replace(/[\u0000-\u001f\u007f-\u009f]/g, '�');

function getDefaultDbPath(): string | null {
  // Matches install.sh (DATA_DIR="$HOME/.phage-explorer")
  // Guard against environments where os.homedir() throws (e.g., HOME unset).
  try {
    return path.join(homedir(), '.phage-explorer', 'phage.db');
  } catch {
    return null;
  }
}

function getCandidateDbPaths(): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();

  const add = (candidate: string | null | undefined) => {
    if (!candidate) return;
    const resolved = path.resolve(candidate);
    if (seen.has(resolved)) return;
    seen.add(resolved);
    candidates.push(resolved);
  };

  // Development default: the COMMITTED database.
  //
  // This is deliberately ahead of the repo-root `phage.db`, which used to come
  // first. The root file is a build INTERMEDIATE: `bun run build:db` writes it,
  // and `scripts/build-web-db.ts` then VACUUMs it into the path below, which is
  // the one that is tracked in git, shipped in releases, and read by the web
  // app.
  //
  // With the root file first, a developer who ran the plain `bun run build:db`
  // -- which produces no Pfam domains and no ESM2 embeddings, unlike
  // `build:db:annotated` -- would silently get a TUI missing those annotations
  // while the web app showed them. Two people would see different data for the
  // same phage with no way to tell.
  //
  // `PHAGE_EXPLORER_DB_PATH` above still overrides this for anyone deliberately
  // iterating on the pipeline, and the intermediate is reported below rather
  // than ignored in silence.
  add(path.join(process.cwd(), 'packages', 'web', 'public', 'phage.db'));

  // Build intermediate, kept as a fallback so a fresh `build:db` in a tree
  // without the committed database still works.
  add(path.join(process.cwd(), 'phage.db'));

  // Installer default
  add(getDefaultDbPath());

  // If compiled, the DB may live next to the executable
  if (process.execPath) {
    add(path.join(path.dirname(process.execPath), 'phage.db'));
  }

  return candidates;
}

async function resolveDbPath(): Promise<string | null> {
  const variable = process.env.PHAGE_EXPLORER_DB_PATH ? 'PHAGE_EXPLORER_DB_PATH' : 'PHAGE_DB_PATH';
  const configured = process.env[variable];
  if (configured) {
    const selected = path.resolve(configured);
    try {
      if (!(await stat(selected)).isFile()) throw new Error('Expected a regular SQLite file.');
    } catch (cause) {
      throw new Error(`Cannot use catalog selected by ${variable} at ${selected}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
    return selected;
  }
  for (const candidate of getCandidateDbPaths()) {
    if (await Bun.file(candidate).exists()) return candidate;
  }
  return null;
}

/**
 * Warn when a stale build intermediate is being shadowed.
 *
 * If both databases exist and differ, the developer is looking at the committed
 * one while a locally built `phage.db` sits in the repo root. That is the right
 * default, but silently preferring one of two databases is how the original
 * confusion arose, so say which one is in use.
 *
 * Compares size only. Hashing 10 MB on every start to produce a warning would
 * cost more than the warning is worth, and a size difference is enough to catch
 * the case that matters: an unannotated build:db output is materially smaller
 * than the annotated one.
 */
async function warnIfShadowedDatabase(inUse: string): Promise<void> {
  const intermediate = path.resolve(path.join(process.cwd(), 'phage.db'));
  if (inUse !== path.resolve('packages', 'web', 'public', 'phage.db')) return;

  const other = Bun.file(intermediate);
  if (!(await other.exists())) return;

  const [usedSize, otherSize] = [Bun.file(inUse).size, other.size];
  if (usedSize === otherSize) return;

  console.error(
    `Note: using ${inUse} (${usedSize} bytes).\n` +
      `      A different ${intermediate} (${otherSize} bytes) is also present and is\n` +
      `      being ignored. That file is a build intermediate; the one in use is the\n` +
      `      committed database the web app reads. Set PHAGE_EXPLORER_DB_PATH to\n` +
      `      override.`
  );
}

export async function main(args: readonly string[] = process.argv.slice(2)): Promise<void> {
  if (args[0] === '--version' || args[0] === '-V') {
    process.stdout.write(`phage-explorer ${version}\n`);
    return;
  }
  if (args[0] === '--catalog-info') {
    if (args.length !== 1) throw new Error('--catalog-info takes no additional arguments.');
    const dbPath = await resolveDbPath();
    if (!dbPath) throw new Error('No catalog found. Install the database or set PHAGE_EXPLORER_DB_PATH.');
    const { Database } = await import('bun:sqlite');
    const { computeDatabaseContentDigest } = await import('../../../scripts/build-web-db');
    const db = new Database(dbPath, { readonly: true });
    try {
      // Counts and identity must describe the same snapshot, including committed WAL pages.
      const info = db.transaction(() => {
        const contentVersion = computeDatabaseContentDigest(db);
        const tables = new Set(db.query<{ name: string }, []>(
          "SELECT name FROM sqlite_master WHERE type = 'table'"
        ).all().map(row => row.name));
        // Only fixed table names from this list enter SQL. Missing tables on
        // older installations are distinct from present tables with zero rows.
        const annotationRows = Object.fromEntries([
          'protein_domains', 'codon_adaptation', 'host_trna_pools', 'models',
          'fold_embeddings', 'fold_embedding_coords', 'defense_systems', 'amg_annotations',
        ].map(table => [table, tables.has(table)
          ? db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM "${table}"`).get()!.n
          : null]));
        return {
          path: dbPath, contentVersion, buildContentVersion,
          matchesBuildCatalog: contentVersion === buildContentVersion,
          phages: db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM phages').get()!.n,
          genes: db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM genes').get()!.n,
          annotationRows,
        };
      })();
      process.stdout.write(JSON.stringify(info) + '\n');
    } finally { db.close(); }
    return;
  }
  // Headless scientific workflows must not require a catalog or initialize Ink.
  if (args[0] === 'collection') {
    const { runCollectionCommand } = await import('./commands/research-collection');
    await runCollectionCommand(args.slice(1), text => { process.stdout.write(text); });
    return;
  }
  if (args[0] === 'comparison') {
    const { runGenomeComparisonProcess } = await import('./commands/genome-comparison');
    await runGenomeComparisonProcess(args.slice(1));
    return;
  }
  if (args[0] === 'epistasis') {
    const { runEpistasisProcess } = await import('./commands/epistasis');
    await runEpistasisProcess(args.slice(1));
    return;
  }
  if (args[0] === 'environment') {
    const { runEnvironmentalProcess } = await import('./commands/environmental');
    await runEnvironmentalProcess(args.slice(1));
    return;
  }
  if (args[0] === 'phylogeny') {
    const { phylogenyMain } = await import('../../../scripts/phylogeny');
    process.exitCode = await phylogenyMain(args.slice(1), text => { process.stdout.write(text); }, text => { process.stderr.write(text); }, 'phage-explorer phylogeny');
    return;
  }
  if (args[0] === 'host-range') {
    if (args[1] === 'eop') {
      const { runHostRangePlaqueProcess } = await import('./commands/host-range-plaque');
      await runHostRangePlaqueProcess(args.slice(2));
      return;
    }
    const { hostRangeMain } = await import('../../../scripts/host-range');
    process.exitCode = await hostRangeMain(args.slice(1), text => { process.stdout.write(text); }, text => { process.stderr.write(text); }, 'phage-explorer host-range');
    return;
  }
  if (args[0] === 'host-metabolism') {
    const { runHostMetabolismProcess } = await import('./commands/host-metabolism');
    await runHostMetabolismProcess(args.slice(1));
    return;
  }
  if (args[0] === 'protein-alignment') {
    const { runProteinAlignmentProcess } = await import('./commands/protein-alignment');
    await runProteinAlignmentProcess(args.slice(1));
    return;
  }
  if (args[0] === 'protein-structure') {
    const { runProteinStructureProcess } = await import('./commands/protein-structure');
    await runProteinStructureProcess(args.slice(1));
    return;
  }
  if (args[0] === 'protein-interaction') {
    const { runProteinInteractionProcess } = await import('./commands/protein-interaction');
    await runProteinInteractionProcess(args.slice(1));
    return;
  }
  if (args[0] === 'binding') {
    const { runBindingProcess } = await import('./commands/binding');
    await runBindingProcess(args.slice(1));
    return;
  }
  if (args[0] === 'adsorption') {
    const { runAdsorptionProcess } = await import('./commands/adsorption');
    await runAdsorptionProcess(args.slice(1));
    return;
  }
  if (args[0] === 'ancestral') {
    const { runAncestralProcess } = await import('./commands/ancestral');
    await runAncestralProcess(args.slice(1));
    return;
  }
  if (args[0] === 'mosaic') {
    const { runMosaicProcess } = await import('./commands/mosaic');
    await runMosaicProcess(args.slice(1));
    return;
  }
  if (args[0] === 'alignment-compatibility') {
    const { runCompatibilityProcess } = await import('./commands/alignment-compatibility');
    await runCompatibilityProcess(args.slice(1));
    return;
  }
  if (args[0] === 'alignment-diversity') {
    const { runAlignmentDiversityProcess } = await import('./commands/alignment-diversity');
    await runAlignmentDiversityProcess(args.slice(1));
    return;
  }
  if (args[0] === 'population-differentiation') {
    const { runPopulationDifferentiationProcess } = await import('./commands/population-differentiation');
    await runPopulationDifferentiationProcess(args.slice(1));
    return;
  }
  if (args[0] === 'codon-selection') {
    const { runCodonSelectionProcess } = await import('./commands/codon-selection');
    await runCodonSelectionProcess(args.slice(1));
    return;
  }
  if (args[0] === 'cds-consequences') {
    const { runCdsConsequencesProcess } = await import('./commands/cds-consequences');
    await runCdsConsequencesProcess(args.slice(1));
    return;
  }
  if (args[0] === 'growth') {
    const { runGrowthProcess } = await import('./commands/growth');
    await runGrowthProcess(args.slice(1));
    return;
  }
  if (args[0] === 'pfu-growth') {
    const { runPfuGrowthProcess } = await import('./commands/pfu-growth');
    await runPfuGrowthProcess(args.slice(1));
    return;
  }
  if (args[0] === 'plaque-growth') {
    const { runPlaqueGrowthProcess } = await import('./commands/plaque-growth');
    await runPlaqueGrowthProcess(args.slice(1));
    return;
  }
  if (args[0] === 'resistance-sim') {
    const { runResistanceSimProcess } = await import('./commands/resistance-sim');
    await runResistanceSimProcess(args.slice(1));
    return;
  }
  if (args[0] === 'genome-cds') {
    const { runGenomeCdsProcess } = await import('./commands/genome-cds');
    await runGenomeCdsProcess(args.slice(1));
    return;
  }
  if (args[0] === 'spacer') {
    const { runSpacerProcess } = await import('./commands/spacer-reference');
    await runSpacerProcess(args.slice(1));
    return;
  }
  if (args[0] === 'abundance') {
    if (args[1] === 'view') {
      const { launchAbundanceView } = await import('./components/AbundanceView');
      await launchAbundanceView(args.slice(2));
    } else {
      const { runAbundanceProcess } = await import('./commands/abundance');
      await runAbundanceProcess(args.slice(1));
    }
    return;
  }
  // These are the SAME command implementations as the source-checkout scripts;
  // no child `bun` executable, source path lookup, shell or second parser is used.
  if (args[0] === 'pangenome') {
    const { pangenomeMain } = await import('../../../scripts/pangenome');
    process.exitCode = await pangenomeMain(args.slice(1), text => { process.stdout.write(text); }, text => { process.stderr.write(text); }, 'phage-explorer pangenome');
    return;
  }
  if (args[0] === 'codon-reference') {
    const { codonReferenceMain } = await import('../../../scripts/codon-reference');
    process.exitCode = await codonReferenceMain(args.slice(1), text => { process.stdout.write(text); }, text => { process.stderr.write(text); }, 'phage-explorer codon-reference');
    return;
  }
  if (args[0] === 'workflow') {
    const { runResearchWorkflowCli } = await import('../../../scripts/research-workflow');
    await runResearchWorkflowCli(args.slice(1), 'phage-explorer workflow');
    return;
  }
  const { values } = parseArgs({ args: [...args], strict: true, allowPositionals: false, options: {
    import: { type: 'string' },
    'import-gff3': { type: 'string' },
    'import-fasta': { type: 'string' },
    'allow-accession-collisions': { type: 'boolean', default: false },
    'no-catalog': { type: 'boolean', default: false },
    'export-bundle': { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) {
    process.stdout.write('Phage Explorer\n\n' +
      'Usage: phage-explorer [--import FILE] [--no-catalog]\n' +
      '                      [--import-gff3 ANNOTATIONS --import-fasta GENOMIC_FASTA]\n' +
      '                      [--allow-accession-collisions] [--export-bundle NEW_FILE]\n\n' +
      'phage-explorer --version prints the release version without opening a catalog.\n' +
      'phage-explorer --catalog-info prints the selected SQLite path, logical content version and counts as JSON.\n' +
      'PHAGE_EXPLORER_DB_PATH selects an exact catalog file. --no-catalog bypasses catalog selection.\n\n' +
      'Import DNA FASTA, GenBank, embedded-FASTA GFF3, a paired GFF3 source or a version 1 local genome bundle, plain or gzip-compressed.\n' +
      'Use --import-gff3 and --import-fasta together for separate files, instead of --import.\n' +
      'Sequence IDs must match; GFF3 must not also embed FASTA. Both named originals are retained.\n' +
      'Compressed and expanded inputs each have a 10 MiB limit; damaged gzip members are rejected.\n' +
      'For paired files, combined decoded inputs and the saved paired source must also fit within 10 MiB.\n' +
      'Local records stay in session memory; the curated database is read-only during import.\n' +
      '--no-catalog opens a private workspace, even without a startup --import file.\n' +
      'Open Ctrl+P and choose Local genomes to import, restore or export without restarting.\n' +
      'Conflicting startup accessions require an\n' +
      'explicit --allow-accession-collisions decision; existing records are never replaced.\n' +
      '--export-bundle saves the complete original inputs and selected local view on exit.\n' +
      'The destination must not exist. Input/view bundles are separate from command recordings.\n\n' +
      'Database-free research commands (also work without an installed Bun or source checkout in a compiled build):\n' +
      '  phage-explorer collection list|extract|pack|kinds ...\n' +
      '  phage-explorer comparison inspect|run|regions|replay ...\n' +
      '  phage-explorer genome-cds inspect|prepare|export|replay ...\n' +
      '  phage-explorer alignment-compatibility prepare|inspect|analyze|replay ...\n' +
      '  phage-explorer alignment-diversity prepare|inspect|analyze|replay ...\n' +
      '  phage-explorer population-differentiation prepare|inspect|analyze|replay ...\n' +
      '  phage-explorer pangenome inspect|inspect-annotations|build|annotate|verify|export ...\n' +
      '  phage-explorer codon-reference inspect|analyze|analyze-pairs|analyze-trna|verify ...\n' +
      '  phage-explorer host-range inspect|analyze|replay ...\n' +
      '  phage-explorer host-range eop inspect|analyze|replay INPUT ...\n' +
      '  phage-explorer protein-alignment inspect|analyze|replay ...\n' +
      '  phage-explorer binding template|inspect|fit|replay ...\n' +
      '  phage-explorer adsorption template|inspect|fit|replay ...\n' +
      '  phage-explorer protein-structure prepare|prepare-comparison|inspect|analyze|compare|replay ...\n' +      '  phage-explorer protein-interaction inspect|analyze|replay ...\n' +      '  phage-explorer ancestral prepare|inspect|analyze|replay ...\n' +
      '  phage-explorer ancestral fit-branches|fit-rooted|reconstruct-fitted ...\n' +      '  phage-explorer mosaic prepare|inspect|analyze|replay ...\n' +      '  phage-explorer codon-selection prepare|inspect|analyze|replay ...\n' +      '  phage-explorer cds-consequences prepare|inspect|analyze|replay ...\n' +
      '  phage-explorer growth inspect|fit|profile|replay ...\n' +      '  phage-explorer pfu-growth inspect|fit|replay ...\n' +      '  phage-explorer plaque-growth inspect|fit|replay ...\n' +      '  phage-explorer resistance-sim run|replay ...\n' +      '  phage-explorer spacer inspect|analyze|replay ...\n' +
      '  phage-explorer epistasis inspect|analyze|replay ...\n' +
      '  phage-explorer environment inspect|analyze|replay|from-abundance ...\n' +
      '  phage-explorer phylogeny inspect|infer|replay|export ...\n' +
      '  phage-explorer workflow inspect|replay ...\n' +
      'Use phage-explorer COMMAND --help for options. Workflow replay executes only supported recorded actions.\n\n' +
      'Local community analysis: phage-explorer abundance view|inspect|analyze|replay FILE\n' +
      'See phage-explorer abundance --help for metadata, parameters, stdin and exports.\n' +
      'Host-model scenarios: phage-explorer host-metabolism reference|inspect|analyze|knockout|interactions|replay INPUT\n' +
      'See phage-explorer host-metabolism --help for published references and offline replay.\n');
    return;
  }
  const annotationPath = values['import-gff3'], sequencePath = values['import-fasta'];
  if ((annotationPath !== undefined) !== (sequencePath !== undefined)) {
    throw new Error('--import-gff3 and --import-fasta must be supplied together.');
  }
  if (values.import !== undefined && annotationPath !== undefined) {
    throw new Error('Choose --import FILE or a separate --import-gff3/--import-fasta pair, not both.');
  }
  if ([values.import, annotationPath, sequencePath].some(value => value !== undefined && !value.trim())) {
    throw new Error('Genome import file paths must not be empty.');
  }
  if (values.import === undefined && annotationPath === undefined && values['allow-accession-collisions']) {
    throw new Error('--allow-accession-collisions requires --import FILE or a --import-gff3/--import-fasta pair; in-app imports have their own explicit decision.');
  }
  const exportPath = values['export-bundle'] ? path.resolve(values['export-bundle']) : undefined;
  if (exportPath) {
    const existing = await lstat(exportPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (existing) throw new Error(`Export destination already exists; refusing to overwrite ${exportPath}`);
  }
  const { TerminalGenomeSession, loadTerminalGenomeFile, loadTerminalGenomePair } = await import('./local-genome-session');
  const { mergeLocalGenomes } = await import('@phage-explorer/db-runtime/local-genomes');
  const { usePhageStore } = await import('@phage-explorer/state');
  const imported = values.import
    ? await loadTerminalGenomeFile(path.resolve(values.import), new AbortController().signal)
    : annotationPath !== undefined
      ? await loadTerminalGenomePair(path.resolve(annotationPath), path.resolve(sequencePath!), new AbortController().signal)
      : null;
  const dbPath = values['no-catalog'] ? null : await resolveDbPath();
  if (dbPath) await warnIfShadowedDatabase(dbPath);
  if (!dbPath && !imported && !values['no-catalog']) {
    const candidates = getCandidateDbPaths();
    console.error('Phage Explorer database not found.');
    console.error('Tried the following paths:');
    for (const candidate of candidates) {
      console.error(`  - ${candidate}`);
    }
    console.error('');
    console.error('Fix options:');
    console.error('  - If you installed via install.sh: re-run with `--with-database` to download it.');
    console.error(`  - Or place a database file at: ${getDefaultDbPath()}`);
    console.error('  - If working from source: run `bun run build:db` from the repo root.');
    console.error('  - Or set PHAGE_EXPLORER_DB_PATH to point to your `phage.db`.');
    process.exit(1);
  }

  // Create repository
  const base = dbPath ? new (await import('@phage-explorer/db-runtime')).BunSqliteRepository(dbPath, { readonly: imported !== null }) : null;
  let localGenomes: LocalGenome[] = [];
  try {
    if (imported) {
      localGenomes = mergeLocalGenomes([], imported, await base?.listPhages() ?? [], values['allow-accession-collisions']);
      for (const genome of localGenomes) for (const warning of genome.warnings) {
        process.stderr.write(`${terminalLabel(genome.phage.accession)}: ${terminalLabel(warning)}\n`);
      }
    }
  } catch (error) {
    await base?.close();
    throw error;
  }
  const session = new TerminalGenomeSession(base, localGenomes);
  try {
    const { default: React } = await import('react');
    const { render } = await import('ink');
    const { LocalGenomeApp, currentTerminalGenomeView, installTerminalGenomes } = await import('./components/LocalGenomeApp');
    const { TerminalSizeGate } = await import('./components/terminal-size');
    const repository = session.getSnapshot().repository;
    const list = await repository.listPhages();
    usePhageStore.getState().setPhages(list);
    if (imported) {
      const selected = localGenomes.find(genome => genome.phage.localGenome?.contentId === imported.view?.contentId) ?? localGenomes[0];
      const view = imported.view ?? { contentId: selected.phage.localGenome!.contentId,
        viewMode: 'dna' as const, readingFrame: 0 as const, scrollPosition: 0 };
      session.exportBundle(view); // validate the exact view before changing the store
      const displayed = await repository.getPhageById(selected.phage.id);
      if (!displayed) throw new Error('The imported selection is unavailable.');
      installTerminalGenomes({ repository, phages: list, selected: displayed, view });
    }

    // The manager temporarily owns the screen and input; App remounts with the
    // accepted repository so no old analysis cache can leak into a new session.
    const { waitUntilExit } = render(
      React.createElement(TerminalSizeGate, null,
        React.createElement(LocalGenomeApp, { session, catalogPath: dbPath, initiallyOpen: list.length === 0 })),
      { exitOnCtrlC: true, patchConsole: false }
    );
    await waitUntilExit();
    if (exportPath) {
      // This includes records added IN the running app, not just startup input.
      if (!await session.save(exportPath, currentTerminalGenomeView())) {
        throw new Error(session.getSnapshot().error ?? 'Local genome bundle was not saved.');
      }
      process.stderr.write(`Saved local genome bundle: ${terminalLabel(exportPath)}\n`);
    }
  } finally {
    await session.close();
  }
}

if (import.meta.main) main().catch(err => {
  console.error('Phage Explorer:', terminalLabel(err instanceof Error ? err.message : String(err)));
  process.exit(1);
});
