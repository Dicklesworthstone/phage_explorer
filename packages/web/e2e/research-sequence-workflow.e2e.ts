import { test as base, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer, loadConfigFromFile, mergeConfig, type InlineConfig, type UserConfig } from 'vite';
import { parseCommandTape, parseCommandPlan, serializeCommandTape, serializeCommandPlan, type CommandPlan } from '../../core/src/command-session';
import { importLocalGenomes, exportLocalGenomeBundle } from '../../core/src/genome-import';
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord } from '../../core/src/analysis-result';
import { createRestrictionDigestRecord } from '../../core/src/analysis/restriction-digest';
import { reconstructProphageExcision, createProphageExcisionRecord, type ProphageExcisionInput } from '../../core/src/analysis/prophage-excision';
import { parseWorkflowResults, workflowAnalysisAt } from '../../core/src/workflow-results';
import type { SpacerLibrary, ReferenceSpacerHit } from '../../core/src/analysis/spacer-reference';
import type { RNAStructureAnalysis } from '../../core/src/analysis/rna-structure';
import type { NonBDNAAnalysis } from '../../core/src/analysis/non-b-dna';
import type { SyntenyExperimentResult } from '../../comparison/src/synteny-experiment';

const SYNTENY_GENBANK = [
  ['synteny-query', ['capsid', 'terminase', 'lysin']],
  ['synteny-reference', ['lysin', 'terminase', 'capsid']],
].map(([name, labels]) => `LOCUS       ${name} 60 bp DNA linear\nACCESSION   ${name}\nFEATURES             Location/Qualifiers\n`
  + (labels as string[]).map((label, index) => `     CDS             ${index * 20 + 1}..${index * 20 + 10}\n                     /product="${label}"\n`).join('')
  + `ORIGIN\n        1 ${'acgt'.repeat(15)}\n//\n`).join('');

// Independent coordinate oracle: [4,24) forward then AGG; [34,54)
// reverse-complement target preceded by CCT, which is guide-oriented AGG.
const SPACER_DNA = 'TTTTACGATTCGGTACCTAGTGCAAGGNNNNCCTTGCACTAGGTACCGAATCGTAAAA';
const SPACER_LIBRARY: SpacerLibrary = {
  format: 'phage-explorer-spacer-library', version: 1, name: 'Private workflow reference α',
  source: { kind: 'local', version: 'fixture-1', reference: 'Hand-constructed coordinate fixture', license: 'CC0', scope: 'Artificial strains; no empirical immunity claim' },
  hosts: [{ id: 'one', name: '<b>literal host</b>', strain: 'α strain', accession: 'synthetic:one' },
    { id: 'two', name: 'Host without records', strain: 'no records', accession: 'synthetic:two' }],
  spacers: [{ id: 'oriented', hostId: 'one', arrayAccession: 'synthetic:array', sequence: 'ACGATTCGGTACCTAGTGCA',
    system: null, target: 'DNA', orientation: 'guide-equivalent',
    pam: { side: '3prime', motif: 'NGG', reference: 'Synthetic oriented rule' },
    seed: { start: 0, end: 4, maxMismatches: 0, reference: 'Synthetic interval' } },
  { id: 'unsupported-rna', hostId: 'one', arrayAccession: 'synthetic:rna-array', sequence: 'ACGATTCGGTACCTAGTGCA',
    system: 'VI', target: 'RNA', orientation: 'guide-equivalent', pam: null, seed: null }],
};

interface WorkflowFixture extends Window {
  workflowIds: string[];
  workflowRequestTypes: string[];
  addWorkflowCollision(): Promise<string>;
  clearWorkflowGenomes(): void;
  holdWorkflowParseReply: boolean;
  holdWorkflowReply: boolean;
  workflowReplyHeld: boolean;
  releaseWorkflowReply(): void;
  removeWorkflowComparison(): void;
  addSyntenySources(): Promise<string[]>;
  addNonBSources(): Promise<string[]>;
}
let fixtureConfig: UserConfig | undefined;

// The real component, importer, stores, IndexedDB and web worker are used. The
// fixture controls delivery timing only; it never supplies numerical results.
const test = base.extend<{ workflowFixture: void }>({
  workflowFixture: [async ({ page }, use, info) => {
    const root = process.cwd(), fixtureId = resolve(root, 'src/research-sequence-workflow-fixture.tsx');
    if (!fixtureConfig) {
      const loaded = await loadConfigFromFile({ command: 'serve', mode: 'development' }, resolve(root, 'vite.config.ts'));
      if (!loaded) throw new Error('The production web configuration is unavailable.');
      fixtureConfig = loaded.config;
    }
    const server = await createServer(mergeConfig(fixtureConfig, {
      root, configFile: false, cacheDir: info.outputPath('vite-cache'),
      server: { host: '127.0.0.1', port: 0, open: false },
      plugins: [{
        name: 'research-sequence-workflow-fixture',
        resolveId(id) { if (id === '/src/research-sequence-workflow-fixture.tsx' || id === fixtureId) return fixtureId; },
        load(id) {
          if (id !== fixtureId) return;
          return `
            import React from 'react';
            import { createRoot } from 'react-dom/client';
            import { importLocalGenomes } from '@phage-explorer/core';
            import { useLocalGenomes } from './db/local-genomes';
            import { ResearchWorkflowPanel } from './components/overlays/ResearchWorkflowPanel';
            import './styles/index.css';
            const parsed = await importLocalGenomes({ name: 'workflow.fa',
              text: '>row [topology=circular]\\nGAATTCAA\\n>column\\nCCAATTAA\\n>spacer-query [topology=linear]\\n${SPACER_DNA}\\n' });
            useLocalGenomes.getState().add(parsed, false, []);
            useLocalGenomes.getState().acknowledgeSelection(parsed.genomes[0].phage.id);
            window.workflowIds = parsed.genomes.map(g => g.phage.localGenome.contentId);
            window.workflowRequestTypes = [];
            window.clearWorkflowGenomes = () => useLocalGenomes.setState({ genomes: [] });
            window.removeWorkflowComparison = () => useLocalGenomes.setState({ genomes: [parsed.genomes[0]] });
            window.addWorkflowCollision = async () => {
              const changed = await importLocalGenomes({ name: 'replacement.fa',
                text: '>row [topology=circular]\\nGGAATTCC\\n' });
              useLocalGenomes.getState().add(changed, true, []);
              return changed.genomes[0].phage.localGenome.contentId;
            };
            window.addNonBSources = async () => {
              const motifs = await importLocalGenomes({ name: 'workflow-non-b.fa',
                text: '>non-b-positive\\n' + 'G'.repeat(25) + '\\n>non-b-unresolved\\n' + 'N'.repeat(25) + '\\n' });
              useLocalGenomes.getState().add(motifs, false, []);
              return motifs.genomes.map(g => g.phage.localGenome.contentId);
            };
            window.addSyntenySources = async () => {
              const annotations = await importLocalGenomes({ name: 'workflow-annotations.gb', text: ${JSON.stringify(SYNTENY_GENBANK)} });
              useLocalGenomes.getState().add(annotations, false, []);
              return annotations.genomes.map(g => g.phage.localGenome.contentId);
            };
            const NativeWorker = window.Worker;
            window.Worker = class extends NativeWorker {
              constructor(url, options) {
                super(url, options);
                this.addEventListener('message', event => {
                  const type = event.data?.result?.type;
                  if (!(window.holdWorkflowReply && ['analysis', 'plan-recorded', 'plan-reviewed', 'experiment-replayed'].includes(type))
                    && !(window.holdWorkflowParseReply && type === 'parsed')) return;
                  window.holdWorkflowReply = false;
                  window.holdWorkflowParseReply = false;
                  window.workflowReplyHeld = true;
                  const data = event.data;
                  event.stopImmediatePropagation();
                  window.releaseWorkflowReply = () => this.dispatchEvent(new MessageEvent('message', { data }));
                });
              }
              postMessage(message, ...transfer) {
                window.workflowRequestTypes.push(message?.type ?? 'untyped');
                return super.postMessage(message, ...transfer);
              }
            };
            createRoot(document.getElementById('root')).render(<ResearchWorkflowPanel />);
          `;
        },
        configureServer(vite) {
          vite.middlewares.use('/workflow-fixture', (_request, response, next) => {
            void vite.transformIndexHtml('/workflow-fixture', '<div id="root"></div><script type="module" src="/src/research-sequence-workflow-fixture.tsx"></script>')
              .then(html => { response.setHeader('Content-Type', 'text/html'); response.end(html); }).catch(next);
          });
        },
      }],
    } satisfies InlineConfig));
    const pageErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    try {
      await server.listen();
      const address = server.resolvedUrls?.local[0];
      if (!address) throw new Error('Fixture server did not publish a local address.');
      await page.goto(`${address}workflow-fixture`);
      await expect(page.getByRole('button', { name: 'Start workflow recording', exact: true })).toBeEnabled();
      await use();
      expect(pageErrors).toEqual([]);
    } finally { await server.close(); }
  }, { auto: true }],
});

async function start(page: Page) {
  await page.getByRole('button', { name: 'Start workflow recording', exact: true }).click();
  await page.getByLabel('Workflow dot-plot bins', { exact: true }).fill('2');
  await page.getByLabel('Workflow dot-plot window (bp)', { exact: true }).fill('2');
}
async function recorded(page: Page, count: number) {
  await expect(page.getByTestId('workflow-status')).toContainText(`recording · ${count} recorded commands`);
}
async function download(page: Page, button: string): Promise<string> {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: button, exact: true }).click();
  const path = await (await pending).path();
  if (!path) throw new Error('Download did not produce readable bytes.');
  return readFile(path, 'utf8');
}
async function captureMixed(page: Page) {
  await start(page);
  await page.getByRole('button', { name: 'Run and record dot plot', exact: true }).click();
  await recorded(page, 1);
  const selfId = await page.getByTestId('workflow-result').getAttribute('data-result-id');
  await page.getByRole('combobox', { name: 'Workflow digest topology', exact: true }).selectOption('circular');
  await page.getByRole('button', { name: 'Run and record restriction digest', exact: true }).click();
  await recorded(page, 2);
  await expect(page.getByRole('region', { name: 'Recorded restriction-digest results' })).toContainText('1 distinct cut boundaries; 1 fragments; 8 bp');
  const fragment = page.getByRole('table', { name: 'Recorded restriction fragments' }).locator('tbody tr').first();
  await expect(fragment.locator('td')).toHaveText(['1', '1', '8', 'Yes']);
  const column = await page.evaluate(() => (window as unknown as WorkflowFixture).workflowIds[1]);
  await page.getByRole('combobox', { name: 'Workflow dot-plot comparison', exact: true }).selectOption(column);
  await page.getByRole('button', { name: 'Run and record dot plot', exact: true }).click();
  await recorded(page, 3);
  const pairId = await page.getByTestId('workflow-result').getAttribute('data-result-id');
  await page.getByRole('button', { name: 'Stop workflow recording', exact: true }).click();
  return { selfId, pairId, tape: await download(page, 'Export research workflow') };
}

async function configureMosaic(page: Page) {
  await page.getByRole('checkbox', { name: /Workflow mosaic reference column / }).check();
  await page.getByLabel('Workflow mosaic k-mer length', { exact: true }).fill('2');
  await page.getByLabel('Workflow mosaic window (bp)', { exact: true }).fill('200');
  await page.getByLabel('Workflow mosaic step (bp)', { exact: true }).fill('100');
  await page.getByLabel('Workflow mosaic minimum similarity', { exact: true }).fill('0');
  await page.getByLabel('Workflow mosaic maximum references', { exact: true }).fill('1');
  await page.getByLabel('Workflow mosaic retained candidates per window', { exact: true }).fill('1');
}

