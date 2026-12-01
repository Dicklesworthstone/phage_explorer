import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { expectExplorerIdentity, setupTestHarness } from './e2e-harness';

// Keep the actual database and reference response. Only delay delivery to exercise cancellation.
test.use({ serviceWorkers: 'block' });

async function openReferences(page: Page) {
  await page.getByRole('button', { name: /command palette/i }).first().click();
  const palette = page.getByTestId('overlay-commandPalette');
  await expect(palette).toBeVisible();
  await page.getByTestId('command-palette-input').fill('host interactions');
  await palette.getByRole('option', { name: /host interactions/i }).first().click();
  const overlay = page.getByTestId('overlay-hostInteractions');
  await expect(overlay).toBeVisible();
  return overlay;
}

async function selectPhage(page: Page, name: 'T4' | 'lambda') {
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('overlay-hostInteractions')).toBeHidden();
  const picker = page.locator('button.phage-picker-trigger');
  if (await picker.isVisible()) {
    await picker.click();
    await page.getByTestId('phage-picker-sheet').getByRole('button', {
      name: new RegExp(`Open Enterobacteria phage ${name}(?:,|$)`),
    }).click();
  } else {
    await page.locator('[data-testid="phage-list-item"]', { hasText: `Enterobacteria phage ${name}` }).first().click();
  }
  await expect(page.getByRole('heading', { level: 1 })).toContainText(`Enterobacteria phage ${name}`);
}

test('actual catalog reference coverage survives delayed loading, exports real inputs, and clears on unsupported selection', async ({ page }, testInfo) => {
  const { finalize } = setupTestHarness(page, testInfo);
  await page.addInitScript(() => localStorage.setItem('phage-explorer-main-prefs', JSON.stringify({ experienceLevel: 'power' })));
  let release!: () => void;
  let reached!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const requested = new Promise<void>(resolve => { reached = resolve; });
  await page.route(/lambda-lamb-v1(?:[^/]*\.js|\.json)(?:\?.*)?$/, async route => {
    reached();
    await held;
    await route.continue();
  });

  try {
    await page.goto('/?phage=lambda&model=0');
    await expectExplorerIdentity(page, testInfo);
    const welcome = page.getByRole('dialog', { name: 'Welcome to Phage Explorer' });
    if (await welcome.isVisible()) await welcome.getByRole('button', { name: 'Skip', exact: true }).click();

    let overlay = await openReferences(page);
    await expect(overlay.getByRole('status')).toContainText('Loading source-backed protein references');
    await requested;
    await selectPhage(page, 'T4');
    overlay = await openReferences(page);
    release();
    await expect(overlay.getByRole('status')).toContainText('No versioned protein reference');
    await expect(overlay.getByRole('heading', { name: 'Source-backed protein inputs available' })).toHaveCount(0);

    await selectPhage(page, 'lambda');
    overlay = await openReferences(page);
    const coverage = overlay.getByRole('region', { name: 'Source-backed protein reference inputs' });
    await expect(coverage).toBeVisible();
    await expect(coverage).toContainText('P03749: complete deposited CDS (1132 residues)');
    await expect(coverage).toContainText('420 observed residues');
    await expect(coverage).toContainText('422 observed residues');
    await expect(coverage).toContainText('713–1132');
    await expect(coverage).toContainText('Q3YUU9, Shigella sonnei (strain Ss046)');
    await expect(coverage).toContainText('Experimental receptor: Shigella sonnei 3070');
    await expect(coverage).toContainText('EL4, EL6, EL9');
    await expect(coverage).not.toContainText(/kcal\/mol|\bKd\b/);

    const downloaded = page.waitForEvent('download');
    await coverage.getByRole('button', { name: 'Export reference inputs', exact: true }).click();
    const download = await downloaded;
    expect(await download.failure()).toBeNull();
    const path = testInfo.outputPath('actual-reference-inputs.json');
    await download.saveAs(path);
    const exported = JSON.parse(await readFile(path, 'utf8'));
    const source = JSON.parse(await readFile(new URL('../../../data/protein-references/lambda-lamb-v1.json', import.meta.url), 'utf8'));
    expect(exported.format).toBe('phage-explorer-protein-reference');
    expect(exported.cds.genomeAccession).toBe('NC_001416.1');
    expect(exported).toEqual(source);
    await testInfo.attach('actual-reference-inputs', { path, contentType: 'application/json' });

    await selectPhage(page, 'T4');
    overlay = await openReferences(page);
    await expect(overlay.getByRole('status')).toContainText('No versioned protein reference');
    await expect(overlay.getByRole('region', { name: 'Source-backed protein reference inputs' })).toHaveCount(0);
    await expect(overlay.getByRole('button', { name: 'Export reference inputs', exact: true })).toHaveCount(0);
    await finalize();
  } finally {
    release();
  }
});

