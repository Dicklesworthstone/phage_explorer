/** One isolated terminal request. No filenames, shell commands or network inputs
 * cross this boundary. The parent terminates CPU work on cancellation/timeout.
 */
import { isMainThread, parentPort } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { COMMAND_LIMITS } from '../../core/src/command-session';
import { WORKFLOW_RESULTS_LIMITS, parseWorkflowResults, workflowResultIndex, workflowAnalysisAt,
  type WorkflowResults, type WorkflowResultEntry } from '../../core/src/workflow-results';
import { analysisJson, serializeAnalysisRecord, type AnalysisRecord } from '../../core/src/analysis-result';
import type { ReplayProgress, ResearchTapeInspection, ResearchReplayResult, ResearchRecordingResult } from './research-replay';
import { GENOME_IMPORT_LIMITS, type LocalGenome } from '../../core/src/genome-import';
import { ANNOTATED_CODON_BIAS_METHOD, ANNOTATED_CODON_BIAS_LIMITS, validateAnnotatedCodonBiasRequest,
  executeAnnotatedCodonBiasRequest, exportAnnotatedCodonBiasTsv, type AnnotatedCodonBiasRequest,
  type AnnotatedCodonBiasAnalysis } from '../../core/src/analysis/codon-bias';
import { resolveRestrictionDigestOptions, type RestrictionDigestOptions } from '../../core/src/analysis/restriction-digest';
import { GC_SKEW_METHOD, GC_SKEW_LIMITS, resolveGCSkewOptions, type ResolvedGCSkewOptions, type GCSkewScan } from '../../core/src/analysis/gc-skew';
import { PERIODICITY_METHOD, PERIODICITY_LIMITS, resolvePeriodicityOptions, validatePeriodicityRequest,
  executePeriodicityRequest, exportPeriodicityTsv, type PeriodicityOptions, type PeriodicityRequest,
  type PeriodicityAnalysis } from '../../core/src/analysis/periodicity';
import { EXACT_REPEAT_METHOD, CIRCULAR_EXACT_REPEAT_METHOD, EXACT_REPEAT_LIMITS, resolveExactRepeatOptions,
  validateExactRepeatSourceTopology, type ExactRepeatOptions, type ExactRepeatScan } from '../../core/src/analysis/exact-repeat-pairs';
import { parseMosaicDataset, resolveMosaicRadarConfig,
  type MosaicDataset, type MosaicRadarConfig } from '../../core/src/analysis/recombination-radar';
import { COMPOSITION_ISLAND_LIMITS, parseCompositionIslandInput, resolveHGTOptions,
  type HGTOptions } from '../../comparison/src/hgt-tracer';
import { parseProteinReferenceBundle, type ProteinReferenceBundle } from '../../core/src/protein-reference';
import { PROTEIN_STRUCTURE_LIMITS, resolveProteinStructureOptions,
  type ProteinStructureOptions, type ResolvedProteinStructureOptions } from '../../core/src/analysis/tail-fiber-structure';
import { parseRNAInterval, type RNAStructureRequest } from '../../core/src/analysis/rna-structure-experiment';
import { resolveRNAStructureOptions, type RNAStructureOptions } from '../../core/src/analysis/rna-structure';
import { ATTACHMENT_LIMITS, ATTACHMENT_RECONSTRUCTION_METHOD, PROPHAGE_EXCISION_METHOD,
  validateAttachmentInput, validateProphageExcisionInput, resolveAttachmentOptions,
  type AttachmentOptions, type AttachmentReconstructionInput, type ProphageExcisionInput,
  type AttachmentReconstructionResult, type ProphageExcisionResult } from '../../core/src/analysis/prophage-excision';
import { resolveGenomicSignatureOptions, exportGenomicSignatureTsv, exportGenomicSignatureMatrixTsv, exportGenomicSignatureFasta,
  type GenomicSignatureExperiment, type GenomicSignatureOptions,
  type ResolvedGenomicSignatureSource } from '../../core/src/analysis/genomic-signature-experiment';

export type TerminalGenomicSignatureFormat = 'none' | 'json' | 'tsv' | 'matrix' | 'fasta';
export interface TerminalGenomicSignatureInspection {
  format: 'phage-explorer-genomic-signature-inspection'; version: 1; headless: true;
  inputFileSha256: string; options: GenomicSignatureOptions; contentIds: string[];
  genomes: Array<TerminalGenomeSummary & { id: number; name: string; hasCountedKmers: boolean }>;
  usableGenomes: number; canFit: boolean;
  interpretation: string;
}
/** Source-only preparation is shared by the parent and its owned worker. It
 * resolves the explicit cohort, byte/work bounds and all settings before a fit.
 */
export async function prepareTerminalGenomicSignature(request: Extract<TerminalResearchRequest, { type: 'inspect-signature' | 'analyze-signature' }>,
  signal?: AbortSignal): Promise<{ inspection: TerminalGenomicSignatureInspection; sources: ResolvedGenomicSignatureSource[] }> {
  signal?.throwIfAborted();
  const { importLocalGenomes } = await import('../../core/src/genome-import');
  const { researchGenomicSignatureParameters, researchGenomicSignatureSources } = await import('../../web/src/keyboard/ResearchWorkflow');
  const { genomes } = await importLocalGenomes({ name: 'workflow-input', text: request.content });
  signal?.throwIfAborted();
  const parameters = researchGenomicSignatureParameters(request.contentIds ?? genomes.map(genome => genome.phage.localGenome!.contentId), request.options);
  const sources = researchGenomicSignatureSources(genomes, parameters);
  const counted = new RegExp(`[ACGT]{${parameters.options.k}}`, 'i');
  const inventory = sources.map(source => ({ ...genomeSummary(genomes.find(genome => genome.phage.id === source.id)!),
    id: source.id, name: source.name, hasCountedKmers: counted.test(source.sequence) }));
  const usableGenomes = inventory.filter(genome => genome.hasCountedKmers).length;
  signal?.throwIfAborted();
  return { sources, inspection: { format: 'phage-explorer-genomic-signature-inspection', version: 1, headless: true,
    inputFileSha256: hashText(request.content), options: parameters.options, contentIds: parameters.contentIds,
    genomes: inventory, usableGenomes, canFit: usableGenomes >= 3,
    interpretation: 'Inspected the explicit captured cohort and effective settings without fitting PCA. Genomes with no resolved k-mer are retained as exclusions; at least three usable genomes are required for projections. Composition similarity does not establish homology, taxonomy or phenotype.' } };
}
export function terminalGenomicSignatureRequestSha256(request: Extract<TerminalResearchRequest, { type: 'analyze-signature' }>): string {
  return hashText(JSON.stringify(analysisJson({ inputFileSha256: hashText(request.content),
    contentIds: request.contentIds, options: request.options, outputFormat: request.outputFormat })));
}
/** Rendering only, after the complete AnalysisRecord and submitted source
 * binding have been checked. This does not refit or independently verify PCA.
 * It checks that exported bytes represent the same accepted worker record.
 */
export function terminalGenomicSignatureExport(record: AnalysisRecord, sources: ResolvedGenomicSignatureSource[],
  options: GenomicSignatureOptions, format: TerminalGenomicSignatureFormat): string | null {
  if (format === 'none') return null;
  if (format === 'json') return serializeAnalysisRecord(record);
  const experiment: GenomicSignatureExperiment = { sources, options, record,
    vectors: record.fields.frequencies.value as unknown as GenomicSignatureExperiment['vectors'],
    sourceIdentities: record.fields.sourceIdentities.value as unknown as GenomicSignatureExperiment['sourceIdentities'],
    result: record.fields.pca.kind === 'unavailable' ? null : record.fields.pca.value as unknown as GenomicSignatureExperiment['result'],
    neighborhoods: record.fields.neighborhoods.value as unknown as GenomicSignatureExperiment['neighborhoods'],
    excludedPhageIds: record.fields.exclusions.value as unknown as number[],
    unavailableReason: record.fields.pca.kind === 'unavailable' ? record.fields.pca.missingInputs?.[0] ?? null : null };
  return format === 'tsv' ? exportGenomicSignatureTsv(experiment)
    : format === 'matrix' ? exportGenomicSignatureMatrixTsv(experiment) : exportGenomicSignatureFasta(experiment);
}

