/**
 * NCBI Entrez API Client for Phylodynamics
 *
 * Fetches dated viral sequences from GenBank/NCBI for temporal analysis.
 * Phylodynamics requires sequences with collection dates to infer
 * evolutionary dynamics and estimate divergence times.
 *
 * API Docs: https://www.ncbi.nlm.nih.gov/books/NBK25499/
 */

import type {
  NCBISequenceRecord, NCBIESearchResult, PhylodynamicsData, APIResult,
  NCBICollectionDate, NCBIFastaData, NCBISourceCohort,
} from './types';
import { throttledNCBIFetch } from './rate-limit';

const NCBI_BASE = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
const ESEARCH = `${NCBI_BASE}/esearch.fcgi`;
const ESUMMARY = `${NCBI_BASE}/esummary.fcgi`;
const EFETCH = `${NCBI_BASE}/efetch.fcgi`;
export const NCBI_COHORT_LIMITS = { records: 100, fastaBytes: 10 * 1024 * 1024 } as const;
const ACCESSION = /^[A-Z][A-Z0-9_]*(?:\.[1-9]\d*)?$/;
const VERSIONED_ACCESSION = /^[A-Z][A-Z0-9_]*\.[1-9]\d*$/;

function nucleotideSearchUrl(query: string, filters: {
  hasCollectionDate?: boolean; minLength?: number; maxLength?: number;
  dateFrom?: string; dateTo?: string; limit?: number;
}): string {
  const { hasCollectionDate = true, minLength, maxLength, dateFrom, dateTo, limit = 100 } = filters;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > NCBI_COHORT_LIMITS.records) {
    throw new Error('NCBI discovery supports 1–100 records per query.');
  }
  if (!query.trim() || query.length > 2000) throw new Error('NCBI search requires 1–2,000 characters.');
  const terms = [query, '(viruses[filter] OR phage[Title])'];
  if (hasCollectionDate) terms.push('collection_date[All Fields]');
  if (minLength) terms.push(`${minLength}:999999999[Sequence Length]`);
  if (maxLength) terms.push(`1:${maxLength}[Sequence Length]`);
  if (dateFrom || dateTo) terms.push(`${dateFrom || '1900/01/01'}:${dateTo || '3000/01/01'}[PDAT]`);
  return `${ESEARCH}?db=nucleotide&term=${encodeURIComponent(terms.join(' AND '))}&retmax=${limit}&retmode=json&usehistory=y`;
}

function summaryUrl(ids: readonly string[]): string {
  return `${ESUMMARY}?db=nucleotide&id=${encodeURIComponent(ids.join(','))}&retmode=json`;
}

/**
 * Search NCBI Nucleotide database for viral sequences
 *
 * @param query - Search query (e.g., "Siphoviridae", "T4 phage")
 * @param filters - Additional search filters
 */
export async function searchNucleotide(
  query: string,
  filters: {
    hasCollectionDate?: boolean;
    minLength?: number;
    maxLength?: number;
    dateFrom?: string;
    dateTo?: string;
    limit?: number;
  } = {},
  signal?: AbortSignal,
): Promise<APIResult<NCBIESearchResult>> {
  try {
    const url = nucleotideSearchUrl(query, filters);
    const response = await throttledNCBIFetch(url, signal);

    if (!response.ok) {
      return {
        success: false,
        error: {
          code: `HTTP_${response.status}`,
          message: `NCBI ESearch returned ${response.status}`,
        },
      };
    }

    const data = await response.json();
    const result = data.esearchresult;
    if (!result || !Array.isArray(result.idlist) || result.idlist.length > (filters.limit ?? 100)
      || result.idlist.some((id: unknown) => typeof id !== 'string' || !/^\d+$/.test(id))
      || new Set(result.idlist).size !== result.idlist.length) {
      throw new Error('NCBI search returned invalid or duplicate record identifiers.');
    }
    const count = typeof result.count === 'string' && /^\d+$/.test(result.count) ? Number(result.count) : NaN;
    if (!Number.isSafeInteger(count) || count < result.idlist.length) {
      throw new Error('NCBI search returned an invalid total record count.');
    }

    return {
      success: true,
      data: {
        count,
        retmax: parseInt(result.retmax, 10),
        retstart: parseInt(result.retstart, 10),
        ids: result.idlist || [],
        query_translation: result.querytranslation,
      },
    };
  } catch (error) {
    return {
      success: false,
      error: {
        code: 'NETWORK_ERROR',
        message: error instanceof Error ? error.message : 'Network error',
        details: error,
      },
    };
  }
}

