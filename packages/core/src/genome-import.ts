import type { GeneInfo, GenomeTopology, PhageFull, ReadingFrame, ViewMode } from './types';
import { analysisJson } from './analysis-result';

export const GENOME_IMPORT_LIMITS = { bytes: 10 * 1024 * 1024, records: 100, bases: 5_000_000, features: 50_000, segments: 1000 } as const;
export interface GenomeInput { name: string; text: string }
export interface LocalGenome {
  phage: PhageFull;
  sequence: string;
  original: GenomeInput;
  warnings: string[];
}
export interface LocalGenomeView {
  contentId: string;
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
interface Feature extends GenBankFeature { segments?: Segment[] }
interface ParsedRecord {
  name: string; accession: string; sequence: string; topology: 'linear' | 'circular' | 'unknown';
  format: 'fasta' | 'genbank' | 'catalog-snapshot'; features: Feature[]; warnings: string[]; original: GenomeInput;
  catalog?: CatalogGenomeSnapshot;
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
    || !Number.isSafeInteger(view.scrollPosition) || (view.scrollPosition as number) < 0) throw new Error('Invalid imported view');
  return { contentId: view.contentId, viewMode: view.viewMode as ViewMode, readingFrame: view.readingFrame as ReadingFrame, scrollPosition: view.scrollPosition as number };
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
    if (bundle.format !== 'phage-explorer-catalog-snapshot') {
      if (bundle.format !== 'phage-explorer-local-genomes' || bundle.version !== 1 || !Array.isArray(bundle.inputs)
        || !bundle.inputs.length || bundle.inputs.length > GENOME_IMPORT_LIMITS.records) throw new Error('Unsupported local genome bundle');
      inputs = bundle.inputs.map(item => {
        if (!item || typeof item !== 'object' || typeof item.name !== 'string' || item.name.length > 2000 || typeof item.text !== 'string') throw new Error('Invalid bundled input');
        if (item.text.replace(/^\uFEFF/, '').trimStart().startsWith('{') &&
          JSON.parse(item.text.replace(/^\uFEFF/, '')).format !== 'phage-explorer-catalog-snapshot') {
          throw new Error('Nested input bundles are not supported');
        }
        return { name: item.name, text: item.text };
      });
      view = validateView(bundle.view);
    }
  }
  const records = inputs.flatMap(source => {
    const normalized = source.text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
    if (normalized.startsWith('{')) return [parseCatalogRecord(source)];
    if (normalized.startsWith('>')) return parseFastaRecords({ name: source.name, text: normalized }).map(record => ({ ...record, original: source }));
    if (normalized.startsWith('LOCUS')) {
      const raws = normalized.split(/\n\/\/\s*(?:\n|$)/);
      if (raws[raws.length - 1].trim()) throw new Error('GenBank records must end with //');
      if (raws.length - 1 > GENOME_IMPORT_LIMITS.records) throw new Error('Import requires 1–100 records');
      return raws.slice(0, -1).map(raw => ({ ...parseGenbankRecord(`${raw.trim()}\n//`, source.name), original: source }));
    }
    throw new Error('Expected FASTA, GenBank, a catalog snapshot or a version 1 local genome bundle');
  });
  if (!records.length || records.length > GENOME_IMPORT_LIMITS.records) throw new Error('Import requires 1–100 records');
  if (records.reduce((sum, record) => sum + (record.catalog?.genome.genes.length ?? record.features.length), 0) > GENOME_IMPORT_LIMITS.features) throw new Error('Import exceeds the 50,000-feature total limit');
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
    const genes: GeneInfo[] = record.catalog ? catalogMappedGenes(record) : record.features.filter(feature => feature.segments && feature.type !== 'source').map((feature, index) => {
      const segments = feature.segments!;
      const strands = new Set(segments.map(segment => segment.strand));
      const label = (key: string): string | null => {
        const value = feature.qualifiers[key];
        return Array.isArray(value) ? value[0] : value ?? null;
      };
      return {
        id: index + 1, name: label('gene'), locusTag: label('locus_tag'),
        type: feature.type, product: label('product'),
        startPos: Math.min(...segments.map(segment => segment.start)), endPos: Math.max(...segments.map(segment => segment.end)),
        strand: strands.size === 1 ? segments[0].strand : null,
        qualifiers: { ...feature.qualifiers, _location: feature.location, ...(segments.length > 1 || segments.some(segment => segment.partial5Prime || segment.partial3Prime) ? { _segments: segments } : {}) },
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
  if (view && !genomes.some(genome => genome.phage.localGenome?.contentId === view.contentId && view.scrollPosition < genome.sequence.length)) {
    throw new Error('Imported view does not refer to a bundled genome position');
  }
  return { genomes, ...(view ? { view } : {}) };
}

export function exportLocalGenomeBundle(genomes: readonly LocalGenome[], view?: LocalGenomeView): string {
  const inputs = new Map<string, GenomeInput>();
  for (const genome of genomes) inputs.set(JSON.stringify(genome.original), genome.original);
  return JSON.stringify({ format: 'phage-explorer-local-genomes', version: 1, inputs: [...inputs.values()], ...(view ? { view } : {}) }, null, 2);
}
