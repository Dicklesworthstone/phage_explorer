import React from 'react';
import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { executeAbundanceRequest } from '../../workers/abundance-runtime';
import { AbundanceComparisonResults } from './AbundanceComparisonPanel';
import { analyzeAbundanceComparison, createAbundanceComparisonRecord } from '../../../../core/src/analysis/abundance-comparison';

async function comparison(content = 'taxon,S1,S2,S3,S4\nA,4,3,1,0\nB,0,1,3,4') {
  const loaded = await executeAbundanceRequest({ kind: 'import', filename: 'Observed-community.csv', content });
  const metadata = await executeAbundanceRequest({ kind: 'metadata', dataset: loaded.dataset, options: {},
    content: 'sampleId,habitat\nS3,soil\nS1,water\nS4,soil\nS2,water' });
  return executeAbundanceRequest({ kind: 'compare', dataset: metadata.dataset, options: { groupField: 'habitat', seed: 0 } });
}

describe('community comparison result presentation', () => {
  it('renders the real worker statistic, complete assignments, explicit units and accepted identity', async () => {
    const accepted = await comparison();
    const html = renderToStaticMarkup(<AbundanceComparisonResults result={accepted.comparison!} record={accepted.record!} />);
    assert.ok(html.includes('USER-SUPPLIED COMMUNITY COMPARISON'));
    assert.ok(html.includes('Hellinger one-way PERMANOVA computed'));
    assert.ok(html.includes('Permutation p: 0.333333')); assert.ok(html.includes('6 evaluated assignments'));
    assert.ok(html.includes('Between groups')); assert.ok(html.includes('Within groups')); assert.ok(html.includes('Degrees of freedom'));
    assert.ok(html.includes('0–√2')); assert.ok(html.includes('Group differences in dispersion'));
    assert.ok(html.includes('data-result-id="' + accepted.record!.resultId + '"'));
    assert.equal((html.match(/data-testid="community-distance"/g) ?? []).length, 6);
    for (const id of ['S1', 'S2', 'S3', 'S4']) assert.ok(html.includes(id));
  });
  it('renders unavailable tests without invented finite numbers and escapes supplied labels', async () => {
    const accepted = await comparison('taxon,S1,S2,S3,S4\nA,1,2,3,4\nB,1,2,3,4');
    accepted.dataset.table.samples[0] = '<script>private</script>';
    accepted.dataset.metadata.find(row => row.sampleId === 'S1')!.sampleId = '<script>private</script>';
    const result = analyzeAbundanceComparison(accepted.dataset, accepted.comparison!.options);
    const record = await createAbundanceComparisonRecord(accepted.dataset, result);
    const html = renderToStaticMarkup(<AbundanceComparisonResults result={result} record={record} />);
    assert.ok(html.includes('Total Hellinger variation is zero')); assert.ok(html.includes('Permutation p: Unavailable'));
    assert.ok(html.includes('&lt;script&gt;private&lt;/script&gt;')); assert.ok(!html.includes('<script>'));
    assert.ok(!html.includes('Infinity')); assert.ok(!html.includes('NaN'));
    assert.equal((html.match(/data-testid="community-distance"/g) ?? []).length, 6);
  });
  it('paginates every distinct distance pair and keeps distance-only comparisons useful', async () => {
    const names = Array.from({ length: 12 }, (_, i) => `S${i}`);
    const loaded = await executeAbundanceRequest({ kind: 'import', filename: 'Twelve.csv',
      content: `taxon,${names.join(',')}\nA,${names.map((_, i) => i + 1).join(',')}\nB,${names.map((_, i) => 12 - i).join(',')}` });
    const accepted = await executeAbundanceRequest({ kind: 'compare', dataset: loaded.dataset, options: {} });
    const first = renderToStaticMarkup(<AbundanceComparisonResults result={accepted.comparison!} record={accepted.record!} page={0} />);
    const last = renderToStaticMarkup(<AbundanceComparisonResults result={accepted.comparison!} record={accepted.record!} page={1} />);
    assert.equal((first.match(/data-testid="community-distance"/g) ?? []).length, 50);
    assert.equal((last.match(/data-testid="community-distance"/g) ?? []).length, 16);
    assert.ok(last.includes('51–66 of 66')); assert.ok(first.includes('No metadata grouping was selected.'));
    assert.ok(first.includes('Permutation p: Unavailable'));
  });
});