/**
 * Fetch sequence summaries from NCBI
 *
 * @param ids - Array of NCBI sequence IDs (GI numbers or accessions)
 */
export async function fetchSequenceSummaries(
  ids: string[], signal?: AbortSignal,
): Promise<APIResult<NCBISequenceRecord[]>> {
  if (ids.length === 0) {
    return { success: true, data: [] };
  }

  try {
    if (ids.length > NCBI_COHORT_LIMITS.records || new Set(ids).size !== ids.length
      || ids.some(id => !/^\d+$/.test(id) && !ACCESSION.test(id))) throw new Error('Invalid NCBI summary identifiers.');
    const response = await throttledNCBIFetch(summaryUrl(ids), signal);

    if (!response.ok) {
      return {
        success: false,
        error: {
          code: `HTTP_${response.status}`,
          message: `NCBI ESummary returned ${response.status}`,
        },
      };
    }

    const data = await response.json();
    const result = data.result;

    if (!result) {
      return {
        success: false,
        error: { code: 'NO_RESULTS', message: 'No results returned' },
      };
    }

    const records: NCBISequenceRecord[] = [];

    for (const id of ids) {
      const doc = result[id];
      if (!doc) throw new Error(`NCBI metadata did not include requested record ${id}.`);

      // Parse subtype/subname for metadata
      const subtypes = (doc.subtype || '').split('|');
      const subnames = (doc.subname || '').split('|');

      const getSubfield = (field: string): string | undefined => {
        const idx = subtypes.indexOf(field);
        return idx >= 0 ? subnames[idx] : undefined;
      };

      // Bare accessions resolve to the latest version. Preserve the exact
      // accession.version when ESummary provides it; never use a numeric UID
      // as though it were a sequence accession.
      const accession = doc.accessionversion || doc.caption;
      const length = Number(doc.slen);
      if (typeof accession !== 'string' || !ACCESSION.test(accession)
        || !Number.isSafeInteger(length) || length < 1) throw new Error(`NCBI record ${id} has no valid accession or length.`);
      if (doc.accessionversion && doc.caption && doc.caption !== accession && doc.caption !== accession.split('.')[0]) {
        throw new Error(`NCBI record ${id} has inconsistent accession identifiers.`);
      }
      if (records.some(record => record.accession === accession)) throw new Error(`Duplicate NCBI accession ${accession}.`);
      records.push({
        accession,
        title: doc.title || '',
        organism: doc.organism || '',
        collection_date: getSubfield('collection_date'),
        country: getSubfield('geo_loc_name') ?? getSubfield('country'),
        host: getSubfield('host'),
        isolation_source: getSubfield('isolation_source'),
        sequence_length: length,
        create_date: doc.createdate || '',
        update_date: doc.updatedate || '',
      });
    }

    return { success: true, data: records };
  } catch (error) {
    return {
      success: false,
      error: {
        code: 'NETWORK_ERROR',
        message: error instanceof Error ? error.message : 'Network error',
        details: error,
      },
    };
  }
}

/**
 * Fetch nucleotide sequences in FASTA form for a batch of accessions.
 *
 * Phylodynamics needs real sequence to compute genetic distance. Without this
 * it was building its tree from `generatePseudoSequence`, a hash of the
 * accession string, under a banner claiming real data.
 *
 * Batched into one EFetch call because NCBI rate-limits per request, not per
 * accession, and 30 separate calls would be both slow and impolite.
 *
 * @param accessions - GenBank accessions to retrieve
 * Full responses are bounded, validated and retained. A limit failure is never
 * converted into a truncated genome or a partially matching cohort.
 */
