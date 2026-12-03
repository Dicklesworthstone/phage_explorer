import { describe, expect, it } from 'bun:test';
import * as Comlink from 'comlink';
import { computeCGR } from '@phage-explorer/core';
import type { HilbertWorkerAPI } from './hilbert.worker';

import { loadWasmVariants } from './wasm-variants';

/**
 * Runs against BOTH builds. The suite used to import '@phage/wasm-compute',
 * which resolves to the baseline `pkg/`, while the loader prefers `pkg-simd/`.
 * The variant that runs in production was never tested.
 */
const variants = await loadWasmVariants();

function encodeAscii(sequence: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(sequence);
  }

  const out = new Uint8Array(sequence.length);
  for (let i = 0; i < sequence.length; i++) {
    out[i] = sequence.charCodeAt(i) & 0xff;
  }
  return out;
}

function encodeBase(byte: number): 0 | 1 | 2 | 3 | 4 {
  // Mirror wasm-compute encode_base(): A=0, C=1, G=2, T/U=3, N/other=4
  if (byte === 65 || byte === 97) return 0; // A/a
  if (byte === 67 || byte === 99) return 1; // C/c
  if (byte === 71 || byte === 103) return 2; // G/g
  if (byte === 84 || byte === 116 || byte === 85 || byte === 117) return 3; // T/t/U/u
  return 4;
}

function rot(n: number, x: number, y: number, rx: number, ry: number): { x: number; y: number } {
  if (ry === 0) {
    if (rx === 1) {
      x = n - 1 - x;
      y = n - 1 - y;
    }
    return { x: y, y: x };
  }
  return { x, y };
}

function d2xy(size: number, d: number): { x: number; y: number } {
  let x = 0;
  let y = 0;
  let t = d;
  for (let s = 1; s < size; s <<= 1) {
    const rx = 1 & (t >> 1);
    const ry = 1 & (t ^ rx);
    const rotated = rot(s, x, y, rx, ry);
    x = rotated.x + s * rx;
    y = rotated.y + s * ry;
    t >>= 2;
  }
  return { x, y };
}

function hilbertRgbaJs(seqBytes: Uint8Array, order: number, colorsRgb: Uint8Array): Uint8Array {
  const size = 1 << order;
  const totalPixels = size * size;

  const out = new Uint8Array(totalPixels * 4);
  const bgR = colorsRgb[12] ?? 0;
  const bgG = colorsRgb[13] ?? 0;
  const bgB = colorsRgb[14] ?? 0;

  for (let i = 0; i < totalPixels; i++) {
    const idx = i * 4;
    out[idx] = bgR;
    out[idx + 1] = bgG;
    out[idx + 2] = bgB;
    out[idx + 3] = 255;
  }

  const maxIdx = Math.min(seqBytes.length, totalPixels);
  for (let i = 0; i < maxIdx; i++) {
    const raw = seqBytes[i] ?? 78; // 'N'
    const code = raw <= 4 ? raw : encodeBase(raw);
    const c = Math.min(code, 4) * 3;
    const { x, y } = d2xy(size, i);
    const idx = (y * size + x) * 4;
    out[idx] = colorsRgb[c] ?? bgR;
    out[idx + 1] = colorsRgb[c + 1] ?? bgG;
    out[idx + 2] = colorsRgb[c + 2] ?? bgB;
    out[idx + 3] = 255;
  }

  return out;
}

function expectUint8ArrayEqual(actual: Uint8Array, expected: Uint8Array): void {
  expect(actual.length).toBe(expected.length);
  for (let i = 0; i < actual.length; i++) {
    if (actual[i] !== expected[i]) {
      throw new Error(`Uint8Array mismatch at ${i}: got ${actual[i]}, expected ${expected[i]}`);
    }
  }
}

function expectCountsMatch(actual: Uint32Array, expected: Float32Array): void {
  expect(actual.length).toBe(expected.length);
  for (let i = 0; i < actual.length; i++) {
    const e = expected[i] ?? 0;
    if (actual[i] !== e) {
      throw new Error(`Count mismatch at ${i}: got ${actual[i]}, expected ${e}`);
    }
  }
}