async function configureSpacers(page: Page) {
  await start(page);
  const id = await page.evaluate(() => (window as unknown as WorkflowFixture).workflowIds[2]);
  await page.getByLabel('Workflow genome', { exact: true }).selectOption(id);
  await expect(page.getByLabel('Workflow spacer genome topology', { exact: true })).toHaveValue('linear');
  await expect(page.getByRole('button', { name: 'Run and record spacer comparison', exact: true })).toBeDisabled();
  const text = JSON.stringify(SPACER_LIBRARY, null, 2);
  await page.getByLabel('Workflow spacer reference library JSON', { exact: true }).setInputFiles({
    name: 'private-workflow-spacers.json', mimeType: 'application/json', buffer: Buffer.from(text),
  });
  await expect(page.getByTestId('workflow-spacer-draft')).toContainText(SPACER_LIBRARY.name);
  await recorded(page, 0);
  await page.getByLabel('Workflow spacer host scope', { exact: true }).selectOption('one');
  return { id, text };
}

test('records captured annotation synteny, retains accepted evidence on cancellation and verifies archives after reload', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', request => requests.push(`${request.url()} ${request.postData() ?? ''}`));
  const ids = await page.evaluate(() => (window as unknown as WorkflowFixture).addSyntenySources());
  await start(page);
  const run = page.getByRole('button', { name: 'Run and record annotation synteny', exact: true });
  await page.getByLabel('Workflow synteny reference', { exact: true }).selectOption(ids[1]);
  await expect(run).toBeDisabled(); // The initial FASTA query has no annotations.
  await page.getByLabel('Workflow genome', { exact: true }).selectOption(ids[0]);
  await expect(run).toBeEnabled(); await run.click(); await recorded(page, 1);
  const region = page.getByRole('region', { name: 'Recorded annotation synteny results', exact: true });
  await expect(region).toContainText('synteny-query → synteny-reference');
  await expect(region).toContainText('3 query rows × 3 reference rows');
  const pair = await parseAnalysisRecord(await download(page, 'Export workflow analysis'));
  const result = pair.fields.synteny.value as unknown as SyntenyExperimentResult;
  expect(result.heatmap.values).toEqual([0, 0, 1, 0, 1, 0, 1, 0, 0]);
  expect(result.blocksBp).toEqual([{ startIdxQuery: 0, endIdxQuery: 2, startIdxReference: 0, endIdxReference: 2,
    startBpQuery: 0, endBpQuery: 50, startBpReference: 0, endBpReference: 50, score: 1, orientation: 'reverse' }]);
  expect(pair.inputs.map(row => row.id)).toEqual(['query', 'reference']);
  expect(await download(page, 'Export workflow synteny blocks TSV')).toContain('\t0\t50\t0\t50\treverse\t1\n');
  const matrix = await download(page, 'Export workflow synteny matrix TSV');
  expect(matrix.trim().split('\n').filter(row => !row.startsWith('#'))).toHaveLength(10);
  expect(await download(page, 'Export workflow synteny annotations TSV')).toContain('terminase');
  await page.getByLabel('Workflow synteny reference', { exact: true }).selectOption(ids[0]);
  await expect(region).toContainText('synteny-query → synteny-reference');
  await page.evaluate(() => { (window as unknown as WorkflowFixture).holdWorkflowReply = true; });
  await run.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as WorkflowFixture).workflowReplyHeld)).toBe(true);
  await page.getByRole('button', { name: 'Cancel workflow', exact: true }).click();
  await page.evaluate(() => (window as unknown as WorkflowFixture).releaseWorkflowReply());
  await recorded(page, 1);
  await expect(page.getByTestId('workflow-result')).toHaveAttribute('data-result-id', pair.resultId);
  await run.click(); await recorded(page, 2);
  const self = await parseAnalysisRecord(await download(page, 'Export workflow analysis'));
  expect((self.fields.synteny.value as unknown as SyntenyExperimentResult).heatmap.values).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  await page.getByRole('button', { name: 'Stop workflow recording', exact: true }).click();
  const tape = parseCommandTape(await download(page, 'Export research workflow'));
  expect(tape.commands.map(command => command.actionId)).toEqual(['overlay.synteny', 'overlay.synteny']);
  expect(tape.commands[0].parameters).toMatchObject({ contentId: ids[0], comparisonContentId: ids[1], settings: pair.parameters });
  await page.getByLabel('Workflow replay repetitions', { exact: true }).fill('2');
  await page.getByRole('button', { name: 'Replay and retain all results', exact: true }).click();
  await expect(page.getByTestId('workflow-results-status')).toContainText('Every command completed');
  const archive = await download(page, 'Export complete workflow results JSON');
  expect((await parseWorkflowResults(archive)).records).toEqual([pair, self]);
  await page.reload();
  await page.evaluate(() => (window as unknown as WorkflowFixture).addSyntenySources());
  await page.getByLabel('Load complete workflow results JSON (up to 32 MiB)', { exact: true }).setInputFiles({
    name: 'synteny-results.json', mimeType: 'application/json', buffer: Buffer.from(archive),
  });
  await expect(page.getByTestId('workflow-results-review')).toContainText('2 distinct analyses and 2 repetitions');
  await expect(page.getByTestId('workflow-result')).toHaveCount(0);
  await page.getByRole('button', { name: 'Replay and verify loaded complete results', exact: true }).click();
  await expect(page.getByTestId('workflow-results-status')).toContainText('Every command completed');
  expect(await download(page, 'Export complete workflow results JSON')).toBe(archive);
  await expect(page.getByTestId('workflow-result')).toHaveAttribute('data-result-id', self.resultId);
  expect(requests.join('\n')).not.toContain('ACGT'.repeat(15));
});

test('records RNA interval structures, preserves accepted source on cancellation and verifies the archive after reload', async ({ page }) => {
  await start(page);
  await page.getByLabel('Workflow RNA end (inclusive)', { exact: true }).fill('6');
  await page.getByLabel('Workflow RNA window (bases)', { exact: true }).fill('6');
  await page.getByLabel('Workflow RNA step (bases)', { exact: true }).fill('6');
  await page.getByLabel('Workflow RNA minimum loop (bases)', { exact: true }).fill('0');
  await page.getByRole('checkbox', { name: 'Allow GU wobble in workflow RNA folds', exact: true }).uncheck();
  await page.getByRole('button', { name: 'Run and record RNA pairing', exact: true }).click();
  await recorded(page, 1);
  const region = page.getByRole('region', { name: 'Recorded RNA pairing results', exact: true });
  const row = page.getByRole('table', { name: 'Recorded RNA window structures', exact: true }).locator('tbody tr').first();
  // GAATTC: with zero intervening-loop length, the three canonical nested
  // pairs cover all six bases. No solution can contain a fourth pair.
  await expect(row.locator('td')).toHaveText(['[0, 6)', '3', '-3', '((()))']);
  const record = await parseAnalysisRecord(await download(page, 'Export workflow analysis'));
  const analysis = record.fields.analysis.value as unknown as RNAStructureAnalysis;
  expect(analysis.windows[0].pairs).toEqual([[0, 5], [1, 4], [2, 3]]);
  expect(analysis.windows[0].sequence).toBe('GAAUUC');
  const table = await download(page, 'Export workflow RNA windows TSV');
  expect(table).toContain('\tgenome-forward\t+\t0\t6\t0\t6\t3\t-3\t((()))\tGAAUUC\t');
  await page.getByLabel('Workflow RNA strand', { exact: true }).selectOption('-');
  await expect(region).toContainText('strand +');
  await page.evaluate(() => { (window as unknown as WorkflowFixture).holdWorkflowReply = true; });
  await page.getByRole('button', { name: 'Run and record RNA pairing', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as WorkflowFixture).workflowReplyHeld)).toBe(true);
  await page.getByRole('button', { name: 'Cancel workflow', exact: true }).click();
  await page.evaluate(() => (window as unknown as WorkflowFixture).releaseWorkflowReply());
  await recorded(page, 1);
  await expect(page.getByTestId('workflow-result')).toHaveAttribute('data-result-id', record.resultId);
  await page.getByRole('button', { name: 'Stop workflow recording', exact: true }).click();
  await page.getByLabel('Workflow replay repetitions', { exact: true }).fill('2');
  await page.getByRole('button', { name: 'Replay and retain all results', exact: true }).click();
  await expect(page.getByTestId('workflow-results-status')).toContainText('Every command completed');
  const archive = await download(page, 'Export complete workflow results JSON');
  expect((await parseWorkflowResults(archive)).records).toEqual([record]);
  await page.reload();
  await page.getByLabel('Load complete workflow results JSON (up to 32 MiB)', { exact: true }).setInputFiles({
    name: 'rna-results.json', mimeType: 'application/json', buffer: Buffer.from(archive),
  });
  await expect(page.getByTestId('workflow-results-review')).toContainText('1 distinct analyses and 2 repetitions');
  await expect(page.getByTestId('workflow-result')).toHaveCount(0);
  await page.getByRole('button', { name: 'Replay and verify loaded complete results', exact: true }).click();
  await expect(page.getByTestId('workflow-results-status')).toContainText('Every command completed');
  expect(await download(page, 'Export complete workflow results JSON')).toBe(archive);
  await expect(row.locator('td')).toHaveText(['[0, 6)', '3', '-3', '((()))']);
});

