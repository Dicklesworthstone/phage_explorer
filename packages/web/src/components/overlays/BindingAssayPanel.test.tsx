import React from 'react';
import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createBindingRecord, createBindingTemplate, exportBindingTsv } from '../../../../core/src/analysis/equilibrium-binding';
import { serializeAnalysisRecord } from '../../../../core/src/analysis-result';
import type { AcceptedBinding } from '../../workers/BindingAssaySession';
import { BindingAssayResults } from './BindingAssayPanel';

async function accepted(input = createBindingTemplate()): Promise<AcceptedBinding> {
  const inputText = JSON.stringify(input), record = await createBindingRecord(inputText);
  return { input, inputText, record, json: serializeAnalysisRecord(record), tsv: exportBindingTsv(record), verifiedReplay: false };
}
const save = () => {};
describe('accepted binding measurements, profiles and provenance', () => {
  it('shows the real fitted oracle and both support endpoints without a calibrated-confidence claim', async () => {
    const result = await accepted(), markup = renderToStaticMarkup(<BindingAssayResults accepted={result} dirty save={save} />);
    expect(markup).toContain('Conditional Kd: 5 nM'); expect(markup).toContain('4.13985'); expect(markup).toContain('5.99055');
    expect(markup).toContain('crossed'); expect(markup).toContain('SYNTHETIC — NOT EMPIRICAL AFFINITY EVIDENCE');
    expect(markup).toContain('Draft edits are not applied'); expect(markup).toContain('not calibrated confidence intervals');
    expect(markup).toContain('data-result-id="' + result.record.resultId + '"');
    expect((markup.match(/<svg/g) ?? []).length).toBe(3);
  });

  it('escapes molecular identity and source text and distinguishes supplied measurements', async () => {
    const input = createBindingTemplate(); input.title = '<img src=x onerror=alert(1)>'; input.ligand.id = '<b>private ligand</b>';
    input.provenance.kind = 'user-supplied'; const result = await accepted(input); result.verifiedReplay = true;
    const markup = renderToStaticMarkup(<BindingAssayResults accepted={result} save={save} />);
    expect(markup).toContain('&lt;img src=x onerror=alert(1)&gt;'); expect(markup).not.toContain('<img');
    expect(markup).toContain('&lt;b&gt;private ligand&lt;/b&gt;'); expect(markup).not.toContain('<b>private');
    expect(markup).toContain('USER-SUPPLIED — SOURCE NOT INDEPENDENTLY VERIFIED'); expect(markup).toContain('fresh replay');
  });

  it('renders unresolved flat and search-limited evidence without a finite identified Kd', async () => {
    const input = createBindingTemplate();
    input.csv = 'ligand_total_nM,signal,signal_sd\n0,3,.1\n5,3,.1\n20,3,.1\n';
    let markup = renderToStaticMarkup(<BindingAssayResults accepted={await accepted(input)} save={save} />);
    expect(markup).toContain('Conditional Kd: Unresolved'); expect(markup).toContain('unidentifiable'); expect(markup).toContain('search-boundary');
    expect(markup).not.toContain('NaN'); expect(markup).not.toContain('Infinity');
    const limited = createBindingTemplate(); limited.options.kdMinNm = 6;
    markup = renderToStaticMarkup(<BindingAssayResults accepted={await accepted(limited)} save={save} />);
    expect(markup).toContain('range-limited'); expect(markup).toContain('Conditional Kd: Unresolved');
    expect(markup).toContain('computational limit');
  });

  it('paginates every independent replicate while retaining complete exports and finite one-level charts', async () => {
    const input = createBindingTemplate(); input.csv = 'ligand_total_nM,signal,signal_sd\n' + '8,4,.1\n'.repeat(53);
    const result = await accepted(input);
    const first = renderToStaticMarkup(<BindingAssayResults accepted={result} save={save} />);
    const last = renderToStaticMarkup(<BindingAssayResults accepted={result} page={1} save={save} />);
    expect((first.match(/data-testid="binding-observation"/g) ?? []).length).toBe(50);
    expect((last.match(/data-testid="binding-observation"/g) ?? []).length).toBe(3);
    expect(first).not.toContain('NaN'); expect(first).not.toContain('Infinity'); expect(last).toContain('51–53');
    expect(result.tsv.split('\n').filter(line => line.startsWith('8\t')).length).toBe(53);
  });
});
