import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, loadConfigFromFile, mergeConfig, type InlineConfig } from 'vite';

declare global {
  interface Window {
    signatureExperimentFixture: {
      select: (name: string) => void;
      forge: (content: string) => Promise<string>;
      singleComponent: (content: string) => Promise<string>;
      holdReply: boolean;
      replyPending: boolean;
      releaseReply: () => void;
      terminatedWorkers: number;
    };
  }
}

// Real production panel, repositories and pooled workers. The virtual page
// isolates source identity and persistence from unrelated catalog downloads.
const fixtureSource = String.raw`
  import React, { useEffect, useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import { flushSync } from 'react-dom';
  import { importLocalGenomes, createAnalysisRecord, serializeAnalysisRecord, createGenomicSignatureExperiment } from '@phage-explorer/core';
  import { createLocalGenomeRepository } from '@phage-explorer/db-runtime/local-genomes';
  import { GenomicSignaturePCAOverlay } from './components/overlays/GenomicSignaturePCAOverlay';
  import { OverlayProvider, useOverlay } from './components/overlays/OverlayProvider';
  import { ToastProvider } from './components/ui/Toast';
  import { ScrollProvider } from './providers';
  import './styles/index.css';
  let select = () => {};
  const fixture = window.signatureExperimentFixture = {
    select: name => select(name), holdReply: false, replyPending: false, releaseReply: () => {}, terminatedWorkers: 0,
    async forge(content) {
      const record = JSON.parse(content);
      record.fields.pca.value.projections[0].pc1 += 10;
      return serializeAnalysisRecord(await createAnalysisRecord(record));
    },
    async singleComponent(content) {
      const record = JSON.parse(content);
      const experiment = await createGenomicSignatureExperiment(record.inputs.map(input => input.data),
        { ...record.parameters.options, numComponents: 1 });
      return serializeAnalysisRecord(experiment.record);
    },
  };
  const NativeWorker = window.Worker;
  window.Worker = class extends NativeWorker {
    constructor(url, options) {
      super(url, options);
      this.addEventListener('message', event => {
        if (!fixture.holdReply || event.data?.value?.record?.method?.id !== 'sequence-genomic-signature-pca') return;
        fixture.holdReply = false; fixture.replyPending = true; event.stopImmediatePropagation();
        fixture.releaseReply = () => this.dispatchEvent(new MessageEvent('message', { data: event.data }));
      });
    }
    terminate() { fixture.terminatedWorkers++; super.terminate(); }
  };
  const source = '>Alpha\nAAAATTTTAAAATTTT\n>Beta\nCCCCGGGGCCCCGGGG\n>Gamma\nACGTACGTACGTACGT\n>Unresolved\nNNNNNNNN\n';
  const imported = await importLocalGenomes({ name: 'private-cohort.fa', text: source });
  const other = await importLocalGenomes({ name: 'other-cohort.fa', text: source.replace('AAAATTTTAAAATTTT', 'ACCCCGGGGTTTTAAA') });
  const repository = createLocalGenomeRepository(null, imported.genomes);
  const replacement = createLocalGenomeRepository(null, other.genomes);
  function Fixture() {
    const [name, setName] = useState('original');
    const { open } = useOverlay();
    useEffect(() => { select = value => flushSync(() => setName(value)); open('genomicSignaturePCA'); }, []);
    return React.createElement(GenomicSignaturePCAOverlay, {
      repository: name === 'none' ? null : name === 'other' ? replacement : repository,
      currentPhage: imported.genomes[0].phage,
    });
  }
  createRoot(document.getElementById('root')).render(
    React.createElement(ScrollProvider, null, React.createElement(ToastProvider, null,
      React.createElement(OverlayProvider, null, React.createElement(Fixture))))
  );
`;

