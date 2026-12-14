/** Standalone experiment verification shared by browser and native workers.
 * Parsing establishes content integrity. Only the original method's recomputation
 * and a complete canonical comparison establish numerical replay.
 */
import { parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from './analysis-result';
import { GC_SKEW_METHOD } from './analysis/gc-skew';
import { EXACT_REPEAT_METHOD } from './analysis/exact-repeat-pairs';
import { MOSAIC_METHOD } from './analysis/recombination-radar';
import { PROTEIN_ALIGNMENT_METHOD, PROTEIN_COORDINATE_METHOD, PROTEIN_STRUCTURE_METHOD } from './analysis/tail-fiber-structure';
import { SPACER_METHOD } from './analysis/spacer-reference';
import { PERIODICITY_METHOD } from './analysis/periodicity';

export type AnalysisReplayFormat = 'json' | 'tsv' | 'fasta';
export interface AnalysisReplayResult {
  record: AnalysisRecord;
  /** Binds the exact submitted text, including its original whitespace. */
  inputSha256: string;
  exportText: string | null;
  formats: AnalysisReplayFormat[];
}

/** This boundary accepts text, never filenames, URLs or executable commands.
 * Call it in an owned worker so cancellation also terminates synchronous work.
 * Unknown methods remain inspectable through parseAnalysisRecord, but cannot
 * acquire a verified status through this dispatcher.
 */
export async function replayAnalysisRecord(
  content: string, format: AnalysisReplayFormat | 'none' = 'json',
): Promise<AnalysisReplayResult> {
  if (!['none', 'json', 'tsv', 'fasta'].includes(format)) throw new Error('Unsupported experiment export format.');
  if (typeof content !== 'string' || content.length > 10 * 1024 * 1024
    || new TextEncoder().encode(content).length > 10 * 1024 * 1024) throw new Error('Analysis record exceeds the 10 MiB limit.');
  const submitted = content;
  content = content.replace(/^\uFEFF/, '');
  const saved = await parseAnalysisRecord(content);
  let fresh: AnalysisRecord;
  let table: ((record: AnalysisRecord) => string) | undefined;
  let fasta: ((record: AnalysisRecord) => string) | undefined;
  if (saved.method.id.startsWith('simulation-')) {
    const { replaySimulationExperiment } = await import('./simulation-experiment');
    fresh = (await replaySimulationExperiment(content)).record;
  } else if (saved.method.id === 'aligned-sequence-logo') {
    const { replaySequenceLogoRecord, exportSequenceLogoTsv } = await import('./analysis/sequence-logo');
    fresh = (await replaySequenceLogoRecord(content)).record;
    table = exportSequenceLogoTsv;
  } else if (saved.method.id === 'genomic-signature-neighborhood') {
    const { replaySignatureNeighborhoodRecord, exportSignatureNeighborhoodTsv } = await import('./analysis/pca');
    fresh = await replaySignatureNeighborhoodRecord(content);
    table = exportSignatureNeighborhoodTsv;
  } else if (saved.method.id === 'sequence-genomic-signature-pca') {
    const { replayGenomicSignatureExperiment, exportGenomicSignatureTsv, exportGenomicSignatureFasta } = await import('./analysis/genomic-signature-experiment');
    const experiment = await replayGenomicSignatureExperiment(content);
    fresh = experiment.record;
    table = () => exportGenomicSignatureTsv(experiment);
    fasta = () => exportGenomicSignatureFasta(experiment);
  } else if (saved.method.id === 'genbank-codon-reference') {
    const { replayCodonReferenceCorpus } = await import('./analysis/codon-reference-corpus');
    fresh = (await replayCodonReferenceCorpus(content)).record;
  } else if (saved.method.id === 'annotated-codon-bias') {
    const { replayAnnotatedCodonBiasRecord, exportAnnotatedCodonBiasTsv } = await import('./analysis/codon-bias');
    fresh = (await replayAnnotatedCodonBiasRecord(content)).record;
    table = exportAnnotatedCodonBiasTsv;
  } else if (saved.method.id === 'genome-annotated-cds-export') {
    const { replayGenomeCdsExperiment, exportGenomeCdsTable } = await import('./genome-cds-export');
    const experiment = await replayGenomeCdsExperiment(content);
    fresh = experiment.record;
    table = () => exportGenomeCdsTable(experiment);
  } else if (saved.method.id === 'aligned-cds-consequences') {
    const { replayCdsConsequenceExperiment, exportCdsConsequenceTable } = await import('./analysis/cds-consequences');
    const experiment = await replayCdsConsequenceExperiment(content);
    fresh = experiment.record;
    table = () => exportCdsConsequenceTable(experiment);
  } else if (saved.method.id === 'sourced-host-flux') {
    const { replayHostFluxRecord } = await import('./analysis/host-metabolism');
    fresh = (await replayHostFluxRecord(content)).record;
  } else if (saved.method.id === 'host-gene-knockout') {
    const { replayHostGeneRecord } = await import('./analysis/host-gene-knockout');
    fresh = (await replayHostGeneRecord(content)).record;
  } else if (saved.method.id === 'host-gene-interactions') {
    const { replayHostGeneInteractionRecord, exportHostGeneInteractionsTsv } = await import('./analysis/host-gene-knockout');
    fresh = (await replayHostGeneInteractionRecord(content)).record;
    table = exportHostGeneInteractionsTsv;
  } else if (saved.method.id === 'host-annotation-flux') {
    const { replayHostAnnotationRecord } = await import('./analysis/host-annotation-mapping');
    fresh = (await replayHostAnnotationRecord(content)).record;
  } else if (saved.method.id === 'local-environmental-evidence') {
    const { replayEnvironmentalAnalysisRecord, environmentalEvidenceTsv } = await import('./analysis/environmental-evidence');
    const experiment = await replayEnvironmentalAnalysisRecord(content);
    fresh = experiment.record;
    table = () => environmentalEvidenceTsv(experiment.dataset, experiment.analysis);
  } else if (saved.method.id === 'deposited-host-interaction-evidence') {
    const { replayDepositedHostInteractionRecord, exportDepositedHostInteractionTsv } = await import('./analysis/host-interaction-evidence');
    fresh = (await replayDepositedHostInteractionRecord(content)).record;
    table = exportDepositedHostInteractionTsv;
  } else if (saved.method.id === 'equilibrium-binding') {
    const { replayBindingRecord, exportBindingTsv } = await import('./analysis/equilibrium-binding');
    fresh = await replayBindingRecord(content);
    table = exportBindingTsv;
  } else if (saved.method.id === 'controlled-adsorption') {
    const { replayAdsorptionRecord, exportAdsorptionTsv } = await import('./analysis/adsorption-assay');
    fresh = await replayAdsorptionRecord(content);
    table = exportAdsorptionTsv;
  } else if (saved.method.id === 'resistance-cocktail-simulation') {
    const { replayResistanceExperimentRecord, exportResistanceExperimentTsv } = await import('./analysis/resistance-evolution');
    fresh = (await replayResistanceExperimentRecord(content)).record;
    table = exportResistanceExperimentTsv;
  } else if (saved.method.id === 'sequence-dot-plot') {
    const { replayDotPlotExperiment, exportDotPlotExperimentTsv } = await import('./analysis/dot-plot');
    const source = saved.inputs[0];
    if (saved.inputs.length !== 1 || typeof source.data !== 'string' || (source.source !== 'local' && source.source !== 'catalog')) {
      throw new Error('Dot plot replay requires an embedded exact local or catalog sequence.');
    }
    fresh = (await replayDotPlotExperiment(content, {
      sequence: source.data, accession: source.accession, source: source.source,
    })).record;
    table = exportDotPlotExperimentTsv;
  } else if (saved.method.id === 'sequence-pairwise-dot-plot') {
    const { replayPairwiseDotPlotExperiment, exportPairwiseDotPlotExperimentTsv } = await import('./analysis/dot-plot');
    const row = saved.inputs[0], column = saved.inputs[1];
    if (saved.inputs.length !== 2 || row.id !== 'rowSequence' || column.id !== 'columnSequence'
      || typeof row.data !== 'string' || typeof column.data !== 'string'
      || (row.source !== 'local' && row.source !== 'catalog')
      || (column.source !== 'local' && column.source !== 'catalog')) {
      throw new Error('Pairwise replay requires ordered row/Y and column/X local or catalog sequences.');
    }
    fresh = (await replayPairwiseDotPlotExperiment(content,
      { sequence: row.data, accession: row.accession, source: row.source },
      { sequence: column.data, accession: column.accession, source: column.source })).record;
    table = exportPairwiseDotPlotExperimentTsv;
  } else if (saved.method.id === 'attachment-reconstruction') {
    const { replayAttachmentExperiment, exportAttachmentProductsFasta } = await import('./analysis/prophage-excision');
    fresh = (await replayAttachmentExperiment(content)).record;
    fasta = exportAttachmentProductsFasta;
  } else if (saved.method.id === 'prophage-excision-reconstruction') {
    const { replayProphageExcisionRecord, exportAttachmentProductsFasta } = await import('./analysis/prophage-excision');
    fresh = (await replayProphageExcisionRecord(content)).record;
    fasta = exportAttachmentProductsFasta;
  } else if (saved.method.id === 'rna-maximum-pairing') {
    const { replayRNAStructureRecord, exportRNAStructureTsv } = await import('./analysis/rna-structure-experiment');
    fresh = (await replayRNAStructureRecord(content)).record;
    table = exportRNAStructureTsv;
  } else if (saved.method.id === 'extracellular-pfu-growth') {
    const { replayGrowthCurveRecord, exportGrowthCurveTsv } = await import('./analysis/one-step-growth');
    fresh = await replayGrowthCurveRecord(content); table = exportGrowthCurveTsv;
  } else if (saved.method.id === 'mechanistic-growth-fit' || saved.method.id === 'joint-mechanistic-growth-fit') {
    const { replayGrowthRecord } = await import('./analysis/growth-inference');
    fresh = (await replayGrowthRecord(content)).record;
  } else if (saved.method.id === 'mechanistic-growth-profile' || saved.method.id === 'joint-mechanistic-growth-profile') {
    const { replayGrowthProfile } = await import('./analysis/growth-profile');
    // The fitter also returns its baseline as .record. Preserve the requested
    // profile and its complete uncertainty/identifiability evidence instead.
    fresh = (await replayGrowthProfile(content)).profileRecord;
  } else if (saved.method.id === 'plaque-count-growth') {
    const { replayPlaqueGrowthRecord, exportPlaqueGrowthTsv } = await import('./analysis/plaque-growth');
    fresh = await replayPlaqueGrowthRecord(content); table = exportPlaqueGrowthTsv;
  } else if (saved.method.id === 'plaque-count-eop') {
    const { replayPlaqueEopExperiment, exportPlaqueEopTsv } = await import('./analysis/host-range-evidence');
    fresh = (await replayPlaqueEopExperiment(content)).record;
    table = exportPlaqueEopTsv;
  } else if (saved.method.id === 'plaque-count-inactivation') {
    const { replayInactivationRecord, exportInactivationTsv } = await import('./analysis/virion-stability');
    fresh = await replayInactivationRecord(content); table = exportInactivationTsv;
  } else if (saved.method.id === 'measured-epistasis-assay') {
    const { replayEpistasisAssayExperiment, exportEpistasisAssayTsv } = await import('./analysis/epistasis-evidence');
    fresh = (await replayEpistasisAssayExperiment(content)).record;
    table = record => exportEpistasisAssayTsv(record, record.method.version === '2' ? 'interactions' : 'pairs');
  } else if (saved.method.id === 'restriction-digest') {
    const { replayRestrictionDigestRecord, exportRestrictionDigestTsv } = await import('./analysis/restriction-digest');
    fresh = await replayRestrictionDigestRecord(content);
    table = exportRestrictionDigestTsv;
  } else if (saved.method.id === GC_SKEW_METHOD.id) {
    const { replayGCSkewRecord, exportGCSkewTsv } = await import('./analysis/gc-skew');
    fresh = await replayGCSkewRecord(content);
    table = exportGCSkewTsv;
  } else if (saved.method.id === EXACT_REPEAT_METHOD.id) {
    const { replayExactRepeatRecord, exportExactRepeatPairsTsv } = await import('./analysis/exact-repeat-pairs');
    fresh = await replayExactRepeatRecord(content);
    table = exportExactRepeatPairsTsv;
  } else if (saved.method.id === MOSAIC_METHOD.id) {
    const { replayMosaicExperiment, exportMosaicTsv } = await import('./analysis/recombination-radar');
    fresh = (await replayMosaicExperiment(content)).record;
    table = exportMosaicTsv;
  } else if (saved.method.id === 'composition-island-evidence') {
    const { replayCompositionIslandExperiment, exportCompositionIslandsTsv } = await import('../../comparison/src/hgt-tracer');
    const experiment = await replayCompositionIslandExperiment(content);
    fresh = experiment.record;
    table = () => exportCompositionIslandsTsv(experiment);
  } else if (saved.method.id === 'annotation-order-synteny') {
    const { replaySyntenyExperiment, exportSyntenyTsv } = await import('../../comparison/src/synteny-experiment');
    const experiment = await replaySyntenyExperiment(content);
    fresh = experiment.record;
    table = () => exportSyntenyTsv(experiment, 'blocks');
  } else if (saved.method.id === 'aligned-dna-site-compatibility') {
    const { replayCompatibilityExperiment, exportCompatibilityPairsTsv } = await import('./analysis/alignment-compatibility');
    const experiment = await replayCompatibilityExperiment(content);
    fresh = experiment.record;
    table = () => exportCompatibilityPairsTsv(experiment);
  } else if (saved.method.id === 'aligned-dna-cohort-diversity') {
    const { replayAlignmentDiversityExperiment, exportAlignmentDiversityTsv } = await import('./analysis/alignment-diversity');
    const experiment = await replayAlignmentDiversityExperiment(content);
    fresh = experiment.record;
    table = () => exportAlignmentDiversityTsv(experiment);
  } else if (saved.method.id === 'aligned-dna-population-differentiation') {
    const { replayPopulationDifferentiationExperiment, exportPopulationDifferentiationTsv } = await import('./analysis/population-differentiation');
    const experiment = await replayPopulationDifferentiationExperiment(content);
    fresh = experiment.record;
    table = () => exportPopulationDifferentiationTsv(experiment);
  } else if (saved.method.id === 'aligned-codon-dnds') {
    const { replayCodonSelectionRecord } = await import('./analysis/codon-selection');
    fresh = (await replayCodonSelectionRecord(content)).record;
  } else if (saved.method.id === 'abundance-clr-nmf') {
    const { replayAbundanceAnalysis } = await import('./analysis/abundance');
    fresh = (await replayAbundanceAnalysis(content)).record;
  } else if (saved.method.id === 'abundance-community-permanova') {
    const { replayAbundanceComparison, exportAbundanceComparisonTsv } = await import('./analysis/abundance-comparison');
    fresh = (await replayAbundanceComparison(content)).record;
    table = exportAbundanceComparisonTsv;
  } else if (saved.method.id === PROTEIN_ALIGNMENT_METHOD.id) {
    const { replayProteinAlignmentExperiment, exportProteinAlignmentTsv } = await import('./analysis/tail-fiber-structure');
    fresh = (await replayProteinAlignmentExperiment(content)).record;
    table = exportProteinAlignmentTsv;
  } else if (saved.method.id === PROTEIN_COORDINATE_METHOD.id) {
    const { replayProteinCoordinateExperiment, exportProteinCoordinateTsv } = await import('./analysis/tail-fiber-structure');
    fresh = (await replayProteinCoordinateExperiment(content)).record;
    table = exportProteinCoordinateTsv;
  } else if (saved.method.id === PROTEIN_STRUCTURE_METHOD.id) {
    const { replayProteinStructureExperiment, exportProteinStructureTsv } = await import('./analysis/tail-fiber-structure');
    fresh = (await replayProteinStructureExperiment(content)).record;
    table = exportProteinStructureTsv;
  } else if (saved.method.id === 'supplied-protein-rigid-superposition') {
    const { replayProteinSuperpositionExperiment, exportProteinSuperpositionTsv } = await import('./analysis/protein-superposition');
    fresh = (await replayProteinSuperpositionExperiment(content)).record;
    table = exportProteinSuperpositionTsv;
  } else if (saved.method.id === SPACER_METHOD.id) {
    const { replayStandaloneSpacerRecord, exportSpacerHitsTsv } = await import('./analysis/spacer-reference');
    const experiment = await replayStandaloneSpacerRecord(content);
    fresh = experiment.record;
    table = () => exportSpacerHitsTsv(experiment);
  } else if (saved.method.id === 'genome-comparison') {
    const { replayGenomeComparisonExperiment } = await import('../../comparison/src/comparison-experiment');
    fresh = (await replayGenomeComparisonExperiment(content)).record;
  } else if (saved.method.id === 'genome-region-comparison') {
    const { replayRegionComparisonExperiment, exportRegionComparisonTsv } = await import('../../comparison/src/region-comparison-experiment');
    const experiment = await replayRegionComparisonExperiment(content);
    fresh = experiment.record;
    table = () => exportRegionComparisonTsv(experiment);
  } else if (saved.method.id === 'alignment-pangenome') {
    const { replayAlignmentPangenome } = await import('./analysis/alignment-pangenome');
    fresh = (await replayAlignmentPangenome(content)).record;
  } else if (saved.method.id === 'pangenome-aligned-inversions') {
    const { replayPangenomeInversionExperiment, exportPangenomeInversionsTsv } = await import('./analysis/pangenome-inversions');
    const experiment = await replayPangenomeInversionExperiment(content);
    fresh = experiment.record;
    table = () => exportPangenomeInversionsTsv(experiment);
  } else if (saved.method.id === 'aligned-dna-neighbor-joining') {
    const { replayAlignedPhylogenyExperiment } = await import('./analysis/aligned-phylogeny');
    fresh = (await replayAlignedPhylogenyExperiment(content)).record;
  } else if (saved.method.id === 'explicit-outgroup-rooted-nj') {
    const { replayRootedPhylogenyExperiment } = await import('./analysis/phylogeny-rooting');
    fresh = (await replayRootedPhylogenyExperiment(content)).record;
  } else if (saved.method.id === 'fixed-root-temporal-signal') {
    const { replayTemporalRecord } = await import('./analysis/temporal-signal');
    fresh = (await replayTemporalRecord(content)).record;
  } else if (saved.method.id === 'rooted-nj-temporal-signal') {
    const { replayRootedTemporalExperiment } = await import('./analysis/phylogeny-temporal');
    fresh = (await replayRootedTemporalExperiment(content)).record;
  } else if (saved.method.id === 'fixed-root-strict-clock-dating') {
    const { replayDatedTreeRecord } = await import('./analysis/strict-clock');
    fresh = (await replayDatedTreeRecord(content)).datingRecord;
  } else if (saved.method.id === 'rooted-nj-strict-clock-dating') {
    const { replayRootedDatingExperiment } = await import('./analysis/phylogeny-temporal');
    // The linked replay also returns its temporal parent as .record.
    // Verify/export the requested clock result, retaining its complete lineage.
    fresh = (await replayRootedDatingExperiment(content)).datingRecord;
  } else if (saved.method.id === 'conditional-coalescent-skyline') {
    const { replaySkylineExperiment, exportSkylineTsv } = await import('./analysis/coalescent-skyline');
    fresh = (await replaySkylineExperiment(content)).record;
    table = exportSkylineTsv;
  } else if (saved.method.id === 'jc69-fixed-topology-branch-fit') {
    const { replayJc69BranchFitExperiment, exportJc69BranchFitTsv } = await import('./analysis/phylogeny-likelihood-fit');
    const experiment = await replayJc69BranchFitExperiment(content);
    fresh = experiment.record;
    table = () => exportJc69BranchFitTsv(experiment);
  } else if (saved.method.id === 'jc69-fitted-ancestral') {
    const { replayFittedAncestralExperiment } = await import('./analysis/phylogeny-likelihood-fit');
    const { ancestralFasta } = await import('./analysis/ancestral-reconstruction');
    const experiment = await replayFittedAncestralExperiment(content);
    fresh = experiment.record;
    fasta = () => ancestralFasta(experiment.result);
  } else if (saved.method.id === 'ancestral-jc69' || saved.method.id === 'ancestral-reversible-dna') {
    const { replayAncestralRecord } = await import('./analysis/ancestral-reconstruction');
    fresh = (await replayAncestralRecord(content)).record;
  } else if (saved.method.id === 'rooted-nj-ancestral') {
    const { replayRootedAncestralExperiment } = await import('./analysis/phylogeny-rooting');
    fresh = (await replayRootedAncestralExperiment(content)).record;
  } else if (saved.method.id === 'reference-codon-adaptation') {
    const { replayReferenceCodonExperiment } = await import('./analysis/codon-reference');
    fresh = (await replayReferenceCodonExperiment(content)).record;
  } else if (saved.method.id === 'reference-codon-pair-adaptation') {
    const { replayReferenceCodonPairExperiment, exportReferenceCodonPairTable } = await import('./analysis/codon-pair-reference');
    const experiment = await replayReferenceCodonPairExperiment(content);
    fresh = experiment.record;
    table = () => exportReferenceCodonPairTable(experiment);
  } else if (saved.method.id === 'reference-trna-adaptation') {
    const { replayReferenceTrnaExperiment, exportReferenceTrnaTable } = await import('./analysis/trna-reference');
    const experiment = await replayReferenceTrnaExperiment(content);
    fresh = experiment.record;
    table = () => exportReferenceTrnaTable(experiment);
  } else if (saved.method.id === PERIODICITY_METHOD.id) {
    const { replayPeriodicityRecord, exportPeriodicityTsv } = await import('./analysis/periodicity');
    fresh = (await replayPeriodicityRecord(content)).record;
    table = exportPeriodicityTsv;
  } else if (saved.method.id === 'non-b-dna-motifs') {
    const { replayNonBDNARecord, exportNonBDNATsv } = await import('./analysis/non-b-dna');
    fresh = (await replayNonBDNARecord(content)).record;
    table = exportNonBDNATsv;
  } else {
    throw new Error('Unsupported experiment method: ' + saved.method.id
      + '. The original record can be inspected, but this workspace cannot numerically replay it.');
  }
  // The generic parser permits additional properties outside the hashed
  // contract. Compare every canonical field so unsupported record content
  // cannot acquire a verified status alongside an otherwise valid payload.
  if (serializeAnalysisRecord(fresh) !== serializeAnalysisRecord(saved)) {
    throw new Error('Recomputed experiment identity or complete record differs from the saved record.');
  }
  if (format === 'tsv' && !table) {
    throw new Error('TSV export is not defined for ' + saved.method.id + '; use --format json to retain the complete verified experiment.');
  }
  if (format === 'fasta' && !fasta) {
    throw new Error('FASTA output is defined only for attachment integration and prophage excision; use --format json for the complete experiment.');
  }
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(submitted));
  return {
    record: fresh,
    inputSha256: Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join(''),
    formats: ['json', ...(table ? ['tsv' as const] : []), ...(fasta ? ['fasta' as const] : [])],
    exportText: format === 'json' ? serializeAnalysisRecord(fresh)
      : format === 'tsv' ? table!(fresh) : format === 'fasta' ? fasta!(fresh) : null,
  };
}
