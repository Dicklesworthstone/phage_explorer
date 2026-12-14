/** Content-bound adapters for canonical research actions; not a second keyboard registry. */
import type { AnalysisRecord, GenomeInput, GenomeImportResult, LocalGenome, LocalGenomeView } from '@phage-explorer/core';
import { analysisJson, parseAnalysisRecord, serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { exportLocalGenomeBundle, isAnnotatedGenomeSource } from '../../../core/src/genome-import';
import { inspectCodonReferenceInput, referenceCodonMethod, referenceGenomeFromPhage,
  type ReferenceCodonOptions, type ZeroCountReplacement } from '../../../core/src/analysis/codon-reference';
import { EXACT_REPEAT_METHOD, CIRCULAR_EXACT_REPEAT_METHOD, resolveExactRepeatOptions, validateExactRepeatSourceTopology, type ResolvedExactRepeatOptions } from '../../../core/src/analysis/exact-repeat-pairs';
import { GC_SKEW_METHOD, resolveGCSkewOptions, type ResolvedGCSkewOptions } from '../../../core/src/analysis/gc-skew';
import { DOT_PLOT_METHOD, PAIRWISE_DOT_PLOT_METHOD, DOT_PLOT_EXPERIMENT_LIMITS } from '../../../core/src/analysis/dot-plot';
import { parseRestrictionDigestRecord, resolveRestrictionDigestOptions, type RestrictionDigestOptions } from '../../../core/src/analysis/restriction-digest';
import { extractGeneSequence, matchHostProfile, CANDIDATE_HOST_PROFILES, CODON_ADAPTATION_METHOD,
  CODON_ADAPTATION_REFERENCES, codonAdaptationParameters } from '../../../core/src/analysis/codon-pair-adaptation';
import { resolveRNAStructureOptions, RNA_STRUCTURE_LIMITS, type RNAStructureOptions } from '../../../core/src/analysis/rna-structure';
import { resolveNonBDNAOptions, validateNonBDNARequest, parseNonBDNARecord,
  type NonBDNAOptions, type NonBDNARequest } from '../../../core/src/analysis/non-b-dna';
import { parseRNAStructureRecord, validateRNAStructureRequest, type RNAStructureRequest } from '../../../core/src/analysis/rna-structure-experiment';
import { MOSAIC_METHOD, MOSAIC_LIMITS, resolveMosaicRadarConfig, validateMosaicDataset,
  type MosaicDataset, type MosaicRadarConfig, type MosaicSequenceInput } from '../../../core/src/analysis/recombination-radar';
import { SPACER_METHOD, parseSpacerLibrary, validateSpacerGenome, resolveSpacerOptions, spacerRecordReferences,
  type SpacerGenome, type SpacerLibrary, type SpacerSearchOptions } from '../../../core/src/analysis/spacer-reference';
import { COMMAND_LIMITS, CommandSession, commandValuesEqual, parseCommandTape, type CommandValue, type CommandAdapter } from '../../../core/src/command-session';
import { WORKFLOW_RESULTS_LIMITS, WorkflowResultCollector, parseWorkflowResults, serializeWorkflowResults, workflowResultIndex,
  type WorkflowResults } from '../../../core/src/workflow-results';
import { resolveAlignmentGraphOptions, validatePangenomeInput, type AlignmentGraphOptions } from '../../../core/src/analysis/alignment-pangenome';
import { phylogenyMethod, PHYLOGENY_LIMITS, resolvePhylogenyOptions,
  type PhylogenyOptions, type PangenomePhylogenySource } from '../../../core/src/analysis/aligned-phylogeny';
import { pangenomeRequestFromLocalGenomes, type PangenomeRequest } from '../workers/PangenomeSession';
import { parseRepeatReplay } from '../workers/analysis-evidence';
import { GENOME_COMPARISON_METHOD, GENOME_COMPARISON_LIMITS, resolveGenomeComparisonOptions,
  type ComparisonGenomeInput, type GenomeComparisonOptions } from '../../../comparison/src/comparison-experiment';
import { SYNTENY_EXPERIMENT_METHOD, SYNTENY_EXPERIMENT_PARAMETERS, validateSyntenyInput,
  type SyntenyExperimentInput } from '../../../comparison/src/synteny-experiment';
import { GENOMIC_SIGNATURE_METHOD, GENOMIC_SIGNATURE_LIMITS, resolveGenomicSignatureOptions, validateGenomicSignatureSources,
  type GenomicSignatureOptions, type ResolvedGenomicSignatureSource } from '../../../core/src/analysis/genomic-signature-experiment';

export interface ResearchView extends LocalGenomeView { geneId: number | null }
export interface ResearchActionIds { view: string; repeats: string; codons: string; pangenome?: string; phylogeny?: string; gcSkew?: string; dotPlot?: string; comparison?: string; synteny?: string; digest?: string; mosaic?: string; spacers?: string; rna?: string; nonB?: string; experiment?: string; signaturePca?: string }
export interface ResearchGenomicSignatureParameters {
  contentIds: string[];
  options: GenomicSignatureOptions;
}
export interface ResearchPangenomeParameters {
  contentIds: string[];
  options: AlignmentGraphOptions;
  /** Annotation input is another content-bound member of the same private bundle. */
  annotation: { contentId: string; geneIds: number[] | null } | null;
}
export type ResearchPangenomeRequest = Extract<PangenomeRequest, { kind: 'analyze' | 'annotate' }>;
/** One bounded command reconstructs its exact parent; it never depends on an
 * open graph, a previous command's mutable output or an implicit homology claim.
 */
export interface ResearchPhylogenyParameters {
  pangenome: ResearchPangenomeParameters;
  name: string;
  reference: string;
  options: PhylogenyOptions;
}
export interface ResearchEnvironment {
  genomes: () => readonly LocalGenome[];
  bundle: () => string;
  parseBundle: (content: string, signal: AbortSignal) => Promise<GenomeImportResult>;
  currentView: () => ResearchView | null;
  applyView: (view: ResearchView, signal: AbortSignal) => Promise<void>;
  repeats: (genome: LocalGenome, options: { minLength: number; maxGap: number }, signal: AbortSignal) => Promise<AnalysisRecord>;
  exactRepeats?: (genome: LocalGenome, options: ResolvedExactRepeatOptions, signal: AbortSignal) => Promise<AnalysisRecord>;
  codons: (genome: LocalGenome, geneId: number | null, signal: AbortSignal) => Promise<AnalysisRecord>;
  referenceCodons?: (genome: LocalGenome, referenceText: string, options: Required<ReferenceCodonOptions>, signal: AbortSignal) => Promise<AnalysisRecord>;
  pangenome?: (request: ResearchPangenomeRequest, signal: AbortSignal) => Promise<AnalysisRecord>;
  phylogeny?: (source: PangenomePhylogenySource, options: PhylogenyOptions, signal: AbortSignal) => Promise<AnalysisRecord>;
  gcSkew?: (genome: LocalGenome, options: ResolvedGCSkewOptions, signal: AbortSignal) => Promise<AnalysisRecord>;
  dotPlot?: (genome: LocalGenome, comparison: LocalGenome | null, options: { bins: number; window: number }, signal: AbortSignal) => Promise<AnalysisRecord>;
  comparison?: (genomeA: ComparisonGenomeInput, genomeB: ComparisonGenomeInput, options: GenomeComparisonOptions, signal: AbortSignal) => Promise<AnalysisRecord>;
  synteny?: (input: SyntenyExperimentInput, signal: AbortSignal) => Promise<AnalysisRecord>;
  signaturePca?: (sources: ResolvedGenomicSignatureSource[], options: GenomicSignatureOptions, signal: AbortSignal) => Promise<AnalysisRecord>;
  digest?: (genome: LocalGenome, options: RestrictionDigestOptions, signal: AbortSignal) => Promise<AnalysisRecord>;
  mosaic?: (dataset: MosaicDataset, options: Required<MosaicRadarConfig>, signal: AbortSignal) => Promise<AnalysisRecord>;
  spacers?: (genome: SpacerGenome, library: SpacerLibrary, options: SpacerSearchOptions, signal: AbortSignal) => Promise<AnalysisRecord>;
  rna?: (request: RNAStructureRequest, signal: AbortSignal) => Promise<AnalysisRecord>;
  nonB?: (request: NonBDNARequest, signal: AbortSignal) => Promise<AnalysisRecord>;
  /** Recompute through the shared standalone dispatcher in an owned worker. */
  experiment?: (recordJson: string, signal: AbortSignal) => Promise<AnalysisRecord>;
}
/** Captured experiments carry their own exact inputs, settings and references.
 * No filename, network lookup, nested command tape or mutable explorer state is
 * interpreted. The original JSON remains byte-for-byte in the recorded command.
 */
export interface ResearchExperimentParameters { recordJson: string }
export function validateResearchExperiment(value: CommandValue): void {
  fields(value, ['recordJson']);
  if (typeof value.recordJson !== 'string' || !value.recordJson.trim()
    || value.recordJson.length > COMMAND_LIMITS.bytes
    || new TextEncoder().encode(value.recordJson).length > COMMAND_LIMITS.bytes) {
    throw new Error('Supply a complete captured analysis JSON within the 10 MiB workflow limit.');
  }
  // Reuse the existing synchronous shape/bounds check. Checksums and numerical
  // recomputation remain mandatory in prepare; inspection never certifies them.
  serializeAnalysisRecord(JSON.parse(value.recordJson.replace(/^\uFEFF/, '')) as AnalysisRecord);
}
/** Whole-genome motif scans bind all effective settings and their captured source. */
export interface ResearchNonBParameters { contentId: string; options: NonBDNAOptions }
export function validateResearchNonB(value: CommandValue): void {
  fields(value, ['contentId', 'options']); contentId(value.contentId);
  const options = resolveNonBDNAOptions(value.options);
  if (!commandValuesEqual(value.options, options)) throw new Error('Record every effective non-B DNA setting explicitly.');
}
export function researchNonBParameters(id: string, options: unknown = {}): ResearchNonBParameters {
  const value = { contentId: id, options: resolveNonBDNAOptions(options) };
  validateResearchNonB(analysisJson(value)); return value;
}
export function researchNonBRequest(genome: LocalGenome, parameters: ResearchNonBParameters): NonBDNARequest {
  validateResearchNonB(analysisJson(parameters));
  if (genome.phage.localGenome?.contentId !== parameters.contentId) throw new Error('Non-B DNA source identity differs from the recorded genome.');
  return validateNonBDNARequest({ sequence: genome.sequence, source: {
    name: genome.phage.name, accession: genome.phage.accession, source: 'local',
  }, options: parameters.options });
}
/** Bind an interval to the exact bundled genome and annotation. Coordinates are
 * zero-based, half-open in the genome or the extracted CDS transcript. The
 * source label and interval sequence are derived, never supplied by a tape.
 */
export interface ResearchRNAParameters {
  contentId: string;
  geneId: number | null;
  start: number;
  end: number;
  strand: '+' | '-';
  options: Required<RNAStructureOptions>;
}
export function validateResearchRNA(value: CommandValue): void {
  fields(value, ['contentId', 'geneId', 'start', 'end', 'strand', 'options']);
  contentId(value.contentId); geneId(value.geneId);
  integer(value.start, 0, 4999999); integer(value.end, 1, 5000000);
  if (Number(value.end) <= Number(value.start) || Number(value.end) - Number(value.start) > RNA_STRUCTURE_LIMITS.sequenceBases) {
    throw new Error('Record a nonempty RNA interval of at most 6,000 bases.');
  }
  if (value.strand !== '+' && value.strand !== '-') throw new Error('Record an explicit RNA interval strand.');
  if (value.geneId !== null && (value.strand !== '+' || Number(value.start) % 3 !== 0)) {
    throw new Error('CDS RNA intervals use transcript order and begin at a codon boundary.');
  }
  const options = resolveRNAStructureOptions(value.options as unknown as RNAStructureOptions);
  if (!commandValuesEqual(value.options, options)) throw new Error('Record every effective RNA pairing setting explicitly.');
  if (options.frame !== 0 || options.includeSynonymousStress && value.geneId === null) {
    throw new Error('Synonymous RNA scores require a selected CDS in its annotation-defined frame.');
  }
}
export function researchRNAParameters(id: string, selection: Omit<ResearchRNAParameters, 'contentId' | 'options'>,
  options: RNAStructureOptions): ResearchRNAParameters {
  const value = { contentId: id, ...selection, options: resolveRNAStructureOptions(options) };
  validateResearchRNA(analysisJson(value));
  return value;
}
export function researchRNASource(genome: LocalGenome, selected: number | null): {
  sequence: string; gene: string | null; synonymousSupported: boolean;
} {
  geneId(selected);
  const gene = selected === null ? null : genome.phage.genes.find(item => item.id === selected && item.type === 'CDS');
  if (selected !== null && !gene) throw new Error('The selected RNA CDS is unavailable in this exact annotation snapshot.');
  const sequence = gene ? extractGeneSequence(gene, genome.sequence, [1, 4, 11, 15, 25]) : genome.sequence;
  if (!sequence) throw new Error('The selected RNA CDS has unsupported coordinates, codon_start or genetic code.');
  const table = String(gene?.qualifiers?.transl_table ?? 1);
  const exceptional = ['transl_except', 'pseudo', 'pseudogene', 'exception', 'ribosomal_slippage', 'trans_splicing', 'artificial_location']
    .some(key => gene?.qualifiers?.[key] !== undefined);
  return { sequence, gene: gene ? `${gene.id}:${gene.locusTag ?? gene.name ?? 'CDS'}` : null,
    synonymousSupported: gene !== null && gene !== undefined && ['1', '11'].includes(table) && !exceptional };
}
export function researchRNARequest(genome: LocalGenome, parameters: ResearchRNAParameters): RNAStructureRequest {
  validateResearchRNA(analysisJson(parameters));
  if (genome.phage.localGenome?.contentId !== parameters.contentId) throw new Error('RNA source differs from the recorded genome identity.');
  const source = researchRNASource(genome, parameters.geneId);
  if (parameters.options.includeSynonymousStress && !source.synonymousSupported) {
    throw new Error('Synonymous RNA scores require table 1 or 11 CDS without exceptional or pseudogene annotations. Disable synonymous analysis to inspect pairing only.');
  }
  return validateRNAStructureRequest({ sequence: source.sequence.slice(parameters.start, parameters.end),
    source: { name: genome.phage.name, accession: genome.phage.accession, source: 'local',
      coordinateSystem: source.gene ? 'cds-transcript' : 'genome-forward', sourceLength: source.sequence.length,
      start: parameters.start, end: parameters.end, strand: parameters.strand,
      gene: source.gene },
    options: parameters.options });
}
/** Embed the exact reference library and every effective search setting. Host
 * labels, filenames and future defaults cannot stand in for recorded evidence.
 */
export interface ResearchSpacerParameters {
  contentId: string;
  libraryText: string;
  topology: SpacerGenome['topology'];
  hostId: string | null;
  maxMismatches: number;
}
export function validateResearchSpacers(value: CommandValue): void {
  fields(value, ['contentId', 'libraryText', 'topology', 'hostId', 'maxMismatches']);
  contentId(value.contentId);
  if (value.topology !== 'linear' && value.topology !== 'circular' && value.topology !== 'unknown') throw new Error('Record explicit spacer-search topology.');
  if (typeof value.libraryText !== 'string') throw new Error('Supply embedded spacer-library JSON, not a reference path.');
  const library = parseSpacerLibrary(value.libraryText);
  const options = { hostId: value.hostId, maxMismatches: value.maxMismatches };
  const resolved = resolveSpacerOptions(options as unknown as SpacerSearchOptions);
  if (!commandValuesEqual(options, resolved)) throw new Error('Record all effective spacer settings explicitly.');
  if (resolved.hostId !== null && !library.hosts.some(host => host.id === resolved.hostId)) {
    throw new Error('Selected host is absent from the recorded spacer library.');
  }
}
export function researchSpacerParameters(id: string, libraryText: string, topology: SpacerGenome['topology'],
  options: Partial<SpacerSearchOptions> = {}): ResearchSpacerParameters {
  const value = { contentId: id, libraryText, topology, ...resolveSpacerOptions(options) };
  validateResearchSpacers(analysisJson(value));
  return value;
}
export function researchSpacerGenome(genome: LocalGenome, topology: SpacerGenome['topology']): SpacerGenome {
  const sourceTopology = genome.phage.localGenome?.topology;
  if (!sourceTopology) throw new Error('Spacer workflows require a bundled local genome.');
  if (sourceTopology !== 'unknown' && sourceTopology !== topology) throw new Error('Recorded spacer topology conflicts with the source annotation.');
  return validateSpacerGenome({ name: genome.phage.name, accession: genome.phage.accession, sequence: genome.sequence,
    topology, source: 'local' });
}
/** Store source genomes once in the workflow bundle. Each command selects exact
 * complete inputs and effective settings; replay never consults a catalogue.
 */
export interface ResearchMosaicParameters {
  queryContentId: string;
  referenceContentIds: string[];
  options: Required<MosaicRadarConfig>;
}
export function researchMosaicParameters(queryContentId: string, referenceContentIds: readonly string[],
  options: MosaicRadarConfig = {}): ResearchMosaicParameters {
  const value = { queryContentId, referenceContentIds: [...referenceContentIds].sort(), options: resolveMosaicRadarConfig(options) };
  validateResearchMosaic(analysisJson(value));
  return value;
}
export function validateResearchMosaic(value: CommandValue): void {
  fields(value, ['queryContentId', 'referenceContentIds', 'options']); contentId(value.queryContentId);
  const ids = value.referenceContentIds;
  if (!Array.isArray(ids) || ids.length > MOSAIC_LIMITS.references || new Set(ids).size !== ids.length
    || ids.includes(value.queryContentId)) throw new Error('Choose at most 30 distinct reference genomes, excluding the query.');
  ids.forEach(contentId);
  if (!commandValuesEqual(ids, [...ids].sort())) throw new Error('Record reference content IDs in canonical order.');
  if (!commandValuesEqual(value.options, resolveMosaicRadarConfig(value.options as unknown as MosaicRadarConfig))) {
    throw new Error('Record all effective mosaic settings explicitly.');
  }
}
export function researchMosaicDataset(genomes: readonly LocalGenome[], parameters: ResearchMosaicParameters): MosaicDataset {
  validateResearchMosaic(analysisJson(parameters));
  const source = (id: string): MosaicSequenceInput => {
    const matches = genomes.filter(genome => genome.phage.localGenome?.contentId === id);
    if (matches.length !== 1) throw new Error('Every mosaic source must identify exactly one bundled genome.');
    const genome = matches[0];
    return { id: `local-${id}`, label: `${genome.phage.name.slice(0, 180)} [${id}]`, accession: genome.phage.accession,
      sequence: genome.sequence, source: 'local', sourceDescription: 'Complete imported genome from the recorded workflow bundle.',
      sourceReference: null, sourceLicense: null, sourceStart: 0, sourceLength: genome.sequence.length };
  };
  return validateMosaicDataset({ format: 'phage-explorer-mosaic-dataset', version: 1, name: 'Workflow mosaic reference panel',
    query: source(parameters.queryContentId), references: parameters.referenceContentIds.map(source), excludedReferences: [] });
}
/** A null comparison selects the self method. An explicit second ID, even the
 * same ID, selects the ordered pairwise method; the axes must never be sorted.
 * Window size is resolved before dispatch so future defaults cannot alter replay.
 */
export interface ResearchDotPlotParameters {
  contentId: string; comparisonContentId: string | null; bins: number; window: number;
}
export function validateResearchDotPlot(value: CommandValue): void {
  fields(value, ['contentId', 'comparisonContentId', 'bins', 'window']);
  contentId(value.contentId);
  if (value.comparisonContentId !== null) contentId(value.comparisonContentId);
  integer(value.bins, 1, DOT_PLOT_EXPERIMENT_LIMITS.bins);
  integer(value.window, 1, DOT_PLOT_EXPERIMENT_LIMITS.bases);
}
/** Ordered complete inputs, including their captured annotation/codon evidence.
 * A self comparison is an explicit two-input control, never an implicit default.
 */
export interface ResearchComparisonParameters {
  contentId: string; comparisonContentId: string; options: GenomeComparisonOptions;
}
export function validateResearchComparison(value: CommandValue): void {
  fields(value, ['contentId', 'comparisonContentId', 'options']);
  contentId(value.contentId); contentId(value.comparisonContentId);
  const options = resolveGenomeComparisonOptions(value.options);
  if (!commandValuesEqual(value.options, options)) throw new Error('Record every effective genome comparison setting explicitly.');
}
export function researchComparisonParameters(id: string, comparisonId: string,
  options: Partial<GenomeComparisonOptions> = {}): ResearchComparisonParameters {
  const value = { contentId: id, comparisonContentId: comparisonId, options: resolveGenomeComparisonOptions(options) };
  validateResearchComparison(analysisJson(value));
  return value;
}
export function researchComparisonGenome(genome: LocalGenome): ComparisonGenomeInput {
  if (genome.sequence.length > GENOME_COMPARISON_LIMITS.sequenceBases || genome.phage.genes.length > GENOME_COMPARISON_LIMITS.genes) {
    throw new Error('Complete workflow comparisons allow at most 1,000,000 bases and 20,000 annotations per captured genome.');
  }
  return structuredClone({ phage: { id: genome.phage.id, name: genome.phage.name, accession: genome.phage.accession },
    source: 'local' as const, sequence: genome.sequence, genes: genome.phage.genes, codonUsage: genome.phage.codonUsage });
}
/** Annotation order and duplicate gene/CDS rows are part of the input. Never
 * sort, select a different catalog revision, or substitute sequence homology.
 */
export interface ResearchSyntenyParameters {
  contentId: string; comparisonContentId: string; settings: typeof SYNTENY_EXPERIMENT_PARAMETERS;
}
export function validateResearchSynteny(value: CommandValue): void {
  fields(value, ['contentId', 'comparisonContentId', 'settings']);
  contentId(value.contentId); contentId(value.comparisonContentId);
  if (!commandValuesEqual(value.settings, SYNTENY_EXPERIMENT_PARAMETERS)) {
    throw new Error('Record the supported annotation-order synteny settings explicitly.');
  }
}
export function researchSyntenyParameters(id: string, comparisonId: string): ResearchSyntenyParameters {
  const value = { contentId: id, comparisonContentId: comparisonId, settings: { ...SYNTENY_EXPERIMENT_PARAMETERS } };
  validateResearchSynteny(analysisJson(value));
  return value;
}
export function researchSyntenyInput(query: LocalGenome, reference: LocalGenome): SyntenyExperimentInput {
  const descriptor = (genome: LocalGenome) => {
    if (!genome.phage.localGenome) throw new Error('Synteny workflows require captured local annotation sources.');
    return { id: genome.phage.id, name: genome.phage.name, accession: genome.phage.accession,
      length: genome.sequence.length, source: 'local' as const,
      contentId: genome.phage.localGenome.contentId, annotationMetadata: null };
  };
  return validateSyntenyInput({ query: descriptor(query), reference: descriptor(reference),
    genesQuery: query.phage.genes, genesReference: reference.phage.genes });
}
export interface ResearchDigestParameters extends RestrictionDigestOptions { contentId: string }
export function researchDigestParameters(id: string, options: RestrictionDigestOptions): ResearchDigestParameters {
  const value = { contentId: id, ...resolveRestrictionDigestOptions(options) };
  validateResearchDigest(analysisJson(value));
  return value;
}
export function validateResearchDigest(value: CommandValue): void {
  fields(value, ['contentId', 'enzymes', 'topology']); contentId(value.contentId);
  const options = resolveRestrictionDigestOptions({ enzymes: value.enzymes, topology: value.topology });
  if (!commandValuesEqual(value.enzymes, options.enzymes)) throw new Error('Record sorted, distinct catalog enzyme names.');
}
export interface ResearchGCSkewParameters extends ResolvedGCSkewOptions { contentId: string }
export function validateResearchGCSkew(value: CommandValue): void {
  fields(value, ['contentId', 'windowSize', 'stepSize']); contentId(value.contentId);
  integer(value.windowSize, 1, 1000000); integer(value.stepSize, 1, 5000000);
  resolveGCSkewOptions({ windowSize: value.windowSize as number, stepSize: value.stepSize as number });
}
export interface ResearchExactRepeatParameters extends ResolvedExactRepeatOptions { contentId: string; method: 'exact-pairs' }
export interface ResearchReferenceCodonParameters {
  method: 'reference-cai'; contentId: string; referenceText: string;
  geneIds: number[] | null; zeroCountReplacement: ZeroCountReplacement;
}
/** References are values inside the command, never filenames or ambient host defaults.
 * Source experiments are checked against their own inputs by fresh recounting
 * in the numerical worker; this synchronous check validates only their envelope.
 */
export function validateResearchCodons(value: CommandValue): void {
  if (!object(value) || !Object.hasOwn(value, 'method')) {
    fields(value, ['contentId', 'geneId']); contentId(value.contentId); geneId(value.geneId); return;
  }
  fields(value, ['method', 'contentId', 'referenceText', 'geneIds', 'zeroCountReplacement']);
  if (value.method !== 'reference-cai') throw new Error('Unsupported recorded codon method.');
  contentId(value.contentId);
  const ids = value.geneIds;
  if (ids !== null && (!Array.isArray(ids) || !ids.length || ids.length > 20000 || new Set(ids).size !== ids.length)) {
    throw new Error('Select distinct positive CDS IDs or all CDS.');
  }
  if (Array.isArray(ids)) ids.forEach(id => integer(id, 1, 50000));
  if (value.zeroCountReplacement !== 0 && value.zeroCountReplacement !== 0.5) throw new Error('Record an explicit zero-count policy of 0 or 0.5.');
  if (typeof value.referenceText !== 'string' || !value.referenceText.trim() || value.referenceText.length > COMMAND_LIMITS.bytes
    || new TextEncoder().encode(value.referenceText).length > COMMAND_LIMITS.bytes) throw new Error('Supply bounded reference JSON, not a reference path.');
  inspectCodonReferenceInput(value.referenceText);
}
export function researchReferenceCodonParameters(id: string, referenceText: string, geneIds: number[] | null,
  zeroCountReplacement: ZeroCountReplacement): ResearchReferenceCodonParameters {
  const value: ResearchReferenceCodonParameters = { method: 'reference-cai', contentId: id, referenceText,
    geneIds: geneIds === null ? null : [...geneIds].sort((a, b) => a - b), zeroCountReplacement };
  validateResearchCodons(analysisJson(value)); return value;
}
/** An explicit discriminator prevents old backend-bound tapes from being reinterpreted. */
export function validateResearchRepeats(value: CommandValue): void {
  if (object(value) && Object.hasOwn(value, 'method')) {
    fields(value, ['contentId', 'method', 'armLength', 'maxGap', 'maxPairs', ...(Object.hasOwn(value, 'topology') ? ['topology'] : [])]);
    if (value.method !== 'exact-pairs') throw new Error('Unsupported repeat method.');
    // Existing linear tapes omit this field. Presence must assert a complete
    // circle explicitly; never infer it from imported metadata during replay.
    if (Object.hasOwn(value, 'topology') && value.topology !== 'circular') throw new Error('Recorded exact repeat topology must be circular or omitted for linear input.');
    contentId(value.contentId);
    // Values must be explicit numbers, not null/default requests in a saved tape.
    integer(value.armLength, 4, 256); integer(value.maxGap, 0, 100000); integer(value.maxPairs, 1, 20000);
    resolveExactRepeatOptions({ armLength: value.armLength as number, maxGap: value.maxGap as number, maxPairs: value.maxPairs as number });
  } else {
    fields(value, ['contentId', 'minLength', 'maxGap']); contentId(value.contentId);
    integer(value.minLength, 4, 256); integer(value.maxGap, 0, 100000);
  }
}
export interface ResearchSnapshot {
  view: ResearchView | null;
  /** Output of the latest accepted command; navigation has no analysis output. */
  result: AnalysisRecord | null;
  /** Retained for inspection/export across navigation; never relabeled as its output. */
  lastAnalysis: AnalysisRecord | null;
  /** Only a wholly completed, numerically verified run replaces this archive. */
  completeResults: WorkflowResults | null;
  undoAvailable: boolean;
  redoAvailable: boolean;
}
const object = (value: CommandValue): value is { [key: string]: CommandValue } => value !== null && typeof value === 'object' && !Array.isArray(value);
function fields(value: CommandValue, expected: string[]): asserts value is { [key: string]: CommandValue } {
  if (!object(value) || Object.keys(value).sort().join('|') !== [...expected].sort().join('|')) throw new Error('Unsupported command parameters.');
}
function contentId(value: CommandValue): void {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new Error('A stable local-genome content ID is required.');
}
function integer(value: CommandValue, min: number, max: number): void {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(`Expected an integer from ${min} to ${max}.`);
}
function geneId(value: CommandValue): void { if (value !== null) integer(value, 1, 50000); }
/** Resolve all model defaults when recording, rather than letting a future default change replay. */
/** A source-bound cohort can be reused on new captured genomes without turning
 * an old numerical result into a new baseline. Every effective setting travels
 * with the command; fitting and source order remain the shared producer's job.
 */
export function researchGenomicSignatureParameters(contentIds: readonly string[],
  options: Partial<GenomicSignatureOptions> = {}): ResearchGenomicSignatureParameters {
  const value = { contentIds: [...contentIds].sort(), options: resolveGenomicSignatureOptions(options) };
  validateResearchGenomicSignature(analysisJson(value));
  return value;
}
export function validateResearchGenomicSignature(value: CommandValue): void {
  fields(value, ['contentIds', 'options']);
  if (!Array.isArray(value.contentIds) || value.contentIds.length < 3 || value.contentIds.length > GENOMIC_SIGNATURE_LIMITS.genomes
    || new Set(value.contentIds).size !== value.contentIds.length) throw new Error('Choose 3–256 distinct content-bound genomes for genomic signature PCA.');
  value.contentIds.forEach(contentId);
  const options = resolveGenomicSignatureOptions(value.options);
  if (!commandValuesEqual(analysisJson(options), value.options)) throw new Error('Record every effective genomic signature PCA setting explicitly.');
  const dimensions = 4 ** options.k, count = value.contentIds.length;
  if (count * dimensions > GENOMIC_SIGNATURE_LIMITS.matrixElements || count * (count - 1) * dimensions > GENOMIC_SIGNATURE_LIMITS.neighborOperations) {
    throw new Error('Genomic signature matrix or complete-neighbor work limit exceeded. Choose fewer genomes or a smaller k.');
  }
}
export function researchGenomicSignatureSources(genomes: readonly LocalGenome[],
  parameters: ResearchGenomicSignatureParameters): ResolvedGenomicSignatureSource[] {
  validateResearchGenomicSignature(analysisJson(parameters));
  return validateGenomicSignatureSources(parameters.contentIds.map(id => {
    const matches = genomes.filter(genome => genome.phage.localGenome?.contentId === id);
    if (matches.length !== 1) throw new Error('Select every PCA cohort member exactly once from the captured genome bundle.');
    const genome = matches[0];
    return { id: genome.phage.id, name: genome.phage.name, accession: genome.phage.accession,
      source: 'local', sequence: genome.sequence, host: genome.phage.host?.trim() ? genome.phage.host : null,
      family: genome.phage.family?.trim() ? genome.phage.family : null, localContentId: id };
  }));
}
/** Bind a worker's result to its exact submitted cohort, without running PCA on
 * the UI/transport thread a second time. Full numerical replay remains explicit.
 */
export function researchGenomicSignatureRecordMatches(record: AnalysisRecord, sources: readonly ResolvedGenomicSignatureSource[],
  options: GenomicSignatureOptions): boolean {
  return commandValuesEqual(analysisJson(record.method), analysisJson(GENOMIC_SIGNATURE_METHOD))
    && record.inputs.length === sources.length && record.inputs.every((input, index) => input.id === String(sources[index].id)
      && input.source === sources[index].source && input.accession === sources[index].accession
      && commandValuesEqual(input.data, analysisJson(sources[index])))
    && commandValuesEqual(record.parameters, analysisJson({ options, backend: 'typescript-jacobi-f64', normalize: true,
      covariance: 'centered-sample-n-minus-one', featureScaling: 'none', rowOrder: 'ascending-genome-id',
      missingKmers: 'exclude-empty-from-fit-and-neighbors', rankingSpace: 'full-kmer-frequencies', metric: 'euclidean' }))
    && record.seed === null && record.references.length === 0
    && record.fields.sourceIdentities?.kind === 'sequence-score' && record.fields.frequencies?.kind === 'sequence-score'
    && (record.fields.pca?.kind === 'sequence-score' || record.fields.pca?.kind === 'unavailable')
    && record.fields.neighborhoods?.kind === 'sequence-score' && record.fields.exclusions?.kind === 'sequence-score';
}

export function researchPangenomeParameters(contentIds: readonly string[], options: AlignmentGraphOptions,
  annotation: ResearchPangenomeParameters['annotation'] = null): ResearchPangenomeParameters {
  if (contentIds.length < 2 || contentIds.length > 24) throw new Error('Choose 2–24 distinct content-bound genomes.');
  const value = { contentIds: [...contentIds].sort(),
    options: resolveAlignmentGraphOptions({ sequences: contentIds.map(id => ({ id: `local-${id}` })) }, options),
    annotation: annotation ? { contentId: annotation.contentId, geneIds: annotation.geneIds ? [...annotation.geneIds].sort((a, b) => a - b) : null } : null };
  validateResearchPangenome(analysisJson(value));
  return value;
}
export function validateResearchPangenome(value: CommandValue): void {
  fields(value, ['contentIds', 'options', 'annotation']);
  if (!Array.isArray(value.contentIds) || value.contentIds.length < 2 || value.contentIds.length > 24
    || new Set(value.contentIds).size !== value.contentIds.length) throw new Error('Choose 2–24 distinct content-bound genomes.');
  value.contentIds.forEach(contentId);
  if (!object(value.options) || !Object.hasOwn(value.options, 'referenceId') || !Object.hasOwn(value.options, 'alignment')
    || !Object.hasOwn(value.options, 'terminalGaps')) throw new Error('Explicit reference, alignment and terminal-gap settings are required.');
  const resolved = resolveAlignmentGraphOptions({ sequences: value.contentIds.map(id => ({ id: `local-${id}` })) }, value.options);
  if (!commandValuesEqual(analysisJson(resolved), value.options)) throw new Error('Record all resolved alignment penalties explicitly.');
  if (value.annotation !== null) {
    fields(value.annotation, ['contentId', 'geneIds']); contentId(value.annotation.contentId);
    const ids = value.annotation.geneIds;
    if (ids !== null && (!Array.isArray(ids) || !ids.length || ids.length > 12000 || new Set(ids).size !== ids.length)) throw new Error('Choose distinct positive CDS IDs or all CDS.');
    if (Array.isArray(ids)) ids.forEach(id => integer(id, 1, 50000));
  }
}
export function researchPhylogenyParameters(pangenome: ResearchPangenomeParameters, name: string, reference: string,
  options: Partial<PhylogenyOptions> = {}): ResearchPhylogenyParameters {
  const value = { pangenome: researchPangenomeParameters(pangenome.contentIds, pangenome.options, pangenome.annotation),
    name, reference, options: resolvePhylogenyOptions(options) };
  validateResearchPhylogeny(analysisJson(value));
  return value;
}
export function validateResearchPhylogeny(value: CommandValue): void {
  fields(value, ['pangenome', 'name', 'reference', 'options']);
  validateResearchPangenome(value.pangenome);
  const parent = value.pangenome as unknown as ResearchPangenomeParameters;
  if (parent.contentIds.length < 3) throw new Error('Phylogeny requires at least three distinct captured genomes.');
  for (const [key, maximum] of [['name', 200], ['reference', 2000]] as const) {
    const text = value[key];
    if (typeof text !== 'string' || !text.trim() || new TextEncoder().encode(text).length > maximum) {
      throw new Error(`Record a nonempty phylogeny ${key === 'reference' ? 'backbone homology provenance' : 'name'} of at most ${maximum} UTF-8 bytes.`);
    }
  }
  const resolved = resolvePhylogenyOptions(value.options as unknown as PhylogenyOptions);
  if (!commandValuesEqual(value.options, analysisJson(resolved))) throw new Error('Record every distance, complete-deletion, bootstrap and seed setting explicitly.');
}
export function validateResearchView(value: CommandValue): asserts value is unknown & ResearchView & CommandValue {
  fields(value, ['contentId', 'geneId', 'viewMode', 'readingFrame', 'scrollPosition']);
  contentId(value.contentId); geneId(value.geneId);
  if (!['dna', 'aa', 'dual'].includes(String(value.viewMode)) || ![0, 1, 2, -1, -2, -3].includes(Number(value.readingFrame)) || typeof value.readingFrame !== 'number') throw new Error('Unsupported sequence view or reading frame.');
  integer(value.scrollPosition, 0, 4999999);
}
/** Inspect source-dependent constraints without running a producer. Call after
 * the canonical action adapters have validated parameter shape. Returned IDs
 * are actual genome references only; embedded evidence remains opaque here.
 */
export function researchCommandSources(ids: ResearchActionIds,
  command: { actionId: string; parameters: CommandValue }, genomes: readonly LocalGenome[]): string[] {
  const sources: string[] = [];
  const source = (id: string): LocalGenome => {
    const matches = genomes.filter(genome => genome.phage.localGenome?.contentId === id);
    if (matches.length !== 1) throw new Error('A command source is missing or duplicated in the captured genome bundle.');
    sources.push(id); return matches[0];
  };
  const checkGenes = (genome: LocalGenome, selected: number[] | null, cds = true) => {
    if (selected?.some(id => !genome.phage.genes.some(gene => gene.id === id && (!cds || gene.type === 'CDS')))) {
      throw new Error('A selected feature is absent from this exact captured annotation.');
    }
  };
  if (command.actionId === ids.experiment) return sources;
  if (command.actionId === ids.signaturePca) {
    const parameters = command.parameters as unknown as ResearchGenomicSignatureParameters;
    researchGenomicSignatureSources(parameters.contentIds.map(source), parameters);
    return sources;
  }
  if (command.actionId === ids.pangenome || command.actionId === ids.phylogeny) {
    const phylogeny = command.actionId === ids.phylogeny;
    const parameters = phylogeny ? (command.parameters as unknown as ResearchPhylogenyParameters).pangenome
      : command.parameters as unknown as ResearchPangenomeParameters;
    const selected = parameters.contentIds.map(source);
    const input = validatePangenomeInput(pangenomeRequestFromLocalGenomes(selected, parameters.contentIds).input);
    const options = resolveAlignmentGraphOptions(input, parameters.options);
    const reference = selected.find(genome => `local-${genome.phage.localGenome!.contentId}` === options.referenceId)!;
    if (phylogeny && reference.sequence.length > PHYLOGENY_LIMITS.sites) {
      throw new Error(`Phylogeny reference backbones allow at most ${PHYLOGENY_LIMITS.sites} bases.`);
    }
    if (options.alignment === 'provided' && selected.some(genome => genome.sequence.length !== reference.sequence.length)) {
      throw new Error('Using input columns unchanged requires equal captured sequence lengths.');
    }
    if (options.normalization === 'circular' && selected.some(genome => genome.phage.localGenome!.topology === 'linear')) {
      throw new Error('Complete-circle normalization conflicts with a captured linear sequence.');
    }
    if (parameters.annotation) {
      const annotation = source(parameters.annotation.contentId);
      if (!isAnnotatedGenomeSource(annotation.phage)) throw new Error('Coding consequences require a captured GenBank or GFF3 annotation.');
      if (annotation.sequence !== reference.sequence) throw new Error('Annotation bases and origin must exactly match the selected reference.');
      checkGenes(annotation, parameters.annotation.geneIds);
    }
    return sources;
  }
  if (command.actionId === ids.mosaic) {
    const parameters = command.parameters as unknown as ResearchMosaicParameters;
    [parameters.queryContentId, ...parameters.referenceContentIds].forEach(source);
    researchMosaicDataset(genomes, parameters);
    return sources;
  }
  const parameters = command.parameters as Record<string, CommandValue>;
  const genome = source(parameters.contentId as string);
  if (command.actionId === ids.view) {
    const view = command.parameters as unknown as ResearchView;
    checkGenes(genome, view.geneId === null ? null : [view.geneId], false);
    if (view.scrollPosition >= (view.viewMode === 'aa' ? Math.ceil(genome.sequence.length / 3) : genome.sequence.length)) {
      throw new Error('Saved position lies outside the exact genome view.');
    }
  } else if (command.actionId === ids.codons) {
    const selected = parameters.method === 'reference-cai' ? parameters.geneIds : parameters.geneId === null ? null : [parameters.geneId];
    checkGenes(genome, selected as number[] | null);
  } else if (command.actionId === ids.dotPlot) {
    const comparison = parameters.comparisonContentId === null ? null : source(parameters.comparisonContentId as string);
    if (Number(parameters.window) > Math.min(genome.sequence.length, comparison?.sequence.length ?? genome.sequence.length)
      || genome.sequence.length + (comparison?.sequence.length ?? 0) > DOT_PLOT_EXPERIMENT_LIMITS.bases) {
      throw new Error('The dot-plot window must fit both axes and the total input must not exceed 5,000,000 bases.');
    }
  } else if (command.actionId === ids.comparison || command.actionId === ids.synteny) {
    const comparison = source(parameters.comparisonContentId as string);
    if (command.actionId === ids.comparison) [genome, comparison].forEach(researchComparisonGenome);
    else researchSyntenyInput(genome, comparison);
  } else if (command.actionId === ids.digest) {
    if (genome.phage.localGenome!.topology !== 'unknown' && genome.phage.localGenome!.topology !== parameters.topology) {
      throw new Error('Digest topology conflicts with the captured source annotation.');
    }
  } else if (command.actionId === ids.repeats) {
    validateExactRepeatSourceTopology(genome.phage.localGenome!.topology, parameters as unknown as ResolvedExactRepeatOptions);
  } else if (command.actionId === ids.rna) {
    researchRNARequest(genome, command.parameters as unknown as ResearchRNAParameters);
  } else if (command.actionId === ids.spacers) {
    researchSpacerGenome(genome, parameters.topology as SpacerGenome['topology']);
  } else if (command.actionId === ids.nonB) {
    researchNonBRequest(genome, command.parameters as unknown as ResearchNonBParameters);
  } else if (command.actionId !== ids.gcSkew) throw new Error('This action has no source-aware recipe adapter.');
  return sources;
}
function abort(signal: AbortSignal): void { if (signal.aborted) throw new DOMException('Workflow cancelled.', 'AbortError'); }

/** A cancelled file read cannot keep an import pending or install stale input.
 * The file interface is structural so this boundary is also testable off-browser.
 */
export function readWorkflowResultsFile(file: { size: number; arrayBuffer: () => Promise<ArrayBuffer> }, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new DOMException('Workflow cancelled.', 'AbortError')); return; }
    if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > WORKFLOW_RESULTS_LIMITS.bytes) {
      reject(new Error('Complete workflow results exceed the 32 MiB import limit.')); return;
    }
    const cancel = () => reject(new DOMException('Workflow cancelled.', 'AbortError'));
    signal.addEventListener('abort', cancel, { once: true });
    void Promise.resolve().then(() => { abort(signal); return file.arrayBuffer(); }).then(bytes => {
      abort(signal);
      if (bytes.byteLength > WORKFLOW_RESULTS_LIMITS.bytes) throw new Error('Complete workflow results exceed the 32 MiB import limit.');
      resolve(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    }).catch(reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}

export class ResearchWorkflow {
  readonly commands: CommandSession;
  private expectedBundle: string | null = null;
  private expectedGenomes: LocalGenome[] = [];
  /** Pin loaded sources for one execution; the tape retains its own originals.
   * Weak ownership releases snapshots after a completed or cancelled operation.
   */
  private loadedSources = new WeakMap<AbortSignal, Map<string, GenomeInput>>();
  private history: ResearchView[] = [];
  private historyIndex = -1;
  private historyTarget: number | null = null;
  private listeners = new Set<() => void>();
  private commandRevision = 0;
  private capture: { collector: WorkflowResultCollector; controller: AbortController; running: boolean } | null = null;
  private snapshot: ResearchSnapshot = { view: null, result: null, lastAnalysis: null, completeResults: null, undoAvailable: false, redoAvailable: false };

  constructor(readonly ids: ResearchActionIds, private readonly environment: ResearchEnvironment) {
    const adapters = new Map<string, CommandAdapter>();
    adapters.set(ids.view, {
      validate: validateResearchView,
      prepare: async (parameters, signal) => {
        validateResearchView(parameters);
        const view = parameters as ResearchView;
        const historyTarget = this.historyTarget;
        const genome = await this.genome(view.contentId, signal);
        this.checkSelection(genome, view.geneId, false);
        const viewLength = view.viewMode === 'aa' ? Math.ceil(genome.sequence.length / 3) : genome.sequence.length;
        if (view.scrollPosition >= viewLength) throw new Error('Saved position lies outside the exact genome view.');
        return { output: analysisJson({ view, sequenceSha256: genome.phage.localGenome!.sequenceSha256 }),
          apply: async activeSignal => {
            abort(activeSignal);
            this.matchLoaded(genome, activeSignal);
            const before = this.environment.currentView();
            await this.environment.applyView(structuredClone(view), activeSignal);
            abort(activeSignal);
            this.matchLoaded(genome, activeSignal);
            const accepted = this.environment.currentView();
            if (!accepted || !commandValuesEqual(analysisJson(accepted), analysisJson(view))) {
              throw new Error('The explorer did not accept the exact saved view. No navigation command was recorded.');
            }
            if (historyTarget !== null) this.historyIndex = historyTarget;
            else {
              const next = this.history.slice(0, this.historyIndex + 1);
              if (before && (!next.length || !commandValuesEqual(analysisJson(next[next.length - 1]), analysisJson(before)))) next.push(structuredClone(before));
              if (!next.length || !commandValuesEqual(analysisJson(next[next.length - 1]), analysisJson(view))) next.push(structuredClone(view));
              this.history = next.slice(-64); this.historyIndex = this.history.length - 1;
            }
            this.publish({ view: structuredClone(view), result: null });
          } };
      },
    });
    adapters.set(ids.repeats, {
      validate(parameters) {
        validateResearchRepeats(parameters);
        if (object(parameters) && parameters.method === 'exact-pairs' && !environment.exactRepeats) throw new Error('This host cannot run exact repeat pairs.');
      },
      prepare: async (parameters, signal) => {
        if (object(parameters) && parameters.method === 'exact-pairs') {
          const values = parameters as unknown as ResearchExactRepeatParameters;
          const genome = await this.genome(values.contentId, signal);
          const options = resolveExactRepeatOptions({ armLength: values.armLength, maxGap: values.maxGap, maxPairs: values.maxPairs,
            ...(values.topology ? { topology: values.topology } : {}) });
          validateExactRepeatSourceTopology(genome.phage.localGenome!.topology, options);
          const record = await environment.exactRepeats!(structuredClone(genome), structuredClone(options), signal);
          abort(signal);
          const method = options.topology === 'circular' ? CIRCULAR_EXACT_REPEAT_METHOD : EXACT_REPEAT_METHOD;
          if (!commandValuesEqual(analysisJson(record.method), analysisJson(method)) || record.inputs.length !== 1
            || record.inputs[0].id !== 'sequence' || record.inputs[0].data !== genome.sequence
            || record.inputs[0].accession !== genome.phage.accession || record.inputs[0].source !== 'local'
            || !commandValuesEqual(analysisJson(record.parameters), analysisJson(options))) {
            throw new Error('Exact repeat evidence does not match the submitted input, method or settings.');
          }
          return this.result(record, [genome], signal);
        }
        const values = parameters as { contentId: string; minLength: number; maxGap: number };
        const genome = await this.genome(values.contentId, signal);
        const options = { minLength: values.minLength, maxGap: values.maxGap };
        const produced = await environment.repeats(structuredClone(genome), { ...options }, signal);
        abort(signal);
        this.matchLoaded(genome, signal);
        const saved = await parseRepeatReplay(serializeAnalysisRecord(produced));
        abort(signal);
        const record = saved.record;
        if (saved.sequence !== genome.sequence || record.inputs[0].source !== 'local'
          || record.inputs[0].accession !== genome.phage.accession || !commandValuesEqual(saved.options, options)
          || !commandValuesEqual(record.parameters.requestedOptions, options)) {
          throw new Error('Sampled-repeat evidence does not match the submitted genome or search settings.');
        }
        return this.result(record, [genome], signal);
      },
    });
    adapters.set(ids.codons, {
      validate(parameters) {
        validateResearchCodons(parameters);
        if (object(parameters) && parameters.method === 'reference-cai' && !environment.referenceCodons) throw new Error('This host cannot run reference-backed codon commands.');
      },
      prepare: async (parameters, signal) => {
        if (object(parameters) && parameters.method === 'reference-cai') {
          const values = parameters as unknown as ResearchReferenceCodonParameters;
          const genome = await this.genome(values.contentId, signal);
          values.geneIds?.forEach(id => this.checkSelection(genome, id));
          const options = { geneIds: values.geneIds === null ? null : [...values.geneIds].sort((a, b) => a - b), zeroCountReplacement: values.zeroCountReplacement };
          const record = await environment.referenceCodons!(structuredClone(genome), values.referenceText, structuredClone(options), signal);
          abort(signal);
          const { geneticCode, sourceBacked, gff3 } = inspectCodonReferenceInput(values.referenceText);
          const expectedMethod = referenceCodonMethod(geneticCode, sourceBacked, gff3);
          const queryInput = record.inputs.find(i => i.id === 'genome'), annotationInput = record.inputs.find(i => i.id === 'annotations');
          const referenceInput = record.inputs.find(i => i.id === 'reference');
          if (!commandValuesEqual(analysisJson(record.method), analysisJson(expectedMethod))
            || record.inputs.length !== 3 || !commandValuesEqual(analysisJson(record.parameters), analysisJson(options))
            || queryInput?.data !== genome.sequence || queryInput.accession !== genome.phage.accession || queryInput.source !== 'local'
            || !commandValuesEqual(annotationInput?.data, analysisJson(referenceGenomeFromPhage(genome.phage)))
            || annotationInput?.accession !== genome.phage.accession || annotationInput.source !== 'local'
            || referenceInput?.data !== values.referenceText || referenceInput.accession !== null || referenceInput.source !== 'local') {
            throw new Error('Reference codon evidence does not match the submitted query, reference, selection or policy.');
          }
          return this.result(record, [genome], signal);
        }
        const values = parameters as { contentId: string; geneId: number | null };
        const genome = await this.genome(values.contentId, signal);
        this.checkSelection(genome, values.geneId);
        const record = await environment.codons(structuredClone(genome), values.geneId, signal);
        abort(signal);
        this.matchLoaded(genome, signal);
        const genes = genome.phage.genes.filter(gene => gene.type === 'CDS' && (values.geneId === null || gene.id === values.geneId));
        const sequence = record.inputs?.find(input => input.id === 'sequence');
        const annotations = record.inputs?.find(input => input.id === 'annotations');
        const profiles = record.inputs?.find(input => input.id === 'host-profiles');
        if (!commandValuesEqual(record.method, CODON_ADAPTATION_METHOD) || record.inputs?.length !== 3
          || sequence?.data !== genome.sequence || sequence?.accession !== genome.phage.accession || sequence?.source !== 'local'
          || !commandValuesEqual(annotations?.data, analysisJson({ host: genome.phage.host, genes }))
          || annotations?.accession !== genome.phage.accession || annotations?.source !== 'local'
          || !commandValuesEqual(profiles?.data, analysisJson(CANDIDATE_HOST_PROFILES)) || profiles?.source !== 'demo' || profiles?.accession !== null
          || !commandValuesEqual(record.parameters, codonAdaptationParameters(matchHostProfile(genome.phage.host).name))
          || record.seed !== null || !commandValuesEqual(record.references, CODON_ADAPTATION_REFERENCES)) {
          throw new Error('CDS adaptation evidence does not match the submitted genome, selected annotations or illustrative host model.');
        }
        const coding = record.fields?.codingSequences, codingRows = coding?.value;
        if (Object.keys(record.fields ?? {}).sort().join('|') !== 'codingSequences|geneScores|hostRankings|modules'
          || coding?.kind !== 'sequence-score' || coding.units !== 'records' || !Array.isArray(codingRows)) {
          throw new Error('CDS adaptation evidence must identify the counted coding sequences.');
        }
        const hasCodingSequences = codingRows.length > 0;
        if (['geneScores', 'hostRankings', 'modules'].some(name => {
          const field = record.fields[name];
          return hasCodingSequences ? field?.kind !== 'demo' || field.units !== 'records' || !Array.isArray(field.value)
            : field?.kind !== 'unavailable';
        })) {
          throw new Error('CDS adaptation evidence must distinguish counted coding sequences from illustrative host scores.');
        }
        return this.result(record, [genome], signal);
      },
    });
    if ((ids.signaturePca === undefined) !== (environment.signaturePca === undefined)) throw new Error('Genomic signature PCA action and executor must be supplied together.');
    if (ids.signaturePca !== undefined) adapters.set(ids.signaturePca, {
      validate: validateResearchGenomicSignature,
      prepare: async (parameters, signal) => {
        const values = parameters as unknown as ResearchGenomicSignatureParameters;
        const genomes = await this.selectedGenomes(values.contentIds, signal);
        const sources = researchGenomicSignatureSources(genomes, values);
        const produced = await environment.signaturePca!(structuredClone(sources), structuredClone(values.options), signal);
        abort(signal);
        const record = await parseAnalysisRecord(serializeAnalysisRecord(produced));
        abort(signal);
        if (!researchGenomicSignatureRecordMatches(record, sources, values.options)) {
          throw new Error('PCA evidence does not match the captured cohort, complete source metadata, method or settings.');
        }
        return this.result(record, genomes, signal);
      },
    });
    if ((ids.pangenome === undefined) !== (environment.pangenome === undefined)) throw new Error('Pangenome action and executor must be supplied together.');
    if (ids.pangenome !== undefined) adapters.set(ids.pangenome, {
      validate: validateResearchPangenome,
      prepare: async (parameters, signal) => {
        const { record, genomes } = await this.pangenome(parameters as unknown as ResearchPangenomeParameters, signal);
        return this.result(record, genomes, signal);
      },
    });
    if ((ids.phylogeny === undefined) !== (environment.phylogeny === undefined)) throw new Error('Phylogeny action and executor must be supplied together.');
    if (ids.phylogeny !== undefined) {
      if (!environment.pangenome) throw new Error('Recorded phylogeny requires the pangenome executor.');
      adapters.set(ids.phylogeny, {
        validate: validateResearchPhylogeny,
        prepare: async (parameters, signal) => {
          const values = parameters as unknown as ResearchPhylogenyParameters;
          const parent = await this.pangenome(values.pangenome, signal, true);
          abort(signal); parent.genomes.forEach(genome => this.matchLoaded(genome, signal));
          const source = { name: values.name, reference: values.reference, experiment: serializeAnalysisRecord(parent.record) };
          const produced = await environment.phylogeny!(structuredClone(source), structuredClone(values.options), signal);
          abort(signal);
          const record = await parseAnalysisRecord(serializeAnalysisRecord(produced));
          abort(signal);
          const origin = record.fields.pangenome?.value;
          if (!commandValuesEqual(analysisJson(record.method), analysisJson(phylogenyMethod(values.options, true)))
            || record.inputs.length !== 1 || record.inputs[0].id !== 'pangenome' || record.inputs[0].source !== 'local'
            || record.inputs[0].accession !== null || !commandValuesEqual(record.inputs[0].data, analysisJson(source))
            || !commandValuesEqual(record.parameters, analysisJson({ ...values.options, columnPolicy: 'reference-backbone-complete' }))
            || record.seed !== values.options.seed || !origin || !object(origin)
            || origin.parentResultId !== parent.record.resultId || origin.referenceId !== values.pangenome.options.referenceId
            || record.fields.phylogeny?.kind !== 'sequence-score' || record.fields.phylogeny.units !== 'dimensionless'
            || record.fields.pangenome?.kind !== 'sequence-score' || record.fields.pangenome.units !== 'base-pairs') {
            throw new Error('Phylogeny evidence does not match the exact parent, homology provenance or recorded tree settings.');
          }
          return this.result(record, parent.genomes, signal);
        },
      });
    }
    if ((ids.gcSkew === undefined) !== (environment.gcSkew === undefined)) throw new Error('GC-skew action and executor must be supplied together.');
    if (ids.gcSkew !== undefined) adapters.set(ids.gcSkew, {
      validate: validateResearchGCSkew,
      prepare: async (parameters, signal) => {
        const values = parameters as unknown as ResearchGCSkewParameters;
        const genome = await this.genome(values.contentId, signal);
        const options = resolveGCSkewOptions({ windowSize: values.windowSize, stepSize: values.stepSize });
        const record = await environment.gcSkew!(structuredClone(genome), { ...options }, signal);
        abort(signal);
        if (!commandValuesEqual(analysisJson(record.method), analysisJson(GC_SKEW_METHOD)) || record.inputs.length !== 1
          || record.inputs[0].id !== 'sequence' || record.inputs[0].data !== genome.sequence
          || record.inputs[0].accession !== genome.phage.accession || record.inputs[0].source !== 'local'
          || !commandValuesEqual(analysisJson(record.parameters), analysisJson(options))) {
          throw new Error('GC-skew evidence does not match the submitted input, method or settings.');
        }
        return this.result(record, [genome], signal);
      },
    });
    if ((ids.dotPlot === undefined) !== (environment.dotPlot === undefined)) throw new Error('Dot-plot action and executor must be supplied together.');
    if (ids.dotPlot !== undefined) adapters.set(ids.dotPlot, {
      validate: validateResearchDotPlot,
      prepare: async (parameters, signal) => {
        const values = parameters as unknown as ResearchDotPlotParameters;
        const genomes = await this.selectedGenomes(values.comparisonContentId === null
          ? [values.contentId] : [values.contentId, values.comparisonContentId], signal);
        if (genomes.some(genome => values.window > genome.sequence.length)
          || genomes.reduce((sum, genome) => sum + genome.sequence.length, 0) > DOT_PLOT_EXPERIMENT_LIMITS.bases) {
          throw new Error('The recorded window must fit every axis and total dot-plot input must not exceed 5,000,000 bases.');
        }
        const options = { bins: values.bins, window: values.window };
        const result = await environment.dotPlot!(structuredClone(genomes[0]), genomes[1] ? structuredClone(genomes[1]) : null, { ...options }, signal);
        abort(signal);
        // Verify content identities without repeating CPU computation on the UI
        // thread. CommandSession compares the freshly produced result on replay.
        const record = await parseAnalysisRecord(serializeAnalysisRecord(result));
        abort(signal);
        const pairwise = values.comparisonContentId !== null;
        const inputIds = pairwise ? ['rowSequence', 'columnSequence'] : ['sequence'];
        if (!commandValuesEqual(analysisJson(record.method), analysisJson(pairwise ? PAIRWISE_DOT_PLOT_METHOD : DOT_PLOT_METHOD))
          || record.inputs.length !== genomes.length
          || record.inputs.some((input, index) => input.id !== inputIds[index] || input.source !== 'local'
            || input.data !== genomes[index].sequence || input.accession !== genomes[index].phage.accession)
          || !commandValuesEqual(record.parameters, { ...options, ambiguity: 'exclude' })) {
          throw new Error('Dot-plot evidence does not match the ordered inputs, method or recorded settings.');
        }
        return this.result(record, genomes, signal);
      },
    });
    if ((ids.comparison === undefined) !== (environment.comparison === undefined)) throw new Error('Comparison action and executor must be supplied together.');
    if (ids.comparison !== undefined) adapters.set(ids.comparison, {
      validate: validateResearchComparison,
      prepare: async (parameters, signal) => {
        const values = parameters as unknown as ResearchComparisonParameters;
        const genomes = await this.selectedGenomes([values.contentId, values.comparisonContentId], signal);
        const inputs = genomes.map(researchComparisonGenome), options = resolveGenomeComparisonOptions(values.options);
        const result = await environment.comparison!(structuredClone(inputs[0]), structuredClone(inputs[1]), structuredClone(options), signal);
        abort(signal);
        const record = await parseAnalysisRecord(serializeAnalysisRecord(result));
        abort(signal);
        if (!commandValuesEqual(record.method, GENOME_COMPARISON_METHOD) || record.inputs.length !== 2
          || record.inputs.some((input, index) => input.id !== (index === 0 ? 'genomeA' : 'genomeB')
            || input.source !== 'local' || input.accession !== inputs[index].phage.accession
            || !commandValuesEqual(input.data, analysisJson(inputs[index])))
          || !commandValuesEqual(record.parameters, options) || record.seed !== null || record.references.length !== 0
          || record.fields.comparison?.kind !== 'sequence-score' || record.fields.comparison.units !== 'score') {
          throw new Error('Comparison evidence does not match the ordered captured genomes, annotations, method or settings.');
        }
        return this.result(record, genomes, signal);
      },
    });
    if ((ids.synteny === undefined) !== (environment.synteny === undefined)) throw new Error('Synteny action and executor must be supplied together.');
    if (ids.synteny !== undefined) adapters.set(ids.synteny, {
      validate: validateResearchSynteny,
      prepare: async (parameters, signal) => {
        const values = parameters as unknown as ResearchSyntenyParameters;
        const genomes = await this.selectedGenomes([values.contentId, values.comparisonContentId], signal);
        const input = researchSyntenyInput(genomes[0], genomes[1]);
        const result = await environment.synteny!(structuredClone(input), signal);
        abort(signal);
        const record = await parseAnalysisRecord(serializeAnalysisRecord(result));
        abort(signal);
        if (!commandValuesEqual(record.method, SYNTENY_EXPERIMENT_METHOD) || record.inputs.length !== 2
          || record.inputs.some((row, index) => {
            const role = index === 0 ? 'query' : 'reference';
            return row.id !== role || row.source !== 'local' || row.accession !== input[role].accession
              || !commandValuesEqual(row.data, analysisJson({ genome: input[role],
                genes: index === 0 ? input.genesQuery : input.genesReference }));
          }) || !commandValuesEqual(record.parameters, values.settings) || record.seed !== null || record.references.length !== 0
          || record.fields.synteny?.kind !== 'sequence-score' || record.fields.synteny.units !== 'records') {
          throw new Error('Synteny evidence does not match the ordered captured annotations, source identities, method or settings.');
        }
        return this.result(record, genomes, signal);
      },
    });
    if ((ids.digest === undefined) !== (environment.digest === undefined)) throw new Error('Digest action and executor must be supplied together.');
    if (ids.digest !== undefined) adapters.set(ids.digest, {
      validate: validateResearchDigest,
      prepare: async (parameters, signal) => {
        const values = parameters as unknown as ResearchDigestParameters;
        const genome = await this.genome(values.contentId, signal);
        const options = resolveRestrictionDigestOptions({ enzymes: values.enzymes, topology: values.topology });
        const topology = genome.phage.localGenome!.topology;
        if (topology !== 'unknown' && topology !== options.topology) throw new Error('Recorded digest topology conflicts with the source annotation.');
        const result = await environment.digest!(structuredClone(genome), structuredClone(options), signal);
        abort(signal);
        // Also validate the exact catalog recognition definitions and reference
        // version; enzyme names alone cannot establish the computation identity.
        const { record } = await parseRestrictionDigestRecord(serializeAnalysisRecord(result));
        abort(signal);
        if (record.inputs[0].data !== genome.sequence || record.inputs[0].source !== 'local'
          || record.inputs[0].accession !== genome.phage.accession || !commandValuesEqual(record.parameters, options)) {
          throw new Error('Digest evidence does not match the source or recorded settings.');
        }
        return this.result(record, [genome], signal);
      },
    });
    if ((ids.mosaic === undefined) !== (environment.mosaic === undefined)) throw new Error('Mosaic action and executor must be supplied together.');
    if (ids.mosaic !== undefined) adapters.set(ids.mosaic, {
      validate: validateResearchMosaic,
      prepare: async (parameters, signal) => {
        const values = parameters as unknown as ResearchMosaicParameters;
        const genomes = await this.selectedGenomes([values.queryContentId, ...values.referenceContentIds], signal);
        const dataset = researchMosaicDataset(genomes, values), options = resolveMosaicRadarConfig(values.options);
        const result = await environment.mosaic!(structuredClone(dataset), { ...options }, signal);
        abort(signal);
        const record = await parseAnalysisRecord(serializeAnalysisRecord(result));
        abort(signal);
        if (!commandValuesEqual(record.method, MOSAIC_METHOD) || record.seed !== null || record.inputs.length !== 1
          || record.inputs[0].id !== 'dataset' || record.inputs[0].source !== 'local'
          || record.inputs[0].accession !== dataset.query.accession || !commandValuesEqual(record.inputs[0].data, dataset)
          || !commandValuesEqual(record.parameters, options)) {
          throw new Error('Mosaic evidence does not match the submitted query, reference panel, method or settings.');
        }
        return this.result(record, genomes, signal);
      },
    });
    if ((ids.spacers === undefined) !== (environment.spacers === undefined)) throw new Error('Spacer action and executor must be supplied together.');
    if (ids.spacers !== undefined) adapters.set(ids.spacers, {
      validate: validateResearchSpacers,
      prepare: async (parameters, signal) => {
        const values = parameters as unknown as ResearchSpacerParameters;
        const genome = await this.genome(values.contentId, signal);
        const input = researchSpacerGenome(genome, values.topology), library = parseSpacerLibrary(values.libraryText);
        const options = resolveSpacerOptions({ hostId: values.hostId, maxMismatches: values.maxMismatches });
        const result = await environment.spacers!(structuredClone(input), structuredClone(library), { ...options }, signal);
        abort(signal);
        // Validate content and provenance without rerunning the search on the UI
        // thread. Replay compares the freshly computed result identity as well.
        const record = await parseAnalysisRecord(serializeAnalysisRecord(result));
        abort(signal);
        if (!commandValuesEqual(record.method, SPACER_METHOD) || record.seed !== null || record.inputs.length !== 2
          || record.inputs[0].id !== 'genome' || record.inputs[0].source !== 'local'
          || record.inputs[0].accession !== input.accession || !commandValuesEqual(record.inputs[0].data, input)
          || record.inputs[1].id !== 'spacerLibrary' || record.inputs[1].source !== library.source.kind
          || record.inputs[1].accession !== null || !commandValuesEqual(record.inputs[1].data, library)
          || !commandValuesEqual(record.parameters, options) || !commandValuesEqual(record.references, spacerRecordReferences(library))
          || Object.keys(record.fields).sort().join('|') !== 'coverage|matches'
          || Object.values(record.fields).some(field => field.kind !== (library.source.kind === 'demo' ? 'demo' : 'sequence-score')
            || field.units !== 'records')) {
          throw new Error('Spacer evidence does not match the submitted genome, reference library, method or settings.');
        }
        return this.result(record, [genome], signal);
      },
    });
    if ((ids.rna === undefined) !== (environment.rna === undefined)) throw new Error('RNA action and executor must be supplied together.');
    if (ids.rna !== undefined) adapters.set(ids.rna, {
      validate: validateResearchRNA,
      prepare: async (parameters, signal) => {
        const values = parameters as unknown as ResearchRNAParameters;
        const genome = await this.genome(values.contentId, signal);
        const request = researchRNARequest(genome, values);
        const result = await environment.rna!(structuredClone(request), signal);
        abort(signal);
        // The producer runs off-thread. Verify its exact source, effective
        // settings and method without folding again on the UI thread.
        const saved = await parseRNAStructureRecord(serializeAnalysisRecord(result), signal);
        abort(signal);
        if (!commandValuesEqual(saved.request, request) || saved.record.fields.analysis.kind !== 'sequence-score'
          || saved.record.fields.analysis.units !== 'records') {
          throw new Error('RNA evidence does not match the submitted genome, CDS, interval or pairing settings.');
        }
        return this.result(saved.record, [genome], signal);
      },
    });
    if ((ids.nonB === undefined) !== (environment.nonB === undefined)) throw new Error('Non-B DNA action and executor must be supplied together.');
    if (ids.nonB !== undefined) adapters.set(ids.nonB, {
      validate: validateResearchNonB,
      prepare: async (parameters, signal) => {
        const values = parameters as unknown as ResearchNonBParameters;
        const genome = await this.genome(values.contentId, signal);
        const request = researchNonBRequest(genome, values);
        const result = await environment.nonB!(structuredClone(request), signal);
        abort(signal);
        const saved = await parseNonBDNARecord(serializeAnalysisRecord(result), signal);
        abort(signal);
        if (!commandValuesEqual(saved.request, request)) {
          throw new Error('Non-B DNA evidence does not match the submitted genome, source or motif settings.');
        }
        return this.result(saved.record, [genome], signal);
      },
    });
    if ((ids.experiment === undefined) !== (environment.experiment === undefined)) throw new Error('Captured experiment action and executor must be supplied together.');
    if (ids.experiment !== undefined) adapters.set(ids.experiment, {
      validate: validateResearchExperiment,
      prepare: async (parameters, signal) => {
        const { recordJson } = parameters as unknown as ResearchExperimentParameters;
        const submitted = await parseAnalysisRecord(recordJson.replace(/^\uFEFF/, ''));
        abort(signal);
        const expected = serializeAnalysisRecord(submitted);
        const recomputed = await environment.experiment!(recordJson, signal);
        abort(signal);
        // The parent accepts only the complete record that was submitted. A
        // different valid reply, changed metadata or rehashed wrong result
        // cannot be recorded as this experiment's successfully verified output.
        if (serializeAnalysisRecord(recomputed) !== expected) {
          throw new Error('Captured experiment replay differs from its exact input, method, settings or complete result.');
        }
        return this.result(recomputed, [], signal);
      },
    });
    if (adapters.size !== 3 + Number(ids.pangenome !== undefined) + Number(ids.gcSkew !== undefined)
      + Number(ids.dotPlot !== undefined) + Number(ids.comparison !== undefined) + Number(ids.digest !== undefined) + Number(ids.mosaic !== undefined)
      + Number(ids.spacers !== undefined) + Number(ids.rna !== undefined) + Number(ids.phylogeny !== undefined)
      + Number(ids.synteny !== undefined) + Number(ids.nonB !== undefined) + Number(ids.experiment !== undefined)
      + Number(ids.signaturePca !== undefined)) throw new Error('Research actions must use distinct canonical IDs.');
    this.commands = new CommandSession(adapters, (context, signal) => this.validateContext(context, signal));
    this.commands.subscribe(() => {
      this.commandRevision++;
      // Cancellation/completion ends ownership before another command can start.
      // In particular, a late external abort must not cancel a newer command.
      if (this.capture && this.commands.getSnapshot().mode === 'idle') this.capture.running = false;
    });
  }
  getSnapshot = (): ResearchSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(change: Partial<ResearchSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...change, undoAvailable: this.historyIndex > 0, redoAvailable: this.historyIndex < this.history.length - 1 };
    for (const listener of this.listeners) listener();
  }
  private async pangenome(values: ResearchPangenomeParameters, signal: AbortSignal, forPhylogeny = false) {
    const genomes = await this.selectedGenomes(values.contentIds, signal);
    const input = validatePangenomeInput(pangenomeRequestFromLocalGenomes(genomes, values.contentIds).input);
    const options = resolveAlignmentGraphOptions(input, values.options);
    const reference = input.sequences.find(row => row.id === options.referenceId)!;
    if (forPhylogeny && reference.sequence.replace(/-/g, '').length > PHYLOGENY_LIMITS.sites) {
      throw new Error(`Phylogeny reference backbones allow at most ${PHYLOGENY_LIMITS.sites} bases; choose a smaller captured region.`);
    }
    let request: ResearchPangenomeRequest = { kind: 'analyze', input, options };
    if (values.annotation) {
      const annotation = await this.genome(values.annotation.contentId, signal);
      if (!isAnnotatedGenomeSource(annotation.phage)) throw new Error('Coding consequences require a bundled GenBank or embedded-FASTA GFF3 annotation.');
      if (annotation.sequence !== reference.sequence) throw new Error('Annotation bases and origin must exactly match the recorded reference.');
      values.annotation.geneIds?.forEach(id => this.checkSelection(annotation, id));
      genomes.push(annotation);
      request = { kind: 'annotate', input, options, annotation: annotation.original,
        selection: { annotationRecord: values.annotation.contentId, geneIds: values.annotation.geneIds } };
    }
    // The execution backend receives its own copy, not our publication guard.
    const record = await this.environment.pangenome!(structuredClone(request), signal);
    abort(signal);
    if (record.method.id !== 'alignment-pangenome' || record.inputs.length !== (values.annotation ? 2 : 1)
      || !commandValuesEqual(record.inputs.find(i => i.id === 'sequences')?.data, analysisJson(input))
      || !commandValuesEqual(values.annotation ? record.parameters.graph : record.parameters, analysisJson(options))) {
      throw new Error('Pangenome worker result does not match the submitted inputs or settings.');
    }
    if (request.kind === 'annotate' && (!commandValuesEqual(record.inputs.find(i => i.id === 'genbank' || i.id === 'annotation')?.data, analysisJson(request.annotation))
      || record.parameters.annotationRecord !== request.selection!.annotationRecord
      || !commandValuesEqual(record.parameters.geneIds, request.selection!.geneIds === null ? null : [...request.selection!.geneIds!].sort((a, b) => a - b)))) {
      throw new Error('Coding evidence does not match the recorded annotation or CDS selection.');
    }
    return { record, genomes };
  }
  private async result(record: AnalysisRecord, genomes: readonly LocalGenome[], signal: AbortSignal) {
    abort(signal);
    const owner = this.capture;
    // Verify the complete snapshot before recording its identity or publishing
    // its output, including when complete-archive retention is not requested.
    const copy = await parseAnalysisRecord(serializeAnalysisRecord(record));
    abort(signal);
    genomes.forEach(genome => this.matchLoaded(genome, signal));
    return { output: analysisJson({ method: copy.method, cacheKey: copy.cacheKey, resultId: copy.resultId }),
      apply: (activeSignal: AbortSignal) => {
        abort(activeSignal); genomes.forEach(genome => this.matchLoaded(genome, activeSignal));
        // Retention is opt-in. A limit failure stops the run before this result
        // is accepted, rather than evicting an earlier analysis to make room.
        if (owner && this.capture === owner && owner.running) owner.collector.add(copy);
        this.publish({ result: copy, lastAnalysis: copy });
      } };
  }
  /** Recompute the current tape and retain every distinct result, not just its
   * last analysis. Repetitions retain separate ordered execution identities.
   */
  replayWithResults = (repetitions = 1, signal?: AbortSignal): Promise<string> => this.collectResults(repetitions, null, signal);
  /** Review/load is separate: never replace a different active tape implicitly. */
  verifyCompleteResults = async (content: string, signal?: AbortSignal): Promise<string> => {
    const revision = this.commandRevision;
    const expected = await parseWorkflowResults(content, signal);
    if (revision !== this.commandRevision) throw new DOMException('Workflow changed during archive validation.', 'AbortError');
    return this.collectResults(expected.repetitions, expected, signal);
  };
  private async collectResults(repetitions: number, expected: WorkflowResults | null, signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) abort(signal);
    if (this.capture || this.commands.getSnapshot().mode !== 'idle') throw new Error('Stop recording or cancel running work before retaining complete results.');
    const currentTape = this.commands.export();
    if (expected && !commandValuesEqual(analysisJson(parseCommandTape(currentTape)), analysisJson(parseCommandTape(expected.tapeJson)))) {
      throw new Error('Load and review this archive\'s workflow before verifying its complete results.');
    }
    const tapeJson = expected?.tapeJson ?? currentTape;
    workflowResultIndex(tapeJson, repetitions); // Reject noncanonical outputs before executing anything.
    const owner = { collector: new WorkflowResultCollector(), controller: new AbortController(), running: true };
    this.capture = owner;
    const cancel = () => {
      owner.controller.abort();
      if (this.capture === owner && owner.running) this.commands.cancel();
    };
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      if (signal?.aborted) cancel();
      abort(owner.controller.signal);
      await this.commands.replay(repetitions);
      owner.running = false;
      const revision = this.commandRevision;
      abort(owner.controller.signal);
      const content = await owner.collector.finish(tapeJson, repetitions, owner.controller.signal);
      const archive = await parseWorkflowResults(content, owner.controller.signal);
      if (expected && (archive.records.length !== expected.records.length || archive.records.some((record, i) =>
        serializeAnalysisRecord(record) !== serializeAnalysisRecord(expected.records[i])))) {
        throw new Error('Fresh workflow evidence differs from the saved complete results.');
      }
      abort(owner.controller.signal);
      if (revision !== this.commandRevision) throw new DOMException('Workflow changed before complete results were accepted.', 'AbortError');
      this.publish({ completeResults: archive });
      return content;
    } finally {
      signal?.removeEventListener('abort', cancel);
      if (this.capture === owner) this.capture = null;
    }
  }
  exportCompleteResults = (): string => {
    if (!this.snapshot.completeResults) throw new Error('No complete verified workflow results are available.');
    return serializeWorkflowResults(this.snapshot.completeResults);
  };
  /** Checksums and source review are not numerical verification. Import never
   * runs a command, adds a genome, or replaces a previous completed archive.
   */
  loadResultsAndReview = async (content: string, signal: AbortSignal): Promise<{ inputs: GenomeImportResult; archive: WorkflowResults; repetitions: number; records: number }> => {
    const revision = this.commandRevision;
    const archive = await parseWorkflowResults(content, signal);
    if (revision !== this.commandRevision) throw new DOMException('Workflow changed during archive review.', 'AbortError');
    const inputs = await this.loadAndReview(archive.tapeJson, signal);
    // Return loaded evidence for explicit inspection, never publish it as a verified run.
    return { inputs, archive, repetitions: archive.repetitions, records: archive.records.length };
  };
  private checkSelection(genome: LocalGenome, selected: number | null, requireCDS = true): void {
    if (selected !== null && !genome.phage.genes.some(gene => gene.id === selected && (!requireCDS || gene.type === 'CDS'))) throw new Error('The selected CDS is unavailable in this exact annotation snapshot.');
  }
  private async validateContext(context: CommandValue, signal: AbortSignal): Promise<void> {
    fields(context, ['bundle']);
    if (context.bundle !== null && typeof context.bundle !== 'string') throw new Error('A portable local-genome input bundle or explicit null is required.');
    if (context.bundle === null) {
      this.expectedBundle = null; this.expectedGenomes = [];
      abort(signal); return;
    }
    if (this.expectedBundle !== context.bundle) {
      const parsed = await this.environment.parseBundle(context.bundle, signal);
      abort(signal);
      this.expectedGenomes = structuredClone(parsed.genomes);
      this.expectedBundle = context.bundle;
    }
    let sources = this.loadedSources.get(signal);
    if (!sources) { sources = new Map(); this.loadedSources.set(signal, sources); }
    // Different filenames, line endings, wrapping and canonical JSON layouts
    // can represent the same imported content ID. Reparse a different source
    // through the bounded worker importer rather than trusting that ID alone.
    // Multi-record originals parse once, and verified sources remain pinned
    // across every command/repetition of this operation.
    const parsedSources = new Map<string, GenomeImportResult>();
    for (const expected of this.expectedGenomes) {
      const id = expected.phage.localGenome!.contentId;
      if (!sources.has(id)) {
        const loaded = this.loadedGenome(expected), original = { ...loaded.original };
        if (original.text !== expected.original.text) {
          let parsed = parsedSources.get(original.text);
          if (!parsed) {
            parsed = await this.environment.parseBundle(exportLocalGenomeBundle([{ ...expected, original }]), signal);
            abort(signal);
            parsedSources.set(original.text, parsed);
          }
          const matches = parsed.genomes.filter(genome => genome.phage.localGenome?.contentId === id);
          if (matches.length !== 1 || matches[0].sequence !== expected.sequence
            || !commandValuesEqual(analysisJson(matches[0].phage), analysisJson(expected.phage))) {
            throw new Error(`Local genome ${id.slice(0, 12)} has changed original source content.`);
          }
        }
        sources.set(id, original);
      }
      this.matchLoaded(expected, signal);
    }
    abort(signal);
  }
  private loadedGenome(expected: LocalGenome): LocalGenome {
    const id = expected.phage.localGenome!.contentId;
    const matches = this.environment.genomes().filter(item => item.phage.localGenome?.contentId === id);
    if (matches.length > 1) throw new Error('Duplicate loaded genome content identity.');
    const loaded = matches[0];
    if (!loaded) throw new Error(`Missing local genome ${id.slice(0, 12)}. Add the workflow's bundled genomes before replay.`);
    if (loaded.sequence !== expected.sequence || !commandValuesEqual(analysisJson(loaded.phage), analysisJson(expected.phage))) {
      throw new Error(`Local genome ${id.slice(0, 12)} has changed sequence or annotations.`);
    }
    return loaded;
  }
  private matchLoaded(expected: LocalGenome, signal: AbortSignal): void {
    abort(signal);
    const loaded = this.loadedGenome(expected), id = expected.phage.localGenome!.contentId;
    const original = this.loadedSources.get(signal)?.get(id);
    const captured = this.expectedGenomes.find(genome => genome.phage.localGenome?.contentId === id)?.original;
    if (!original || !captured || loaded.original.name !== original.name || loaded.original.text !== original.text
      || expected.original.name !== captured.name || expected.original.text !== captured.text) {
      throw new Error(`Local genome ${id.slice(0, 12)} has changed original source during execution.`);
    }
  }
  private async genome(id: string, signal: AbortSignal): Promise<LocalGenome> {
    return (await this.selectedGenomes([id], signal))[0];
  }
  private async selectedGenomes(ids: readonly string[], signal: AbortSignal): Promise<LocalGenome[]> {
    await this.validateContext(this.commands.getSnapshot().tape.context, signal);
    return ids.map(id => {
      const expected = this.expectedGenomes.find(item => item.phage.localGenome?.contentId === id);
      if (!expected) throw new Error('The command refers to a genome outside the recorded input bundle.');
      this.matchLoaded(expected, signal);
      // Analyses that consume original GenBank text must receive the recorded
      // source, even when an equivalent current import uses a different file.
      return structuredClone(expected);
    });
  }
  start = (name: string): void => {
    const hasGenomes = this.environment.genomes().length > 0;
    if (!hasGenomes && !this.environment.experiment) throw new Error('Add local genomes before recording a workflow.');
    this.commands.start(name, { bundle: hasGenomes ? this.environment.bundle() : null });
    this.expectedBundle = null; this.expectedGenomes = [];
    this.history = []; this.historyIndex = -1;
    this.publish({ view: null, result: null, lastAnalysis: null });
  };
  /** Import remains declarative. Adding bundled genomes is a separate, explicit user action. */
  load = (content: string): void => {
    const tape = parseCommandTape(content);
    fields(tape.context, ['bundle']);
    if (tape.context.bundle !== null && typeof tape.context.bundle !== 'string') throw new Error('Workflow has no input bundle or explicit null.');
    this.commands.load(content);
    this.expectedBundle = null; this.expectedGenomes = [];
    this.history = []; this.historyIndex = -1;
    this.publish({ view: null, result: null, lastAnalysis: null });
  };
  /** Parse private inputs before replacing an accepted tape or result. */
  loadAndReview = async (content: string, signal: AbortSignal): Promise<GenomeImportResult> => {
    const revision = this.commandRevision;
    const tape = parseCommandTape(content);
    fields(tape.context, ['bundle']);
    if (tape.context.bundle !== null && typeof tape.context.bundle !== 'string') throw new Error('Workflow has no input bundle or explicit null.');
    const parsed = tape.context.bundle === null ? { genomes: [] } : await this.environment.parseBundle(tape.context.bundle, signal);
    abort(signal);
    if (revision !== this.commandRevision) throw new DOMException('Workflow changed during source review.', 'AbortError');
    this.load(content);
    return parsed;
  };
  bundledInputs = async (signal: AbortSignal): Promise<GenomeImportResult> => {
    const context = this.commands.getSnapshot().tape.context;
    fields(context, ['bundle']);
    if (context.bundle !== null && typeof context.bundle !== 'string') throw new Error('Workflow has no input bundle or explicit null.');
    const parsed = context.bundle === null ? { genomes: [] } : await this.environment.parseBundle(context.bundle, signal);
    abort(signal); return parsed;
  };
  /** Undo/redo emits another absolute canonical navigation command when recording. */
  moveHistory = async (direction: -1 | 1): Promise<void> => {
    if (!['idle', 'recording'].includes(this.commands.getSnapshot().mode)) throw new Error('Cancel running work before navigating history.');
    const target = this.historyIndex + direction;
    if (target < 0 || target >= this.history.length) throw new Error('No saved view in that direction.');
    this.historyTarget = target;
    const task = this.commands.dispatch(this.ids.view, analysisJson(this.history[target]));
    this.historyTarget = null; // The adapter captures this synchronously, before its first await.
    await task;
  };
}
