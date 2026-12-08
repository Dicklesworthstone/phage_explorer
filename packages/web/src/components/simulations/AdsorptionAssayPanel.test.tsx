import React from 'react';
import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createAdsorptionRecord, createAdsorptionTemplate, exportAdsorptionTsv, parseAdsorptionInput } from '../../../../core/src/analysis/adsorption-assay';
import { serializeAnalysisRecord } from '../../../../core/src/analysis-result';
import type { AcceptedAdsorption } from '../../workers/AdsorptionAssaySession';
import { AdsorptionAssayPanel, AdsorptionAssayResults, adsorptionDraftContent, adsorptionDraftFor } from './AdsorptionAssayPanel';

async function accepted(input = createAdsorptionTemplate()): Promise<AcceptedAdsorption> {
  const inputText = JSON.stringify(input), record = await createAdsorptionRecord(inputText);
  return { input, inputText, record, json: serializeAnalysisRecord(record), tsv: exportAdsorptionTsv(record), verifiedReplay: false };
}
const save = () => {};
describe('controlled adsorption input and accepted evidence', () => {
  it('opens with empty measurements and requires explicit scientific declarations and numeric densities', () => {
    const initial = renderToStaticMarkup(<AdsorptionAssayPanel />);
    expect(initial).not.toContain('data-testid="adsorption-result"'); expect(initial).not.toContain('Synthetic controlled-adsorption arithmetic example');
    const input = createAdsorptionTemplate(), draft = adsorptionDraftFor(input);
    expect(parseAdsorptionInput(adsorptionDraftContent(draft))).toEqual(input);
    expect(() => adsorptionDraftContent({ ...draft, preReplication: false })).toThrow(/Declare/);
    expect(() => adsorptionDraftContent({ ...draft, runs: draft.runs.map((run, i) => i === 1 ? { ...run, hostCellsPerMl: '' } : run) })).toThrow(/explicit finite host density/);
    expect(() => adsorptionDraftContent({ ...draft, temperatureC: '0x10' })).toThrow(/explicit finite/);
  });

  it('reports both independent rates, four support endpoints, control concentrations and all original plates', async () => {
    const result = await accepted(), html = renderToStaticMarkup(<AdsorptionAssayResults accepted={result} dirty save={save} />);
    expect(html).toContain('Conditional adsorption k: 6.93147e-10'); expect(html).toContain('Background loss d: 0.0693147');
    expect(html).toContain('Status: estimated'); expect(html).toContain('SYNTHETIC — NOT EMPIRICAL ADSORPTION EVIDENCE');
    expect(html).toContain('Draft edits are not applied'); expect(html).toContain('not calibrated confidence intervals');
    expect(html).toContain('data-result-id="' + result.record.resultId + '"');
    expect((html.match(/>crossed</g) ?? []).length).toBe(4); expect((html.match(/<svg/g) ?? []).length).toBe(2);
    expect((html.match(/data-testid="adsorption-observation"/g) ?? []).length).toBe(9);
  });

  it('shows no fabricated finite rates or invalid charts when all counts are zero', async () => {
    const input = createAdsorptionTemplate();
    for (const run of input.runs) run.csv = 'time_min,plaque_count,dilution_fraction,volume_ml\n0,0,.001,.1\n10,0,.001,.1\n20,0,.001,.1\n';
    const html = renderToStaticMarkup(<AdsorptionAssayResults accepted={await accepted(input)} save={save} />);
    expect(html).toContain('Status: unidentifiable'); expect(html).toContain('Conditional adsorption k: Unresolved');
    expect(html).toContain('Background loss d: Unresolved'); expect(html).not.toContain('NaN'); expect(html).not.toContain('Infinity');
  });

  it('escapes supplied identities and paginates every independent replicate without truncating exported observations', async () => {
    const input = createAdsorptionTemplate(); input.title = '<img src=x onerror=alert(1)>'; input.provenance.kind = 'user-supplied';
    input.preparation.phageId = '<b>private phage</b>';
    for (const run of input.runs) { const [header, ...rows] = run.csv.trim().split('\n'); run.csv = header + '\n' + (rows.join('\n') + '\n').repeat(7); }
    const result = await accepted(input); result.verifiedReplay = true;
    const first = renderToStaticMarkup(<AdsorptionAssayResults accepted={result} save={save} />);
    const last = renderToStaticMarkup(<AdsorptionAssayResults accepted={result} page={1} save={save} />);
    expect(first).toContain('&lt;img src=x onerror=alert(1)&gt;'); expect(first).not.toContain('<img');
    expect(first).toContain('&lt;b&gt;private phage&lt;/b&gt;'); expect(first).not.toContain('<b>private');
    expect(first).toContain('USER-SUPPLIED — SOURCE NOT INDEPENDENTLY VERIFIED'); expect(first).toContain('fresh replay');
    expect((first.match(/data-testid="adsorption-observation"/g) ?? []).length).toBe(50);
    expect((last.match(/data-testid="adsorption-observation"/g) ?? []).length).toBe(13); expect(last).toContain('51–63');
    expect(result.tsv.split('\n').filter(line => /^(control|host-1|host-2)\t/.test(line)).length).toBe(63);
  });
});