test('actual mapped CDS computes residue evidence, exports every row and replays independently of the current phage', async ({ page }, testInfo) => {
  const { finalize } = setupTestHarness(page, testInfo);
  await page.addInitScript(() => localStorage.setItem('phage-explorer-main-prefs', JSON.stringify({ experienceLevel: 'power' })));
  await page.goto('/?phage=lambda&model=0');
  await expectExplorerIdentity(page, testInfo);
  const welcome = page.getByRole('dialog', { name: 'Welcome to Phage Explorer' });
  if (await welcome.isVisible()) await welcome.getByRole('button', { name: 'Skip', exact: true }).click();
  let overlay = await openReferences(page);
  let workbench = overlay.getByRole('region', { name: 'Protein evidence workbench', exact: true });
  await expect(workbench).toContainText('P03749, CDS 42');
  await expect(workbench.getByRole('button', { name: 'Analyze mapped protein CDS', exact: true })).toBeDisabled();
  await workbench.getByRole('button', { name: 'Select mapped protein CDS', exact: true }).click();
  await workbench.getByRole('button', { name: 'Analyze mapped protein CDS', exact: true }).click();
  let result = workbench.getByRole('region', { name: 'Protein evidence results', exact: true });
  await expect(result).toBeVisible();
  await expect(result).toContainText('Verified against the loaded genome NC_001416.1, CDS 42');
  await expect(result).toContainText('1096 / 1132');
  await expect(result).toContainText('420 / 1132');
  await expect(result).toContainText('958');
  await result.getByLabel('First protein residue', { exact: true }).fill('713');
  await expect(result).toContainText('Showing protein positions 713–737');

  const save = async (name: string, output: string) => {
    const pending = page.waitForEvent('download');
    await result.getByRole('button', { name, exact: true }).click();
    const downloaded = await pending;
    expect(await downloaded.failure()).toBeNull();
    const path = testInfo.outputPath(output); await downloaded.saveAs(path); return path;
  };
  const experimentPath = await save('Export protein experiment JSON', 'actual-protein-experiment.json');
  const record = JSON.parse(await readFile(experimentPath, 'utf8'));
  expect(record.method.id).toBe('mapped-protein-reference-evidence');
  expect(record.parameters.chainLabelAsymId).toBe('D');
  expect(record.fields.structure.value.residues).toHaveLength(1132);
  const residuesPath = await save('Export residue TSV', 'actual-residue-evidence.tsv');
  const rows = (await readFile(residuesPath, 'utf8')).trim().split('\n').filter(line => !line.startsWith('#'));
  expect(rows).toHaveLength(1133);
  const header = rows[0].split('\t');
  expect(rows[34].split('\t')[header.indexOf('entropy_bits')]).toBe('');
  expect(rows[713].split('\t')[header.indexOf('label_seq_id')]).toBe('1');
  const contactsPath = await save('Export contact TSV', 'actual-contact-evidence.tsv');
  const contacts = (await readFile(contactsPath, 'utf8')).trim().split('\n').filter(line => !line.startsWith('#'));
  expect(contacts).toHaveLength(959);
  for (const path of [experimentPath, residuesPath, contactsPath]) await testInfo.attach('protein-evidence-export', { path });

  await selectPhage(page, 'T4'); overlay = await openReferences(page);
  workbench = overlay.getByRole('region', { name: 'Protein evidence workbench', exact: true });
  await expect(workbench.getByRole('region', { name: 'Protein evidence results', exact: true })).toHaveCount(0);
  await workbench.getByLabel('Replay protein experiment JSON', { exact: true }).setInputFiles(experimentPath);
  result = workbench.getByRole('region', { name: 'Protein evidence results', exact: true });
  await expect(result).toContainText('Fresh replay verified');
  await expect(result).toContainText('P03749: reference-derived residue evidence');
  await expect(result).toContainText('no current genome or selected CDS was verified');
  await expect(result).not.toContainText('Verified against the loaded genome');
  const replayPath = await save('Export protein experiment JSON', 'replayed-protein-experiment.json');
  expect(JSON.parse(await readFile(replayPath, 'utf8'))).toEqual(record);

  let library = workbench.locator('details[aria-label="Saved mapped protein experiments"]');
  await library.locator('summary').click();
  await library.getByLabel('Snapshot name', { exact: true }).fill('Mapped reference with all source coordinates');
  await library.getByRole('button', { name: 'Save snapshot locally', exact: true }).click();
  await expect(library.getByRole('status')).toContainText('Saved an immutable');
  await page.reload(); await expectExplorerIdentity(page, testInfo);
  overlay = await openReferences(page);
  workbench = overlay.getByRole('region', { name: 'Protein evidence workbench', exact: true });
  result = workbench.getByRole('region', { name: 'Protein evidence results', exact: true });
  await expect(result).toHaveCount(0);
  library = workbench.locator('details[aria-label="Saved mapped protein experiments"]');
  await library.locator('summary').click();
  await expect(library.getByLabel('Saved snapshot', { exact: true }).locator('option')).toHaveCount(2);
  await library.getByLabel('Saved snapshot', { exact: true }).selectOption({ index: 1 });
  await library.getByRole('button', { name: 'Open saved snapshot', exact: true }).click();
  await expect(library.getByRole('status')).toContainText('recomputed and verified');
  await expect(result).toContainText('Fresh replay verified');
  await expect(result).toContainText('no current genome or selected CDS was verified');
  expect(JSON.parse(await readFile(await save('Export protein experiment JSON', 'locally-reopened-protein-experiment.json'), 'utf8'))).toEqual(record);

  await workbench.getByLabel('Mapped protein chain', { exact: true }).selectOption('none');
  await expect(result).toHaveCount(0);
  await workbench.getByRole('button', { name: 'Analyze loaded protein reference', exact: true }).click();
  await expect(result).toContainText('No chain selected: geometry is unavailable');
  await expect(result).toContainText('1096 / 1132');
  await expect(result).toContainText('0 / 1132');
  await finalize();
});

