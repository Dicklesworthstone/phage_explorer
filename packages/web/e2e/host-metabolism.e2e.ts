import { test, expect, type Page } from '@playwright/test';
import { createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord } from '../../core/src/analysis-result';
import { ECOLI_CORE_REFERENCE } from '../../core/src/analysis/host-metabolism-reference';

// Independent algebra: -EX=A+B=BIO. Baseline objective=10, routes can each
// carry anything in [0,10]. Simultaneous capacities A<=2,B<=3 reduce it to 5.
const COBRA = { id: 'parallel', compartments: { c: 'cytosol' },
  metabolites: [{ id: 'a', compartment: 'c' }, { id: 'b', compartment: 'c' }], reactions: [
    { id: 'EX', metabolites: { a: -1 }, lower_bound: -10, upper_bound: 0 },
    { id: 'A', name: '<b>literal route</b>', metabolites: { a: -1, b: 1 }, lower_bound: 0, upper_bound: 10 },
    { id: 'B', metabolites: { a: -1, b: 1 }, lower_bound: 0, upper_bound: 10 },
    { id: 'BIO', metabolites: { b: -1 }, lower_bound: 0, upper_bound: 100, objective_coefficient: 1 },
  ] };
async function download(page: Page, action: () => Promise<void>): Promise<string> {
  const pending = page.waitForEvent('download'); await action(); const stream = await (await pending).createReadStream();
  if (!stream) throw new Error('Export was not available'); const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk); return Buffer.concat(chunks).toString('utf8');
}