/** Independent enumeration: a cell's bit j is supplied by base j of the
 * contiguous k-mer, with the newest base in the highest bit. No CGR recurrence
 * or kernel helper is used to decide whether a window exists or where it lands.
 */
function literalKmerGrid(sequence: string, k: number): number[] {
  const counts = Array<number>(4 ** k).fill(0);
  if (k === 0) {
    counts[0] = [...sequence].filter(base => /^[ACGT]$/i.test(base)).length;
    return counts;
  }
  for (let start = 0; start + k <= sequence.length; start++) {
    const word = sequence.slice(start, start + k).toUpperCase();
    if (!/^[ACGT]+$/.test(word)) continue;
    let x = 0, y = 0;
    for (let j = 0; j < k; j++) {
      if (word[j] === 'T' || word[j] === 'G') x += 2 ** j;
      if (word[j] === 'C' || word[j] === 'G') y += 2 ** j;
    }
    counts[y * 2 ** k + x]++;
  }
  return counts;
}

const sequenceCases = [
  'ACNGT', 'NNacRgtNN', 'ACGTNRYSWKMBDHVACGT', 'A-C.G T',
  'NNANNTNNGNN', 'NNAAANAAAAN', 'AuC', 'NNNN', '',
  'G'.repeat(100) + 'ATCG', 'T'.repeat(100) + 'CGAT', 'C'.repeat(100) + 'TAGC',
];

function expectedMetadata(counts: number[]): { total: number; maximum: number; entropy: number } {
  const total = counts.reduce((sum, count) => sum + count, 0);
  return { total, maximum: Math.max(...counts), entropy: counts.reduce((sum, count) => {
    if (!count) return sum;
    const frequency = count / total;
    return sum - frequency * Math.log2(frequency);
  }, 0) };
}

for (const { name, wasm } of variants) {
describe(`hilbert_rgba (WASM) parity [${name}]`, () => {
  it('matches JS reference (ACGT, order=4)', () => {
    const sequence = 'ACGT';
    const order = 4;
    const colors = new Uint8Array([
      1, 2, 3, // A
      4, 5, 6, // C
      7, 8, 9, // G
      10, 11, 12, // T
      13, 14, 15, // N (background)
    ]);

    const bytes = encodeAscii(sequence);
    const expected = hilbertRgbaJs(bytes, order, colors);
    const actual = wasm.hilbert_rgba(bytes, order, colors);
    expectUint8ArrayEqual(actual, expected);
  });

  it('matches JS reference for lowercase + ambiguous (order=4)', () => {
    const sequence = 'acgtnN';
    const order = 4;
    const colors = new Uint8Array([
      21, 22, 23, // A
      24, 25, 26, // C
      27, 28, 29, // G
      30, 31, 32, // T
      33, 34, 35, // N
    ]);

    const bytes = encodeAscii(sequence);
    const expected = hilbertRgbaJs(bytes, order, colors);
    const actual = wasm.hilbert_rgba(bytes, order, colors);
    expectUint8ArrayEqual(actual, expected);
  });
});
}