test('records sourced spacer evidence and missing host coverage, then verifies the complete archive after reload', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', request => requests.push(`${request.url()} ${request.postData() ?? ''}`));
  const fixture = await configureSpacers(page);
  const run = page.getByRole('button', { name: 'Run and record spacer comparison', exact: true });
  await page.getByLabel('Workflow spacer maximum substitutions', { exact: true }).fill('');
  await expect(run).toBeDisabled();
  await page.getByLabel('Workflow spacer maximum substitutions', { exact: true }).fill('0');
  await run.click(); await recorded(page, 1);
  const result = page.getByRole('region', { name: 'Recorded spacer results', exact: true });
  const rows = page.getByRole('table', { name: 'Recorded spacer matches', exact: true }).locator('tbody tr');
  await expect(page.getByTestId('workflow-spacer-outcome')).toContainText('Sequence matches found');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).locator('td').nth(2)).toHaveText('[4,24) +');
  await expect(rows.nth(1).locator('td').nth(2)).toHaveText('[34,54) -');
  await expect(rows.nth(1).locator('td').nth(4)).toContainText('matched: AGG');
  await expect(result).toContainText('1/2 reference records searched');
  await expect(result.locator('b')).toHaveCount(0);
  const original = await parseAnalysisRecord(await download(page, 'Export workflow analysis'));
  expect(original.fields.matches.coverage).toEqual({ available: 1, total: 2, unit: 'records' });
  expect((original.fields.matches.value as unknown as ReferenceSpacerHit[]).map(hit => [hit.start, hit.end, hit.strand, hit.pam.status])).toEqual([
    [4, 24, '+', 'matched'], [34, 54, '-', 'matched'],
  ]);
  expect(original.inputs[0].data).toMatchObject({ sequence: SPACER_DNA, topology: 'linear', source: 'local' });
  expect(original.inputs[1].data).toEqual(SPACER_LIBRARY);

  await page.getByLabel('Workflow spacer host scope', { exact: true }).selectOption('two');
  await expect(result).toContainText('host scope: synthetic:one');
  expect((await parseAnalysisRecord(await download(page, 'Export workflow analysis'))).resultId).toBe(original.resultId);
  await run.click(); await recorded(page, 2);
  await expect(page.getByTestId('workflow-spacer-outcome')).toContainText('Nothing was searched');
  await expect(rows).toHaveCount(0); await expect(result).toContainText('0/0 reference records searched');
  const missing = await parseAnalysisRecord(await download(page, 'Export workflow analysis'));
  await page.getByRole('button', { name: 'Stop workflow recording', exact: true }).click();
  const tapeText = await download(page, 'Export research workflow'), tape = parseCommandTape(tapeText);
  expect(tape.commands.map(command => command.actionId)).toEqual(['overlay.crispr', 'overlay.crispr']);
  expect(tape.commands[0].parameters).toEqual({ contentId: fixture.id, libraryText: fixture.text, topology: 'linear', hostId: 'one', maxMismatches: 0 });
  expect(await page.getByRole('list', { name: 'Recorded workflow commands', exact: true }).textContent()).not.toContain('synthetic:array');

  await page.getByLabel('Workflow replay repetitions', { exact: true }).fill('2');
  await page.getByRole('button', { name: 'Replay and retain all results', exact: true }).click();
  await expect(page.getByTestId('workflow-complete-results')).toContainText('4 executions · 2 distinct analyses');
  const archiveText = await download(page, 'Export complete workflow results JSON'), archive = await parseWorkflowResults(archiveText);
  expect(archive.records.map(record => record.resultId)).toEqual([original.resultId, missing.resultId]);
  await page.getByLabel('Inspect workflow execution', { exact: true }).selectOption('1');
  await expect(rows).toHaveCount(2); expect((await parseAnalysisRecord(await download(page, 'Export workflow analysis'))).resultId).toBe(original.resultId);
  await page.reload();
  await page.getByLabel('Load complete workflow results JSON (up to 32 MiB)', { exact: true }).setInputFiles({
    name: 'spacer-results.json', mimeType: 'application/json', buffer: Buffer.from(archiveText),
  });
  await expect(page.getByTestId('workflow-results-review')).toContainText('2 distinct analyses and 2 repetitions');
  await expect(page.getByTestId('workflow-result')).toHaveCount(0);
  await page.getByRole('button', { name: 'Replay and verify loaded complete results', exact: true }).click();
  await expect(page.getByTestId('workflow-results-status')).toContainText('Every command completed');
  expect(await download(page, 'Export complete workflow results JSON')).toBe(archiveText);

  // Valid hashes are insufficient: change a retained output and its matching
  // tape expectation, then require the browser worker to reject the invention.
  const changed = await parseWorkflowResults(archiveText), fields = structuredClone(changed.records[0].fields);
  (fields.matches.value as unknown as ReferenceSpacerHit[])[0].start = 123;
  changed.records[0] = await createAnalysisRecord({ ...changed.records[0], fields });
  const forgedTape = parseCommandTape(changed.tapeJson), forged = changed.records[0];
  forgedTape.commands[0].expected = analysisJson({ method: forged.method, cacheKey: forged.cacheKey, resultId: forged.resultId });
  changed.tapeJson = serializeCommandTape(forgedTape);
  await page.getByLabel('Load complete workflow results JSON (up to 32 MiB)', { exact: true }).setInputFiles({
    name: 'forged-spacer-results.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(changed)),
  });
  await expect(page.getByTestId('workflow-results-review')).toContainText('2 distinct analyses and 2 repetitions');
  await page.getByRole('button', { name: 'Replay and verify loaded complete results', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Step 1 (overlay.crispr)');
  await expect(page.getByRole('alert')).toContainText('differs');
  expect(await download(page, 'Export complete workflow results JSON')).toBe(archiveText);
  expect(requests.some(request => request.includes(SPACER_DNA) || request.includes('private-workflow-spacers') || request.includes('literal host'))).toBe(false);
});

test('bounds spacer drafts and never records cancelled or stale genome worker results', async ({ page }) => {
  await configureSpacers(page);
  const run = page.getByRole('button', { name: 'Run and record spacer comparison', exact: true });
  await run.click(); await recorded(page, 1);
  const accepted = await page.getByTestId('workflow-result').getAttribute('data-result-id');
  await page.getByLabel('Workflow spacer genome topology', { exact: true }).selectOption('circular');
  await expect(run).toBeDisabled(); await expect(page.getByTestId('workflow-spacer-draft-error')).toContainText('conflicts with the source annotation');
  await page.getByLabel('Workflow spacer genome topology', { exact: true }).selectOption('linear');
  await page.getByLabel('Workflow spacer reference library JSON', { exact: true }).setInputFiles({
    name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{"format":"wrong"}'),
  });
  await expect(page.getByRole('alert')).toContainText('Unsupported spacer library');
  await expect(page.getByTestId('workflow-result')).toHaveAttribute('data-result-id', accepted!);
  await page.getByLabel('Workflow spacer reference library JSON', { exact: true }).setInputFiles({
    name: 'oversize.json', mimeType: 'application/json', buffer: Buffer.alloc(2 * 1024 * 1024 + 1, ' '),
  });
  await expect(page.getByRole('alert')).toContainText('2 MiB limit');
  await recorded(page, 1);
  await page.getByLabel('Workflow spacer maximum substitutions', { exact: true }).fill('1');
  await page.evaluate(() => { (window as unknown as WorkflowFixture).holdWorkflowReply = true; });
  await run.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as WorkflowFixture).workflowReplyHeld)).toBe(true);
  await page.getByRole('button', { name: 'Cancel workflow', exact: true }).click();
  await page.evaluate(() => (window as unknown as WorkflowFixture).releaseWorkflowReply());
  await recorded(page, 1); await expect(page.getByTestId('workflow-result')).toHaveAttribute('data-result-id', accepted!);
  await page.evaluate(() => { (window as unknown as WorkflowFixture).holdWorkflowReply = true; (window as unknown as WorkflowFixture).workflowReplyHeld = false; });
  await run.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as WorkflowFixture).workflowReplyHeld)).toBe(true);
  await page.evaluate(() => { (window as unknown as WorkflowFixture).removeWorkflowComparison(); (window as unknown as WorkflowFixture).releaseWorkflowReply(); });
  await expect(page.getByRole('alert')).toContainText('Missing local genome');
  await recorded(page, 1); await expect(page.getByTestId('workflow-result')).toHaveAttribute('data-result-id', accepted!);
});

test('records actual mosaic evidence, preserves accepted source labels through draft edits and round-trips all executions', async ({ page }) => {
  await start(page); await configureMosaic(page);
  await page.getByRole('button', { name: 'Run and record mosaic similarity', exact: true }).click();
  await recorded(page, 1);
  const accepted = await page.getByTestId('workflow-result').getAttribute('data-result-id');
  const result = page.getByRole('region', { name: 'Recorded mosaic results', exact: true });
  const row = page.getByRole('table', { name: 'Recorded mosaic window evidence', exact: true }).locator('tbody tr').first();
  // Independent canonical sets: GAATTCAA={GA,AA,AT,CA}; CCAATTAA={CC,CA,AA,AT,TA}.
  // Their intersection has three words and their union has six.
  await expect(row.locator('td').nth(0)).toHaveText('[0, 8)');
  await expect(row.locator('td').nth(1)).toHaveText('matched');
  await expect(row.locator('td').nth(2)).toContainText('column');
  await expect(row.locator('td').nth(3)).toHaveText('0.500000');
  const contentIds = await page.evaluate(() => (window as unknown as WorkflowFixture).workflowIds);
  await page.getByLabel('Workflow genome', { exact: true }).selectOption(contentIds[1]);
  await expect(result).toContainText('Analyzed query: row');
  await expect(page.getByTestId('workflow-result')).toHaveAttribute('data-result-id', accepted!);
  await page.getByLabel('Workflow genome', { exact: true }).selectOption(contentIds[0]);
  await configureMosaic(page);
  await page.getByLabel('Workflow mosaic minimum similarity', { exact: true }).fill('1');
  await page.getByRole('button', { name: 'Run and record mosaic similarity', exact: true }).click();
  await recorded(page, 2); await expect(row.locator('td').nth(1)).toHaveText('below-threshold');
  await page.getByRole('button', { name: 'Stop workflow recording', exact: true }).click();
  const tapeText = await download(page, 'Export research workflow'), tape = parseCommandTape(tapeText);
  expect(tape.commands.map(command => command.actionId)).toEqual(['overlay.mosaicRadar', 'overlay.mosaicRadar']);
  expect(tape.commands[0].parameters).toEqual({ queryContentId: contentIds[0], referenceContentIds: [contentIds[1]],
    options: { k: 2, window: 200, step: 100, minSimilarity: 0, maxReferences: 1, topN: 1 } });
  await page.getByLabel('Workflow replay repetitions', { exact: true }).fill('2');
  await page.getByRole('button', { name: 'Replay and retain all results', exact: true }).click();
  await expect(page.getByTestId('workflow-complete-results')).toContainText('4 executions · 2 distinct analyses');
  const archiveText = await download(page, 'Export complete workflow results JSON');
  const archive = await parseWorkflowResults(archiveText);
  await page.getByLabel('Inspect workflow execution', { exact: true }).selectOption('3');
  await expect(page.getByTestId('workflow-result')).toHaveAttribute('data-result-id', accepted!);
  expect(await parseAnalysisRecord(await download(page, 'Export workflow analysis'))).toEqual(workflowAnalysisAt(archive, 1));
  const tsv = await download(page, 'Export workflow mosaic windows TSV');
  expect(tsv).toContain(accepted!); expect(tsv).toContain('\tmatched\t0.5\t');
  expect(tsv).not.toContain('GAATTCAA'); expect(tsv).not.toContain('CCAATTAA');
  for (const section of ['segments', 'switches']) expect(await download(page, `Export workflow mosaic ${section} TSV`)).toContain(accepted!);
  await page.reload();
  await page.getByLabel('Load complete workflow results JSON (up to 32 MiB)', { exact: true }).setInputFiles({ name: 'mosaic-results.json', mimeType: 'application/json', buffer: Buffer.from(archiveText) });
  await expect(page.getByTestId('workflow-results-review')).toContainText('2 distinct analyses and 2 repetitions');
  await expect(page.getByTestId('workflow-result')).toHaveCount(0);
  await page.getByRole('button', { name: 'Replay and verify loaded complete results', exact: true }).click();
  await expect(page.getByTestId('workflow-results-status')).toContainText('Every command completed');
  expect(await download(page, 'Export complete workflow results JSON')).toBe(archiveText);
});

test('never records a cancelled mosaic calculation or accepts a reference removed while its worker reply is pending', async ({ page }) => {
  await start(page); await configureMosaic(page);
  await page.getByRole('button', { name: 'Run and record mosaic similarity', exact: true }).click();
  await recorded(page, 1);
  const accepted = await page.getByTestId('workflow-result').getAttribute('data-result-id');
  await page.getByLabel('Workflow mosaic minimum similarity', { exact: true }).fill('1');
  await page.evaluate(() => { (window as unknown as WorkflowFixture).holdWorkflowReply = true; });
  await page.getByRole('button', { name: 'Run and record mosaic similarity', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as WorkflowFixture).workflowReplyHeld)).toBe(true);
  await page.getByRole('button', { name: 'Cancel workflow', exact: true }).click();
  await page.evaluate(() => (window as unknown as WorkflowFixture).releaseWorkflowReply());
  await recorded(page, 1); await expect(page.getByTestId('workflow-result')).toHaveAttribute('data-result-id', accepted!);
  await page.evaluate(() => { (window as unknown as WorkflowFixture).holdWorkflowReply = true; (window as unknown as WorkflowFixture).workflowReplyHeld = false; });
  await page.getByRole('button', { name: 'Run and record mosaic similarity', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as WorkflowFixture).workflowReplyHeld)).toBe(true);
  await page.evaluate(() => { (window as unknown as WorkflowFixture).removeWorkflowComparison(); (window as unknown as WorkflowFixture).releaseWorkflowReply(); });
  await expect(page.getByRole('alert')).toContainText('Missing local genome');
  await recorded(page, 1); await expect(page.getByTestId('workflow-result')).toHaveAttribute('data-result-id', accepted!);
});

