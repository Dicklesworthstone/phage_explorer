/** Sequence-backed genomic signatures and a reproducible, bounded PCA fit.
 * The versioned producer always uses the shared TypeScript Jacobi solver. A
 * worker may terminate synchronous work; signal checks also protect async hashes.
 */
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord,
  type AnalysisRecord } from '../analysis-result';
import { computeKmerVectorsBatch, indexToKmer, type KmerVector } from './kmer-frequencies';
import { computeMatrixPCA, computeSignatureNeighborhood,
  type PCAResult, type PCAProjection, type SignatureNeighborhood, type SignatureSource } from './pca';

export const GENOMIC_SIGNATURE_METHOD = { id: 'sequence-genomic-signature-pca', version: '1',
  implementation: 'exact local/catalog DNA; normalized Float32 k-mer frequencies; deterministic TypeScript Float64 Jacobi PCA; full-frequency Euclidean neighbors' } as const;
export const GENOMIC_SIGNATURE_LIMITS = { genomes: 256, inputBytes: 4 * 1024 * 1024,
  recordBytes: 10 * 1024 * 1024, matrixElements: 8_000_000, neighborOperations: 100_000_000,
  labelCharacters: 10000, maxK: 6 } as const;

export interface GenomicSignatureSource {
  id: number; name: string; accession: string | null; source: 'catalog' | 'local'; sequence: string;
  host?: string | null; family?: string | null; localContentId?: string | null;
}
export interface ResolvedGenomicSignatureSource extends GenomicSignatureSource {
  host: string | null; family: string | null; localContentId: string | null;
}
export interface GenomicSignatureOptions {
  k: number; includeReverseComplement: boolean; numComponents: number; maxIterations: number; tolerance: number;
}
export interface GenomicSignatureExperiment {
  sources: ResolvedGenomicSignatureSource[];
  options: GenomicSignatureOptions;
  /** Includes zero vectors for excluded genomes, so absence remains inspectable. */
  vectors: KmerVector[];
  sourceIdentities: SignatureSource[];
  /** Only genomes with counted k-mers enter the fit. Three are required. */
  result: PCAResult | null;
  neighborhoods: SignatureNeighborhood[];
  excludedPhageIds: number[];
  unavailableReason: string | null;
  record: AnalysisRecord;
}

const BACKEND = 'typescript-jacobi-f64';
const LIMITATIONS = [
  'Normalized resolved A/C/G/T k-mer frequencies describe sequence composition, not function, ancestry, evolutionary distance or biological similarity.',
  'Ambiguous bases break counted k-mer windows. Genomes with no counted windows remain in the inputs and exports but do not enter the PCA fit or neighbor rankings.',
  'Reverse-complement inclusion counts both orientations, including palindromic windows twice, then normalizes the complete count vector. Linear ends are not joined.',
  'PCA centers features without scaling and uses sample covariance with denominator n-1. The TypeScript Float64 Jacobi solver has explicit convergence/work limits; published means and axes use Float32, with projections accumulated in double precision.',
  'Input rows are sorted by numeric genome ID before fitting. Axis signs and ties follow the shared solver; repeated eigenvalues do not imply a unique biological axis.',
  'Neighbors are ranked by Euclidean distance in the complete normalized frequency space. PC1/PC2 distances and plotted proximity are descriptive projections.',
  'Exact embedded sequences, metadata and resolved parameters support numerical replay. Content checksums do not establish the accuracy of user-supplied source labels or scientific conclusions.',
];
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object'
  && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function keys(value: Record<string, unknown>, allowed: string[], required: string[], label: string): void {
  if (Object.keys(value).some(key => !allowed.includes(key)) || required.some(key => !Object.hasOwn(value, key))) {
    throw new Error(label + ' has missing or unsupported fields.');
  }
}
function cancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Genomic signature analysis cancelled.', 'AbortError');
}
function bounded(content: string, maximum: number, label: string): void {
  if (content.length > maximum || new TextEncoder().encode(content).length > maximum) {
    throw new Error(label + ' exceeds the ' + maximum + '-byte limit.');
  }
}
function label(value: unknown, name: string, nullable = false): string | null {
  if (nullable && (value === null || value === undefined)) return null;
  if (typeof value !== 'string' || !value.trim() || value.length > GENOMIC_SIGNATURE_LIMITS.labelCharacters) {
    throw new Error(name + ' must be nonempty text of at most 10000 characters.');
  }
  return value;
}

