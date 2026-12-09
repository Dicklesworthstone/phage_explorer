import { test, expect, type Page, type Locator } from '@playwright/test';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { parseAnalysisRecord } from '../../core/src/analysis-result';
import { parseCommandTape, serializeCommandTape } from '../../core/src/command-session';
import { importLocalGenomes } from '../../core/src/genome-import';
import type { PhageFull } from '../../core/src/types';
import { expectExplorerIdentity, setupTestHarness } from './e2e-harness';

const GENBANK = `LOCUS       PRIVATE1                  24 bp    DNA     circular
DEFINITION  Private α genome.
ACCESSION   PRIVATE1
VERSION     PRIVATE1.1
FEATURES             Location/Qualifiers
     CDS             complement(join(1..6,19..24))
                     /gene="reverse_join"
                     /product="tail fiber protein"
                     /translation="MKLP"
     CDS             7..18
                     /gene="forward"
ORIGIN
        1 atgaaacccgggtttaaaccctag
//
`;

async function palette(page: Page, title: string) {
  await page.keyboard.press('Control+k');
  const overlay = page.getByTestId('overlay-commandPalette');
  await overlay.getByRole('combobox').fill(title);
  await overlay.getByRole('option').filter({ hasText: title }).first().click();
}
async function importPanel(page: Page) {
  await palette(page, 'Local genomes: import or export');
  const overlay = page.getByTestId('overlay-genomeImport');
  await expect(overlay).toBeVisible();
  return overlay;
}
async function downloadText(page: Page, action: () => Promise<void>): Promise<string> {
  const downloading = page.waitForEvent('download');
  await action();
  const stream = await (await downloading).createReadStream();
  if (!stream) throw new Error('No downloaded content');
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}
async function parseInput(overlay: Locator, content: string) {
  await overlay.getByRole('textbox', { name: 'Paste genome data' }).fill(content);
  await overlay.getByRole('button', { name: 'Parse records', exact: true }).click();
  await expect(overlay.getByRole('button', { name: 'Add records to explorer' })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('phage-explorer-main-prefs', JSON.stringify({ experienceLevel: 'power' }));
    // Exercise the browser download fallback, not an OS picker inaccessible to automation.
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true });
    Object.defineProperty(window, 'showOpenFilePicker', { value: undefined, configurable: true });
  });
});

test.describe('private research without a catalog', () => {
  test.use({ serviceWorkers: 'block' });

  test('opens saved local research after catalog startup failure and verifies it without catalog data', async ({ page }, info) => {
    test.setTimeout(120000);
    const { pageErrors, finalize } = setupTestHarness(page, info);
    const requests: string[] = [];
    let catalogRequests = 0;
    page.on('request', request => requests.push(request.url() + ' ' + (request.postData() ?? '')));
    await page.route(url => /\/phage\.db(?:\.gz|\.manifest\.json)?$/.test(url.pathname) || url.pathname.startsWith('/phage-data/'),
      async route => { catalogRequests++; await route.fulfill({ status: 503, body: 'Catalog deliberately unavailable' }); });
    const savedPanel = (overlay: Locator, label: string) => overlay.locator('details[aria-label="' + label + '"]');
    const openAfterFailure = async () => {
      await expect(page.getByRole('heading', { name: 'Database load failed', exact: true })).toBeVisible();
      await expect(page.getByTestId('database-startup')).toHaveCount(1);
      await page.getByTestId('database-startup').getByRole('button', { name: 'Open local genomes', exact: true }).click();
      await expect(page.getByTestId('database-startup')).toHaveCount(0);
      const overlay = page.getByTestId('overlay-genomeImport');
      await expect(overlay).toBeVisible();
      return overlay;
    };
    try {
      await page.goto('/?model=0');
      let overlay = await openAfterFailure();
      await parseInput(overlay, GENBANK);
      await overlay.getByRole('button', { name: 'Add records to explorer', exact: true }).click();
      await expect(page.getByTestId('phage-list-item-selected')).toContainText('Private α genome.');
      await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(1);
      await expect(page.getByRole('figure', { name: 'Gene map visualization for Private α genome.' })).toBeVisible();

      overlay = await importPanel(page);
      let savedGenomes = savedPanel(overlay, 'Saved local genome workspaces');
      await savedGenomes.locator('summary').click();
      await savedGenomes.getByLabel('Snapshot name', { exact: true }).fill('Catalog-independent private genome');
      await savedGenomes.getByRole('button', { name: 'Save snapshot locally', exact: true }).click();
      await expect(savedGenomes.getByRole('status')).toContainText('Saved an immutable local snapshot');
      await expect(savedGenomes.getByLabel('Saved snapshot', { exact: true })).not.toHaveValue('');
      const genomeSnapshot = await savedGenomes.getByLabel('Saved snapshot', { exact: true }).inputValue();

      const workflow = page.getByRole('region', { name: 'Saved research workflows', exact: true });
      await workflow.getByLabel('Workflow name', { exact: true }).fill('Catalog-independent comparison');
      await workflow.getByRole('button', { name: 'Start workflow recording', exact: true }).click();
      const contentId = await workflow.getByLabel('Workflow genome', { exact: true }).inputValue();
      expect(contentId).toMatch(/^[a-f0-9]{64}$/);
      await workflow.getByLabel('Workflow comparison genome B', { exact: true }).selectOption(contentId);
      await workflow.getByRole('button', { name: 'Run and record complete comparison', exact: true }).click();
      await expect(workflow.getByTestId('workflow-status')).toContainText('1 recorded commands');
      await expect(workflow.getByTestId('workflow-comparison-distance')).toHaveText('Exact edit distance: 0.');
      const accepted = await parseAnalysisRecord(await downloadText(page, () =>
        workflow.getByRole('button', { name: 'Export workflow analysis', exact: true }).click()));
      expect(accepted.inputs).toHaveLength(2);
      expect(accepted.inputs[0].data).toEqual(accepted.inputs[1].data);
      expect((accepted.inputs[0].data as unknown as { sequence: string; genes: unknown[] }).sequence).toBe('ATGAAACCCGGGTTTAAACCCTAG');
      expect((accepted.inputs[0].data as unknown as { genes: unknown[] }).genes).toHaveLength(2);
      await workflow.getByRole('button', { name: 'Stop workflow recording', exact: true }).click();
      await workflow.getByRole('button', { name: 'Replay and retain all results', exact: true }).click();
      await expect(workflow.getByTestId('workflow-complete-results')).toContainText('1 executions · 1 distinct analyses');
      const archive = await downloadText(page, () =>
        workflow.getByRole('button', { name: 'Export complete workflow results JSON', exact: true }).click());
      let savedWorkflow = savedPanel(workflow, 'Saved command workflows');
      await savedWorkflow.locator('summary').click();
      await savedWorkflow.getByLabel('Snapshot name', { exact: true }).fill('Catalog-independent comparison');
      await savedWorkflow.getByRole('button', { name: 'Save snapshot locally', exact: true }).click();
      await expect(savedWorkflow.getByRole('status')).toContainText('Saved an immutable local snapshot');
      await expect(savedWorkflow.getByLabel('Saved snapshot', { exact: true })).not.toHaveValue('');
      const workflowSnapshot = await savedWorkflow.getByLabel('Saved snapshot', { exact: true }).inputValue();

      // A fresh app has no local session and still cannot load a catalog. Saved
      // private inputs remain reachable through the same explicit startup action.
      await page.reload();
      overlay = await openAfterFailure();
      await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(0);
      savedGenomes = savedPanel(overlay, 'Saved local genome workspaces');
      await savedGenomes.locator('summary').click();
      await savedGenomes.getByLabel('Saved snapshot', { exact: true }).selectOption(genomeSnapshot);
      await savedGenomes.getByRole('button', { name: 'Open saved snapshot', exact: true }).click();
      await expect(overlay.getByRole('button', { name: 'Add records to explorer', exact: true })).toBeVisible();
      await overlay.getByRole('button', { name: 'Add records to explorer', exact: true }).click();
      await expect(page.getByTestId('phage-list-item-selected')).toContainText('Private α genome.');
      overlay = await importPanel(page);
      savedWorkflow = savedPanel(workflow, 'Saved command workflows');
      await savedWorkflow.locator('summary').click();
      await savedWorkflow.getByLabel('Saved snapshot', { exact: true }).selectOption(workflowSnapshot);
      await savedWorkflow.getByRole('button', { name: 'Open saved snapshot', exact: true }).click();
      await expect(savedWorkflow.getByRole('status')).toContainText('Saved workflow loaded for review');
      await expect(workflow.getByTestId('workflow-result')).toHaveCount(0);
      await workflow.getByRole('button', { name: 'Replay and retain all results', exact: true }).click();
      await expect(workflow.getByTestId('workflow-complete-results')).toContainText('1 executions · 1 distinct analyses');
      const replayed = await downloadText(page, () =>
        workflow.getByRole('button', { name: 'Export complete workflow results JSON', exact: true }).click());
      expect(replayed).toBe(archive);

      await page.keyboard.press('Escape');
      const status = page.getByRole('region', { name: 'Repository status', exact: true });
      await expect(status).toContainText('Catalog unavailable');
      const beforeRetry = catalogRequests;
      await status.getByRole('button', { name: 'Retry catalog download', exact: true }).click();
      await expect.poll(() => catalogRequests).toBeGreaterThan(beforeRetry);
      await expect(status.getByRole('button', { name: 'Retry catalog download', exact: true })).toBeEnabled();
      await expect(page.getByTestId('database-startup')).toHaveCount(0);
      await expect(page.getByTestId('phage-list-item-selected')).toContainText('Private α genome.');
      await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(1);
      expect(requests.some(request => request.includes('ATGAAACCCGGGTTTAAACCCTAG') || request.includes('Private α genome'))).toBe(false);
      expect(pageErrors).toEqual([]);
    } finally { await finalize(); }
  });

  test('opens private input during a stalled catalog request and retains it when the catalog becomes available', async ({ page }, info) => {
    const { pageErrors, finalize } = setupTestHarness(page, info);
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let catalogRequests = 0;
    await page.route(url => /\/phage\.db(?:\.gz|\.manifest\.json)?$/.test(url.pathname) || url.pathname.startsWith('/phage-data/'),
      async route => { catalogRequests++; await held; await route.continue(); });
    try {
      await page.goto('/?model=0');
      await expect.poll(() => catalogRequests).toBeGreaterThan(0);
      const startup = page.getByTestId('database-startup');
      await expect(startup).toContainText('Checking');
      await startup.getByRole('button', { name: 'Open local genomes', exact: true }).click();
      const overlay = page.getByTestId('overlay-genomeImport');
      await expect(overlay).toBeVisible();
      await parseInput(overlay, GENBANK);
      await overlay.getByRole('button', { name: 'Add records to explorer', exact: true }).click();
      await expect(page.getByTestId('phage-list-item-selected')).toContainText('Private α genome.');
      await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(1);
      await expect(startup).toHaveCount(0);
      release();
      await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(25);
      await expect(page.getByTestId('phage-list-item-selected')).toContainText('Private α genome.');
      await expect(page.getByRole('figure', { name: 'Gene map visualization for Private α genome.' })).toBeVisible();
      const fasta = await downloadText(page, () => palette(page, 'Export as FASTA'));
      expect(fasta.replace(/^>.*\n/, '').replace(/\s/g, '')).toBe('ATGAAACCCGGGTTTAAACCCTAG');
      await expect(startup).toHaveCount(0);
      expect(pageErrors).toEqual([]);
    } finally { release(); await finalize(); }
  });
});

