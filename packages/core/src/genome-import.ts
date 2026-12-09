import type { GeneInfo, GenomeTopology, PhageFull, ReadingFrame, ViewMode } from './types';
import { analysisJson } from './analysis-result';

export const GENOME_IMPORT_LIMITS = { bytes: 10 * 1024 * 1024, records: 100, bases: 5_000_000, features: 50_000, segments: 1000 } as const;
export interface GenomeInput { name: string; text: string }
/** One replayable source with both submitted files intact; no filesystem references. */
export interface Gff3GenomeSource {
  format: 'phage-explorer-gff3-source';
  version: 1;
  annotation: GenomeInput;
  sequence: GenomeInput;
}

function validateGff3GenomeSource(value: unknown): Gff3GenomeSource {
  if (!snapshotObject(value) || value.format !== 'phage-explorer-gff3-source' || value.version !== 1
    || Object.keys(value).some(key => !['format', 'version', 'annotation', 'sequence'].includes(key))) {
    throw new Error('Expected a version 1 paired GFF3 source with annotation and sequence inputs.');
  }
  let bytes = 0;
  for (const key of ['annotation', 'sequence'] as const) {
    const input = value[key];
    if (!snapshotObject(input) || Object.keys(input).some(field => !['name', 'text'].includes(field))
      || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 2000 || typeof input.text !== 'string') {
      throw new Error('Paired GFF3 ' + key + ' requires an original filename and complete text.');
    }
    bytes += new TextEncoder().encode(input.text).length;
    if (bytes > GENOME_IMPORT_LIMITS.bytes) throw new Error('Combined GFF3 and FASTA sources exceed the 10 MiB limit.');
  }
  return value as unknown as Gff3GenomeSource;
}

/** Package exact decoded sources without concatenating, normalizing or parsing
 * their contents. Import the returned input to validate every seqid/feature.
 */
export function createGff3GenomeInput(annotation: GenomeInput, sequence: GenomeInput): GenomeInput {
  const source = validateGff3GenomeSource({ format: 'phage-explorer-gff3-source', version: 1, annotation, sequence });
  const text = JSON.stringify(source, null, 2);
  if (new TextEncoder().encode(text).length > GENOME_IMPORT_LIMITS.bytes) throw new Error('Paired GFF3 source exceeds the 10 MiB limit.');
  return { name: 'paired-gff3-source.json', text };
}

export interface LocalGenome {
  phage: PhageFull;
  sequence: string;
  original: GenomeInput;
  warnings: string[];
}
export interface LocalGenomeView {
  contentId: string;
  /** Mapped feature in this exact record. Older bundles omit the selection. */
  geneId?: number | null;
  viewMode: ViewMode;
  readingFrame: ReadingFrame;
  scrollPosition: number;
}
export interface GenomeImportResult { genomes: LocalGenome[]; view?: LocalGenomeView }

/** Decode a local file without uploading it or trusting a gzip size trailer.
 * The complete decompressed UTF-8 source (including a BOM) owns subsequent
 * import/export identities. Both compressed and expanded bytes are bounded.
 */
export async function decodeGenomeFile(bytes: Uint8Array, name: string, signal?: AbortSignal): Promise<GenomeInput> {
  const check = () => { if (signal?.aborted) throw new DOMException('Genome decoding cancelled.', 'AbortError'); };
  check();
  if (!(bytes instanceof Uint8Array) || typeof name !== 'string' || name.length > 2000) {
    throw new Error('Genome decoding requires file bytes and a filename of at most 2,000 characters.');
  }
  if (bytes.byteLength > GENOME_IMPORT_LIMITS.bytes) throw new Error('Genome input exceeds the 10 MiB limit.');
  // Own the bytes before importing the decoder or yielding to another task.
  const input = new Uint8Array(bytes);
  const gzip = input[0] === 0x1f && input[1] === 0x8b;
  if (!gzip && /\.gz$/i.test(name)) throw new Error('Invalid gzip genome file header.');
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const decode = (chunk?: Uint8Array, streaming = false) => {
    try { return decoder.decode(chunk, { stream: streaming }); }
    catch { throw new Error('Genome input contains invalid UTF-8 encoded data. Re-export the source as UTF-8 before importing.'); }
  };
  if (!gzip) return { name, text: decode(input) };

  const { ZStream, zlibInflateInit2, zlibInflate, zlibInflateReset, zlibInflateEnd,
    Z_NO_FLUSH, Z_OK, Z_STREAM_END, Z_BUF_ERROR } = await import('pako');
  check();
  const stream = new ZStream();
  // 31 admits gzip only and verifies each member's header, CRC32 and ISIZE.
  if (zlibInflateInit2(stream, 31) !== Z_OK) throw new Error('Could not initialize the gzip genome decoder.');
  const chunkSize = 64 * 1024, output = new Uint8Array(chunkSize), chunks: string[] = [];
  stream.input = input;
  let supplied = 0, expanded = 0, yieldedInput = 0, yieldedOutput = 0, steps = 0;
  try {
    for (;;) {
      check();
      if (stream.avail_in === 0 && supplied < input.length) {
        stream.avail_in = Math.min(chunkSize, input.length - supplied);
        supplied += stream.avail_in;
      }
      stream.output = output;
      stream.next_out = 0;
      // At the limit allow one detection byte, never a whole unbounded expansion.
      stream.avail_out = Math.min(chunkSize, GENOME_IMPORT_LIMITS.bytes - expanded + 1);
      const before = stream.next_in;
      const status = zlibInflate(stream, Z_NO_FLUSH);
      expanded += stream.next_out;
      if (expanded > GENOME_IMPORT_LIMITS.bytes) throw new Error('Expanded genome input exceeds the 10 MiB limit.');
      if (status !== Z_OK && status !== Z_STREAM_END && status !== Z_BUF_ERROR) {
        throw new Error(`Invalid gzip genome file: ${stream.msg || 'decompression failed'}.`);
      }
      if (stream.next_out) chunks.push(decode(output.subarray(0, stream.next_out), true));
      if (status === Z_STREAM_END) {
        if (stream.next_in === input.length) break;
        // A concatenated gzip is one logical file. Do not drop a member at an
        // input-chunk boundary or silently ignore padding/hidden trailing data.
        if (input[stream.next_in] !== 0x1f || input[stream.next_in + 1] !== 0x8b) {
          throw new Error('Invalid gzip genome file: trailing data or a truncated member header.');
        }
        if (zlibInflateReset(stream) !== Z_OK) throw new Error('Could not decode the next gzip member.');
      } else if (stream.next_in === before && stream.next_out === 0) {
        throw new Error('Invalid gzip genome file: truncated or incomplete member.');
      }
      // Bound time between cancellation opportunities even for headers and
      // empty members that consume input without producing sequence bytes.
      if (++steps >= 128 || stream.next_in - yieldedInput >= 256 * 1024 || expanded - yieldedOutput >= 256 * 1024) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        check();
        steps = 0; yieldedInput = stream.next_in; yieldedOutput = expanded;
      }
    }
    chunks.push(decode());
    check();
    return { name, text: chunks.join('') };
  } finally { zlibInflateEnd(stream); }
}

/** Local input topology belongs to its content identity and takes precedence over catalog metadata. */
export function resolveGenomeTopology(phage: Pick<PhageFull, 'localGenome' | 'topology'> | null | undefined): GenomeTopology {
  const topology = phage?.localGenome ? phage.localGenome.topology : phage?.topology;
  return topology === 'linear' || topology === 'circular' ? topology : 'unknown';
}

/** Formats that preserve supplied annotations; this does not assert that any CDS is present. */
export function isAnnotatedGenomeSource(phage: Pick<PhageFull, 'localGenome'> | null | undefined): boolean {
  return phage?.localGenome?.format === 'genbank' || phage?.localGenome?.format === 'gff3';
}

/** Read the deposited record declaration, never infer topology from a name or lifecycle.
 * NCBI ACCESSION can be unversioned; VERSION must own that accession and, when
 * the catalog pins a version, match it exactly. Malformed/foreign/legacy metadata
 * cannot turn a sequence into a complete circular molecule.
 */