test('records self plot, circular digest and ordered comparison, then reloads and replays the actual browser tape', async ({ page }) => {
  const saved = await captureMixed(page), tape = parseCommandTape(saved.tape);
  expect(tape.commands.map(command => command.actionId)).toEqual(['overlay.dotPlot', 'overlay.gel', 'overlay.dotPlot']);
  expect(tape.commands[0].parameters).toMatchObject({ comparisonContentId: null, bins: 2, window: 2 });
  expect(tape.commands[1].parameters).toMatchObject({ enzymes: ['EcoRI'], topology: 'circular' });
  await page.reload();
  await page.getByLabel('Load research workflow JSON', { exact: true }).setInputFiles({ name: 'workflow.json', mimeType: 'application/json', buffer: Buffer.from(saved.tape) });
  await expect(page.getByTestId('workflow-status')).toContainText('3 recorded commands');
  await page.getByRole('button', { name: 'Replay research workflow', exact: true }).click();
  await expect(page.getByTestId('workflow-status')).toContainText('idle · 3 recorded commands · 3/3 replay commands complete');
  await expect(page.getByTestId('workflow-result')).toHaveAttribute('data-result-id', saved.pairId!);
  const record = await parseAnalysisRecord(await download(page, 'Export workflow analysis'));
  expect(record.fields.direct.value).toEqual([0, 0.5, 0, 1]);
  expect(record.fields.inverted.value).toEqual([0.5, 0, 0, 0]);
  expect(record.inputs.map(input => input.id)).toEqual(['rowSequence', 'columnSequence']);
  const tsv = await download(page, 'Export workflow dot-plot TSV');
  expect(tsv).not.toContain('GAATTCAA'); expect(tsv).not.toContain('CCAATTAA');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('stops at a forged later digest result without applying the remaining comparison', async ({ page }) => {
  const saved = await captureMixed(page), tape = parseCommandTape(saved.tape);
  (tape.commands[1].expected as { resultId: string }).resultId = '0'.repeat(64);
  await page.getByLabel('Load research workflow JSON', { exact: true }).setInputFiles({ name: 'changed.json', mimeType: 'application/json', buffer: Buffer.from(serializeCommandTape(tape)) });
  await expect(page.getByTestId('workflow-status')).toContainText('0/3');
  await page.getByRole('button', { name: 'Replay research workflow', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Step 2 (overlay.gel)');
  await expect(page.getByTestId('workflow-status')).toContainText('1/3 replay commands complete');
  await expect(page.getByTestId('workflow-result')).toHaveAttribute('data-result-id', saved.selfId!);
});

test('does not record a late real result after cancellation or substitute self comparison for a removed reference', async ({ page }) => {
  await start(page);
  await page.getByLabel('Workflow digest topology', { exact: true }).selectOption('circular');
  await page.getByRole('button', { name: 'Run and record restriction digest', exact: true }).click();
  await recorded(page, 1);
  const accepted = await page.getByTestId('workflow-result').getAttribute('data-result-id');
  const column = await page.evaluate(() => (window as unknown as WorkflowFixture).workflowIds[1]);
  await page.getByLabel('Workflow dot-plot comparison', { exact: true }).selectOption(column);
  await page.evaluate(() => { (window as unknown as WorkflowFixture).holdWorkflowReply = true; });
  await page.getByRole('button', { name: 'Run and record dot plot', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as WorkflowFixture).workflowReplyHeld)).toBe(true);
  await page.getByRole('button', { name: 'Cancel workflow', exact: true }).click();
  await page.evaluate(() => (window as unknown as WorkflowFixture).releaseWorkflowReply());
  await recorded(page, 1);
  await expect(page.getByTestId('workflow-result')).toHaveAttribute('data-result-id', accepted!);
  await page.evaluate(() => (window as unknown as WorkflowFixture).removeWorkflowComparison());
  await expect(page.getByLabel('Workflow dot-plot comparison', { exact: true })).toHaveValue(column);
  await expect(page.getByRole('button', { name: 'Run and record dot plot', exact: true })).toBeDisabled();
  await expect(page.getByText('A missing comparison is never replaced by a self plot.', { exact: false })).toBeVisible();
  await expect(page.getByTestId('workflow-result')).toHaveAttribute('data-result-id', accepted!);
});

test('retains every browser analysis, selects earlier executions and exports their original records', async ({ page }) => {
  const saved = await captureMixed(page);
  await page.getByLabel('Workflow replay repetitions', { exact: true }).fill('2');
  await page.getByRole('button', { name: 'Replay and retain all results', exact: true }).click();
  await expect(page.getByTestId('workflow-complete-results')).toContainText('6 executions · 3 distinct analyses');
  await expect(page.getByTestId('workflow-results-status')).toContainText('Every command completed');
  const content = await download(page, 'Export complete workflow results JSON'), archive = await parseWorkflowResults(content);
  expect(archive.repetitions).toBe(2); expect(archive.records).toHaveLength(3);
  await page.getByLabel('Inspect workflow execution', { exact: true }).selectOption('1');
  await expect(page.getByTestId('workflow-result')).toHaveAttribute('data-result-id', saved.selfId!);
  const exported = await parseAnalysisRecord(await download(page, 'Export workflow analysis'));
  expect(exported).toEqual(workflowAnalysisAt(archive, 1));
  await page.getByLabel('Inspect workflow execution', { exact: true }).selectOption('5');
  const digest = await parseAnalysisRecord(await download(page, 'Export workflow analysis'));
  expect(digest.fields.cutSites.value).toEqual([1]);
  expect(digest.fields.fragments.value).toEqual([{ start: 1, end: 1, length: 8, wrapsOrigin: true }]);
  await page.getByLabel('Inspect workflow execution', { exact: true }).selectOption('6');
  await expect(page.getByTestId('workflow-result')).toHaveAttribute('data-result-id', saved.pairId!);
  expect(await download(page, 'Export complete workflow results JSON')).toBe(content);
});

test('reviews an exported complete run without executing, then verifies all its original repetitions', async ({ page }) => {
  await captureMixed(page);
  await page.getByRole('button', { name: 'Replay and retain all results', exact: true }).click();
  await expect(page.getByTestId('workflow-results-status')).toContainText('Every command completed');
  const content = await download(page, 'Export complete workflow results JSON');
  await page.reload();
  await page.getByLabel('Load complete workflow results JSON (up to 32 MiB)', { exact: true }).setInputFiles({ name: 'results.json', mimeType: 'application/json', buffer: Buffer.from(content) });
  await expect(page.getByTestId('workflow-results-review')).toContainText('3 distinct analyses and 1 repetitions');
  await expect(page.getByTestId('workflow-complete-results')).toHaveCount(0);
  await expect(page.getByTestId('workflow-result')).toHaveCount(0);
  await expect(page.getByTestId('workflow-status')).toContainText('0/3');
  await page.getByRole('button', { name: 'Replay and verify loaded complete results', exact: true }).click();
  await expect(page.getByTestId('workflow-results-status')).toContainText('Every command completed');
  expect(await download(page, 'Export complete workflow results JSON')).toBe(content);
});

test('inspects and saves loaded claims separately from verified runs, then reopens both snapshot kinds without execution', async ({ page }) => {
  await captureMixed(page);
  const commandsLibrary = page.getByLabel('Saved command workflows', { exact: true });
  await commandsLibrary.locator('summary').click();
  await commandsLibrary.getByLabel('Snapshot name', { exact: true }).fill('Recorded command tape');
  await commandsLibrary.getByRole('button', { name: 'Save snapshot locally', exact: true }).click();
  await expect(commandsLibrary.getByRole('status')).toContainText('Saved an immutable local snapshot');
  const tapeSnapshotId = await commandsLibrary.getByLabel('Saved snapshot', { exact: true }).inputValue();

  await page.getByLabel('Workflow replay repetitions', { exact: true }).fill('2');
  await page.getByRole('button', { name: 'Replay and retain all results', exact: true }).click();
  await expect(page.getByTestId('workflow-results-status')).toContainText('Every command completed');
  const original = await download(page, 'Export complete workflow results JSON');
  const resultsLibrary = page.getByLabel('Saved complete workflow results', { exact: true });
  await page.getByRole('combobox', { name: 'Complete results snapshot source', exact: true }).selectOption('verified');
  await resultsLibrary.locator('summary').click();
  await resultsLibrary.getByLabel('Snapshot name', { exact: true }).fill('Verified reference output');
  await resultsLibrary.getByRole('button', { name: 'Save snapshot locally', exact: true }).click();
  await expect(resultsLibrary.getByRole('status')).toContainText('Saved an immutable local snapshot');
  const verifiedSnapshotId = await resultsLibrary.getByLabel('Saved snapshot', { exact: true }).inputValue();

  // Deliberately forge a numerical value and independently recompute the record
  // hash and tape binding. Integrity must pass; numerical replay must fail.
  const forged = await parseWorkflowResults(original);
  expect((forged.records[0].fields.direct.value as number[])[0]).toBe(1);
  (forged.records[0].fields.direct.value as number[])[0] = 0.125;
  forged.records[0] = await createAnalysisRecord(forged.records[0]);
  const tape = parseCommandTape(forged.tapeJson), changed = forged.records[0];
  tape.commands[0].expected = analysisJson({ method: changed.method, cacheKey: changed.cacheKey, resultId: changed.resultId });
  forged.tapeJson = serializeCommandTape(tape);
  const loaded = ' \n' + JSON.stringify(forged) + '\r\n';
  await page.getByLabel('Load complete workflow results JSON (up to 32 MiB)', { exact: true }).setInputFiles({
    name: 'loaded-claims.json', mimeType: 'application/json', buffer: Buffer.from(loaded),
  });
  await expect(page.getByTestId('workflow-results-review')).toContainText('numerical results not recomputed');
  await expect(page.getByTestId('workflow-loaded-analysis')).toHaveCount(0);
  await expect(page.getByTestId('workflow-status')).toContainText('0/3 replay commands complete');
  await page.getByRole('combobox', { name: 'Inspect loaded workflow execution', exact: true }).selectOption('4');
  await expect(page.getByTestId('workflow-loaded-results')).toContainText('Loaded execution 4, repetition 2, step 1');
  await page.getByRole('combobox', { name: 'Inspect loaded analysis field', exact: true }).selectOption('direct');
  await expect(page.getByTestId('workflow-loaded-field')).toContainText('0.125');
  expect(await parseAnalysisRecord(await download(page, 'Export loaded execution analysis JSON'))).toEqual(workflowAnalysisAt(forged, 4));
  expect(await download(page, 'Export loaded original results JSON')).toBe(loaded);
  expect(await download(page, 'Export complete workflow results JSON')).toBe(original);
  await page.getByRole('button', { name: 'Replay and verify loaded complete results', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Step 1 (overlay.dotPlot)');
  await expect(page.getByTestId('workflow-loaded-field')).toContainText('0.125');
  expect(await download(page, 'Export loaded original results JSON')).toBe(loaded);
  expect(await download(page, 'Export complete workflow results JSON')).toBe(original);

  await resultsLibrary.getByLabel('Snapshot name', { exact: true }).fill('Loaded original claims');
  await expect(page.getByRole('combobox', { name: 'Complete results snapshot source', exact: true })).toHaveValue('loaded');
  await resultsLibrary.getByRole('button', { name: 'Save snapshot locally', exact: true }).click();
  await expect(resultsLibrary.getByRole('status')).toContainText('Saved an immutable local snapshot');
  const loadedSnapshotId = await resultsLibrary.getByLabel('Saved snapshot', { exact: true }).inputValue();
  const incomplete = structuredClone(forged); incomplete.records.pop();
  await page.getByLabel('Load complete workflow results JSON (up to 32 MiB)', { exact: true }).setInputFiles({
    name: 'incomplete.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(incomplete)),
  });
  await expect(page.getByRole('alert')).toContainText('missing analyses');
  expect(await download(page, 'Export loaded original results JSON')).toBe(loaded);
  expect(await download(page, 'Export complete workflow results JSON')).toBe(original);

  await page.reload();
  await commandsLibrary.locator('summary').click();
  await commandsLibrary.getByLabel('Saved snapshot', { exact: true }).selectOption(tapeSnapshotId);
  await commandsLibrary.getByRole('button', { name: 'Open saved snapshot', exact: true }).click();
  await expect(commandsLibrary.getByRole('status')).toContainText('No recorded commands were run');
  await expect(page.getByTestId('workflow-status')).toContainText('0/3 replay commands complete');
  await expect(page.getByTestId('workflow-loaded-results')).toHaveCount(0);
  await expect(page.getByTestId('workflow-complete-results')).toHaveCount(0);

  // Inspection also works without admitting the archived source genomes.
  await page.evaluate(() => (window as unknown as WorkflowFixture).removeWorkflowComparison());
  await resultsLibrary.locator('summary').click();
  for (const [id, exact, value] of [[verifiedSnapshotId, original, 1], [loadedSnapshotId, loaded, 0.125]] as const) {
    await resultsLibrary.getByLabel('Saved snapshot', { exact: true }).selectOption(id);
    await resultsLibrary.getByRole('button', { name: 'Open saved snapshot', exact: true }).click();
    await expect(resultsLibrary.getByRole('status')).toContainText('numerical results have not been recomputed');
    await expect(page.getByTestId('workflow-loaded-analysis')).toHaveCount(0);
    await expect(page.getByTestId('workflow-complete-results')).toHaveCount(0);
    await expect(page.getByTestId('workflow-result')).toHaveCount(0);
    await expect(page.getByTestId('workflow-status')).toContainText('0/3 replay commands complete');
    await page.getByRole('combobox', { name: 'Inspect loaded workflow execution', exact: true }).selectOption('1');
    const record = await parseAnalysisRecord(await download(page, 'Export loaded execution analysis JSON'));
    expect((record.fields.direct.value as number[])[0]).toBe(value);
    expect(await download(page, 'Export loaded original results JSON')).toBe(exact);
    expect(await page.evaluate(() => (window as unknown as WorkflowFixture).workflowReplyHeld ?? false)).toBe(false);
  }
});

test('inspects navigation-only loaded archives without fabricating an analysis or moving the explorer', async ({ page }) => {
  const { genomes } = await importLocalGenomes({ name: 'navigation.fa', text: '>private-view\nAACC\n' });
  const genome = genomes[0], view = { contentId: genome.phage.localGenome!.contentId, geneId: null,
    scrollPosition: 1, viewMode: 'dna', readingFrame: 0 };
  const tapeJson = serializeCommandTape({ format: 'phage-explorer-commands', version: 1, name: 'Only navigation',
    context: { bundle: exportLocalGenomeBundle(genomes) }, commands: [{
      actionId: 'nav.goto', parameters: view, expected: analysisJson({ view, sequenceSha256: genome.phage.localGenome!.sequenceSha256 }),
    }] });
  const content = ' \n' + JSON.stringify({ format: 'phage-explorer-workflow-results', version: 1, tapeJson, repetitions: 2, records: [] }) + '\n';
  await page.getByLabel('Load complete workflow results JSON (up to 32 MiB)', { exact: true }).setInputFiles({
    name: 'navigation-results.json', mimeType: 'application/json', buffer: Buffer.from(content),
  });
  await expect(page.getByTestId('workflow-results-review')).toContainText('0 distinct analyses and 2 repetitions');
  await page.getByRole('combobox', { name: 'Inspect loaded workflow execution', exact: true }).selectOption('2');
  await expect(page.getByTestId('workflow-loaded-navigation')).toContainText('has no analysis to display or export');
  await expect(page.getByTestId('workflow-loaded-analysis')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Export loaded execution analysis JSON', exact: true })).toHaveCount(0);
  await expect(page.getByTestId('workflow-view')).toHaveCount(0);
  await expect(page.getByTestId('workflow-complete-results')).toHaveCount(0);
  await expect(page.getByTestId('workflow-status')).toContainText('0/1 replay commands complete');
  expect(await download(page, 'Export loaded original results JSON')).toBe(content);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('cancelled replacement and invalid import preserve the accepted complete run', async ({ page }) => {
  await captureMixed(page);
  await page.getByRole('button', { name: 'Replay and retain all results', exact: true }).click();
  await expect(page.getByTestId('workflow-results-status')).toContainText('Every command completed');
  const content = await download(page, 'Export complete workflow results JSON');
  await page.evaluate(() => { (window as unknown as WorkflowFixture).holdWorkflowReply = true; });
  await page.getByRole('button', { name: 'Replay and retain all results', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as WorkflowFixture).workflowReplyHeld)).toBe(true);
  await page.getByRole('button', { name: 'Cancel workflow', exact: true }).click();
  await page.evaluate(() => (window as unknown as WorkflowFixture).releaseWorkflowReply());
  await expect(page.getByTestId('workflow-results-status')).toContainText('Previously accepted complete results are unchanged');
  expect(await download(page, 'Export complete workflow results JSON')).toBe(content);
  const changed = JSON.parse(content); changed.records.pop();
  await page.getByLabel('Load complete workflow results JSON (up to 32 MiB)', { exact: true }).setInputFiles({ name: 'incomplete.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(changed)) });
  await expect(page.getByRole('alert')).toContainText('missing analyses');
  expect(await download(page, 'Export complete workflow results JSON')).toBe(content);
});

test('reviews and computes an imported command plan, preserves completed outputs on cancellation, and verifies the generated workflow', async ({ page }) => {
  const parsed = await importLocalGenomes({ name: 'private-plan.fa', text: '>PLAN_CONTROL\nNNNNGGCCGGGG\n' });
  const contentId = parsed.genomes[0].phage.localGenome!.contentId;
  const plan: CommandPlan = { format: 'phage-explorer-command-plan', version: 1, name: 'Private browser command plan',
    context: { bundle: exportLocalGenomeBundle(parsed.genomes) }, commands: [
      { actionId: 'overlay.gcSkew', parameters: { contentId, windowSize: 4, stepSize: 4 } },
      { actionId: 'overlay.gcSkew', parameters: { contentId, windowSize: 6, stepSize: 6 } },
    ] };
  await page.getByLabel('Review command plan JSON (up to 10 MiB)', { exact: true }).setInputFiles({
    name: 'private-plan.json', mimeType: 'application/json', buffer: Buffer.from(serializeCommandPlan(plan)),
  });
  await expect(page.getByTestId('workflow-plan-review')).toContainText('2 requested commands');
  await expect(page.getByTestId('workflow-plan-review')).toContainText('PLAN_CONTROL');
  await expect(page.getByTestId('workflow-status')).toContainText('0 recorded commands');
  await expect(page.getByTestId('workflow-plan-output')).toHaveCount(0);
  const compute = page.getByRole('button', { name: 'Compute command plan', exact: true });
  await compute.click();
  await expect(page.getByTestId('workflow-plan-output')).toContainText('2 commands');
  await expect(page.getByTestId('workflow-plan-output')).toContainText('pending replay verification');
  await expect(page.getByTestId('workflow-status')).toContainText('0 recorded commands');
  const tape = await download(page, 'Export computed workflow');
  const archiveJson = await download(page, 'Export all computed results');
  const archive = await parseWorkflowResults(archiveJson);
  expect(archive.tapeJson).toBe(tape);
  expect(archive.records).toHaveLength(2);
  expect(archive.records[0].fields.windows.value).toEqual([
    { start: 0, end: 4, g: 0, c: 0, resolvedBases: 0, skew: null, cumulative: 0 },
    { start: 4, end: 8, g: 2, c: 2, resolvedBases: 4, skew: 0, cumulative: 1 },
    { start: 8, end: 12, g: 4, c: 0, resolvedBases: 4, skew: 1, cumulative: 1 },
  ]);

  await page.evaluate(() => { (window as unknown as WorkflowFixture).holdWorkflowReply = true; });
  await compute.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as WorkflowFixture).workflowReplyHeld)).toBe(true);
  await page.getByRole('button', { name: 'Cancel current work', exact: true }).click();
  await page.evaluate(() => (window as unknown as WorkflowFixture).releaseWorkflowReply());
  expect(await download(page, 'Export all computed results')).toBe(archiveJson);

  const missing = structuredClone(plan);
  missing.commands[1].parameters = { contentId: 'f'.repeat(64), windowSize: 6, stepSize: 6 };
  await page.getByLabel('Review command plan JSON (up to 10 MiB)', { exact: true }).setInputFiles({
    name: 'missing-source-plan.json', mimeType: 'application/json', buffer: Buffer.from(serializeCommandPlan(missing)),
  });
  // Missing captured sources now fail during review, before replacing the draft
  // or beginning an analysis; the original completed output remains exact.
  await expect(page.getByRole('alert')).toContainText('Step 2');
  await expect(page.getByTestId('workflow-plan-status')).toContainText('Review failed');
  expect(parseCommandPlan(await download(page, 'Export editable command plan'))).toEqual(plan);
  expect(await download(page, 'Export all computed results')).toBe(archiveJson);

  await page.getByRole('button', { name: 'Load computed workflow for replay', exact: true }).click();
  await expect(page.getByTestId('workflow-status')).toContainText('2 recorded commands');
  await page.getByRole('button', { name: 'Add workflow genomes', exact: true }).click();
  await page.getByRole('button', { name: 'Replay and verify loaded complete results', exact: true }).click();
  await expect(page.getByTestId('workflow-results-status')).toContainText('numerical output was verified');
  expect(await download(page, 'Export complete workflow results JSON')).toBe(archiveJson);
});


test('builds a complete scientific plan from forms without recording or running until explicitly requested', async ({ page }) => {
  const [row, , spacer] = await page.evaluate(() => (window as unknown as WorkflowFixture).workflowIds);
  await page.getByRole('button', { name: 'New plan from local genomes', exact: true }).click();
  await expect(page.getByTestId('workflow-plan-review')).toContainText('0 requested commands');
  const original = parseCommandPlan(await download(page, 'Export editable command plan'));
  for (const name of ['Apply and record view', 'Run and record repeats', 'Run and record CDS analysis', 'Run and record GC skew']) {
    await expect(page.getByRole('button', { name, exact: true })).toBeDisabled();
  }

  await page.getByLabel('Workflow GC-skew window (bp)', { exact: true }).fill('4');
  await page.getByLabel('Workflow GC-skew step (bp)', { exact: true }).fill('4');
  await page.getByRole('button', { name: 'Add GC skew to plan', exact: true }).click();
  await expect(page.getByTestId('workflow-plan-review')).toContainText('1 requested commands');
  await page.getByLabel('Workflow RNA end (inclusive)', { exact: true }).fill('6');
  await page.getByLabel('Workflow RNA window (bases)', { exact: true }).fill('6');
  await page.getByLabel('Workflow RNA step (bases)', { exact: true }).fill('6');
  await page.getByLabel('Workflow RNA minimum loop (bases)', { exact: true }).fill('0');
  await page.getByRole('checkbox', { name: 'Allow GU wobble in workflow RNA folds', exact: true }).uncheck();
  await page.getByRole('button', { name: 'Add RNA pairing to plan', exact: true }).click();
  await expect(page.getByTestId('workflow-plan-review')).toContainText('2 requested commands');

  await page.getByLabel('Workflow genome', { exact: true }).selectOption(spacer);
  const libraryText = JSON.stringify(SPACER_LIBRARY, null, 2);
  await page.getByLabel('Workflow spacer reference library JSON', { exact: true }).setInputFiles({
    name: 'plan-spacers.json', mimeType: 'application/json', buffer: Buffer.from(libraryText),
  });
  await expect(page.getByTestId('workflow-spacer-draft')).toContainText(SPACER_LIBRARY.name);
  await page.getByRole('combobox', { name: 'Workflow spacer host scope', exact: true }).selectOption('one');
  await page.getByRole('button', { name: 'Add spacer comparison to plan', exact: true }).click();
  await expect(page.getByTestId('workflow-plan-review')).toContainText('3 requested commands');
  await expect(page.getByTestId('workflow-status')).toContainText('0 recorded commands');
  await expect(page.getByTestId('workflow-result')).toHaveCount(0);
  await expect(page.getByTestId('workflow-plan-output')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as WorkflowFixture).workflowRequestTypes)).toEqual([
    'plan-review', 'plan-edit', 'plan-edit', 'plan-edit',
  ]);

  const plan = parseCommandPlan(await download(page, 'Export editable command plan'));
  expect(plan.context).toEqual(original.context);
  expect(plan.commands.map(step => step.actionId)).toEqual(['overlay.gcSkew', 'overlay.rnaStructure', 'overlay.crispr']);
  expect(plan.commands.every(step => !Object.hasOwn(step, 'expected'))).toBe(true);
  expect(plan.commands[0].parameters).toEqual({ contentId: row, windowSize: 4, stepSize: 4 });
  expect(plan.commands[1].parameters).toMatchObject({ contentId: row, geneId: null, start: 0, end: 6, strand: '+',
    options: { windowSize: 6, stepSize: 6, minLoopSize: 0, allowWobble: false } });
  expect(plan.commands[2].parameters).toEqual({ contentId: spacer, libraryText, topology: 'linear', hostId: 'one', maxMismatches: 0 });

  await page.getByRole('button', { name: 'Compute command plan', exact: true }).click();
  await expect(page.getByTestId('workflow-plan-output')).toContainText('3 commands');
  const archiveText = await download(page, 'Export all computed results');
  const archive = await parseWorkflowResults(archiveText);
  expect(archive.records[0].fields.windows.value).toEqual([
    { start: 0, end: 4, g: 1, c: 0, resolvedBases: 4, skew: 1, cumulative: 1 },
    { start: 4, end: 8, g: 0, c: 1, resolvedBases: 4, skew: -1, cumulative: 1 },
  ]);
  const rna = archive.records[1].fields.analysis.value as unknown as RNAStructureAnalysis;
  expect(rna.windows[0].sequence).toBe('GAAUUC');
  expect(rna.windows[0].pairs).toEqual([[0, 5], [1, 4], [2, 3]]);
  expect((archive.records[2].fields.matches.value as unknown as ReferenceSpacerHit[])
    .map(hit => [hit.start, hit.end, hit.strand, hit.pam.status])).toEqual([[4, 24, '+', 'matched'], [34, 54, '-', 'matched']]);
  await page.getByRole('button', { name: 'Load computed workflow for replay', exact: true }).click();
  await expect(page.getByTestId('workflow-status')).toContainText('3 recorded commands');
  await page.getByRole('button', { name: 'Replay and verify loaded complete results', exact: true }).click();
  await expect(page.getByTestId('workflow-results-status')).toContainText('numerical output was verified');
  expect(await download(page, 'Export complete workflow results JSON')).toBe(archiveText);
});

test('restores captured plan genomes by explicit review and import before appending forms in a fresh session', async ({ page }) => {
  await page.evaluate(() => (window as unknown as WorkflowFixture).clearWorkflowGenomes());
  const sources = await importLocalGenomes({ name: 'incoming-plan.fa', text: '>PLAN_ONLY [topology=linear]\nNNNNGGCCGGGG\n' });
  const id = sources.genomes[0].phage.localGenome!.contentId;
  const incoming: CommandPlan = {
    format: 'phage-explorer-command-plan', version: 1, name: 'Captured sources from another session',
    context: { bundle: exportLocalGenomeBundle(sources.genomes) }, commands: [],
  };
  await page.getByLabel('Review command plan JSON (up to 10 MiB)', { exact: true }).setInputFiles({
    name: 'incoming-plan.json', mimeType: 'application/json', buffer: Buffer.from(serializeCommandPlan(incoming)),
  });
  await expect(page.getByTestId('workflow-plan-review')).toContainText('PLAN_ONLY');
  await expect(page.getByTestId('workflow-plan-review')).toContainText('0 requested commands');
  const source = page.getByLabel('Workflow genome', { exact: true });
  await expect(source).toBeDisabled();
  await expect(source.locator('option')).toHaveCount(0);
  const accepted = await download(page, 'Export editable command plan');

  const prepare = page.getByRole('button', { name: 'Prepare plan genomes for import', exact: true });
  const add = page.getByRole('button', { name: 'Add workflow genomes', exact: true });
  await prepare.click();
  await expect(add).toBeEnabled();
  await expect(page.getByText('1 bundled genomes validated. Adding them is separate from running any recorded command.', { exact: true })).toBeVisible();
  await expect(source.locator('option')).toHaveCount(0); // Review does not admit or replace live sources.

  // A cancelled reparse must preserve the already accepted genome review.
  await page.evaluate(() => { (window as unknown as WorkflowFixture).holdWorkflowParseReply = true; });
  await prepare.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as WorkflowFixture).workflowReplyHeld)).toBe(true);
  await expect(add).toHaveCount(1);
  await page.getByRole('button', { name: 'Cancel current work', exact: true }).click();
  await page.evaluate(() => (window as unknown as WorkflowFixture).releaseWorkflowReply());
  await expect(add).toBeEnabled();
  await expect(source.locator('option')).toHaveCount(0);
  expect(await download(page, 'Export editable command plan')).toBe(accepted);

  await add.click();
  await expect(source).toBeEnabled();
  await source.selectOption(id);
  await expect(source.locator('option')).toHaveCount(1);
  await page.getByLabel('Workflow GC-skew window (bp)', { exact: true }).fill('4');
  await page.getByLabel('Workflow GC-skew step (bp)', { exact: true }).fill('4');
  await page.getByRole('button', { name: 'Add GC skew to plan', exact: true }).click();
  await expect(page.getByTestId('workflow-plan-review')).toContainText('1 requested commands');
  const edited = parseCommandPlan(await download(page, 'Export editable command plan'));
  expect(edited.context).toEqual(incoming.context);
  expect(edited.commands).toEqual([{ actionId: 'overlay.gcSkew', parameters: { contentId: id, windowSize: 4, stepSize: 4 } }]);
  await expect(page.getByTestId('workflow-status')).toContainText('0 recorded commands');
  await expect(page.getByTestId('workflow-result')).toHaveCount(0);
  await expect(page.getByTestId('workflow-plan-output')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as WorkflowFixture).workflowRequestTypes)).toEqual([
    'plan-review', 'parse', 'parse', 'plan-edit',
  ]);
});

