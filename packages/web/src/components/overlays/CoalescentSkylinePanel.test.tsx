import React from 'react';
import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TemporalDataset } from '../../../../core/src/analysis/temporal-signal';
import { executeTemporalRequest, temporalSkylineRequest, type TemporalWorkResult } from '../../workers/TemporalSignalSession';
import { CoalescentSkylinePanel } from './CoalescentSkylinePanel';

function dataset(): TemporalDataset {
  return { format: 'phage-explorer-temporal-signal', version: 1, name: 'Independent serial quartet',
    source: { kind: 'local', description: 'Hand-derived synthetic dated branches', reference: null, license: 'CC0 fixture' },
    tree: { newick: '((A:.02,B:.04)X:.08,(C:.03,D:.05)Y:.11)R;', units: 'substitutions/site', inferredWithoutDates: true,
      method: 'Independent arithmetic fixture', rooting: 'Known synthetic root', alignmentProvenance: 'Synthetic 0.01 substitutions/site/year' },
    samples: ['A', 'B', 'C', 'D'].map((id, index) => ({ id, accession: null, collectionDate: 2000 + 2 * index,
      dateSource: 'Exact synthetic date', permutationGroup: null })) };
}
async function accepted(supportDeviance?: number, input = dataset()): Promise<TemporalWorkResult> {
  const parent = await executeTemporalRequest({ kind: 'date', dataset: input,
    options: { rateMode: 'fixed', fixedRate: .01, rateSource: 'Independent synthetic fixture rate' } });
  return executeTemporalRequest(temporalSkylineRequest(parent, { eventsPerGroup: 2,
    ...(supportDeviance === undefined ? {} : { supportDeviance }) }));
}
const render = (value: TemporalWorkResult, busy = false) => renderToStaticMarkup(
  <CoalescentSkylinePanel accepted={value} busy={busy} run={async () => { throw new Error('No computation during render.'); }}/>);

describe('conditional skyline support presentation', () => {
  it('plots individual support ranges and renders their accepted likelihood threshold and numerical bounds', async () => {
    const value = await accepted(2), html = render(value);
    assert.equal(value.skylineRecord!.method.version, '2.0.0');
    assert.ok(html.includes('Accepted support deviance: 2; minimum relative likelihood: 0.3678794'));
    assert.equal((html.match(/data-skyline-support=/g) ?? []).length, 2);
    assert.equal((html.match(/data-skyline-group=/g) ?? []).length, 2);
    assert.ok(html.includes(`<td>${(6 * .4241463687751388).toPrecision(7)}</td>`));
    assert.ok(html.includes(`<td>${(6 * 3.3144458236686757).toPrecision(7)}</td>`));
    assert.ok(html.includes('fixed dated genealogy and event grouping, for each group separately'));
    assert.ok(html.includes('not a simultaneous band')); assert.ok(html.includes('No confidence or credible intervals are estimated'));
    assert.ok(html.includes(value.skylineRecord!.resultId)); assert.ok(html.includes(value.datingRecord!.resultId));
    assert.doesNotMatch(html, /NaN|Infinity|95%/);
  });

  it('keeps restored point-only records free of invented support bounds despite the new draft default', async () => {
    const value = await accepted(), html = render(value);
    assert.equal(value.skylineRecord!.method.version, '1.0.0');
    assert.ok(html.includes('conditional likelihood support was not requested'));
    assert.ok(html.includes('Likelihood support deviance cutoff (optional)'));
    assert.doesNotMatch(html, /data-skyline-support=|<th>Support lower|Accepted support deviance:/);
    assert.match(html, /min="0\.01" max="100" step="any" value="2"/);
  });

  it('renders zero-exposure estimates and bounds as unavailable without drawing false bands', async () => {
    const input = dataset();
    input.tree.newick = '((A:0,B:0)X:.01,C:0)R;';
    input.samples = input.samples.slice(0, 3).map(sample => ({ ...sample, collectionDate: sample.id === 'C' ? 2000 : 2001 }));
    const value = await accepted(2, input), html = render(value);
    assert.equal(value.skyline!.groups.length, 1);
    assert.ok(html.includes('1 groups without both finite support endpoints'));
    assert.ok(html.includes('Unavailable (zero exposure)'));
    assert.ok(html.includes('<td>Unavailable</td><td>Unavailable</td><td>zero-exposure</td>'));
    assert.doesNotMatch(html, /data-skyline-support=|data-skyline-group=|NaN|Infinity/);
  });

  it('keeps accepted settings and evidence visible while a replacement computation locks the controls', async () => {
    const value = await accepted(.5), html = render(value, true);
    assert.ok(html.includes('Accepted support deviance: 0.5;'));
    assert.ok(html.includes('Editing the draft does not change these results or their exports'));
    assert.match(html, /<fieldset disabled=""/);
    assert.match(html, /<button type="button" disabled="">Export complete skyline experiment JSON/);
    assert.ok(html.includes('data-skyline-support="1"'));
  });
});