test('GenBank candidates reach explicit host scenarios and source-preserving replay through real workers', async ({ page }) => {
  const errors: string[] = [], privateRequests: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if ((request.url() + ' ' + (request.postData() ?? '')).includes('private-annotation-source')) privateRequests.push(request.url()); });
  const cobra = structuredClone(COBRA);
  Object.assign(cobra.reactions[1], { upper_bound: 2, annotation: { 'ec-code': '1.1.1.1' } });
  cobra.reactions[2].upper_bound = 0; // Independent conservation: A = BIO, so baseline 2 -> explicit capacity 5.
  const model = { format: 'phage-explorer-host-model', version: 1,
    source: { kind: 'demo', name: 'Annotation algebra control', version: '1', organism: 'Synthetic', strain: 'None', accession: 'fixture',
      reference: 'Conservation, not biological calibration', license: 'CC0', fluxUnits: 'arbitrary', objectiveUnits: 'arbitrary' },
    medium: { name: 'Source bounds', reference: 'Explicit', bounds: [] }, cobra };
  const genbank = 'LOCUS       PRIVATE 18 bp DNA linear\nVERSION     PRIVATE.1\nFEATURES             Location/Qualifiers\n     gene            1..9\n                     /locus_tag="cds1"\n     CDS             1..9\n                     /locus_tag="cds1"\n                     /EC_number="1.1.1.1"\n                     /note="<b>literal annotation</b>"\n     CDS             10..18\n                     /locus_tag="cds2"\n                     /EC_number="1.1.1.-"\nORIGIN\n        1 atgaaataaatgaaataa\n//\n';
  await page.goto('/?workspace=host-metabolism');
  const panel = page.getByRole('region', { name: 'Sourced host metabolism', exact: true });
  await panel.getByLabel('Import host-model dataset or saved experiment JSON', { exact: true }).setInputFiles({ name: 'host.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(model)) });
  const annotations = panel.getByRole('region', { name: 'GenBank reaction mapping', exact: true });
  await annotations.getByLabel('Functional annotation GenBank file', { exact: true }).setInputFiles({ name: 'private.gb', mimeType: 'text/plain', buffer: Buffer.from(genbank) });
  await annotations.getByLabel('Functional annotation source reference', { exact: true }).fill('private-annotation-source');
  await annotations.getByLabel('Functional annotation license or permissions', { exact: true }).fill('CC0 fixture');
  await annotations.getByRole('button', { name: 'Find exact annotation candidates', exact: true }).click();
  await expect(annotations.getByTestId('host-annotation-coverage')).toContainText('1 of 2 distinct CDS');
  await expect(panel.getByTestId('host-model-result')).toHaveCount(0);
  await expect(annotations.getByRole('table', { name: 'GenBank reaction candidates' })).toContainText('Incomplete or unsupported EC values');
  await expect(annotations.getByLabel('Supported CDS reaction candidate', { exact: true }).locator('option')).toHaveCount(1);
  await annotations.getByLabel('Annotation scenario upper bound', { exact: true }).fill('5');
  await annotations.getByLabel('Annotation capacity hypothesis', { exact: true }).fill('Hypothetical five-unit capacity, not inferred enzyme kinetics');
  await annotations.getByRole('button', { name: 'Add annotation hypothesis', exact: true }).click();
  await annotations.getByRole('button', { name: 'Run annotation-backed host scenario', exact: true }).click();
  const result = panel.getByTestId('host-model-result'); await expect(result).toBeVisible();
  const content = await download(page, () => panel.getByRole('button', { name: 'Export accepted host experiment', exact: true }).click());
  const record = await parseAnalysisRecord(content), experiment = record.fields.experiment.value as { flux: { baseline: { objective: number }; perturbed: { objective: number } } };
  expect(record.method.id).toBe('host-annotation-flux'); expect(experiment.flux.baseline.objective).toBe(2); expect(experiment.flux.perturbed.objective).toBe(5);
  expect((record.inputs[1].data as { genbank: { text: string } }).genbank.text).toBe(genbank);
  await annotations.getByLabel('Annotation scenario upper bound', { exact: true }).fill('9');
  expect((await parseAnalysisRecord(await download(page, () => panel.getByRole('button', { name: 'Export accepted host experiment', exact: true }).click()))).resultId).toBe(record.resultId);
  await page.reload();
  await panel.getByLabel('Import host-model dataset or saved experiment JSON', { exact: true }).setInputFiles({ name: 'saved.json', mimeType: 'application/json', buffer: Buffer.from(content) });
  await expect(panel.getByTestId('host-model-status')).toContainText('Verified host-model replay');
  await expect(result).toHaveAttribute('data-result-id', record.resultId);
  await expect(annotations.getByRole('table', { name: 'Draft annotation hypotheses' })).toContainText('five-unit capacity');
  await annotations.getByLabel('Functional annotation GenBank file', { exact: true }).setInputFiles({ name: 'invalid.gb', mimeType: 'text/plain', buffer: Buffer.from('LOCUS malformed') });
  await annotations.getByRole('button', { name: 'Find exact annotation candidates', exact: true }).click();
  await expect(panel.getByRole('alert')).toBeVisible(); await expect(result).toHaveAttribute('data-result-id', record.resultId);
  expect(errors).toEqual([]); expect(privateRequests).toEqual([]);
});