test('preserves captured plans, original recordings and complete results on rejected or cancelled form appends', async ({ page }) => {
  const original = await captureMixed(page);
  const [row] = await page.evaluate(() => (window as unknown as WorkflowFixture).workflowIds);
  await page.getByRole('button', { name: 'Replay and retain all results', exact: true }).click();
  await expect(page.getByTestId('workflow-results-status')).toContainText('Every command completed');
  const originalArchive = await download(page, 'Export complete workflow results JSON');
  await page.getByRole('button', { name: 'Make editable copy of loaded workflow', exact: true }).click();
  await expect(page.getByTestId('workflow-plan-review')).toContainText('3 requested commands');
  await page.getByRole('button', { name: 'Compute command plan', exact: true }).click();
  await expect(page.getByTestId('workflow-plan-output')).toContainText('3 commands');
  const computed = await download(page, 'Export all computed results');

  await page.getByLabel('Workflow GC-skew window (bp)', { exact: true }).fill('4');
  await page.getByLabel('Workflow GC-skew step (bp)', { exact: true }).fill('4');
  const append = page.getByRole('button', { name: 'Add GC skew to plan', exact: true });
  await append.click();
  await expect(page.getByTestId('workflow-plan-review')).toContainText('4 requested commands');
  const accepted = await download(page, 'Export editable command plan');
  await expect(page.getByTestId('workflow-plan-output-identity')).toContainText('draft has changed');
  expect(await download(page, 'Export research workflow')).toBe(original.tape);
  expect(await download(page, 'Export complete workflow results JSON')).toBe(originalArchive);
  expect(await download(page, 'Export all computed results')).toBe(computed);

  const replacement = await page.evaluate(() => (window as unknown as WorkflowFixture).addWorkflowCollision());
  expect(replacement).not.toBe(row);
  await page.getByLabel('Workflow genome', { exact: true }).selectOption(replacement);
  await append.click();
  await expect(page.getByRole('alert')).toContainText('Step 5');
  await expect(page.getByRole('alert')).toContainText('captured input bundle');
  expect(await download(page, 'Export editable command plan')).toBe(accepted);
  expect(await download(page, 'Export all computed results')).toBe(computed);

  await page.getByLabel('Workflow genome', { exact: true }).selectOption(row);
  await page.getByLabel('Workflow GC-skew window (bp)', { exact: true }).fill('0');
  await expect(append).toBeDisabled();
  await page.getByLabel('Workflow GC-skew window (bp)', { exact: true }).fill('4');
  await page.getByLabel('Command plan name', { exact: true }).fill('Unapplied name');
  await expect(append).toBeDisabled();
  await page.getByRole('button', { name: 'Discard name edit', exact: true }).click();

  await page.evaluate(() => { (window as unknown as WorkflowFixture).holdWorkflowReply = true; });
  await append.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as WorkflowFixture).workflowReplyHeld)).toBe(true);
  await page.getByRole('button', { name: 'Cancel current work', exact: true }).click();
  await page.evaluate(() => (window as unknown as WorkflowFixture).releaseWorkflowReply());
  expect(await download(page, 'Export editable command plan')).toBe(accepted);
  expect(await download(page, 'Export research workflow')).toBe(original.tape);
  expect(await download(page, 'Export complete workflow results JSON')).toBe(originalArchive);
  expect(await download(page, 'Export all computed results')).toBe(computed);
});