test.describe('catalog snapshots', () => {
  test.use({ serviceWorkers: 'block' });

  test('catalog capture preserves annotations through review, export and a fresh research replay', async ({ page }, info) => {
    const { pageErrors, finalize } = setupTestHarness(page, info);
    const requests: Array<{ url: string; body: string | null }> = [];
    page.on('request', request => requests.push({ url: request.url(), body: request.postData() }));
    try {
      await page.goto('/?phage=lambda&model=0');
      await expectExplorerIdentity(page, info);
      const welcome = page.getByRole('dialog', { name: 'Welcome to Phage Explorer' });
      if (await welcome.isVisible()) await welcome.getByRole('button', { name: 'Skip', exact: true }).click();
      const originalFasta = await downloadText(page, () => palette(page, 'Export as FASTA'));
      const sequence = originalFasta.replace(/^>.*\n/, '').replace(/\s/g, '');
      const original = JSON.parse(await downloadText(page, () => palette(page, 'Export analysis JSON'))) as { phage: PhageFull };
      const genes = [...original.phage.genes].sort((a, b) => a.id - b.id);
      expect(sequence).toHaveLength(48502);
      expect(original.phage.accession).toBe('NC_001416.1');
      expect(genes).toHaveLength(174);

      let overlay = await importPanel(page);
      await overlay.getByRole('button', { name: 'Capture selected catalog genome', exact: true }).click();
      await expect(overlay.getByRole('status').filter({ hasText: 'Catalog snapshot prepared' })).toBeVisible();
      await expect(overlay).toContainText('separate session copy');
      await expect(overlay).toContainText('GenBank-only analyses require a separately supplied original GenBank record');
      await overlay.getByRole('button', { name: 'Add records to explorer', exact: true }).click();
      await expect(overlay.getByRole('alert')).toContainText('already exists');
      await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(24);
      await overlay.getByRole('checkbox', { name: /Keep different records separately/ }).check();
      await overlay.getByRole('button', { name: 'Add records to explorer', exact: true }).click();
      await expect(overlay).toBeHidden();
      await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(25);

      overlay = await importPanel(page);
      await expect(overlay.getByRole('button', { name: 'Capture selected catalog genome', exact: true })).toBeDisabled();
      const bundleText = await downloadText(page, () => overlay.getByRole('button', { name: 'Export local genome bundle', exact: true }).click());
      const bundle = JSON.parse(bundleText);
      const imported = await importLocalGenomes({ name: 'captured-lambda.json', text: bundleText });
      expect(imported.genomes).toHaveLength(1);
      const genome = imported.genomes[0];
      expect(genome.phage.localGenome?.format).toBe('catalog-snapshot');
      expect(genome.phage.localGenome?.topology).toBe('unknown');
      expect(genome.sequence).toBe(sequence);
      expect(genome.phage.genes).toEqual(genes);
      expect(JSON.parse(genome.original.text).genome.genes).toEqual(genes);
      expect(bundle.view.contentId).toBe(genome.phage.localGenome!.contentId);

      const panel = page.getByRole('region', { name: 'Saved research workflows', exact: true });
      const button = (name: string) => panel.getByRole('button', { name, exact: true });
      const activate = async (name: string) => { await button(name).focus(); await button(name).press('Enter'); };
      await panel.getByLabel('Workflow name', { exact: true }).fill('Catalog Lambda sequence and CDS');
      await activate('Start workflow recording');
      await panel.getByLabel('Workflow GC-skew window (bp)', { exact: true }).fill('500');
      await panel.getByLabel('Workflow GC-skew step (bp)', { exact: true }).fill('500');
      await activate('Run and record GC skew');
      await expect(panel.getByTestId('workflow-status')).toContainText('1 recorded commands');
      const gc = await parseAnalysisRecord(await downloadText(page, () => button('Export workflow analysis').click()));
      expect((gc.fields.windows.value as Array<{ g: number; c: number }>)[0]).toMatchObject({
        g: sequence.slice(0, 500).split('G').length - 1, c: sequence.slice(0, 500).split('C').length - 1,
      });
      await panel.getByLabel('Workflow CDS', { exact: true }).selectOption('2');
      await activate('Run and record CDS analysis');
      await expect(panel.getByTestId('workflow-status')).toContainText('2 recorded commands');
      const cds = await parseAnalysisRecord(await downloadText(page, () => button('Export workflow analysis').click()));
      expect((cds.fields.codingSequences.value as Array<{ geneId: number }>)[0].geneId).toBe(2);
      await activate('Stop workflow recording');
      const saved = await downloadText(page, () => button('Export research workflow').click());
      const tape = parseCommandTape(saved);
      expect(tape.commands.map(command => command.actionId)).toEqual(['overlay.gcSkew', 'overlay.codonAdaptation']);
      expect(JSON.parse((tape.context as { bundle: string }).bundle).inputs).toEqual(bundle.inputs);

      await page.reload();
      await expectExplorerIdentity(page, info);
      await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(24);
      await palette(page, 'Enterobacteria phage lambda');
      const retainedFasta = await downloadText(page, () => palette(page, 'Export as FASTA'));
      expect(retainedFasta.replace(/^>.*\n/, '').replace(/\s/g, '')).toBe(sequence);
      overlay = await importPanel(page);
      await panel.getByLabel('Load research workflow JSON', { exact: true }).setInputFiles({
        name: 'catalog-workflow.json', mimeType: 'application/json', buffer: Buffer.from(saved),
      });
      await expect(panel).toContainText('1 bundled genomes validated');
      await expect(panel.getByTestId('workflow-result')).toHaveCount(0);
      await button('Add workflow genomes').click();
      await expect(panel.getByRole('alert')).toContainText('already exists');
      await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(24);
      await panel.getByRole('checkbox', { name: 'Keep distinct records with matching accessions', exact: true }).check();
      await button('Add workflow genomes').click();
      await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(25);
      await expect(overlay.getByRole('button', { name: 'Capture selected catalog genome', exact: true })).toBeDisabled();
      await button('Replay research workflow').click();
      await expect(panel.getByTestId('workflow-status')).toContainText('Verified 2 commands');
      const replayed = await parseAnalysisRecord(await downloadText(page, () => button('Export workflow analysis').click()));
      expect(replayed.resultId).toBe(cds.resultId);
      expect(replayed.fields).toEqual(cds.fields);
      expect(replayed.inputs).toEqual(cds.inputs);
      expect(requests.some(request => request.body?.includes('phage-explorer-catalog-snapshot') || request.url.includes(sequence.slice(0, 128)))).toBe(false);
      expect(pageErrors).toEqual([]);
    } finally { await finalize(); }
  });

  test('changing the catalog selection cancels an unfinished capture before publishing its records', async ({ page }, info) => {
    const { pageErrors, finalize } = setupTestHarness(page, info);
    let releaseWorker: (() => void) | undefined;
    try {
      await page.goto('/?phage=lambda&model=0');
      await expectExplorerIdentity(page, info);
      const welcome = page.getByRole('dialog', { name: 'Welcome to Phage Explorer' });
      if (await welcome.isVisible()) await welcome.getByRole('button', { name: 'Skip', exact: true }).click();
      const overlay = await importPanel(page);
      const workerUrl = /research-workflow\.worker(?:-[^/]+\.js|\.ts)/;
      let workerRequested = false;
      const gate = new Promise<void>(resolve => { releaseWorker = resolve; });
      await page.route(workerUrl, async route => {
        workerRequested = true;
        await gate;
        await route.continue().catch(() => {});
      });
      await overlay.getByRole('button', { name: 'Capture selected catalog genome', exact: true }).click();
      await expect.poll(() => workerRequested).toBe(true);
      await palette(page, 'Enterobacteria phage T4');
      await expect(page.getByTestId('phage-list-item-selected')).toContainText('Enterobacteria phage T4');
      await expect(overlay.getByRole('status').filter({ hasText: 'catalog selection changed' })).toBeVisible();
      releaseWorker!();
      await page.unroute(workerUrl);
      await expect(overlay.getByRole('button', { name: 'Add records to explorer', exact: true })).toHaveCount(0);
      await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(24);
      await overlay.getByRole('button', { name: 'Capture selected catalog genome', exact: true }).click();
      await expect(overlay.getByRole('status').filter({ hasText: 'Catalog snapshot prepared' })).toBeVisible();
      await expect(overlay).toContainText('168,903 bases');
      await expect(overlay).toContainText('excluded from mapped genes');
      await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(24);
      expect(pageErrors).toEqual([]);
    } finally { releaseWorker?.(); await finalize(); }
  });
});