export async function fetchSequencesFasta(
  accessions: string[], signal?: AbortSignal,
): Promise<APIResult<NCBIFastaData>> {
  try {
    validateRequestedAccessions(accessions);
    const url = `${EFETCH}?db=nucleotide&id=${encodeURIComponent(accessions.join(','))}&rettype=fasta&retmode=text`;
    const response = await throttledNCBIFetch(url, signal);

    if (!response.ok) {
      return {
        success: false,
        error: {
          code: `HTTP_${response.status}`,
          message: `NCBI EFetch returned ${response.status}`,
        },
      };
    }

    const text = await boundedFastaText(response, signal);
    signal?.throwIfAborted();
    const records = parseNCBIFasta(text, accessions);
    return { success: true, data: { url, retrievedAt: new Date().toISOString(), text, records } };
  } catch (error) {
    return {
      success: false,
      error: {
        code: signal?.aborted ? 'CANCELLED' : 'INVALID_FASTA_RESPONSE',
        message: error instanceof Error ? error.message : 'Failed to fetch sequences',
      },
    };
  }
}

function validateRequestedAccessions(accessions: readonly string[]): void {
  if (!accessions.length || accessions.length > NCBI_COHORT_LIMITS.records
    || accessions.some(accession => !ACCESSION.test(accession))
    || new Set(accessions).size !== accessions.length
    || new Set(accessions.map(accession => accession.split('.')[0])).size !== accessions.length) {
    throw new Error('Request 1–100 distinct NCBI accessions; duplicate or overlapping versions are unsupported.');
  }
}