export type TerminalAttachmentInput = AttachmentReconstructionInput | ProphageExcisionInput;
export function parseTerminalAttachmentInput(request: { type: 'analyze-attachment' | 'analyze-excision'; content: string }): TerminalAttachmentInput {
  if (new TextEncoder().encode(request.content).length > ATTACHMENT_LIMITS.inputBytes) {
    throw new Error('Attachment/excision input exceeds 4 MiB.');
  }
  let value: unknown;
  try { value = JSON.parse(request.content.replace(/^\uFEFF/, '')); }
  catch { throw new Error('Supply attachment/excision source JSON; use attachment-template or excision-template for its schema.'); }
  return request.type === 'analyze-attachment' ? validateAttachmentInput(value) : validateProphageExcisionInput(value);
}
export function terminalAttachmentRequestSha256(request: { type: 'analyze-attachment' | 'analyze-excision'; content: string; options: AttachmentOptions }): string {
  return hashText(JSON.stringify(analysisJson({ type: request.type, inputFileSha256: hashText(request.content), options: request.options })));
}
/** Transport binding only: numerical reconstruction remains in the owned worker. */
export function terminalAttachmentRecordMatches(record: AnalysisRecord, input: TerminalAttachmentInput, options: AttachmentOptions): boolean {
  const integration = input.format === 'phage-explorer-attachment-reconstruction';
  const method = integration ? ATTACHMENT_RECONSTRUCTION_METHOD : PROPHAGE_EXCISION_METHOD;
  const inputs = integration ? [
    { id: 'hostLocus', accession: input.host.accession, source: input.host.source.kind, data: input.host },
    { id: 'phageGenome', accession: input.phage.accession, source: input.phage.source.kind, data: input.phage },
    { id: 'attachmentSites', accession: null, source: 'local', data: { format: input.format, version: input.version,
      attB: input.attB, attP: input.attP, circularization: input.circularization } },
  ] : [
    { id: 'integratedLocus', accession: input.locus.accession, source: input.locus.source.kind, data: input.locus },
    { id: 'excisionSites', accession: null, source: 'local', data: { format: input.format, version: input.version, attL: input.attL, attR: input.attR } },
  ];
  const bases = integration ? input.host.sequence.length + input.phage.sequence.length : input.locus.sequence.length;
  return sameJson(record.method, method) && record.seed === null && sameJson(record.parameters, options)
    && sameJson(record.inputs.map(({ id, accession, source, data }) => ({ id, accession, source, data })), inputs)
    && record.fields.reconstruction?.kind === 'simulation' && record.fields.reconstruction.units === 'records'
    && sameJson(record.fields.reconstruction.coverage, { available: bases, total: bases, unit: 'bases' });
}
/** Metadata-only report; full bases and junction strings stay in explicit files. */
export function terminalAttachmentSummary(record: AnalysisRecord) {
  if (record.method.id === ATTACHMENT_RECONSTRUCTION_METHOD.id) {
    const result = record.fields.reconstruction.value as unknown as AttachmentReconstructionResult;
    return { kind: 'integration', conservation: result.conservation, insertionStrand: result.insertionStrand,
      sharedCoreBases: result.sharedCore.length, hostCut: result.hostCut, phageCut: result.phageCut,
      products: [{ id: 'integrated_product', topology: result.integratedTopology, bases: result.integratedSequence.length,
        sha256: hashText(result.integratedSequence), segments: result.segments }] };
  }
  const result = record.fields.reconstruction.value as unknown as ProphageExcisionResult;
  return { kind: 'excision', conservation: result.conservation, attachmentStrand: result.attachmentStrand,
    sharedCoreBases: result.sharedCore.length, sourceCuts: result.sourceCuts,
    products: [
      { id: 'excised_phage', ...result.excisedPhage }, { id: 'restored_host', ...result.restoredHost },
    ].map(({ id, sequence, topology, sourceOrigin, segments }) => ({ id, topology, sourceOrigin, segments,
      bases: sequence.length, sha256: hashText(sequence) })) };
}

export interface TerminalRNAInspection {
  format: 'phage-explorer-rna-inspection'; version: 1; headless: true;
  inputFileSha256: string; genomes: Array<TerminalGenomeSummary & { name: string }>; genome: TerminalGenomeSummary | null;
  source: { coordinateSystem: 'genome-forward' | 'cds-transcript'; sourceLength: number;
    geneId: number | null; gene: string | null; synonymousSupported: boolean } | null;
  cds: Array<Pick<LocalGenome['phage']['genes'][number], 'id' | 'name' | 'locusTag' | 'startPos' | 'endPos' | 'strand'>>;
  interpretation: string;
}

/** Reparse the same captured input in parent and worker. Labels and numerical
 * coordinates never substitute for the exact selected content/annotation.
 */
export async function prepareTerminalRNA(request: Extract<TerminalResearchRequest, { type: 'inspect-rna' | 'analyze-rna' }>,
  signal?: AbortSignal): Promise<{ inspection: TerminalRNAInspection; analysisRequest: RNAStructureRequest | null }> {
  signal?.throwIfAborted();
  const { importLocalGenomes } = await import('../../core/src/genome-import');
  const { researchRNASource, researchRNARequest } = await import('../../web/src/keyboard/ResearchWorkflow');
  signal?.throwIfAborted();
  const { genomes } = await importLocalGenomes({ name: 'workflow-input', text: request.content });
  signal?.throwIfAborted();
  const inventory = genomes.map(genome => ({ ...genomeSummary(genome), name: genome.phage.name }));
  if (request.contentId === null && genomes.length > 1 && request.type === 'inspect-rna' && request.geneId === null) {
    return { inspection: { format: 'phage-explorer-rna-inspection', version: 1, headless: true,
      inputFileSha256: hashText(request.content), genomes: inventory, genome: null, source: null, cds: [],
      interpretation: 'Multiple captured genomes are available. Choose --record CONTENT_ID from this inventory before inspecting CDS or analyzing an interval; record order never chooses the source.' },
      analysisRequest: null };
  }
  const matches = request.contentId === null ? genomes : genomes.filter(genome => genome.phage.localGenome!.contentId === request.contentId);
  if (matches.length !== 1) throw new Error('Select exactly one genome with --record CONTENT_ID from inspect-rna; missing, stale or ambiguous RNA sources are not analyzed.');
  const genome = matches[0], source = researchRNASource(genome, request.geneId);
  const inspection: TerminalRNAInspection = {
    format: 'phage-explorer-rna-inspection', version: 1, headless: true,
    inputFileSha256: hashText(request.content), genomes: inventory, genome: genomeSummary(genome),
    source: { coordinateSystem: request.geneId === null ? 'genome-forward' : 'cds-transcript',
      sourceLength: source.sequence.length, geneId: request.geneId, gene: source.gene, synonymousSupported: source.synonymousSupported },
    cds: genome.phage.genes.filter(gene => gene.type === 'CDS').map(({ id, name, locusTag, startPos, endPos, strand }) =>
      ({ id, name, locusTag, startPos, endPos, strand })),
    interpretation: 'Captured CDS rows use zero-based, half-open forward-genome bounds. Select a CDS ID to inspect its extracted transcript length and synonymous-analysis availability. Inspection computes no RNA structures and does not authenticate source annotations.',
  };
  const analysisRequest = request.type === 'analyze-rna' ? researchRNARequest(genome, {
    contentId: genome.phage.localGenome!.contentId, geneId: request.geneId,
    start: request.start, end: request.end, strand: request.strand, options: request.options,
  }) : null;
  signal?.throwIfAborted();
  return { inspection, analysisRequest };
}

export function terminalRNARequestSha256(request: Extract<TerminalResearchRequest, { type: 'analyze-rna' }>): string {
  return hashText(JSON.stringify(analysisJson({ inputFileSha256: hashText(request.content), contentId: request.contentId,
    geneId: request.geneId, start: request.start, end: request.end, strand: request.strand, options: request.options })));
}

export interface TerminalProteinReferenceInspection {
  format: 'phage-explorer-protein-reference-inspection'; version: 1; headless: true;
  inputFileSha256: string; referenceId: string; bundleSha256: string;
  declaredCds: ProteinReferenceBundle['cds'];
  proteins: Array<{ id: string; accession: string; residues: number }>;
  chains: Array<{ proteinId: string; pdbId: string; entryVersion: string; assemblyId: string;
    labelAsymId: string; authAsymId: string; start: number; end: number; observedResidues: number }>;
  alignment: { proteinIds: string[]; columns: number };
  interpretation: string;
}

export function terminalProteinReferenceInspection(reference: ProteinReferenceBundle, inputFileSha256: string): TerminalProteinReferenceInspection {
  return { format: 'phage-explorer-protein-reference-inspection', version: 1, headless: true,
    inputFileSha256, referenceId: reference.id, bundleSha256: reference.bundleSha256, declaredCds: reference.cds,
    proteins: reference.proteins.map(protein => ({ id: protein.id, accession: protein.accession, residues: protein.sequence.length })),
    chains: reference.chains.map(({ proteinId, pdbId, entryVersion, assemblyId, labelAsymId, authAsymId, start, end, coordinates }) =>
      ({ proteinId, pdbId, entryVersion, assemblyId, labelAsymId, authAsymId, start, end, observedResidues: coordinates.length })),
    alignment: { proteinIds: reference.alignment.rows.map(row => row.proteinId), columns: reference.alignment.rows[0].alignedSequence.length },
    interpretation: 'Validated reference snapshot integrity, alignment and observed coordinate mappings. No entropy or distances were computed; no selected genome was checked against the declared CDS.' };
}

export function terminalProteinStructureRequestSha256(request: { content: string; options: ResolvedProteinStructureOptions }): string {
  return hashText(JSON.stringify(analysisJson({ inputFileSha256: hashText(request.content), options: request.options })));
}

export interface TerminalMosaicInspection {
  format: 'phage-explorer-mosaic-inspection'; version: 1; headless: true;
  inputFileSha256: string;
  query: { id: string; accession: string | null; bases: number; sourceStart: number; sourceLength: number };
  references: Array<{ id: string; accession: string | null; bases: number; sourceStart: number; sourceLength: number }>;
  excludedReferences: number;
  interpretation: string;
}

/** Metadata-only inspection: validation does not establish similarity or source authenticity. */
export function terminalMosaicInspection(dataset: MosaicDataset, inputFileSha256: string): TerminalMosaicInspection {
  const summary = (item: MosaicDataset['query']) => ({ id: item.id, accession: item.accession,
    bases: item.sequence.length, sourceStart: item.sourceStart, sourceLength: item.sourceLength });
  return { format: 'phage-explorer-mosaic-inspection', version: 1, headless: true, inputFileSha256,
    query: summary(dataset.query), references: dataset.references.map(summary), excludedReferences: dataset.excludedReferences.length,
    interpretation: 'Validated local source ranges and reference identities; no similarity was computed and source attribution was not independently authenticated.' };
}

export function terminalMosaicRequestSha256(request: { content: string; options: Required<MosaicRadarConfig> }): string {
  return hashText(JSON.stringify(analysisJson({ inputFileSha256: hashText(request.content), options: request.options })));
}

