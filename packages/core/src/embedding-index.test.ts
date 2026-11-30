import { describe, it, expect } from 'bun:test';
import { EmbeddingIndex } from './embedding-index';

describe('EmbeddingIndex', () => {
  it('adds and retrieves size correctly', () => {
    const index = new EmbeddingIndex();
    expect(index.size()).toBe(0);

    index.add('a', [1, 0, 0]);
    index.add('b', [0, 1, 0]);
    expect(index.size()).toBe(2);
    expect(index.has('a')).toBe(true);
    expect(index.has('c')).toBe(false);

    index.clear();
    expect(index.size()).toBe(0);
    expect(index.has('a')).toBe(false);
  });

  it('updates existing item if added with same id', () => {
    const index = new EmbeddingIndex();
    index.add('a', [1, 0, 0], { label: 'first' });
    expect(index.size()).toBe(1);

    index.add('a', [0, 1, 0], { label: 'second' });
    expect(index.size()).toBe(1);

    const hits = index.search([0, 1, 0], 1);
    expect(hits[0].id).toBe('a');
    expect(hits[0].distance).toBeCloseTo(0, 5);
    expect(hits[0].metadata?.label).toBe('second');
  });

  it('retrieves an identical vector before a small perturbation and an orthogonal vector', () => {
    const index = new EmbeddingIndex<{ name: string }>();

    // Analytical vector fixture; these labels do not establish protein homology.
    const target = [0.5, 0.5, 0.5, 0.5];
    // Homologue: small perturbation
    const homologue = [0.52, 0.48, 0.51, 0.49];
    // Unrelated protein: orthogonal direction
    const unrelated = [0.5, -0.5, 0.5, -0.5];

    index.add('target', target, { name: 'AcrIIA4' });
    index.add('homologue', homologue, { name: 'AcrIIA4-variant' });
    index.add('unrelated', unrelated, { name: 'Capsid' });

    const results = index.search(target, 3);
    expect(results.length).toBe(3);

    // 1st hit is self: distance 0.0
    expect(results[0].id).toBe('target');
    expect(results[0].distance).toBeCloseTo(0.0, 5);
    expect(results[0].similarity).toBeCloseTo(1.0, 5);

    // 2nd hit is a small perturbation: small distance
    expect(results[1].id).toBe('homologue');
    expect(results[1].distance).toBeLessThan(0.01);
    expect(results[1].distance).toBeGreaterThan(0.0);

    // 3rd hit is unrelated: larger distance
    expect(results[2].id).toBe('unrelated');
    expect(results[2].distance).toBeGreaterThan(results[1].distance);
  });

  it('respects maxDistance threshold and k limit', () => {
    const index = new EmbeddingIndex();
    index.add('v1', [1, 0, 0]);
    index.add('v2', [0.9, 0.1, 0]);
    index.add('v3', [0, 1, 0]);

    // maxDistance filter
    const closeHits = index.search([1, 0, 0], 10, 0.05);
    expect(closeHits.length).toBe(2);
    expect(closeHits.map((h) => h.id)).toEqual(['v1', 'v2']);

    // k limit
    const top1 = index.search([1, 0, 0], 1);
    expect(top1.length).toBe(1);
    expect(top1[0].id).toBe('v1');
  });

  it('computes static cosineDistance correctly', () => {
    const distIdentical = EmbeddingIndex.cosineDistance([1, 2, 3], [1, 2, 3]);
    expect(distIdentical).toBeCloseTo(0, 5);

    const distOrthogonal = EmbeddingIndex.cosineDistance([1, 0], [0, 1]);
    expect(distOrthogonal).toBeCloseTo(1, 5);

    const distOpposite = EmbeddingIndex.cosineDistance([1, 0], [-1, 0]);
    expect(distOpposite).toBeCloseTo(2, 5);
  });

  it('matches a 3-4-5 triangle oracle at normal, huge and subnormal scales', () => {
    // (3,4) dot (4,3) / (5*5) = 24/25. Distinct positive scales cancel.
    for (const scale of [1, 1e300, 1e-300, Number.MIN_VALUE]) {
      const target = [3 * scale, 4 * scale];
      const other = [4 * scale, 3 * scale];
      expect(EmbeddingIndex.cosineDistance(target, other)).toBeCloseTo(1 / 25, 14);
      const index = new EmbeddingIndex();
      index.add('other', other);
      const hit = index.search(target)[0];
      expect(hit.similarity).toBeCloseTo(24 / 25, 14);
      expect(hit.distance).toBeCloseTo(1 / 25, 14);
    }
    expect(EmbeddingIndex.cosineDistance([3e300, 4e300], [4e-300, 3e-300])).toBeCloseTo(1 / 25, 14);
    expect(EmbeddingIndex.cosineDistance([Number.MAX_VALUE, Number.MAX_VALUE], [Number.MAX_VALUE, -Number.MAX_VALUE])).toBe(1);
    expect(EmbeddingIndex.cosineDistance([Number.MIN_VALUE, 0], [0, Number.MIN_VALUE])).toBe(1);
  });

  it('rejects undefined cosine inputs instead of returning fabricated similarities', () => {
    const bad = [[], [0, 0], [NaN, 1], [1, Infinity], [1, -Infinity], new Array<number>(2)];
    for (const vector of bad) {
      const index = new EmbeddingIndex();
      expect(() => index.add('invalid', vector)).toThrow();
      expect(index.size()).toBe(0);
      expect(index.has('invalid')).toBe(false);
      expect(() => index.search(vector)).toThrow();
      expect(() => EmbeddingIndex.cosineDistance(vector, [1, 0])).toThrow();
      expect(() => EmbeddingIndex.cosineDistance([1, 0], vector)).toThrow();
    }
    const index = new EmbeddingIndex();
    index.add('valid', [1, 0]);
    expect(() => index.add('short', [1])).toThrow(/dimension/i);
    expect(() => index.search([1])).toThrow(/dimension/i);
    expect(() => EmbeddingIndex.cosineDistance([1], [1, 1000])).toThrow(/dimension/i);
    expect(() => EmbeddingIndex.cosineDistance([1, 1000], [1])).toThrow(/dimension/i);
  });

  it('retains owned numeric snapshots after callers mutate their arrays', () => {
    const index = new EmbeddingIndex();
    const typed = new Float32Array([1, 0]), array = [0, 1];
    index.add('typed', typed);
    index.add('array', array);
    typed.set([0, -100]);
    array.splice(0, 2, NaN, Infinity);
    const horizontal = index.search([1, 0]);
    expect(horizontal.map(hit => [hit.id, hit.distance])).toEqual([['typed', 0], ['array', 1]]);
    expect(index.search([0, 1], 1)[0].id).toBe('array');
  });

  it('rejects a complete invalid batch without partially adding or replacing rows', () => {
    const index = new EmbeddingIndex<{ label: string }>();
    index.add('kept', [1, 0], { label: 'original' });
    expect(() => index.addMany([
      { id: 'kept', vector: [0, 1], metadata: { label: 'replacement' } },
      { id: 'new', vector: [1, 1] },
      { id: 'invalid', vector: [0, 0] },
    ])).toThrow(/zero/i);
    expect(index.size()).toBe(1);
    expect(index.has('new')).toBe(false);
    expect(index.search([1, 0], 1)[0]).toMatchObject({ id: 'kept', distance: 0, metadata: { label: 'original' } });
    expect(() => index.add('kept', [1, 0, 0])).toThrow(/dimension/i);
    expect(index.search([1, 0], 1)[0].distance).toBe(0);

    const empty = new EmbeddingIndex();
    expect(() => empty.addMany([{ id: 'a', vector: [1, 0] }, { id: 'b', vector: [1, 0, 0] }])).toThrow(/dimension/i);
    expect(empty.size()).toBe(0);
    empty.add('three', [1, 0, 0]);
    expect(empty.search([1, 0, 0])[0].distance).toBe(0);
  });

  it('uses deterministic typed ID ordering for exact ties, even at the k boundary', () => {
    const ids = ['2', 2, '10', 10, '1', 1];
    for (const order of [ids, [...ids].reverse()]) {
      const index = new EmbeddingIndex();
      order.forEach(id => index.add(id, [0, 1]));
      expect(index.search([1, 0], 10).map(hit => hit.id)).toEqual([1, 2, 10, '1', '10', '2']);
      expect(index.search([1, 0], 2).map(hit => hit.id)).toEqual([1, 2]);
    }
  });

  it('bounds cosine outputs and retains identical vectors at an exact zero-distance cutoff', () => {
    const vector = Array.from({ length: 320 }, (_, i) => (i % 3 - 1) * (i + 0.125));
    const index = new EmbeddingIndex();
    index.add('same', vector);
    index.add('opposite', vector.map(value => -value));
    const near = vector.map((value, i) => value + (i % 7) * 1e-10);
    index.add('near', near);
    expect(index.search(vector, 3, 0).map(hit => hit.id)).toContain('same');
    expect(EmbeddingIndex.cosineDistance(vector, vector)).toBe(0);
    expect(EmbeddingIndex.cosineDistance(vector, vector.map(value => -value))).toBe(2);
    for (const hit of index.search(vector)) {
      expect(hit.similarity).toBeGreaterThanOrEqual(-1);
      expect(hit.similarity).toBeLessThanOrEqual(1);
      expect(hit.distance).toBeGreaterThanOrEqual(0);
      expect(hit.distance).toBeLessThanOrEqual(2);
    }
  });

  it('validates search controls and starts a fresh dimension space after clearing', () => {
    const index = new EmbeddingIndex();
    index.add('two', [1, 0]);
    for (const k of [NaN, Infinity, 1.5]) expect(() => index.search([1, 0], k)).toThrow(/integer/i);
    for (const distance of [NaN, -1, -Infinity]) expect(() => index.search([1, 0], 1, distance)).toThrow(/distance/i);
    expect(index.search([1, 0], 0)).toEqual([]);
    expect(index.search([1, 0], -1)).toEqual([]);
    index.clear();
    index.add('three', [1, 0, 0]);
    expect(index.search([1, 0, 0])[0].id).toBe('three');
  });

});