test('local protein alignment and mmCIF evidence survive export, saved replay and mismatched replacement', async ({ page }, testInfo) => {
  test.setTimeout(120000);
  const { finalize } = setupTestHarness(page, testInfo);
  await page.addInitScript(() => localStorage.setItem('phage-explorer-main-prefs', JSON.stringify({ experienceLevel: 'power' })));
  const cif = 'data_literal\nloop_\n' + ['group_PDB', 'type_symbol', 'label_atom_id', 'label_alt_id', 'label_comp_id', 'label_asym_id',
    'label_seq_id', 'auth_asym_id', 'auth_seq_id', 'pdbx_PDB_ins_code', 'Cartn_x', 'Cartn_y', 'Cartn_z', 'occupancy', 'pdbx_PDB_model_num']
    .map(name => '_atom_site.' + name).join('\n') + '\n' + [
      'ATOM C CA . ALA A 1 Z -2 ? 0 0 0 1 1', 'ATOM C CA . ASP A 3 Z 10 A 3 4 0 1 1', 'ATOM C CA . GLY A 6 Z 10 B 0 0 12 1 1',
    ].join('\n') + '\n#\n';
  const msa = '>msa-target\n-MKACD-EFGH-\n>row2\n-MK-CN-EF-H-\n>row3\nAMX-CXYEYGXT\n>row4\n--KXC--EFGX-\n';
  try {
    await page.goto('/?phage=lambda&model=0');
    await expectExplorerIdentity(page, testInfo);
    const welcome = page.getByRole('dialog', { name: 'Welcome to Phage Explorer' });
    if (await welcome.isVisible()) await welcome.getByRole('button', { name: 'Skip', exact: true }).click();
    const explorerBefore = await page.getByRole('heading', { level: 1 }).textContent();
    let overlay = await openReferences(page);
    let workbench = overlay.getByRole('region', { name: 'Local mmCIF coordinate workbench', exact: true });
    await workbench.getByLabel('Local mmCIF file', { exact: true }).setInputFiles({ name: 'private.cif', mimeType: 'text/plain', buffer: Buffer.from(cif) });
    await workbench.getByLabel('Coordinate protein FASTA', { exact: true }).setInputFiles({ name: 'protein.faa', mimeType: 'text/plain', buffer: Buffer.from('>coordinate-protein\nMKACDEFGH\n') });
    await workbench.getByLabel('mmCIF label chain ID', { exact: true }).fill('A');
    await workbench.getByLabel('Protein position for polymer label 1', { exact: true }).fill('3');
    await workbench.getByLabel('Coordinate source description', { exact: true }).fill('Private literal coordinates');
    await workbench.getByLabel('Coordinate source citation', { exact: true }).fill('Coordinate notebook');
    await workbench.getByLabel('Coordinate alignment FASTA', { exact: true }).setInputFiles({ name: 'alignment.faa', mimeType: 'text/plain', buffer: Buffer.from(msa) });
    await expect(workbench.getByRole('button', { name: 'Review local mmCIF mapping', exact: true })).toBeDisabled();
    await workbench.getByLabel('Coordinate alignment target ID', { exact: true }).fill('msa-target');
    await workbench.getByLabel('Coordinate alignment source description', { exact: true }).fill('Independent private alignment');
    await workbench.getByLabel('Coordinate alignment source citation', { exact: true }).fill('Alignment notebook');
    await workbench.getByRole('button', { name: 'Review local mmCIF mapping', exact: true }).click();
    await expect(workbench).toContainText('Attached alignment alignment.faa, exact target msa-target');
    await workbench.getByLabel('Local CA distance cutoff', { exact: true }).fill('12');
    await workbench.getByRole('button', { name: 'Analyze local mmCIF geometry', exact: true }).click();
    let result = workbench.getByRole('region', { name: 'Local mmCIF geometry results', exact: true });
    await expect(result).toContainText('8 / 9');
    await expect(result).toContainText('3 / 9');
    await expect(result).toContainText('Coordinates and entropy available');
    const table = result.getByRole('table', { name: 'Explicitly mapped local C-alpha coordinates and supplied alignment evidence', exact: true });
    await expect(table.getByRole('row').nth(3).getByRole('cell').nth(2)).toHaveText('1 / -2');
    await expect(table.getByRole('row').nth(3).getByRole('cell').nth(11)).toHaveText('unavailable');
    await expect(table.getByRole('row').nth(4).getByRole('cell').nth(3)).toHaveText('unavailable');
    await expect(table.getByRole('row').nth(4).getByRole('cell').nth(11)).toHaveText('0.0000');
    await expect(table.getByRole('row').nth(5).getByRole('cell').nth(11)).toHaveText('1.0000');
    await expect(table.getByRole('row').nth(7).getByRole('cell').nth(11)).toHaveText('0.8113');
    await expect(table.getByRole('row').nth(8).getByRole('cell').nth(2)).toHaveText('6 / 10B');
    const save = async (name: string, filename: string) => {
      const pending = page.waitForEvent('download');
      await result.getByRole('button', { name, exact: true }).click();
      const downloaded = await pending;
      expect(await downloaded.failure()).toBeNull();
      const path = testInfo.outputPath(filename); await downloaded.saveAs(path);
      return { path, content: await readFile(path, 'utf8') };
    };
    const saved = await save('Export local coordinate experiment JSON', 'combined-protein.json');
    const record = JSON.parse(saved.content), evidence = record.fields.geometry.value;
    expect(record.method.version).toBe('2');
    expect(evidence.coverage).toMatchObject({ proteinResidues: 9, coordinateResidues: 3, entropyResidues: 8, coordinateAndEntropyResidues: 2 });
    expect(evidence.residues.map((row: { alignment: { column: number } }) => row.alignment.column)).toEqual([2, 3, 4, 5, 6, 8, 9, 10, 11]);
    expect(evidence.contacts.map((row: { query: { proteinPosition: number }; partner: { proteinPosition: number }; distanceAngstrom: number }) =>
      [row.query.proteinPosition, row.partner.proteinPosition, row.distanceAngstrom])).toEqual([[3, 8, 12]]);
    const residues = await save('Export local coordinate residue TSV', 'combined-residues.tsv');
    expect(residues.content).toContain('alignment_column_1based');
    expect(residues.content).toContain('Alignment notebook');
    expect(residues.content.split('\n').filter(line => line && !line.startsWith('#'))).toHaveLength(10);
    const prepared = await save('Export prepared coordinate input JSON', 'combined-input.json');
    const input = JSON.parse(prepared.content);
    expect(input.source.reference).toBe('Coordinate notebook');
    expect(input.alignment.input.source.reference).toBe('Alignment notebook');
    await workbench.getByLabel('Replay local coordinate experiment JSON', { exact: true }).setInputFiles(saved.path);
    await expect(result).toContainText('Fresh replay verified');
    expect((await save('Export local coordinate experiment JSON', 'combined-replayed.json')).content).toBe(saved.content);
    let library = workbench.locator('details[aria-label="Saved local protein geometry experiments"]');
    await library.locator('summary').first().click();
    await library.getByLabel('Snapshot name', { exact: true }).fill('Coordinates and independent alignment');
    await library.getByRole('button', { name: 'Save snapshot locally', exact: true }).click();
    await expect(library.getByRole('status')).toContainText('Saved an immutable');
    const snapshotId = await library.getByLabel('Saved snapshot', { exact: true }).inputValue();
    expect(snapshotId).not.toBe('');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(explorerBefore!);
    await page.reload(); await expectExplorerIdentity(page, testInfo);
    overlay = await openReferences(page);
    workbench = overlay.getByRole('region', { name: 'Local mmCIF coordinate workbench', exact: true });
    result = workbench.getByRole('region', { name: 'Local mmCIF geometry results', exact: true });
    await expect(result).toHaveCount(0);
    library = workbench.locator('details[aria-label="Saved local protein geometry experiments"]');
    await library.locator('summary').first().click();
    await library.getByLabel('Saved snapshot', { exact: true }).selectOption(snapshotId);
    await library.getByRole('button', { name: 'Open saved snapshot', exact: true }).click();
    await expect(library.getByRole('status')).toContainText('recomputed and verified');
    await expect(result).toContainText('Fresh replay verified');
    expect((await save('Export local coordinate experiment JSON', 'combined-restored.json')).content).toBe(saved.content);
    input.alignment.proteinId = 'row2';
    await workbench.getByLabel('Load prepared coordinate input JSON', { exact: true }).setInputFiles({ name: 'mismatched.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(input)) });
    await expect(workbench.getByRole('alert')).toContainText('complete ungapped alignment target');
    await expect(result).toContainText('explicitly matched target msa-target');
    expect((await save('Export local coordinate experiment JSON', 'combined-after-failure.json')).content).toBe(saved.content);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(explorerBefore!);
    await testInfo.attach('combined-protein-evidence', { path: saved.path, contentType: 'application/json' });
  } finally { await finalize(); }
});

test('explicit local partner chains compute literal contacts, replay exact sources and retain missing coverage', async ({ page }, testInfo) => {
  test.setTimeout(120000);
  const { finalize } = setupTestHarness(page, testInfo);
  await page.addInitScript(() => localStorage.setItem('phage-explorer-main-prefs', JSON.stringify({ experienceLevel: 'power' })));
  const cif = 'data_partner_fixture\nloop_\n' + ['group_PDB', 'type_symbol', 'label_atom_id', 'label_alt_id', 'label_comp_id', 'label_asym_id',
    'label_seq_id', 'auth_asym_id', 'auth_seq_id', 'pdbx_PDB_ins_code', 'Cartn_x', 'Cartn_y', 'Cartn_z', 'occupancy', 'pdbx_PDB_model_num']
    .map(name => '_atom_site.' + name).join('\n') + '\n' + [
      'ATOM C CA . ALA A 1 Z -2 ? 0 0 0 1 1', 'ATOM C CA . ASP A 3 Z 10 A 3 4 0 1 1', 'ATOM C CA . GLY A 6 Z 10 B 0 0 12 1 1',
      'ATOM C CA . GLY B 1 Y -8 A 0 0 4 1 1', 'ATOM C CA . THR B 3 Y -8 B 3 0 0 1 1',
      'ATOM C CA . GLY B 1 Y -8 A 0 0 90 1 2', 'ATOM C CA . GLY C 1 Y -8 ? 0 0 0 1 1',
    ].join('\n') + '\n#\n';
  try {
    await page.goto('/?phage=lambda&model=0');
    await expectExplorerIdentity(page, testInfo);
    const welcome = page.getByRole('dialog', { name: 'Welcome to Phage Explorer' });
    if (await welcome.isVisible()) await welcome.getByRole('button', { name: 'Skip', exact: true }).click();
    const overlay = await openReferences(page);
    const workbench = overlay.getByRole('region', { name: 'Local mmCIF coordinate workbench', exact: true });
    await workbench.getByLabel('Local mmCIF file', { exact: true }).setInputFiles({ name: 'complex.cif', mimeType: 'text/plain', buffer: Buffer.from(cif) });
    await workbench.getByLabel('Coordinate protein FASTA', { exact: true }).setInputFiles({ name: 'query.faa', mimeType: 'text/plain', buffer: Buffer.from('>query\nMKACDEFGH\n') });
    await workbench.getByLabel('mmCIF label chain ID', { exact: true }).fill('A');
    await workbench.getByLabel('Protein position for polymer label 1', { exact: true }).fill('3');
    await workbench.getByLabel('Coordinate source description', { exact: true }).fill('Supplied literal complex');
    await workbench.getByLabel('Coordinate source citation', { exact: true }).fill('Complex notebook');
    await workbench.getByRole('button', { name: 'Add partner chain', exact: true }).click();
    await expect(workbench.getByRole('button', { name: 'Review local mmCIF mapping', exact: true })).toBeDisabled();
    await workbench.getByLabel('Partner protein FASTA 1', { exact: true }).setInputFiles({ name: 'partner.faa', mimeType: 'text/plain', buffer: Buffer.from('>partner\nMGAT\n') });
    await workbench.getByLabel('Partner label chain 1', { exact: true }).fill('B');
    await workbench.getByLabel('Partner protein start 1', { exact: true }).fill('2');
    await workbench.getByRole('button', { name: 'Review local mmCIF mapping', exact: true }).click();
    await expect(workbench).toContainText('Explicit partners: partner / B');
    await expect(workbench.getByLabel('Include mapped partners in geometry and surface calculations', { exact: true })).toBeChecked();
    await workbench.getByLabel('Local CA distance cutoff', { exact: true }).fill('5');
    await workbench.getByLabel('Local minimum sequence separation', { exact: true }).fill('1');
    await workbench.getByRole('button', { name: 'Analyze local mmCIF geometry', exact: true }).click();
    const result = workbench.getByRole('region', { name: 'Local mmCIF geometry results', exact: true });
    await expect(result.getByRole('region', { name: 'Supplied partner chain coverage', exact: true })).toContainText('2 / 4');
    await expect(result).toContainText('3 / 9');
    await expect(result).toContainText('Complex notebook');
    await result.getByText('Supplied-chain contact pairs (4)', { exact: true }).click();
    await expect(result).toContainText('query / A → partner / B');
    const save = async (name: string, filename: string) => {
      const pending = page.waitForEvent('download');
      await result.getByRole('button', { name, exact: true }).click();
      const downloaded = await pending;
      expect(await downloaded.failure()).toBeNull();
      const path = testInfo.outputPath(filename); await downloaded.saveAs(path);
      return { path, content: await readFile(path, 'utf8') };
    };
    const saved = await save('Export local coordinate experiment JSON', 'partner-experiment.json');
    const record = JSON.parse(saved.content), evidence = record.fields.geometry.value;
    expect(record.method.version).toBe('3');
    expect(evidence.coverage).toMatchObject({ coordinateResidues: 3, partnerChains: 1, partnerCoordinateResidues: 2, interchainContacts: 3 });
    expect(evidence.partners[0]).toMatchObject({ protein: { id: 'partner', length: 4 }, coordinateResidues: 2, unmappedResidues: 2, contacts: 3 });
    expect(evidence.contacts.map((contact: { kind: string; query: { proteinPosition: number }; partner: { proteinPosition: number }; distanceAngstrom: number }) =>
      [contact.kind, contact.query.proteinPosition, contact.partner.proteinPosition, contact.distanceAngstrom])).toEqual([
        ['intrachain', 3, 5, 5], ['interchain', 3, 2, 4], ['interchain', 3, 4, 3], ['interchain', 5, 4, 4],
      ]);
    expect(evidence.residues[3].coordinate).toBeNull();
    expect(evidence.residues[3].interchainNeighbors).toBeNull();
    expect(evidence.residues[7].interchainNeighbors).toBe(0);
    const contacts = await save('Export local coordinate contact TSV', 'partner-contacts.tsv');
    expect(contacts.content).toContain('kind\tquery_protein\t');
    expect(contacts.content).toContain('interchain\tquery\tA\tZ\t3\t1\t-2\t\tA\tpartner\tB\tY\t2\t1\t-8\tA\tG\t4\n');
    const prepared = await save('Export prepared coordinate input JSON', 'partner-input.json');
    const input = JSON.parse(prepared.content);
    expect(input.structure.content).toBe(cif);
    expect(input.partners[0]).toMatchObject({ labelAsymId: 'B', proteinStart: 2, protein: { id: 'partner', sequence: 'MGAT' } });
    await workbench.getByLabel('Replay local coordinate experiment JSON', { exact: true }).setInputFiles(saved.path);
    await expect(result).toContainText('Fresh replay verified');
    expect((await save('Export local coordinate experiment JSON', 'partner-replayed.json')).content).toBe(saved.content);
    input.partners[0].labelAsymId = 'missing';
    await workbench.getByLabel('Load prepared coordinate input JSON', { exact: true }).setInputFiles({ name: 'missing-partner.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(input)) });
    await expect(workbench.getByRole('alert')).toContainText('Partner chain missing');
    expect((await save('Export local coordinate experiment JSON', 'partner-after-failure.json')).content).toBe(saved.content);
    await workbench.getByLabel('Include mapped partners in geometry and surface calculations', { exact: true }).uncheck();
    await workbench.getByRole('button', { name: 'Analyze local mmCIF geometry', exact: true }).click();
    await expect(result).toContainText('partner contacts were not computed');
    const chainSaved = await save('Export local coordinate experiment JSON', 'partner-chain-only.json');
    const chain = JSON.parse(chainSaved.content).fields.geometry.value;
    expect(chain.coverage.interchainContacts).toBeNull();
    expect(chain.partners[0].contacts).toBeNull();
    expect(chain.contacts).toHaveLength(1);
    expect(chain.residues[2].interchainNeighbors).toBeNull();
    // Inspecting a new mapping defaults to its available partners; manual edits
    // and saved experiment options retain the user's explicit scope.
    await workbench.getByLabel('Load prepared coordinate input JSON', { exact: true }).setInputFiles(prepared.path);
    await expect(workbench.getByLabel('Include mapped partners in geometry and surface calculations', { exact: true })).toBeChecked();
    await workbench.getByLabel('Include mapped partners in geometry and surface calculations', { exact: true }).uncheck();
    await workbench.getByLabel('Local CA distance cutoff', { exact: true }).fill('4');
    await expect(workbench.getByLabel('Include mapped partners in geometry and surface calculations', { exact: true })).not.toBeChecked();
    await workbench.getByLabel('Replay local coordinate experiment JSON', { exact: true }).setInputFiles(chainSaved.path);
    await expect(result).toContainText('Fresh replay verified');
    await expect(workbench.getByLabel('Include mapped partners in geometry and surface calculations', { exact: true })).not.toBeChecked();
    await testInfo.attach('partner-geometry-evidence', { path: saved.path, contentType: 'application/json' });
  } finally { await finalize(); }
});

test('closing and changing phage while the real protein worker is loading cannot accept stale evidence', async ({ page }, testInfo) => {
  const { finalize } = setupTestHarness(page, testInfo);
  await page.addInitScript(() => localStorage.setItem('phage-explorer-main-prefs', JSON.stringify({ experienceLevel: 'power' })));
  let release!: () => void, reached!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const requested = new Promise<void>(resolve => { reached = resolve; });
  await page.route(/protein-evidence\.worker[^/]*\.(?:js|ts)(?:\?.*)?$/, async route => {
    reached(); await held; await route.continue();
  });
  try {
    await page.goto('/?phage=lambda&model=0');
    await expectExplorerIdentity(page, testInfo);
    const welcome = page.getByRole('dialog', { name: 'Welcome to Phage Explorer' });
    if (await welcome.isVisible()) await welcome.getByRole('button', { name: 'Skip', exact: true }).click();
    let overlay = await openReferences(page);
    const workbench = overlay.getByRole('region', { name: 'Protein evidence workbench', exact: true });
    await workbench.getByRole('button', { name: 'Select mapped protein CDS', exact: true }).click();
    await workbench.getByRole('button', { name: 'Analyze mapped protein CDS', exact: true }).click();
    await requested;
    await expect(workbench.getByRole('button', { name: 'Cancel protein analysis', exact: true })).toBeVisible();
    await selectPhage(page, 'T4'); overlay = await openReferences(page); release();
    await expect(overlay.getByRole('status')).toContainText('No versioned protein reference');
    await expect(overlay.getByRole('region', { name: 'Protein evidence results', exact: true })).toHaveCount(0);
    await expect(overlay.getByRole('button', { name: 'Analyze mapped protein CDS', exact: true })).toBeDisabled();
    await finalize();
  } finally { release(); }
});