export function readCatalogGenomeTopology(
  phage: Pick<PhageFull, 'accession' | 'localGenome'>,
  evidence: unknown,
): GenomeTopology {
  if (phage.localGenome) return resolveGenomeTopology(phage);
  if (!snapshotObject(evidence) || !snapshotObject(evidence.metadata)) return 'unknown';
  const version = evidence.metadata.version;
  if (typeof version !== 'string') return 'unknown';
  const match = /^([A-Za-z0-9_]+)\.[1-9]\d*$/.exec(version);
  if (!match || (evidence.accession !== match[1] && evidence.accession !== version)
    || (phage.accession !== match[1] && phage.accession !== version)) return 'unknown';
  const topology = evidence.metadata.topology;
  return topology === 'linear' || topology === 'circular' ? topology : 'unknown';
}

/** A self-contained copy of catalog sequence and annotations, not original GenBank. */
export interface CatalogGenomeSnapshot {
  format: 'phage-explorer-catalog-snapshot';
  version: 1 | 2;
  provenance: { phageId: number; slug: string | null; contentVersion: string | null };
  genome: Pick<PhageFull, 'name' | 'accession' | 'family' | 'host' | 'morphology' | 'lifecycle' |
    'description' | 'baltimoreGroup' | 'genomeType' | 'genes'> & { sequence: string; topology?: GenomeTopology };
}

function snapshotObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function snapshotKeys(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new Error('Unsupported catalog snapshot ' + label + ' field');
}

function snapshotText(value: unknown, nullable = false): boolean {
  return nullable && value === null ||
    typeof value === 'string' && value.length <= 10_000 && (nullable || value.trim().length > 0);
}

/** Clone canonical JSON before validating or sorting so callers retain ownership. */
function validateCatalogSnapshot(value: unknown): CatalogGenomeSnapshot {
  const canonical = analysisJson(value);
  if (!snapshotObject(canonical) || canonical.format !== 'phage-explorer-catalog-snapshot' || (canonical.version !== 1 && canonical.version !== 2)) {
    throw new Error('Unsupported catalog snapshot format or version');
  }
  snapshotKeys(canonical, ['format', 'version', 'provenance', 'genome'], 'root');
  const provenance = canonical.provenance;
  if (!snapshotObject(provenance) || !Number.isSafeInteger(provenance.phageId) || Number(provenance.phageId) < 1 ||
    !snapshotText(provenance.slug, true) || !(provenance.contentVersion === null ||
      typeof provenance.contentVersion === 'string' && /^[a-f0-9]{64}$/.test(provenance.contentVersion))) {
    throw new Error('Invalid catalog snapshot provenance');
  }
  snapshotKeys(provenance, ['phageId', 'slug', 'contentVersion'], 'provenance');
  const genome = canonical.genome;
  if (!snapshotObject(genome) || !snapshotText(genome.name) || !snapshotText(genome.accession) ||
    String(genome.name).length > 2000 || String(genome.accession).length > 2000) {
    throw new Error('Catalog snapshot requires a genome name and accession');
  }
  const metadata = ['family', 'host', 'morphology', 'lifecycle', 'description', 'baltimoreGroup', 'genomeType'] as const;
  snapshotKeys(genome, ['name', 'accession', 'sequence', 'genes', ...metadata, ...(canonical.version === 2 ? ['topology'] : [])], 'genome');
  if (canonical.version === 2 && !['linear', 'circular', 'unknown'].includes(genome.topology as string)) {
    throw new Error('Version 2 catalog snapshots require explicit linear, circular or unknown topology.');
  }
  if (metadata.some(key => !snapshotText(genome[key], true))) throw new Error('Invalid catalog snapshot metadata');
  if (typeof genome.sequence !== 'string' || validateSequence(genome.sequence, String(genome.accession)) !== genome.sequence) {
    throw new Error('Catalog snapshot sequence must be exact uppercase IUPAC DNA');
  }
  if (!Array.isArray(genome.genes) || genome.genes.length > GENOME_IMPORT_LIMITS.features) {
    throw new Error('Catalog snapshot exceeds the 50,000-feature limit');
  }
  const ids = new Set<number>();
  for (const gene of genome.genes) {
    if (!snapshotObject(gene)) throw new Error('Invalid catalog snapshot gene');
    snapshotKeys(gene, ['id', 'name', 'locusTag', 'startPos', 'endPos', 'strand', 'product', 'type', 'domains', 'qualifiers'], 'gene');
    if (!Number.isSafeInteger(gene.id) || Number(gene.id) < 1 || ids.has(Number(gene.id)) ||
      !Number.isSafeInteger(gene.startPos) || !Number.isSafeInteger(gene.endPos) ||
      Number(gene.startPos) < 0 || Number(gene.endPos) <= Number(gene.startPos) ||
      Number(gene.endPos) > genome.sequence.length || !['+', '-', null].includes(gene.strand as '+' | '-' | null) ||
      ['name', 'locusTag', 'product', 'type'].some(key => !snapshotText(gene[key], true)) ||
      gene.qualifiers !== undefined && gene.qualifiers !== null && !snapshotObject(gene.qualifiers) ||
      gene.domains !== undefined && (!Array.isArray(gene.domains) || gene.domains.length > 1000 ||
        gene.domains.some(domain => !snapshotText(domain)))) {
      throw new Error('Invalid catalog snapshot gene identifiers, coordinates or annotations');
    }
    ids.add(Number(gene.id));
  }
  const snapshot = canonical as unknown as CatalogGenomeSnapshot;
  snapshot.genome.genes.sort((a, b) => a.id - b.id);
  return snapshot;
}

/** No reference lookups: only the supplied catalog bases and annotation rows are copied. */
export async function exportCatalogGenomeSnapshot(
  phage: PhageFull,
  sequence: string,
  provenance: { contentVersion?: string | null } = {},
): Promise<GenomeInput> {
  if (phage.localGenome) throw new Error('Select a catalog genome to create a session copy');
  if (phage.genomeLength !== sequence.length) throw new Error('Catalog snapshot requires the complete declared genome sequence');
  const topology = resolveGenomeTopology(phage);
  // Preserve legacy snapshot bytes and identities when no source declaration exists.
  const snapshot = validateCatalogSnapshot({
    format: 'phage-explorer-catalog-snapshot', version: topology === 'unknown' ? 1 : 2,
    provenance: { phageId: phage.id, slug: phage.slug, contentVersion: provenance.contentVersion ?? null },
    genome: {
      name: phage.name, accession: phage.accession, family: phage.family, host: phage.host,
      morphology: phage.morphology, lifecycle: phage.lifecycle, description: phage.description,
      baltimoreGroup: phage.baltimoreGroup, genomeType: phage.genomeType, sequence, genes: phage.genes,
      ...(topology === 'unknown' ? {} : { topology }),
    },
  });
  const text = JSON.stringify(snapshot, null, 2);
  if (new TextEncoder().encode(text).length > GENOME_IMPORT_LIMITS.bytes) throw new Error('Catalog snapshot exceeds the 10 MiB limit');
  return { name: 'catalog-' + phage.id + '.json', text };
}

function parseCatalogRecord(input: GenomeInput): ParsedRecord {
  const catalog = validateCatalogSnapshot(JSON.parse(input.text.replace(/^\uFEFF/, '')));
  return {
    name: catalog.genome.name, accession: catalog.genome.accession, sequence: catalog.genome.sequence,
    topology: catalog.version === 2 ? catalog.genome.topology! : 'unknown', format: 'catalog-snapshot', features: [], catalog, original: input,
    warnings: [
      'Catalog session copy: preserves supplied bases and annotations, not the original GenBank source. Provenance is a recorded claim, not independent source authentication.',
      catalog.version === 1
        ? 'External reference results, structure models and precomputed codon statistics are not copied. Genome topology is not recorded in the catalog and remains unknown.'
        : 'External reference results, structure models and precomputed codon statistics are not copied. Genome topology preserves the supplied catalog declaration; it does not infer circularization in a host.',
    ],
  };
}