test('gzip genome files remain local, preserve exact sources, reject damaged inputs and cancel decoding', async ({ page }, info) => {
  const { pageErrors, finalize } = setupTestHarness(page, info);
  const requests: string[] = [];
  page.on('request', request => requests.push(request.url() + ' ' + (request.postData() ?? '')));
  let releaseWorker: (() => void) | undefined;
  const workerUrl = /genome-import\.worker(?:-[^/]+\.js|\.ts)/;
  try {
    await page.goto('/?phage=lambda&model=0');
    await expectExplorerIdentity(page, info);
    const welcome = page.getByRole('dialog', { name: 'Welcome to Phage Explorer' });
    if (await welcome.isVisible()) await welcome.getByRole('button', { name: 'Skip', exact: true }).click();
    let overlay = await importPanel(page);
    const original = '\ufeff' + GENBANK.replaceAll('\n', '\r\n');
    const compressed = gzipSync(original);
    await expect(overlay.getByLabel('Choose genome file')).toHaveAttribute('accept', /\.gz/);
    const damaged = Buffer.from(compressed);
    damaged[damaged.length - 8] ^= 0xff;
    for (const buffer of [compressed.subarray(0, compressed.length - 5), damaged]) {
      await overlay.getByLabel('Choose genome file').setInputFiles({ name: 'damaged.gb.gz', mimeType: 'application/gzip', buffer });
      await expect(overlay.getByRole('alert')).toContainText(/gzip/i);
      await expect(overlay.getByRole('button', { name: 'Add records to explorer' })).toHaveCount(0);
      await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(24);
    }

    let requested = false;
    const gate = new Promise<void>(resolve => { releaseWorker = resolve; });
    await page.route(workerUrl, async route => { requested = true; await gate; await route.continue().catch(() => {}); });
    await overlay.getByLabel('Choose genome file').setInputFiles({ name: 'cancelled.gb.gz', mimeType: 'application/gzip', buffer: compressed });
    await expect.poll(() => requested).toBe(true);
    await overlay.getByRole('button', { name: 'Cancel import', exact: true }).click();
    await expect(overlay.getByRole('status')).toContainText('Import cancelled');
    releaseWorker!();
    await page.unroute(workerUrl);
    await expect(overlay.getByRole('button', { name: 'Parse records', exact: true })).toBeDisabled();
    await expect(overlay.getByRole('button', { name: 'Add records to explorer' })).toHaveCount(0);

    await overlay.getByLabel('Choose genome file').setInputFiles({ name: 'private.gb.gz', mimeType: 'application/gzip', buffer: compressed });
    await expect(overlay.getByRole('status')).toContainText('File loaded locally');
    await expect(overlay.getByRole('button', { name: 'Add records to explorer' })).toHaveCount(0);
    await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(24);
    await overlay.getByRole('button', { name: 'Parse records', exact: true }).click();
    await expect(overlay).toContainText('24 bases, 2 mapped features, circular');
    await overlay.getByRole('button', { name: 'Add records to explorer', exact: true }).click();
    await expect(page.getByTestId('phage-list-item-selected')).toContainText('Private α genome.');
    overlay = await importPanel(page);
    const saved = await downloadText(page, () => overlay.getByRole('button', { name: 'Export local genome bundle', exact: true }).click());
    expect(JSON.parse(saved).inputs).toEqual([{ name: 'private.gb.gz', text: original }]);
    const reopened = await importLocalGenomes({ name: 'export.json', text: saved });
    expect(reopened.genomes[0].sequence).toBe('ATGAAACCCGGGTTTAAACCCTAG');
    expect(reopened.genomes[0].phage.genes).toHaveLength(2);
    expect(requests.some(request => request.includes('Private α genome') || request.includes('atgaaacccgggtttaaaccctag'))).toBe(false);
    expect(pageErrors).toEqual([]);
  } finally { releaseWorker?.(); await page.unroute(workerUrl); await finalize(); }
});

