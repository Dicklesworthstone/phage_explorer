/**
 * Genome Comparison Types
 *
 * Comprehensive type definitions for sophisticated phage genome comparison
 * using multiple statistical and bioinformatics metrics.
 */

import type { SequenceDiffResult, SequenceDiffStats } from './sequence-diff';

// K-mer analysis results
export interface KmerAnalysis {
  k: number;                          // K-mer length used
  uniqueKmersA: number;               // Unique k-mers in sequence A
  uniqueKmersB: number;               // Unique k-mers in sequence B
  sharedKmers: number;                // K-mers present in both
  jaccardIndex: number;               // |A ∩ B| / |A ∪ B|
  containmentAinB: number;            // |A ∩ B| / |A| (how much of A is in B)
  containmentBinA: number;            // |A ∩ B| / |B| (how much of B is in A)
  cosineSimilarity: number;           // Cosine of angle between frequency vectors
  brayCurtisDissimilarity: number;    // Ecological distance metric
}

// Information theory metrics
export interface InformationTheoryMetrics {
  k: number;
  coverage: {
    totalWindowsA: number;
    totalWindowsB: number;
    resolvedWindowsA: number;
    resolvedWindowsB: number;
    pairedWindowSlots: number;        // Same start positions in the common input prefix
    resolvedWindowPairs: number;      // Both k-mers contain only A/C/G/T
  };
  entropyA: number | null;            // Full-input marginal entropy (bits/base); null without resolved windows
  entropyB: number | null;
  pairedEntropyA: number | null;      // Marginal entropy on jointly resolved positions (bits/base)
  pairedEntropyB: number | null;
  jointEntropy: number | null;        // Joint entropy on those same pairs (bits/base)
  mutualInformation: number | null;   // I(A;B) = pairedEntropyA + pairedEntropyB - jointEntropy
  normalizedMI: number | null;        // 2*I/(pairedEntropyA+pairedEntropyB); null without pairs or entropy
  normalizedMIUnavailableReason: string | null;
  jensenShannonDivergence: number | null; // Full-input k-mer distributions (bits/k-mer); null if either is absent
  kullbackLeiblerAtoB: number | null;  // KL with the declared floor for denominator probabilities in B
  kullbackLeiblerBtoA: number | null;
  relativeEntropy: number | null;     // Average of the floored KL divergences
  klProbabilityFloor: number;
}

// Rank correlation metrics (for frequency distributions)
export interface RankCorrelationMetrics {
  spearmanRho: number;                // Spearman's ρ - rank correlation
  spearmanPValue: number;             // P-value for Spearman's test
  kendallTau: number;                 // Kendall's τ - concordance measure
  kendallPValue: number;              // P-value for Kendall's test
  hoeffdingD: number;                 // Hoeffding's D - detects nonlinear dependence
  // Interpretation helpers
  spearmanStrength: CorrelationStrength;
  kendallStrength: CorrelationStrength;
}

export type CorrelationStrength =
  | 'perfect'      // |r| = 1
  | 'very_strong'  // 0.9 ≤ |r| < 1
  | 'strong'       // 0.7 ≤ |r| < 0.9
  | 'moderate'     // 0.5 ≤ |r| < 0.7
  | 'weak'         // 0.3 ≤ |r| < 0.5
  | 'negligible';  // |r| < 0.3

// Edit distance metrics
export interface EditDistanceMetrics {
  levenshteinDistance: number;        // Raw edit distance
  normalizedLevenshtein: number;      // Normalized to [0,1] where 0 = identical
  levenshteinSimilarity: number;      // 1 - normalized (1 = identical)
  insertions: number | null;          // Exact alignment operations; null for sampled estimates
  deletions: number | null;
  substitutions: number | null;
  operationsUnavailableReason: string | null;
  // Approximate for very long sequences
  isApproximate: boolean;             // True if computed on sampled windows
  windowSize?: number;                // Window size if approximate
  windowCount?: number;               // Number of windows sampled
}

/** Exact, strand-independent k-mer resemblance transformed by the Mash model.
 * This does not align genomes or establish taxonomic relatedness.
 */
export interface KmerIdentityEstimate {
  method: 'canonical-kmer-mash';
  k: number;
  status: 'estimated' | 'unavailable';
  percent: number | null;
  distance: number | null;
  jaccard: number | null;
  sharedKmers: number;
  coverageA: KmerIdentityCoverage;
  coverageB: KmerIdentityCoverage;
  unavailableReason: string | null;
  warnings: string[];
}

export interface KmerIdentityCoverage {
  totalWindows: number;
  validWindows: number;
  distinctKmers: number;
  /** Fraction of length-k windows containing only resolved A/C/G/T bases. */
  validWindowFraction: number;
}

// Biological sequence metrics
export interface BiologicalMetrics {
  kmerIdentity: KmerIdentityEstimate;