function catalogMappedGenes(record: ParsedRecord): GeneInfo[] {
  return record.catalog!.genome.genes.filter(gene => {
    const raw = gene.qualifiers?._segments;
    if (gene.qualifiers && Object.hasOwn(gene.qualifiers, '_segments')) {
      const segments = getGeneMapSegments(gene);
      if (!Array.isArray(raw) || !raw.length || raw.length > GENOME_IMPORT_LIMITS.segments ||
        segments.length !== raw.length || segments.some(segment => segment.end > record.sequence.length) ||
        Math.min(...segments.map(segment => segment.start)) !== gene.startPos ||
        Math.max(...segments.map(segment => segment.end)) !== gene.endPos) {
        record.warnings.push('Catalog gene ' + gene.id + ' has an unsupported or split segment annotation; excluded from mapped genes, while its exact source row remains in the snapshot.');
        return false;
      }
    }
    return true;
  });
}

/** Whole-gene/protein consumers must not reinterpret an observed fragment as a
 * complete feature. Merely present malformed segment flags are also unusable;
 * getGeneMapSegments separately rejects their values instead of coercing them.
 */
export function hasPartialFeatureBounds(gene: Pick<GeneInfo, 'qualifiers'>): boolean {
  const q = gene.qualifiers;
  if (!q) return false;
  return Object.hasOwn(q, 'partial') || Object.hasOwn(q, '_partial') && q._partial !== false
    || typeof q._location === 'string' && /[<>]/.test(q._location)
    || Array.isArray(q._segments) && q._segments.some(segment => !!segment && typeof segment === 'object'
      && (Object.hasOwn(segment, 'partial5Prime') || Object.hasOwn(segment, 'partial3Prime')));
}

/** Preserve transcript segments so neither frontend paints an intron or circular-origin gap as CDS. */
export function getGeneMapSegments(gene: GeneInfo): { start: number; end: number; strand: GeneInfo['strand']; partial5Prime?: true; partial3Prime?: true }[] {
  const segments = gene.qualifiers?._segments;
  if (Array.isArray(segments)) {
    return segments.filter((segment): segment is Segment => {
      if (!segment || typeof segment !== 'object') return false;
      const value = segment as Record<string, unknown>;
      return typeof value.start === 'number' && Number.isSafeInteger(value.start) && value.start >= 0 &&
        typeof value.end === 'number' && Number.isSafeInteger(value.end) && value.end > value.start &&
        (value.strand === '+' || value.strand === '-') &&
        (value.partial5Prime === undefined || value.partial5Prime === true) &&
        (value.partial3Prime === undefined || value.partial3Prime === true);
    });
  }
  return [{ start: Math.min(gene.startPos, gene.endPos), end: Math.max(gene.startPos, gene.endPos), strand: gene.strand }];
}

/** Completeness follows the biological strand, not increasing genomic coordinates. */
interface Segment { start: number; end: number; strand: '+' | '-'; partial5Prime?: true; partial3Prime?: true }
export interface GenBankFeature {
  type: string;
  location: string;
  /** Repeated values retain source order; valueless flags retain an empty string. */
  qualifiers: Record<string, string | string[]>;
}
interface Gff3Row {
  line: number; seqid: string; source: string; type: string; start: number; end: number;
  score: string; strand: '+' | '-' | '.' | '?'; phase: 0 | 1 | 2 | null;
  attributes: Record<string, string | string[]>;
}
interface Gff3FeatureMetadata {
  version: 1; id: string | null; parents: string[]; rows: Gff3Row[];
  grouping: 'ID' | 'single-row'; inherited: string[]; landmark?: true;
}
interface Feature extends GenBankFeature { segments?: Segment[]; gff3?: Gff3FeatureMetadata }
interface ParsedRecord {
  name: string; accession: string; sequence: string; topology: 'linear' | 'circular' | 'unknown';
  format: 'fasta' | 'genbank' | 'gff3' | 'catalog-snapshot'; features: Feature[]; warnings: string[]; original: GenomeInput;
  catalog?: CatalogGenomeSnapshot;
  /** Discontinuous GFF3 features still consume one admission slot per source row. */
  featureRows?: number;
}

/** INSDC locations are 1-based inclusive; internal intervals are 0-based half-open.
 * https://www.insdc.org/submitting-standards/feature-table/ section 3.4.
 * Canonical <start..end / start..>end spans retain the stated bases and explicit
 * biological partial-end flags; the missing extent is never inferred. Remote,
 * uncertain single-base, between-base and order() locations remain unsupported.
 */
export function parseLocalFeatureLocation(location: string, length: number, depth = 0): Segment[] {
  if (depth > 16) throw new Error('Feature location nesting exceeds 16 levels');
  const text = location.replace(/\s/g, '');
  if (text.startsWith('complement(') && text.endsWith(')')) {
    return parseLocalFeatureLocation(text.slice(11, -1), length, depth + 1)
      .reverse().map(segment => ({ start: segment.start, end: segment.end, strand: segment.strand === '+' ? '-' : '+',
        ...(segment.partial3Prime ? { partial5Prime: true as const } : {}),
        ...(segment.partial5Prime ? { partial3Prime: true as const } : {}),
      }));
  }
  if (text.startsWith('join(') && text.endsWith(')')) {
    const parts: string[] = [];
    let level = 0;
    let start = 5;
    for (let i = 5; i < text.length - 1; i++) {
      if (text[i] === '(') level++;
      if (text[i] === ')') level--;
      if (level < 0) throw new Error('Unbalanced feature location');
      if (text[i] === ',' && level === 0) { parts.push(text.slice(start, i)); start = i + 1; }
    }
    if (level !== 0) throw new Error('Unbalanced feature location');
    parts.push(text.slice(start, -1));
    if (parts.length < 2) throw new Error('join() requires multiple segments');
    if (parts.length > GENOME_IMPORT_LIMITS.segments) throw new Error('Feature exceeds 1,000 location segments');
    const segments: Segment[] = [];
    for (const part of parts) {
      segments.push(...parseLocalFeatureLocation(part, length, depth + 1));
      if (segments.length > GENOME_IMPORT_LIMITS.segments) throw new Error('Feature exceeds 1,000 location segments');
    }
    return segments;
  }
  const match = /^(<)?(\d+)(?:\.\.(>)?(\d+))?$/.exec(text);
  if (!match || match[1] && !match[4]) throw new Error(`Unsupported feature location: ${text.slice(0, 100)}`);
  const start = Number(match[2]);
  const end = Number(match[4] ?? match[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end > length) {
    throw new Error(`Feature interval ${text} is outside the ${length}-base record`);
  }
  return [{ start: start - 1, end, strand: '+',
    ...(match[1] ? { partial5Prime: true as const } : {}),
    ...(match[3] ? { partial3Prime: true as const } : {}),
  }];
}

function validateSequence(sequence: string, accession: string): string {
  const symbols = sequence.replace(/\s/g, '');
  if (!symbols) throw new Error(`${accession}: sequence is empty`);
  // Validate ASCII symbols before uppercasing: Unicode case mappings can
  // otherwise turn one invalid source character into multiple apparent bases.
  if (/[^ACGTRYSWKMBDHVNacgtryswkmbdhvn]/.test(symbols)) {
    throw new Error(`${accession}: expected IUPAC DNA bases (ACGT and ambiguity codes); RNA U, gaps, digits and protein letters are not accepted`);
  }
  const normalized = symbols.toUpperCase();
  if (normalized.length > GENOME_IMPORT_LIMITS.bases) throw new Error('Input exceeds the 5,000,000-base limit');
  return normalized;
}

function parseFastaRecords(input: GenomeInput): ParsedRecord[] {
  if (!input.text.trimStart().startsWith('>')) throw new Error('FASTA must begin with a >header');
  const records = input.text.trim().split(/\n(?=>)/);
  if (records.length > GENOME_IMPORT_LIMITS.records) throw new Error('Import requires 1–100 records');
  return records.map(raw => {
    const lines = raw.split('\n');
    const name = lines[0].slice(1).trim();
    if (!name || name.length > 2000) throw new Error('FASTA headers must contain 1–2,000 characters');
    const accession = name.split(/\s+/)[0];
    return {
      name, accession, sequence: validateSequence(lines.slice(1).join(''), accession),
      topology: /\[topology=circular\]/i.test(name) ? 'circular' : /\[topology=linear\]/i.test(name) ? 'linear' : 'unknown',
      format: 'fasta', features: [], warnings: ['FASTA supplies no gene annotations.'],
      original: { name: input.name, text: `${raw}\n` },
    };
  });
}

function gff3Values(attributes: Record<string, string | string[]>, key: string): string[] {
  if (!Object.hasOwn(attributes, key)) return [];
  const value = attributes[key];
  return Array.isArray(value) ? value : [value];
}

function gff3Decode(value: string, context: string): string {
  try { return decodeURIComponent(value); }
  catch { throw new Error(context + ': malformed percent escape or UTF-8 in GFF3.'); }
}

/** Split delimiters before unescaping: an encoded comma is literal data, and + is not a space. */
function gff3Attributes(text: string, line: number): Gff3Row['attributes'] {
  const attributes: Gff3Row['attributes'] = Object.create(null);
  if (text === '.') return attributes;
  if (!text) throw new Error('GFF3 line ' + line + ': attributes must be tag=value or a dot.');
  const fields = text.split(';');
  if (fields[fields.length - 1] === '') fields.pop(); // Common legal trailing separator.
  const listTags = new Set(['Parent', 'Alias', 'Note', 'Dbxref', 'Ontology_term']);
  for (const field of fields) {
    const equal = field.indexOf('=');
    if (equal < 1) throw new Error('GFF3 line ' + line + ': attributes require tag=value; bare flags are unsupported.');
    const key = gff3Decode(field.slice(0, equal), 'GFF3 line ' + line);
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(key)) throw new Error('GFF3 line ' + line + ': invalid attribute name.');
    const raw = field.slice(equal + 1);
    if (raw.includes('=')) throw new Error('GFF3 line ' + line + ': literal = in an attribute value must be percent-encoded.');
    const values = (listTags.has(key) ? raw.split(',') : [raw]).map(value => gff3Decode(value, 'GFF3 line ' + line));
    if (['ID', 'Parent'].includes(key) && values.some(value => !value || /[\u0000-\u001f\u007f]/.test(value))) {
      throw new Error('GFF3 line ' + line + ': ID and Parent identifiers must be nonempty and contain no controls.');
    }
    if (key === 'ID' && raw.includes(',')) throw new Error('GFF3 line ' + line + ': a literal comma in ID must be percent-encoded.');
    if (Object.hasOwn(attributes, key)) attributes[key] = [...gff3Values(attributes, key), ...values];
    else attributes[key] = values.length === 1 ? values[0] : values;
  }
  return attributes;
}