test('private COBRA models reach actual workers, simultaneous scenario ranges and verified replay', async ({ page }) => {
  test.setTimeout(180000);
  const errors: string[] = [], privateRequests: string[] = [], referenceRequests: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.url() === ECOLI_CORE_REFERENCE.url) referenceRequests.push(request.url());
    const details = `${request.url()} ${request.postData() ?? ''}`;
    if (details.includes('private-host-fixture') || details.includes('field-medium-evidence')) privateRequests.push(details);
  });
  let release: (() => void) | undefined;
  try {
    await page.goto('/?workspace=host-metabolism');
    const panel = page.getByRole('region', { name: 'Sourced host metabolism', exact: true });
    await expect(panel).toBeVisible(); await expect(panel.getByTestId('host-model-result')).toHaveCount(0);
    await panel.getByLabel('COBRA model JSON', { exact: true }).fill(JSON.stringify(COBRA));
    for (const [label, value] of Object.entries({
      'Host model name': 'private-host-fixture', 'Host model version': '1', 'Host organism': 'Synthetic test', 'Host strain': 'Not biological',
      'Host model accession': 'analytical-reference', 'Host model source reference': 'independent conservation law', 'Host model license or permissions': 'CC0',
      'Host reaction flux units': 'arbitrary units', 'Host objective units': 'arbitrary units', 'Host medium name': 'Ten units', 'Host medium reference and assumptions': 'field-medium-evidence',
    })) await panel.getByLabel(label, { exact: true }).fill(value);
    await panel.getByLabel('Host model provenance category', { exact: true }).selectOption('demo');
    await panel.getByRole('button', { name: 'Load and validate host model', exact: true }).click();
    await expect(panel.getByTestId('host-model-status')).toContainText('Host model loaded');
    await expect(panel.getByTestId('host-model-result')).toHaveCount(0);
    await panel.getByLabel('Flux-range reactions (up to 12)', { exact: true }).selectOption(['A', 'B', 'BIO']);
    const add = async (reaction: string, lower: string, upper: string) => {
      await panel.getByLabel('Mapped model reaction', { exact: true }).selectOption(reaction);
      await panel.getByLabel('Scenario lower bound', { exact: true }).fill(lower);
      await panel.getByLabel('Scenario upper bound', { exact: true }).fill(upper);
      await panel.getByLabel('Reaction-change reference', { exact: true }).fill('analytical capacity constraint');
      await panel.getByLabel('Capacity-change explanation', { exact: true }).fill('User-selected signed absolute bound; not biological activity');
      await panel.getByRole('button', { name: 'Add reaction change', exact: true }).click();
    };
    await add('A', '0', '2'); await add('B', '0', '3');
    await panel.getByRole('button', { name: 'Run host-model scenarios', exact: true }).click();
    const result = panel.getByTestId('host-model-result'); await expect(result).toBeVisible();
    const exported = () => download(page, () => panel.getByRole('button', { name: 'Export accepted host experiment', exact: true }).click());
    const content = await exported(), record = await parseAnalysisRecord(content);
    const baseline = record.fields.baseline.value as { objective: number; ranges: Array<{reactionId: string; minimum: {value: number}; maximum: {value: number}}> };
    const scenario = record.fields.perturbed.value as typeof baseline;
    expect(baseline.objective).toBe(10); expect(scenario.objective).toBe(5);
    expect((record.fields.comparison.value as {objectiveDelta: number}).objectiveDelta).toBe(-5);
    const a = baseline.ranges.find(row => row.reactionId === 'A')!;
    expect(a.minimum.value).toBeCloseTo(0, 6); expect(a.maximum.value).toBeCloseTo(10, 6);
    expect(scenario.ranges.find(row => row.reactionId === 'A')!.minimum.value).toBeCloseTo(2, 5);
    expect(record.fields.baseline.kind).toBe('demo');
    await expect(panel.getByRole('table', { name: 'Host fluxes and alternative-optimum ranges', exact: true })).toContainText('<b>literal route</b>');
    await expect(panel.locator('b').filter({ hasText: 'literal route' })).toHaveCount(0);
    await panel.getByLabel('Allowed absolute objective loss', { exact: true }).fill('1');
    expect((await parseAnalysisRecord(await exported())).resultId).toBe(record.resultId);
    const library = panel.locator('details[aria-label="Saved host-model experiments"]');
    await library.locator('summary').click();
    await library.getByLabel('Snapshot name', { exact: true }).fill('Private host scenario');
    await library.getByRole('button', { name: 'Save snapshot locally', exact: true }).click();
    await expect(library.getByRole('status')).toContainText('Saved an immutable local snapshot');
    expect(referenceRequests).toEqual([]);
    await panel.getByText('Use a published E. coli reference model', { exact: true }).click();
    await page.route(ECOLI_CORE_REFERENCE.url, route => route.fulfill({ status: 503, body: '',
      headers: { 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin' } }));
    await panel.getByRole('button', { name: 'Download and verify E. coli core model', exact: true }).click();
    await expect(panel.getByRole('alert')).toContainText('HTTP 503');
    await expect(result).toHaveAttribute('data-result-id', record.resultId);
    expect(referenceRequests).toEqual([ECOLI_CORE_REFERENCE.url]);
    await page.unroute(ECOLI_CORE_REFERENCE.url);
    await panel.getByLabel('Verify original E. coli core JSON file', { exact: true })
      .setInputFiles({ name: 'changed-e-coli-core.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(COBRA)) });
    await expect(panel.getByRole('alert')).toContainText('checksum mismatch');
    await expect(result).toHaveAttribute('data-result-id', record.resultId);
    expect(referenceRequests).toHaveLength(1);
    await page.reload(); await expect(panel).toBeVisible();
    await expect(result).toHaveCount(0); // Saving is explicit; startup never silently restores a model.
    await library.locator('summary').click();
    const savedOption = library.getByLabel('Saved snapshot', { exact: true }).locator('option').filter({ hasText: 'Private host scenario' });
    await expect(savedOption).toHaveCount(1);
    await library.getByLabel('Saved snapshot', { exact: true }).selectOption(await savedOption.getAttribute('value') as string);
    await library.getByRole('button', { name: 'Open saved snapshot', exact: true }).click();
    await expect(library.getByRole('status')).toContainText('Saved experiment recomputed and verified');
    await expect(result).toHaveAttribute('data-result-id', record.resultId);
    await expect(panel.getByLabel('Allowed absolute objective loss', { exact: true })).toHaveValue('0');
    expect(referenceRequests).toHaveLength(1); // Complete saved model replay does not contact the publisher.
    const load = (text: string) => panel.getByLabel('Import host-model dataset or saved experiment JSON', { exact: true })
      .setInputFiles({ name: 'private-host-fixture.json', mimeType: 'application/json', buffer: Buffer.from(text) });
    await load(content); await expect(panel.getByTestId('host-model-status')).toContainText('Verified host-model replay');
    await expect(result).toHaveAttribute('data-result-id', record.resultId);
    expect((await parseAnalysisRecord(await exported())).resultId).toBe(record.resultId);
    const forged = await parseAnalysisRecord(content); (forged.fields.baseline.value as Record<string, unknown>).objective = 500;
    const signed = await createAnalysisRecord({ ...forged, inputs: forged.inputs.map(({ sha256: _sha, ...input }) => input) });
    await load(serializeAnalysisRecord(signed)); await expect(panel.getByRole('alert')).toContainText('Fresh host-model results differ');
    await expect(result).toHaveAttribute('data-result-id', record.resultId);
    // Stall the actual worker module load, not a mocked computed response.
    let requested = false; const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route(/host-metabolism\.worker[^/]*\.(?:ts|js)/, async route => { requested = true; await gate; await route.continue().catch(() => {}); });
    await load(content); await expect.poll(() => requested).toBe(true);
    await panel.getByRole('button', { name: 'Cancel host-model work', exact: true }).click(); release?.();
    await expect(panel.getByTestId('host-model-status')).toContainText('Host-model work cancelled');
    await expect(result).toHaveAttribute('data-result-id', record.resultId);
    await page.unroute(/host-metabolism\.worker[^/]*\.(?:ts|js)/);
    await load('{}'); await expect(panel.getByRole('alert')).toContainText('Unsupported host-model');
    await expect(result).toHaveAttribute('data-result-id', record.resultId);
    await add('EX', '0', '0');
    await panel.getByRole('button', { name: 'Remove A', exact: true }).click(); await add('A', '1', '2');
    await panel.getByRole('button', { name: 'Run host-model scenarios', exact: true }).click();
    await expect(panel.getByTestId('host-model-status')).toContainText('computed');
    await expect(panel.getByTestId('host-model-objectives')).toContainText('infeasible');
    const failure = await parseAnalysisRecord(await exported());
    expect((failure.fields.comparison.value as {objectiveDelta: number | null}).objectiveDelta).toBeNull();
    expect(privateRequests).toEqual([]); expect(errors).toEqual([]);
  } finally { release?.(); }
});

test('minimum-total-flux selection retains the primary optimum, ordinary ranges, draft isolation and replay identity', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/?workspace=host-metabolism');
  const panel = page.getByRole('region', { name: 'Sourced host metabolism', exact: true });
  await expect(panel).toBeVisible();
  const input = { format: 'phage-explorer-host-model', version: 1,
    source: { kind: 'demo', name: 'Independent pFBA fixture', version: '1', organism: 'Synthetic', strain: 'Not biological', accession: 'pfba-control',
      reference: 'EX=-10, A+B=BIO=10; all minimum-flux points have total absolute flux 30.', license: 'CC0', fluxUnits: 'arbitrary flux', objectiveUnits: 'arbitrary flux' },
    medium: { name: 'Ten-unit supplied medium', reference: 'Preserve explicit input bounds', bounds: [] }, cobra: COBRA };
  const load = (content: string) => panel.getByLabel('Import host-model dataset or saved experiment JSON', { exact: true })
    .setInputFiles({ name: 'minimum-flux.json', mimeType: 'application/json', buffer: Buffer.from(content) });
  const exported = () => download(page, () => panel.getByRole('button', { name: 'Export accepted host experiment', exact: true }).click());
  await load(JSON.stringify(input));
  await expect(panel.getByTestId('host-model-status')).toContainText('Host model loaded');
  await panel.getByLabel('Flux-range reactions (up to 12)', { exact: true }).selectOption(['A', 'B', 'BIO']);
  await panel.getByLabel('Allowed absolute objective loss', { exact: true }).fill('5');
  const choice = panel.getByLabel('Compute minimum-total-flux solutions (pFBA)', { exact: true });
  await choice.check();
  await panel.getByRole('button', { name: 'Run host-model scenarios', exact: true }).click();
  await expect(panel.getByTestId('host-pfba-baseline')).toContainText('optimal');
  await expect(panel.getByRole('columnheader', { name: 'Baseline pFBA point', exact: true })).toBeVisible();
  const content = await exported(), record = await parseAnalysisRecord(content);
  const baseline = record.fields.baseline.value as {
    objective: number; parsimonious: { status: string; primaryObjective: number; totalAbsoluteFlux: number; fluxes: Record<string, number> };
    ranges: Array<{ reactionId: string; minimum: { value: number }; maximum: { value: number } }>;
  };
  expect(record.method.version).toBe('2'); expect(record.parameters.parsimonious).toBe(true);
  expect(baseline.objective).toBe(10); expect(baseline.parsimonious.status).toBe('optimal');
  expect(baseline.parsimonious.primaryObjective).toBeCloseTo(10, 5);
  expect(baseline.parsimonious.totalAbsoluteFlux).toBeCloseTo(30, 5);
  expect(baseline.parsimonious.fluxes.EX).toBeCloseTo(-10, 5);
  expect(baseline.parsimonious.fluxes.A + baseline.parsimonious.fluxes.B).toBeCloseTo(10, 5);
  expect(baseline.ranges.find(range => range.reactionId === 'BIO')!.minimum.value).toBeCloseTo(5, 5);
  for (const reaction of ['A', 'B']) expect(baseline.ranges.find(range => range.reactionId === reaction)!.maximum.value).toBeCloseTo(10, 5);

  await choice.uncheck();
  expect((await parseAnalysisRecord(await exported())).resultId).toBe(record.resultId);
  await load(content);
  await expect(panel.getByTestId('host-model-status')).toContainText('Verified host-model replay');
  await expect(choice).toBeChecked();
  await expect(panel.getByLabel('Allowed absolute objective loss', { exact: true })).toHaveValue('5');
  expect((await parseAnalysisRecord(await exported())).resultId).toBe(record.resultId);

  const forged = await parseAnalysisRecord(content);
  ((forged.fields.baseline.value as Record<string, unknown>).parsimonious as Record<string, unknown>).totalAbsoluteFlux = 1;
  const rehashed = await createAnalysisRecord({ ...forged, inputs: forged.inputs.map(({ sha256: _hash, ...row }) => row) });
  await load(serializeAnalysisRecord(rehashed));
  await expect(panel.getByRole('alert')).toContainText('Fresh host-model results differ');
  expect((await parseAnalysisRecord(await exported())).resultId).toBe(record.resultId);
  expect(errors).toEqual([]);
});
