import React from 'react';
import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { executePeriodicityRequest, resolvePeriodicityOptions } from '../../../../core/src/analysis/periodicity';
import { PeriodicityResults } from './PeriodicityOverlay';

const options = resolvePeriodicityOptions({ windowSize: 64, stepSize: 64, minPeriod: 1, maxPeriod: 4, minValidPairs: 10 });
const source = { name: 'Local source', accession: null, source: 'local' as const };

describe('Accepted periodicity evidence presentation', () => {
  it('renders exact accepted settings, source, coordinates, resolved pairs and full-value exports', async () => {
    const result = await executePeriodicityRequest({ sequence: 'AT'.repeat(32), options,
      source: { name: '<img src=x onerror=alert(1)>.fasta', accession: 'PRIVATE', source: 'local' } });
    const html = renderToStaticMarkup(<PeriodicityResults result={result} />);
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;.fasta');
    expect(html.includes('<img')).toBe(false);
    expect(html).toContain('PRIVATE');
    expect(html).toContain('data-result-id="' + result.record.resultId + '"');
    expect(html).toContain('window 64, step 64; lags 1–4');
    expect(html).toContain('minimum 10 resolved pairs');
    expect(html).toContain('4 available scores / 4 window–lag cells');
    expect(html).toContain('<td>2</td><td>1–64</td><td>62 / 62</td><td>1.000000</td>');
    expect(html).toContain('zero-based half-open coordinates');
    expect(html).toContain('Export replayable periodicity JSON');
    expect(html).toContain('Export all window scores TSV');
    expect(html).toContain('sequence-score');
    expect(html).toContain('not probabilities or proof of exact tandem repeats');
    expect(html).not.toContain('helix pitch');
    expect(html).not.toContain('high-confidence');
  });

  it('distinguishes unavailable cells from zero scores and explains complete-window coverage', async () => {
    const missing = await executePeriodicityRequest({ sequence: 'N'.repeat(68), source, options });
    const html = renderToStaticMarkup(<PeriodicityResults result={missing} />);
    expect(html).toContain('0 resolved A/C/G/T bases; 68 ambiguous bases');
    expect(html).toContain('0 available scores / 4 window–lag cells');
    expect(html).toContain('4 trailing bases');
    expect(html).toContain('<td>2</td><td>1–64</td><td>0 / 62</td><td>Unavailable</td>');
    expect(html).toContain('No candidate is inferred from missing observations');
    expect(html).toContain('Unavailable scores are not zero scores');
    const short = await executePeriodicityRequest({ sequence: 'ACGT', source, options });
    const empty = renderToStaticMarkup(<PeriodicityResults result={short} />);
    expect(empty).toContain('No complete window fits this sequence');
    expect(empty).toContain('Choose a smaller window');
    expect(empty).toContain('window 64, step 64');
  });

  it('bounds table rows, reports summary truncation, and keeps accepted evidence labeled during replacement', async () => {
    const result = await executePeriodicityRequest({ sequence: 'AT'.repeat(256), source,
      options: resolvePeriodicityOptions({ windowSize: 64, stepSize: 16, minPeriod: 1, maxPeriod: 8, minValidPairs: 10, maxCandidates: 0 }) });
    const html = renderToStaticMarkup(<PeriodicityResults result={result} busy />);
    expect((html.match(/data-testid="periodicity-window-score"/g) ?? []).length).toBe(100);
    expect(html).toContain('Next 100 scores');
    expect(html).toContain('previous accepted result remains');
    expect(html).toContain('0 of 1 qualifying regions shown; 1 omitted');
    expect(html).toContain('candidate summary limit retains no regions');
    expect(html).not.toContain('No positive available scores pass');
    expect(html).toContain('Exports retain all window scores, including unavailable cells');
    expect(html).toContain('Replayable JSON also embeds the exact source sequence');
    expect(/disabled=""[^>]*>Export replayable periodicity JSON/.test(html)).toBe(true);
    expect(/disabled=""[^>]*>Export all window scores TSV/.test(html)).toBe(true);
  });
});