test('complete genomic signature PCA survives source loss and rejects altered or cancelled reopening', async ({ page }, info) => {
  test.setTimeout(180000);
  const root = process.cwd(), fixtureId = resolve(root, 'src/signature-experiment-fixture.tsx');
  const loaded = await loadConfigFromFile({ command: 'serve', mode: 'development' }, resolve(root, 'vite.config.ts'));
  if (!loaded) throw new Error('Could not load PCA fixture configuration.');
  const server = await createServer(mergeConfig(loaded.config, {
    root, configFile: false, cacheDir: info.outputPath('vite-cache'),
    server: { host: '127.0.0.1', port: 0, open: false },
    optimizeDeps: { noDiscovery: true, entries: [], include: ['react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
    plugins: [{
      name: 'signature-experiment-fixture',
      resolveId(source) { if (source === '/src/signature-experiment-fixture.tsx' || source === fixtureId) return fixtureId; },
      load(source) { if (source === fixtureId) return fixtureSource; },
      configureServer(vite) {
        vite.middlewares.use('/signature-experiment-fixture', (_request, response, next) => {
          void vite.transformIndexHtml('/signature-experiment-fixture', '<div id="root"></div><script type="module" src="/src/signature-experiment-fixture.tsx"></script>')
            .then(html => { response.setHeader('Content-Type', 'text/html'); response.end(html); }).catch(next);
        });
      },
    }],
  } satisfies InlineConfig));
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await server.listen();
    await page.goto(server.resolvedUrls!.local[0] + 'signature-experiment-fixture');
    const overlay = page.getByTestId('overlay-genomicSignaturePCA');
    const evidence = overlay.getByTestId('signature-pca-experiment');
    await expect(evidence).toContainText('4 captured genomes · 1 without counted k-mers');
    const exportJson = async () => {
      const pending = page.waitForEvent('download');
      await overlay.getByRole('button', { name: 'Export complete PCA JSON', exact: true }).click();
      const path = await (await pending).path(); expect(path).not.toBeNull();
      return readFile(path!, 'utf8');
    };
    const originalText = await exportJson(), original = JSON.parse(originalText);
    expect(original.method.id).toBe('sequence-genomic-signature-pca');
    expect(original.inputs).toHaveLength(4);
    expect(original.inputs.every((input: { data: { sequence: string } }) => typeof input.data.sequence === 'string')).toBe(true);
    expect(original.fields.pca.value.projections).toHaveLength(3);
    expect(original.fields.pca.value.loadings).toHaveLength(3);
    expect(original.fields.exclusions.value).toHaveLength(1);
    await expect(evidence).toHaveAttribute('data-result-id', original.resultId);

    // An independent JavaScript engine must reproduce the browser's complete
    // numerical record, not merely validate a hash produced by the same engine.
    const nativeInput = info.outputPath('browser-pca.json'), nativeOutput = info.outputPath('native-pca.json');
    await writeFile(nativeInput, originalText, { flag: 'wx', mode: 0o600 });
    const native = await promisify(execFile)('bun', [resolve(root, '../../scripts/research-workflow.ts'),
      'replay-experiment', '--input', nativeInput, '--format', 'json', '--output', nativeOutput],
    { cwd: root, timeout: 30000, maxBuffer: 1024 * 1024 });
    expect(JSON.parse(native.stdout)).toMatchObject({ verified: true, resultId: original.resultId });
    expect(JSON.parse(await readFile(nativeOutput, 'utf8'))).toEqual(original);

    const library = overlay.locator('details[aria-label="Saved genomic signature PCA experiments"]');
    await library.locator('summary').click();
    await library.getByLabel('Snapshot name', { exact: true }).fill('Private signature cohort');
    await library.getByRole('button', { name: 'Save snapshot locally', exact: true }).click();
    await expect(library.getByRole('status')).toContainText('Saved an immutable local snapshot');
    const snapshotId = await library.getByLabel('Saved snapshot', { exact: true }).inputValue();
    expect(snapshotId).not.toBe('');

    // A fresh page has neither a private repository nor any accepted in-memory result.
    await page.reload();
    await expect(overlay).toBeVisible();
    await page.evaluate(() => window.signatureExperimentFixture.select('none'));
    await expect(overlay).toContainText('No repository available');
    await library.locator('summary').click();
    await expect(library.getByLabel('Saved snapshot', { exact: true }).getByRole('option')).toHaveCount(2);
    await library.getByLabel('Saved snapshot', { exact: true }).selectOption(snapshotId);
    await library.getByRole('button', { name: 'Open saved snapshot', exact: true }).click();
    await expect(evidence).toHaveAttribute('data-result-id', original.resultId);
    await expect(evidence).toContainText('Reopened standalone PCA experiment');
    await expect(overlay.getByRole('combobox', { name: 'Inspect:', exact: true }).getByRole('option')).toHaveCount(4);
    expect(JSON.parse(await exportJson())).toEqual(original);

    const fileInput = overlay.getByLabel('Reopen complete PCA experiment JSON', { exact: true });
    const forged = await page.evaluate(text => window.signatureExperimentFixture.forge(text), originalText);
    await fileInput.setInputFiles({ name: 'forged.json', mimeType: 'application/json', buffer: Buffer.from(forged) });
    await expect(evidence.getByRole('alert')).toContainText(/differ/i);
    await expect(evidence).toHaveAttribute('data-result-id', original.resultId);

    await page.evaluate(() => { window.signatureExperimentFixture.holdReply = true; });
    await fileInput.setInputFiles({ name: 'held.json', mimeType: 'application/json', buffer: Buffer.from(originalText) });
    await expect.poll(() => page.evaluate(() => window.signatureExperimentFixture.replyPending)).toBe(true);
    const terminated = await page.evaluate(() => window.signatureExperimentFixture.terminatedWorkers);
    await overlay.getByRole('button', { name: 'Cancel PCA reopen', exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.signatureExperimentFixture.terminatedWorkers)).toBeGreaterThan(terminated);
    await page.evaluate(() => window.signatureExperimentFixture.select('other'));
    await overlay.getByRole('button', { name: 'Use current genomes', exact: true }).click();
    await expect(evidence).toContainText('4 captured genomes');
    await expect(evidence).not.toHaveAttribute('data-result-id', original.resultId);
    const replacementId = await evidence.getAttribute('data-result-id'); expect(replacementId).not.toBe('');
    await page.evaluate(() => window.signatureExperimentFixture.releaseReply());
    await expect(evidence).toHaveAttribute('data-result-id', replacementId!);
    await fileInput.setInputFiles({ name: 'accepted.json', mimeType: 'application/json', buffer: Buffer.from(originalText) });
    await expect(evidence).toHaveAttribute('data-result-id', original.resultId);

    const tsvPending = page.waitForEvent('download');
    await overlay.getByRole('button', { name: 'Export frequencies and loadings TSV', exact: true }).click();
    const tsvPath = await (await tsvPending).path();
    const matrix = await readFile(tsvPath!, 'utf8');
    expect(matrix).toContain('AAAA');
    expect(matrix).toContain('Unresolved');

    const single = await page.evaluate(text => window.signatureExperimentFixture.singleComponent(text), originalText);
    await fileInput.setInputFiles({ name: 'single-component.json', mimeType: 'application/json', buffer: Buffer.from(single) });
    await expect(evidence).toHaveAttribute('data-result-id', JSON.parse(single).resultId);
    await expect(overlay).toContainText('PC2 not fitted');
    await expect(overlay).not.toContainText('NaN');
    expect(JSON.parse(await exportJson())).toEqual(JSON.parse(single));
    expect(errors).toEqual([]);
  } finally { await server.close(); }
});