  // GC content comparison
  gcContentA: number;                 // GC% over resolved bases; requires gcResolvedBasesA > 0
  gcContentB: number;                 // GC% over resolved bases; requires gcResolvedBasesB > 0
  /** Number of A/C/G/T bases supporting each GC percentage; zero means unavailable. */
  gcResolvedBasesA: number;
  gcResolvedBasesB: number;
  gcDifference: number;               // Absolute difference; requires resolved bases in both inputs
  gcRatio: number;                    // Ratio (smaller/larger); requires resolved bases in both inputs

  // Genome size comparison
  lengthA: number;
  lengthB: number;
  lengthRatio: number;                // Ratio of lengths
  lengthDifference: number;           // Absolute difference
}

/** Coverage of the target's synonymous codons against the other genome's counts. */
export interface CrossCodonAdaptationCoverage {
  eligibleCodons: number;
  scoredCodons: number;
  zeroWeightCodons: number;
  excludedSingletonCodons: number;
  excludedStopCodons: number;
  missingReferenceFamilies: string[];
  unavailableReason: string | null;
}

// Codon usage comparison
export interface CodonUsageComparison {
  // RSCU - Relative Synonymous Codon Usage
  rscuDistanceEuclidean: number;      // Euclidean distance of RSCU vectors
  rscuDistanceManhattan: number;      // Manhattan distance
  rscuCosineSimilarity: number;       // Cosine similarity

  // Chi-square test
  chiSquareStatistic: number;         // χ² statistic
  chiSquarePValue: number | null;     // Asymptotic upper tail; null without sufficient observations
  degreesOfFreedom: number;
  chiSquareUnavailableReason: string | null;
  chiSquareExpectedBelowFive: number; // Sparse expected cells; warns about asymptotic calibration
  resolvedCodonsA: number;
  resolvedCodonsB: number;
  excludedCodonsA: number;            // Ambiguous/noncanonical triplets, excluded from all codon metrics
  excludedCodonsB: number;

  // CAI - Codon Adaptation Index (cross-adaptation)
  caiA: number | null;                // A relative to B; null without complete target-family coverage
  caiB: number | null;                // B relative to A; true zero weights produce zero, never a floor
  caiCoverageA: CrossCodonAdaptationCoverage;
  caiCoverageB: CrossCodonAdaptationCoverage;
  caiCorrelation: number | null;      // Weight-vector cosine over shared observed synonymous families
  caiSharedFamilies: string[];

  // Most different codons
  topDifferentCodons: CodonDifference[];
}

export interface CodonDifference {
  codon: string;
  aminoAcid: string;
  frequencyA: number;
  frequencyB: number;
  rscuA: number;
  rscuB: number;
  difference: number;                 // Absolute difference in RSCU
}

// Amino acid usage comparison
export interface AminoAcidComparison {
  euclideanDistance: number;          // Euclidean distance of AA frequency vectors
  cosineSimilarity: number;           // Cosine similarity
  correlationCoefficient: number;     // Pearson correlation

  // By property group
  hydrophobicSimilarity: number;
  polarSimilarity: number;
  chargedSimilarity: number;

  // Most different amino acids
  topDifferentAAs: AminoAcidDifference[];
}

export interface AminoAcidDifference {
  aminoAcid: string;
  name: string;
  property: string;
  frequencyA: number;
  frequencyB: number;
  percentDifference: number;
}

// Gene content comparison
export interface GeneContentComparison {
  genesA: number;                     // Total genes in A
  genesB: number;                     // Total genes in B
  sharedGeneNames: number;            // Genes with matching names
  uniqueToA: number;                  // Genes only in A
  uniqueToB: number;                  // Genes only in B
  geneDensityA: number;               // Genes per kb
  geneDensityB: number;

  // Jaccard on gene names (if available)
  geneNameJaccard: number;

  // Average gene length comparison
  avgGeneLengthA: number;
  avgGeneLengthB: number;

  // Shared gene names (limited list)
  topSharedGenes: string[];
  uniqueAGenes: string[];
  uniqueBGenes: string[];
}

// Overall comparison summary
export interface ComparisonSummary {
  overallSimilarity: number | null;   // Descriptive weighted score; null without resolved sequence evidence
  similarityCategory: SimilarityCategory;
  confidenceLevel: ConfidenceLevel;

  // Component scores (0-100)
  sequenceSimilarity: number;         // Based on k-mer/edit distance
  compositionSimilarity: number;      // Based on nucleotide/GC content
  codonUsageSimilarity: number;       // Based on codon preferences
  geneContentSimilarity: number;      // Based on gene annotations

  // Key insights
  insights: ComparisonInsight[];
}

export type SimilarityCategory =
  | 'insufficient_data'   // No resolved k-mer evidence at the summary resolution
  | 'identical'           // >99%
  | 'highly_similar'      // 90-99%
  | 'similar'             // 70-90%
  | 'moderately_similar'  // 50-70%
  | 'distantly_related'   // 30-50%
  | 'unrelated';          // <30%

export type ConfidenceLevel = 'high' | 'medium' | 'low';

export interface ComparisonInsight {
  type: 'similarity' | 'difference' | 'notable' | 'warning';
  category: string;
  message: string;
  value?: number;
  significance: 'high' | 'medium' | 'low';
}