async function boundedFastaText(response: Response, signal?: AbortSignal): Promise<string> {
  if (Number(response.headers.get('content-length')) > NCBI_COHORT_LIMITS.fastaBytes) {
    await response.body?.cancel();
    throw new Error('NCBI FASTA exceeds the 10 MiB cohort limit; use a smaller query. No sequence was truncated.');
  }
  if (!response.body) throw new Error('NCBI returned no FASTA body.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const chunks: string[] = [];
  let bytes = 0;
  const abort = () => { void reader.cancel(signal?.reason).catch(() => {}); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    while (true) {
      signal?.throwIfAborted();
      const item = await reader.read();
      signal?.throwIfAborted();
      if (item.done) break;
      bytes += item.value.byteLength;
      if (bytes > NCBI_COHORT_LIMITS.fastaBytes) {
        throw new Error('NCBI FASTA exceeds the 10 MiB cohort limit; use a smaller query. No sequence was truncated.');
      }
      chunks.push(decoder.decode(item.value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return chunks.join('');
  } catch (cause) {
    await reader.cancel().catch(() => {});
    throw cause;
  } finally {
    signal?.removeEventListener('abort', abort);
    reader.releaseLock();
  }
}

/** Supported NCBI FASTA identifiers: accession.version, or GenBank/EMBL/DDBJ/
 * RefSeq pipe forms (optionally preceded by gi). Never match a description or
 * discard the version. https://www.ncbi.nlm.nih.gov/genbank/sequenceids/
 * https://www.ncbi.nlm.nih.gov/IEB/ToolBox/CPP_DOC/book/ (FASTA sequence IDs)
 */
function fastaAccession(header: string): string {
  const token = header.split(/\s/)[0];
  if (VERSIONED_ACCESSION.test(token)) return token;
  const pipe = /^(?:gi\|[1-9]\d*\|)?(?:gb|emb|dbj|ref|tpg|tpe|tpd)\|([^|]+)(?:\|[^|]*)?$/.exec(token);
  if (pipe && VERSIONED_ACCESSION.test(pipe[1])) return pipe[1];
  throw new Error(`FASTA header has no unambiguous supported accession.version: ${token.slice(0, 120)}`);
}

export function parseNCBIFasta(text: string, accessions: readonly string[]): NCBIFastaData['records'] {
  validateRequestedAccessions(accessions);
  if (typeof text !== 'string' || text.length > NCBI_COHORT_LIMITS.fastaBytes
    || new TextEncoder().encode(text).byteLength > NCBI_COHORT_LIMITS.fastaBytes) {
    throw new Error('NCBI FASTA exceeds the 10 MiB cohort limit. No sequence was truncated.');
  }
  const records: NCBIFastaData['records'] = [];
  let current: { accession: string; requestedAccession: string; header: string } | null = null;
  let parts: string[] = [];
  const flush = () => {
    if (!current) return;
    const sequence = parts.join('').toUpperCase();
    if (!sequence || /[^ACGTRYSWKMBDHVN]/.test(sequence)) {
      throw new Error(`NCBI FASTA ${current.accession} requires a complete, nonempty IUPAC DNA sequence.`);
    }
    records.push({ ...current, sequence });
  };
  for (const line of text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/)) {
    if (line.startsWith('>')) {
      flush(); parts = [];
      const header = line.slice(1).trim();
      if (!header || header.length > 4000 || /[\u0000-\u001f\u007f]/.test(header)) throw new Error('Invalid NCBI FASTA header.');
      const accession = fastaAccession(header);
      const requestedAccession = accessions.find(requested => requested === accession
        || !requested.includes('.') && requested === accession.split('.')[0]);
      if (!requestedAccession) throw new Error(`NCBI FASTA accession/version mismatch: unexpected ${accession}.`);
      if (records.some(record => record.requestedAccession === requestedAccession)) {
        throw new Error(`Duplicate FASTA record for requested accession ${requestedAccession}.`);
      }
      current = { accession, requestedAccession, header };
    } else if (line.trim()) {
      if (!current) throw new Error('NCBI FASTA contains data before its first header.');
      parts.push(line.trim());
    }
  }
  flush();
  const missing = accessions.filter(accession => !records.some(record => record.requestedAccession === accession));
  if (missing.length) throw new Error(`NCBI FASTA omitted requested accession(s): ${missing.join(', ')}. No incomplete cohort was accepted.`);
  return records;
}

/**
 * Fetch GenBank flat file for detailed metadata parsing
 *
 * @param accession - GenBank accession number
 */
export async function fetchGenBankRecord(
  accession: string
): Promise<APIResult<{ features: Record<string, string>; sequence?: string }>> {
  try {
    const url = `${EFETCH}?db=nucleotide&id=${accession}&rettype=gb&retmode=text`;

    const response = await throttledNCBIFetch(url);

    if (!response.ok) {
      return {
        success: false,
        error: {
          code: `HTTP_${response.status}`,
          message: `NCBI EFetch returned ${response.status}`,
        },
      };
    }

    const text = await response.text();

    // Parse key features from GenBank format
    const features: Record<string, string> = {};

    // Extract /collection_date
    const dateMatch = text.match(/\/collection_date="([^"]+)"/);
    if (dateMatch) features.collection_date = dateMatch[1];

    // Extract /country
    const countryMatch = text.match(/\/country="([^"]+)"/);
    if (countryMatch) features.country = countryMatch[1];

    // Extract /host
    const hostMatch = text.match(/\/host="([^"]+)"/);
    if (hostMatch) features.host = hostMatch[1];

    // Extract /isolation_source
    const sourceMatch = text.match(/\/isolation_source="([^"]+)"/);
    if (sourceMatch) features.isolation_source = sourceMatch[1];

    // Extract /organism
    const orgMatch = text.match(/\/organism="([^"]+)"/);
    if (orgMatch) features.organism = orgMatch[1];

    // Extract /lat_lon
    const latLonMatch = text.match(/\/lat_lon="([^"]+)"/);
    if (latLonMatch) features.lat_lon = latLonMatch[1];

    return { success: true, data: { features } };
  } catch (error) {
    return {
      success: false,
      error: {
        code: 'NETWORK_ERROR',
        message: error instanceof Error ? error.message : 'Network error',
        details: error,
      },
    };
  }
}

/** INSDC collection dates permit partial dates and ranges. Parse only declared
 * formats, validate civil dates, and retain their resolution without choosing
 * a midpoint or silently accepting Date's rollovers or locale-dependent forms.
 * https://www.insdc.org/submitting-standards/feature-table/ (/collection_date)
 * https://www.ncbi.nlm.nih.gov/WebSub/html/help/collection-date.html
 */