/** Snapshot before the first await. Numeric IDs identify rows within this
 * experiment; accession collisions and equal sequences remain distinct rows.
 */
export function validateGenomicSignatureSources(value: unknown): ResolvedGenomicSignatureSource[] {
  if (!Array.isArray(value) || value.length < 3 || value.length > GENOMIC_SIGNATURE_LIMITS.genomes) {
    throw new Error('Genomic signature experiments require 3–256 distinct genome rows.');
  }
  const ids = new Set<number>();
  let sequenceBytes = 0;
  const sources = value.map((row): ResolvedGenomicSignatureSource => {
    if (!object(row)) throw new Error('Genomic signature sources must be plain objects.');
    keys(row, ['id', 'name', 'accession', 'source', 'sequence', 'host', 'family', 'localContentId'],
      ['id', 'name', 'accession', 'source', 'sequence'], 'Genomic signature source');
    if (!Number.isSafeInteger(row.id) || ids.has(Number(row.id))) throw new Error('Genomic signature sources require unique safe integer IDs.');
    ids.add(Number(row.id));
    if (row.source !== 'catalog' && row.source !== 'local') throw new Error('Choose an explicit local or catalog sequence source.');
    if (typeof row.sequence !== 'string' || !row.sequence.length) throw new Error('Each source requires its exact nonempty DNA sequence.');
    sequenceBytes += row.sequence.length;
    if (sequenceBytes > GENOMIC_SIGNATURE_LIMITS.inputBytes) throw new Error('Exact genomic signature sequences exceed the 4 MiB input limit.');
    if (!/^[ACGTRYSWKMBDHVN]+$/i.test(row.sequence)) throw new Error('Genomic signatures require ungapped IUPAC DNA. RNA, whitespace and unsupported symbols are not replaced or omitted.');
    const localContentId = row.localContentId ?? null;
    if (localContentId !== null && (row.source !== 'local' || typeof localContentId !== 'string' || !/^[a-f0-9]{64}$/.test(localContentId))) {
      throw new Error('A local content ID must be a 64-character SHA-256 identity on a local source.');
    }
    return { id: Number(row.id), name: label(row.name, 'Genome name')!, accession: label(row.accession, 'Accession', true),
      source: row.source, sequence: row.sequence, host: label(row.host, 'Host', true), family: label(row.family, 'Family', true), localContentId };
  }).sort((a, b) => a.id - b.id);
  bounded(JSON.stringify(sources), GENOMIC_SIGNATURE_LIMITS.inputBytes, 'Exact genomic signature inputs and metadata');
  return sources;
}

export function resolveGenomicSignatureOptions(value: unknown = {}): GenomicSignatureOptions {
  if (!object(value)) throw new Error('Genomic signature options must be a plain object.');
  keys(value, ['k', 'includeReverseComplement', 'numComponents', 'maxIterations', 'tolerance'], [], 'Genomic signature options');
  const options = { k: 4, includeReverseComplement: true, numComponents: 3, maxIterations: 100, tolerance: 1e-8, ...value };
  if (!Number.isSafeInteger(options.k) || Number(options.k) < 1 || Number(options.k) > GENOMIC_SIGNATURE_LIMITS.maxK) {
    throw new Error('Portable genomic signature PCA supports k from 1 through 6.');
  }
  if (typeof options.includeReverseComplement !== 'boolean') throw new Error('Choose whether to include reverse complements explicitly.');
  if (!Number.isSafeInteger(options.numComponents) || Number(options.numComponents) < 1 || Number(options.numComponents) > 3) {
    throw new Error('Choose 1–3 principal components.');
  }
  if (!Number.isSafeInteger(options.maxIterations) || Number(options.maxIterations) < 1 || Number(options.maxIterations) > 1000
    || typeof options.tolerance !== 'number' || !Number.isFinite(options.tolerance) || options.tolerance <= 0 || options.tolerance >= 1) {
    throw new Error('PCA requires 1–1000 eigensolver sweeps and a finite relative tolerance strictly between zero and one.');
  }
  return { k: Number(options.k), includeReverseComplement: options.includeReverseComplement,
    numComponents: Number(options.numComponents), maxIterations: Number(options.maxIterations), tolerance: options.tolerance };
}

