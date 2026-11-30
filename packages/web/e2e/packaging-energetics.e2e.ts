import { test, expect, type Page, type Locator } from '@playwright/test';
import { calculatePackagingEnergetics } from '../../core/src/analysis/capsid-energetics';
import { setupTestHarness } from './e2e-harness';

async function scenarioDownload(page: Page, overlay: Locator) {
  const downloading = page.waitForEvent('download');
  await overlay.getByRole('button', { name: 'Download packaging scenario JSON', exact: true }).click();
  const stream = await (await downloading).createReadStream();
  if (!stream) throw new Error('No packaging scenario download stream');
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

test.use({ serviceWorkers: 'block' });
test('private packaging scenario shares controls, exports exact model inputs and distinguishes capacity from ejection completion', async ({ page }, info) => {
  test.setTimeout(120000);
  const { pageErrors, finalize } = setupTestHarness(page, info);
  await page.addInitScript(() => {
    localStorage.setItem('phage-explorer-main-prefs', JSON.stringify({ experienceLevel: 'power' }));
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true });
  });
  await page.route(url => /\/phage\.db(?:\.gz|\.manifest\.json)?$/.test(url.pathname) || url.pathname.startsWith('/phage-data/'),
    route => route.fulfill({ status: 503, body: 'Catalog deliberately unavailable' }));
  try {
    await page.goto('/?model=0');
    await expect(page.getByRole('heading', { name: 'Database load failed', exact: true })).toBeVisible();
    await page.getByTestId('database-startup').getByRole('button', { name: 'Open local genomes', exact: true }).click();
    const importer = page.getByTestId('overlay-genomeImport');
    await importer.getByRole('textbox', { name: 'Paste genome data' }).fill('>PRIVATE_PACKAGING\n' + 'ATGC'.repeat(10000));
    await importer.getByRole('button', { name: 'Parse records', exact: true }).click();
    await importer.getByRole('button', { name: 'Add records to explorer', exact: true }).click();
    await expect(page.getByTestId('phage-list-item-selected')).toContainText('PRIVATE_PACKAGING');
    await page.keyboard.press('Control+k');
    const palette = page.getByTestId('overlay-commandPalette');
    await palette.getByRole('combobox').fill('Packaging pressure');
    await palette.getByRole('option').filter({ hasText: 'Packaging pressure' }).first().click();
    const overlay = page.getByTestId('overlay-pressure');
    await expect(overlay).toBeVisible();
    await expect(overlay.getByRole('tab', { name: 'Cursor state', exact: true })).toHaveAttribute('aria-selected', 'true');
    await overlay.getByRole('combobox', { name: 'Assumed spherical capsid', exact: true }).selectOption('custom');
    const radius = overlay.getByRole('slider', { name: 'Custom inner radius', exact: true });
    await radius.focus();
    for (let i = 0; i < 5; i++) await radius.press('ArrowRight');
    await expect(radius).toHaveValue('32.5');
    await expect(overlay.getByTestId('packaging-shared-inputs')).toContainText('Sphere radius 32.5 nm');
    const salt = overlay.getByRole('slider', { name: 'Monovalent salt concentration', exact: true });
    await salt.focus(); await salt.press('ArrowRight');
    await expect(salt).toHaveValue('0.11');
    await overlay.getByRole('tab', { name: 'Packaging and ejection scenario', exact: true }).click();
    const window = overlay.getByRole('slider', { name: 'Observation window', exact: true });
    await window.focus(); await window.press('Home');
    await expect(window).toHaveValue('1');
    await expect(overlay.getByTestId('ejection-outcome')).toContainText('Observation window ended with DNA remaining');
    const terminal = overlay.getByRole('table', { name: 'Ejection trajectory', exact: true }).locator('tr[data-terminal="true"]');
    await expect(terminal).toHaveCount(1);
    await expect(terminal.getByRole('cell').first()).toHaveText('1');
    const saved = await scenarioDownload(page, overlay);
    expect(saved.source.phageName).toBe('PRIVATE_PACKAGING');
    expect(saved.inputs.genomeLengthBp).toBe(40000);
    expect(saved.inputs.capsid.innerRadius).toBe(32.5);
    expect(saved.inputs.monovalentM).toBe(0.11);
    expect(saved.inputs.observationTimeSec).toBe(1);
    expect(saved.model.version).toBe('2.0.0');
    expect(saved.ejection.status).toBe('time-limit');
    expect(saved.ejection.completionTimeSec).toBeNull();
    expect(saved.ejection.trajectory.at(-1).timeSec).toBe(1);
    expect(saved.ejection.trajectory.at(-1).bpRemaining).toBe(saved.ejection.remainingBp);
    const { source: _source, ...calculation } = saved;
    expect(calculatePackagingEnergetics(saved.inputs)).toEqual(calculation);
    await overlay.getByRole('tab', { name: 'Cursor state', exact: true }).click();
    await expect(radius).toHaveValue('32.5');
    await expect(salt).toHaveValue('0.11');
    await radius.focus(); await radius.press('Home');
    await expect(radius).toHaveValue('10');
    await overlay.getByRole('tab', { name: 'Packaging and ejection scenario', exact: true }).click();
    await expect(overlay.getByTestId('ejection-outcome')).toContainText('starting geometry exceeds the non-overlap limit');
    await expect(overlay.getByRole('table', { name: 'Packaging force curve', exact: true })).toBeVisible();
    await expect(overlay.getByRole('table', { name: 'Ejection trajectory', exact: true })).toHaveCount(0);
    const limited = await scenarioDownload(page, overlay);
    expect(limited.full.forcePn).toBeNull();
    expect(limited.full.pressureAtm).toBeNull();
    expect(limited.ejection.status).toBe('packing-limit');
    expect(limited.ejection.completionTimeSec).toBeNull();
    expect(limited.ejection.trajectory).toEqual([]);
    expect(limited.forceCurve.some((row: { forcePn: number | null }) => row.forcePn !== null)).toBe(true);
    expect(limited.inputs.capsid.innerRadius).toBe(10);
    expect(limited.inputs.monovalentM).toBe(saved.inputs.monovalentM);
    await info.attach('packaging-scenario-json', { body: JSON.stringify(saved), contentType: 'application/json' });
    await info.attach('packaging-capacity-limit', { body: await overlay.screenshot(), contentType: 'image/png' });
    expect(pageErrors).toEqual([]);
  } finally { await finalize(); }
});
