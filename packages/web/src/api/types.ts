/**
 * API Types for External Data Sources
 * Used by EnvironmentalProvenanceOverlay and PhylodynamicsOverlay
 */

// ============================================================================
// Serratus API Types (for Environmental Provenance)
// ============================================================================

/** Serratus sequence match result */
export interface SerratusSequenceMatch {
  run_id: string;           // SRA run accession (e.g., "SRR1234567")
  score: number;            // Match score (0-100)
  percent_identity: number; // Sequence identity percentage
  family: string;           // Viral family assignment
  coverage: number;         // Genome coverage percentage
}

/** Serratus API response for sequence searches */
export interface SerratusSearchResponse {
  matches: SerratusSequenceMatch[];
  total: number;
  query_sequence: string;
}

// ============================================================================
// SRA Metadata Types (for Geographic Data)
// ============================================================================

/** SRA run metadata with geographic information */
export interface SRARunMetadata {
  run_id: string;
  biosample: string;
  bioproject: string;
  organism: string;
  collection_date?: string;
  geo_loc_name?: string;      // Geographic location string
  latitude?: number;
  longitude?: number;
  isolation_source?: string;  // Environment type (e.g., "soil", "wastewater")
  host?: string;
  library_strategy?: string;
  platform?: string;
}

/** Processed environmental provenance data for overlay */
export interface EnvironmentalProvenanceData {
  locations: Array<{
    name: string;
    latitude: number;
    longitude: number;
    sampleCount: number;
    isolationSources: string[];
    /**
     * The real SRA run accessions behind this location (SRR/ERR/DRR).
     *
     * Carried through so the overlay can identify a hit by something a user can
     * actually look up. It previously minted `SRA-1`, `SRA-2` and so on, which
     * read like accessions and resolve to nothing.
     */
    runIds: string[];
    dateRange?: { earliest: string; latest: string };
  }>;
  isolationSourceBreakdown: Record<string, number>;
  totalSamples: number;
  dateRange?: { earliest: string; latest: string };
}

// ============================================================================
// NCBI Entrez API Types (for Phylodynamics)
// ============================================================================

/** NCBI nucleotide sequence record */
export interface NCBISequenceRecord {
  accession: string;
  title: string;
  organism: string;
  collection_date?: string;
  country?: string;
  host?: string;
  isolation_source?: string;
  sequence_length: number;
  create_date: string;
  update_date: string;
}

/** NCBI ESearch response */
export interface NCBIESearchResult {
  count: number;
  retmax: number;
  retstart: number;
  ids: string[];
  query_translation?: string;
}

/** NCBI ESummary document */
export interface NCBIESummaryDoc {
  uid: string;
  caption: string;
  accessionversion?: string;
  title: string;
  extra: string;
  gi: number;
  createdate: string;
  updatedate: string;
  flags: number;
  taxid: number;
  slen: number;
  biomol: string;
  moltype: string;
  topology: string;
  sourcedb: string;
  segsetsize: string;
  projectid: string;
  genome: string;
  subtype: string;
  subname: string;
  assemblygi: string;
  assemblyacc: string;
  tech: string;
  completeness: string;
  geneticcode: string;
  strand: string;
  organism: string;
  strain: string;
}

/** Source date precision is retained; these bounds never imply an observed instant.
 * Bounds are inclusive UTC ISO timestamps. Missing/unsupported values retain raw text. */
export interface NCBICollectionDate {
  raw: string | null;
  precision: 'year' | 'month' | 'day' | 'hour' | 'minute' | 'second' | 'range' | 'unavailable';
  earliest: string | null;
  latest: string | null;
  reason: string | null;
}

export interface NCBICohortSample extends NCBISequenceRecord {
  collectionDate: NCBICollectionDate;
}

/** Discovery metadata, including records whose collection date cannot be resolved. */
export interface PhylodynamicsData {
  query: string;
  retrievedAt: string;
  searchUrl: string;
  summaryUrls: string[];
  queryTranslation: string | null;
  totalSearchResults: number;
  requestedIds: string[];
  sequences: NCBICohortSample[];
}

export interface NCBIFastaData {
  url: string;
  retrievedAt: string;
  /** Exact decoded response text, including headers, wrapping and line endings. */
  text: string;
  records: Array<{ requestedAccession: string; accession: string; header: string; sequence: string }>;
}

/** A source archive, not an alignment or inferred phylogeny. DNA occurs only
 * once, in the original FASTA; each metadata row identifies its matched record. */
export interface NCBISourceCohort {
  format: 'phage-explorer-ncbi-cohort';
  version: 1;
  discovery: Omit<PhylodynamicsData, 'sequences'>;
  fasta: Omit<NCBIFastaData, 'records'> & { sha256: string };
  records: Array<{
    accession: string;
    requestedAccession: string;
    header: string;
    sequenceLength: number;
    sequenceSha256: string;
    metadata: NCBICohortSample;
    exactDayExclusion: string | null;
  }>;
  limitations: string[];
}

// ============================================================================
// API Error Types
// ============================================================================

export interface APIError {
  code: string;
  message: string;
  details?: unknown;
}

export type APIResult<T> =
  | { success: true; data: T }
  | { success: false; error: APIError };

// ============================================================================
// Cache Types
// ============================================================================

export interface CacheEntry<T> {
  data: T;
  timestamp: number;
  ttl: number; // Time-to-live in milliseconds
}

export interface CacheConfig {
  defaultTTL: number;
  maxEntries: number;
  storage: 'localStorage' | 'sessionStorage' | 'memory';
  /**
   * Discriminator baked into every storage key.
   *
   * Defaults to the build id, so a deploy cannot read back a result produced by
   * the previous build's analysis code. Only tests pass this explicitly.
   */
  version: string;
}
