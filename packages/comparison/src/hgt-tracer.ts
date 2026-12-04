import type { GeneInfo } from '@phage-explorer/core';
import { getGeneMapSegments, parseLocalFeatureLocation } from '../../core/src/genome-import';
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord, type AnalysisField, type AnalysisRecord } from '../../core/src/analysis-result';
import { canonicalDnaKmers, validateMosaicDataset, MOSAIC_LIMITS, type MosaicDataset } from '../../core/src/analysis/recombination-radar';
import type { HGTAnalysis, GenomicIsland, HGTWindow, HGTReferenceMatch } from './types';
import { getMinHashCache } from './minhash-cache';

// ============================================================================
// WASM MinHash Types and Loader
// ============================================================================

interface MinHashSignature {
  signature: Uint32Array;
  total_kmers: bigint;
  k: number;
  num_hashes: number;
  free(): void;
}

type MinHashSignatureFn = (seq: Uint8Array, k: number, numHashes: number) => MinHashSignature;
type MinHashJaccardFn = (sigA: Uint32Array, sigB: Uint32Array) => number;

let wasmMinHashSignature: MinHashSignatureFn | null = null;
let wasmMinHashSignatureCanonical: MinHashSignatureFn | null = null;
let wasmMinHashJaccardFromSignatures: MinHashJaccardFn | null = null;
let wasmMinHashAvailable = false;

const textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

/**
 * Initialize WASM MinHash functions (non-blocking).
 * Exported so consumers can await it if desired.
 */
export async function initMinHashWasm(): Promise<void> {
  if (wasmMinHashAvailable) return;
  try {
    const wasm = await import('@phage/wasm-compute');
    // wasm-compute may require explicit async init (depending on build target).
    const maybeInit = (wasm as unknown as { default?: () => Promise<void> }).default;
    if (typeof maybeInit === 'function') {
      await maybeInit();
    }
    wasmMinHashSignature = wasm.minhash_signature;
    wasmMinHashSignatureCanonical = wasm.minhash_signature_canonical;
    wasmMinHashJaccardFromSignatures = wasm.minhash_jaccard_from_signatures;

    // Quick test to verify functions work
    if (textEncoder && wasmMinHashSignature && wasmMinHashJaccardFromSignatures) {
      const testBytes = textEncoder.encode('ATCGATCGATCG');
      const testSig = wasmMinHashSignature(testBytes, 4, 16);
      const testJaccard = wasmMinHashJaccardFromSignatures(testSig.signature, testSig.signature);
      testSig.free();
      wasmMinHashAvailable = testJaccard === 1.0;
    }
  } catch {
    wasmMinHashAvailable = false;
  }
}

// Deliberately NOT initialized at module load.
//
// This module is imported by both the browser app and the Bun-based TUI, and
// a top-level async WASM import fires in environments that cannot service it,
// which is why the module-load call was removed. The cost of removing it was
// that nothing else ever called `initMinHashWasm`, so `wasmMinHashAvailable`
// stayed false forever. Other sketch consumers may initialize it explicitly;
// composition-island evidence below uses the fixed exact canonical method.
//
// Callers that know they are in a context where WASM can load -- a browser
// worker or effect, not module scope -- should await `initMinHashWasm()` once
// before analysis. It is idempotent, self-testing (it verifies a known
// signature round-trips to a Jaccard of exactly 1.0 before declaring WASM
// usable), and swallows its own failures, so a caller that awaits it can never
// be made worse off than one that does not.

/** Whether the WASM MinHash path is active. Exposed for diagnostics and tests. */
export function isMinHashWasmAvailable(): boolean {
  return wasmMinHashAvailable;
}

/**
 * Internal helper to compute signature from a normalized sequence.
 * Does NOT check cache.
 */
function computeSignatureInternal(
  normalizedSeq: string,
  k: number,
  numHashes: number,
  canonical: boolean
): Uint32Array | null {
  const encoder = textEncoder;
  if (!wasmMinHashAvailable || !encoder) return null;

  const fn = canonical ? wasmMinHashSignatureCanonical : wasmMinHashSignature;
  if (!fn) return null;

  if (normalizedSeq.length < k) return null;

  try {
    const bytes = encoder.encode(normalizedSeq);
    const sig = fn(bytes, k, numHashes);
    const result = new Uint32Array(sig.signature); // Copy before free
    sig.free();
    return result;
  } catch {
    return null;
  }
}

/**
 * Compute MinHash signature for a sequence using WASM.
 * Uses the global cache for transparent reuse across calls.
 * Returns null if WASM unavailable or sequence too short.
 */
export function computeSignature(
  sequence: string,
  k: number,
  numHashes: number,
  canonical = true
): Uint32Array | null {
  if (!wasmMinHashAvailable || !textEncoder) return null;

  // Normalize to uppercase BEFORE cache lookup for consistent keys
  const normalizedSeq = sequence.toUpperCase();

  // Use cache for transparent reuse
  const cache = getMinHashCache();
  return cache.getOrCompute(normalizedSeq, k, numHashes, canonical, () => {
    return computeSignatureInternal(normalizedSeq, k, numHashes, canonical);
  });
}

