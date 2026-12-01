// Nucleotide types
export type Nucleotide = 'A' | 'C' | 'G' | 'T' | 'N';

// Amino acid types - all 20 standard amino acids plus stop codon and unknown
export type AminoAcid =
  | 'A' | 'R' | 'N' | 'D' | 'C' | 'E' | 'Q' | 'G' | 'H' | 'I'
  | 'L' | 'K' | 'M' | 'F' | 'P' | 'S' | 'T' | 'W' | 'Y' | 'V'
  | '*' | 'X'; // Stop codon and Unknown

// Amino acid properties for grouping/coloring
export type AminoAcidProperty =
  | 'hydrophobic'
  | 'polar'
  | 'acidic'
  | 'basic'
  | 'special'
  | 'stop';

// Amino acid metadata
export interface AminoAcidInfo {
  letter: AminoAcid;
  threeCode: string;
  name: string;
  property: AminoAcidProperty;
}

// View modes
export type ViewMode = 'dna' | 'aa' | 'dual';

// Reading frame
export type ReadingFrame = 0 | 1 | 2 | -1 | -2 | -3;

// Grid cell for rendering
export interface GridCell {
  char: string;
  position: number; // absolute position in sequence
  diff?: 'same' | 'different' | 'gap';
}

// Grid row for rendering
export interface GridRow {
  rowIndex: number;
  cells: GridCell[];
  type?: 'dna' | 'aa';
}

export type GenomeTopology = 'linear' | 'circular' | 'unknown';

// Phage summary for list display
export interface PhageSummary {
  /** Session-owned input; reference services must not query this record implicitly. */
  localGenome?: {
    contentId: string;
    sequenceSha256: string;
    format: 'fasta' | 'genbank' | 'gff3' | 'catalog-snapshot';
    topology: GenomeTopology;
  };
  id: number;
  slug: string | null;
  name: string;
  accession: string;
  family: string | null;
  host: string | null;
  genomeLength: number | null;
  gcContent: number | null;
  morphology: string | null;
  lifecycle: string | null;
}

// Gene info
export interface GeneInfo {
  id: number;
  name: string | null;
  locusTag: string | null;
  startPos: number;
  endPos: number;
  strand: string | null;
  product: string | null;
  type: string | null;
  domains?: string[];
  /** Source annotations and importer metadata, including deposited translation and CDS exceptions.
   * Native GFF3 rows remain in _gff3; normalized CDS offsets/segments are explicit. */
  qualifiers?: Record<string, unknown> | null;
}

// Codon usage data
export interface CodonUsageData {
  aaCounts: Record<string, number>;
  codonCounts: Record<string, number>;
}

// Full phage data
export interface PhageFull extends PhageSummary {
  /** Declared topology of the supplied catalog record; absent legacy metadata is unknown. */
  topology?: GenomeTopology;
  description: string | null;
  baltimoreGroup: string | null;
  genomeType: string | null;
  pdbIds: string[];
  genes: GeneInfo[];
  codonUsage: CodonUsageData | null;
  hasModel: boolean;
  // Optional precomputed receptor/tropism predictions (if present in DB)
  tropismPredictions?: {
    geneId: number | null;
    locusTag: string | null;
    receptor: string;
    confidence: number;
    evidence: string[];
    source: string;
  }[];
}

// Virtual window for sequence fetching
export interface VirtualWindow {
  startIndex: number;
  endIndex: number;
  overscan: number;
}

// Viewport configuration
export interface ViewportConfig {
  cols: number;
  rows: number;
  hudHeight: number;
  footerHeight: number;
  sidebarWidth: number;
  geneMapHeight: number;
  model3DHeight: number;
}

// Pan-Phage Latent Space Atlas coordinates (precomputed UMAP + HDBSCAN on ESM-2 embeddings)
export interface LatentSpacePoint {
  id: number;
  phageId: number;
  phageName?: string;
  geneId: number;
  geneName?: string;
  locusTag?: string;
  product?: string;
  model: string;
  x: number;
  y: number;
  clusterId: number;
  outlierScore: number;
}

export interface LatentSpaceAtlasMetadata {
  model: string;
  count: number;
  clusters: number;
  outliers: number;
  meanOutlierScore: number;
  maxOutlierScore: number;
  minOutlierScore: number;
}