test('separate GFF3 and FASTA files preserve originals, invalidate stale pairs and reach CDS export', async ({ page }, info) => {
  const { pageErrors, finalize } = setupTestHarness(page, info);
  const requests: string[] = [];
  page.on('request', request => requests.push(request.url() + ' ' + (request.postData() ?? '')));
  const annotation = '\ufeff##gff-version 3\r\n'
    + 'PAIR\ttool\tCDS\t1\t4\t.\t+\t0\tID=joined;transl_table=11\r\n'
    + 'PAIR\ttool\tCDS\t9\t13\t.\t+\t2\tID=joined;transl_table=11\r\n';
  const sequence = '\ufeff>PAIR private paired genome\r\nATGAGGGGAATAA\r\n';
  const gff = { name: 'annotations α.gff3.gz', mimeType: 'application/gzip', buffer: gzipSync(annotation) };
  const fasta = { name: 'genomic β.fna.gz', mimeType: 'application/gzip', buffer: gzipSync(sequence) };
  const workerUrl = /genome-import\.worker(?:-[^/]+\.js|\.ts)/;
  let releaseWorker: (() => void) | undefined;
  try {
    await page.goto('/?phage=lambda&model=0');
    await expectExplorerIdentity(page, info);
    const welcome = page.getByRole('dialog', { name: 'Welcome to Phage Explorer' });
    if (await welcome.isVisible()) await welcome.getByRole('button', { name: 'Skip', exact: true }).click();
    let overlay = await importPanel(page);
    await overlay.getByRole('radio', { name: 'Separate GFF3 and FASTA files' }).check();
    await overlay.getByLabel('Choose GFF3 annotations').setInputFiles(gff);
    await expect(overlay.getByRole('status').filter({ hasText: 'GFF3 ready:' })).toContainText(gff.name);
    await expect(overlay.getByRole('button', { name: 'Parse records', exact: true })).toBeDisabled();
    await overlay.getByLabel('Choose genomic FASTA').setInputFiles({ name: 'wrong.fna', mimeType: 'text/plain', buffer: Buffer.from('>wrong\nATGAGGGGAATAA\n') });
    await overlay.getByRole('button', { name: 'Parse records', exact: true }).click();
    await expect(overlay.getByRole('alert')).toContainText('has no paired FASTA sequence');
    await expect(overlay.getByRole('button', { name: 'Add records to explorer' })).toHaveCount(0);

    await overlay.getByLabel('Choose genomic FASTA').setInputFiles(fasta);
    await overlay.getByRole('button', { name: 'Parse records', exact: true }).click();
    await expect(overlay).toContainText('13 bases, 1 mapped features');
    const broken = Buffer.from(gff.buffer); broken[broken.length - 8] ^= 1;
    await overlay.getByLabel('Choose GFF3 annotations').setInputFiles({ ...gff, buffer: broken });
    await expect(overlay.getByRole('alert')).toContainText(/gzip/i);
    await expect(overlay.getByRole('button', { name: 'Add records to explorer' })).toHaveCount(0);
    await expect(overlay.getByRole('button', { name: 'Parse records', exact: true })).toBeDisabled();
    await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(24);

    let requested = false;
    const gate = new Promise<void>(resolve => { releaseWorker = resolve; });
    await page.route(workerUrl, async route => { requested = true; await gate; await route.continue().catch(() => {}); });
    await overlay.getByLabel('Choose GFF3 annotations').setInputFiles(gff);
    await expect.poll(() => requested).toBe(true);
    await overlay.getByRole('radio', { name: 'One file or pasted data' }).check();
    releaseWorker!(); await page.unroute(workerUrl);
    await expect(overlay.getByRole('textbox', { name: 'Paste genome data' })).toHaveValue('');
    await expect(overlay.getByRole('button', { name: 'Parse records', exact: true })).toBeDisabled();
    await overlay.getByRole('radio', { name: 'Separate GFF3 and FASTA files' }).check();
    await expect(overlay.getByRole('button', { name: 'Parse records', exact: true })).toBeDisabled();
    await overlay.getByLabel('Choose GFF3 annotations').setInputFiles(gff);
    await expect(overlay.getByRole('status').filter({ hasText: 'GFF3 ready:' })).toBeVisible();
    await overlay.getByLabel('Choose genomic FASTA').setInputFiles(fasta);
    await overlay.getByRole('button', { name: 'Parse records', exact: true }).click();
    await overlay.getByRole('button', { name: 'Add records to explorer' }).click();
    await expect(page.getByTestId('phage-list-item-selected')).toContainText('private paired genome');
    overlay = await importPanel(page);
    const bundle = await downloadText(page, () => overlay.getByRole('button', { name: 'Export local genome bundle' }).click());
    const reopened = await importLocalGenomes({ name: 'portable.json', text: bundle });
    const original = reopened.genomes[0].original;
    expect(JSON.parse(original.text)).toEqual({ format: 'phage-explorer-gff3-source', version: 1,
      annotation: { name: gff.name, text: annotation }, sequence: { name: fasta.name, text: sequence } });
    const cds = overlay.getByRole('region', { name: 'Annotated CDS and proteome export', exact: true });
    await cds.getByRole('button', { name: 'Prepare CDS and protein export' }).click();
    await expect(cds.getByTestId('genome-cds-result')).toBeVisible();
    const proteins = await downloadText(page, () => cds.getByRole('button', { name: 'Export protein FASTA' }).click());
    expect(proteins).toMatch(/\nMK\*\n$/);
    await parseInput(overlay, bundle);
    await overlay.getByRole('button', { name: 'Add records to explorer' }).click();
    await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(25);
    expect(requests.some(request => request.includes('ATGAGGGGAATAA') || request.includes('private paired genome'))).toBe(false);
    expect(pageErrors).toEqual([]);
  } finally { releaseWorker?.(); await page.unroute(workerUrl); await finalize(); }
});

test('private GenBank reaches sequence, gene map, analysis and a portable reimported view', async ({ page }, info) => {
  const { pageErrors, finalize } = setupTestHarness(page, info);
  const requests: { url: string; body: string | null }[] = [];
  page.on('request', request => requests.push({ url: request.url(), body: request.postData() }));
  try {
    await page.goto('/?phage=lambda&model=0');
    await expectExplorerIdentity(page, info);
    const welcome = page.getByRole('dialog', { name: 'Welcome to Phage Explorer' });
    if (await welcome.isVisible()) await welcome.getByRole('button', { name: 'Skip', exact: true }).click();
    // Warm the real catalog corpus before importing genes whose IDs start at 1.
    await palette(page, 'Fold quickview');
    const fold = page.getByTestId('overlay-foldQuickview');
    await expect(fold).toContainText('Nearest neighbors');
    await page.keyboard.press('Escape');
    let overlay = await importPanel(page);
    await overlay.getByLabel('Choose genome file').setInputFiles({ name: 'invalid-encoding.fa', mimeType: 'text/plain',
      buffer: Buffer.concat([Buffer.from('>PRIVATE_'), Buffer.from([0xff]), Buffer.from('\nACGT\n')]) });
    await expect(overlay.getByRole('alert')).toContainText('invalid UTF-8');
    await expect(overlay.getByRole('button', { name: 'Add records to explorer' })).toHaveCount(0);
    await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(24);
    await overlay.getByLabel('Choose genome file').setInputFiles({ name: 'private.gb', mimeType: 'text/plain', buffer: Buffer.from(GENBANK) });
    await expect(overlay.getByRole('status')).toContainText('File loaded locally');
    await overlay.getByRole('button', { name: 'Parse records', exact: true }).click();
    await expect(overlay).toContainText('24 bases, 2 mapped features, circular');
    await overlay.getByRole('button', { name: 'Add records to explorer' }).click();
    await expect(page.getByTestId('phage-list-item-selected')).toContainText('Private α genome.');
    await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(25);
    await expect(page.getByRole('figure', { name: 'Gene map visualization for Private α genome.' })).toBeVisible();
    const readSegmentColors = () => page.getByRole('figure', { name: 'Gene map visualization for Private α genome.' }).locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Gene map canvas unavailable');
      const pixel = (fraction: number) => Array.from(ctx.getImageData(Math.floor(canvas.width * fraction), Math.floor(canvas.height * 32 / canvas.getBoundingClientRect().height), 1, 1).data);
      return { first: pixel(0.125), intron: pixel(0.5), last: pixel(0.875) };
    });
    // Visibility precedes the canvas's requestAnimationFrame paint. Wait for
    // opaque gene pixels before checking the actual joined-feature geometry.
    await expect.poll(async () => (await readSegmentColors()).first[3]).toBe(255);
    const segmentColors = await readSegmentColors();
    expect(segmentColors.first).toEqual(segmentColors.last);
    expect(segmentColors.intron).not.toEqual(segmentColors.first);
    await expect(page.getByRole('link', { name: /Open PRIVATE1.*NCBI/ })).toHaveCount(0);

    const fasta = await downloadText(page, () => palette(page, 'Export as FASTA'));
    expect(fasta.replace(/^>.*\n/, '').replace(/\s/g, '')).toBe('ATGAAACCCGGGTTTAAACCCTAG');
    await palette(page, 'GC skew analysis');
    await expect(page.getByTestId('overlay-gcSkew')).toContainText(/GC skew/i);
    await expect(page.getByTestId('overlay-gcSkew')).toContainText('Two complete 500 bp windows at 125 bp spacing require at least 625 bp.');
    await page.keyboard.press('Escape');
    const requestsBeforeReference = requests.length;
    await page.keyboard.press('Control+Shift+y');
    await expect(page.getByTestId('overlay-phylodynamics')).toContainText('Reference data unavailable for this local genome');
    expect(requests.slice(requestsBeforeReference).some(request => /ncbi|serratus/.test(request.url))).toBe(false);
    await page.keyboard.press('Escape');
    await palette(page, 'Fold quickview');
    await expect(fold).toContainText('Reference embeddings unavailable for this local genome');
    await expect(fold).not.toContainText('Nearest neighbors');
    await expect(fold).not.toContainText('Novelty:');
    await page.keyboard.press('Escape');
    await page.keyboard.press('v');
    await page.getByRole('button', { name: 'Export local data: genome bundle' }).click();
    overlay = page.getByTestId('overlay-genomeImport');
    const exported = await downloadText(page, () => overlay.getByRole('button', { name: 'Export local genome bundle' }).click());
    const bundle = JSON.parse(exported);
    expect(bundle.format).toBe('phage-explorer-local-genomes');
    expect(bundle.version).toBe(1);
    expect(bundle.inputs).toEqual([{ name: 'private.gb', text: GENBANK }]);
    expect(bundle.view.viewMode).toBe('aa');
    expect(bundle.view.contentId).toMatch(/^[a-f0-9]{64}$/);
    await info.attach('local-source-digest', { body: JSON.stringify({ sourceSha256: createHash('sha256').update(GENBANK).digest('hex'), contentId: bundle.view.contentId }), contentType: 'application/json' });

    await page.reload();
    await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(24);
    overlay = await importPanel(page);
    const annotatedBundle = { ...bundle, view: { ...bundle.view, scrollPosition: 2, geneId: 1 } };
    await parseInput(overlay, JSON.stringify(annotatedBundle));
    await expect(overlay).toContainText('restores feature 1 on its saved genome');
    await overlay.getByRole('button', { name: 'Add records to explorer' }).click();
    await expect(page.getByTestId('phage-list-item-selected')).toContainText('Private α genome.');
    await page.getByRole('button', { name: 'Export local data: genome bundle' }).click();
    const second = JSON.parse(await downloadText(page, () => page.getByTestId('overlay-genomeImport').getByRole('button', { name: 'Export local genome bundle' }).click()));
    expect(second).toEqual(annotatedBundle);
    expect(requests.some(request => `${request.url} ${request.body ?? ''}`.includes('ATGAAACCCGGGTTTAAACCCTAG'))).toBe(false);
    expect(requests.some(request => `${request.url} ${request.body ?? ''}`.includes('Private α genome'))).toBe(false);
    expect(pageErrors).toEqual([]);
  } finally { await finalize(); }
});

