import { describe, expect, it } from 'bun:test';
import { analyzePeriodicity, PERIODICITY_LIMITS, resolvePeriodicityOptions } from './periodicity';

describe('periodicity', () => {
  it('returns empty results for empty sequence', () => {
    const res = analyzePeriodicity('');
    expect(res.spectrum.rows).toBe(0);
    expect(res.spectrum.cols).toBe(0);
    expect(res.topPeriods).toEqual([]);
    expect(res.candidates).toEqual([]);
  });

  it('detects 3bp periodicity in a 3-mer repeat (GC encoding)', () => {
    const seq = 'GAT'.repeat(1500);
    const res = analyzePeriodicity(seq, {
      encoding: 'gc',
      windowSize: 1024,
      stepSize: 1024,
      minPeriod: 2,
      maxPeriod: 12,
      minValidPairs: 200,
      candidateThreshold: 0.95,
      maxTopPeriods: 5,
      maxCandidates: 5,
    });

    expect(res.topPeriods[0]?.period).toBe(3);
    expect(res.topPeriods[0]?.meanScore ?? 0).toBeGreaterThan(0.9);
    expect(res.candidates[0]?.period).toBe(3);
    expect(res.candidates[0]?.peakScore ?? 0).toBeGreaterThan(0.9);
  });

  it('detects 2bp periodicity in an AT repeat (purine encoding)', () => {
    const seq = 'AT'.repeat(3000);
    const res = analyzePeriodicity(seq, {
      encoding: 'purine',
      windowSize: 1024,
      stepSize: 1024,
      minPeriod: 1,
      maxPeriod: 10,
      minValidPairs: 200,
      candidateThreshold: 0.95,
      maxTopPeriods: 5,
      maxCandidates: 5,
    });

    expect(res.topPeriods[0]?.period).toBe(2);
    expect(res.topPeriods[0]?.meanScore ?? 0).toBeGreaterThan(0.9);
    expect(res.candidates[0]?.period).toBe(2);
    expect(res.candidates[0]?.peakScore ?? 0).toBeGreaterThan(0.9);
  });
  it('separates literal positive, clipped-zero and insufficient-pair observations', () => {
    // AATT maps to +,+,-,-: lag 1 products are +,-,+; lag 2 is -,-;
    // lag 3 has only one pair and cannot meet the explicit minimum of two.
    const result = analyzePeriodicity('AATT', { encoding: 'purine', windowSize: 4, stepSize: 4,
      minPeriod: 1, maxPeriod: 3, minValidPairs: 2, candidateThreshold: 0 });
    expect(result.spectrum.values).toEqual([Math.fround(1 / 3), 0, null]);
    expect(result.spectrum.validPairs).toEqual([3, 2, 1]);
    expect(result.spectrum.periods).toEqual([1, 2, 3]);
    expect(result.spectrum.windowStarts).toEqual([0]);
    expect(result.topPeriods).toEqual([
      { period: 1, meanScore: Math.fround(1 / 3), maxScore: Math.fround(1 / 3), validWindows: 1, totalWindows: 1 },
      { period: 2, meanScore: 0, maxScore: 0, validWindows: 1, totalWindows: 1 },
    ]);
    expect(result.candidates).toEqual([{ period: 1, start: 0, end: 4, peakScore: Math.fround(1 / 3) }]);
  });

  it('excludes ambiguity pairwise without compressing coordinates or diluting means', () => {
    const result = analyzePeriodicity('aNttNNNN', { windowSize: 4, stepSize: 4, minPeriod: 1,
      maxPeriod: 3, minValidPairs: 1, candidateThreshold: 0 });
    expect(result.resolvedBases).toBe(3);
    expect(result.spectrum.windowStarts).toEqual([0, 4]);
    // AT at lag 2 and lag 3 is valid anticorrelation, unlike the absent second window.
    expect(result.spectrum.values).toEqual([1, null, 0, null, 0, null]);
    expect(result.spectrum.validPairs).toEqual([1, 0, 1, 0, 1, 0]);
    expect(result.topPeriods[0]).toEqual({ period: 1, meanScore: 1, maxScore: 1, validWindows: 1, totalWindows: 2 });
    expect(result.candidates).toEqual([{ period: 1, start: 0, end: 4, peakScore: 1 }]);
  });

  it('does not invent a ranked lag or candidate from entirely ambiguous DNA', () => {
    const result = analyzePeriodicity('NRYSWKMB', { windowSize: 4, stepSize: 4, minPeriod: 1,
      maxPeriod: 3, minValidPairs: 1, candidateThreshold: 0 });
    expect(result.spectrum.values).toEqual([null, null, null, null, null, null]);
    expect(result.spectrum.validPairs).toEqual([0, 0, 0, 0, 0, 0]);
    expect(result.resolvedBases).toBe(0);
    expect(result.topPeriods).toEqual([]);
    expect(result.candidates).toEqual([]);
    expect(result.candidateCount).toBe(0);
  });

  it('keeps requested windows and gaps without inventing partial windows or bases', () => {
    const short = analyzePeriodicity('ACGT', { windowSize: 64 });
    expect(short.parameters.windowSize).toBe(64);
    expect(short.spectrum.windowSize).toBe(64);
    expect(short.spectrum.rows).toBe(0);
    expect(short.spectrum.cols).toBe(0);
    expect(short.spectrum.windowStarts).toEqual([]);
    expect(short.spectrum.values).toEqual([]);
    const spaced = analyzePeriodicity('ATATNNATATNNAT', { windowSize: 4, stepSize: 6,
      minPeriod: 2, maxPeriod: 2, minValidPairs: 2 });
    expect(spaced.spectrum.windowStarts).toEqual([0, 6]);
    expect(spaced.spectrum.values).toEqual([1, 1]);
    expect(spaced.candidates).toEqual([
      { period: 2, start: 0, end: 4, peakScore: 1 },
      { period: 2, start: 6, end: 10, peakScore: 1 },
    ]);
  });

  it('finishes candidate merging before applying a strict retention limit', () => {
    // Independent blocks have best lags 2,4,4,2; the middle two must merge
    // even when the second interval is the last one the caller wants to retain.
    const sequence = 'ATATATAT' + 'AATTAATT' + 'AATTAATT' + 'ATATATAT';
    const options = { windowSize: 8, stepSize: 8, minPeriod: 2, maxPeriod: 4,
      minValidPairs: 2, candidateThreshold: 0.9 };
    const two = analyzePeriodicity(sequence, { ...options, maxCandidates: 2 });
    expect(two.candidates).toEqual([
      { period: 2, start: 0, end: 8, peakScore: 1 },
      { period: 4, start: 8, end: 24, peakScore: 1 },
    ]);
    expect(two.candidateCount).toBe(3);
    expect(two.omittedCandidates).toBe(1);
    const one = analyzePeriodicity(sequence, { ...options, maxCandidates: 1 });
    expect(one.candidates).toEqual([{ period: 2, start: 0, end: 8, peakScore: 1 }]);
    expect(one.omittedCandidates).toBe(2);
    const none = analyzePeriodicity(sequence, { ...options, maxCandidates: 0 });
    expect(none.candidates).toEqual([]);
    expect(none.candidateCount).toBe(3);
    expect(none.omittedCandidates).toBe(3);
  });

  it('keeps uniform composition as a descriptive score without biological labels', () => {
    const result = analyzePeriodicity('AAAAAAAA', { windowSize: 8, minPeriod: 1,
      maxPeriod: 3, minValidPairs: 1 });
    expect(result.spectrum.values).toEqual([1, 1, 1]);
    expect(result.topPeriods.map(row => row.period)).toEqual([1, 2, 3]);
    expect(result.topPeriods.some(row => 'label' in row)).toBe(false);
    expect(result.candidates.some(row => 'label' in row)).toBe(false);
  });

  it('fits the automatic pair minimum to the smallest requested lag in a short window', () => {
    // Default lags for a four-base window are 2 and 3. They have two and
    // one possible pairs respectively, so requiring three would hide both.
    const result = analyzePeriodicity('ATAT', { windowSize: 4 });
    expect(result.parameters.minValidPairs).toBe(2);
    expect(result.spectrum.periods).toEqual([2, 3]);
    expect(result.spectrum.validPairs).toEqual([2, 1]);
    expect(result.spectrum.values).toEqual([1, null]);
    expect(result.topPeriods[0]?.period).toBe(2);
    expect(resolvePeriodicityOptions({ windowSize: 64, minPeriod: 60 }).minValidPairs).toBe(4);
    expect(analyzePeriodicity('ATAT', { windowSize: 4, minValidPairs: 3 }).spectrum.values).toEqual([null, null]);
  });

  it('rejects malformed options instead of silently changing the requested analysis', () => {
    for (const options of [null, [], { unknown: 1 }, { windowSize: null }, { encoding: 'GC' },
      { windowSize: NaN }, { windowSize: 1 }, { windowSize: 4.5 }, { stepSize: 0 },
      { minPeriod: -1 }, { windowSize: 4, maxPeriod: 4 }, { minPeriod: 5, maxPeriod: 4 },
      { minValidPairs: 0 }, { candidateThreshold: Infinity }, { candidateThreshold: -1 },
      { maxTopPeriods: 0 }, { maxCandidates: -1 }]) {
      expect(() => resolvePeriodicityOptions(options)).toThrow();
    }
    expect(resolvePeriodicityOptions({ windowSize: 2 })).toMatchObject({ windowSize: 2, stepSize: 1, minPeriod: 1, maxPeriod: 1, minValidPairs: 1 });
  });

  it('bounds sequence, matrix, pair work and portable output before computation', () => {
    for (const sequence of ['A-C', 'A C', 'ACU', 'AC!', 'AC\n']) expect(() => analyzePeriodicity(sequence)).toThrow('IUPAC DNA');
    expect(() => analyzePeriodicity('A'.repeat(PERIODICITY_LIMITS.sequenceBases + 1))).toThrow('1,000,000');
    expect(() => analyzePeriodicity('A'.repeat(15000), { windowSize: 16, stepSize: 1,
      minPeriod: 1, maxPeriod: 15, minValidPairs: 1 })).toThrow('matrix limit');
    expect(() => analyzePeriodicity('A'.repeat(300000), { windowSize: 65536, stepSize: 65536,
      minPeriod: 1, maxPeriod: 1024, minValidPairs: 1 })).toThrow('work limit');
    expect(() => analyzePeriodicity('A'.repeat(18000), { windowSize: 16, stepSize: 1,
      minPeriod: 1, maxPeriod: 9, minValidPairs: 1 })).toThrow('record budget');
    const cancelled = new AbortController(); cancelled.abort();
    expect(() => analyzePeriodicity('AATT', {}, cancelled.signal)).toThrow('cancelled');
  });
});