export interface TerminalGenomeSummary {
  contentId: string; sequenceSha256: string; accession: string | null;
  bases: number; resolvedBases: number; mappedFeatures: number; warningCount: number;
  format: NonNullable<LocalGenome['phage']['localGenome']>['format']; topology: 'linear' | 'circular' | 'unknown';
}
export interface TerminalGenomeInspection {
  format: 'phage-explorer-genome-inspection'; version: 1; headless: true;
  inputFileSha256: string; genomes: TerminalGenomeSummary[];
}
export type TerminalAnalysis = { method: 'annotated-codon-bias' } |
  { method: 'dot-plot'; bins: number; window: number | null } |
  { method: 'pairwise-dot-plot'; columnContentId: string; bins: number; window: number | null } |
  ({ method: 'gc-skew' } & ResolvedGCSkewOptions) |
  ({ method: 'periodicity' } & PeriodicityOptions) |
  { method: 'exact-repeats'; armLength: number; maxGap: number; maxPairs: number; topology: 'linear' | 'circular' } |
  ({ method: 'restriction-digest' } & RestrictionDigestOptions);
export type TerminalSequenceSummary = { kind: 'annotated-codon-bias'; annotatedCds: number; includedCds: number;
  excludedCds: number; senseCodons: number; geneticCodes: number[] } |
  { kind: 'gc-skew'; sampledWindows: number; definedSkewWindows: number } |
  { kind: 'periodicity'; sampledWindows: number; sampledLags: number; totalCells: number;
    availableCells: number; unavailableCells: number; rankedPeriods: number;
    candidateCount: number; retainedCandidates: number; omittedCandidates: number } |
  { kind: 'exact-repeats'; pairCount: number; complete: boolean; stoppedAtRightStart: number | null };
export interface TerminalAnalysisReport {
  format: 'phage-explorer-experiment-analysis'; version: 1; headless: true;
  inputFileSha256: string; requestSha256: string; genome: TerminalGenomeSummary;
  /** Present only for pairwise analysis: genome is row/Y, comparison is column/X. */
  comparison?: TerminalGenomeSummary;
  /** Output coverage, not a biological inference or a replay verification flag. */
  summary?: TerminalSequenceSummary;
  method: AnalysisRecord['method']; parameters: AnalysisRecord['parameters'];
  cacheKey: string; resultId: string; interpretation: string;
}

const hashText = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(analysisJson(a)) === JSON.stringify(analysisJson(b));
/** One projection for worker reports and the parent's accepted JSON output. */
export function terminalSequenceSummary(record: AnalysisRecord): TerminalSequenceSummary | undefined {
  if (record.method.id === ANNOTATED_CODON_BIAS_METHOD.id) {
    const result = record.fields.analysis.value as unknown as AnnotatedCodonBiasAnalysis;
    return { kind: 'annotated-codon-bias', annotatedCds: result.annotatedCds, includedCds: result.includedCds,
      excludedCds: result.excludedCds.length, senseCodons: result.groups.reduce((sum, group) => sum + group.senseCodons, 0),
      geneticCodes: result.groups.map(group => group.geneticCode) };
  }
  if (record.method.id === PERIODICITY_METHOD.id) {
    const result = record.fields.analysis.value as unknown as PeriodicityAnalysis;
    const availableCells = result.spectrum.values.filter(value => value !== null).length;
    return { kind: 'periodicity', sampledWindows: result.spectrum.cols, sampledLags: result.spectrum.rows,
      totalCells: result.spectrum.values.length, availableCells,
      unavailableCells: result.spectrum.values.length - availableCells, rankedPeriods: result.topPeriods.length,
      candidateCount: result.candidateCount, retainedCandidates: result.candidates.length,
      omittedCandidates: result.omittedCandidates };
  }
  if (record.method.id === GC_SKEW_METHOD.id) {
    const windows = record.fields.windows.value as unknown as GCSkewScan['windows'];
    return { kind: 'gc-skew', sampledWindows: windows.length, definedSkewWindows: windows.filter(w => w.skew !== null).length };
  }
  if (record.method.id === EXACT_REPEAT_METHOD.id) {
    const search = record.fields.search.value as unknown as ExactRepeatScan['search'];
    const pairs = record.fields.pairs.value as unknown as ExactRepeatScan['pairs'];
    return { kind: 'exact-repeats', pairCount: pairs.length, complete: search.complete, stoppedAtRightStart: search.stoppedAtRightStart };
  }
  return undefined;
}
export function validateTerminalAnalysis(value: unknown): asserts value is TerminalAnalysis {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Explicit analysis settings are required.');
  const settings = value as Record<string, unknown>;
  if (settings.method === 'annotated-codon-bias') {
    if (Object.keys(settings).join('|') !== 'method') throw new Error('Annotated CDS bias takes only its method; genetic codes and offsets come from the source annotations.');
    return;
  }
  if (settings.method === 'periodicity') {
    const { method: _method, ...options } = settings;
    if (!sameJson(options, resolvePeriodicityOptions(options))) {
      throw new Error('Periodicity requires every effective setting explicitly.');
    }
    return;
  }
  if (settings.method === 'gc-skew') {
    if (Object.keys(settings).sort().join('|') !== 'method|stepSize|windowSize'
      || typeof settings.windowSize !== 'number' || typeof settings.stepSize !== 'number') {
      throw new Error('GC skew requires explicit numeric windowSize and stepSize settings.');
    }
    resolveGCSkewOptions({ windowSize: settings.windowSize, stepSize: settings.stepSize });
    return;
  }
  if (settings.method === 'exact-repeats') {
    if (Object.keys(settings).sort().join('|') !== 'armLength|maxGap|maxPairs|method|topology'
      || typeof settings.armLength !== 'number' || typeof settings.maxGap !== 'number' || typeof settings.maxPairs !== 'number'
      || (settings.topology !== 'linear' && settings.topology !== 'circular')) {
      throw new Error('Exact repeats require numeric armLength, maxGap, maxPairs and explicit linear/circular topology.');
    }
    resolveExactRepeatOptions({ armLength: settings.armLength, maxGap: settings.maxGap, maxPairs: settings.maxPairs, topology: settings.topology });
    return;
  }
  if (settings.method === 'restriction-digest') {
    if (Object.keys(settings).sort().join('|') !== 'enzymes|method|topology') throw new Error('Specify only method, enzymes and topology for restriction analysis.');
    resolveRestrictionDigestOptions({ enzymes: settings.enzymes, topology: settings.topology });
    return;
  }
  const pairwise = settings.method === 'pairwise-dot-plot';
  if (pairwise && (typeof settings.columnContentId !== 'string' || !/^[a-f0-9]{64}$/.test(settings.columnContentId))) {
    throw new Error('Pairwise analysis requires a complete column content ID from inspect-genomes.');
  }
  if ((!pairwise && settings.method !== 'dot-plot')
    || Object.keys(settings).sort().join('|') !== (pairwise ? 'bins|columnContentId|method|window' : 'bins|method|window')
    || !Number.isSafeInteger(settings.bins) || Number(settings.bins) < 1 || Number(settings.bins) > 200
    || settings.window !== null && (!Number.isSafeInteger(settings.window) || Number(settings.window) < 1
      || Number(settings.window) > GENOME_IMPORT_LIMITS.bases)) {
    throw new Error('Dot-plot analysis requires 1–200 bins and a null (automatic) or positive bounded window.');
  }
}
export function isTerminalGenomeSummary(value: unknown): value is TerminalGenomeSummary {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return typeof row.contentId === 'string' && /^[a-f0-9]{64}$/.test(row.contentId)
    && typeof row.sequenceSha256 === 'string' && /^[a-f0-9]{64}$/.test(row.sequenceSha256)
    && (row.accession === null || typeof row.accession === 'string' && row.accession.length > 0 && row.accession.length <= 2000)
    && Number.isSafeInteger(row.bases) && Number(row.bases) > 0 && Number(row.bases) <= GENOME_IMPORT_LIMITS.bases
    && Number.isSafeInteger(row.resolvedBases) && Number(row.resolvedBases) >= 0 && Number(row.resolvedBases) <= Number(row.bases)
    && Number.isSafeInteger(row.mappedFeatures) && Number(row.mappedFeatures) >= 0 && Number(row.mappedFeatures) <= GENOME_IMPORT_LIMITS.features
    && Number.isSafeInteger(row.warningCount) && Number(row.warningCount) >= 0
    && ['fasta', 'genbank', 'gff3', 'catalog-snapshot'].includes(String(row.format)) && ['linear', 'circular', 'unknown'].includes(String(row.topology));
}
function genomeSummary(genome: LocalGenome): TerminalGenomeSummary {
  const local = genome.phage.localGenome!;
  let resolvedBases = 0;
  for (const base of genome.sequence) if (base === 'A' || base === 'C' || base === 'G' || base === 'T') resolvedBases++;
  return { contentId: local.contentId, sequenceSha256: local.sequenceSha256, accession: genome.phage.accession,
    bases: genome.sequence.length, resolvedBases, mappedFeatures: genome.phage.genes.length,
    warningCount: genome.warnings.length, format: local.format, topology: local.topology };
}
function annotatedCodonRequestForGenome(genome: LocalGenome): AnnotatedCodonBiasRequest {
  return validateAnnotatedCodonBiasRequest({ sequence: genome.sequence, genes: genome.phage.genes,
    source: { name: genome.phage.name, accession: genome.phage.accession, source: 'local' } });
}
/** Parse and capture annotations before worker allocation; no codon analysis runs here. */
export async function prepareTerminalAnnotatedCodonBias(request: Extract<TerminalResearchRequest, { type: 'analyze-experiment' }>,
  signal?: AbortSignal): Promise<{ request: AnnotatedCodonBiasRequest; genome: TerminalGenomeSummary }> {
  signal?.throwIfAborted();
  validateTerminalResearchRequest(request);
  if (request.analysis.method !== 'annotated-codon-bias') throw new Error('Expected annotated codon-bias authoring settings.');
  const captured = structuredClone(request);
  const { importLocalGenomes } = await import('../../core/src/genome-import');
  const { genomes } = await importLocalGenomes({ name: 'workflow-input', text: captured.content });
  signal?.throwIfAborted();
  const matches = captured.contentId === null ? genomes : genomes.filter(genome => genome.phage.localGenome!.contentId === captured.contentId);
  if (matches.length !== 1) throw new Error('Select exactly one genome with --record CONTENT_ID from inspect-genomes; missing, stale or ambiguous selections are not analyzed.');
  return { request: annotatedCodonRequestForGenome(matches[0]), genome: genomeSummary(matches[0]) };
}
function periodicityRequestForGenome(genome: LocalGenome, analysis: Extract<TerminalAnalysis, { method: 'periodicity' }>): PeriodicityRequest {
  const { method: _method, ...options } = analysis;
  return validatePeriodicityRequest({ sequence: genome.sequence,
    source: { name: genome.phage.name, accession: genome.phage.accession, source: 'local' }, options });
}
/** Bind the exact normalized source before allocating the owned CPU worker.
 * This performs importer validation and resource checks, never matrix work.
 */