test('preserves private imports across same-URL browser Back and Forward', async ({ page }, info) => {
  const { pageErrors, finalize } = setupTestHarness(page, info);
  try {
    await page.goto('/?phage=lambda&model=0');
    await expectExplorerIdentity(page, info);
    const welcome = page.getByRole('dialog', { name: 'Welcome to Phage Explorer' });
    if (await welcome.isVisible()) await welcome.getByRole('button', { name: 'Skip', exact: true }).click();
    const overlay = await importPanel(page);
    await parseInput(overlay, '>HISTORY_ALPHA\nACGTACGT\n>HISTORY_BETA\nGGCCGGCC');
    await overlay.getByRole('button', { name: 'Add records to explorer' }).click();
    const selected = page.getByTestId('phage-list-item-selected');
    await expect(selected).toContainText('HISTORY_ALPHA');
    await expect.poll(() => new URL(page.url()).search).toBe('');
    await palette(page, 'HISTORY_BETA');
    await expect(selected).toContainText('HISTORY_BETA');
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    await page.goBack();
    await expect(selected).toContainText('HISTORY_ALPHA');
    await expect.poll(() => new URL(page.url()).search).toBe('');
    await page.goForward();
    await expect(selected).toContainText('HISTORY_BETA');
    await expect.poll(() => new URL(page.url()).search).toBe('');
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);
    expect(pageErrors).toEqual([]);
  } finally {
    await finalize();
  }
});

test('palette selection and FASTA export follow the selected local genome with a different diff reference', async ({ page }, info) => {
  const { pageErrors, finalize } = setupTestHarness(page, info);
  try {
    await page.goto('/?phage=lambda&model=0');
    await expectExplorerIdentity(page, info);
    const welcome = page.getByRole('dialog', { name: 'Welcome to Phage Explorer' });
    if (await welcome.isVisible()) await welcome.getByRole('button', { name: 'Skip', exact: true }).click();
    const overlay = await importPanel(page);
    await parseInput(overlay, `>PRIVATE_ALPHA\n${'ACGT'.repeat(300)}\n>PRIVATE_BETA\n${'GGCC'.repeat(300)}`);
    await overlay.getByRole('button', { name: 'Add records to explorer' }).click();
    await expect(page.getByTestId('phage-list-item-selected')).toContainText('PRIVATE_ALPHA');
    // Enable diff while Alpha is selected, then choose a different record.
    await page.keyboard.press('d');
    await palette(page, 'PRIVATE_BETA');
    await expect(page.getByTestId('phage-list-item-selected')).toContainText('PRIVATE_BETA');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('PRIVATE_BETA');
    const fasta = await downloadText(page, () => palette(page, 'Export as FASTA'));
    expect(fasta.replace(/^>.*\n/, '').replace(/\s/g, '')).toBe('GGCC'.repeat(300));
    await palette(page, 'Copy sequence');
    // Paste into the actual import field, exercising the user's clipboard workflow
    // without a Chromium-only permission override or synthetic clipboard contents.
    const pastePanel = await importPanel(page);
    const pasteField = pastePanel.getByRole('textbox', { name: 'Paste genome data' });
    await pasteField.focus();
    await page.keyboard.press('Control+v');
    await expect(pasteField).toHaveValue(/^>PRIVATE_BETA \| PRIVATE_BETA\n/);
    expect((await pasteField.inputValue()).replace(/^>.*\n/, '').replace(/\s/g, '')).toBe('GGCC'.repeat(300));
    await page.keyboard.press('Escape');
    await palette(page, 'GC skew analysis');
    await expect(page.getByTestId('overlay-gcSkew').getByRole('img', { name: 'GC skew graph showing cumulative nucleotide bias across genome position' })).toBeVisible();
    await page.keyboard.press('Escape');
    await palette(page, 'Compare genomes');
    const comparison = page.getByTestId('overlay-comparison');
    await comparison.getByRole('combobox').nth(0).selectOption({ label: 'A: PRIVATE_ALPHA' });
    await comparison.getByRole('combobox').nth(1).selectOption({ label: 'B: PRIVATE_BETA' });
    await comparison.getByRole('button', { name: 'Biological', exact: true }).click();
    await expect(comparison).toContainText('50.00% / 100.00%');
    await expect(comparison).toContainText('1,200 / 1,200');
    // A real worker module failure must clear loading and allow a new computation.
    await page.route(/comparison\.worker-.*\.js/, route => route.abort('failed'));
    await comparison.getByRole('button', { name: 'Run', exact: true }).first().click();
    await expect(comparison).toContainText('The comparison worker failed. Select Run to retry.');
    await page.unroute(/comparison\.worker-.*\.js/);
    await comparison.getByRole('button', { name: 'Run', exact: true }).first().click();
    await expect(comparison).toContainText('50.00% / 100.00%');
    expect(pageErrors).toEqual([]);
  } finally { await finalize(); }
});