function gff3Boolean(attributes: Gff3Row['attributes'], key: string, context: string): boolean | undefined {
  const values = gff3Values(attributes, key);
  if (!values.length) return undefined;
  if (values.some(value => value !== 'true' && value !== 'false') || new Set(values).size !== 1) {
    throw new Error(context + ': ' + key + ' must consistently be true or false.');
  }
  return values[0] === 'true';
}

interface Gff3Group {
  feature: Feature; rows: Gff3Row[]; id: string | null; parents: string[];
  unsupported?: string; wrap?: { start: number; end: number };
}
const GFF3_GUARDS = ['pseudo', 'pseudogene', 'exception', 'transl_except', 'ribosomal_slippage', 'trans_splicing', 'artificial_location'] as const;
const GFF3_LANDMARKS = new Set(['region', 'chromosome', 'plasmid', 'contig', 'supercontig', 'sequence_feature']);

/** Native GFF3 attributes are kept verbatim in metadata, separately from the small
 * set of normalized qualifiers consumed by the existing transcript machinery.
 */
function gff3Qualifiers(rows: Gff3Row[]): GenBankFeature['qualifiers'] {
  const qualifiers: GenBankFeature['qualifiers'] = Object.create(null);
  const seen = new Map<string, Set<string>>();
  for (const row of rows) {
    for (const [key, value] of Object.entries(row.attributes)) {
      const values = Array.isArray(value) ? value : [value];
      if (!Object.hasOwn(qualifiers, key)) {
        qualifiers[key] = Array.isArray(value) ? [...value] : value;
        seen.set(key, new Set(values));
      }
      else {
        // Repeating the same annotation on each part is not multiple conflicting
        // translation tables. Repeated values within each native row remain intact.
        for (const item of values) {
          if (seen.get(key)!.has(item)) continue;
          seen.get(key)!.add(item);
          const previous = qualifiers[key];
          if (Array.isArray(previous)) previous.push(item);
          else qualifiers[key] = [previous, item];
        }
      }
    }
  }
  const tables = [...new Set(gff3Values(qualifiers, 'transl_table'))];
  if (tables.length > 1 || tables.some(value => !/^[1-9]\d{0,4}$/.test(value))) {
    throw new Error('GFF3 feature at line ' + rows[0].line + ': transl_table must name one consistent positive NCBI table number.');
  }
  if (tables.length) qualifiers.transl_table = tables[0];
  for (const key of ['partial', 'pseudo']) {
    if (gff3Boolean(qualifiers, key, 'GFF3 feature at line ' + rows[0].line) === false) delete qualifiers[key];
  }
  for (const key of ['ribosomal_slippage', 'trans_splicing', 'artificial_location']) {
    if (gff3Values(qualifiers, key).every(value => value === 'false')) delete qualifiers[key];
  }
  return qualifiers;
}

function gff3RowSegments(row: Gff3Row, length: number, circularLandmark: boolean): Segment[] {
  if (row.strand !== '+' && row.strand !== '-') throw new Error('Unknown or unstranded feature orientation is unsupported');
  if (row.start > length || row.end - row.start + 1 > length) throw new Error('Feature exceeds one complete sequence span');
  if (row.end > length && !circularLandmark) throw new Error('Virtual end coordinates require an explicit whole-sequence Is_circular=true landmark');
  const forward: Segment[] = row.end <= length
    ? [{ start: row.start - 1, end: row.end, strand: row.strand }]
    : [{ start: row.start - 1, end: length, strand: row.strand }, { start: 0, end: row.end - length, strand: row.strand }];
  const segments = row.strand === '+' ? forward : forward.reverse();
  for (const key of ['start_range', 'end_range']) {
    const values = [...new Set(gff3Values(row.attributes, key))];
    if (!values.length) continue;
    const expected = key === 'start_range' ? '.,' + row.start : row.end + ',.';
    if (values.length !== 1 || values[0] !== expected) throw new Error('Unsupported ' + key + ' uncertainty; only explicit open partial bounds at the stated coordinate are mapped');
    const fivePrime = key === 'start_range' ? row.strand === '+' : row.strand === '-';
    if (fivePrime) segments[0].partial5Prime = true;
    else segments[segments.length - 1].partial3Prime = true;
  }
  return segments;
}