export async function prepareTerminalPeriodicity(request: Extract<TerminalResearchRequest, { type: 'analyze-experiment' }>,
  signal?: AbortSignal): Promise<{ request: PeriodicityRequest; genome: TerminalGenomeSummary }> {
  signal?.throwIfAborted();
  validateTerminalResearchRequest(request);
  if (request.analysis.method !== 'periodicity') throw new Error('Expected a periodicity authoring request.');
  const captured = structuredClone(request);
  const analysis = captured.analysis as Extract<TerminalAnalysis, { method: 'periodicity' }>;
  const { importLocalGenomes } = await import('../../core/src/genome-import');
  const { genomes } = await importLocalGenomes({ name: 'workflow-input', text: captured.content });
  signal?.throwIfAborted();
  const matches = captured.contentId === null ? genomes : genomes.filter(genome => genome.phage.localGenome!.contentId === captured.contentId);
  if (matches.length !== 1) throw new Error('Select exactly one genome with --record CONTENT_ID from inspect-genomes; missing, stale or ambiguous selections are not analyzed.');
  return { request: periodicityRequestForGenome(matches[0], analysis), genome: genomeSummary(matches[0]) };
}
/** Bind worker replies to the raw file, explicit selection and requested settings. */
export function terminalAnalysisRequestSha256(request: Extract<TerminalResearchRequest, { type: 'analyze-experiment' }>): string {
  return hashText(JSON.stringify([hashText(request.content), request.contentId, request.analysis.method,
    ...(request.analysis.method === 'dot-plot' ? [request.analysis.bins, request.analysis.window]
      : request.analysis.method === 'pairwise-dot-plot' ? [request.analysis.columnContentId, request.analysis.bins, request.analysis.window]
      : request.analysis.method === 'gc-skew' ? [request.analysis.windowSize, request.analysis.stepSize]
      : request.analysis.method === 'periodicity' ? [analysisJson(request.analysis)]
      : request.analysis.method === 'annotated-codon-bias' ? []
      : request.analysis.method === 'exact-repeats' ? [request.analysis.armLength, request.analysis.maxGap, request.analysis.maxPairs, request.analysis.topology]
      : [request.analysis.enzymes, request.analysis.topology])]));
}
/** Check effective result settings at the parent boundary without recomputing on the main thread. */
export function terminalAnalysisParametersMatch(analysis: TerminalAnalysis, report: TerminalAnalysisReport): boolean {
  const parameters = report.parameters;
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) return false;
  if (analysis.method === 'annotated-codon-bias') {
    const summary = report.summary;
    return report.comparison === undefined && sameJson(report.method, ANNOTATED_CODON_BIAS_METHOD)
      && Object.keys(parameters).length === 0 && summary?.kind === 'annotated-codon-bias'
      && Number.isSafeInteger(summary.annotatedCds) && summary.annotatedCds >= 0 && summary.annotatedCds <= report.genome.mappedFeatures
      && Number.isSafeInteger(summary.includedCds) && summary.includedCds >= 0 && summary.includedCds <= summary.annotatedCds
      && summary.excludedCds === summary.annotatedCds - summary.includedCds
      && Number.isSafeInteger(summary.senseCodons) && summary.senseCodons >= 0
      && summary.senseCodons <= Math.floor(ANNOTATED_CODON_BIAS_LIMITS.projectedBases / 3)
      && Array.isArray(summary.geneticCodes) && summary.geneticCodes.every(code => [1, 4, 11, 15, 25].includes(code));
  }
  if (analysis.method === 'periodicity') {
    const { method: _method, ...options } = analysis, summary = report.summary;
    const windows = report.genome.bases < options.windowSize ? 0 : Math.floor((report.genome.bases - options.windowSize) / options.stepSize) + 1;
    const lags = windows ? options.maxPeriod - options.minPeriod + 1 : 0, cells = windows * lags;
    if (report.comparison !== undefined || !sameJson(report.method, PERIODICITY_METHOD) || !sameJson(parameters, options)
      || report.genome.bases > PERIODICITY_LIMITS.sequenceBases || windows > PERIODICITY_LIMITS.windows
      || cells > PERIODICITY_LIMITS.cells || summary?.kind !== 'periodicity'
      || summary.sampledWindows !== windows || summary.sampledLags !== lags || summary.totalCells !== cells) return false;
    const count = (value: number, maximum: number) => Number.isSafeInteger(value) && value >= 0 && value <= maximum;
    return count(summary.availableCells, cells) && summary.unavailableCells === cells - summary.availableCells
      && (report.genome.resolvedBases > options.minValidPairs || summary.availableCells === 0)
      && count(summary.rankedPeriods, Math.min(options.maxTopPeriods, lags, summary.availableCells))
      && count(summary.candidateCount, Math.min(windows, summary.availableCells))
      && summary.retainedCandidates === Math.min(options.maxCandidates, summary.candidateCount)
      && summary.omittedCandidates === summary.candidateCount - summary.retainedCandidates;
  }
  if (analysis.method === 'gc-skew') {
    const summary = report.summary;
    const count = report.genome.bases < analysis.windowSize ? 0 : Math.floor((report.genome.bases - analysis.windowSize) / analysis.stepSize) + 1;
    return report.comparison === undefined && sameJson(report.method, GC_SKEW_METHOD)
      && sameJson(parameters, { windowSize: analysis.windowSize, stepSize: analysis.stepSize })
      && count <= GC_SKEW_LIMITS.windows && summary?.kind === 'gc-skew' && summary.sampledWindows === count
      && Number.isSafeInteger(summary.definedSkewWindows) && summary.definedSkewWindows >= 0
      && summary.definedSkewWindows <= count;
  }
  if (analysis.method === 'exact-repeats') {
    const summary = report.summary;
    const expected = resolveExactRepeatOptions({ armLength: analysis.armLength, maxGap: analysis.maxGap,
      maxPairs: analysis.maxPairs, topology: analysis.topology });
    return report.comparison === undefined && sameJson(parameters, expected)
      && sameJson(report.method, analysis.topology === 'circular' ? CIRCULAR_EXACT_REPEAT_METHOD : EXACT_REPEAT_METHOD)
      && (report.genome.topology === 'unknown' || report.genome.topology === analysis.topology)
      && summary?.kind === 'exact-repeats' && Number.isSafeInteger(summary.pairCount)
      && summary.pairCount >= 0 && summary.pairCount <= analysis.maxPairs
      && (summary.complete === true ? summary.stoppedAtRightStart === null
        : summary.complete === false && summary.pairCount === analysis.maxPairs
          && Number.isSafeInteger(summary.stoppedAtRightStart) && Number(summary.stoppedAtRightStart) >= 0
          && Number(summary.stoppedAtRightStart) < report.genome.bases);
  }
  if (report.summary !== undefined) return false;
  if (analysis.method === 'pairwise-dot-plot') {
    const comparison = report.comparison;
    if (!isTerminalGenomeSummary(comparison) || comparison.contentId !== analysis.columnContentId
      || report.genome.bases + comparison.bases > GENOME_IMPORT_LIMITS.bases) return false;
    const length = Math.min(report.genome.bases, comparison.bases);
    const window = analysis.window ?? Math.min(length, Math.max(20, Math.floor(length / analysis.bins)));
    return report.method?.id === 'sequence-pairwise-dot-plot' && report.method.version === '1'
      && Object.keys(parameters).sort().join('|') === 'ambiguity|bins|window'
      && parameters.bins === analysis.bins && parameters.ambiguity === 'exclude'
      && parameters.window === window && window <= length;
  }
  if (report.comparison !== undefined) return false;
  if (analysis.method === 'dot-plot') {
    return report.method?.id === 'sequence-dot-plot' && Object.keys(parameters).sort().join('|') === 'ambiguity|bins|window'
      && parameters.bins === analysis.bins && parameters.ambiguity === 'exclude' && Number.isSafeInteger(parameters.window)
      && Number(parameters.window) >= 1 && Number(parameters.window) <= report.genome.bases
      && (analysis.window === null || parameters.window === analysis.window);
  }
  const expected = resolveRestrictionDigestOptions({ enzymes: analysis.enzymes, topology: analysis.topology });
  return report.method?.id === 'restriction-digest' && Object.keys(parameters).sort().join('|') === 'enzymes|topology'
    && parameters.topology === expected.topology && JSON.stringify(parameters.enzymes) === JSON.stringify(expected.enzymes)
    && (report.genome.topology === 'unknown' || report.genome.topology === expected.topology);
}