/** The published Float32 basis has the same numerical representation as the
 * established PCA renderer. Do not call performPCA here: its optional native
 * backend is deliberately not part of this method version's replay contract.
 */
function fit(vectors: KmerVector[], options: GenomicSignatureOptions): PCAResult {
  const decomposition = computeMatrixPCA(vectors.map(vector => vector.frequencies), options);
  const mean = new Float32Array(decomposition.mean), loadings = decomposition.loadings.map(axis => new Float32Array(axis));
  const { eigenvalues, totalVariance } = decomposition;
  const varianceExplained = eigenvalues.map(value => totalVariance > 0 ? value / totalVariance : 0);
  let cumulative = 0;
  const cumulativeVariance = varianceExplained.map(value => cumulative += value);
  const project = (frequencies: Float32Array, axis: Float32Array): number => {
    let result = 0;
    for (let i = 0; i < frequencies.length; i++) result += (frequencies[i] - mean[i]) * axis[i];
    return result;
  };
  const projections = vectors.map((vector): PCAProjection => ({ phageId: vector.phageId, name: vector.name,
    pc1: project(vector.frequencies, loadings[0]), pc2: loadings.length > 1 ? project(vector.frequencies, loadings[1]) : 0,
    ...(loadings.length > 2 ? { pc3: project(vector.frequencies, loadings[2]) } : {}),
    gcContent: vector.gcContent, genomeLength: vector.genomeLength }));
  return { projections, eigenvalues, varianceExplained, cumulativeVariance, loadings, mean, totalVariance };
}
async function sequenceDigest(sequence: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sequence));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function createGenomicSignatureExperiment(rawSources: unknown, rawOptions: unknown = {}, signal?: AbortSignal): Promise<GenomicSignatureExperiment> {
  cancelled(signal);
  const sources = validateGenomicSignatureSources(rawSources), options = resolveGenomicSignatureOptions(rawOptions);
  const dimensions = 4 ** options.k;
  if (sources.length * dimensions > GENOMIC_SIGNATURE_LIMITS.matrixElements
    || sources.length * (sources.length - 1) * dimensions > GENOMIC_SIGNATURE_LIMITS.neighborOperations) {
    throw new Error('Genomic signature matrix or complete-neighbor work limit exceeded. Choose fewer genomes or a smaller k; no genomes or neighbors are sampled.');
  }
  const vectors: KmerVector[] = [], sourceIdentities: SignatureSource[] = [];
  for (const source of sources) {
    cancelled(signal);
    vectors.push(...computeKmerVectorsBatch([source], { k: options.k, normalize: true, includeReverseComplement: options.includeReverseComplement }));
    const sequenceSha256 = await sequenceDigest(source.sequence);
    cancelled(signal);
    sourceIdentities.push({ phageId: source.id, accession: source.accession, source: source.source, sequenceSha256 });
  }
  const eligible = vectors.filter(vector => vector.frequencies.some(value => value > 0));
  const excludedPhageIds = vectors.filter(vector => !vector.frequencies.some(value => value > 0)).map(vector => vector.phageId);
  const unavailableReason = eligible.length < 3 ? 'PCA requires at least three genomes with counted k-mers; ' + eligible.length + ' of ' + vectors.length + ' inputs are usable.' : null;
  const result = unavailableReason ? null : fit(eligible, options);
  cancelled(signal);
  const neighborhoods = vectors.map(vector => {
    cancelled(signal);
    return computeSignatureNeighborhood(vectors, vector.phageId, result?.projections ?? []);
  });
  const coverage = { available: eligible.length, total: sources.length, unit: 'records' as const };
  const record = await createAnalysisRecord({ method: GENOMIC_SIGNATURE_METHOD,
    inputs: sources.map(source => ({ id: String(source.id), accession: source.accession, source: source.source,
      description: 'Exact submitted ungapped IUPAC DNA, source metadata and local content identity when supplied.', data: analysisJson(source) })),
    parameters: { options: analysisJson(options), backend: BACKEND, normalize: true,
      covariance: 'centered-sample-n-minus-one', featureScaling: 'none', rowOrder: 'ascending-genome-id',
      missingKmers: 'exclude-empty-from-fit-and-neighbors', rankingSpace: 'full-kmer-frequencies', metric: 'euclidean' },
    seed: null, references: [], fields: {
      sourceIdentities: { kind: 'sequence-score', label: 'Exact source sequence SHA-256 identities', units: 'records',
        value: analysisJson(sourceIdentities), coverage, limitations: LIMITATIONS },
      frequencies: { kind: 'sequence-score', label: 'Complete normalized k-mer frequency vectors', units: 'fraction',
        value: analysisJson(vectors.map(vector => ({ ...vector, frequencies: Array.from(vector.frequencies) }))), coverage, limitations: LIMITATIONS },
      pca: result ? { kind: 'sequence-score', label: 'Sequence-derived PCA decomposition and projections', units: 'dimensionless',
        value: analysisJson({ ...result, mean: Array.from(result.mean), loadings: result.loadings.map(axis => Array.from(axis)) }), coverage, limitations: LIMITATIONS }
        : { kind: 'unavailable', label: 'Sequence-derived PCA decomposition and projections', value: null, units: null,
          missingInputs: [unavailableReason!], coverage, limitations: LIMITATIONS },
      neighborhoods: { kind: 'sequence-score', label: 'All full-frequency neighbor rankings and projected distances', units: 'dimensionless',
        value: analysisJson(neighborhoods), coverage, limitations: LIMITATIONS },
      exclusions: { kind: 'sequence-score', label: 'Genomes with no counted k-mers excluded from fit and neighbors', units: 'records',
        value: analysisJson(excludedPhageIds), coverage, limitations: LIMITATIONS },
    } });
  cancelled(signal);
  return { sources, options, vectors, sourceIdentities, result, neighborhoods, excludedPhageIds, unavailableReason, record };
}