function gff3MapFeature(group: Gff3Group, length: number, circularLandmark: boolean): void {
  const { rows, feature } = group;
  if (group.unsupported) throw new Error(group.unsupported);
  if (group.wrap && !circularLandmark) throw new Error('Virtual end coordinates require an explicit whole-sequence Is_circular=true landmark');
  const parts = rows.map(row => gff3Values(row.attributes, 'part'));
  let ordered: Gff3Row[];
  if (parts.some(values => values.length)) {
    const order = parts.map(values => values.length === 1 ? /^([1-9]\d*)\/([1-9]\d*)$/.exec(values[0]) : null);
    if (order.some(value => !value || Number(value[2]) !== rows.length || Number(value[1]) > rows.length)
      || new Set(order.map(value => Number(value?.[1]))).size !== rows.length) {
      throw new Error('Multipart part=X/Y ordering must be complete, unique and consistent');
    }
    ordered = rows.map((row, i) => ({ row, order: Number(order[i]![1]) })).sort((a, b) => a.order - b.order).map(item => item.row);
  } else {
    const wrap = group.wrap;
    const lifted = rows.map(row => {
      const offset = wrap && row.start < wrap.start && row.end <= length ? length : 0;
      if (wrap && (row.start + offset < wrap.start || row.end + offset > wrap.end)) {
        throw new Error('Circular transcript order cannot be resolved within its declared wrapping parent');
      }
      return { row, start: row.start + offset, end: row.end + offset };
    }).sort((a, b) => a.start - b.start || a.end - b.end);
    ordered = lifted.map(item => item.row);
    if (rows[0].strand === '-') ordered.reverse();
  }
  const segments = ordered.flatMap(row => gff3RowSegments(row, length, circularLandmark));
  if (segments.length > GENOME_IMPORT_LIMITS.segments) throw new Error('Feature exceeds 1,000 location segments');
  const genomic = [...segments].sort((a, b) => a.start - b.start);
  if (genomic.some((segment, i) => i > 0 && segment.start < genomic[i - 1].end)) {
    throw new Error('Overlapping feature parts or ribosomal-slippage geometry cannot be reconstructed as an ordinary transcript');
  }
  if (feature.type === 'CDS') {
    const firstPhase = ordered[0].phase!;
    let consumed = 0;
    for (const [i, row] of ordered.entries()) {
      // Internal phase counts bases completing the preceding codon, so it is
      // checked, never removed from each part. The first offset may span a short part.
      const expected = ((firstPhase - consumed) % 3 + 3) % 3;
      if (i > 0 && row.phase !== expected) throw new Error('Inconsistent CDS phase at line ' + row.line + ': expected ' + expected + ', received ' + row.phase);
      consumed += row.end - row.start + 1;
    }
    const supplied = rows.flatMap(row => gff3Values(row.attributes, 'codon_start'));
    if (supplied.some(value => !/^[123]$/.test(value) || Number(value) !== firstPhase + 1)) {
      throw new Error('codon_start conflicts with the first strand-relative GFF3 phase');
    }
    feature.qualifiers.codon_start = String(firstPhase + 1);
  }
  feature.segments = segments;
}

/** GFF3 v3 + supplied DNA, bounded without external sequence or ontology retrieval.
 * Phase/ID/circular semantics: https://github.com/The-Sequence-Ontology/Specifications/blob/master/gff3.md
 * Explicit partial bounds/part ordering/source code: https://www.ncbi.nlm.nih.gov/datasets/docs/v2/reference-docs/file-formats/annotation-files/about-ncbi-gff3/
 */
