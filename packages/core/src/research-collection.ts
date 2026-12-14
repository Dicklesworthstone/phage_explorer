import { WORKFLOW_RESULTS_LIMITS } from './workflow-results';

/** Routing and display names share one registry. A method match only chooses a
 * panel; its importer establishes parsing/integrity before inspection, and an
 * explicit replay establishes numerical verification.
 */
export const RESEARCH_SNAPSHOT_TYPES = {
  experiment: { title: 'standalone experiments', format: 'phage-explorer-analysis', methods: [] },
  genomes: { title: 'local genome workspaces', format: 'phage-explorer-local-genomes', methods: [] },
  'command-plan': { title: 'editable command plans', format: 'phage-explorer-command-plan', methods: [] },
  workflow: { title: 'command workflows', format: 'phage-explorer-commands', methods: [] },
  'workflow-results': { title: 'complete workflow results', format: 'phage-explorer-workflow-results', methods: [] },
  views: { title: 'named explorer views', format: 'phage-explorer-saved-views', methods: [] },
  'codon-reference': { title: 'reference experiments', format: 'phage-explorer-analysis', methods: ['reference-codon-adaptation', 'reference-codon-pair-adaptation'] },
  'trna-reference': { title: 'tRNA reference experiments', format: 'phage-explorer-analysis', methods: ['reference-trna-adaptation'] },
  'codon-selection': { title: 'aligned CDS dN/dS experiments', format: 'phage-explorer-analysis', methods: ['aligned-codon-dnds'] },
  'genome-cds': { title: 'CDS and protein exports', format: 'phage-explorer-analysis', methods: ['genome-annotated-cds-export'] },
  'protein-structure': { title: 'mapped protein experiments', format: 'phage-explorer-analysis', methods: ['mapped-protein-reference-evidence'] },
  'protein-alignment': { title: 'protein alignment experiments', format: 'phage-explorer-analysis', methods: ['supplied-protein-alignment-diversity'] },
  'protein-coordinates': { title: 'local protein geometry experiments', format: 'phage-explorer-analysis', methods: ['supplied-mmcif-protein-geometry'] },
  'protein-superposition': { title: 'protein structure comparisons', format: 'phage-explorer-analysis', methods: ['supplied-protein-rigid-superposition'] },
  pangenome: { title: 'pangenome experiments', format: 'phage-explorer-analysis', methods: ['alignment-pangenome'] },
  synteny: { title: 'synteny experiments', format: 'phage-explorer-analysis', methods: ['annotation-order-synteny'] },
  compatibility: { title: 'aligned-site compatibility experiments', format: 'phage-explorer-analysis', methods: ['aligned-dna-site-compatibility'] },
  'alignment-diversity': { title: 'aligned population diversity experiments', format: 'phage-explorer-analysis', methods: ['aligned-dna-cohort-diversity'] },
  'population-differentiation': { title: 'two-population differentiation experiments', format: 'phage-explorer-analysis', methods: ['aligned-dna-population-differentiation'] },
  'region-comparison': { title: 'genomic region comparisons', format: 'phage-explorer-analysis', methods: ['genome-region-comparison'] },
  comparison: { title: 'genome comparison experiments', format: 'phage-explorer-analysis', methods: ['genome-comparison'] },
  'signature-pca': { title: 'genomic signature PCA experiments', format: 'phage-explorer-analysis', methods: ['sequence-genomic-signature-pca'] },
  phylogeny: { title: 'phylogeny experiments', format: 'phage-explorer-analysis', methods: ['aligned-dna-neighbor-joining', 'explicit-outgroup-rooted-nj'] },
  temporal: { title: 'temporal diagnostic experiments', format: 'phage-explorer-analysis', methods: ['fixed-root-temporal-signal', 'rooted-nj-temporal-signal'] },
  'strict-clock': { title: 'strict-clock experiments', format: 'phage-explorer-analysis', methods: ['fixed-root-strict-clock-dating', 'rooted-nj-strict-clock-dating'] },
  skyline: { title: 'conditional skyline experiments', format: 'phage-explorer-analysis', methods: ['conditional-coalescent-skyline'] },
  ancestral: { title: 'ancestral experiments', format: 'phage-explorer-analysis', methods: ['ancestral-jc69', 'ancestral-reversible-dna', 'rooted-nj-ancestral', 'jc69-fixed-topology-branch-fit', 'jc69-fitted-ancestral'] },
  abundance: { title: 'abundance experiments', format: 'phage-explorer-analysis', methods: ['abundance-clr-nmf', 'abundance-community-permanova'] },
  environmental: { title: 'environmental experiments', format: 'phage-explorer-analysis', methods: ['local-environmental-evidence'] },
  epistasis: { title: 'measured epistasis experiments', format: 'phage-explorer-analysis', methods: ['measured-epistasis-assay'] },
  growth: { title: 'mechanistic growth experiments', format: 'phage-explorer-analysis', methods: ['mechanistic-growth-fit', 'mechanistic-growth-profile', 'joint-mechanistic-growth-fit', 'joint-mechanistic-growth-profile'] },
  'plaque-growth': { title: 'plaque-count growth experiments', format: 'phage-explorer-analysis', methods: ['plaque-count-growth'] },
  'pfu-growth': { title: 'corrected PFU growth experiments', format: 'phage-explorer-analysis', methods: ['extracellular-pfu-growth'] },
  inactivation: { title: 'measured inactivation experiments', format: 'phage-explorer-analysis', methods: ['plaque-count-inactivation'] },
  adsorption: { title: 'controlled adsorption experiments', format: 'phage-explorer-analysis', methods: ['controlled-adsorption'] },
  'host-metabolism': { title: 'host-model experiments', format: 'phage-explorer-analysis', methods: ['sourced-host-flux', 'host-gene-knockout', 'host-gene-interactions', 'host-annotation-flux'] },
  binding: { title: 'measured equilibrium-binding experiments', format: 'phage-explorer-analysis', methods: ['equilibrium-binding'] },
  attachment: { title: 'attachment experiments', format: 'phage-explorer-analysis', methods: ['attachment-reconstruction', 'prophage-excision-reconstruction'] },
  rna: { title: 'RNA interval experiments', format: 'phage-explorer-analysis', methods: ['rna-maximum-pairing'] },
  spacer: { title: 'spacer evidence experiments', format: 'phage-explorer-analysis', methods: ['sourced-spacer-dna-search'] },
  mosaic: { title: 'mosaic reference experiments', format: 'phage-explorer-analysis', methods: ['canonical-kmer-mosaic'] },
} as const;
export type ResearchSnapshotKind = keyof typeof RESEARCH_SNAPSHOT_TYPES;
export interface ResearchSnapshotInfo {
  id: string;
  version: 1;
  kind: ResearchSnapshotKind;
  name: string;
  createdAt: number;
  bytes: number;
  sha256: string;
}
export interface ResearchSnapshot extends ResearchSnapshotInfo { content: string }
export const RESEARCH_STORAGE_LIMITS = { snapshotBytes: 10 * 1024 * 1024, totalBytes: 64 * 1024 * 1024, snapshots: 64 } as const;
/** Complete archives may contain several bounded analyses. Other snapshot kinds
 * retain their existing limit; all kinds still share the same aggregate quota. */