export interface TerminalExperimentReport {
  format: 'phage-explorer-experiment-replay'; version: 1; verified: true; headless: true;
  inputRecordSha256: string;
  method: AnalysisRecord['method']; cacheKey: string; resultId: string;
  inputs: Array<Pick<AnalysisRecord['inputs'][number], 'id' | 'accession' | 'source' | 'sha256'>>;
  interpretation: string;
}

export interface TerminalResultsInspection {
  format: 'phage-explorer-workflow-results-inspection'; version: 1; headless: true;
  inputArchiveSha256: string; tapeSha256: string; name: string; repetitions: number;
  executions: number; distinctAnalyses: number; index: WorkflowResultEntry[];
  integrityChecked: true; numericallyReplayed: false; interpretation: string;
}
export interface TerminalResultExtraction {
  format: 'phage-explorer-workflow-result-extraction'; version: 1; headless: true;
  inputArchiveSha256: string; tapeSha256: string; entry: WorkflowResultEntry;
  integrityChecked: true; numericallyReplayed: false; interpretation: string;
}
/** Metadata and extraction projections require an integrity-checked archive.
 * They never invoke scientific methods or promote cached values to fresh evidence.
 */
export function terminalResultsInspection(archive: WorkflowResults, inputArchiveSha256: string): TerminalResultsInspection {
  const index = workflowResultIndex(archive.tapeJson, archive.repetitions);
  return { format: 'phage-explorer-workflow-results-inspection', version: 1, headless: true,
    inputArchiveSha256, tapeSha256: hashText(archive.tapeJson), name: JSON.parse(archive.tapeJson).name,
    repetitions: archive.repetitions, executions: index.length, distinctAnalyses: archive.records.length,
    index, integrityChecked: true, numericallyReplayed: false,
    interpretation: 'Archive hashes and ordered record bindings checked. No numerical method executed; method availability, source authenticity and biological validity are not established. Use replay-results for fresh whole-run verification.' };
}
export function terminalResultExtraction(archive: WorkflowResults, inputArchiveSha256: string, execution: number) {
  const record = workflowAnalysisAt(archive, execution);
  const report: TerminalResultExtraction = { format: 'phage-explorer-workflow-result-extraction', version: 1, headless: true,
    inputArchiveSha256, tapeSha256: hashText(archive.tapeJson), entry: workflowResultIndex(archive.tapeJson, archive.repetitions)[execution - 1],
    integrityChecked: true, numericallyReplayed: false,
    interpretation: 'Copied the integrity-checked stored analysis for the selected execution, not a fresh computation. The output contains private inputs. Use replay-results for fresh whole-run verification.' };
  return { report, recordJson: serializeAnalysisRecord(record) };
}

/** Direct source capture for the live terminal. This keeps catalog identity and
 * full original bases without manufacturing a local FASTA or changing topology. */
export interface TerminalExactRepeatSource {
  sequence: string; accession: string | null; source: 'local' | 'catalog'; topology: 'linear' | 'circular' | 'unknown';
}
export function parseTerminalExactRepeatSource(content: string): TerminalExactRepeatSource {
  const value: unknown = JSON.parse(content);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a captured repeat source.');
  const source = value as TerminalExactRepeatSource;
  if (Object.keys(source).sort().join('|') !== 'accession|sequence|source|topology'
    || typeof source.sequence !== 'string' || !source.sequence.length || source.sequence.length > EXACT_REPEAT_LIMITS.bases
    || /[^ACGTRYSWKMBDHVN]/i.test(source.sequence)
    || source.accession !== null && (typeof source.accession !== 'string' || source.accession.length > 2000)
    || !['local', 'catalog'].includes(source.source) || !['linear', 'circular', 'unknown'].includes(source.topology)) {
    throw new Error('Exact repeat analysis requires a complete 1–5,000,000-base IUPAC DNA source and its original identity.');
  }
  return source;
}
export function terminalExactRepeatRequestSha256(request: { content: string; options: ExactRepeatOptions }): string {
  return hashText(JSON.stringify([request.content, resolveExactRepeatOptions(request.options)]));
}
export function terminalHGTRequestSha256(request: { content: string; options: HGTOptions }): string {
  return hashText(JSON.stringify(analysisJson([request.content, resolveHGTOptions(request.options)])));
}
/** Validate bounded transport data without repeating the pair search in the UI. */
export function terminalExactRepeatRecordMatches(record: AnalysisRecord, source: TerminalExactRepeatSource,
  settings: ExactRepeatOptions): boolean {
  const options = resolveExactRepeatOptions(settings), circular = options.topology === 'circular';
  const n = source.sequence.length, arm = options.armLength;
  if (!sameJson(record.method, circular ? CIRCULAR_EXACT_REPEAT_METHOD : EXACT_REPEAT_METHOD)
    || !sameJson(record.parameters, options) || record.seed !== null || record.inputs.length !== 1
    || record.inputs[0].id !== 'sequence' || record.inputs[0].data !== source.sequence
    || record.inputs[0].accession !== source.accession || record.inputs[0].source !== source.source
    || record.fields.pairs?.kind !== 'sequence-score' || record.fields.search?.kind !== 'sequence-score') return false;
  const search = record.fields.search.value as unknown as ExactRepeatScan['search'];
  const pairs = record.fields.pairs.value as unknown as ExactRepeatScan['pairs'];
  const bounded = (value: unknown, max: number): value is number => typeof value === 'number'
    && Number.isSafeInteger(value) && value >= 0 && value <= max;
  const starts = n < 2 * arm ? 0 : circular ? n : n - 2 * arm + 1;
  if (!search || typeof search !== 'object' || Array.isArray(search) || !Array.isArray(pairs)
    || pairs.length > options.maxPairs || search.sequenceLength !== n || !sameJson(search.options, options)
    || typeof search.complete !== 'boolean' || !bounded(search.resolvedBases, n)
    || !bounded(search.rightStartsVisited, starts) || !bounded(search.comparedBases, EXACT_REPEAT_LIMITS.comparisons)
    || search.comparisonBudget !== EXACT_REPEAT_LIMITS.comparisons) return false;
  if (search.complete) {
    if (search.stoppedAtRightStart !== null || search.rightStartsVisited !== starts) return false;
  } else if (pairs.length !== options.maxPairs || !bounded(search.stoppedAtRightStart, circular ? n - 1 : n - arm)
    || (!circular && search.stoppedAtRightStart < arm)
    || search.rightStartsVisited !== search.stoppedAtRightStart + (circular ? 1 : 1 - arm)) return false;
  if (search.comparedBases < (pairs.length + (search.complete ? 0 : 1)) * arm) return false;
  let resolvedBases = 0;
  for (let i = 0; i < n; i++) {
    const base = source.sequence.charCodeAt(i) | 32;
    if (base === 97 || base === 99 || base === 103 || base === 116) resolvedBases++;
  }
  const coverage = { available: resolvedBases, total: n, unit: 'bases' };
  if (search.resolvedBases !== resolvedBases || !sameJson(record.fields.pairs.coverage, coverage)
    || !sameJson(record.fields.search.coverage, coverage)) return false;
  return pairs.every(pair => {
    if (!pair || typeof pair !== 'object' || Array.isArray(pair) || !['direct', 'inverted'].includes(pair.type)
      || !bounded(pair.leftStart, n - 1) || !bounded(pair.rightStart, n - 1)
      || pair.leftEnd !== pair.leftStart + arm || pair.rightEnd !== pair.rightStart + arm
      || !bounded(pair.gap, options.maxGap)) return false;
    const distance = circular ? (pair.rightStart - pair.leftStart + n) % n : pair.rightStart - pair.leftStart;
    return distance >= arm && pair.gap === distance - arm && (circular
      ? distance <= Math.floor(n / 2) && (2 * distance !== n || pair.leftStart < pair.rightStart)
      : pair.leftEnd <= n && pair.rightEnd <= n);
  });
}
export type TerminalResearchRequest = { type: 'fit-growth'; content: string } |
  { type: 'inspect-signature'; content: string; contentIds: string[] | null; options: GenomicSignatureOptions } |
  { type: 'analyze-signature'; content: string; contentIds: string[] | null; options: GenomicSignatureOptions; outputFormat: TerminalGenomicSignatureFormat } |
  { type: 'analyze-hgt'; content: string; options: HGTOptions } |
  { type: 'analyze-exact-repeat-source'; content: string; options: ExactRepeatOptions } |
  { type: 'analyze-attachment'; content: string; options: AttachmentOptions } |
  { type: 'analyze-excision'; content: string; options: AttachmentOptions } |
  { type: 'inspect-rna'; content: string; contentId: string | null; geneId: number | null } |
  { type: 'analyze-rna'; content: string; contentId: string | null; geneId: number | null;
    start: number; end: number; strand: '+' | '-'; options: Required<RNAStructureOptions> } |
  { type: 'fit-pfu-growth'; content: string } |
  { type: 'fit-stability'; content: string } |
  { type: 'inspect-protein-reference'; content: string } |
  { type: 'analyze-protein-structure'; content: string; options: ProteinStructureOptions } |
  { type: 'inspect-mosaic'; content: string } |
  { type: 'analyze-mosaic'; content: string; options: Required<MosaicRadarConfig> } |
  { type: 'inspect'; content: string } |
  { type: 'record'; content: string; captureResults?: boolean } |
  { type: 'replay-results'; content: string } |
  { type: 'inspect-results'; content: string } |
  { type: 'extract-result'; content: string; execution: number } |
  { type: 'inspect-genomes'; content: string } |
  { type: 'analyze-experiment'; content: string; contentId: string | null; analysis: TerminalAnalysis; outputFormat: 'none' | 'json' | 'tsv' } |
  { type: 'replay'; content: string; repetitions: number; exportAnalysis: boolean; captureResults?: boolean } |
  { type: 'replay-experiment'; content: string; outputFormat: 'none' | 'json' | 'tsv' | 'fasta' };