test('multi-record accession collisions require a decision and malformed input preserves the catalog', async ({ page }, info) => {
  const { pageErrors, finalize } = setupTestHarness(page, info);
  try {
    await page.goto('/?phage=lambda&model=0');
    await expectExplorerIdentity(page, info);
    const welcome = page.getByRole('dialog', { name: 'Welcome to Phage Explorer' });
    if (await welcome.isVisible()) await welcome.getByRole('button', { name: 'Skip', exact: true }).click();
    const overlay = await importPanel(page);
    await parseInput(overlay, '>NC_001416.1 changed local input\nGGCC\n>literal_<script>alert(1)</script> β\nACGTRYN');
    await overlay.getByRole('button', { name: 'Add records to explorer' }).click();
    await expect(overlay.getByRole('alert')).toContainText('already exists');
    await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(24);
    await overlay.getByRole('checkbox', { name: /Keep different records separately/ }).check();
    await overlay.getByRole('button', { name: 'Add records to explorer' }).click();
    await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(26);
    await expect(page.getByTestId('phage-list-item-selected')).toContainText('changed local input');
    await page.getByTestId('phage-list-item').filter({ hasText: 'Enterobacteria phage lambda' }).click();
    await expect(page.getByTestId('phage-list-item-selected')).toContainText('48,502');
    await importPanel(page);
    await overlay.getByRole('textbox', { name: 'Paste genome data' }).fill('>invalid\nACGU');
    await overlay.getByRole('button', { name: 'Parse records', exact: true }).click();
    await expect(overlay.getByRole('alert')).toContainText('IUPAC DNA');
    await expect(overlay.getByRole('button', { name: 'Add records to explorer' })).toHaveCount(0);
    await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(26);
    expect(await page.locator('script').filter({ hasText: 'alert(1)' }).count()).toBe(0);
    expect(pageErrors).toEqual([]);
  } finally { await finalize(); }
});

test('cancel a large input while its actual parser worker is pending', async ({ page }, info) => {
  const { pageErrors, finalize } = setupTestHarness(page, info);
  try {
    await page.goto('/?phage=lambda&model=0');
    await expectExplorerIdentity(page, info);
    const welcome = page.getByRole('dialog', { name: 'Welcome to Phage Explorer' });
    if (await welcome.isVisible()) await welcome.getByRole('button', { name: 'Skip', exact: true }).click();
    const overlay = await importPanel(page);
    let workerRequested = false;
    await page.route(/genome-import\.worker-.*\.js/, async route => {
      workerRequested = true;
      // Controlled module-load delay makes cancellation deterministic; no parser result is mocked.
      await new Promise(resolve => setTimeout(resolve, 1000));
      await route.continue().catch(() => {});
    });
    const input = `>large\n${'ACGT'.repeat(1_000_000)}`;
    await overlay.getByLabel('Choose genome file').setInputFiles({ name: 'large.fa', mimeType: 'text/plain', buffer: Buffer.from(input) });
    await expect(overlay.getByRole('status')).toContainText('File loaded locally');
    workerRequested = false; // File decoding now also uses this worker; await the actual parser below.
    expect((await overlay.getByRole('region', { name: 'Genome file preview' }).textContent())?.length).toBe(2000);
    await expect(overlay).toContainText('Parsing and export use the complete file');
    await overlay.getByRole('button', { name: 'Parse records', exact: true }).click();
    await expect.poll(() => workerRequested).toBe(true);
    await overlay.getByRole('button', { name: 'Cancel import', exact: true }).click();
    await expect(overlay.getByRole('status')).toContainText('Import cancelled');
    await expect(overlay.getByRole('button', { name: 'Add records to explorer' })).toHaveCount(0);
    await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(24);
    // The bounded preview must not truncate what a retry parses or exports.
    await overlay.getByRole('button', { name: 'Parse records', exact: true }).click();
    await expect(overlay).toContainText('4,000,000 bases');
    await overlay.getByRole('button', { name: 'Add records to explorer' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('large');
    await page.getByRole('button', { name: 'Export local data: genome bundle' }).click();
    const bundle = JSON.parse(await downloadText(page, () => overlay.getByRole('button', { name: 'Export local genome bundle' }).click()));
    expect(bundle.inputs).toEqual([{ name: 'large.fa', text: input }]);
    expect(pageErrors).toEqual([]);
  } finally { await finalize(); }
});


// Independently checked CDS: RC(CCATGA)+RC(ACGTTT), offset one base,
// is CAT GGA AAC GT: three sense codons, with the last two bases incomplete.
const WORKFLOW_INPUT = `LOCUS       WORKFLOW_ALPHA            18 bp    DNA     linear
DEFINITION  Workflow alpha.
ACCESSION   WORKFLOW_ALPHA
FEATURES             Location/Qualifiers
     CDS             complement(join(1..6,13..18))
                     /locus_tag="joined"
                     /codon_start=2
     CDS             1..6
                     /locus_tag="other"
ORIGIN
        1 acgtttggggggccatga
//
`;
const WORKFLOW_INPUTS = WORKFLOW_INPUT + WORKFLOW_INPUT.replaceAll('WORKFLOW_ALPHA', 'WORKFLOW_BETA')
  .replace('Workflow alpha.', 'Workflow beta.').replace('acgtttggggggccatga', 'ggccccttttttatgcca');

test('recorded private-genome workflow reopens, navigates, recomputes and rejects changed evidence with real workers', async ({ page }, info) => {
  test.setTimeout(180000);
  const { pageErrors, finalize } = setupTestHarness(page, info);
  const requests: string[] = [];
  page.on('request', request => requests.push(`${request.url()} ${request.postData() ?? ''}`));
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    let created = 0, terminated = 0;
    window.Worker = class extends NativeWorker {
      private tracked: boolean;
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options); this.tracked = String(url).includes('research-workflow.worker');
        if (this.tracked) created++;
      }
      terminate() { if (this.tracked) { terminated++; this.tracked = false; } super.terminate(); }
    };
    (window as unknown as { researchWorkerStats: () => { created: number; terminated: number } }).researchWorkerStats = () => ({ created, terminated });
  });
  let releaseWorker: (() => void) | undefined;
  try {
    await page.goto('/?phage=lambda&model=0');
    await expectExplorerIdentity(page, info);
    const welcome = page.getByRole('dialog', { name: 'Welcome to Phage Explorer' });
    if (await welcome.isVisible()) await welcome.getByRole('button', { name: 'Skip', exact: true }).click();
    let overlay = await importPanel(page);
    await parseInput(overlay, WORKFLOW_INPUTS);
    await overlay.getByRole('button', { name: 'Add records to explorer', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Workflow alpha.');
    overlay = await importPanel(page);
    const panel = page.getByRole('region', { name: 'Saved research workflows', exact: true });
    const button = (name: string) => panel.getByRole('button', { name, exact: true });
    const status = panel.getByTestId('workflow-status');
    const activate = async (name: string) => { await button(name).focus(); await button(name).press('Enter'); };
    await panel.getByLabel('Workflow name', { exact: true }).fill('jkafv — private CDS workflow');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Workflow alpha.');
    await activate('Start workflow recording');
    await panel.getByLabel('Workflow CDS', { exact: true }).selectOption('1');
    await panel.getByLabel('Workflow view mode', { exact: true }).selectOption('dual');
    await panel.getByLabel('Workflow reading frame', { exact: true }).selectOption('-2');
    await panel.getByLabel('Workflow position (0-based view coordinate)', { exact: true }).fill('0');
    await activate('Apply and record view');
    await expect(status).toContainText('1 recorded commands');
    await activate('Run and record CDS analysis');
    await expect(status).toContainText('2 recorded commands');
    const firstCds = await parseAnalysisRecord(await downloadText(page, () => button('Export workflow analysis').click()));
    expect(firstCds.fields.codingSequences.value).toEqual([{ geneId: 1, codonCount: 3, sequence: 'CATGGAAACGT' }]);
    expect(firstCds.fields.codingSequences.kind).toBe('sequence-score');
    expect(firstCds.fields.hostRankings.kind).toBe('demo');
    expect(firstCds.inputs.find(input => input.id === 'sequence')?.data).toBe('ACGTTTGGGGGGCCATGA');
    await panel.getByLabel('Workflow minimum repeat arm', { exact: true }).fill('4');
    await panel.getByLabel('Workflow maximum repeat gap', { exact: true }).fill('18');
    await activate('Run and record repeats');
    await expect(status).toContainText('3 recorded commands');
    await expect(panel.getByTestId('workflow-result')).not.toHaveAttribute('data-result-id', firstCds.resultId);

    // These must use the actual application loader, not simply change an index.
    const genomeSelect = panel.getByLabel('Workflow genome', { exact: true });
    await genomeSelect.selectOption({ label: 'Workflow beta.' });
    await activate('Apply and record view');
    await expect(status).toContainText('4 recorded commands');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Workflow beta.');
    await genomeSelect.selectOption({ label: 'Workflow alpha.' });
    await panel.getByLabel('Workflow CDS', { exact: true }).selectOption('1');
    await activate('Apply and record view');
    await expect(status).toContainText('5 recorded commands');
    await activate('Undo workflow view');
    await expect(status).toContainText('6 recorded commands');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Workflow beta.');
    await activate('Redo workflow view');
    await expect(status).toContainText('7 recorded commands');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Workflow alpha.');
    await activate('Run and record CDS analysis');
    await expect(status).toContainText('8 recorded commands');
    await expect(panel.getByTestId('workflow-result')).toHaveAttribute('data-result-id', firstCds.resultId);
    await activate('Stop workflow recording');
    const saved = await downloadText(page, () => button('Export research workflow').click());
    const tape = parseCommandTape(saved);
    expect(tape.commands.map(command => command.actionId)).toEqual(['nav.goto', 'overlay.codonAdaptation', 'overlay.repeats', 'nav.goto', 'nav.goto', 'nav.goto', 'nav.goto', 'overlay.codonAdaptation']);
    expect(tape.commands[0].parameters).toMatchObject({ viewMode: 'dual', readingFrame: -2, geneId: 1, scrollPosition: 0 });
    expect(tape.commands[2].parameters).toMatchObject({ minLength: 4, maxGap: 18 });
    expect(JSON.parse((tape.context as { bundle: string }).bundle).inputs).toEqual([{ name: 'pasted-genomes.txt', text: WORKFLOW_INPUTS }]);
    const viewBundle = JSON.parse(await downloadText(page, () => overlay.getByRole('button', { name: 'Export local genome bundle', exact: true }).click()));
    expect(viewBundle.view).toMatchObject({ viewMode: 'dual', readingFrame: -2, scrollPosition: 0, geneId: 1 });

    await page.reload();
    await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(24);
    overlay = await importPanel(page);
    const loadTape = (content: string) => panel.getByLabel('Load research workflow JSON', { exact: true })
      .setInputFiles({ name: 'workflow.json', mimeType: 'application/json', buffer: Buffer.from(content) });
    await loadTape(saved);
    await expect(panel).toContainText('2 bundled genomes validated');
    await expect(panel.getByTestId('workflow-result')).toHaveCount(0);
    await button('Replay research workflow').click();
    await expect(panel.getByRole('alert')).toContainText('Step 1');
    await expect(panel.getByRole('alert')).toContainText('Missing local genome');
    await button('Add workflow genomes').click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Workflow alpha.');
    await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(26);
    await button('Replay research workflow').click();
    await expect(status).toContainText('Verified 8 commands');
    await expect(panel.getByTestId('workflow-view')).toContainText('dual · frame -2 · position 0 · CDS 1');
    const fresh = await parseAnalysisRecord(await downloadText(page, () => button('Export workflow analysis').click()));
    expect(fresh.resultId).toBe(firstCds.resultId);
    expect(fresh.fields.codingSequences.value).toEqual(firstCds.fields.codingSequences.value);

    const forged = parseCommandTape(saved);
    (forged.commands[7].expected as { resultId: string }).resultId = '0'.repeat(64);
    await loadTape(serializeCommandTape(forged));
    await expect(button('Replay research workflow')).toBeEnabled();
    await button('Replay research workflow').click();
    await expect(panel.getByRole('alert')).toContainText('Step 8 (overlay.codonAdaptation)');
    await expect(panel.getByRole('alert')).toContainText('differs');
    await expect(panel.getByTestId('workflow-result')).toHaveCount(0);
    const changed = parseCommandTape(saved);
    const changedBundle = JSON.parse((changed.context as { bundle: string }).bundle) as { inputs: Array<{ name: string; text: string }> };
    changedBundle.inputs[0].text = changedBundle.inputs[0].text.replace('acgtttggggggccatga', 'tcgtttggggggccatga');
    changed.context = { bundle: JSON.stringify(changedBundle) };
    await loadTape(serializeCommandTape(changed));
    await expect(button('Replay research workflow')).toBeEnabled();
    await button('Replay research workflow').click();
    await expect(panel.getByRole('alert')).toContainText('Missing local genome');
    await expect(page.locator('[data-testid^="phage-list-item"]')).toHaveCount(26);

    await loadTape(saved);
    await expect(button('Replay research workflow')).toBeEnabled();
    await button('Replay research workflow').click();
    await expect(status).toContainText('Verified 8 commands');
    const workerUrl = /research-workflow\.worker(?:-[^/]+\.js|\.ts)/;
    let workerRequested = false;
    const holdWorker = async () => {
      workerRequested = false;
      const gate = new Promise<void>(resolve => { releaseWorker = resolve; });
      await page.route(workerUrl, async route => { workerRequested = true; await gate; await route.continue().catch(() => {}); });
    };
    await holdWorker();
    await button('Replay research workflow').click();
    await expect.poll(() => workerRequested).toBe(true);
    await button('Pause workflow').click();
    releaseWorker!();
    await expect(status).toContainText('paused');
    await expect(status).toContainText('2/8 replay commands complete');
    await page.unroute(workerUrl);
    await button('Resume workflow').click();
    await expect(status).toContainText('Verified 8 commands');

    const before = await page.evaluate(() => (window as unknown as { researchWorkerStats: () => { created: number; terminated: number } }).researchWorkerStats());
    await holdWorker();
    await button('Replay research workflow').click();
    await expect.poll(() => workerRequested).toBe(true);
    await button('Cancel workflow').click();
    await expect(status).toContainText('Cancelled');
    releaseWorker!();
    await page.unroute(workerUrl);
    await expect(button('Replay research workflow')).toBeEnabled();
    await expect(status).toContainText('1/8 replay commands complete');
    await expect(panel.getByTestId('workflow-result')).toHaveCount(0);
    const after = await page.evaluate(() => (window as unknown as { researchWorkerStats: () => { created: number; terminated: number } }).researchWorkerStats());
    expect(after.created).toBeGreaterThan(before.created);
    expect(after.terminated).toBeGreaterThan(before.terminated);
    expect(requests.some(request => request.includes('ACGTTTGGGGGGCCATGA') || request.includes('acgtttggggggccatga') || request.includes('Workflow alpha'))).toBe(false);
    expect(pageErrors).toEqual([]);
    await info.attach('workflow-verification-identities', { body: JSON.stringify({ commands: tape.commands.map(c => c.actionId), resultId: fresh.resultId, acceptedCdsCount: 1 }), contentType: 'application/json' });
  } finally { releaseWorker?.(); await finalize(); }
});