export function parseNCBICollectionDate(raw: string | null | undefined): NCBICollectionDate {
  const unavailable = (reason: string): NCBICollectionDate => ({ raw: raw ?? null,
    precision: 'unavailable', earliest: null, latest: null, reason });
  if (!raw?.trim()) return unavailable('No collection date was supplied.');
  const parsePart = (text: string): (NCBICollectionDate & { style: 'named' | 'iso' | 'year' }) | null => {
    const named = /^(?:(\d{2})-)?(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-(\d{4})$/i.exec(text);
    const iso = /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:T(\d{2})(?::(\d{2})(?::(\d{2}))?)?Z)?)?)?$/.exec(text);
    if (!named && !iso) return null;
    const year = Number(named?.[3] ?? iso?.[1]);
    const month = named ? 1 + ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(named[2].toLowerCase())
      : Number(iso?.[2] ?? 1);
    const day = Number(named ? named[1] ?? 1 : iso?.[3] ?? 1);
    const hour = Number(iso?.[4] ?? 0), minute = Number(iso?.[5] ?? 0), second = Number(iso?.[6] ?? 0);
    const precision: NCBICollectionDate['precision'] = named ? named[1] ? 'day' : 'month'
      : iso?.[6] ? 'second' : iso?.[5] ? 'minute' : iso?.[4] ? 'hour' : iso?.[3] ? 'day' : iso?.[2] ? 'month' : 'year';
    if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
    const start = new Date(0);
    start.setUTCFullYear(year, month - 1, day); start.setUTCHours(hour, minute, second, 0);
    if (start.getUTCFullYear() !== year || start.getUTCMonth() !== month - 1 || start.getUTCDate() !== day) return null;
    const end = new Date(start);
    if (precision === 'year') end.setUTCFullYear(year + 1);
    else if (precision === 'month') end.setUTCMonth(month);
    else if (precision === 'day') end.setUTCDate(day + 1);
    else if (precision === 'hour') end.setUTCHours(hour + 1);
    else if (precision === 'minute') end.setUTCMinutes(minute + 1);
    else end.setUTCSeconds(second + 1);
    end.setTime(end.getTime() - 1);
    return { raw: text, precision, earliest: start.toISOString(), latest: end.toISOString(), reason: null,
      style: named ? 'named' : precision === 'year' ? 'year' : 'iso' };
  };
  const parts = raw.trim().split('/');
  const first = parsePart(parts[0]);
  if (!first || parts.length > 2) return unavailable('Collection date is missing, invalid or outside the supported INSDC calendar formats.');
  if (parts.length === 1) return { raw, precision: first.precision, earliest: first.earliest, latest: first.latest, reason: null };
  const last = parsePart(parts[1]);
  if (!last || (first.style === 'named' && last.style === 'iso') || (first.style === 'iso' && last.style === 'named')
    || first.earliest! >= last.earliest!) {
    return unavailable('Collection-date range has invalid, reversed or incompatible endpoints.');
  }
  return { raw, precision: 'range', earliest: first.earliest, latest: last.latest, reason: null };
}

export function ncbiExactDayExclusion(date: NCBICollectionDate): string | null {
  if (date.precision === 'unavailable') return date.reason ?? 'Collection date unavailable.';
  return ['day', 'hour', 'minute', 'second'].includes(date.precision) ? null
    : `Collection date has ${date.precision} precision; no single collection day was supplied.`;
}

/**
 * Search and fetch dated phage sequences for phylodynamics
 *
 * @param phageName - Name or family of phage to search
 * @param limit - Maximum sequences to fetch
 */