export type TerminalResearchResult = { type: 'growth-fitted'; inputFileSha256: string; recordJson: string } |
  { type: 'signature-inspected'; report: TerminalGenomicSignatureInspection } |
  { type: 'signature-analyzed'; inputFileSha256: string; requestSha256: string; recordJson: string; exportText: string | null } |
  { type: 'hgt-analyzed'; inputFileSha256: string; requestSha256: string; recordJson: string } |
  { type: 'exact-repeats-analyzed'; inputFileSha256: string; requestSha256: string; recordJson: string } |
  { type: 'attachment-analyzed'; inputFileSha256: string; requestSha256: string; recordJson: string } |
  { type: 'rna-inspected'; report: TerminalRNAInspection } |
  { type: 'rna-analyzed'; inputFileSha256: string; requestSha256: string; genome: TerminalGenomeSummary; recordJson: string } |
  { type: 'stability-fitted'; inputFileSha256: string; recordJson: string } |
  { type: 'protein-reference-inspected'; report: TerminalProteinReferenceInspection } |
  { type: 'protein-structure-analyzed'; inputFileSha256: string; requestSha256: string; recordJson: string } |
  { type: 'mosaic-inspected'; report: TerminalMosaicInspection } |
  { type: 'mosaic-analyzed'; inputFileSha256: string; requestSha256: string; recordJson: string } |
  { type: 'inspection'; inspection: ResearchTapeInspection } |
  ({ type: 'recorded' } & ResearchRecordingResult) |
  { type: 'genomes-inspected'; report: TerminalGenomeInspection } |
  { type: 'experiment-analyzed'; report: TerminalAnalysisReport; exportText: string | null;
    /** Structured periodicity/CDS inputs require a full record even for TSV/summary replies. */
    recordJson?: string } |
  { type: 'replayed'; report: ResearchReplayResult['report']; analysisJson: string | null; allResultsJson?: string } |
  { type: 'results-replayed'; report: ResearchReplayResult['report']; inputArchiveSha256: string; archiveJson: string } |
  { type: 'results-inspected'; report: TerminalResultsInspection } |
  { type: 'result-extracted'; report: TerminalResultExtraction; recordJson: string } |
  { type: 'experiment-replayed'; report: TerminalExperimentReport; exportText: string | null };
export type TerminalResearchMessage = TerminalResearchResult | { type: 'progress'; progress: ReplayProgress } | { type: 'error'; message: string };