// Complete comparison result
export interface GenomeComparisonResult {
  // Metadata
  phageA: {
    id: number;
    name: string;
    accession: string;
  };
  phageB: {
    id: number;
    name: string;
    accession: string;
  };
  computedAt: number;                 // Unix timestamp
  computeTimeMs: number;              // Time to compute

  // All metrics
  summary: ComparisonSummary;
  kmerAnalysis: KmerAnalysis[];       // Multiple k values (3, 5, 7, 11)
  informationTheory: InformationTheoryMetrics;
  rankCorrelation: RankCorrelationMetrics;
  editDistance: EditDistanceMetrics;
  biological: BiologicalMetrics;
  codonUsage: CodonUsageComparison;
  aminoAcidUsage: AminoAcidComparison;
  geneContent: GeneContentComparison;
  /** The bounded exact alignment shared by diff highlights and indel evidence. */
  sequenceDiff: SequenceDiffResult | null;
  structuralVariants?: StructuralVariantReport | null;
}

// HGT provenance analysis
export interface GenomicIsland {
  start: number;
  end: number;
  gc: number;
  gcBases: number;
  resolvedBases: number;
  gcDelta: number;
  maxAbsZ: number;
  /** Indices of the actual above-threshold windows whose union forms this region. */
  supportingWindows: number[];
  features: HGTFeatureOverlap[];
  /** Annotation text only; these are not confirmed mobile-element functions. */
  annotationHints: string[];
  validKmerCount: number;
  distinctKmers: number;
  referenceStatus: 'matched' | 'ambiguous' | 'below-threshold' | 'no-evidence';
  closestReference: string | null;
  tiedReferences: string[];
  referenceMatches: HGTReferenceMatch[];
}

export interface HGTReferenceMatch {
  label: string;
  sharedKmers: number;
  queryDistinctKmers: number;
  referenceDistinctKmers: number;
  jaccard: number;
  queryContainment: number;
  referenceContainment: number;
}

export interface HGTFeatureOverlap {
  geneId: number;
  name: string;
  product: string | null;
  type: string | null;
  /** Intersections with actual annotated parts, never a joined feature's gaps. */
  segments: Array<{ start: number; end: number }>;
}

export interface HGTWindow {
  start: number;
  end: number;
  gcBases: number;
  resolvedBases: number;
  gc: number | null;
  zScore: number | null;
  aboveThreshold: boolean;
}

export interface HGTAnalysis {
  genomeGC: number | null;
  genomeGCBases: number;
  resolvedBases: number;
  windows: HGTWindow[];
  islands: GenomicIsland[];
  referencePanel: { supplied: number; usable: number; excluded: Array<{ label: string; reason: string }> };
  diagnostics: {
    validWindows: number;
    meanWindowGC: number | null;
    windowGCStandardDeviation: number | null;
    excludedFeatures: Array<{ geneId: number; reason: string }>;
    comparisonOperations: number;
    warnings: string[];
  };
}

// Resolved insertion/deletion runs in the selected exact global alignment.
// Annotation order alone cannot establish inversions, duplications or translocations.
export type StructuralVariantType = 'deletion' | 'insertion';

export interface StructuralVariantCall {
  id: string;
  type: StructuralVariantType;
  /** Zero-based half-open intervals; equal endpoints identify an interbase site. */
  startA: number;
  endA: number;
  startB: number;
  endB: number;
  sizeA: number;
  sizeB: number;
  referenceAllele: string;
  alternateAllele: string;
  evidence: string[];
  /** Up to eight overlapping annotation labels, not predicted functional consequences. */
  affectedGenesA: string[];
  affectedGenesB: string[];
}

export type StructuralVariantReport = {
  method: 'Exact global unit-edit alignment';
  minGapBp: number;
  limitations: string[];
} & ({
  status: 'complete';
  reason: null;
  calls: StructuralVariantCall[];
  counts: Record<StructuralVariantType, number>;
  alignment: SequenceDiffStats;
  belowThreshold: number;
  unresolved: number;
} | {
  status: 'unavailable';
  reason: string;
  calls: [];
  counts: null;
  alignment: null;
  belowThreshold: null;
  unresolved: null;
});

// Configuration for comparison
export interface ComparisonConfig {
  kmerSizes: number[];                // K values for k-mer analysis (default: [3, 5, 7, 11])
  maxEditDistanceLength: number;      // Max length for exact edit distance (default: 10000)
  editDistanceWindowSize: number;     // Window size for approximate (default: 1000)
  editDistanceWindowCount: number;    // Number of windows (default: 20)
  includeGeneComparison: boolean;     // Include gene-level comparison
  includeCodonUsage: boolean;         // Include codon usage analysis
  includeStructuralVariants?: boolean; // Include exact alignment and resolved indel evidence (default: true)
}

export const DEFAULT_COMPARISON_CONFIG: ComparisonConfig = {
  kmerSizes: [3, 5, 7, 11],
  maxEditDistanceLength: 10000,
  editDistanceWindowSize: 1000,
  editDistanceWindowCount: 20,
  includeGeneComparison: true,
  includeCodonUsage: true,
  includeStructuralVariants: true,
};
