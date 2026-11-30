import { describe, expect, it } from 'bun:test';
import { analyzeNonBDNA, detectG4, detectZDNA } from './non-b-dna';

describe('Non-B DNA detection', () => {
  it('detectG4 > returns empty for sequences shorter than window size', () => {
    expect(detectG4('GGGGGG', 25, 1.5)).toEqual([]);
  });

  it('detectG4 > detects strong G-run region on + strand', () => {
    const seq = 'G'.repeat(30);
    const hits = detectG4(seq, 25, 1.5);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      type: 'G4',
      start: 0,
      end: 29,
      strand: '+',
      sequence: seq,
    });
    expect(hits[0]!.score).toBeGreaterThanOrEqual(1.5);
  });

  it('detectG4 > detects strong C-run region as - strand (G-rich on complement)', () => {
    const seq = 'C'.repeat(30);
    const hits = detectG4(seq, 25, 1.5);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      type: 'G4',
      start: 0,
      end: 29,
      strand: '-',
      sequence: seq,
    });
  });

  it('detectZDNA > detects alternating CG/GC high-propensity region', () => {
    const seq = 'CGCGCGCGCGCG'; // length 12, default windowSize 12 should produce a single window
    const hits = detectZDNA(seq, 12, 0.5);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      type: 'Z-DNA',
      start: 0,
      end: seq.length - 1,
      strand: 'both',
      sequence: seq,
    });
    // Six CG pairs and five GC pairs: (6 * 1 + 5 * 0.4) / 11.
    expect(hits[0]!.score).toBeCloseTo(8 / 11, 7);
  });

  it('analyzeNonBDNA > combines and sorts by start position', () => {
    const seq = `${'G'.repeat(30)}${'A'.repeat(10)}CGCGCGCGCGCG`;
    const hits = analyzeNonBDNA(seq);
    expect(hits.length).toBeGreaterThanOrEqual(2);
    expect(hits[0]!.start).toBeLessThanOrEqual(hits[1]!.start);
  });

  it('detectZDNA > scores only pairs inside each reported window', () => {
    // CG is exactly 1.0. Neither an adjoining GC=0.4 nor GA=-0.5
    // belongs to its two-base interval; a terminal CG is equally valid.
    for (const [sequence, start] of [['CG', 0], ['CGC', 0], ['CGA', 0], ['ACG', 1]] as const) {
      expect(detectZDNA(sequence, 2, 0.8)).toEqual([
        { type: 'Z-DNA', start, end: start + 1, strand: 'both', score: 1, sequence: 'CG' },
      ]);
    }
  });

  it('detectZDNA > retains separated qualifying windows and exact inclusive boundaries', () => {
    // The three internal pairs are CG=1, GC=0.4, CG=1.
    expect(detectZDNA('CGCG', 2, 0.8)).toEqual([
      { type: 'Z-DNA', start: 0, end: 1, strand: 'both', score: 1, sequence: 'CG' },
      { type: 'Z-DNA', start: 2, end: 3, strand: 'both', score: 1, sequence: 'CG' },
    ]);
  });

  it('detectZDNA > cannot assign dinucleotide evidence to one base', () => {
    for (const window of [0, 1, 1.5, NaN, Infinity]) {
      expect(detectZDNA('CG', window, 0.5)).toEqual([]);
    }
    expect(detectZDNA('', 2, 0.5)).toEqual([]);
    expect(detectZDNA('C', 2, 0.5)).toEqual([]);
  });


  it('detectZDNA > merges consecutive windows without consuming a failing neighbor', () => {
    // CGC and GCG each average (1 + 0.4) / 2; TTC, TCG and CGA do not qualify.
    // Exercise both closing at a failing window and closing at the sequence end.
    for (const [sequence, start] of [['CGCGAA', 0], ['TTCGCGAA', 2], ['TTCGCG', 2]] as const) {
      const hits = detectZDNA(sequence, 3, 0.7);
      expect(hits).toHaveLength(1);
      expect(hits[0]).toMatchObject({
        type: 'Z-DNA', start, end: start + 3, strand: 'both', sequence: 'CGCG',
      });
      expect(hits[0]!.score).toBeCloseTo(0.7, 7);
    }
  });

});