export function researchSnapshotByteLimit(kind: ResearchSnapshotKind): number {
  return kind === 'workflow-results' ? WORKFLOW_RESULTS_LIMITS.bytes : RESEARCH_STORAGE_LIMITS.snapshotBytes;
}

export const RESEARCH_COLLECTION_FORMAT = 'phage-explorer-research-collection' as const;
/** JSON escaping can double the 64 MiB of original saved text, plus metadata. */
export const RESEARCH_COLLECTION_MAX_BYTES = 129 * 1024 * 1024;
export interface ResearchCollection {
  format: typeof RESEARCH_COLLECTION_FORMAT;
  version: 1;
  snapshots: ResearchSnapshot[];
  manifestSha256: string;
}
const kinds = Object.keys(RESEARCH_SNAPSHOT_TYPES) as ResearchSnapshotKind[];
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
function cancelled(): DOMException { return new DOMException('Local research operation cancelled.', 'AbortError'); }
function check(signal?: AbortSignal): void { if (signal?.aborted) throw cancelled(); }
export function validateSnapshotId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid saved research identifier.');
}
export function researchSnapshotName(value: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 120 || /[\u0000-\u001f\u007f-\u009f]/.test(value)) {
    throw new Error('Use a snapshot name of 1–120 characters without control characters.');
  }
  return value.trim();
}
/** This is format routing, NOT genomic/method verification. Opening uses the original importer. */
export function validateResearchSnapshotContent(kind: ResearchSnapshotKind, content: string): number {
  if (!kinds.includes(kind) || typeof content !== 'string') throw new Error('Unsupported snapshot kind or invalid snapshot content.');
  const limit = researchSnapshotByteLimit(kind);
  if (content.length > limit) throw new Error(`Snapshot exceeds ${limit / (1024 * 1024)} MiB. Export a smaller experiment.`);
  const bytes = new TextEncoder().encode(content).length;
  if (bytes > limit) throw new Error(`Snapshot exceeds ${limit / (1024 * 1024)} MiB. Export a smaller experiment.`);
  const value: unknown = JSON.parse(kind === 'experiment' ? content.replace(/^\uFEFF/, '') : content);
  if (!object(value) || value.version !== 1) throw new Error('Unsupported saved research format/version.');
  const definition = RESEARCH_SNAPSHOT_TYPES[kind];
  const methods: readonly string[] = definition.methods;
  const matches = value.format === definition.format && (!methods.length
    || object(value.method) && typeof value.method.id === 'string' && methods.includes(value.method.id));
  if (!matches) throw new Error('Snapshot content does not match this research panel.');
  return bytes;
}