function parseGff3Records(text: string, original: GenomeInput, externalFasta?: string): ParsedRecord[] {
  const lines = text.split('\n');
  if (!/^##gff-version 3(?:\.\d+){0,2}\s*$/.test(lines[0])) throw new Error('GFF3 must begin with a supported ##gff-version 3 declaration.');
  const embeddedFastaIndex = lines.indexOf('##FASTA');
  if (externalFasta !== undefined && embeddedFastaIndex >= 0) throw new Error('Paired GFF3 annotations must not also contain an embedded ##FASTA section. Choose one sequence source.');
  if (externalFasta === undefined && embeddedFastaIndex < 0) throw new Error('GFF3 import requires a trailing ##FASTA section or an explicitly paired FASTA source with every referenced DNA sequence.');
  const fastaIndex = externalFasta === undefined ? embeddedFastaIndex : lines.length;
  const records = parseFastaRecords({ name: original.name, text: externalFasta ?? lines.slice(fastaIndex + 1).join('\n') });
  const sequenceSource = externalFasta === undefined ? 'embedded FASTA' : 'paired FASTA';
  const bySeqid = new Map<string, ParsedRecord>();
  for (const record of records) {
    record.accession = gff3Decode(record.accession, 'GFF3 FASTA identifier');
    if (bySeqid.has(record.accession)) throw new Error('GFF3 FASTA contains duplicate sequence identifier ' + record.accession + '.');
    record.format = 'gff3'; record.original = original; record.warnings = []; record.featureRows = 0;
    bySeqid.set(record.accession, record);
  }
  const rows: Gff3Row[] = [], regions = new Map<string, { start: number; end: number }>();
  for (let i = 1; i < fastaIndex; i++) {
    const line = lines[i];
    if (!line.trim() || line === '###' || line.startsWith('#') && !line.startsWith('##')) continue;
    if (line.startsWith('##')) {
      if (line.startsWith('##gff-version')) throw new Error('GFF3 version may be declared only once, at the beginning.');
      if (line.startsWith('##sequence-region')) {
        const match = /^##sequence-region\s+(\S+)\s+([1-9]\d*)\s+([1-9]\d*)\s*$/.exec(line);
        if (!match) throw new Error('GFF3 line ' + (i + 1) + ': malformed sequence-region directive.');
        const seqid = gff3Decode(match[1], 'GFF3 line ' + (i + 1)), start = Number(match[2]), end = Number(match[3]);
        const record = bySeqid.get(seqid);
        if (!record || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || end > record.sequence.length || regions.has(seqid)) {
          throw new Error('GFF3 sequence-region must uniquely bind to coordinates within ' + (externalFasta === undefined ? 'an ' : 'a ') + sequenceSource + ' sequence.');
        }
        regions.set(seqid, { start, end });
      }
      // Other directives are preserved in the exact source; none trigger I/O.
      continue;
    }
    const fields = line.split('\t');
    if (fields.length !== 9) throw new Error('GFF3 line ' + (i + 1) + ': exactly nine tab-separated columns are required.');
    const [rawSeqid, rawSource, type, from, to, score, strand, phase, attrs] = fields;
    if (!rawSeqid || rawSeqid === '.' || /\s/.test(rawSeqid) || !rawSource || !/^[A-Za-z][A-Za-z0-9_.:-]*$/.test(type)
      || !/^[1-9]\d*$/.test(from) || !/^[1-9]\d*$/.test(to) || !Number.isSafeInteger(Number(from)) || !Number.isSafeInteger(Number(to))
      || Number(from) > Number(to) || score !== '.' && (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(score) || !Number.isFinite(Number(score)))
      || !['+', '-', '.', '?'].includes(strand) || !['.', '0', '1', '2'].includes(phase)) {
      throw new Error('GFF3 line ' + (i + 1) + ': invalid sequence identifier, type, coordinates, score, strand or phase.');
    }
    const cds = type === 'CDS' || type === 'SO:0000316';
    if (cds && phase === '.' || !cds && phase !== '.') throw new Error('GFF3 line ' + (i + 1) + ': CDS requires phase 0, 1 or 2; other feature types require a dot.');
    const seqid = gff3Decode(rawSeqid, 'GFF3 line ' + (i + 1)), record = bySeqid.get(seqid);
    if (!record) throw new Error('GFF3 line ' + (i + 1) + ': seqid ' + seqid + ' has no ' + sequenceSource + ' sequence.');
    const row: Gff3Row = { line: i + 1, seqid, source: gff3Decode(rawSource, 'GFF3 line ' + (i + 1)), type,
      start: Number(from), end: Number(to), score, strand: strand as Gff3Row['strand'],
      phase: phase === '.' ? null : Number(phase) as 0 | 1 | 2, attributes: gff3Attributes(attrs, i + 1) };
    for (const key of ['partial', 'pseudo', 'Is_circular']) gff3Boolean(row.attributes, key, 'GFF3 line ' + row.line);
    rows.push(row); record.featureRows!++;
    if (rows.length > GENOME_IMPORT_LIMITS.features) throw new Error('GFF3 exceeds the 50,000-feature row limit.');
  }
  const groups: Gff3Group[] = [], byId = new Map<string, Gff3Group>();
  for (const row of rows) {
    const ids = gff3Values(row.attributes, 'ID');
    if (ids.length > 1) throw new Error('GFF3 line ' + row.line + ': ID must occur exactly once.');
    const id = ids[0] ?? null, parents = [...new Set(gff3Values(row.attributes, 'Parent'))].sort();
    let group = id === null ? undefined : byId.get(id);
    if (group) {
      const first = group.rows[0];
      if (first.seqid !== row.seqid || first.type !== row.type || first.strand !== row.strand || JSON.stringify(group.parents) !== JSON.stringify(parents)) {
        throw new Error('GFF3 repeated ID ' + id + ' must describe one feature with consistent seqid, type, strand and Parent references.');
      }
      group.rows.push(row);
      if (group.rows.length > GENOME_IMPORT_LIMITS.segments) throw new Error('GFF3 feature exceeds 1,000 location segments.');
    } else {
      const feature: Feature = { type: row.type === 'SO:0000316' ? 'CDS' : row.type, location: 'GFF3 line ' + row.line, qualifiers: {} };
      group = { feature, rows: [row], id, parents };
      groups.push(group); if (id !== null) byId.set(id, group);
      bySeqid.get(row.seqid)!.features.push(feature);
    }
  }
  const children = new Map<Gff3Group, Gff3Group[]>(), indegree = new Map<Gff3Group, number>();
  let edges = 0;
  for (const group of groups) {
    indegree.set(group, group.parents.length);
    for (const id of group.parents) {
      const parent = byId.get(id);
      if (!parent) throw new Error('GFF3 Parent ' + id + ' is not defined by a feature ID.');
      if (parent.rows[0].seqid !== group.rows[0].seqid) throw new Error('GFF3 Parent relationships across different sequence IDs are unsupported.');
      const list = children.get(parent) ?? []; list.push(group); children.set(parent, list);
      if (++edges > GENOME_IMPORT_LIMITS.features * 4) throw new Error('GFF3 exceeds the 200,000-parent-reference limit.');
    }
  }
  const queue = groups.filter(group => !indegree.get(group));
  for (let i = 0; i < queue.length; i++) {
    for (const child of children.get(queue[i]) ?? []) {
      const remaining = indegree.get(child)! - 1; indegree.set(child, remaining);
      if (!remaining) queue.push(child);
    }
  }
  if (queue.length !== groups.length) throw new Error('GFF3 Parent relationships contain a cycle.');
  const circular = new Set<string>(), landmarkTables = new Map<string, string[]>(), topologyDeclarations = new Map<string, boolean>();
  const anonymousParents = new Map<string, Gff3Group[]>();
  for (const group of groups) {
    const first = group.rows[0], record = bySeqid.get(first.seqid)!, q = gff3Qualifiers(group.rows);
    group.feature.qualifiers = q;
    group.feature.gff3 = { version: 1, id: group.id, parents: group.parents, rows: group.rows,
      grouping: group.id === null ? 'single-row' : 'ID', inherited: [] };
    const landmark = group.rows.length === 1 && !group.parents.length && GFF3_LANDMARKS.has(first.type)
      && first.start === 1 && first.end === record.sequence.length;
    if (landmark) {
      group.feature.gff3.landmark = true;
      const values = landmarkTables.get(first.seqid) ?? [];
      values.push(...gff3Values(q, 'transl_table')); landmarkTables.set(first.seqid, values);
    }
    const declaration = gff3Boolean(q, 'Is_circular', 'GFF3 feature at line ' + first.line);
    if (declaration !== undefined) {
      if (!landmark) throw new Error('GFF3 Is_circular declarations require a single complete, parentless sequence landmark.');
      if (topologyDeclarations.has(first.seqid) && topologyDeclarations.get(first.seqid) !== declaration
        || record.topology !== 'unknown' && (record.topology === 'circular') !== declaration) throw new Error('GFF3 and FASTA topology declarations disagree.');
      topologyDeclarations.set(first.seqid, declaration);
      record.topology = declaration ? 'circular' : 'linear';
      if (declaration) circular.add(first.seqid);
    }
    if (group.feature.type === 'CDS' && group.id === null) {
      for (const parent of group.parents) {
        const list = anonymousParents.get(parent) ?? []; list.push(group); anonymousParents.set(parent, list);
      }
    }
  }
  for (const list of anonymousParents.values()) {
    if (list.length > 1) for (const group of list) group.unsupported = 'Multiple anonymous CDS rows share a Parent; a shared CDS ID is required to declare a multipart feature';
  }
  for (const [seqid, values] of landmarkTables) {
    const tables = [...new Set(values)];
    if (tables.length > 1) throw new Error('GFF3 complete sequence landmarks declare conflicting translation tables.');
    landmarkTables.set(seqid, tables);
  }
  for (const group of queue) {
    const first = group.rows[0], record = bySeqid.get(first.seqid)!, q = group.feature.qualifiers, meta = group.feature.gff3!;
    const parents = group.parents.map(id => byId.get(id)!);
    for (const key of GFF3_GUARDS) {
      if (parents.some(parent => Object.hasOwn(parent.feature.qualifiers, key))) {
        // The native parent rows hold the exact evidence. A bounded marker avoids
        // multiplying a long exception string across every descendant feature.
        if (!Object.hasOwn(q, key)) q[key] = 'Inherited GFF3 parent annotation';
        meta.inherited.push(key);
      }
    }
    const specialParents = parents.filter(parent => ['SO:1000069', 'SO:1001263', 'mRNA_with_minus_1_frameshift', 'mRNA_with_plus_1_frameshift'].includes(parent.rows[0].type));
    if (specialParents.length) { q.exception = 'Explicit GFF3 frameshift transcript type'; meta.inherited.push('parent-frameshift-type'); }
    if (!Object.hasOwn(q, 'transl_table')) {
      const parentTables = parents.flatMap(parent => gff3Values(parent.feature.qualifiers, 'transl_table'));
      const tables = [...new Set(parentTables.length ? parentTables : landmarkTables.get(first.seqid) ?? [])];
      if (tables.length > 1) throw new Error('GFF3 feature inherits conflicting translation tables.');
      if (tables.length) { q.transl_table = tables[0]; meta.inherited.push('transl_table'); }
    }
    const wraps = group.rows.filter(row => row.end > record.sequence.length).map(row => ({ start: row.start, end: row.end }));
    if (!wraps.length) wraps.push(...parents.flatMap(parent => parent.wrap ? [parent.wrap] : []));
    if (wraps.length) {
      const start = Math.min(...wraps.map(value => value.start)), end = Math.max(...wraps.map(value => value.end));
      if (end - start + 1 > record.sequence.length) group.unsupported = 'Wrapping transcript cannot exceed one complete sequence span';
      group.wrap = { start, end };
    }
    if (meta.landmark) continue; // A sequence landmark is provenance, not a painted gene.
    try {
      const region = regions.get(first.seqid);
      if (region && group.rows.some(row => row.start < region.start || row.start > region.end
        || row.end > region.end && !(circular.has(first.seqid) && region.start === 1 && region.end === record.sequence.length))) {
        throw new Error('Feature lies outside its declared sequence-region');
      }
      gff3MapFeature(group, record.sequence.length, circular.has(first.seqid));
      if (group.feature.segments!.some(segment => segment.partial5Prime || segment.partial3Prime) || Object.hasOwn(q, 'partial')) {
        record.warnings.push(group.feature.type + ' ' + (group.id ?? 'line ' + first.line) + ': partial annotation retains only stated spans; a complete protein is not inferred.');
      }
    } catch (error) {
      record.warnings.push(group.feature.type + ' ' + (group.id ?? 'line ' + first.line) + ': ' + (error instanceof Error ? error.message : 'unsupported feature') + '; excluded from the gene map, retained in source.');
    }
  }
  for (const record of records) {
    if (!record.featureRows) record.warnings.push('No GFF3 annotations were supplied for this ' + sequenceSource + ' sequence.');
    if (record.features.some(feature => feature.type === 'CDS' && feature.segments && !Object.hasOwn(feature.qualifiers, 'transl_table'))) {
      record.warnings.push('No explicit translation table is supplied for some CDS features; existing translation tools use the standard code (table 1). Declare transl_table for an alternative code.');
    }
  }
  return records;
}

/** Shared INSDC feature reader for private imports and catalog acquisition.
 * Location assembly and qualifier parsing must agree before either consumer
 * derives coordinates or proteins. Quoted slashes are text, doubled quotes are
 * literal quotes, and repeated semantic qualifiers must reach CDS validation.
 * https://www.insdc.org/submitting-standards/feature-table/ sections 3.3 and 3.4.
 */
export function parseGenBankFeatures(lines: readonly string[], accession: string): GenBankFeature[] {
  const features: GenBankFeature[] = [];
  let feature: GenBankFeature | undefined;
  const cursor: { qualifier?: { key: string; parts: string[]; quoted: boolean; closed: boolean; flag: boolean } } = {};
  const finishQualifier = (): void => {
    const qualifier = cursor.qualifier;
    if (!qualifier || !feature) return;
    if (!qualifier.closed) throw new Error(accession + ': unterminated quoted /' + qualifier.key);
    const value = qualifier.parts.join(['translation', 'rpt_unit_seq'].includes(qualifier.key) ? '' : ' ');
    const previous = feature.qualifiers[qualifier.key];
    if (!Object.hasOwn(feature.qualifiers, qualifier.key)) feature.qualifiers[qualifier.key] = value;
    else if (Array.isArray(previous)) previous.push(value);
    else feature.qualifiers[qualifier.key] = [previous, value];
    cursor.qualifier = undefined;
  };
  const appendValue = (text: string): void => {
    const qualifier = cursor.qualifier;
    if (!qualifier) return;
    if (qualifier.flag || qualifier.quoted && qualifier.closed) throw new Error(accession + ': unexpected continuation after /' + qualifier.key);
    if (!qualifier.quoted) { qualifier.parts.push(text); return; }
    let value = '';
    for (let i = 0; i < text.length; i++) {
      if (text[i] !== '"') value += text[i];
      else if (text[i + 1] === '"') { value += '"'; i++; }
      else {
        if (text.slice(i + 1).trim()) throw new Error(accession + ': text after closing quote in /' + qualifier.key);
        qualifier.closed = true;
        break;
      }
    }
    qualifier.parts.push(value);
  };
  const startQualifier = (text: string): void => {
    finishQualifier();
    const match = /^\/([A-Za-z][A-Za-z0-9_'-]*)(?:=(.*))?$/.exec(text);
    if (!match) throw new Error(accession + ': malformed feature qualifier');
    const value = match[2] ?? '';
    const quoted = value.startsWith('"');
    cursor.qualifier = { key: match[1], parts: [], quoted, closed: !quoted, flag: match[2] === undefined };
    if (!cursor.qualifier.flag) appendValue(quoted ? value.slice(1) : value);
  };
  const appendLocation = (text: string): void => {
    // A first qualifier may follow the last line of a wrapped location.
    const slash = text.indexOf('/');
    feature!.location += (slash < 0 ? text : text.slice(0, slash)).trim();
    if (slash >= 0) startQualifier(text.slice(slash));
  };
  for (const line of lines) {
    if (!line.trim()) continue;
    if (/^\S/.test(line)) break; // e.g. the optional BASE COUNT header before ORIGIN
    if (/^ {5}\S/.test(line)) {
      finishQualifier();
      feature = { type: line.slice(5, 21).trim(), location: '', qualifiers: Object.create(null) as GenBankFeature['qualifiers'] };
      features.push(feature);
      if (features.length > GENOME_IMPORT_LIMITS.features) throw new Error('Too many annotated features');
      appendLocation(line.slice(21).trim());
    } else {
      if (!feature || !/^ {21}/.test(line)) throw new Error(accession + ': malformed feature continuation');
      const text = line.slice(21).trim();
      const qualifier = cursor.qualifier;
      if (text.startsWith('/') && !(qualifier?.quoted && !qualifier.closed)) startQualifier(text);
      else if (qualifier) appendValue(text);
      else appendLocation(text);
    }
  }
  finishQualifier();
  return features;
}

function parseGenbankRecord(raw: string, inputName: string): ParsedRecord {
  const lines = raw.split('\n');
  const locus = /^LOCUS\s+(\S+)\s+(\d+)\s+bp\b(.*)$/i.exec(lines[0]);
  if (!locus) throw new Error('GenBank LOCUS must name a DNA record and declare its length in bp');
  if (/RNA/i.test(locus[3])) throw new Error('RNA records are not supported by this DNA importer');
  const origin = lines.findIndex(line => /^ORIGIN\b/.test(line));
  if (origin < 0) throw new Error(`${locus[1]}: missing ORIGIN sequence`);
  const accession = lines.find(line => /^VERSION\s/.test(line))?.trim().split(/\s+/)[1]
    ?? lines.find(line => /^ACCESSION\s/.test(line))?.trim().split(/\s+/)[1] ?? locus[1];
  const sequence = validateSequence(lines.slice(origin + 1).filter(line => line.trim() !== '//').map(line => {
    if (!/^\s*\d+\s+[a-z\s]+$/i.test(line) && line.trim()) throw new Error(`${accession}: malformed ORIGIN line`);
    return line.replace(/^\s*\d+/, '');
  }).join(''), accession);
  if (sequence.length !== Number(locus[2])) throw new Error(`${accession}: LOCUS declares ${locus[2]} bases but ORIGIN contains ${sequence.length}`);
  const featureStart = lines.findIndex(line => /^FEATURES\b/.test(line));
  const features: Feature[] = featureStart >= 0 && featureStart < origin
    ? parseGenBankFeatures(lines.slice(featureStart + 1, origin), accession) : [];
  const warnings: string[] = [];
  for (const item of features) {
    for (const [key, value] of Object.entries(item.qualifiers)) {
      if (Array.isArray(value)) warnings.push(`${item.type}: repeated /${key} retained in source order; scientific consumers must handle every value. Only display labels use the first value.`);
    }
    try {
      item.segments = parseLocalFeatureLocation(item.location, sequence.length);
      if (item.segments.some(segment => segment.partial5Prime || segment.partial3Prime)) {
        warnings.push(`${item.type} ${item.location}: partial feature boundaries; only stated sequence spans are mapped. Missing bases and complete proteins are not inferred.`);
      }
    }
    catch (error) { warnings.push(`${item.type} ${item.location}: ${error instanceof Error ? error.message : 'unsupported location'}; excluded from the gene map, retained in source.`); }
  }
  const definitionIndex = lines.findIndex(line => /^DEFINITION\s/.test(line));
  let name = definitionIndex < 0 ? locus[1] : lines[definitionIndex].slice(12).trim();
  if (definitionIndex >= 0) {
    for (let i = definitionIndex + 1; i < origin && /^ {12}\S/.test(lines[i]); i++) name += ` ${lines[i].trim()}`;
  }
  return {
    name: name || accession, accession, sequence, features, warnings,
    topology: /\bcircular\b/i.test(locus[3]) ? 'circular' : /\blinear\b/i.test(locus[3]) ? 'linear' : 'unknown',
    format: 'genbank', original: { name: inputName, text: `${raw}\n` },
  };
}

async function sha256(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function validateView(value: unknown): LocalGenomeView | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object') throw new Error('Invalid imported view');
  const view = value as Record<string, unknown>;
  if (typeof view.contentId !== 'string' || !/^[a-f0-9]{64}$/.test(view.contentId)
    || !['dna', 'aa', 'dual'].includes(view.viewMode as string)
    || ![0, 1, 2, -1, -2, -3].includes(view.readingFrame as number)
    || !Number.isSafeInteger(view.scrollPosition) || (view.scrollPosition as number) < 0
    || (view.geneId !== undefined && view.geneId !== null && !Number.isSafeInteger(view.geneId))) throw new Error('Invalid imported view');
  return { contentId: view.contentId, viewMode: view.viewMode as ViewMode, readingFrame: view.readingFrame as ReadingFrame,
    scrollPosition: view.scrollPosition as number, ...(view.geneId === undefined ? {} : { geneId: view.geneId as number | null }) };
}

/** Check the saved coordinates and feature against the same captured annotation. */
export function validateLocalGenomeView(view: LocalGenomeView, genome: Pick<LocalGenome, 'phage' | 'sequence'> | undefined): void {
  validateView(view);
  if (!genome || genome.phage.localGenome?.contentId !== view.contentId) throw new Error('Saved view refers to a different genome.');
  const positions = view.viewMode === 'aa' ? Math.ceil(genome.sequence.length / 3) : genome.sequence.length;
  if (view.scrollPosition >= positions) throw new Error('Saved position is outside the selected sequence view.');
  if (view.geneId != null && !genome.phage.genes.some(gene => gene.id === view.geneId)) {
    throw new Error('Saved feature is unavailable in the selected genome.');
  }
}

/** Read the preserved sources before deduplicating genomes or excluding unmapped
 * features. Import and session admission must enforce the same aggregate limits.
 */
function parseInputRecords(input: GenomeInput): { records: ParsedRecord[]; view?: LocalGenomeView } {
  if (typeof input.name !== 'string' || input.name.length > 2000 || typeof input.text !== 'string') throw new Error('Invalid local input');
  if (new TextEncoder().encode(input.text).length > GENOME_IMPORT_LIMITS.bytes) throw new Error('Input exceeds the 10 MiB limit');
  const text = input.text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!text) throw new Error('Input is empty');
  let inputs: GenomeInput[] = [input];
  let view: LocalGenomeView | undefined;
  if (text.startsWith('{')) {
    const bundle = JSON.parse(text) as Record<string, unknown>;
    if (bundle.format !== 'phage-explorer-catalog-snapshot' && bundle.format !== 'phage-explorer-gff3-source') {
      if (bundle.format !== 'phage-explorer-local-genomes' || bundle.version !== 1 || !Array.isArray(bundle.inputs)
        || !bundle.inputs.length || bundle.inputs.length > GENOME_IMPORT_LIMITS.records) throw new Error('Unsupported local genome bundle');
      inputs = bundle.inputs.map(item => {
        if (!item || typeof item !== 'object' || typeof item.name !== 'string' || item.name.length > 2000 || typeof item.text !== 'string') throw new Error('Invalid bundled input');
        if (item.text.replace(/^\uFEFF/, '').trimStart().startsWith('{') &&
          !['phage-explorer-catalog-snapshot', 'phage-explorer-gff3-source'].includes(JSON.parse(item.text.replace(/^\uFEFF/, '')).format)) {
          throw new Error('Nested input bundles are not supported');
        }
        return { name: item.name, text: item.text };
      });
      view = validateView(bundle.view);
    }
  }
  const records = inputs.flatMap(source => {
    const normalized = source.text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
    if (normalized.startsWith('{')) {
      const value: unknown = JSON.parse(normalized);
      if (snapshotObject(value) && value.format === 'phage-explorer-gff3-source') {
        const pair = validateGff3GenomeSource(value);
        const normalize = (input: GenomeInput) => input.text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
        return parseGff3Records(normalize(pair.annotation), source, normalize(pair.sequence));
      }
      return [parseCatalogRecord(source)];
    }
    if (normalized.startsWith('##gff-version')) return parseGff3Records(normalized, source);
    if (normalized.startsWith('>')) return parseFastaRecords({ name: source.name, text: normalized }).map(record => ({ ...record, original: source }));
    if (normalized.startsWith('LOCUS')) {
      const raws = normalized.split(/\n\/\/\s*(?:\n|$)/);
      if (raws[raws.length - 1].trim()) throw new Error('GenBank records must end with //');
      if (raws.length - 1 > GENOME_IMPORT_LIMITS.records) throw new Error('Import requires 1–100 records');
      return raws.slice(0, -1).map(raw => ({ ...parseGenbankRecord(`${raw.trim()}\n//`, source.name), original: source }));
    }
    throw new Error('Expected FASTA, GenBank, GFF3 with embedded ##FASTA, a paired GFF3 source, a catalog snapshot or a version 1 local genome bundle');
  });
  if (!records.length || records.length > GENOME_IMPORT_LIMITS.records) throw new Error('Import requires 1–100 records');
  if (records.reduce((sum, record) => sum + (record.catalog?.genome.genes.length ?? record.featureRows ?? record.features.length), 0) > GENOME_IMPORT_LIMITS.features) throw new Error('Import exceeds the 50,000-feature total limit');
  if (records.reduce((sum, record) => sum + record.sequence.length, 0) > GENOME_IMPORT_LIMITS.bases) throw new Error('Input exceeds the 5,000,000-base total limit');
  return { records, ...(view ? { view } : {}) };
}

/** Check actual source counts and parsing limits without deriving content IDs.
 * A mapped-gene count is insufficient: source/unsupported annotations and
 * duplicate records still occupy space in the portable input and must reimport.
 */
export function validateLocalGenomeInputLimits(input: GenomeInput): void {
  parseInputRecords(input);
}

/** No network or filesystem operations. Run in a worker to permit hard cancellation. */
export async function importLocalGenomes(input: GenomeInput, onProgress?: (completed: number, total: number) => void): Promise<GenomeImportResult> {
  const { records, view } = parseInputRecords(input);
  const genomes: LocalGenome[] = [];
  for (const record of records) {
    const contentId = await sha256(JSON.stringify(record.catalog ?? { version: 1, format: record.format, accession: record.accession, name: record.name, sequence: record.sequence, topology: record.topology, features: record.features }));
    const sequenceSha256 = await sha256(record.sequence);
    const id = -(Number.parseInt(contentId.slice(0, 13), 16) + 1);
    const existing = genomes.find(genome => genome.phage.id === id);
    if (existing && existing.phage.localGenome?.contentId !== contentId) throw new Error('Local identifier collision; records were not imported');
    if (existing) continue;
    const genes: GeneInfo[] = record.catalog ? catalogMappedGenes(record) : record.features.filter(feature => feature.segments && feature.type !== 'source' && !feature.gff3?.landmark).map((feature, index) => {
      const segments = feature.segments!;
      const strands = new Set(segments.map(segment => segment.strand));
      const label = (key: string): string | null => {
        const value = feature.qualifiers[key];
        return Array.isArray(value) ? value[0] : value ?? null;
      };
      return {
        id: index + 1, name: label('gene') ?? (feature.gff3 ? label('Name') ?? label('ID') : null), locusTag: label('locus_tag'),
        type: feature.type, product: label('product'),
        startPos: Math.min(...segments.map(segment => segment.start)), endPos: Math.max(...segments.map(segment => segment.end)),
        strand: strands.size === 1 ? segments[0].strand : null,
        qualifiers: { ...feature.qualifiers, _location: feature.location,
          ...(feature.gff3 || segments.length > 1 || segments.some(segment => segment.partial5Prime || segment.partial3Prime) ? { _segments: segments } : {}),
          ...(feature.gff3 ? { _gff3: feature.gff3 } : {}) },
      };
    });
    let known = 0;
    let gc = 0;
    for (const base of record.sequence) {
      if (base === 'G' || base === 'C') { gc++; known++; }
      else if (base === 'A' || base === 'T') known++;
    }
    const ambiguous = record.sequence.length - known;
    if (ambiguous) record.warnings.push(`${ambiguous} ambiguous bases retained; GC excludes them, and reference-dependent analyses may be unavailable.`);
    genomes.push({
      sequence: record.sequence, original: record.original, warnings: record.warnings,
      phage: {
        id, slug: `local-${contentId}`, name: record.name, accession: record.accession,
        genomeLength: record.sequence.length, gcContent: known ? 100 * gc / known : null,
        family: record.catalog?.genome.family ?? null, host: record.catalog?.genome.host ?? null,
        morphology: record.catalog?.genome.morphology ?? null, lifecycle: record.catalog?.genome.lifecycle ?? null,
        description: record.catalog ? record.catalog.genome.description : `Local ${record.format} record; ${record.topology} topology.`,
        baltimoreGroup: record.catalog?.genome.baltimoreGroup ?? null,
        genomeType: record.catalog ? record.catalog.genome.genomeType : 'DNA', pdbIds: [], genes, codonUsage: null, hasModel: false,
        localGenome: { contentId, sequenceSha256, format: record.format, topology: record.topology },
      },
    });
    onProgress?.(genomes.length, records.length);
  }
  if (view) validateLocalGenomeView(view, genomes.find(genome => genome.phage.localGenome?.contentId === view.contentId));
  return { genomes, ...(view ? { view } : {}) };
}

export function exportLocalGenomeBundle(genomes: readonly LocalGenome[], view?: LocalGenomeView): string {
  if (view) validateLocalGenomeView(view, genomes.find(genome => genome.phage.localGenome?.contentId === view.contentId));
  const inputs = new Map<string, GenomeInput>();
  for (const genome of genomes) inputs.set(JSON.stringify(genome.original), genome.original);
  return JSON.stringify({ format: 'phage-explorer-local-genomes', version: 1, inputs: [...inputs.values()], ...(view ? { view } : {}) }, null, 2);
}