export function validateTerminalResearchRequest(value: unknown): asserts value is TerminalResearchRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid terminal research request.');
  const request = value as Record<string, unknown>;
  const allowed = request.type === 'inspect' || request.type === 'inspect-genomes' || request.type === 'inspect-mosaic' || request.type === 'inspect-protein-reference' || request.type === 'record' || request.type === 'replay-results' || request.type === 'inspect-results' || request.type === 'fit-growth' || request.type === 'fit-pfu-growth' || request.type === 'fit-stability' ? ['type', 'content']
    : request.type === 'inspect-signature' ? ['type', 'content', 'contentIds', 'options']
    : request.type === 'analyze-signature' ? ['type', 'content', 'contentIds', 'options', 'outputFormat']
    : request.type === 'inspect-rna' ? ['type', 'content', 'contentId', 'geneId']
    : request.type === 'analyze-rna' ? ['type', 'content', 'contentId', 'geneId', 'start', 'end', 'strand', 'options']
    : request.type === 'analyze-hgt' || request.type === 'analyze-exact-repeat-source' || request.type === 'analyze-mosaic' || request.type === 'analyze-protein-structure' || request.type === 'analyze-attachment' || request.type === 'analyze-excision' ? ['type', 'content', 'options']
    : request.type === 'extract-result' ? ['type', 'content', 'execution'] : request.type === 'analyze-experiment'
    ? ['type', 'content', 'contentId', 'analysis', 'outputFormat'] : request.type === 'replay-experiment'
    ? ['type', 'content', 'outputFormat'] : ['type', 'content', 'repetitions', 'exportAnalysis'];
  if ((request.type === 'record' || request.type === 'replay') && Object.hasOwn(request, 'captureResults')) {
    allowed.push('captureResults');
    if (typeof request.captureResults !== 'boolean' || request.captureResults && request.exportAnalysis === true) {
      throw new Error('Choose complete workflow results or a last analysis, not both.');
    }
  }
  const limit = ['analyze-attachment', 'analyze-excision'].includes(String(request.type)) ? ATTACHMENT_LIMITS.inputBytes
    : request.type === 'analyze-hgt' ? COMPOSITION_ISLAND_LIMITS.inputBytes
    : ['inspect-protein-reference', 'analyze-protein-structure'].includes(String(request.type)) ? PROTEIN_STRUCTURE_LIMITS.referenceBytes
    : ['replay-results', 'inspect-results', 'extract-result'].includes(String(request.type)) ? WORKFLOW_RESULTS_LIMITS.bytes : COMMAND_LIMITS.bytes;
  if (!['inspect', 'record', 'replay', 'replay-results', 'inspect-results', 'extract-result', 'replay-experiment', 'inspect-genomes', 'analyze-experiment', 'analyze-hgt', 'analyze-exact-repeat-source', 'inspect-mosaic', 'analyze-mosaic', 'inspect-protein-reference', 'analyze-protein-structure', 'fit-growth', 'fit-pfu-growth', 'fit-stability', 'inspect-rna', 'analyze-rna', 'analyze-attachment', 'analyze-excision', 'inspect-signature', 'analyze-signature'].includes(String(request.type)) || Object.keys(request).sort().join('|') !== allowed.sort().join('|') ||
    typeof request.content !== 'string' || request.content.length > limit || new TextEncoder().encode(request.content).length > limit) {
    throw new Error(`Expected a supported terminal operation and UTF-8 input of at most ${limit / 1024 / 1024} MiB.`);
  }
  if (request.type === 'inspect-signature' || request.type === 'analyze-signature') {
    if (request.contentIds !== null && (!Array.isArray(request.contentIds) || request.contentIds.length < 3 || request.contentIds.length > 256
      || new Set(request.contentIds).size !== request.contentIds.length
      || request.contentIds.some(id => typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)))) {
      throw new Error('Select 3–256 distinct complete content IDs from inspect-genomes, or null for all captured sources.');
    }
    if (!sameJson(request.options, resolveGenomicSignatureOptions(request.options))) throw new Error('Record all effective genomic signature settings explicitly.');
    if (request.type === 'analyze-signature' && !['none', 'json', 'tsv', 'matrix', 'fasta'].includes(String(request.outputFormat))) {
      throw new Error('Choose json, tsv, matrix or fasta for genomic signature export.');
    }
  }
  if (request.type === 'analyze-exact-repeat-source') {
    const source = parseTerminalExactRepeatSource(request.content as string);
    const options = resolveExactRepeatOptions(request.options as ExactRepeatOptions);
    validateExactRepeatSourceTopology(source.topology, options);
  }
  if (request.type === 'analyze-hgt') resolveHGTOptions(request.options as HGTOptions);
  if (request.type === 'fit-growth' && new TextEncoder().encode(request.content as string).length > 1_000_000) throw new Error('Plaque input exceeds 1,000,000 UTF-8 bytes.');
  if (request.type === 'fit-pfu-growth' && new TextEncoder().encode(request.content as string).length > 1_000_000) throw new Error('Corrected-PFU input exceeds 1,000,000 UTF-8 bytes.');
  if (request.type === 'fit-stability' && new TextEncoder().encode(request.content as string).length > 1_000_000) throw new Error('Inactivation input exceeds 1,000,000 UTF-8 bytes.');
  if (request.type === 'analyze-attachment' || request.type === 'analyze-excision') {
    if (!sameJson(request.options, resolveAttachmentOptions(request.options))) {
      throw new Error('Attachment/excision requests require an explicit flankLength.');
    }
  }
  if (request.type === 'inspect-rna' || request.type === 'analyze-rna') {
    if (request.contentId !== null && (typeof request.contentId !== 'string' || !/^[a-f0-9]{64}$/.test(request.contentId))) {
      throw new Error('Select a complete genome content ID from inspect-genomes, or null for a single-record input.');
    }
    if (request.geneId !== null && (!Number.isSafeInteger(request.geneId) || Number(request.geneId) < 1)) {
      throw new Error('Choose a positive captured CDS ID from inspect-rna, or null for genomic coordinates.');
    }
    if (request.type === 'analyze-rna') {
      if (!Number.isSafeInteger(request.start) || !Number.isSafeInteger(request.end)) throw new Error('RNA interval coordinates must be integers.');
      parseRNAInterval(String(Number(request.start) + 1), String(request.end), GENOME_IMPORT_LIMITS.bases, request.geneId !== null);
      if (request.strand !== '+' && request.strand !== '-' || request.geneId !== null && request.strand !== '+') {
        throw new Error('Choose an explicit genomic strand; CDS intervals use forward transcript order (+).');
      }
      if (!request.options || typeof request.options !== 'object' || Array.isArray(request.options)
        || Object.keys(request.options).sort().join('|') !== 'allowWobble|frame|includeSynonymousStress|minLoopSize|stepSize|windowSize') {
        throw new Error('Record every effective RNA pairing setting explicitly.');
      }
      const options = resolveRNAStructureOptions(request.options as RNAStructureOptions);
      if (!sameJson(request.options, options) || options.frame !== 0 || options.includeSynonymousStress && request.geneId === null) {
        throw new Error('RNA settings must be explicit; synonymous analysis requires an annotation-defined CDS frame.');
      }
    }
  }
  if (request.type === 'analyze-mosaic') {
    if (!sameJson(request.options, resolveMosaicRadarConfig(request.options as MosaicRadarConfig))) {
      throw new Error('Mosaic analysis requires all effective settings explicitly.');
    }
  }
  if (request.type === 'analyze-protein-structure') {
    if (!request.options || typeof request.options !== 'object' || Array.isArray(request.options)) throw new Error('Protein structure settings must be an object.');
    const keys = ['proteinId', 'chainLabelAsymId', 'contactScope', 'contactCutoffAngstrom', 'minSequenceSeparation'];
    if (Object.keys(request.options).some(key => !keys.includes(key))) throw new Error('Unknown protein structure setting.');
    // Exact source identities, numbers and defaults are resolved against the
    // validated reference before a worker is allocated.
    analysisJson(request.options);
  }
  if (request.type === 'replay' && (typeof request.exportAnalysis !== 'boolean' || !Number.isSafeInteger(request.repetitions) ||
    Number(request.repetitions) < 1 || Number(request.repetitions) > COMMAND_LIMITS.repetitions)) throw new Error('Invalid replay export/repetition options.');
  if (request.type === 'extract-result' && (!Number.isSafeInteger(request.execution) || Number(request.execution) < 1
    || Number(request.execution) > COMMAND_LIMITS.executions)) throw new Error('Choose a 1-based execution from inspect-results.');
  if ((request.type === 'replay-experiment' || request.type === 'analyze-experiment')
    && !['none', 'json', 'tsv', ...(request.type === 'replay-experiment' ? ['fasta'] : [])].includes(String(request.outputFormat))) {
    throw new Error('Experiment output must be none, json or tsv; supported attachment, excision and fitted ancestral replay also provide fasta.');
  }
  if (request.type === 'analyze-experiment') {
    if (request.contentId !== null && (typeof request.contentId !== 'string' || !/^[a-f0-9]{64}$/.test(request.contentId))) {
      throw new Error('Select a complete genome content ID from inspect-genomes, or null for a single-record input.');
    }
    validateTerminalAnalysis(request.analysis);
    if (request.analysis.method === 'pairwise-dot-plot' && request.contentId === null) {
      throw new Error('Pairwise analysis requires explicit row and column content IDs; file order never chooses axes.');
    }
  }
}
export async function executeTerminalResearchRequest(request: TerminalResearchRequest,
  progress: (value: ReplayProgress) => void = () => {}): Promise<TerminalResearchResult> {
  validateTerminalResearchRequest(request);
  request = structuredClone(request);
  if (request.type === 'inspect-signature' || request.type === 'analyze-signature') {
    const prepared = await prepareTerminalGenomicSignature(request);
    if (request.type === 'inspect-signature') return { type: 'signature-inspected', report: prepared.inspection };
    const { createGenomicSignatureExperiment, exportGenomicSignatureTsv, exportGenomicSignatureMatrixTsv, exportGenomicSignatureFasta } =
      await import('../../core/src/analysis/genomic-signature-experiment');
    const experiment = await createGenomicSignatureExperiment(prepared.sources, request.options);
    const recordJson = serializeAnalysisRecord(experiment.record);
    const exportText = request.outputFormat === 'none' ? null : request.outputFormat === 'json' ? recordJson
      : request.outputFormat === 'tsv' ? exportGenomicSignatureTsv(experiment)
        : request.outputFormat === 'matrix' ? exportGenomicSignatureMatrixTsv(experiment) : exportGenomicSignatureFasta(experiment);
    return { type: 'signature-analyzed', inputFileSha256: prepared.inspection.inputFileSha256,
      requestSha256: terminalGenomicSignatureRequestSha256(request), recordJson, exportText };
  }
  if (request.type === 'analyze-hgt') {
    const input = parseCompositionIslandInput(request.content);
    const { createCompositionIslandExperiment } = await import('../../comparison/src/hgt-tracer');
    const experiment = await createCompositionIslandExperiment(input, request.options);
    return { type: 'hgt-analyzed', inputFileSha256: hashText(request.content),
      requestSha256: terminalHGTRequestSha256(request), recordJson: serializeAnalysisRecord(experiment.record) };
  }
  if (request.type === 'analyze-exact-repeat-source') {
    const source = parseTerminalExactRepeatSource(request.content);
    const { createExactRepeatRecord } = await import('../../core/src/analysis/exact-repeat-pairs');
    const record = await createExactRepeatRecord(source.sequence, request.options, source);
    return { type: 'exact-repeats-analyzed', inputFileSha256: hashText(request.content),
      requestSha256: terminalExactRepeatRequestSha256(request), recordJson: serializeAnalysisRecord(record) };
  }
  if (request.type === 'analyze-attachment' || request.type === 'analyze-excision') {
    const input = parseTerminalAttachmentInput(request);
    const { reconstructAttachment, createAttachmentExperimentRecord, reconstructProphageExcision, createProphageExcisionRecord } =
      await import('../../core/src/analysis/prophage-excision');
    const record = input.format === 'phage-explorer-attachment-reconstruction'
      ? await createAttachmentExperimentRecord(input, reconstructAttachment(input, request.options))
      : await createProphageExcisionRecord(input, reconstructProphageExcision(input, request.options));
    return { type: 'attachment-analyzed', inputFileSha256: hashText(request.content),
      requestSha256: terminalAttachmentRequestSha256(request), recordJson: serializeAnalysisRecord(record) };
  }
  if (request.type === 'inspect-rna' || request.type === 'analyze-rna') {
    const prepared = await prepareTerminalRNA(request);
    if (request.type === 'inspect-rna') return { type: 'rna-inspected', report: prepared.inspection };
    const { executeRNAStructureRequest } = await import('../../core/src/analysis/rna-structure-experiment');
    const { record } = await executeRNAStructureRequest(prepared.analysisRequest!);
    return { type: 'rna-analyzed', inputFileSha256: hashText(request.content), requestSha256: terminalRNARequestSha256(request),
      genome: prepared.inspection.genome!, recordJson: serializeAnalysisRecord(record) };
  }
  if (request.type === 'inspect-protein-reference' || request.type === 'analyze-protein-structure') {
    const reference = await parseProteinReferenceBundle(JSON.parse(request.content));
    const inputFileSha256 = hashText(request.content);
    if (request.type === 'inspect-protein-reference') return { type: 'protein-reference-inspected',
      report: terminalProteinReferenceInspection(reference, inputFileSha256) };
    const options = resolveProteinStructureOptions(reference, request.options);
    const { createProteinStructureExperiment } = await import('../../core/src/analysis/tail-fiber-structure');
    const experiment = await createProteinStructureExperiment(reference, options);
    return { type: 'protein-structure-analyzed', inputFileSha256,
      requestSha256: terminalProteinStructureRequestSha256({ content: request.content, options }),
      recordJson: serializeAnalysisRecord(experiment.record) };
  }
  if (request.type === 'inspect-mosaic' || request.type === 'analyze-mosaic') {
    const dataset = parseMosaicDataset(request.content);
    const inputFileSha256 = hashText(request.content);
    if (request.type === 'inspect-mosaic') return { type: 'mosaic-inspected', report: terminalMosaicInspection(dataset, inputFileSha256) };
    const { createMosaicExperiment } = await import('../../core/src/analysis/recombination-radar');
    const experiment = await createMosaicExperiment(dataset, request.options);
    return { type: 'mosaic-analyzed', inputFileSha256, requestSha256: terminalMosaicRequestSha256(request),
      recordJson: serializeAnalysisRecord(experiment.record) };
  }
  if (request.type === 'inspect-results' || request.type === 'extract-result') {
    const archive = await parseWorkflowResults(request.content), inputArchiveSha256 = hashText(request.content);
    return request.type === 'inspect-results'
      ? { type: 'results-inspected', report: terminalResultsInspection(archive, inputArchiveSha256) }
      : { type: 'result-extracted', ...terminalResultExtraction(archive, inputArchiveSha256, request.execution) };
  }
  if (request.type === 'fit-pfu-growth') {
    const { createGrowthCurveRecord } = await import('../../core/src/analysis/one-step-growth');
    const record = await createGrowthCurveRecord(request.content);
    return { type: 'growth-fitted', inputFileSha256: hashText(request.content), recordJson: serializeAnalysisRecord(record) };
  }
  if (request.type === 'fit-stability') {
    const { createInactivationRecord } = await import('../../core/src/analysis/virion-stability');
    const record = await createInactivationRecord(request.content);
    return { type: 'stability-fitted', inputFileSha256: hashText(request.content), recordJson: serializeAnalysisRecord(record) };
  }
  if (request.type === 'fit-growth') {
    const { createPlaqueGrowthRecord } = await import('../../core/src/analysis/plaque-growth');
    const record = await createPlaqueGrowthRecord(request.content);
    return { type: 'growth-fitted', inputFileSha256: hashText(request.content), recordJson: serializeAnalysisRecord(record) };
  }
  if (request.type === 'inspect-genomes' || request.type === 'analyze-experiment') {
    const { importLocalGenomes } = await import('../../core/src/genome-import');
    // Same normalization, annotation parsing and content IDs as browser import.
    // The input is text, never a path to be opened by the worker.
    const { genomes } = await importLocalGenomes({ name: 'workflow-input', text: request.content });
    const inputFileSha256 = hashText(request.content);
    if (request.type === 'inspect-genomes') return { type: 'genomes-inspected', report: {
      format: 'phage-explorer-genome-inspection', version: 1, headless: true,
      inputFileSha256, genomes: genomes.map(genomeSummary),
    } };
    const selectedId = request.contentId;
    const matches = selectedId === null ? genomes : genomes.filter(g => g.phage.localGenome!.contentId === selectedId);
    if (matches.length !== 1) throw new Error('Select exactly one genome with --record CONTENT_ID from inspect-genomes; missing, stale or ambiguous selections are not analyzed.');
    const genome = matches[0];
    const columnId = request.analysis.method === 'pairwise-dot-plot' ? request.analysis.columnContentId : null;
    const comparison = columnId === null ? undefined : genomes.find(g => g.phage.localGenome!.contentId === columnId);
    if (request.analysis.method === 'pairwise-dot-plot' && !comparison) {
      throw new Error('The selected comparison genome is missing or changed. Select its full content ID from inspect-genomes.');
    }
    let record: AnalysisRecord;
    let table: (record: AnalysisRecord) => string;
    let interpretation: string;
    let summary: TerminalSequenceSummary | undefined;
    if (request.analysis.method === 'dot-plot') {
      const { createDotPlotExperiment, exportDotPlotExperimentTsv } = await import('../../core/src/analysis/dot-plot');
      record = (await createDotPlotExperiment({ sequence: genome.sequence, accession: genome.phage.accession, source: 'local' },
        { bins: request.analysis.bins, ...(request.analysis.window === null ? {} : { window: request.analysis.window }) })).record;
      table = exportDotPlotExperimentTsv;
      interpretation = 'Dot plots sample linear windows, including for circular records; no origin wrapping.';
    } else if (request.analysis.method === 'pairwise-dot-plot') {
      const { createPairwiseDotPlotExperiment, exportPairwiseDotPlotExperimentTsv } = await import('../../core/src/analysis/dot-plot');
      record = (await createPairwiseDotPlotExperiment(
        { sequence: genome.sequence, accession: genome.phage.accession, source: 'local' },
        { sequence: comparison!.sequence, accession: comparison!.phage.accession, source: 'local' },
        { bins: request.analysis.bins, ...(request.analysis.window === null ? {} : { window: request.analysis.window }) })).record;
      table = exportPairwiseDotPlotExperimentTsv;
      interpretation = 'The selected record is row/Y and the comparison record is column/X. Linear sampled windows use a common length fitting both genomes, even for circular records; no origin wrapping. Coverage is counted independently for each axis, not inferred from the cross-genome diagonal. Scores are not alignments or variant calls.';
    } else if (request.analysis.method === 'annotated-codon-bias') {
      record = (await executeAnnotatedCodonBiasRequest(annotatedCodonRequestForGenome(genome))).record;
      table = exportAnnotatedCodonBiasTsv;
      summary = terminalSequenceSummary(record);
      interpretation = 'Counts use supported annotated CDS transcripts, joined segments, strand, codon_start and declared translation tables. Recorded initiators and terminal stops are excluded. Unsupported annotations retain exclusion reasons; unannotated inputs have zero CDS coverage. Genetic-code groups remain separate; Wright Nc is available only for tables 1/11 with sufficient observed degeneracy-class evidence. These descriptive counts do not measure expression or host adaptation.';
    } else if (request.analysis.method === 'periodicity') {
      record = (await executePeriodicityRequest(periodicityRequestForGenome(genome, request.analysis))).record;
      table = exportPeriodicityTsv;
      summary = terminalSequenceSummary(record);
      interpretation = 'Complete linear windows only, including for circular inputs; requested windows larger than the source produce no cells. Insufficient resolved-pair coverage is null, while valid anticorrelation is clipped to zero. Means exclude unavailable windows. These uncentered binary composition scores can be high in a homogeneous sequence; lag peaks are not exact repeats or evidence of a biological mechanism. Candidate retention caps merged intervals only; every matrix score and pair count remains in JSON/TSV.';
    } else if (request.analysis.method === 'gc-skew') {
      const { createGCSkewRecord, exportGCSkewTsv } = await import('../../core/src/analysis/gc-skew');
      record = await createGCSkewRecord(genome.sequence,
        { windowSize: request.analysis.windowSize, stepSize: request.analysis.stepSize }, { accession: genome.phage.accession, source: 'local' });
      table = exportGCSkewTsv;
      summary = terminalSequenceSummary(record);
      interpretation = 'Complete linear windows only, including for circular inputs. Zero-GC windows have unavailable (null) skew, not a measured zero. Cumulative values are inclusive per-base G-minus-C counts, not a sum of ratios. Extrema are composition candidates, not experimentally established replication locations.';
    } else if (request.analysis.method === 'exact-repeats') {
      const declared = genome.phage.localGenome!.topology;
      if (declared !== 'unknown' && declared !== request.analysis.topology) {
        throw new Error('Requested repeat topology conflicts with the selected source metadata. No topology change is inferred.');
      }
      const { createExactRepeatRecord, exportExactRepeatPairsTsv } = await import('../../core/src/analysis/exact-repeat-pairs');
      record = await createExactRepeatRecord(genome.sequence,
        { armLength: request.analysis.armLength, maxGap: request.analysis.maxGap, maxPairs: request.analysis.maxPairs,
          topology: request.analysis.topology }, { accession: genome.phage.accession, source: 'local' });
      table = exportExactRepeatPairsTsv;
      const search = record.fields.search.value as unknown as ExactRepeatScan['search'];
      summary = terminalSequenceSummary(record);
      interpretation = `Unsampled fixed-length non-overlapping direct and inverted pairs; not maximal repeats or biological structure predictions. ${declared === 'unknown'
        ? 'Source topology was unknown; the explicit requested topology is an assumption.' : 'Explicit topology agrees with source metadata.'} ${search.complete
        ? 'Search completed for these parameters.' : 'Output is a truncated ordered prefix; it is not an exhaustive result.'} Circular ends may exceed genome length; TSV retains the wrapped arm segments.`;
    } else {
      const declared = genome.phage.localGenome!.topology;
      if (declared !== 'unknown' && declared !== request.analysis.topology) {
        throw new Error('Requested digest topology conflicts with the selected source metadata. This command does not simulate topology changes.');
      }
      const { createRestrictionDigestRecord, exportRestrictionDigestTsv } = await import('../../core/src/analysis/restriction-digest');
      record = await createRestrictionDigestRecord(genome.sequence,
        { enzymes: request.analysis.enzymes, topology: request.analysis.topology }, { accession: genome.phage.accession, source: 'local' });
      table = exportRestrictionDigestTsv;
      interpretation = `Ideal complete digestion, not measured gel mobility. ${declared === 'unknown'
        ? 'Source topology was unknown; the explicit requested topology is an assumption.'
        : 'Explicit topology agrees with the source annotation.'} Empty enzyme selection is an uncut control; unresolved bases are not cut evidence.`;
    }
    return { type: 'experiment-analyzed', report: {
      format: 'phage-explorer-experiment-analysis', version: 1, headless: true,
      inputFileSha256, requestSha256: terminalAnalysisRequestSha256(request), genome: genomeSummary(genome),
      ...(comparison ? { comparison: genomeSummary(comparison) } : {}),
      ...(summary ? { summary } : {}),
      method: record.method, parameters: record.parameters, cacheKey: record.cacheKey, resultId: record.resultId,
      interpretation: `Fresh computation from locally parsed DNA, not replay verification or biological validation. Whitespace/case normalization follows the shared importer. ${interpretation}`,
    }, ...(request.analysis.method === 'periodicity' || request.analysis.method === 'annotated-codon-bias'
      ? { recordJson: serializeAnalysisRecord(record) } : {}),
    exportText: request.outputFormat === 'json' ? serializeAnalysisRecord(record)
      : request.outputFormat === 'tsv' ? table(record) : null };
  }
  if (request.type === 'replay-experiment') {
    const { replayAnalysisRecord } = await import('../../core/src/analysis-replay');
    const { record: fresh, inputSha256, exportText } = await replayAnalysisRecord(request.content, request.outputFormat);
    return { type: 'experiment-replayed', report: {
      format: 'phage-explorer-experiment-replay', version: 1, verified: true, headless: true,
      inputRecordSha256: inputSha256,
      method: fresh.method, cacheKey: fresh.cacheKey, resultId: fresh.resultId,
      inputs: fresh.inputs.map(({ id, accession, source, sha256 }) => ({ id, accession, source, sha256 })),
      interpretation: 'Fresh numerical replay of the embedded inputs, parameters and reference definitions; not independent source authentication or biological validation.',
    }, exportText };
  }
  // A standalone sequence experiment does not initialize command adapters,
  // genome imports or unrelated scientific methods.
  const { inspectResearchTape, replayResearchTape, recordResearchPlan, replayResearchResults } = await import('./research-replay');
  if (request.type === 'replay-results') return { type: 'results-replayed', inputArchiveSha256: hashText(request.content),
    ...await replayResearchResults(request.content, { onProgress: progress }) };
  if (request.type === 'record') return { type: 'recorded', ...await recordResearchPlan(request.content,
    { onProgress: progress, captureResults: request.captureResults }) };
  if (request.type === 'inspect') return { type: 'inspection', inspection: await inspectResearchTape(request.content) };
  const result = await replayResearchTape(request.content, { repetitions: request.repetitions, onProgress: progress, captureResults: request.captureResults });
  if (request.exportAnalysis && !result.lastAnalysis) throw new Error('The verified workflow contains no analysis to export; omit --output for navigation-only replay.');
  return { type: 'replayed', report: result.report,
    ...(result.allResultsJson === undefined ? {} : { allResultsJson: result.allResultsJson }),
    analysisJson: request.exportAnalysis ? serializeAnalysisRecord(result.lastAnalysis!) : null };
}

if (!isMainThread && parentPort) {
  const port = parentPort;
  port.once('message', (request: TerminalResearchRequest) => {
    void executeTerminalResearchRequest(request, progress => port.postMessage({ type: 'progress', progress } satisfies TerminalResearchMessage))
      .then(result => port.postMessage(result))
      .catch(cause => port.postMessage({ type: 'error', message: cause instanceof Error ? cause.message : 'Terminal research worker failed.' } satisfies TerminalResearchMessage))
      .finally(() => port.close());
  });
}
