import React from 'react';
import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { executeNonBDNARequest, resolveNonBDNAOptions } from '../../../../core/src/analysis/non-b-dna';
import { NonBDNAResults } from './NonBDNAOverlay';

describe('Accepted non-B DNA evidence presentation', () => {
  it('renders the accepted source, full effective settings, strand and inclusive coordinates with literal source labels', async () => {
    const result = await executeNonBDNARequest({
      sequence: 'G'.repeat(30),
      source: { name: '<img src=x onerror=alert(1)>.fasta', accession: 'PRIVATE', source: 'local' },
      options: resolveNonBDNAOptions({ g4Window: 4, g4Threshold: 3 }),
    });
    const html = renderToStaticMarkup(<NonBDNAResults result={result} />);
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;.fasta');
    expect(html.includes('<img')).toBe(false);
    expect(html).toContain('PRIVATE');
    expect(html).toContain('data-result-id="' + result.record.resultId + '"');
    expect(html).toContain('G4: window 4, threshold 3');
    expect(html).toContain('<td>1–30</td><td>+</td><td>4.000</td>');
    expect(html).toContain('zero-based inclusive coordinates');
    expect(html).toContain('Scores have different meanings across families');
    expect(html).toContain('Export replayable JSON');
    expect(html).toContain('Export all candidates TSV');
    expect(html).toContain('sequence-score');
  });

  it('shows accepted evidence while a replacement runs and disables ambiguous export actions', async () => {
    const result = await executeNonBDNARequest({ sequence: 'C'.repeat(30),
      source: { name: 'Accepted genome', accession: null, source: 'local' }, options: resolveNonBDNAOptions() });
    const html = renderToStaticMarkup(<NonBDNAResults result={result} busy />);
    expect(html).toContain('Accepted genome');
    expect(html).toContain('previous accepted result remains');
    expect(html).toContain('<td>1–30</td><td>-</td><td>4.000</td>');
    expect(/disabled=""[^>]*>Export replayable JSON/.test(html)).toBe(true);
    expect(/disabled=""[^>]*>Export all candidates TSV/.test(html)).toBe(true);
  });

  it('bounds rendered rows while exposing pagination and explains ambiguous/no-candidate coverage', async () => {
    const source = { name: 'Dense motif fixture', accession: null, source: 'local' as const };
    const dense = await executeNonBDNARequest({ sequence: 'GCGC'.repeat(40), source,
      options: resolveNonBDNAOptions({ cruciformMinStem: 2, cruciformMaxStem: 2, cruciformMaxLoop: 0,
        cruciformMaxMismatches: 0, cruciformThreshold: 0 }) });
    const html = renderToStaticMarkup(<NonBDNAResults result={dense} />);
    expect((html.match(/data-testid="non-b-dna-candidate"/g) ?? []).length).toBe(100);
    expect(html).toContain('Next 100 candidates');
    expect(html).toContain('Exports retain every candidate and its full sequence');
    const ambiguous = await executeNonBDNARequest({ sequence: 'NNNN', source, options: resolveNonBDNAOptions({ g4Window: 3, zdnaWindow: 2 }) });
    const empty = renderToStaticMarkup(<NonBDNAResults result={ambiguous} />);
    expect(empty).toContain('0 resolved A/C/G/T bases; 4 ambiguous bases');
    expect(empty).toContain('G4 0 / 2');
    expect(empty).toContain('Z-DNA 0 / 3');
    expect(empty).toContain('No candidates pass these settings');
    expect(empty).toContain('does not establish an absence');
  });
});