export async function fetchDatedPhageSequences(
  phageName: string,
  limit: number = 100,
  signal?: AbortSignal,
): Promise<APIResult<PhylodynamicsData>> {
  // Step 1: Search for sequences
  const searchResult = await searchNucleotide(phageName, {
    hasCollectionDate: true,
    limit,
  }, signal);

  if (!searchResult.success) {
    return {
      success: false,
      error: searchResult.error,
    };
  }

  if (searchResult.data.ids.length === 0) {
    return {
      success: false,
      error: {
        code: 'NO_SEQUENCES',
        message: `No dated sequences found for "${phageName}"`,
      },
    };
  }

  // Step 2: Fetch summaries in batches
  const batchSize = 50;
  const allRecords: NCBISequenceRecord[] = [];
  const summaryUrls: string[] = [];

  for (let i = 0; i < searchResult.data.ids.length; i += batchSize) {
    const batch = searchResult.data.ids.slice(i, i + batchSize);
    const summaryResult = await fetchSequenceSummaries(batch, signal);
    if (!summaryResult.success) return summaryResult;
    allRecords.push(...summaryResult.data); summaryUrls.push(summaryUrl(batch));
  }
  const sequences = allRecords.map(record => ({ ...record, collectionDate: parseNCBICollectionDate(record.collection_date) }));
  if (new Set(sequences.map(record => record.accession.split('.')[0])).size !== sequences.length) {
    return { success: false, error: { code: 'DUPLICATE_ACCESSION', message: 'NCBI metadata repeated an accession or conflicting sequence versions.' } };
  }
  return {
    success: true,
    data: {
      query: phageName, retrievedAt: new Date().toISOString(),
      searchUrl: nucleotideSearchUrl(phageName, { hasCollectionDate: true, limit }), summaryUrls,
      queryTranslation: searchResult.data.query_translation ?? null,
      totalSearchResults: searchResult.data.count, requestedIds: searchResult.data.ids, sequences,
    },
  };
}