/** Outer hashes establish integrity, then the complete original computation
 * establishes correspondence. Saved numeric values are never producer inputs.
 */
export async function replayGenomicSignatureExperiment(content: string, signal?: AbortSignal): Promise<GenomicSignatureExperiment> {
  cancelled(signal);
  if (typeof content !== 'string') throw new Error('A genomic signature experiment must be JSON text.');
  bounded(content, GENOMIC_SIGNATURE_LIMITS.recordBytes, 'Genomic signature record');
  const saved = await parseAnalysisRecord(content.replace(/^\uFEFF/, ''), { methodId: GENOMIC_SIGNATURE_METHOD.id, methodVersion: GENOMIC_SIGNATURE_METHOD.version });
  cancelled(signal);
  const fresh = await createGenomicSignatureExperiment(saved.inputs.map(input => input.data), saved.parameters.options, signal);
  cancelled(signal);
  if (serializeAnalysisRecord(fresh.record) !== serializeAnalysisRecord(saved)) {
    throw new Error('Recomputed genomic signature sources, frequencies, PCA decomposition, projections, neighbors or complete evidence differ from the saved experiment.');
  }
  return fresh;
}

const cell = (value: string | number | null | undefined): string => {
  if (value === null || value === undefined) return '';
  const text = String(value).replaceAll('\\', '\\\\').replaceAll('\t', '\\t').replaceAll('\r', '\\r').replaceAll('\n', '\\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
  return typeof value === 'string' && /^[\s]*[=+@-]/.test(text) ? "'" + text : text;
};

/** One row per supplied genome, followed by every ranked directed neighbor.
 * Mean/loadings/frequencies are available in JSON and the separate matrix TSV.
 */
export function exportGenomicSignatureTsv(experiment: GenomicSignatureExperiment): string {
  const sources = new Map(experiment.sources.map(source => [source.id, source]));
  const identities = new Map(experiment.sourceIdentities.map(source => [source.phageId, source]));
  const vectors = new Map(experiment.vectors.map(vector => [vector.phageId, vector]));
  const projections = new Map(experiment.result?.projections.map(projection => [projection.phageId, projection]) ?? []);
  const lines = ['# ' + GENOMIC_SIGNATURE_METHOD.id + ' v' + GENOMIC_SIGNATURE_METHOD.version + '; result=' + experiment.record.resultId,
    '# parameters=' + JSON.stringify(experiment.record.parameters),
    '# eigenvalues=' + JSON.stringify(experiment.result?.eigenvalues ?? null) + '; totalVariance=' + (experiment.result?.totalVariance ?? 'unavailable'),
    '# varianceExplained=' + JSON.stringify(experiment.result?.varianceExplained ?? null) + '; cumulativeVariance=' + JSON.stringify(experiment.result?.cumulativeVariance ?? null),
    'row_type\tgenome_id\tname\taccession\tsource\tsequence_sha256\tgenome_length\tgc_fraction\tpc1\tpc2\tpc3\tneighbor_id\tneighbor_name\trank\tfeature_distance\tplot_distance\treason'];
  for (const neighborhood of experiment.neighborhoods) {
    const id = neighborhood.selectedPhageId, source = sources.get(id)!, vector = vectors.get(id)!, point = projections.get(id);
    const metadata = [id, source.name, source.accession, source.source, identities.get(id)!.sequenceSha256,
      vector.genomeLength, vector.gcContent, point?.pc1, point?.pc2, point?.pc3];
    const reason = experiment.excludedPhageIds.includes(id) ? 'No counted k-mers; excluded from PCA and neighbor rankings.' : experiment.unavailableReason;
    lines.push(['genome', ...metadata, null, null, null, null, null, reason].map(cell).join('\t'));
    neighborhood.neighbors.forEach((neighbor, index) => lines.push(['neighbor', ...metadata, neighbor.phageId, neighbor.name,
      index + 1, neighbor.featureDistance, neighbor.projectedDistance, null].map(cell).join('\t')));
  }
  const result = lines.join('\n') + '\n';
  bounded(result, GENOMIC_SIGNATURE_LIMITS.recordBytes, 'Genomic signature table');
  return result;
}

/** Every frequency and published PCA loading, with explicit feature ordering. */
export function exportGenomicSignatureMatrixTsv(experiment: GenomicSignatureExperiment): string {
  const { result } = experiment;
  const sources = new Map(experiment.sources.map(source => [source.id, source]));
  const identities = new Map(experiment.sourceIdentities.map(source => [source.phageId, source]));
  const fitted = new Set(result?.projections.map(point => point.phageId) ?? []);
  const excluded = new Set(experiment.excludedPhageIds);
  const lines = ['# ' + GENOMIC_SIGNATURE_METHOD.id + ' v' + GENOMIC_SIGNATURE_METHOD.version + '; result=' + experiment.record.resultId,
    '# columns frequency_ID map to the source metadata below; unavailable PCA means/loadings remain blank.',
    '# genome_columns\tcolumn\tid\tname\taccession\tsource\tsequence_sha256\tlocal_content_id\tlength_bp\tgc_fraction\tfit_status',
    ...experiment.vectors.map(vector => {
      const source = sources.get(vector.phageId)!;
      return ['# genome', 'frequency_' + vector.phageId, vector.phageId, source.name, source.accession,
        source.source, identities.get(vector.phageId)!.sequenceSha256, source.localContentId,
        vector.genomeLength, vector.gcContent,
        excluded.has(vector.phageId) ? 'no-counted-kmers' : fitted.has(vector.phageId) ? 'included' : 'unavailable']
        .map(cell).join('\t');
    }),
    ['kmer', 'mean', ...Array.from({ length: result?.loadings.length ?? experiment.options.numComponents }, (_, i) => 'loading_pc' + (i + 1)),
      ...experiment.vectors.map(vector => 'frequency_' + vector.phageId)].join('\t')];
  const components = result?.loadings.length ?? experiment.options.numComponents;
  for (let feature = 0; feature < 4 ** experiment.options.k; feature++) {
    lines.push([indexToKmer(feature, experiment.options.k), result?.mean[feature],
      ...Array.from({ length: components }, (_, i) => result?.loadings[i][feature]),
      ...experiment.vectors.map(vector => vector.frequencies[feature])].map(cell).join('\t'));
  }
  const text = lines.join('\n') + '\n';
  bounded(text, GENOMIC_SIGNATURE_LIMITS.recordBytes, 'Genomic signature matrix');
  return text;
}

export function exportGenomicSignatureFasta(experiment: GenomicSignatureExperiment): string {
  const text = experiment.sources.map(source => '>genome-' + source.id + ' name=' + encodeURIComponent(source.name)
    + ' accession=' + encodeURIComponent(source.accession ?? '') + '\n'
    + source.sequence.match(/.{1,80}/g)!.join('\n')).join('\n') + '\n';
  bounded(text, GENOMIC_SIGNATURE_LIMITS.recordBytes, 'Genomic signature FASTA');
  return text;
}