export interface HGTOptions {
  window?: number;
  step?: number;
  zThreshold?: number;
  minValidRatio?: number;
  k?: number;
  minSimilarity?: number;
  topN?: number;
}
export type ResolvedHGTOptions = Required<HGTOptions>;
export const COMPOSITION_ISLAND_LIMITS = { ...MOSAIC_LIMITS, genes: 25000, geneParts: 100000, inputBytes: 8 * 1024 * 1024 } as const;
export const COMPOSITION_ISLAND_METHOD = { id: 'composition-island-evidence', version: '1',
  implementation: 'complete end-anchored GC windows; actual union-base counts; exact canonical k-mer reference-set comparisons' } as const;
export interface CompositionIslandInput {
  format: 'phage-explorer-composition-islands';
  version: 1;
  dataset: MosaicDataset;
  genes: GeneInfo[];
}
export interface CompositionIslandExperiment {
  input: CompositionIslandInput;
  options: ResolvedHGTOptions;
  result: HGTAnalysis;
  record: AnalysisRecord;
}

const HALLMARK_KEYWORDS = ['integrase', 'transposase', 'recombinase'];
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const canonical = (value: unknown) => JSON.stringify(analysisJson(value));
const active = (signal?: AbortSignal) => { if (signal?.aborted) throw new DOMException('Composition-island analysis cancelled.', 'AbortError'); };
function integer(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${label} must be an integer from ${min} to ${max}.`);
  return value;
}
function bounded(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new Error(`${label} must be finite and between ${min} and ${max}.`);
  return value;
}
export function resolveHGTOptions(value: HGTOptions = {}): ResolvedHGTOptions {
  if (!object(value) || Object.keys(value).some(key => !['window', 'step', 'zThreshold', 'minValidRatio', 'k', 'minSimilarity', 'topN'].includes(key))) {
    throw new Error('Unsupported composition-island settings.');
  }
  const window = integer(value.window ?? 2000, 1, COMPOSITION_ISLAND_LIMITS.sequenceBases, 'Window');
  const options = { window,
    step: integer(value.step ?? Math.min(1000, window), 1, COMPOSITION_ISLAND_LIMITS.sequenceBases, 'Step'),
    zThreshold: bounded(value.zThreshold ?? 2, 0, 100, 'Descriptive z threshold'),
    minValidRatio: bounded(value.minValidRatio ?? .5, 0, 1, 'Minimum resolved fraction'),
    k: integer(value.k ?? 16, 1, 16, 'K-mer length'), minSimilarity: bounded(value.minSimilarity ?? .05, 0, 1, 'Minimum Jaccard similarity'),
    topN: integer(value.topN ?? 5, 1, COMPOSITION_ISLAND_LIMITS.references, 'Displayed references per region') };
  if (options.step > options.window) throw new Error('Step must not exceed window.');
  return options;
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function std(values: number[], m: number): number {
  if (values.length === 0) return 0;
  const v = values.reduce((s, x) => s + Math.pow(x - m, 2), 0) / values.length;
  return Math.sqrt(v);
}

// Lookup table for GC calculation
// Bit 0 (1): Valid base (A,C,G,T)
// Bit 1 (2): GC base (G,C)
const GC_TABLE = new Uint8Array(128);
// A=65, T=84, a=97, t=116 -> Valid (1)
[65, 84, 97, 116].forEach(c => GC_TABLE[c] = 1);
// C=67, G=71, c=99, g=103 -> Valid (1) + GC (2) = 3
[67, 71, 99, 103].forEach(c => GC_TABLE[c] = 3);

function computeGC(seq: string, start = 0, end?: number): { percent: number | null; total: number; gc: number } {
  let gc = 0;
  let total = 0;
  const limit = end ?? seq.length;
  
  for (let i = start; i < limit; i++) {
    const code = seq.charCodeAt(i);
    // Use lookup table for speed (avoids 8 comparisons per char)
    // Checks valid ASCII range implicitly (undefined for >127, undefined & mask is 0)
    const flags = GC_TABLE[code];
    
    if (flags) {
      if (flags & 2) gc++;
      total++;
    }
  }
  return {
    percent: total > 0 ? (gc / total) * 100 : null,
    total, gc,
  };
}

function slidingGC(sequence: string, options: ResolvedHGTOptions): {
  windows: HGTWindow[]; mu: number | null; sigma: number | null;
} {
  const windows: HGTWindow[] = [], { window, step, minValidRatio, zThreshold } = options;
  let start = 0;
  while (start < sequence.length) {
    const end = Math.min(start + window, sequence.length), value = computeGC(sequence, start, end);
    const usable = value.total > 0 && value.total >= (end - start) * minValidRatio;
    windows.push({ start, end, gcBases: value.gc, resolvedBases: value.total,
      gc: usable ? value.percent : null, zScore: null, aboveThreshold: false });
    if (end === sequence.length) break;
    start = Math.min(start + step, sequence.length - window);
  }
  const values = windows.flatMap(value => value.gc === null ? [] : [value.gc]);
  // Anchor the mean to an observed value so identical fractional GC windows
  // have exactly zero variance, rather than a rounding-induced deviation.
  const mu = values.length ? values[0] + mean(values.map(value => value - values[0])) : null;
  const sigma = mu === null ? null : std(values, mu);
  for (const value of windows) if (value.gc !== null && mu !== null && sigma !== null) {
    value.zScore = sigma > 0 ? (value.gc - mu) / sigma : 0;
    value.aboveThreshold = sigma > 0 && Math.abs(value.zScore) >= zThreshold;
  }
  return { windows, mu, sigma };
}

/** Candidate regions are the interval union of all selected windows. Count each
 * actual base once in that union; overlapping windows are not independent data.
 */
function mergeIslands(sequence: string, windows: HGTWindow[], genomeGC: number | null): GenomicIsland[] {
  const merged: Array<{ start: number; end: number; supportingWindows: number[] }> = [];
  for (const [index, window] of windows.entries()) {
    if (!window.aboveThreshold) continue;
    const last = merged[merged.length - 1];
    if (last && window.start <= last.end) { last.end = Math.max(last.end, window.end); last.supportingWindows.push(index); }
    else merged.push({ start: window.start, end: window.end, supportingWindows: [index] });
  }
  return merged.map(region => {
    const value = computeGC(sequence, region.start, region.end);
    return { ...region, gc: value.percent!, gcBases: value.gc, resolvedBases: value.total,
      gcDelta: value.percent! - genomeGC!, maxAbsZ: Math.max(...region.supportingWindows.map(index => Math.abs(windows[index].zScore!))),
      features: [], annotationHints: [], validKmerCount: 0, distinctKmers: 0,
      referenceStatus: 'no-evidence', closestReference: null, tiedReferences: [], referenceMatches: [] };
  });
}

function geneParts(gene: GeneInfo, length: number): Array<{ start: number; end: number }> | null {
  const parts = getGeneMapSegments(gene), q = gene.qualifiers ?? {};
  if (!Number.isSafeInteger(gene.startPos) || !Number.isSafeInteger(gene.endPos) || gene.startPos < 0 || gene.endPos <= gene.startPos || gene.endPos > length
    || !parts.length || Object.hasOwn(q, '_segments') && (!Array.isArray(q._segments) || q._segments.length !== parts.length)
    || parts.some(part => part.end > length)) return null;
  const sorted = [...parts].sort((a, b) => a.start - b.start);
  if (sorted[0].start !== gene.startPos || sorted[sorted.length - 1].end !== gene.endPos
    || sorted.some((part, index) => index > 0 && part.start < sorted[index - 1].end)) return null;
  if (Object.hasOwn(q, '_location')) {
    try {
      if (typeof q._location !== 'string') return null;
      const declared = parseLocalFeatureLocation(q._location, length);
      if (declared.length !== parts.length || declared.some((part, index) => part.start !== parts[index].start || part.end !== parts[index].end
        || part.strand !== parts[index].strand)) return null;
    } catch { return null; }
  }
  return parts.map(part => ({ start: part.start, end: part.end }));
}

function attachGenes(islands: GenomicIsland[], genes: GeneInfo[], length: number): HGTAnalysis['diagnostics']['excludedFeatures'] {
  const excluded: HGTAnalysis['diagnostics']['excludedFeatures'] = [], usable: Array<{ gene: GeneInfo; parts: Array<{ start: number; end: number }> }> = [];
  let partCount = 0;
  for (const gene of genes) {
    const parts = geneParts(gene, length);
    if (!parts) excluded.push({ geneId: gene.id, reason: 'Invalid, inconsistent or overlapping feature coordinates; no bounding-box overlap was substituted.' });
    else { usable.push({ gene, parts }); partCount += parts.length; }
  }
  if (partCount > COMPOSITION_ISLAND_LIMITS.geneParts || partCount * islands.length > COMPOSITION_ISLAND_LIMITS.operations) {
    throw new Error('Feature/region overlap exceeds the bounded work limit. Supply fewer annotations or a coarser window/step.');
  }
  for (const island of islands) for (const { gene, parts } of usable) {
    const segments = parts.filter(part => part.start < island.end && part.end > island.start)
      .map(part => ({ start: Math.max(part.start, island.start), end: Math.min(part.end, island.end) }));
    if (!segments.length) continue;
    island.features.push({ geneId: gene.id, name: gene.locusTag || gene.name || `feature-${gene.id}`, product: gene.product, type: gene.type, segments });
    const text = `${gene.name ?? ''} ${gene.product ?? ''}`.toLowerCase();
    if (HALLMARK_KEYWORDS.some(keyword => text.includes(keyword))) island.annotationHints.push(gene.product?.trim() || gene.name || gene.locusTag || `feature-${gene.id}`);
  }
  for (const island of islands) island.annotationHints = [...new Set(island.annotationHints)];
  return excluded;
}

/** Shared legacy sketch utilities remain available to their other consumers.
 * Composition-island evidence always uses exact, fixed-k canonical sets.
 */
const MINHASH_K = 16;
const MINHASH_NUM_HASHES = 128;

/**
 * Shared MinHash tuning, exported so every consumer sketches the same way.
 * Signatures are only comparable when k and the hash count match, so these
 * must not be chosen per-caller.
 */
export const MINHASH_DEFAULT_K = MINHASH_K;
export const MINHASH_DEFAULT_HASHES = MINHASH_NUM_HASHES;

/** Numerical core for complete supplied sequences. The portable producer below
 * binds the actual source identities and excludes a query reused as a reference.
 * No backend choice changes k, strand convention or the numerical method.
 */
export function analyzeHGTProvenance(
  genomeSequence: string,
  genes: GeneInfo[],
  referenceSketches: Record<string, string> = {},
  options?: HGTOptions
): HGTAnalysis {
  const settings = resolveHGTOptions(options);
  if (!object(referenceSketches)) throw new Error('Composition-island reference sequences require explicit labels.');
  const references = Object.entries(referenceSketches).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  if (typeof genomeSequence !== 'string' || /[^ACGTRYSWKMBDHVN]/i.test(genomeSequence)
    || references.some(([label, sequence]) => !label.trim() || typeof sequence !== 'string' || /[^ACGTRYSWKMBDHVN]/i.test(sequence))) {
    throw new Error('Composition-island inputs require IUPAC DNA at original genomic positions and explicit reference labels.');
  }
  if (references.length > COMPOSITION_ISLAND_LIMITS.references || references.reduce((sum, [, sequence]) => sum + sequence.length, genomeSequence.length) > COMPOSITION_ISLAND_LIMITS.bases) {
    throw new Error('Composition-island analysis accepts at most 30 references and 5,000,000 total supplied bases.');
  }
  validateGenes(genes);
  const count = !genomeSequence.length ? 0 : genomeSequence.length <= settings.window ? 1 : Math.ceil((genomeSequence.length - settings.window) / settings.step) + 1;
  if (count > COMPOSITION_ISLAND_LIMITS.windows || count * Math.min(genomeSequence.length, settings.window) > COMPOSITION_ISLAND_LIMITS.operations) {
    throw new Error('GC windows exceed the 5,000-window or 50,000,000-base scan budget. Increase the step size.');
  }
  const genome = computeGC(genomeSequence), scan = slidingGC(genomeSequence, settings), { windows } = scan;
  const islands = mergeIslands(genomeSequence, windows, genome.percent);
  const excludedFeatures = attachGenes(islands, genes, genomeSequence.length);
  const prepared = references.map(([label, sequence]) => ({ label, ...canonicalDnaKmers(sequence, settings.k) }));
  const usable = prepared.filter(reference => reference.kmers.size > 0);
  const referencePanel = { supplied: prepared.length, usable: usable.length,
    excluded: prepared.filter(reference => !reference.kmers.size).map(reference => ({ label: reference.label, reason: `No resolved contiguous ${settings.k}-mer is available in the supplied reference slice.` })) };
  let comparisonOperations = 0;
  for (const island of islands) {
    const query = canonicalDnaKmers(genomeSequence, settings.k, island.start, island.end);
    island.validKmerCount = query.count; island.distinctKmers = query.kmers.size;
    const comparisons: HGTReferenceMatch[] = [];
    if (query.kmers.size) for (const reference of usable) {
      const [small, large] = query.kmers.size <= reference.kmers.size ? [query.kmers, reference.kmers] : [reference.kmers, query.kmers];
      comparisonOperations += small.size;
      if (comparisonOperations > COMPOSITION_ISLAND_LIMITS.operations) throw new Error('Reference comparisons exceed 50,000,000 set operations. Supply fewer references or use coarser region settings. No partial result was accepted.');
      let shared = 0;
      for (const code of small) if (large.has(code)) shared++;
      comparisons.push({ label: reference.label, sharedKmers: shared, queryDistinctKmers: query.kmers.size, referenceDistinctKmers: reference.kmers.size,
        jaccard: shared / (query.kmers.size + reference.kmers.size - shared), queryContainment: shared / query.kmers.size, referenceContainment: shared / reference.kmers.size });
    }
    comparisons.sort((a, b) => b.jaccard - a.jaccard || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
    const best = comparisons[0], supported = best !== undefined && best.sharedKmers > 0 && best.jaccard >= settings.minSimilarity;
    const tied = supported ? comparisons.filter(reference => reference.jaccard === best.jaccard).map(reference => reference.label) : [];
    island.referenceStatus = !query.kmers.size || !usable.length ? 'no-evidence' : !supported ? 'below-threshold' : tied.length > 1 ? 'ambiguous' : 'matched';
    island.closestReference = island.referenceStatus === 'matched' ? best.label : null;
    island.tiedReferences = tied.length > 1 ? tied : [];
    // Presentation may show topN rows; the portable evidence retains every
    // supplied usable reference comparison, including zero scores and ties.
    island.referenceMatches = comparisons;
  }
  const warnings = [
    'Composition deviations and reference similarity are candidate evidence, not proof of transfer, donor identity, direction, mechanism or age.',
    'Window z scores describe the supplied overlapping windows; they are not calibrated p-values or independent observations.',
    'Only resolved A/C/G/T contributes counts and canonical k-mers. Missing or unrepresented references do not establish biological absence.',
    'Candidate coordinates are unions of thresholded windows; their edges are not biological breakpoints. Circular end-to-start windows are not searched.',
  ];
  if (scan.mu === null) warnings.push('No window meets the resolved-base requirement; no composition result can be interpreted.');
  else if (scan.sigma === 0) warnings.push('The eligible windows have no GC variation; a nonzero descriptive deviation cannot be identified.');
  if (!usable.length) warnings.push('No usable reference evidence was supplied. Composition candidates remain available without a reference assignment.');
  if (excludedFeatures.length) warnings.push(`${excludedFeatures.length} feature annotations have unsupported coordinates and were excluded from overlaps.`);
  return { genomeGC: genome.percent, genomeGCBases: genome.gc, resolvedBases: genome.total, windows, islands, referencePanel,
    diagnostics: { validWindows: windows.filter(window => window.gc !== null).length, meanWindowGC: scan.mu,
      windowGCStandardDeviation: scan.sigma, excludedFeatures, comparisonOperations, warnings } };
}

function validateGenes(value: unknown): GeneInfo[] {
  if (!Array.isArray(value) || value.length > COMPOSITION_ISLAND_LIMITS.genes) throw new Error('Supply at most 25,000 captured query annotations.');
  const ids = new Set<number>();
  for (const gene of value) {
    if (!object(gene) || !Number.isSafeInteger(gene.id) || ids.has(gene.id as number)
      || !Number.isSafeInteger(gene.startPos) || !Number.isSafeInteger(gene.endPos)
      || ['name', 'locusTag', 'product', 'type', 'strand'].some(key => gene[key] !== null && typeof gene[key] !== 'string')
      || gene.qualifiers !== undefined && gene.qualifiers !== null && !object(gene.qualifiers)) {
      throw new Error('Captured feature annotations require unique integer IDs, integer bounds and explicit nullable text metadata.');
    }
    ids.add(gene.id as number);
  }
  return analysisJson(value) as unknown as GeneInfo[];
}
export function validateCompositionIslandInput(value: unknown): CompositionIslandInput {
  if (!object(value) || value.format !== 'phage-explorer-composition-islands' || value.version !== 1
    || Object.keys(value).some(key => !['format', 'version', 'dataset', 'genes'].includes(key))) {
    throw new Error('Unsupported composition-island input format or version.');
  }
  const dataset = validateMosaicDataset(value.dataset), genes = validateGenes(value.genes);
  if (dataset.query.sourceStart !== 0 || dataset.query.sourceLength !== dataset.query.sequence.length) {
    throw new Error('Composition-island annotations and GC baseline require the complete query genome, not a viewport or source slice.');
  }
  const input: CompositionIslandInput = { format: 'phage-explorer-composition-islands', version: 1, dataset, genes };
  if (new TextEncoder().encode(canonical(input)).byteLength > COMPOSITION_ISLAND_LIMITS.inputBytes) {
    throw new Error('Composition-island input exceeds 8 MiB including annotations.');
  }
  return input;
}
export function parseCompositionIslandInput(content: string): CompositionIslandInput {
  if (typeof content !== 'string' || new TextEncoder().encode(content).byteLength > COMPOSITION_ISLAND_LIMITS.inputBytes) {
    throw new Error('Composition-island input must be UTF-8 JSON within 8 MiB.');
  }
  return validateCompositionIslandInput(JSON.parse(content.replace(/^\uFEFF/, '')));
}
export function serializeCompositionIslandInput(input: CompositionIslandInput): string {
  return JSON.stringify(analysisJson(validateCompositionIslandInput(input)), null, 2);
}
const COMPOSITION_REFERENCE = { id: 'composition-island-conventions', version: '1', description:
  'GC counts use resolved bases. Population z scores describe complete end-anchored windows. Regions are unions of selected windows. Exact canonical DNA k-mers use intersection/union Jaccard and two explicit containment denominators. Coordinates are 0-based half-open.' };
function sourceCoverage(source: MosaicDataset['query']) {
  return { id: source.id, label: source.label, accession: source.accession, source: source.source,
    sourceStart: source.sourceStart, sourceEnd: source.sourceStart + source.sequence.length, sourceLength: source.sourceLength,
    analyzedBases: source.sequence.length, omittedBases: source.sourceLength - source.sequence.length };
}

/** All biological labels, source ranges, excluded references and annotations are
 * part of the immutable record. A label cannot stand in for the consumed bases.
 */
export async function createCompositionIslandExperiment(value: CompositionIslandInput, settings: HGTOptions = {}, signal?: AbortSignal): Promise<CompositionIslandExperiment> {
  active(signal);
  const input = validateCompositionIslandInput(value), options = resolveHGTOptions(settings), { dataset } = input;
  const result = analyzeHGTProvenance(dataset.query.sequence, input.genes,
    Object.fromEntries(dataset.references.map(reference => [reference.label, reference.sequence])), options);
  active(signal);
  const sources = [dataset.query, ...dataset.references], demo = sources.some(source => source.source === 'demo');
  const source = demo ? 'demo' : sources.some(item => item.source === 'local') ? 'local'
    : sources.every(item => item.source === 'catalog') ? 'catalog' : 'external';
  const field = (label: string, value: unknown, coverage: AnalysisField['coverage']): AnalysisField => demo
    ? { label, value: analysisJson(value), kind: 'demo', units: 'records', coverage, limitations: [...result.diagnostics.warnings],
      assumptions: ['At least one supplied sequence is explicitly designated demonstration data. No output is an observation of the selected phage.'] }
    : { label, value: analysisJson(value), kind: 'sequence-score', units: 'records', coverage, limitations: [...result.diagnostics.warnings] };
  const record = await createAnalysisRecord({ method: COMPOSITION_ISLAND_METHOD,
    inputs: [{ id: 'composition-input', source, accession: dataset.query.accession,
      description: 'Complete captured query, exact reference slices with attribution and exclusions, and captured query annotations. No donor or transfer history is inferred.',
      data: analysisJson(input) }], parameters: { ...options }, seed: null, references: [COMPOSITION_REFERENCE], fields: {
      analysis: field('Composition candidate windows, actual region counts and exact reference comparisons', result,
        { available: result.diagnostics.validWindows, total: result.windows.length, unit: 'records' }),
      coverage: field('Exact supplied source ranges, omitted references and annotation coverage', {
        query: sourceCoverage(dataset.query), references: dataset.references.map(sourceCoverage), excludedReferences: dataset.excludedReferences,
        unusableReferences: result.referencePanel.excluded, includedFeatures: input.genes.length - result.diagnostics.excludedFeatures.length,
        excludedFeatures: result.diagnostics.excludedFeatures,
      }, { available: result.referencePanel.usable, total: dataset.references.length + dataset.excludedReferences.length, unit: 'records' }),
    } });
  active(signal);
  return { input, options, result, record };
}

/** Rehashing altered output does not authenticate it: every result is recomputed. */
export async function replayCompositionIslandExperiment(content: string, signal?: AbortSignal): Promise<CompositionIslandExperiment> {
  active(signal);
  const saved = await parseAnalysisRecord(content.replace(/^\uFEFF/, ''), { methodId: COMPOSITION_ISLAND_METHOD.id, methodVersion: COMPOSITION_ISLAND_METHOD.version });
  active(signal);
  if (saved.inputs.length !== 1 || saved.inputs[0].id !== 'composition-input') throw new Error('Composition-island record is missing its exact captured input.');
  const input = validateCompositionIslandInput(saved.inputs[0].data), options = resolveHGTOptions(saved.parameters);
  const fresh = await createCompositionIslandExperiment(input, options, signal);
  if (serializeAnalysisRecord(fresh.record) !== serializeAnalysisRecord(saved)) throw new Error('Fresh composition-island calculation or source evidence differs from the saved experiment.');
  return fresh;
}

/** Shape and bounded arithmetic checks for a trusted worker's parsed record.
 * This does not certify biological validity or replace replay recomputation.
 * It prevents malformed data from reaching either renderer without rescanning
 * the sequence or repeating the reference comparisons on the UI thread.
 */
export function compositionIslandResultFromRecord(record: AnalysisRecord): HGTAnalysis {
  function invalid(): never { throw new Error('Composition-island record has malformed numerical evidence.'); }
  if (canonical(record.method) !== canonical(COMPOSITION_ISLAND_METHOD) || record.inputs.length !== 1 || record.inputs[0].id !== 'composition-input') invalid();
  const input = validateCompositionIslandInput(record.inputs[0].data), options = resolveHGTOptions(record.parameters), length = input.dataset.query.sequence.length;
  if (canonical(options) !== canonical(record.parameters) || !record.fields.analysis || !record.fields.coverage
    || !['sequence-score', 'demo'].includes(record.fields.analysis.kind)) invalid();
  const value = record.fields.analysis.value;
  const count = (value: unknown, max = length) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
  const number = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
  const text = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
  const texts = (value: unknown): value is string[] => Array.isArray(value) && value.every(text);
  const interval = (value: Record<string, unknown>) => count(value.start) && count(value.end) && Number(value.end) > Number(value.start);
  const ratio = (value: unknown) => number(value, 0, 1);
  const gcCounts = (value: Record<string, unknown>) => count(value.resolvedBases, Number(value.end) - Number(value.start))
    && count(value.gcBases, Number(value.resolvedBases)) && (value.gc === null || number(value.gc, 0, 100));
  if (!object(value) || !count(value.resolvedBases) || !count(value.genomeGCBases, Number(value.resolvedBases))
    || !(value.genomeGC === null || number(value.genomeGC, 0, 100)) || !Array.isArray(value.windows) || value.windows.length > COMPOSITION_ISLAND_LIMITS.windows
    || !Array.isArray(value.islands) || value.islands.length > value.windows.length || !object(value.diagnostics) || !object(value.referencePanel)) invalid();
  const diagnostics = value.diagnostics as Record<string, unknown>, panel = value.referencePanel as Record<string, unknown>;
  const windows = value.windows as unknown[], islands = value.islands as unknown[];
  if (!count(diagnostics.validWindows, windows.length) || !(diagnostics.meanWindowGC === null || number(diagnostics.meanWindowGC, 0, 100))
    || !(diagnostics.windowGCStandardDeviation === null || number(diagnostics.windowGCStandardDeviation, 0, 100))
    || !count(diagnostics.comparisonOperations, COMPOSITION_ISLAND_LIMITS.operations) || !texts(diagnostics.warnings)
    || !Array.isArray(diagnostics.excludedFeatures) || diagnostics.excludedFeatures.length > input.genes.length
    || panel.supplied !== input.dataset.references.length || !count(panel.usable, input.dataset.references.length)
    || !Array.isArray(panel.excluded) || panel.excluded.length + Number(panel.usable) !== panel.supplied) invalid();
  const featureIds = new Set(input.genes.map(gene => gene.id)), labels = new Set(input.dataset.references.map(reference => reference.label));
  const excludedLabels = new Set<string>(), excludedIds = new Set<number>();
  for (const excluded of panel.excluded as unknown[]) {
    if (!object(excluded) || typeof excluded.label !== 'string' || !labels.has(excluded.label) || excludedLabels.has(excluded.label) || !text(excluded.reason)) invalid();
    excludedLabels.add(excluded.label as string);
  }
  for (const excluded of diagnostics.excludedFeatures as unknown[]) {
    if (!object(excluded) || typeof excluded.geneId !== 'number' || !featureIds.has(excluded.geneId) || excludedIds.has(excluded.geneId) || !text(excluded.reason)) invalid();
    excludedIds.add(excluded.geneId as number);
  }
  let lastStart = -1, usableWindows = 0;
  for (const window of windows) {
    if (!object(window) || !interval(window) || !gcCounts(window) || Number(window.start) <= lastStart
      || !(window.zScore === null || number(window.zScore, -Math.sqrt(COMPOSITION_ISLAND_LIMITS.windows), Math.sqrt(COMPOSITION_ISLAND_LIMITS.windows)))
      || typeof window.aboveThreshold !== 'boolean' || (window.gc === null) !== (window.zScore === null)
      || window.aboveThreshold && window.zScore === null) invalid();
    lastStart = Number(window.start); if (window.gc !== null) usableWindows++;
  }
  if (diagnostics.validWindows !== usableWindows) invalid();
  let lastEnd = -1, totalParts = 0;
  for (const region of islands) {
    if (!object(region) || !interval(region) || !gcCounts(region) || region.gc === null || Number(region.start) < lastEnd
      || !number(region.gcDelta, -100, 100) || !number(region.maxAbsZ, 0, Math.sqrt(COMPOSITION_ISLAND_LIMITS.windows))
      || !Array.isArray(region.supportingWindows) || !region.supportingWindows.length || region.supportingWindows.length > windows.length
      || !count(region.validKmerCount, Number(region.end) - Number(region.start)) || !count(region.distinctKmers, Number(region.validKmerCount))
      || !Array.isArray(region.features) || region.features.length > input.genes.length || !texts(region.annotationHints)
      || !['matched', 'ambiguous', 'below-threshold', 'no-evidence'].includes(String(region.referenceStatus))
      || !(region.closestReference === null || typeof region.closestReference === 'string' && labels.has(region.closestReference))
      || !texts(region.tiedReferences) || region.tiedReferences.some(label => !labels.has(label))
      || !Array.isArray(region.referenceMatches) || region.referenceMatches.length > Number(panel.usable)) invalid();
    const indices = region.supportingWindows as unknown[];
    if (new Set(indices).size !== indices.length || indices.some(index => !count(index, windows.length - 1) || !(windows[Number(index)] as HGTWindow).aboveThreshold)) invalid();
    const seen = new Set<string>();
    for (const comparison of region.referenceMatches as unknown[]) {
      if (!object(comparison) || typeof comparison.label !== 'string' || !labels.has(comparison.label) || excludedLabels.has(comparison.label) || seen.has(comparison.label)
        || !count(comparison.queryDistinctKmers, Number(region.validKmerCount)) || comparison.queryDistinctKmers !== region.distinctKmers
        || !count(comparison.referenceDistinctKmers, COMPOSITION_ISLAND_LIMITS.sequenceBases) || !comparison.referenceDistinctKmers
        || !count(comparison.sharedKmers, Math.min(Number(comparison.queryDistinctKmers), Number(comparison.referenceDistinctKmers)))
        || !ratio(comparison.jaccard) || !ratio(comparison.queryContainment) || !ratio(comparison.referenceContainment)) invalid();
      seen.add(comparison.label as string);
    }
    const seenFeatures = new Set<number>();
    for (const feature of region.features as unknown[]) {
      if (!object(feature) || typeof feature.geneId !== 'number' || !featureIds.has(feature.geneId) || excludedIds.has(feature.geneId) || seenFeatures.has(feature.geneId)
        || !text(feature.name) || !(feature.product === null || typeof feature.product === 'string') || !(feature.type === null || typeof feature.type === 'string')
        || !Array.isArray(feature.segments) || !feature.segments.length || feature.segments.length > COMPOSITION_ISLAND_LIMITS.geneParts) invalid();
      seenFeatures.add(feature.geneId as number); totalParts += (feature.segments as unknown[]).length;
      if (totalParts > COMPOSITION_ISLAND_LIMITS.operations) invalid();
      for (const part of feature.segments as unknown[]) if (!object(part) || !interval(part) || Number(part.start) < Number(region.start) || Number(part.end) > Number(region.end)) invalid();
    }
    lastEnd = Number(region.end);
  }
  return value as unknown as HGTAnalysis;
}

/** Complete multi-section TSV; quoted metadata preserves tabs/newlines verbatim. */
export function exportCompositionIslandsTsv(experiment: CompositionIslandExperiment): string {
  const { input, result, options, record } = experiment;
  const rows: Array<Array<string | number | boolean | null>> = [
    ['# Composition-island evidence', record.method.id, record.method.version], ['# result_id', record.resultId],
    ['# input_sha256', record.inputs[0].sha256], ['# parameters', canonical(options)],
    ...result.diagnostics.warnings.map(warning => ['# limitation', warning]),
    ['# dataset', input.dataset.name],
    ['# genome_baseline'], ['genome_gc_bases', 'genome_resolved_bases', 'genome_gc_percent', 'usable_windows', 'total_windows',
      'mean_window_gc_percent', 'window_gc_population_sd', 'reference_membership_operations', 'supplied_references', 'usable_references'],
    [result.genomeGCBases, result.resolvedBases, result.genomeGC, result.diagnostics.validWindows, result.windows.length,
      result.diagnostics.meanWindowGC, result.diagnostics.windowGCStandardDeviation, result.diagnostics.comparisonOperations,
      result.referencePanel.supplied, result.referencePanel.usable],
    [], ['# source_ranges'], ['id', 'label', 'accession', 'source', 'start_0based', 'end_exclusive', 'source_length', 'omitted_bases',
      'source_description', 'source_reference', 'source_license'],
    ...[input.dataset.query, ...input.dataset.references].map(source => [source.id, source.label, source.accession, source.source,
      source.sourceStart, source.sourceStart + source.sequence.length, source.sourceLength, source.sourceLength - source.sequence.length,
      source.sourceDescription, source.sourceReference, source.sourceLicense]),
    [], ['# windows'], ['window_index', 'start_0based', 'end_exclusive', 'gc_bases', 'resolved_bases', 'gc_percent', 'descriptive_z', 'above_threshold'],
    ...result.windows.map((window, index) => [index, window.start, window.end, window.gcBases, window.resolvedBases, window.gc, window.zScore, window.aboveThreshold]),
    [], ['# candidate_regions'], ['region_index', 'start_0based', 'end_exclusive', 'gc_bases', 'resolved_bases', 'gc_percent', 'gc_delta_percentage_points',
      'maximum_abs_window_z', 'supporting_window_indices', 'valid_kmer_occurrences', 'distinct_kmers', 'reference_status', 'closest_reference', 'tied_references'],
    ...result.islands.map((region, index) => [index, region.start, region.end, region.gcBases, region.resolvedBases, region.gc, region.gcDelta,
      region.maxAbsZ, canonical(region.supportingWindows), region.validKmerCount, region.distinctKmers, region.referenceStatus, region.closestReference, canonical(region.tiedReferences)]),
    [], ['# reference_comparisons; every usable supplied reference; topN only controls initial display'],
    ['region_index', 'reference', 'shared_distinct_kmers', 'query_distinct_kmers', 'reference_distinct_kmers', 'jaccard', 'query_containment', 'reference_containment'],
    ...result.islands.flatMap((region, index) => region.referenceMatches.map(reference => [index, reference.label, reference.sharedKmers,
      reference.queryDistinctKmers, reference.referenceDistinctKmers, reference.jaccard, reference.queryContainment, reference.referenceContainment])),
    [], ['# actual_feature_overlaps'], ['region_index', 'gene_id', 'name', 'product', 'type', 'start_0based', 'end_exclusive'],
    ...result.islands.flatMap((region, index) => region.features.flatMap(feature => feature.segments.map(segment =>
      [index, feature.geneId, feature.name, feature.product, feature.type, segment.start, segment.end]))),
    [], ['# annotation_text_hints; original wording, not validated function or mechanism'], ['region_index', 'annotation_text'],
    ...result.islands.flatMap((region, index) => region.annotationHints.map(hint => [index, hint])),
    [], ['# excluded_references'], ['reference_id', 'label', 'accession', 'reason'],
    ...input.dataset.excludedReferences.map(reference => [reference.id, reference.label, reference.accession, reference.reason]),
    [], ['# references_without_usable_kmers'], ['label', 'reason'], ...result.referencePanel.excluded.map(reference => [reference.label, reference.reason]),
    [], ['# excluded_feature_coordinates'], ['gene_id', 'reason'], ...result.diagnostics.excludedFeatures.map(feature => [feature.geneId, feature.reason]),
  ];
  const cell = (value: string | number | boolean | null) => {
    if (value === null) return '';
    const text = String(value);
    return /[\t\r\n"]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  return rows.map(row => row.map(cell).join('\t')).join('\n') + '\n';
}
