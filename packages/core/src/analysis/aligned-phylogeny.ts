/**
 * Neighbor joining of explicitly aligned DNA, not a molecular-clock estimator.
 * Saitou & Nei (1987), doi:10.1093/oxfordjournals.molbev.a040454.
 * Kimura (1980), doi:10.1007/BF01731581, Eq. 10 (K80 distance).
 * Tamura & Nei (1993), doi:10.1093/oxfordjournals.molbev.a040023 (TN93,
 * homogeneous sites; equivalently MEGA 1.01 manual, Eq. 4.26).
 * Site resampling: Felsenstein (1985), doi:10.1111/j.1558-5646.1985.tb00420.x.
 * A shared complete-deletion mask retains homologous A/C/G/T columns in every
 * taxon. Pangenome input replays its recorded alignment before projection;
 * neither import path independently establishes biological homology.
 */
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';
import { fitNonnegativeTreeBranches, type PhylogenyBranchFit } from './phylogeny-branch-fit';

export const ALIGNED_PHYLOGENY_METHOD = { id: 'aligned-dna-neighbor-joining', version: '1.0.0', implementation: 'typescript' } as const;
export const PANGENOME_PHYLOGENY_METHOD = { id: ALIGNED_PHYLOGENY_METHOD.id, version: '2.0.0',
  implementation: 'typescript; freshly reconstructed pangenome reference backbone followed by complete deletion and neighbor joining' } as const;
export const MASKED_ALIGNED_PHYLOGENY_METHOD = { id: ALIGNED_PHYLOGENY_METHOD.id, version: '3.0.0',
  implementation: 'typescript; explicit source-alignment region exclusions before complete deletion and neighbor joining' } as const;
export const MASKED_PANGENOME_PHYLOGENY_METHOD = { id: ALIGNED_PHYLOGENY_METHOD.id, version: '4.0.0',
  implementation: 'typescript; freshly reconstructed pangenome; source-alignment region exclusions projected onto its reference backbone before complete deletion and neighbor joining' } as const;
export const BLOCK_ALIGNED_PHYLOGENY_METHOD = { id: ALIGNED_PHYLOGENY_METHOD.id, version: '5.0.0',
  implementation: 'typescript; stratified circular block bootstrap within consecutive retained source-alignment runs; complete deletion and neighbor joining' } as const;
export const BLOCK_PANGENOME_PHYLOGENY_METHOD = { id: ALIGNED_PHYLOGENY_METHOD.id, version: '6.0.0',
  implementation: 'typescript; freshly reconstructed pangenome reference backbone; stratified circular block bootstrap within consecutive retained original alignment runs; neighbor joining' } as const;
export const FITTED_ALIGNED_PHYLOGENY_METHOD = { id: ALIGNED_PHYLOGENY_METHOD.id, version: '7.0.0',
  implementation: 'typescript; neighbor-joining topology with explicit unweighted nonnegative least-squares branch fitting and a numerical KKT certificate; every bootstrap tree is refitted' } as const;
export const FITTED_PANGENOME_PHYLOGENY_METHOD = { ...FITTED_ALIGNED_PHYLOGENY_METHOD, version: '8.0.0',
  implementation: 'typescript; freshly reconstructed pangenome reference backbone; neighbor-joining topology with explicit unweighted nonnegative least-squares branch fitting and a numerical KKT certificate; every bootstrap tree is refitted' } as const;