async function sourceDigest(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Join by the verified requested accession, never response order or bare ID
 * fallback. Re-parse the original body before hashing/export so metadata and
 * export cannot refer to a separately truncated or substituted sequence. */
export async function createNCBISourceCohort(discovery: PhylodynamicsData, fasta: NCBIFastaData,
  signal?: AbortSignal): Promise<NCBISourceCohort> {
  signal?.throwIfAborted();
  const snapshot = structuredClone(discovery), original = { url: fasta.url, retrievedAt: fasta.retrievedAt, text: fasta.text };
  const parsed = parseNCBIFasta(original.text, snapshot.sequences.map(sample => sample.accession));
  const records: NCBISourceCohort['records'] = [];
  for (const row of parsed) {
    signal?.throwIfAborted();
    const metadata = snapshot.sequences.find(sample => sample.accession === row.requestedAccession)!;
    if (metadata.sequence_length !== row.sequence.length) {
      throw new Error(`NCBI length mismatch for ${row.accession}: metadata declares ${metadata.sequence_length} bases; FASTA contains ${row.sequence.length}. No truncated cohort was accepted.`);
    }
    records.push({ accession: row.accession, requestedAccession: row.requestedAccession, header: row.header,
      sequenceLength: row.sequence.length, sequenceSha256: await sourceDigest(row.sequence), metadata,
      exactDayExclusion: ncbiExactDayExclusion(metadata.collectionDate) });
  }
  const { sequences: _sequences, ...details } = snapshot;
  const cohort: NCBISourceCohort = { format: 'phage-explorer-ncbi-cohort', version: 1, discovery: details,
    fasta: { ...original, sha256: await sourceDigest(original.text) }, records,
    limitations: [
      'These are complete fetched sequence records, not a homologous alignment. Query membership does not establish homology, host range or sampling representativeness.',
      'Collection-date text is retained verbatim. Bounds express the stated precision; they are not observed exact times or imputed collection days.',
      'Missing, invalid and partial dates are retained. Raw sequences do not establish a molecular clock, population skyline or selection estimate.',
      'Accession versions, sequence lengths and content digests verify this retrieved snapshot, not the biological accuracy of deposited annotations.',
      'NCBI retrieval does not establish a blanket license for every deposited record; consult each original record and its source publication.',
    ] };
  signal?.throwIfAborted();
  return cohort;
}

function tsvCell(value: string | number | null | undefined): string {
  const text = String(value ?? '');
  const literal = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /[\t\r\n"]/.test(literal) ? `"${literal.replace(/"/g, '""')}"` : literal;
}

export function exportNCBICohortMetadata(cohort: NCBISourceCohort): string {
  return [['accession', 'requested_accession', 'sequence_length', 'sequence_sha256', 'collection_date_raw',
    'date_precision', 'earliest_utc_inclusive', 'latest_utc_inclusive', 'exact_day_exclusion', 'organism', 'host', 'country',
    'isolation_source', 'record_url', 'retrieved_at'],
  ...cohort.records.map(row => [row.accession, row.requestedAccession, row.sequenceLength, row.sequenceSha256,
    row.metadata.collectionDate.raw, row.metadata.collectionDate.precision, row.metadata.collectionDate.earliest,
    row.metadata.collectionDate.latest, row.exactDayExclusion, row.metadata.organism, row.metadata.host,
    row.metadata.country, row.metadata.isolation_source, `https://www.ncbi.nlm.nih.gov/nuccore/${row.accession}`, cohort.fasta.retrievedAt])]
    .map(row => row.map(tsvCell).join('\t')).join('\n') + '\n';
}

/** Canonical accession.version headers for local tools. The complete original
 * response, including any legacy pipe headers and original case/wrapping, stays
 * separately available in the source archive and original FASTA export. */
export function exportNCBICohortFasta(cohort: NCBISourceCohort): string {
  return parseNCBIFasta(cohort.fasta.text, cohort.records.map(row => row.requestedAccession))
    .map(row => `>${row.accession}\n${row.sequence.match(/.{1,80}/g)!.join('\n')}\n`).join('');
}

/** The local temporal workbench supports calendar years/months/days, not INSDC
 * ranges or timestamps. Leave unsupported date cells blank and retain the raw
 * report in dateSource; no midpoint or endpoint is substituted. These rows do
 * not declare that subsequent cohort selection, alignment or rooting is date-independent. */
export function exportNCBICohortDates(cohort: NCBISourceCohort): string {
  return [['sampleId', 'collectionDate', 'dateSource', 'accession'], ...cohort.records.map(row => {
    const date = row.metadata.collectionDate;
    const calendar = date.precision === 'year' ? date.earliest!.slice(0, 4)
      : date.precision === 'month' ? date.earliest!.slice(0, 7) : date.precision === 'day' ? date.earliest!.slice(0, 10) : '';
    const year = Number(calendar.slice(0, 4));
    const value = year >= 1000 && year <= 3000 ? calendar : '';
    const raw = JSON.stringify(date.raw);
    const report = raw.length <= 1200 ? raw : '[Reported value exceeds the local table limit; retained verbatim in source cohort metadata]';
    const reason = value ? 'Original calendar precision retained.' : calendar
      ? 'Year is outside the local temporal parser range (1000–3000); no date substituted.'
      : ['hour', 'minute', 'second'].includes(date.precision)
        ? 'Timestamp precision retained in the source archive; not converted to an exact temporal-parser date.'
        : 'No supported calendar value substituted; inspect source cohort metadata.';
    const source = (`NCBI ${row.accession}; reported collection_date=${report}; precision=${date.precision}. ${reason}`)
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
    if (source.length > 2000) throw new Error('NCBI date-source metadata exceeds the local temporal table limit. Export the original cohort JSON instead.');
    return [row.accession, value, source, row.accession];
  })].map(row => row.map(tsvCell).join('\t')).join('\n') + '\n';
}

/**
 * Get phage-related search terms for common phage families
 */
export function getPhageSearchTerms(phageName: string): string[] {
  const phageNameLower = phageName.toLowerCase();

  // Map common phage names to their families
  const phageFamilies: Record<string, string[]> = {
    't4': ['T4 phage', 'Myoviridae', 'Tevenvirinae'],
    't7': ['T7 phage', 'Autographiviridae'],
    'lambda': ['Lambda phage', 'Siphoviridae', 'Lambdavirus'],
    'phi': ['Phi phage', 'bacteriophage phi'],
    'p1': ['P1 phage', 'Myoviridae'],
    'p22': ['P22 phage', 'Podoviridae'],
    'mu': ['Mu phage', 'Myoviridae'],
    'ms2': ['MS2 phage', 'Leviviridae'],
    'qbeta': ['Qbeta phage', 'Leviviridae'],
    'phi29': ['phi29 phage', 'Podoviridae'],
    'spbeta': ['SPbeta phage', 'Siphoviridae'],
    'felix': ['Felix O1', 'Myoviridae'],
    'twort': ['Twort phage', 'Herelleviridae'],
  };

  for (const [key, terms] of Object.entries(phageFamilies)) {
    if (phageNameLower.includes(key)) {
      return terms;
    }
  }

  // Default to generic bacteriophage search
  return [phageName, 'bacteriophage', 'phage'];
}