export function snapshotMetadata(value: unknown): ResearchSnapshotInfo {
  if (!object(value)) throw new Error('Saved research metadata is damaged. Use the saved library recovery controls to inspect this record.');
  validateSnapshotId(value.id);
  if (value.version !== 1 || !kinds.includes(value.kind as ResearchSnapshotKind) || typeof value.name !== 'string'
      || researchSnapshotName(value.name) !== value.name || !Number.isSafeInteger(value.createdAt) || Number(value.createdAt) < 0
      || !Number.isSafeInteger(value.bytes) || Number(value.bytes) < 1 || Number(value.bytes) > researchSnapshotByteLimit(value.kind as ResearchSnapshotKind)
      || typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256)) throw new Error('Saved research metadata is invalid.');
  return { id: value.id, version: 1, kind: value.kind as ResearchSnapshotKind, name: value.name,
    createdAt: Number(value.createdAt), bytes: Number(value.bytes), sha256: value.sha256 };
}
export async function snapshotDigest(kind: ResearchSnapshotKind, content: string): Promise<string> {
  // Bind the routing kind as well as every byte of the existing export format.
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${kind}\n${content}`));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}


function exactKeys(value: Record<string, unknown>, expected: readonly string[], description: string): void {
  const actual = Object.keys(value);
  if (actual.length !== expected.length || actual.some(key => !expected.includes(key))) {
    throw new Error(description + ' has unsupported or missing fields. Nothing was imported.');
  }
}
function collectionManifest(snapshots: readonly ResearchSnapshotInfo[]): string {
  return JSON.stringify({ format: RESEARCH_COLLECTION_FORMAT, version: 1,
    snapshots: snapshots.map(snapshot => snapshotMetadata(snapshot)) });
}
async function textDigest(content: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}
/** Checks the original export text and routing only; it does not rerun a scientific method. */
export async function checkCollectionSnapshots(snapshots: readonly ResearchSnapshot[], signal?: AbortSignal): Promise<void> {
  if (snapshots.length > RESEARCH_STORAGE_LIMITS.snapshots) throw new Error('A research collection exceeds the 64 snapshot limit.');
  const ids = new Set<string>();
  let bytes = 0;
  // Check all declared limits before allocating or hashing any large body.
  for (const snapshot of snapshots) {
    check(signal);
    const info = snapshotMetadata(snapshot);
    if (ids.has(info.id)) throw new Error('The research collection repeats a saved snapshot identifier.');
    ids.add(info.id);
    bytes += info.bytes;
    if (bytes > RESEARCH_STORAGE_LIMITS.totalBytes) throw new Error('A research collection exceeds the 64 MiB saved-content limit.');
    if (typeof snapshot.content !== 'string' || snapshot.content.length > researchSnapshotByteLimit(info.kind)) {
      throw new Error(`A research collection snapshot exceeds ${researchSnapshotByteLimit(info.kind) / (1024 * 1024)} MiB or has invalid contents.`);
    }
  }
  // Sequential hashes bound temporary buffers to one snapshot instead of the whole library.
  for (const snapshot of snapshots) {
    check(signal);
    const actualBytes = validateResearchSnapshotContent(snapshot.kind, snapshot.content);
    if (actualBytes !== snapshot.bytes || await snapshotDigest(snapshot.kind, snapshot.content) !== snapshot.sha256) {
      throw new Error('Research collection snapshot checksum or byte count mismatch. Nothing was imported.');
    }
    check(signal);
  }
}
/** Verify every entry before exposing an import preview. Hashes establish byte integrity,
 * not source authenticity or the correctness of saved scientific results.
 */
export async function parseResearchCollection(content: string, signal?: AbortSignal): Promise<ResearchCollection> {
  check(signal);
  if (typeof content !== 'string' || content.length > RESEARCH_COLLECTION_MAX_BYTES
      || new TextEncoder().encode(content).length > RESEARCH_COLLECTION_MAX_BYTES) {
    throw new Error('Research collection JSON exceeds the 129 MiB import limit.');
  }
  const value: unknown = JSON.parse(content.replace(/^\uFEFF/, ''));
  if (!object(value)) throw new Error('Invalid saved research collection.');
  exactKeys(value, ['format', 'version', 'snapshots', 'manifestSha256'], 'The research collection');
  if (value.format !== RESEARCH_COLLECTION_FORMAT || value.version !== 1 || !Array.isArray(value.snapshots)
      || typeof value.manifestSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.manifestSha256)) {
    throw new Error('Unsupported research collection format/version or invalid manifest checksum.');
  }
  if (value.snapshots.length > RESEARCH_STORAGE_LIMITS.snapshots) throw new Error('A research collection exceeds the 64 snapshot limit.');
  const snapshots = value.snapshots.map((entry: unknown): ResearchSnapshot => {
    if (!object(entry)) throw new Error('Invalid research collection snapshot.');
    exactKeys(entry, ['id', 'version', 'kind', 'name', 'createdAt', 'bytes', 'sha256', 'content'], 'A collection snapshot');
    const info = snapshotMetadata(entry);
    if (typeof entry.content !== 'string') throw new Error('A collection snapshot has invalid contents.');
    return { ...info, content: entry.content };
  });
  await checkCollectionSnapshots(snapshots, signal);
  if (await textDigest(collectionManifest(snapshots)) !== value.manifestSha256) {
    throw new Error('Research collection manifest checksum mismatch. Nothing was imported.');
  }
  check(signal);
  return { format: RESEARCH_COLLECTION_FORMAT, version: 1, snapshots, manifestSha256: value.manifestSha256 };
}
export function compareSnapshotIds(a: ResearchSnapshotInfo, b: ResearchSnapshotInfo): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
/** Capture immutable metadata and the exact original content for a new snapshot. */
export async function createResearchSnapshot(kind: ResearchSnapshotKind, name: string, content: string): Promise<ResearchSnapshot> {
  const cleanName = researchSnapshotName(name);
  const bytes = validateResearchSnapshotContent(kind, content);
  const sha256 = await snapshotDigest(kind, content);
  return { id: crypto.randomUUID(), version: 1, kind, name: cleanName, createdAt: Date.now(), bytes, sha256, content };
}

export async function serializeResearchCollection(entries: readonly ResearchSnapshot[], signal?: AbortSignal): Promise<string> {
  if (entries.length > RESEARCH_STORAGE_LIMITS.snapshots) throw new Error('A research collection exceeds the 64 snapshot limit.');
  const snapshots = entries.map(entry => ({ ...snapshotMetadata(entry), content: entry.content })).sort(compareSnapshotIds);
  await checkCollectionSnapshots(snapshots, signal);
  const manifestSha256 = await textDigest(collectionManifest(snapshots));
  check(signal);
  const content = JSON.stringify({ format: RESEARCH_COLLECTION_FORMAT, version: 1, snapshots, manifestSha256 });
  if (new TextEncoder().encode(content).length > RESEARCH_COLLECTION_MAX_BYTES) {
    throw new Error('Research collection JSON exceeds 129 MiB. No snapshots were omitted.');
  }
  return content;
}