export const PHYLOGENY_LIMITS = { bytes: 2 * 1024 * 1024, taxa: 64, sites: 500000, bootstrap: 200, work: 100000000, excludedRegions: 256 } as const;
export interface AlignedTaxon { id: string; sequence: string }
export interface PhylogenySource { name: string; fasta: string; kind: 'local' | 'demo'; reference: string }
/** Zero-based, half-open columns in the original MSA or reconstructed parent pangenome alignment. */
export interface PhylogenyExcludedRegion { start: number; end: number }
export interface PhylogenyOptions {
  distance: 'p-distance' | 'jc69' | 'k80' | 'tn93'; deletion: 'complete'; bootstrap: number; seed: number;
  /** Omitted/empty preserves the original unmasked contract. Coordinates precede pangenome projection. */
  excludedRegions?: PhylogenyExcludedRegion[];
  /** Omitted/1 means the original IID site bootstrap. Larger blocks require bootstrap replicates. */
  bootstrapBlockSize?: number;
  /** Omitted/nj preserves the original signed NJ estimator and exact saved identities. */
  branchLengths?: 'nj' | 'nonnegative-least-squares';
}
export function phylogenyMethod(options: PhylogenyOptions, pangenome = false) {
  if (options.branchLengths === 'nonnegative-least-squares') return pangenome ? FITTED_PANGENOME_PHYLOGENY_METHOD : FITTED_ALIGNED_PHYLOGENY_METHOD;
  if (options.bootstrapBlockSize) return pangenome ? BLOCK_PANGENOME_PHYLOGENY_METHOD : BLOCK_ALIGNED_PHYLOGENY_METHOD;
  return options.excludedRegions?.length
    ? pangenome ? MASKED_PANGENOME_PHYLOGENY_METHOD : MASKED_ALIGNED_PHYLOGENY_METHOD
    : pangenome ? PANGENOME_PHYLOGENY_METHOD : ALIGNED_PHYLOGENY_METHOD;
}
export interface PhylogenyNode { id: number; label: string | null }
export interface PhylogenyEdge { a: number; b: number; length: number }
/** Flat storage keeps long, unbalanced trees within the shared JSON depth bound. */
export interface NeighborJoiningTree { nodes: PhylogenyNode[]; edges: PhylogenyEdge[]; serializationRoot: number; tiedSteps: number }
export interface PhylogenySplit { side: string[]; other: string[]; length: number; bootstrapCount: number | null; support: number | null }
export interface K80PairComparison {
  taxonA: string; taxonB: string; comparedSites: number; transitions: number; transversions: number;
}
export interface TN93PairComparison {
  taxonA: string; taxonB: string; comparedSites: number;
  purineTransitions: number; pyrimidineTransitions: number; transversions: number;
  /** Both sequences over the common retained columns; counts sum to 2 * comparedSites. */
  pooledBaseCounts: { A: number; C: number; G: number; T: number };
  pooledBaseFrequencies: { A: number; C: number; G: number; T: number };
}
export interface PhylogenyBlockResampling {
  method: 'stratified-circular-block';
  coordinates: 'source-alignment';
  requestedBlockSize: number;
  /** Zero-based, half-open ORIGINAL alignment columns, including before pangenome projection. */
  runs: Array<{ start: number; end: number; blockSize: number }>;
  blocksPerReplicate: number;
  truncatedBlocksPerReplicate: number;
  fixedRuns: number;
  fixedSites: number;
}
export interface AlignedPhylogenyResult {
  taxa: string[]; alignmentSites: number; usedSites: number; excludedColumns: number[]; variableSites: number;
  /** Present for a nonempty mask projected into this inference alignment. Missing columns remain in excludedColumns. */
  columnSelection?: { excludedRegions: PhylogenyExcludedRegion[]; userExcludedColumns: number[]; retainedColumns: number[] };
  /** Present only for K80: observed evidence for each complete-deletion pair. */
  k80Comparisons?: K80PairComparison[];
  /** Present only for TN93; frequencies are estimated separately for each pair. */
  tn93Comparisons?: TN93PairComparison[];
  distances: number[][]; tree: NeighborJoiningTree; splits: PhylogenySplit[]; newick: string;
  bootstrap: { requested: number; completed: number; saturated: number; supportAvailable: boolean;
    /** TN93 only: a nonidentical pair lacked at least one nucleotide in its resampled composition. */
    missingComposition?: number };
  /** Present only for explicitly requested blocks; legacy IID results retain their exact shape. */
  blockResampling?: PhylogenyBlockResampling;
  /** Present only for an explicit constrained refit. Original signed lengths are retained. */
  branchFit?: PhylogenyBranchFit & { bootstrapFits: number };
  negativeEdges: number; zeroEdges: number; distanceResidualRMSE: number; warnings: string[];
}
export interface PangenomePhylogenySource { name: string; experiment: string; reference: string }
export interface PangenomePhylogenyOrigin {
  source: PangenomePhylogenySource;
  parentResultId: string;
  referenceId: string;
  columnPolicy: 'reference-backbone-complete';
  alignmentColumns: number;
  /** Zero-based positions in the reconstructed parent alignment, in source order. */
  backboneColumns: number[];
  excludedReferenceGapColumns: number[];
  /** Present only when requested: exact parent-alignment mask and its projection into backbone coordinates. */
  regionExclusions?: { excludedRegions: PhylogenyExcludedRegion[]; parentColumns: number[]; backboneColumns: number[] };
  /** Original parent positions remaining after explicit exclusions and common complete deletion. */
  retainedAlignmentColumns: number[];
}
export interface AlignedPhylogenyExperiment {
  record: AnalysisRecord; source: PhylogenySource; options: PhylogenyOptions; result: AlignedPhylogenyResult;
  pangenome?: PangenomePhylogenyOrigin;
}
const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const identifier = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(id);
function boundedText(text: unknown, limit: number, label: string): asserts text is string {
  if (typeof text !== 'string' || text.length > limit || new TextEncoder().encode(text).length > limit) throw new Error(`${label} exceeds the ${limit}-byte UTF-8 limit.`);
}
function abort(signal?: AbortSignal): void { if (signal?.aborted) throw new DOMException('Phylogeny cancelled.', 'AbortError'); }
function integer(value: unknown, min: number, max: number, label: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${label} must be an integer from ${min} to ${max}.`);
}
/** Canonical union; never mutate the caller's list or silently clip to source length. */
function excludedRegions(value: unknown): PhylogenyExcludedRegion[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > PHYLOGENY_LIMITS.excludedRegions) throw new Error('Supply at most 256 excluded alignment regions.');
  const sorted = Array.from(value, region => {
    if (!region || typeof region !== 'object' || Array.isArray(region)
      || Object.keys(region).sort().join('|') !== 'end|start'
      || !Number.isSafeInteger(region.start) || !Number.isSafeInteger(region.end)
      || region.start < 0 || region.end <= region.start) throw new Error('Excluded regions require nonempty zero-based, half-open integer start/end columns.');
    return { start: Number(region.start), end: Number(region.end) };
  }).sort((a, b) => a.start - b.start || a.end - b.end);
  const result: PhylogenyExcludedRegion[] = [];
  for (const region of sorted) {
    const last = result[result.length - 1];
    if (last && region.start <= last.end) last.end = Math.max(last.end, region.end);
    else result.push(region);
  }
  return result;
}
/** Shared CLI/browser notation: 0:10,25:30; blank means use all eligible columns. */
export function parsePhylogenyExcludedRegions(value: string): PhylogenyExcludedRegion[] {
  boundedText(value, 10000, 'Excluded alignment regions');
  if (!value.trim()) return [];
  const items = value.trim().split(/[\s,]+/);
  if (items.some(item => !/^\d+:\d+$/.test(item))) throw new Error('Use comma-separated start:end regions, for example 0:10,25:30 (zero-based, end excluded).');
  return excludedRegions(items.map(item => {
    const [start, end] = item.split(':').map(Number); return { start, end };
  }));
}
function regionColumns(regions: PhylogenyExcludedRegion[] | undefined, columns: number): number[] {
  if (!regions) return [];
  if (regions.some(region => region.end > columns)) throw new Error('An excluded region extends beyond the original source alignment; no interval is clipped.');
  const excluded: number[] = [];
  for (const region of regions) for (let column = region.start; column < region.end; column++) excluded.push(column);
  if (excluded.length === columns) throw new Error('Excluded regions remove every source alignment column.');
  return excluded;
}
function intervalsFor(columns: number[]): PhylogenyExcludedRegion[] {
  const intervals: PhylogenyExcludedRegion[] = [];
  for (const column of columns) {
    const last = intervals[intervals.length - 1];
    if (last && last.end === column) last.end++;
    else intervals.push({ start: column, end: column + 1 });
  }
  return intervals;
}
export function resolvePhylogenyOptions(input: Partial<PhylogenyOptions> = {}): PhylogenyOptions {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['distance', 'deletion', 'bootstrap', 'seed', 'excludedRegions', 'bootstrapBlockSize', 'branchLengths'].includes(key))) throw new Error('Unsupported phylogeny options.');
  const { excludedRegions: requested, bootstrapBlockSize, branchLengths, ...base } = input, regions = excludedRegions(requested);
  if (bootstrapBlockSize !== undefined) integer(bootstrapBlockSize, 1, PHYLOGENY_LIMITS.sites, 'Bootstrap block size');
  if (branchLengths !== undefined && branchLengths !== 'nj' && branchLengths !== 'nonnegative-least-squares') throw new Error('Choose nj or nonnegative-least-squares branch lengths.');
  const options = { distance: 'p-distance', deletion: 'complete', bootstrap: 0, seed: 1, ...base,
    ...(regions.length ? { excludedRegions: regions } : {}),
    ...(branchLengths === 'nonnegative-least-squares' ? { branchLengths } : {}),
    ...(bootstrapBlockSize !== undefined && bootstrapBlockSize > 1 ? { bootstrapBlockSize } : {}) } as PhylogenyOptions;
  if (options.distance !== 'p-distance' && options.distance !== 'jc69' && options.distance !== 'k80'
    && options.distance !== 'tn93') throw new Error('Choose p-distance, jc69, k80 or tn93.');
  if (options.deletion !== 'complete') throw new Error('Only explicit complete-column deletion is supported.');
  integer(options.bootstrap, 0, PHYLOGENY_LIMITS.bootstrap, 'Bootstrap count');
  if (options.bootstrap > 0 && options.bootstrap < 20) throw new Error('Use at least 20 bootstrap replicates, or 0 to disable support.');
  if (options.bootstrapBlockSize && !options.bootstrap) throw new Error('Block resampling requires 20–200 bootstrap replicates.');
  integer(options.seed, 0, 0xffffffff, 'Seed');
  return options;
}
/** Diversity can use two sampled genomes; tree inference retains its three-taxon default. */
export function parseAlignedDNA(fasta: string, minimumTaxa: 2 | 3 = 3): AlignedTaxon[] {
  if (minimumTaxa !== 2 && minimumTaxa !== 3) throw new Error('Aligned DNA requires a minimum of two or three taxa.');
  boundedText(fasta, PHYLOGENY_LIMITS.bytes, 'Alignment');
  const taxa: AlignedTaxon[] = [];
  for (const [index, raw] of fasta.replace(/^\uFEFF/, '').split(/\r\n?|\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('>')) {
      const id = line.slice(1).split(/\s/)[0];
      if (!identifier(id)) throw new Error(`Line ${index + 1}: use a unique FASTA ID of 1–80 letters, digits, dots, hyphens or underscores.`);
      if (taxa.some(taxon => taxon.id === id)) throw new Error(`Duplicate FASTA ID: ${id}`);
      if (taxa.length >= PHYLOGENY_LIMITS.taxa) throw new Error(`At most ${PHYLOGENY_LIMITS.taxa} taxa are supported.`);
      taxa.push({ id, sequence: '' });
    } else {
      if (!taxa.length) throw new Error(`Line ${index + 1}: expected a FASTA header.`);
      const sequence = line.replace(/[ \t]/g, '').toUpperCase();
      if (!/^[ACGTRYSWKMBDHVN?\-]+$/.test(sequence)) throw new Error(`Line ${index + 1}: expected aligned DNA (IUPAC, '-' gaps or '?' missing values).`);
      const taxon = taxa[taxa.length - 1];
      if (taxon.sequence.length + sequence.length > PHYLOGENY_LIMITS.sites) throw new Error(`At most ${PHYLOGENY_LIMITS.sites} aligned sites are supported.`);
      taxon.sequence += sequence;
    }
  }
  if (taxa.length < minimumTaxa) throw new Error(minimumTaxa === 3 ? 'Provide at least three aligned DNA taxa.' : 'Provide at least two aligned DNA samples.');
  const length = taxa[0].sequence.length;
  if (!length || taxa.some(taxon => taxon.sequence.length !== length)) throw new Error('All FASTA records must contain the same nonzero number of aligned columns; no alignment is inferred.');
  return taxa.sort((a, b) => compare(a.id, b.id));
}

/** Exact NJ reduction. Signed limbs are retained, not clipped to make a tree look valid. */
export function neighborJoining(ids: readonly string[], distances: readonly (readonly number[])[]): NeighborJoiningTree {
  integer(ids.length, 3, PHYLOGENY_LIMITS.taxa, 'Taxon count');
  if (Array.from(ids).some(id => !identifier(id)) || new Set(ids).size !== ids.length) throw new Error('Neighbor joining requires unique valid taxon IDs.');
  if (distances.length !== ids.length) throw new Error('Distance matrix dimensions differ from taxa.');
  for (let i = 0; i < ids.length; i++) {
    if (!Array.isArray(distances[i]) || distances[i].length !== ids.length) throw new Error('Distance matrix must be square.');
    for (let j = 0; j < ids.length; j++) {
      const value = distances[i][j];
      if (!Number.isFinite(value) || value < 0 || value > 1e6 || (i === j && value !== 0) || value !== distances[j]?.[i]) throw new Error('Distances must be finite, nonnegative, bounded, symmetric, and zero on the diagonal.');
    }
  }
  const order = Array.from(ids, (_, i) => i).sort((a, b) => compare(ids[a], ids[b]));
  const nodes: PhylogenyNode[] = order.map((original, id) => ({ id, label: ids[original] }));
  const edges: PhylogenyEdge[] = [];
  const capacity = ids.length * 2;
  const matrix = Array.from({ length: capacity }, () => Array<number>(capacity).fill(0));
  order.forEach((a, i) => order.forEach((b, j) => { matrix[i][j] = distances[a][b]; }));
  let active = order.map((_, i) => i), tiedSteps = 0;
  while (active.length > 3) {
    const m = active.length;
    const sums = active.map(a => active.reduce((sum, b) => sum + matrix[a][b], 0));
    const candidates: Array<{ i: number; j: number; q: number }> = [];
    let minimum = Infinity, magnitude = 0;
    for (let i = 0; i < m; i++) for (let j = i + 1; j < m; j++) {
      const q = (m - 2) * matrix[active[i]][active[j]] - sums[i] - sums[j];
      minimum = Math.min(minimum, q); magnitude = Math.max(magnitude, Math.abs(q));
      candidates.push({ i, j, q });
    }
    const tolerance = Number.EPSILON * 64 * magnitude;
    const tied = candidates.filter(candidate => candidate.q <= minimum + tolerance);
    if (tied.length > 1) tiedSteps++;
    const { i, j } = tied[0], a = active[i], b = active[j], joined = nodes.length;
    const left = (matrix[a][b] + (sums[i] - sums[j]) / (m - 2)) / 2;
    nodes.push({ id: joined, label: null });
    edges.push({ a: joined, b: a, length: left }, { a: joined, b, length: matrix[a][b] - left });
    const remaining = active.filter(id => id !== a && id !== b);
    for (const other of remaining) matrix[joined][other] = matrix[other][joined] = (matrix[a][other] + matrix[b][other] - matrix[a][b]) / 2;
    active = [...remaining, joined];
  }
  const [a, b, c] = active, root = nodes.length;
  const left = (matrix[a][b] + matrix[a][c] - matrix[b][c]) / 2;
  nodes.push({ id: root, label: null });
  edges.push({ a: root, b: a, length: left }, { a: root, b, length: matrix[a][b] - left }, { a: root, b: c, length: matrix[a][c] - left });
  return { nodes, edges, serializationRoot: root, tiedSteps };
}
function adjacency(tree: NeighborJoiningTree): Array<Array<{ node: number; edge: PhylogenyEdge }>> {
  const links = tree.nodes.map(() => [] as Array<{ node: number; edge: PhylogenyEdge }>);
  for (const edge of tree.edges) { links[edge.a].push({ node: edge.b, edge }); links[edge.b].push({ node: edge.a, edge }); }
  return links;
}
function treeSplits(tree: NeighborJoiningTree, epsilon: number): PhylogenySplit[] {
  const links = adjacency(tree), all = tree.nodes.flatMap(node => node.label === null ? [] : [node.label]).sort(compare);
  const collect = (id: number, parent: number): string[] => tree.nodes[id].label !== null ? [tree.nodes[id].label!] : links[id].filter(link => link.node !== parent).flatMap(link => collect(link.node, id));
  return tree.edges.filter(edge => edge.length > epsilon && tree.nodes[edge.a].label === null && tree.nodes[edge.b].label === null).map(edge => {
    const one = collect(edge.a, edge.b).sort(compare), members = new Set(one), two = all.filter(id => !members.has(id));
    const first = one.length < two.length || one.length === two.length && compare(JSON.stringify(one), JSON.stringify(two)) < 0;
    return { side: first ? one : two, other: first ? two : one, length: edge.length, bootstrapCount: null, support: null };
  }).sort((a, b) => compare(JSON.stringify(a.side), JSON.stringify(b.side)));
}
function newickFor(tree: NeighborJoiningTree): string {
  const links = adjacency(tree);
  const render = (id: number, parent: number): string => {
    const label = tree.nodes[id].label;
    if (label !== null) return `'${label}'`;
    return '(' + links[id].filter(link => link.node !== parent).map(link => `${render(link.node, id)}:${Object.is(link.edge.length, -0) ? 0 : link.edge.length}`).join(',') + ')';
  };
  return render(tree.serializationRoot, -1) + ';';
}
function randomFor(seed: number): () => number {
  let state = seed >>> 0;
  return () => { state = (state + 0x6d2b79f5) >>> 0; let value = Math.imul(state ^ state >>> 15, 1 | state);
    value ^= value + Math.imul(value ^ value >>> 7, 61 | value); return ((value ^ value >>> 14) >>> 0) / 4294967296; };
}
class SaturatedDistance extends Error {}
class MissingTN93Composition extends Error {}
interface AlignmentPatterns {
  patterns: string[];
  multiplicities: Uint32Array;
  /** Retained columns in their original order, including every repeated site. */
  siteToPattern: Uint32Array;
  excludedColumns: number[];
  variableSites: number;
}
/** Exact column equivalence, not a sketch or a subsample of variable sites. */
function compressAlignment(taxa: AlignedTaxon[], userExcluded: Set<number>, signal?: AbortSignal): AlignmentPatterns {
  const length = taxa[0].sequence.length;
  const patterns: string[] = [], counts: number[] = [], excludedColumns: number[] = [];
  const patternIds = new Map<string, number>(), siteToPattern = new Uint32Array(length);
  let retained = 0, variableSites = 0;
  for (let column = 0; column < length; column++) {
    if (column % 1024 === 0) abort(signal);
    if (userExcluded.has(column)) { excludedColumns.push(column); continue; }
    let pattern = '', variable = false;
    const first = taxa[0].sequence[column];
    for (const taxon of taxa) {
      const base = taxon.sequence[column];
      if (!'ACGT'.includes(base)) break;
      pattern += base;
      if (base !== first) variable = true;
    }
    if (pattern.length !== taxa.length) { excludedColumns.push(column); continue; }
    if (variable) variableSites++;
    let id = patternIds.get(pattern);
    if (id === undefined) {
      id = patterns.length;
      patternIds.set(pattern, id); patterns.push(pattern); counts.push(0);
    }
    counts[id]++;
    siteToPattern[retained++] = id;
  }
  return { patterns, multiplicities: Uint32Array.from(counts), siteToPattern: siteToPattern.subarray(0, retained),
    excludedColumns, variableSites };
}
/** Homogeneous-site TN93, with the pair's empirical pooled composition.
 * All four frequencies must be positive for a nonidentical pair. An identity
 * pair has zero distance without requiring an identifiable substitution model.
 * No pseudocounts, gamma correction or fallback distance are introduced.
 */
function tn93PairDistance(taxa: AlignedTaxon[], patterns: string[], weights: Uint32Array, sites: number,
  a: number, b: number, comparisons?: TN93PairComparison[]): number {
  const counts = { A: 0, C: 0, G: 0, T: 0 };
  let purineTransitions = 0, pyrimidineTransitions = 0, transversions = 0;
  for (let i = 0; i < patterns.length; i++) {
    const count = weights[i];
    if (!count) continue;
    // Complete deletion has already restricted both states to A/C/G/T.
    const left = patterns[i][a] as keyof typeof counts, right = patterns[i][b] as keyof typeof counts;
    counts[left] += count; counts[right] += count;
    if (left === right) continue;
    if ((left === 'A' || left === 'G') && (right === 'A' || right === 'G')) purineTransitions += count;
    else if ((left === 'C' || left === 'T') && (right === 'C' || right === 'T')) pyrimidineTransitions += count;
    else transversions += count;
  }
  const frequencies = { A: counts.A / (2 * sites), C: counts.C / (2 * sites),
    G: counts.G / (2 * sites), T: counts.T / (2 * sites) };
  comparisons?.push({ taxonA: taxa[a].id, taxonB: taxa[b].id, comparedSites: sites,
    purineTransitions, pyrimidineTransitions, transversions, pooledBaseCounts: counts, pooledBaseFrequencies: frequencies });
  if (purineTransitions + pyrimidineTransitions + transversions === 0) return 0;
  if (Object.values(counts).some(count => count === 0)) {
    throw new MissingTN93Composition(`TN93 cannot estimate a nonidentical pair without all four pooled base frequencies (${taxa[a].id}, ${taxa[b].id}). No pseudocounts or substitute model are used.`);
  }
  const r = counts.A + counts.G, y = counts.C + counts.T;
  const ag = counts.A * counts.G, ct = counts.C * counts.T;
  const saturated = () => new SaturatedDistance(`TN93 is undefined when any corrected logarithm is nonpositive (${taxa[a].id}, ${taxa[b].id}; ${purineTransitions} A/G transitions, ${pyrimidineTransitions} C/T transitions, ${transversions} transversions, ${sites} sites). No finite branch estimate is available.`);
  let logR: number, logY: number, logV: number;
  if (sites <= 100000) {
    // Preserve the exact arithmetic and rounding of every previously supported
    // alignment and bootstrap. All these integer products are safely represented.
    const denominatorR = ag * r, denominatorY = ct * y, denominatorV = r * y;
    const removedR = purineTransitions * r * r + transversions * ag;
    const removedY = pyrimidineTransitions * y * y + transversions * ct;
    const removedV = 2 * sites * transversions;
    if (removedR >= denominatorR || removedY >= denominatorY || removedV >= denominatorV) throw saturated();
    const logRemaining = (removed: number, denominator: number): number => removed <= denominator / 2
      ? Math.log1p(-removed / denominator) : Math.log((denominator - removed) / denominator);
    logR = logRemaining(removedR, denominatorR); logY = logRemaining(removedY, denominatorY); logV = logRemaining(removedV, denominatorV);
  } else {
    // Counts and their pairwise products remain exact at 500,000 sites, but
    // cubic TN93 numerators can exceed 2^53. Subtract BEFORE converting to float:
    // a small positive remainder at saturation must not be rounded away.
    const R = BigInt(r), Y = BigInt(y), AG = BigInt(ag), CT = BigInt(ct), Q = BigInt(transversions);
    const denominatorR = AG * R, denominatorY = CT * Y, denominatorV = R * Y;
    const removedR = BigInt(purineTransitions) * R * R + Q * AG;
    const removedY = BigInt(pyrimidineTransitions) * Y * Y + Q * CT;
    const removedV = 2n * BigInt(sites) * Q;
    if (removedR >= denominatorR || removedY >= denominatorY || removedV >= denominatorV) throw saturated();
    const logRemaining = (removed: bigint, denominator: bigint): number => 2n * removed <= denominator
      ? Math.log1p(-Number(removed) / Number(denominator)) : Math.log(Number(denominator - removed) / Number(denominator));
    logR = logRemaining(removedR, denominatorR); logY = logRemaining(removedY, denominatorY); logV = logRemaining(removedV, denominatorV);
  }
  const gR = r / (2 * sites), gY = y / (2 * sites);
  const kR = ag / (sites * r), kY = ct / (sites * y);
  const kV = 2 * gR * gY - kR * gY - kY * gR;
  return -kR * logR - kY * logY - kV * logV;
}
function distanceMatrix(taxa: AlignedTaxon[], patterns: string[], sites: number, options: PhylogenyOptions, weights: Uint32Array,
  k80Comparisons?: K80PairComparison[], tn93Comparisons?: TN93PairComparison[]): number[][] {
  const matrix = taxa.map(() => taxa.map(() => 0));
  for (let a = 0; a < taxa.length; a++) for (let b = a + 1; b < taxa.length; b++) {
    if (options.distance === 'tn93') {
      matrix[a][b] = matrix[b][a] = tn93PairDistance(taxa, patterns, weights, sites, a, b, tn93Comparisons);
      continue;
    }
    let differences = 0, transitions = 0;
    for (let i = 0; i < patterns.length; i++) {
      const left = patterns[i][a], right = patterns[i][b];
      if (left === right) continue;
      const count = weights[i];
      differences += count;
      // A/G are purines and C/T are pyrimidines. Only retained A/C/G/T columns reach this loop.
      if (options.distance === 'k80' && (left === 'A' || left === 'G') === (right === 'A' || right === 'G')) transitions += count;
    }
    if (options.distance === 'k80') {
      const transversions = differences - transitions;
      // Integer comparisons preserve both exact saturation boundaries before division.
      if (2 * transitions + transversions >= sites || 2 * transversions >= sites) {
        throw new SaturatedDistance(`K80 is undefined when 2P + Q >= 1 or 2Q >= 1 (${taxa[a].id}, ${taxa[b].id}; ${transitions} transitions, ${transversions} transversions, ${sites} sites). No finite branch estimate is available.`);
      }
      // Kimura Eq. 10: P is the transition fraction, Q the transversion fraction.
      matrix[a][b] = matrix[b][a] = -0.5 * Math.log1p(-(2 * transitions + transversions) / sites)
        - 0.25 * Math.log1p(-2 * transversions / sites);
      k80Comparisons?.push({ taxonA: taxa[a].id, taxonB: taxa[b].id, comparedSites: sites, transitions, transversions });
      continue;
    }
    const p = differences / sites;
    if (options.distance === 'jc69' && p >= 0.75) throw new SaturatedDistance(`JC69 is undefined at divergence >= 0.75 (${taxa[a].id}, ${taxa[b].id}). No finite branch estimate is available.`);
    matrix[a][b] = matrix[b][a] = options.distance === 'jc69' ? -0.75 * Math.log1p(-4 * p / 3) : p;
  }
  return matrix;
}
function treeResidual(tree: NeighborJoiningTree, distances: number[][]): number {
  const links = adjacency(tree), n = distances.length; let sse = 0, count = 0;
  for (let leaf = 0; leaf < n; leaf++) {
    const walk = (id: number, parent: number, length: number): void => {
      if (id > leaf && id < n) { sse += (length - distances[leaf][id]) ** 2; count++; }
      for (const link of links[id]) if (link.node !== parent) walk(link.node, id, length + link.edge.length);
    };
    walk(leaf, -1, 0);
  }
  return Math.sqrt(sse / count);
}
/** Fixed strata preserve each uninterrupted observed run's contribution. The
 * circular-block sampling follows Seqboot; splitting at excluded columns and
 * fixing each run's sample length are explicit additional conditioning choices.
 */
function blockResamplingFor(length: number, excludedColumns: number[], blockSize: number,
  sourceColumns?: readonly number[]): PhylogenyBlockResampling {
  const excluded = new Set(excludedColumns);
  const runs: PhylogenyBlockResampling['runs'] = [];
  for (let column = 0; column < length; column++) {
    if (excluded.has(column)) continue;
    const original = sourceColumns?.[column] ?? column, last = runs[runs.length - 1];
    if (last && original === last.end) last.end++;
    else runs.push({ start: original, end: original + 1, blockSize });
  }
  let blocksPerReplicate = 0, truncatedBlocksPerReplicate = 0, fixedRuns = 0, fixedSites = 0;
  for (const run of runs) {
    const size = run.end - run.start;
    run.blockSize = Math.min(blockSize, size);
    blocksPerReplicate += Math.ceil(size / run.blockSize);
    if (size % run.blockSize) truncatedBlocksPerReplicate++;
    if (size === run.blockSize) { fixedRuns++; fixedSites += size; }
  }
  if (fixedRuns === runs.length) throw new Error('The block size covers every retained contiguous run, so circular resampling cannot vary site counts. Choose a smaller block size or more consecutive usable columns.');
  return { method: 'stratified-circular-block', coordinates: 'source-alignment', requestedBlockSize: blockSize,
    runs, blocksPerReplicate, truncatedBlocksPerReplicate, fixedRuns, fixedSites };
}

export function inferAlignedPhylogeny(fasta: string, supplied: Partial<PhylogenyOptions> = {}, signal?: AbortSignal): AlignedPhylogenyResult {
  return inferPhylogenyColumns(fasta, supplied, signal);
}
/** sourceColumns is produced only by the verified pangenome projection. */
function inferPhylogenyColumns(fasta: string, supplied: Partial<PhylogenyOptions>, signal?: AbortSignal,
  sourceColumns?: readonly number[]): AlignedPhylogenyResult {
  abort(signal);
  const taxa = parseAlignedDNA(fasta), options = resolvePhylogenyOptions(supplied), length = taxa[0].sequence.length;
  const userExcludedColumns = regionColumns(options.excludedRegions, length);
  const { patterns, multiplicities, siteToPattern, excludedColumns, variableSites } = compressAlignment(taxa, new Set(userExcludedColumns), signal);
  const usedSites = siteToPattern.length;
  if (!usedSites) throw new Error('No complete A/C/G/T alignment columns remain after explicit exclusions. Missing or ambiguous bases are not matches.');
  const blockResampling = options.bootstrapBlockSize
    ? blockResamplingFor(length, excludedColumns, options.bootstrapBlockSize, sourceColumns) : undefined;
  const pairs = taxa.length * (taxa.length - 1) / 2;
  // Charge column construction/hash lookup, all original-site bootstrap draws,
  // weight clearing, every pair/pattern evaluation and every NJ reduction.
  // The work cap is unchanged; only identical site evaluations are shared.
  const work = 2 * length * taxa.length
    + options.bootstrap * (usedSites + patterns.length)
    + (options.bootstrap + 1) * (patterns.length * pairs * (options.distance === 'tn93' ? 3 : 1) + taxa.length ** 3)
    + (blockResampling ? 2 * length + options.bootstrap * blockResampling.blocksPerReplicate : 0);
  if (work > PHYLOGENY_LIMITS.work) throw new Error('Requested alignment/bootstrap exceeds the computation budget; reduce taxa, sites or bootstrap count explicitly.');
  const k80Comparisons = options.distance === 'k80' ? [] as K80PairComparison[] : undefined;
  const tn93Comparisons = options.distance === 'tn93' ? [] as TN93PairComparison[] : undefined;
  let chargedWork = work;
  const chargeFit = (operations: number): void => {
    abort(signal); chargedWork += operations;
    if (chargedWork > PHYLOGENY_LIMITS.work) throw new Error('Requested branch fitting and bootstrap exceed the computation budget; reduce taxa, sites or bootstrap count explicitly.');
  };
  const ids = taxa.map(taxon => taxon.id), distances = distanceMatrix(taxa, patterns, usedSites, options, multiplicities, k80Comparisons, tn93Comparisons);
  const originalTree = neighborJoining(ids, distances);
  const fitted = options.branchLengths === 'nonnegative-least-squares' ? fitNonnegativeTreeBranches(originalTree, ids, distances, chargeFit) : null;
  const tree = fitted?.tree ?? originalTree;
  const epsilonFor = (matrix: number[][]) => Number.EPSILON * 256 * Math.max(...matrix.flat());
  const epsilon = epsilonFor(distances), splits = treeSplits(tree, epsilon), counts = new Map(splits.map(split => [JSON.stringify(split.side), 0]));
  const random = randomFor(options.seed), weights = new Uint32Array(patterns.length); let completed = 0, saturated = 0, missingComposition = 0;
  for (let replicate = 0; replicate < options.bootstrap; replicate++) {
    abort(signal);
    weights.fill(0);
    if (blockResampling) {
      let retainedStart = 0;
      for (const run of blockResampling.runs) {
        const size = run.end - run.start;
        for (let copied = 0; copied < size; copied += run.blockSize) {
          const start = Math.floor(random() * size), count = Math.min(run.blockSize, size - copied);
          for (let offset = 0; offset < count; offset++) {
            weights[siteToPattern[retainedStart + (start + offset) % size]]++;
          }
        }
        retainedStart += size;
      }
    } else {
      // Draw from the original retained columns, NOT uniformly from patterns.
      // This preserves the exact seed stream and each old bootstrap replicate.
      for (let draw = 0; draw < usedSites; draw++) weights[siteToPattern[Math.floor(random() * usedSites)]]++;
    }
    try {
      const bootDistances = distanceMatrix(taxa, patterns, usedSites, options, weights);
      const bootTree = neighborJoining(ids, bootDistances);
      const found = treeSplits(options.branchLengths === 'nonnegative-least-squares'
        ? fitNonnegativeTreeBranches(bootTree, ids, bootDistances, chargeFit).tree : bootTree, epsilonFor(bootDistances));
      for (const split of found) { const key = JSON.stringify(split.side); if (counts.has(key)) counts.set(key, counts.get(key)! + 1); }
      completed++;
    } catch (error) {
      if (error instanceof SaturatedDistance) saturated++;
      else if (error instanceof MissingTN93Composition) missingComposition++;
      else throw error;
    }
  }
  const supportAvailable = options.bootstrap > 0 && saturated === 0 && missingComposition === 0;
  if (supportAvailable) for (const split of splits) { split.bootstrapCount = counts.get(JSON.stringify(split.side))!; split.support = split.bootstrapCount / completed; }
  const negativeEdges = tree.edges.filter(edge => edge.length < -epsilon).length;
  const zeroEdges = tree.edges.filter(edge => Math.abs(edge.length) <= epsilon).length;
  const warnings = [
    'User-supplied alignment homology, sampling and provenance are not independently verified. This method does not perform sequence alignment.',
    'Neighbor joining gives an unrooted distance tree. Its serialization root is arbitrary, not an ancestor, outgroup or collection date.',
    'No molecular clock, transmission history, host range, immune escape or population-size estimate is inferred.',
    'Common complete deletion removes every column with a gap, missing value or ambiguous DNA in any taxon. Indels contribute no distance.',
    blockResampling
      ? 'Bootstrap proportions resample circular blocks within each consecutive retained source-alignment run and count positive-length unrooted bipartitions, not probabilities that a clade is true. The chosen block size is not estimated or biologically validated; block resampling does not detect or correct recombination.'
      : 'Bootstrap proportions resample retained alignment columns and count positive-length unrooted bipartitions, not probabilities that a clade is true. Linked sites and recombination can invalidate independent-site interpretation.',
    options.distance === 'jc69' ? 'JC69 assumes equal base frequencies and substitution rates; saturated distances cannot be estimated.'
      : options.distance === 'k80' ? 'K80 (Kimura two-parameter) distinguishes A↔G/C↔T transitions from transversions, with equal equilibrium base frequencies and homogeneous independent sites. Distances are conditional expected substitutions/site, not a test of model adequacy; either saturated logarithm is unavailable.'
      : options.distance === 'tn93' ? 'TN93 (Tamura–Nei) uses separate A↔G and C↔T transition classes and unequal equilibrium base frequencies estimated by pooling each pair over retained columns. Frequencies are re-estimated in each bootstrap sample. Homogeneous independent sites and a stationary reversible process are assumed; lineage composition changes and among-site rate variation are not modeled. A nonidentical pair missing any nucleotide or having a nonpositive corrected logarithm is unavailable; no pseudocounts or fallback model are used. Identical pairs return zero without identifying substitution parameters. Distances are conditional expected substitutions/site, not a test of model adequacy.'
      : 'p-distance is the observed difference fraction; multiple substitutions at a site are not corrected.',
  ];
  if (blockResampling) {
    warnings.push('Runs break at every excluded, missing, ambiguous or reference-gap column in the original source alignment. Each run keeps its observed site count. Uniform block starts wrap within that run, with only its final draw shortened; this artificial sampling boundary is not circular-genome evidence. Between-run variation and block-size uncertainty are not estimated.');
    if (blockResampling.fixedRuns) warnings.push(`${blockResampling.fixedRuns} short runs (${blockResampling.fixedSites} sites) fit entirely inside one block and retain identical site weights in every replicate. Other runs still resample.`);
  }
  if (options.excludedRegions) warnings.push('Explicit user-selected regions were excluded before distances and site resampling. This selection is a supplied hypothesis, not automatic detection or correction of recombination; selection uncertainty is not estimated.');
  if (excludedColumns.length) warnings.push(`${excludedColumns.length} columns were excluded (0-based positions are retained in the result).`);
  if (!variableSites) warnings.push('No variable usable sites: all taxa are unresolved; zero-length binary resolutions have no supported splits.');
  if (tree.tiedSteps) warnings.push('NJ encountered equal minimum criteria. Deterministic tie-breaking is not independent evidence of a resolved topology.');
  if (fitted) warnings.push(
    'Branch lengths were explicitly refitted by unweighted nonnegative least squares on the fixed NJ topology, using every observed taxon-pair distance with equal weight. Original signed NJ lengths, both residuals and a numerical KKT certificate are retained. This does not validate the distance model, search alternative topologies or estimate branch uncertainty.',
    'The same constrained branch fit is applied independently to every estimable bootstrap replicate before counting positive-length splits. A failed optimization or work budget stops inference; it is not omitted from the support denominator. Zero-length branches remain unresolved and cannot identify a root placement.',
    'Nonnegative fitting changes patristic distances and can increase residual error relative to the unconstrained signed NJ tree. Equal pair weights do not model correlated distance errors or infer their covariance. The numerical certificate establishes constrained optimization only, not evolutionary truth, statistical confidence or clock adequacy.');
  if (negativeEdges) warnings.push('Negative NJ branch lengths are preserved and reported, not clipped. This tree is not suitable for tools requiring nonnegative branch lengths.');
  if (saturated) warnings.push(`${saturated} bootstrap samples had saturated ${options.distance === 'tn93' ? 'TN93' : options.distance === 'k80' ? 'K80' : 'JC69'} distances. All split supports are withheld rather than conditioning on successful samples.`);
  if (missingComposition) warnings.push(`${missingComposition} bootstrap samples had nonidentical TN93 pairs missing at least one nucleotide. All split supports are withheld rather than conditioning on samples with estimable composition.`);
  abort(signal);
  const omitted = new Set(excludedColumns);
  return { taxa: ids, alignmentSites: length, usedSites, excludedColumns, variableSites, distances, tree, splits, newick: newickFor(tree),
    bootstrap: { requested: options.bootstrap, completed, saturated, supportAvailable,
      ...(options.distance === 'tn93' ? { missingComposition } : {}) }, negativeEdges, zeroEdges, distanceResidualRMSE: treeResidual(tree, distances), warnings,
    ...(blockResampling ? { blockResampling } : {}),
    ...(fitted ? { branchFit: { ...fitted.fit, bootstrapFits: completed } } : {}),
    ...(k80Comparisons ? { k80Comparisons } : {}),
    ...(tn93Comparisons ? { tn93Comparisons } : {}),
    ...(options.excludedRegions ? { columnSelection: { excludedRegions: options.excludedRegions, userExcludedColumns,
      retainedColumns: Array.from({ length }, (_, column) => column).filter(column => !omitted.has(column)) } } : {}) };
}
function validateSource(input: PhylogenySource): PhylogenySource {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).sort().join('|') !== 'fasta|kind|name|reference') throw new Error('Supply name, fasta, kind and reference for the alignment source.');
  boundedText(input.name, 200, 'Source name'); boundedText(input.reference, 2000, 'Source reference'); boundedText(input.fasta, PHYLOGENY_LIMITS.bytes, 'Alignment');
  if (!input.name.trim() || !input.reference.trim() || !['local', 'demo'].includes(input.kind)) throw new Error('Specify local/demo provenance and a nonempty source name and reference.');
  return { name: input.name, fasta: input.fasta, kind: input.kind, reference: input.reference };
}
export async function createAlignedPhylogenyExperiment(input: PhylogenySource, supplied: Partial<PhylogenyOptions> = {}, signal?: AbortSignal): Promise<AlignedPhylogenyExperiment> {
  return createPhylogenyExperiment(input, supplied, signal);
}
async function createPhylogenyExperiment(input: PhylogenySource, supplied: Partial<PhylogenyOptions>, signal?: AbortSignal,
  sourceColumns?: readonly number[]): Promise<AlignedPhylogenyExperiment> {
  const source = validateSource(input), options = resolvePhylogenyOptions(supplied), result = inferPhylogenyColumns(source.fasta, options, signal, sourceColumns);
  const record = await createAnalysisRecord({ method: phylogenyMethod(options),
    inputs: [{ id: 'alignment', accession: null, source: source.kind, description: 'Original aligned DNA FASTA and submitted provenance', data: analysisJson(source) }],
    parameters: analysisJson(options) as AnalysisRecord['parameters'], seed: options.seed,
    references: [{ id: '10.1093/oxfordjournals.molbev.a040454', version: '1987', description: 'Saitou and Nei: neighbor joining' },
      { id: '10.1111/j.1558-5646.1985.tb00420.x', version: '1985', description: 'Felsenstein: site bootstrap for phylogenies' },
      ...(options.branchLengths === 'nonnegative-least-squares' ? [{ id: '10.1093/sysbio/46.1.101', version: '1997',
        description: 'Felsenstein: least-squares tree-distance objective, Eq. 1. This implementation fixes NJ topology and equal pair weights, using a bounded active-set nonnegative solver with a freshly evaluated KKT certificate; it is not FITCH topology search or its weighting.' },
        { id: '10.1137/1.9781611971217', version: '1995', description: 'Lawson and Hanson: nonnegative least-squares active-set method family. This implementation solves passive normal systems on a bounded tree-path design, with independent residual checks; it is not the published NNLS implementation.' }] : []),
      ...(options.bootstrapBlockSize ? [{ id: 'https://phylipweb.github.io/phylip/doc/seqboot.html', version: '3.69',
        description: 'Seqboot circular block resampling; this implementation additionally stratifies by consecutive retained original-column runs, fixes each run length and truncates its last block. It does not claim identical Seqboot sampling or automatic block-size selection.' }] : []),
      ...(options.distance === 'k80' ? [{ id: '10.1007/BF01731581', version: '1980', description: 'Kimura: two-parameter distance, Eq. 10; transition and transversion fractions over the retained homologous sites' }] : []),
      ...(options.distance === 'tn93' ? [{ id: '10.1093/oxfordjournals.molbev.a040023', version: '1993', description: 'Tamura and Nei: homogeneous-site distance (MEGA Eq. 4.26); separate purine/pyrimidine transitions and pairwise pooled base frequencies over retained homologous sites' }] : [])],
    fields: { phylogeny: { kind: 'sequence-score', label: 'Alignment-derived unrooted distance tree and split resampling frequencies', units: 'dimensionless',
      value: analysisJson(result), coverage: { available: result.usedSites, total: result.alignmentSites, unit: 'bases' }, limitations: result.warnings } } });
  abort(signal); return { record, source, options, result };
}
/** Reconstruct the parent alignment before deriving its reference backbone.
 * Independent insertions are left-justified by the graph renderer; their columns
 * are never admitted as homologous phylogenetic observations. Remaining homology
 * is an explicit user assertion, not a consequence of a graph or good alignment.
 */
export async function createPangenomePhylogenyExperiment(input: PangenomePhylogenySource,
  supplied: Partial<PhylogenyOptions> = {}, signal?: AbortSignal): Promise<AlignedPhylogenyExperiment> {
  abort(signal);
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).sort().join('|') !== 'experiment|name|reference') throw new Error('Supply a pangenome experiment, name and explicit backbone homology provenance.');
  boundedText(input.experiment, 10 * 1024 * 1024, 'Pangenome experiment');
  // Capture every caller-owned field before the first asynchronous operation.
  const captured = { name: input.name, experiment: input.experiment, reference: input.reference };
  validateSource({ name: captured.name, reference: captured.reference, fasta: '', kind: 'local' });
  const options = resolvePhylogenyOptions(supplied);
  const { replayAlignmentPangenome } = await import('./alignment-pangenome');
  abort(signal);
  const parent = await replayAlignmentPangenome(captured.experiment.replace(/^\uFEFF/, ''));
  if (options.branchLengths === 'nonnegative-least-squares'
    && serializeAnalysisRecord(parent.record) !== serializeAnalysisRecord(JSON.parse(captured.experiment.replace(/^\uFEFF/, '')))) {
    throw new Error('Refitted phylogeny requires the complete canonical pangenome parent; unverified claims are not retained as evidence.');
  }
  abort(signal);
  const reference = parent.graph.alignment.find(row => row.id === parent.graph.options.referenceId);
  if (!reference) throw new Error('Reconstructed pangenome has no reference sequence.');
  const backboneColumns: number[] = [], excludedReferenceGapColumns: number[] = [];
  for (let column = 0; column < reference.sequence.length; column++) {
    (reference.sequence[column] === '-' ? excludedReferenceGapColumns : backboneColumns).push(column);
  }
  if (!backboneColumns.length || backboneColumns.length > PHYLOGENY_LIMITS.sites) {
    throw new Error(`Pangenome reference backbone requires 1–${PHYLOGENY_LIMITS.sites} columns; no automatic truncation is performed.`);
  }
  const fasta = parent.graph.alignment.map(row => `>${row.id}\n${backboneColumns.map(column => row.sequence[column]).join('')}`).join('\n') + '\n';
  const source = { name: captured.name, fasta, kind: parent.input.source, reference: captured.reference };
  const parentExcludedColumns = regionColumns(options.excludedRegions, reference.sequence.length), parentExcluded = new Set(parentExcludedColumns);
  const backboneExcludedColumns = backboneColumns.flatMap((column, index) => parentExcluded.has(column) ? [index] : []);
  // Requested regions name the FULL parent alignment. Project once before the
  // ordinary inference API, whose coordinates name its supplied backbone FASTA.
  const projectedOptions = resolvePhylogenyOptions({ ...options, excludedRegions: intervalsFor(backboneExcludedColumns) });
  const inferred = await createPhylogenyExperiment(source, projectedOptions, signal, options.bootstrapBlockSize ? backboneColumns : undefined);
  const excluded = new Set(inferred.result.excludedColumns);
  const pangenome: PangenomePhylogenyOrigin = {
    source: captured, parentResultId: parent.record.resultId, referenceId: reference.id,
    columnPolicy: 'reference-backbone-complete', alignmentColumns: reference.sequence.length,
    backboneColumns, excludedReferenceGapColumns,
    ...(options.excludedRegions ? { regionExclusions: { excludedRegions: options.excludedRegions,
      parentColumns: parentExcludedColumns, backboneColumns: backboneExcludedColumns } } : {}),
    retainedAlignmentColumns: backboneColumns.filter((_, column) => !excluded.has(column)),
  };
  const warnings = [
    'The original pangenome experiment was freshly replayed, including its sequence normalization, alignment settings and graph. Reconstruction does not independently establish biological homology or absence of recombination.',
    'Only reference-backbone columns enter this inference. All reference-gap columns are excluded because left-justified independent insertions do not establish mutual homology. Complete deletion then excludes gaps and ambiguity in any retained taxon.',
    'Reference choice, alignment penalties and optional orientation/circular normalization are conditional assumptions. Their uncertainty is not represented by site-bootstrap proportions.',
    ...parent.graph.diagnostics.limitations,
    ...(options.excludedRegions ? ['Requested excluded regions name zero-based, half-open columns in the full reconstructed parent alignment, before reference-backbone projection. Their parent and backbone coordinates are both retained; no recombination inference or automatic mask selection is performed.'] : []),
    ...inferred.result.warnings.slice(1),
  ];
  const result = { ...inferred.result, warnings };
  const { source: _original, ...coverage } = pangenome;
  const phylogenyField = inferred.record.fields.phylogeny;
  if (phylogenyField.kind !== 'sequence-score') throw new Error('Reference-backbone inference did not produce a phylogeny score.');
  const record = await createAnalysisRecord({ method: phylogenyMethod(options, true),
    inputs: [{ id: 'pangenome', accession: null, source: source.kind,
      description: 'Exact original sequence-pangenome experiment and user-supplied backbone homology provenance', data: analysisJson(captured) }],
    parameters: analysisJson({ ...options, columnPolicy: pangenome.columnPolicy }) as AnalysisRecord['parameters'], seed: options.seed,
    references: [...inferred.record.references, { id: 'alignment-pangenome', version: parent.record.method.version,
      description: 'Fresh parent reconstruction; reference-backbone projection excludes independent insertion columns before complete deletion.' }],
    fields: {
      phylogeny: { ...phylogenyField, value: analysisJson(result), limitations: warnings },
      pangenome: { kind: 'sequence-score', label: 'Replayed parent identity and exact zero-based alignment-column projection', units: 'base-pairs',
        value: analysisJson(coverage), coverage: { available: result.usedSites, total: reference.sequence.length, unit: 'bases' }, limitations: warnings },
    } });
  abort(signal); return { record, source, options, result, pangenome };
}
/** Verify content hashes AND recompute all outputs. Self-consistent forged output is not accepted. */
export async function replayAlignedPhylogenyExperiment(content: string, signal?: AbortSignal): Promise<AlignedPhylogenyExperiment> {
  abort(signal);
  boundedText(content, 10 * 1024 * 1024, 'Saved phylogeny');
  // Select only a supported format before hashing potentially incompatible inputs;
  // the full parser still verifies its schema, method and every content checksum.
  const version = (JSON.parse(content) as { method?: { version?: unknown } } | null)?.method?.version;
  if (typeof version !== 'string' || !['1.0.0', '2.0.0', '3.0.0', '4.0.0', '5.0.0', '6.0.0', '7.0.0', '8.0.0'].includes(version)) throw new Error('Saved aligned-phylogeny method version is incompatible.');
  const saved = await parseAnalysisRecord(content, { methodId: ALIGNED_PHYLOGENY_METHOD.id, methodVersion: version });
  const fitted = saved.method.version === '7.0.0' || saved.method.version === '8.0.0';
  const blocked = saved.method.version === '5.0.0' || saved.method.version === '6.0.0'
    || fitted && Object.hasOwn(saved.parameters, 'bootstrapBlockSize');
  const masked = saved.method.version === '3.0.0' || saved.method.version === '4.0.0'
    || (blocked || fitted) && Object.hasOwn(saved.parameters, 'excludedRegions');
  const linked = saved.method.version === '2.0.0' || saved.method.version === '4.0.0' || saved.method.version === '6.0.0' || saved.method.version === '8.0.0';
  const explicitOptions = ['bootstrap', 'deletion', 'distance', 'seed', ...(masked ? ['excludedRegions'] : []), ...(blocked ? ['bootstrapBlockSize'] : []), ...(fitted ? ['branchLengths'] : [])];
  if (fitted && saved.parameters.branchLengths !== 'nonnegative-least-squares') throw new Error('Refitted phylogeny replay requires the explicit nonnegative least-squares estimator.');
  abort(signal);
  if (linked) {
    if (saved.inputs.length !== 1 || saved.inputs[0].id !== 'pangenome'
      || Object.keys(saved.parameters).sort().join('|') !== [...explicitOptions, 'columnPolicy'].sort().join('|')
      || saved.parameters.columnPolicy !== 'reference-backbone-complete') throw new Error('Pangenome phylogeny replay requires the full parent and explicit reference-backbone policy.');
    const { columnPolicy: _policy, ...options } = saved.parameters;
    const fresh = await createPangenomePhylogenyExperiment(saved.inputs[0].data as unknown as PangenomePhylogenySource,
      options as unknown as PhylogenyOptions, signal);
    if (fresh.record.cacheKey !== saved.cacheKey || fresh.record.resultId !== saved.resultId
      || fitted && serializeAnalysisRecord(fresh.record) !== serializeAnalysisRecord(saved)) throw new Error('Recomputed pangenome alignment, projection or phylogeny differs from the saved experiment.');
    return fresh;
  }
  if (saved.inputs.length !== 1 || saved.inputs[0].id !== 'alignment' || Object.keys(saved.parameters).sort().join('|') !== explicitOptions.sort().join('|')) throw new Error('Experiment requires one original alignment and all explicit options.');
  const experiment = await createAlignedPhylogenyExperiment(saved.inputs[0].data as unknown as PhylogenySource, saved.parameters as unknown as PhylogenyOptions, signal);
  if (experiment.record.cacheKey !== saved.cacheKey || experiment.record.resultId !== saved.resultId
    || fitted && serializeAnalysisRecord(experiment.record) !== serializeAnalysisRecord(saved)) throw new Error('Recomputed phylogeny differs from the saved experiment.');
  return experiment;
}
