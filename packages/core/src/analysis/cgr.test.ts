import { describe, expect, it } from 'bun:test';
import { computeCGR, getKmerCoordinates } from './cgr';

describe('CGR', () => {
  it('computeCGR > empty sequence yields zero points and zero entropy', () => {
    const result = computeCGR('', 2);
    expect(result.resolution).toBe(4);
    expect(result.totalPoints).toBe(0);
    expect(result.maxCount).toBe(0);
    expect(result.entropy).toBe(0);
    expect(result.grid.every((v) => v === 0)).toBe(true);
  });

  it('computeCGR > counts points after transient removal (i >= k-1)', () => {
    const seq = 'AAAAAA';
    const k = 3;
    const result = computeCGR(seq, k);
    expect(result.totalPoints).toBe(seq.length - (k - 1));
    expect(result.maxCount).toBe(result.totalPoints);
  });

  it('computeCGR > skips non-ACGT characters', () => {
    const result = computeCGR('A N N T'.replace(/\s/g, ''), 1);
    expect(result.totalPoints).toBe(2);
  });

  it('computeCGR > resets chain on N to avoid false k-mers (k > 1)', () => {
    // Sequence: A C N G T
    // k=2
    // Valid: AC (steps=2), GT (steps=2).
    // Invalid: CN, NG.
    // False k-mer (old logic): CG (connecting C..G across N).
    const result = computeCGR('ACNGT', 2);
    
    // Should produce AC and GT. Total 2.
    // If it skipped N without reset, it would produce AC, CG, GT (3).
    expect(result.totalPoints).toBe(2);
    // In a 4x4 grid AC occupies (0,2), GT (3,1). CG (2,3) must remain empty.
    const expected = Array<number>(16).fill(0);
    expected[8] = 1;
    expected[7] = 1;
    expect(Array.from(result.grid)).toEqual(expected);
    expect(result.entropy).toBe(1);
  });

  it('computeCGR > requires a complete contiguous run after every unresolved symbol', () => {
    for (const sequence of ['NNANNTNNGNN', 'ACNGT', 'NNNN', 'AuC']) {
      const result = computeCGR(sequence, 3);
      expect(result.totalPoints).toBe(0);
      expect(result.grid.every(count => count === 0)).toBe(true);
      expect(result.entropy).toBe(0);
    }
    const repeated = computeCGR('NNAAANAAAAN', 3);
    expect(repeated.totalPoints).toBe(3);
    expect(repeated.grid[0]).toBe(3);
  });

  it('computeCGR > retains exact cells after long homopolymers', () => {
    // 99 GG words at (3,3), followed by GA at (1,1). A floating recurrence
    // rounds the long G run to 1 and puts the following GA in (2,2) instead.
    const result = computeCGR('G'.repeat(100) + 'A', 2);
    const expected = Array<number>(16).fill(0);
    expected[15] = 99;
    expected[5] = 1;
    expect(Array.from(result.grid)).toEqual(expected);
    expect(result.totalPoints).toBe(100);
    expect(result.maxCount).toBe(99);
    expect(result.entropy).toBeCloseTo(-0.99 * Math.log2(0.99) - 0.01 * Math.log2(0.01), 12);
  });

  it('getKmerCoordinates > maps single bases to quadrant centers', () => {
    expect(getKmerCoordinates('A')).toEqual({ x: 0.25, y: 0.25 });
    expect(getKmerCoordinates('T')).toEqual({ x: 0.75, y: 0.25 });
    expect(getKmerCoordinates('C')).toEqual({ x: 0.25, y: 0.75 });
    expect(getKmerCoordinates('G')).toEqual({ x: 0.75, y: 0.75 });
  });

  it('getKmerCoordinates > subdivides recursively for longer kmers', () => {
    expect(getKmerCoordinates('AA')).toEqual({ x: 0.125, y: 0.125 });
    expect(getKmerCoordinates('GG')).toEqual({ x: 0.875, y: 0.875 });
  });
});