const CDS_EXPORT_INPUT = `LOCUS       CDS_ALPHA 18 bp DNA circular
DEFINITION  CDS export alpha.
ACCESSION   CDS_ALPHA
FEATURES             Location/Qualifiers
     CDS             1..9
                     /locus_tag="duplicate"
     CDS             complement(10..18)
                     /locus_tag="duplicate"
                     /pseudo
     CDS             REMOTE.1:1..9
ORIGIN
        1 atgaaataattatttcat
//
`;

test('local CDS and proteome export uses real workers, replays portable evidence and preserves accepted results on cancellation', async ({ page }, info) => {
  test.setTimeout(120000);
  const { pageErrors, finalize } = setupTestHarness(page, info);
  const requests: string[] = [];
  page.on('request', request => requests.push(`${request.url()} ${request.postData() ?? ''}`));
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    let created = 0, terminated = 0;
    window.Worker = class extends NativeWorker {
      private tracked: boolean;
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options); this.tracked = String(url).includes('genome-cds.worker');
        if (this.tracked) created++;
      }
      terminate() { if (this.tracked) { terminated++; this.tracked = false; } super.terminate(); }
    };
    (window as unknown as { genomeCdsWorkerStats: () => { created: number; terminated: number } }).genomeCdsWorkerStats = () => ({ created, terminated });
  });
  let releaseWorker: (() => void) | undefined;
  try {
    await page.goto('/?phage=lambda&model=0');
    await expectExplorerIdentity(page, info);
    const welcome = page.getByRole('dialog', { name: 'Welcome to Phage Explorer' });
    if (await welcome.isVisible()) await welcome.getByRole('button', { name: 'Skip', exact: true }).click();
    let overlay = await importPanel(page);
    const source = CDS_EXPORT_INPUT + CDS_EXPORT_INPUT.replaceAll('CDS_ALPHA', 'CDS_BETA')
      .replace('CDS export alpha.', 'CDS export beta.').replace('atgaaa', 'atgccc');
    await parseInput(overlay, source);
    await overlay.getByRole('button', { name: 'Add records to explorer', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('CDS export alpha.');
    overlay = await importPanel(page);
    const panel = overlay.getByRole('region', { name: 'Annotated CDS and proteome export', exact: true });
    const button = (name: string) => panel.getByRole('button', { name, exact: true });
    const status = panel.getByTestId('genome-cds-status');
    const result = panel.getByTestId('genome-cds-result');
    await button('Prepare CDS and protein export').click();
    await expect(status).toContainText('Annotated CDS export prepared');
    await expect(result).toContainText('2 DNA available / 0 unavailable');
    await expect(result).toContainText('1 proteins available / 1 unavailable');
    await expect(result).toContainText('Unsupported /pseudo qualifier');
    const saved = await downloadText(page, () => button('Export CDS analysis JSON').click());
    const record = await parseAnalysisRecord(saved);
    expect(record.method.id).toBe('genome-annotated-cds-export');
    expect(record.inputs[0].data).toEqual({ name: 'pasted-genomes.txt', text: source });
    const rows = (record.fields.cds.value as { rows: Array<{ cds: string | null; protein: string | null }> }).rows;
    expect(rows.map(row => row.cds)).toEqual(['ATGAAATAA', 'ATGAAATAA']);
    expect(rows.map(row => row.protein)).toEqual(['MK*', null]);
    const dna = await downloadText(page, () => button('Export CDS DNA FASTA').click());
    expect(dna.split('\n').filter(line => line === 'ATGAAATAA')).toHaveLength(2);
    expect(new Set(dna.split('\n').filter(line => line.startsWith('>')).map(line => line.split(' ')[0])).size).toBe(2);
    const proteins = await downloadText(page, () => button('Export protein FASTA').click());
    expect(proteins).toContain('exported=1 omitted=1'); expect(proteins).toMatch(/\nMK\*\n$/);
    const tsv = await downloadText(page, () => button('Export CDS table TSV').click());
    expect(tsv).toContain('Unsupported /pseudo qualifier'); expect(tsv).toContain('REMOTE.1:1..9');
    const replay = (content: string) => panel.getByLabel('Replay CDS export JSON', { exact: true })
      .setInputFiles({ name: 'saved-cds.json', mimeType: 'application/json', buffer: Buffer.from(content) });
    await replay(saved);
    await expect(status).toContainText('Verified CDS replay');
    await expect(result).toHaveAttribute('data-result-id', record.resultId);
    await replay('{');
    await expect(panel.getByRole('alert')).toBeVisible();
    await expect(status).toContainText('Previous accepted export preserved');
    await expect(result).toHaveAttribute('data-result-id', record.resultId);
    await expect(button('Export CDS analysis JSON')).toBeEnabled();

    const workerUrl = /genome-cds\.worker(?:-[^/]+\.js|\.ts)/;
    let requested = false;
    const holdWorker = async () => {
      requested = false;
      const gate = new Promise<void>(resolve => { releaseWorker = resolve; });
      await page.route(workerUrl, async route => { requested = true; await gate; await route.continue().catch(() => {}); });
    };
    await holdWorker();
    await button('Prepare CDS and protein export').click();
    await expect.poll(() => requested).toBe(true);
    await button('Cancel CDS export').click();
    await expect(status).toContainText('Previous accepted export preserved');
    await expect(result).toHaveAttribute('data-result-id', record.resultId);
    releaseWorker!(); await page.unroute(workerUrl);
    await expect(button('Export protein FASTA')).toBeEnabled();

    await holdWorker();
    await button('Prepare CDS and protein export').click();
    await expect.poll(() => requested).toBe(true);
    const choose = panel.getByLabel('CDS export genome', { exact: true });
    const otherId = await choose.locator('option').filter({ hasText: 'CDS export beta.' }).getAttribute('value');
    await choose.selectOption(otherId!);
    await expect(result).toHaveCount(0);
    releaseWorker!(); await page.unroute(workerUrl);
    await replay(saved);
    await expect(panel.getByRole('alert')).toContainText('different genome');
    await expect(result).toHaveCount(0);
    await choose.selectOption(String(record.parameters.record));
    await replay(saved);
    await expect(status).toContainText('Verified CDS replay');
    await expect(result).toHaveAttribute('data-result-id', record.resultId);
    const workers = await page.evaluate(() => (window as unknown as { genomeCdsWorkerStats: () => { created: number; terminated: number } }).genomeCdsWorkerStats());
    expect(workers.created).toBeGreaterThanOrEqual(5); expect(workers.terminated).toBe(workers.created);

    // A browser-produced export must reopen in a fresh session without first
    // reconstructing a local workspace or changing the current catalog view.
    await page.reload(); await expectExplorerIdentity(page, info);
    overlay = await importPanel(page);
    const explorerBefore = await page.getByRole('heading', { level: 1 }).textContent();
    await expect(panel.getByLabel('CDS export genome', { exact: true })).toBeDisabled();
    await expect(panel.getByLabel('Replay CDS export JSON', { exact: true })).toBeDisabled();
    await panel.getByLabel('Reopen standalone CDS experiment JSON', { exact: true })
      .setInputFiles({ name: 'portable-proteome.json', mimeType: 'application/json', buffer: Buffer.from(saved) });
    await expect(status).toContainText('Verified standalone CDS replay');
    await expect(result).toHaveAttribute('data-result-id', record.resultId);
    await expect(result.getByTestId('genome-cds-origin')).toContainText('Standalone saved experiment');
    expect(await downloadText(page, () => button('Export CDS analysis JSON').click())).toBe(saved);
    expect(await downloadText(page, () => button('Export CDS DNA FASTA').click())).toBe(dna);
    expect(await downloadText(page, () => button('Export protein FASTA').click())).toBe(proteins);
    expect(await downloadText(page, () => button('Export CDS table TSV').click())).toBe(tsv);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(explorerBefore!);
    await expect(panel.getByLabel('CDS export genome', { exact: true })).toBeDisabled();
    await panel.getByLabel('Reopen standalone CDS experiment JSON', { exact: true })
      .setInputFiles({ name: 'damaged-proteome.json', mimeType: 'application/json', buffer: Buffer.from('{') });
    await expect(panel.getByRole('alert')).toBeVisible();
    await expect(status).toContainText('Previous accepted export preserved');
    await expect(result).toHaveAttribute('data-result-id', record.resultId);

    const local = panel.locator('details[aria-label="Saved CDS and protein exports"]');
    await local.locator('summary').first().click();
    await local.getByLabel('Snapshot name', { exact: true }).fill('Standalone proteome round trip');
    await local.getByRole('button', { name: 'Save snapshot locally', exact: true }).click();
    await expect(local).toContainText('Saved an immutable local snapshot');
    const savedId = await local.getByRole('combobox', { name: 'Saved snapshot', exact: true }).inputValue();
    expect(savedId).not.toBe('');
    await page.reload(); await expectExplorerIdentity(page, info);
    overlay = await importPanel(page);
    await expect(result).toHaveCount(0);
    await local.locator('summary').first().click();
    await expect(local.getByRole('combobox', { name: 'Saved snapshot', exact: true })).toContainText('Standalone proteome round trip');
    await local.getByRole('combobox', { name: 'Saved snapshot', exact: true }).selectOption(savedId);
    await local.getByRole('button', { name: 'Open saved snapshot', exact: true }).click();
    await expect(local).toContainText('Saved experiment recomputed and verified');
    await expect(result).toHaveAttribute('data-result-id', record.resultId);
    await expect(result.getByTestId('genome-cds-origin')).toContainText('Standalone saved experiment');
    expect(await downloadText(page, () => button('Export protein FASTA').click())).toBe(proteins);
    await expect(panel.getByLabel('CDS export genome', { exact: true })).toBeDisabled();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(explorerBefore!);
    const reopenedWorkers = await page.evaluate(() => (window as unknown as { genomeCdsWorkerStats: () => { created: number; terminated: number } }).genomeCdsWorkerStats());
    expect(reopenedWorkers.created).toBeGreaterThanOrEqual(1); expect(reopenedWorkers.terminated).toBe(reopenedWorkers.created);
    expect(requests.some(request => request.includes('atgaaataattatttcat') || request.includes('ATGAAATAATTATTTCAT') || request.includes('CDS export alpha'))).toBe(false);
    expect(pageErrors).toEqual([]);
    await info.attach('cds-export-identities', { body: JSON.stringify({ resultId: record.resultId, workers, selectedCds: 2, proteinsAvailable: 1 }), contentType: 'application/json' });
  } finally { releaseWorker?.(); await finalize(); }
});