for (const { name, wasm } of variants) {
describe(`cgr_counts (WASM) parity [${name}]`, () => {
  it('counts only observed contiguous DNA k-mers with exact cells after long runs', () => {
    for (const sequence of sequenceCases) for (const k of [0, 1, 2, 3, 6]) {
      const expected = literalKmerGrid(sequence, k), metadata = expectedMetadata(expected);
      const result = wasm.cgr_counts(encodeAscii(sequence), k);
      try {
        expect(Array.from(result.counts)).toEqual(expected);
        expect(result.total_points).toBe(metadata.total);
        expect(result.max_count).toBe(metadata.maximum);
        expect(result.entropy).toBeCloseTo(metadata.entropy, 12);
        expectCountsMatch(result.counts, computeCGR(sequence, k).grid);
      } finally { result.free(); }
    }
  });

  it('resets encoded ACGT05 input at its missing-base value', () => {
    const result = wasm.cgr_counts(new Uint8Array([0, 1, 4, 2, 3]), 2);
    try {
      expect(Array.from(result.counts)).toEqual(literalKmerGrid('ACNGT', 2));
      expect(result.total_points).toBe(2);
      expect(result.entropy).toBe(1);
    } finally { result.free(); }
  });

  it('matches core computeCGR for empty sequence (k=2)', () => {
    const expected = computeCGR('', 2);

    const res = wasm.cgr_counts(encodeAscii(''), 2);
    try {
      expect(res.resolution).toBe(expected.resolution);
      expect(res.k).toBe(expected.k);
      expect(res.max_count).toBe(expected.maxCount);
      expect(res.total_points).toBe(expected.totalPoints);
      expect(res.entropy).toBe(expected.entropy);

      expectCountsMatch(res.counts, expected.grid);
    } finally {
      res.free();
    }
  });

  it('matches core computeCGR for transient removal (AAAAAA, k=3)', () => {
    const sequence = 'AAAAAA';
    const k = 3;
    const expected = computeCGR(sequence, k);

    const res = wasm.cgr_counts(encodeAscii(sequence), k);
    try {
      expect(res.resolution).toBe(expected.resolution);
      expect(res.k).toBe(expected.k);
      expect(res.max_count).toBe(expected.maxCount);
      expect(res.total_points).toBe(expected.totalPoints);
      expect(Math.abs(res.entropy - expected.entropy)).toBeLessThan(1e-9);

      expectCountsMatch(res.counts, expected.grid);
    } finally {
      res.free();
    }
  });

  it('matches core computeCGR for skipping non-ACGT (ANNT, k=1)', () => {
    const sequence = 'ANNT';
    const k = 1;
    const expected = computeCGR(sequence, k);

    const res = wasm.cgr_counts(encodeAscii(sequence), k);
    try {
      expect(res.total_points).toBe(expected.totalPoints);
      expect(res.max_count).toBe(expected.maxCount);
      expectCountsMatch(res.counts, expected.grid);
    } finally {
      res.free();
    }
  });
});
}

// Run the actual Comlink worker in isolated environments. Removing WebAssembly
// only from the second worker exercises the real fallback without changing any
// computed result, replacing a production module or mutating the test process.
for (const javascriptOnly of [false, true]) {
  it(`CGR worker preserves contiguous k-mers and transfers owned counts [${javascriptOnly ? 'JavaScript' : 'WASM'}]`, async () => {
    const workerUrl = new URL('./hilbert.worker.ts', import.meta.url).href;
    const loaderUrl = new URL('../lib/wasm-loader.ts', import.meta.url).href;
    const source = `${javascriptOnly ? "Object.defineProperty(globalThis, 'WebAssembly', { value: undefined });" : ''}
      const { getWasmCompute } = await import(${JSON.stringify(loaderUrl)});
      const wasmAvailable = Boolean(await getWasmCompute());
      await import(${JSON.stringify(workerUrl)});
      postMessage({ cgrReady: true, wasmAvailable });`;
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    const worker = new Worker(url, { type: 'module' });
    let api: Comlink.Remote<HilbertWorkerAPI> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const wasmAvailable = await new Promise<boolean>((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('CGR worker initialization timed out')), 10000);
        worker.onerror = event => reject(new Error(event.message));
        worker.onmessage = event => { if (event.data?.cgrReady) resolve(event.data.wasmAvailable); };
      });
      clearTimeout(timer);
      expect(wasmAvailable).toBe(!javascriptOnly);
      api = Comlink.wrap<HilbertWorkerAPI>(worker);
      for (const sequence of sequenceCases) for (const k of [0, 1, 2, 3, 6]) {
        const expected = literalKmerGrid(sequence, k), metadata = expectedMetadata(expected);
        const result = await api.renderCgr(sequence, k);
        expect(result.grid).toBeInstanceOf(Uint32Array);
        expect(Array.from(result.grid)).toEqual(expected);
        expect(result.totalPoints).toBe(metadata.total);
        expect(result.maxCount).toBe(metadata.maximum);
        expect(result.entropy).toBeCloseTo(metadata.entropy, 12);
      }
      // A later transfer cannot detach or mutate an earlier accepted result.
      const first = await api.renderCgr('ACNGT', 2);
      await api.renderCgr('AAAA', 2);
      expect(Array.from(first.grid)).toEqual(literalKmerGrid('ACNGT', 2));
    } finally {
      if (timer) clearTimeout(timer);
      api?.[Comlink.releaseProxy]();
      worker.terminate();
      URL.revokeObjectURL(url);
    }
  }, 20000);
}