test('saves an editable plan and reopens it after reload or explicit draft replacement', async ({ page }) => {
  await page.getByRole('button', { name: 'New plan from local genomes', exact: true }).click();
  const editor = page.getByTestId('workflow-plan-review');
  await expect(editor).toContainText('0 requested commands');
  await editor.getByRole('button', { name: 'Append command', exact: true }).click();
  await editor.getByRole('button', { name: 'Validate and save command', exact: true }).click();
  await expect(editor).toContainText('1 requested commands');
  const original = await download(page, 'Export editable command plan');
  const library = page.getByLabel('Saved editable command plans', { exact: true });
  await library.locator('summary').click();
  const save = library.getByRole('button', { name: 'Save snapshot locally', exact: true });
  const open = library.getByRole('button', { name: 'Open saved snapshot', exact: true });
  await save.click();
  await expect(library.getByRole('status')).toContainText('Saved an immutable local snapshot');
  const savedId = await library.getByLabel('Saved snapshot', { exact: true }).inputValue();
  expect(savedId).not.toBe('');
  expect(await download(page, 'Export saved JSON')).toBe(original);

  await editor.getByRole('button', { name: 'Compute command plan', exact: true }).click();
  await expect(page.getByTestId('workflow-plan-output')).toContainText('1 commands');
  const results = await download(page, 'Export all computed results');
  await editor.getByLabel('Command plan name', { exact: true }).fill('Working copy');
  await expect(save).toBeDisabled();
  await expect(open).toBeDisabled();
  await editor.getByRole('button', { name: 'Apply plan name', exact: true }).click();
  await expect(editor).toContainText('Working copy');

  // Hold the real worker reply, cancel its storage owner, then release it.
  const replacement = page.getByRole('region', { name: 'Review plan replacement', exact: true });
  await page.evaluate(() => { (window as unknown as WorkflowFixture).holdWorkflowReply = true; });
  await open.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as WorkflowFixture).workflowReplyHeld)).toBe(true);
  await library.getByRole('button', { name: 'Cancel local operation', exact: true }).click();
  await page.evaluate(() => (window as unknown as WorkflowFixture).releaseWorkflowReply());
  await expect(open).toBeEnabled();
  await expect(replacement).toHaveCount(0);
  await expect(editor).toContainText('Working copy');

  await open.click();
  await expect(replacement).toBeVisible();
  await expect(library.getByRole('status')).toContainText('Saved draft reviewed');
  await expect(editor).toContainText('Working copy');
  await replacement.getByRole('button', { name: 'Keep current plan', exact: true }).click();
  await expect(editor).toContainText('Working copy');
  await open.click();
  await replacement.getByRole('button', { name: 'Replace editable plan', exact: true }).click();
  expect(await download(page, 'Export editable command plan')).toBe(original);
  expect(await download(page, 'Export all computed results')).toBe(results);

  await page.reload();
  await library.locator('summary').click();
  await library.getByLabel('Saved snapshot', { exact: true }).selectOption(savedId);
  await open.click();
  await expect(library.getByRole('status')).toContainText('Saved draft reviewed');
  expect(await download(page, 'Export editable command plan')).toBe(original);
  await expect(page.getByTestId('workflow-plan-output')).toHaveCount(0);
  await expect(page.getByTestId('workflow-status')).toContainText('0 recorded commands');
  expect(await page.evaluate(() => (window as unknown as WorkflowFixture).workflowRequestTypes)).toEqual(['plan-review']);
});

test('forks and edits a browser command plan without relabeling recorded results or accepting invalid and cancelled edits', async ({ page }) => {
  const original = await captureMixed(page);
  const originalTape = parseCommandTape(original.tape);
  await page.getByRole('button', { name: 'Make editable copy of loaded workflow', exact: true }).click();
  await expect(page.getByTestId('workflow-plan-review')).toContainText('3 requested commands');
  const initialJson = await download(page, 'Export editable command plan');
  const initial = parseCommandPlan(initialJson);
  expect(initial.context).toEqual(originalTape.context);
  expect(initial.commands).toEqual(originalTape.commands.map(({ actionId, parameters }) => ({ actionId, parameters })));
  expect(initial.commands.every(step => !Object.hasOwn(step, 'expected'))).toBe(true);
  expect(await download(page, 'Export research workflow')).toBe(original.tape);

  const compute = page.getByRole('button', { name: 'Compute command plan', exact: true });
  await compute.click();
  await expect(page.getByTestId('workflow-plan-output')).toContainText('3 commands');
  const accepted = await download(page, 'Export all computed results');
  const acceptedTape = await download(page, 'Export computed workflow');

  await page.getByLabel('Command plan name', { exact: true }).fill('Edited browser workflow');
  await expect(compute).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Export editable command plan', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Apply plan name', exact: true }).click();
  await expect(page.getByTestId('workflow-plan-review')).toContainText('Edited browser workflow');
  await expect(page.getByTestId('workflow-plan-output-identity')).toContainText('draft has changed');
  const renamed = await download(page, 'Export editable command plan');

  await page.getByRole('button', { name: 'Edit step 1', exact: true }).click();
  await page.getByLabel('Plan command parameters (JSON)', { exact: true }).fill(JSON.stringify({
    ...initial.commands[0].parameters as object, contentId: 'f'.repeat(64),
  }));
  await page.getByRole('button', { name: 'Validate and save command', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Step 1');
  await expect(page.getByRole('alert')).toContainText('captured input bundle');
  await expect(compute).toBeDisabled();
  await page.getByRole('button', { name: 'Discard command edit', exact: true }).click();
  expect(await download(page, 'Export editable command plan')).toBe(renamed);

  await page.getByRole('button', { name: 'Duplicate step 1', exact: true }).click();
  await expect(page.getByTestId('workflow-plan-review')).toContainText('4 requested commands');
  await page.getByRole('button', { name: 'Edit step 2', exact: true }).click();
  const changedParameters = { ...initial.commands[0].parameters as object, window: 4 };
  await page.getByLabel('Plan command parameters (JSON)', { exact: true }).fill(JSON.stringify(changedParameters));
  await page.getByRole('button', { name: 'Validate and save command', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Command plan step editor', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Move step 2 up', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Remove step 2', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Remove step 2', exact: true }).click();
  await expect(page.getByTestId('workflow-plan-review')).toContainText('3 requested commands');
  const editedJson = await download(page, 'Export editable command plan');
  const edited = parseCommandPlan(editedJson);
  expect(edited.name).toBe('Edited browser workflow');
  expect(edited.context).toEqual(initial.context);
  expect(edited.commands).toEqual([{ ...initial.commands[0], parameters: changedParameters }, ...initial.commands.slice(1)]);
  expect(await download(page, 'Export all computed results')).toBe(accepted);
  expect(await download(page, 'Export computed workflow')).toBe(acceptedTape);

  await page.evaluate(() => { (window as unknown as WorkflowFixture).holdWorkflowReply = true; });
  await page.getByRole('button', { name: 'Move step 1 down', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as WorkflowFixture).workflowReplyHeld)).toBe(true);
  await page.getByRole('button', { name: 'Cancel current work', exact: true }).click();
  await page.evaluate(() => (window as unknown as WorkflowFixture).releaseWorkflowReply());
  expect(await download(page, 'Export editable command plan')).toBe(editedJson);
  expect(await download(page, 'Export all computed results')).toBe(accepted);

  await page.getByLabel('Review command plan JSON (up to 10 MiB)', { exact: true }).setInputFiles({
    name: 'original-plan.json', mimeType: 'application/json', buffer: Buffer.from(initialJson),
  });
  await expect(page.getByRole('region', { name: 'Review plan replacement', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Keep current plan', exact: true }).click();
  expect(await download(page, 'Export editable command plan')).toBe(editedJson);

  await compute.click();
  await expect(page.getByTestId('workflow-plan-output')).toContainText('Edited browser workflow');
  await expect(page.getByTestId('workflow-plan-output-identity')).toContainText('outputs belong to the accepted draft');
  const result = await parseWorkflowResults(await download(page, 'Export all computed results'));
  expect(result.records[0].parameters.window).toBe(4);
  expect(result.records[0].resultId).not.toBe((await parseWorkflowResults(accepted)).records[0].resultId);
  expect(parseCommandTape(result.tapeJson).commands.map(({ actionId, parameters }) => ({ actionId, parameters }))).toEqual(edited.commands);
  expect(await download(page, 'Export research workflow')).toBe(original.tape);
});


test('records non-B sequence candidates, preserves accepted evidence through draft edits and cancellation, then reopens and verifies the complete run', async ({ page }) => {
  const ids = await page.evaluate(() => (window as unknown as WorkflowFixture).addNonBSources());
  await start(page);
  await page.getByLabel('Workflow genome', { exact: true }).selectOption(ids[0]);
  const run = page.getByRole('button', { name: 'Run and record non-B DNA', exact: true });
  await expect(run).toBeEnabled(); await run.click(); await recorded(page, 1);
  const region = page.getByRole('region', { name: 'Recorded non-B DNA results', exact: true });
  const rows = page.getByRole('table', { name: 'Recorded non-B DNA candidates', exact: true }).locator('tbody tr');
  await expect(region).toContainText('Captured source: non-b-positive');
  await expect(region).toContainText('1 candidates');
  await expect(rows).toHaveCount(1);
  await expect(rows.nth(0).locator('td').nth(0)).toHaveText('G4');
  await expect(rows.nth(0).locator('td').nth(1)).toHaveText('[0, 25)');
  await expect(rows.nth(0).locator('td').nth(3)).toHaveText('4.000');
  const original = await parseAnalysisRecord(await download(page, 'Export workflow analysis'));
  const positive = original.fields.analysis.value as unknown as NonBDNAAnalysis;
  expect(positive.structures.map(hit => [hit.start, hit.end, hit.strand, hit.score])).toEqual([[0, 24, '+', 4]]);
  expect(positive.windows.g4).toEqual({ total: 1, valid: 1 });
  const tsv = await download(page, 'Export workflow non-B DNA TSV');
  expect(tsv).toContain('start_0based_inclusive\tend_0based_inclusive');
  expect(tsv.trim().split('\n')[1].split('\t').slice(2, 5)).toEqual(['G4', '0', '24']);

  await page.getByLabel('Workflow G4 minimum score (greater than 0 through 4)', { exact: true }).fill('0');
  await expect(run).toBeDisabled();
  await expect(page.getByTestId('workflow-result')).toHaveAttribute('data-result-id', original.resultId);
  await page.getByLabel('Workflow G4 minimum score (greater than 0 through 4)', { exact: true }).fill('1.5');
  await page.getByLabel('Workflow genome', { exact: true }).selectOption(ids[1]);
  await expect(region).toContainText('Captured source: non-b-positive');
  await page.evaluate(() => { (window as unknown as WorkflowFixture).holdWorkflowReply = true; });
  await run.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as WorkflowFixture).workflowReplyHeld)).toBe(true);
  await page.getByRole('button', { name: 'Cancel workflow', exact: true }).click();
  await page.evaluate(() => (window as unknown as WorkflowFixture).releaseWorkflowReply());
  await recorded(page, 1);
  await expect(page.getByTestId('workflow-result')).toHaveAttribute('data-result-id', original.resultId);
  await run.click(); await recorded(page, 2);
  await expect(region).toContainText('Captured source: non-b-unresolved');
  await expect(region).toContainText('0 candidates'); await expect(rows).toHaveCount(0);
  const missing = await parseAnalysisRecord(await download(page, 'Export workflow analysis'));
  expect((missing.fields.analysis.value as unknown as NonBDNAAnalysis).windows.g4).toEqual({ total: 1, valid: 0 });
  await page.getByRole('button', { name: 'Stop workflow recording', exact: true }).click();
  const tape = parseCommandTape(await download(page, 'Export research workflow'));
  expect(tape.commands.map(command => command.actionId)).toEqual(['overlay.nonBDNA', 'overlay.nonBDNA']);
  expect(tape.commands[0].parameters).toEqual({ contentId: ids[0], options: original.parameters });
  await page.getByLabel('Workflow replay repetitions', { exact: true }).fill('2');
  await page.getByRole('button', { name: 'Replay and retain all results', exact: true }).click();
  await expect(page.getByTestId('workflow-complete-results')).toContainText('4 executions · 2 distinct analyses');
  const archiveText = await download(page, 'Export complete workflow results JSON');
  expect((await parseWorkflowResults(archiveText)).records).toEqual([original, missing]);
  await page.getByLabel('Inspect workflow execution', { exact: true }).selectOption('1');
  await expect(rows).toHaveCount(1);
  await expect(region).toContainText('Captured source: non-b-positive');

  await page.reload();
  await page.evaluate(() => (window as unknown as WorkflowFixture).addNonBSources());
  await page.getByLabel('Load complete workflow results JSON (up to 32 MiB)', { exact: true }).setInputFiles({
    name: 'non-b-results.json', mimeType: 'application/json', buffer: Buffer.from(archiveText),
  });
  await expect(page.getByTestId('workflow-results-review')).toContainText('2 distinct analyses and 2 repetitions');
  await expect(page.getByTestId('workflow-result')).toHaveCount(0);
  await page.getByRole('button', { name: 'Replay and verify loaded complete results', exact: true }).click();
  await expect(page.getByTestId('workflow-results-status')).toContainText('Every command completed');
  expect(await download(page, 'Export complete workflow results JSON')).toBe(archiveText);

  // A valid checksum cannot make invented motif scores pass fresh replay.
  const changed = await parseWorkflowResults(archiveText), fields = structuredClone(changed.records[0].fields);
  (fields.analysis.value as unknown as NonBDNAAnalysis).structures[0].score = 3;
  changed.records[0] = await createAnalysisRecord({ ...changed.records[0], fields });
  const forgedTape = parseCommandTape(changed.tapeJson), forged = changed.records[0];
  forgedTape.commands[0].expected = analysisJson({ method: forged.method, cacheKey: forged.cacheKey, resultId: forged.resultId });
  changed.tapeJson = serializeCommandTape(forgedTape);
  await page.getByLabel('Load complete workflow results JSON (up to 32 MiB)', { exact: true }).setInputFiles({
    name: 'forged-non-b-results.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(changed)),
  });
  await expect(page.getByTestId('workflow-results-review')).toContainText('2 distinct analyses and 2 repetitions');
  await page.getByRole('button', { name: 'Replay and verify loaded complete results', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Step 1 (overlay.nonBDNA)');
  await expect(page.getByRole('alert')).toContainText('differs');
  expect(await download(page, 'Export complete workflow results JSON')).toBe(archiveText);
});


test('standalone experiment JSON survives inspection, explicit verification and saved reopening beside an existing workflow', async ({ page }) => {
  await start(page);
  await page.getByRole('combobox', { name: 'Workflow digest topology', exact: true }).selectOption('circular');
  await page.getByRole('button', { name: 'Run and record restriction digest', exact: true }).click();
  await recorded(page, 1);
  await page.getByRole('button', { name: 'Stop workflow recording', exact: true }).click();
  const workflow = await download(page, 'Export research workflow');
  const resultId = await page.getByTestId('workflow-result').getAttribute('data-result-id');
  const ids = await page.evaluate(() => [...(window as unknown as WorkflowFixture).workflowIds]);
  const record = await createRestrictionDigestRecord('GAATTCAA', { enzymes: ['EcoRI'], topology: 'circular' },
    { accession: 'PRIVATE_STANDALONE', source: 'local' });
  const original = '\uFEFF \n' + JSON.stringify(record) + '\r\n';
  const panel = page.getByRole('region', { name: 'Standalone experiments', exact: true });
  await panel.getByLabel('Open standalone experiment JSON (up to 10 MiB)', { exact: true })
    .setInputFiles({ name: 'private-digest.json', mimeType: 'application/json', buffer: Buffer.from(original) });
  await expect(panel.getByTestId('standalone-experiment')).toHaveAttribute('data-result-id', record.resultId);
  await expect(panel.getByTestId('standalone-verification-state')).toContainText('numerical results not recomputed');
  await expect(panel.getByRole('button', { name: 'Export verified experiment JSON', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => (window as unknown as WorkflowFixture).workflowRequestTypes.filter(type => type.startsWith('experiment-'))))
    .toEqual(['experiment-inspect']);
  await panel.getByRole('combobox', { name: 'Inspect experiment content', exact: true }).selectOption('field:fragments');
  await expect(panel.getByTestId('standalone-experiment-content')).toContainText('"length": 8');
  await expect(panel.getByTestId('standalone-experiment-content')).toContainText('"wrapsOrigin": true');
  expect(await download(page, 'Export original experiment JSON')).toBe(original);
  await panel.getByRole('button', { name: 'Verify standalone experiment', exact: true }).click();
  await expect(panel.getByTestId('standalone-verification-state')).toContainText('Verified by fresh numerical replay');
  expect(await download(page, 'Export verified experiment JSON')).toBe(serializeAnalysisRecord(record));
  expect(await download(page, 'Export verified experiment TSV')).toContain('1\t1\t8\ttrue\n');
  await expect(panel.getByRole('button', { name: 'Export verified experiment FASTA', exact: true })).toHaveCount(0);
  expect(await download(page, 'Export research workflow')).toBe(workflow);
  await expect(page.getByTestId('workflow-result')).toHaveAttribute('data-result-id', resultId!);
  expect(await page.evaluate(() => (window as unknown as WorkflowFixture).workflowIds)).toEqual(ids);

  const library = panel.locator('details[aria-label="Saved standalone experiments"]');
  await library.locator('summary').click();
  await library.getByLabel('Snapshot name', { exact: true }).fill('Original private digest');
  await library.getByRole('button', { name: 'Save snapshot locally', exact: true }).click();
  await expect(library.getByRole('status')).toContainText('Saved an immutable local snapshot');
  expect(await download(page, 'Export original experiment JSON')).toBe(original);

  await page.reload();
  await expect(page.getByRole('button', { name: 'Start workflow recording', exact: true })).toBeEnabled();
  await expect(panel.getByTestId('standalone-experiment')).toHaveCount(0);
  await library.locator('summary').click();
  const saved = library.getByRole('combobox', { name: 'Saved snapshot', exact: true });
  const option = saved.locator('option').filter({ hasText: 'Original private digest' });
  await expect(option).toHaveCount(1);
  await saved.selectOption((await option.getAttribute('value'))!);
  await library.getByRole('button', { name: 'Open saved snapshot', exact: true }).click();
  await expect(panel.getByTestId('standalone-verification-state')).toContainText('numerical results not recomputed');
  await expect(library.getByRole('status')).toContainText('loaded for inspection');
  await expect(panel.getByRole('button', { name: 'Export verified experiment JSON', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => (window as unknown as WorkflowFixture).workflowRequestTypes.filter(type => type.startsWith('experiment-'))))
    .toEqual(['experiment-inspect']);
  expect(await download(page, 'Export original experiment JSON')).toBe(original);
});

test('standalone experiment verification cancellation and forged results preserve the accepted original', async ({ page }) => {
  const record = await createRestrictionDigestRecord('GAATTCAA', { enzymes: ['EcoRI'], topology: 'circular' });
  const original = serializeAnalysisRecord(record), panel = page.getByRole('region', { name: 'Standalone experiments', exact: true });
  const input = panel.getByLabel('Open standalone experiment JSON (up to 10 MiB)', { exact: true });
  await input.setInputFiles({ name: 'accepted.json', mimeType: 'application/json', buffer: Buffer.from(original) });
  await expect(panel.getByTestId('standalone-experiment')).toHaveAttribute('data-result-id', record.resultId);
  await panel.getByRole('button', { name: 'Verify standalone experiment', exact: true }).click();
  await expect(panel.getByTestId('standalone-verification-state')).toContainText('Verified by fresh numerical replay');
  await page.evaluate(() => { const fixture = window as unknown as WorkflowFixture; fixture.holdWorkflowReply = true; fixture.workflowReplyHeld = false; });
  await panel.getByRole('button', { name: 'Verify standalone experiment', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as WorkflowFixture).workflowReplyHeld)).toBe(true);
  await panel.getByRole('button', { name: 'Cancel standalone experiment operation', exact: true }).click();
  await page.evaluate(() => (window as unknown as WorkflowFixture).releaseWorkflowReply());
  await expect(panel.getByTestId('standalone-verification-state')).toContainText('Verified by fresh numerical replay');
  expect(await download(page, 'Export verified experiment JSON')).toBe(original);

  const forged = structuredClone(record);
  forged.fields.fragments.value = [{ start: 1, end: 1, length: 999, wrapsOrigin: true }];
  const rehashed = await createAnalysisRecord(forged), changed = ' \n' + JSON.stringify(rehashed);
  await input.setInputFiles({ name: 'false-claim.json', mimeType: 'application/json', buffer: Buffer.from(changed) });
  await expect(panel.getByTestId('standalone-experiment')).toHaveAttribute('data-result-id', rehashed.resultId);
  await expect(panel.getByTestId('standalone-verification-state')).toContainText('numerical results not recomputed');
  await panel.getByRole('combobox', { name: 'Inspect experiment content', exact: true }).selectOption('field:fragments');
  await expect(panel.getByTestId('standalone-experiment-content')).toContainText('999');
  await panel.getByRole('button', { name: 'Verify standalone experiment', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('Recomputed restriction');
  await expect(panel.getByRole('button', { name: 'Export verified experiment JSON', exact: true })).toBeDisabled();
  expect(await download(page, 'Export original experiment JSON')).toBe(changed);
  await input.setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{invalid') });
  await expect(panel.getByRole('alert')).toBeVisible();
  await expect(panel.getByTestId('standalone-experiment')).toHaveAttribute('data-result-id', rehashed.resultId);
  expect(await download(page, 'Export original experiment JSON')).toBe(changed);
});

test('standalone circular excision replays into exact reconstructed FASTA products', async ({ page }) => {
  const input: ProphageExcisionInput = {
    format: 'phage-explorer-prophage-excision', version: 1,
    locus: { name: 'Origin-crossing arithmetic control', accession: null, sequence: 'TTGATTAACCGACG', topology: 'circular',
      source: { kind: 'local', reference: 'Declared synthetic arithmetic fixture', version: '1', license: null } },
    attL: { start: 10, end: 12, strand: '+', evidence: 'Declared GA core' },
    attR: { start: 2, end: 4, strand: '+', evidence: 'Declared GA core' },
  };
  const record = await createProphageExcisionRecord(input, reconstructProphageExcision(input, { flankLength: 2 }));
  const panel = page.getByRole('region', { name: 'Standalone experiments', exact: true });
  await panel.getByLabel('Open standalone experiment JSON (up to 10 MiB)', { exact: true })
    .setInputFiles({ name: 'excision.json', mimeType: 'application/json', buffer: Buffer.from(serializeAnalysisRecord(record)) });
  await expect(panel.getByTestId('standalone-experiment')).toHaveAttribute('data-result-id', record.resultId);
  await panel.getByRole('button', { name: 'Verify standalone experiment', exact: true }).click();
  await expect(panel.getByTestId('standalone-verification-state')).toContainText('Verified by fresh numerical replay');
  const fasta = await download(page, 'Export verified experiment FASTA');
  expect(fasta.trimEnd().split(/^>/m).filter(Boolean).map(part => part.split('\n').slice(1).join(''))).toEqual(['GACGTT', 'GATTAACC']);
  expect(fasta).toContain('>excised_phage topology=circular');
  expect(fasta).toContain('source_origin_start0=2');
  expect(fasta).toContain(record.resultId);
});
