/** Exact, source-bound EC annotation candidates for conditional host-model experiments.
 * INSDC /EC_number: https://www.insdc.org/submitting-standards/feature-table/
 * COBRA annotation namespace: https://cobrapy.readthedocs.io/en/latest/_modules/cobra/io/mat.html
 * Identifier agreement is candidate evidence, never proof of enzyme activity or capacity.
 */
import { importLocalGenomes, parseGenBankFeatures, parseLocalFeatureLocation, type GenomeInput } from '../genome-import';
import { reconstructCdsReference } from './cds-consequences';
import { getGeneticCode } from '../codons';
import { analyzeHostMetabolism, parseCobraHostModel, resolveHostFluxOptions, validateHostModelInput,
  type HostModelInput, type HostFluxResult, type HostFluxChange } from './host-metabolism';
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, type AnalysisJson, type AnalysisRecord } from '../analysis-result';
import type { GeneInfo } from '../types';

export const HOST_ANNOTATION_LIMITS = { bytes: 2 * 1024 * 1024, records: 24, bases: 1_000_000, cds: 2000, extractedBases: 4_000_000,
  candidateLinks: 10_000, candidateBytes: 1024 * 1024, reportBytes: 3 * 1024 * 1024 } as const;
export const HOST_ANNOTATION_METHOD = { id: 'host-annotation-flux', version: '1',
  implementation: 'Exact complete INSDC EC_number / COBRA ec-code candidate matching; explicit source-bound signed-bound hypotheses; bounded simplex/FVA/optional pFBA' } as const;
export interface HostAnnotationInput {
  format: 'phage-explorer-host-annotations'; version: 1;
  genbank: GenomeInput; source: { reference: string; license: string };
}
export interface HostAnnotationRow {
  id: string; accession: string; contentId: string; locusTag: string | null;
  features: Array<{ index: number; location: string; qualifiers: AnalysisJson }>;
  ecNumbers: string[]; unrecognizedEcValues: string[];
  candidates: Array<{ reactionId: string; name: string; ecNumbers: string[] }>;
  status: 'candidate' | 'ambiguous' | 'unresolved'; reasons: string[];
}
export interface HostAnnotationReport {
  model: { id: string; sha256: string; accession: string; version: string; annotatedReactions: number; totalReactions: number };
  genomes: Array<{ accession: string; contentId: string; sequenceSha256: string; warnings: string[] }>;
  rows: HostAnnotationRow[]; duplicateRecords: number; duplicateCds: number;
  source: HostAnnotationInput['source']; warnings: string[];
}
export interface HostAnnotationChoice {
  mappingId: string; reactionId: string; lowerBound: number; upperBound: number; assumption: string;
}
export interface HostAnnotationOptions {
  choices: HostAnnotationChoice[]; variability: string[]; objectiveLoss: number; parsimonious?: boolean;
}
export interface HostAnnotationResult { report: HostAnnotationReport; options: HostAnnotationOptions; flux: HostFluxResult }
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
function keys(value: Record<string, unknown>, allowed: string[], label: string): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new Error('Unsupported ' + label + ' field.');
}
function text(value: unknown, label: string, maximum = 2000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum || /[\u0000-\u001f\u007f-\u009f]/.test(value)) throw new Error(label + ' requires nonempty printable text.');
  return value.trim();
}
function values(value: unknown): string[] {
  if (value === undefined) return [];
  return typeof value === 'string' ? [value] : Array.isArray(value) && value.every(item => typeof item === 'string') ? [...value] : ['[unsupported annotation value]'];
}
const completeEc = (value: string) => /^[1-7]\.[1-9][0-9]*\.[1-9][0-9]*\.[1-9][0-9]*$/.test(value);
const unique = (items: string[]) => [...new Set(items)].sort();
const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
export function validateHostAnnotationInput(value: unknown): HostAnnotationInput {
  if (!object(value) || value.format !== 'phage-explorer-host-annotations' || value.version !== 1 || !object(value.genbank) || !object(value.source)) throw new Error('Unsupported host-annotation input format/version.');
  keys(value, ['format', 'version', 'genbank', 'source'], 'host-annotation');
  keys(value.genbank, ['name', 'text'], 'GenBank input'); keys(value.source, ['reference', 'license'], 'annotation source');
  if (typeof value.genbank.text !== 'string' || new TextEncoder().encode(value.genbank.text).length > HOST_ANNOTATION_LIMITS.bytes) throw new Error('Annotation GenBank exceeds the 2 MiB limit.');
  if (!value.genbank.text.replace(/^\uFEFF/, '').trimStart().startsWith('LOCUS')) throw new Error('Supply original GenBank DNA records with annotations; FASTA and JSON bundles are not annotation evidence.');
  const input: HostAnnotationInput = { format: 'phage-explorer-host-annotations', version: 1,
    genbank: { name: text(value.genbank.name, 'GenBank filename'), text: value.genbank.text },
    source: { reference: text(value.source.reference, 'Annotation source reference'), license: text(value.source.license, 'Annotation license or permissions') } };
  if (jsonBytes(input) > HOST_ANNOTATION_LIMITS.bytes) throw new Error('Annotation dataset exceeds 2 MiB after JSON encoding; reduce source records or qualifier text.');
  return input;
}

/** No network, gene-name/Pfam fallback, or substrate/capacity inference. All source qualifiers survive. */
export async function mapHostAnnotations(modelValue: HostModelInput, annotationValue: HostAnnotationInput,
  progress: (phase: string) => void = () => {}): Promise<HostAnnotationReport> {
  const input = validateHostModelInput(modelValue), annotations = validateHostAnnotationInput(annotationValue);
  const network = parseCobraHostModel(input.cobra);
  const modelBytes = new TextEncoder().encode(JSON.stringify(analysisJson(input)));
  const modelSha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', modelBytes)), byte => byte.toString(16).padStart(2, '0')).join('');
  const cobra = input.cobra as { reactions: Array<{ id: string; annotation?: Record<string, unknown> }> };
  const reactionEcs = new Map(cobra.reactions.map((reaction, index) => [network.reactions[index].id,
    new Set(values(object(reaction.annotation) ? reaction.annotation['ec-code'] : undefined).filter(completeEc))]));
  let candidateLinks = 0, candidateBytes = 0, rowBytes = 0;
  const candidatesFor = (ecNumbers: string[]): HostAnnotationRow['candidates'] => {
    const candidates: HostAnnotationRow['candidates'] = [];
    for (const reaction of network.reactions) {
      const common = ecNumbers.filter(ec => reactionEcs.get(reaction.id)!.has(ec));
      if (!common.length) continue;
      const candidate = { reactionId: reaction.id, name: reaction.name, ecNumbers: common };
      const bytes = jsonBytes(candidate);
      if (++candidateLinks > HOST_ANNOTATION_LIMITS.candidateLinks || candidateBytes + bytes > HOST_ANNOTATION_LIMITS.candidateBytes) {
        throw new Error('EC candidate expansion exceeds 10000 matched links or 1 MiB. Narrow the annotation records or host model; no matches were truncated.');
      }
      candidateBytes += bytes; candidates.push(candidate);
    }
    return candidates;
  };
  const reserveRow = (row: HostAnnotationRow, previousBytes = 0): number => {
    const bytes = jsonBytes(row) + 1; // Include its array separator.
    if (rowBytes - previousBytes + bytes > HOST_ANNOTATION_LIMITS.reportBytes) throw new Error('Annotation mapping report exceeds 3 MiB. Narrow the input; no evidence was truncated.');
    rowBytes += bytes - previousBytes; return bytes;
  };
  const rawRecords = annotations.genbank.text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim().split(/\n\/\/\s*(?:\n|$)/);
  if (rawRecords.at(-1)?.trim() || rawRecords.length < 2 || rawRecords.length - 1 > HOST_ANNOTATION_LIMITS.records) throw new Error('Supply 1–24 GenBank records, each terminated with //.');
  const rows: HostAnnotationRow[] = [], genomes: HostAnnotationReport['genomes'] = [];
  const seen = new Set<string>(); let totalBases = 0, totalCds = 0, extractedBases = 0, duplicateRecords = 0, duplicateCds = 0;
  for (const raw of rawRecords.slice(0, -1)) {
    progress('Reading original GenBank CDS annotations');
    const { genomes: imported } = await importLocalGenomes({ name: annotations.genbank.name, text: raw.trim() + '\n//\n' });
    const genome = imported[0], metadata = genome.phage.localGenome!;
    if (seen.has(metadata.contentId)) { duplicateRecords++; continue; }
    seen.add(metadata.contentId); totalBases += genome.sequence.length;
    if (totalBases > HOST_ANNOTATION_LIMITS.bases) throw new Error('Annotation mapping exceeds 1000000 total bases.');
    genomes.push({ accession: genome.phage.accession, contentId: metadata.contentId, sequenceSha256: metadata.sequenceSha256, warnings: [...genome.warnings] });
    const lines = raw.trim().split('\n'), start = lines.findIndex(line => /^FEATURES\b/.test(line)), end = lines.findIndex(line => /^ORIGIN\b/.test(line));
    const features = start < 0 ? [] : parseGenBankFeatures(lines.slice(start + 1, end), genome.phage.accession);
    const grouped = new Map<string, { row: HostAnnotationRow; signature: string; bytes: number }>();
    for (const [index, feature] of features.entries()) {
      if (feature.type.toUpperCase() !== 'CDS') continue;
      if (++totalCds > HOST_ANNOTATION_LIMITS.cds) throw new Error('Annotation mapping exceeds 2000 CDS features.');
      const q = feature.qualifiers, reasons: string[] = [];
      const ecValues = values(q.EC_number), ecNumbers = unique(ecValues.filter(completeEc)), unrecognizedEcValues = unique(ecValues.filter(ec => !completeEc(ec)));
      const loci = unique(values(q.locus_tag).filter(value => value.trim() !== ''));
      const locusTag = loci.length === 1 ? loci[0] : null;
      if (!locusTag) reasons.push('A single explicit /locus_tag is required; gene names are not substituted.');
      if (!ecValues.length) reasons.push('No /EC_number annotation is supplied.');
      if (unrecognizedEcValues.length) reasons.push('Incomplete or unsupported EC values are retained but never used as wildcard matches.');
      if (ecNumbers.length > 1) reasons.push('Multiple distinct EC activities are unresolved; none is selected automatically.');
      if (unique(values(q.protein_id)).length > 1) reasons.push('Conflicting /protein_id values are unresolved.');
      let geometry = feature.location;
      let partialBounds: AnalysisJson = [];
      try {
        const segments = parseLocalFeatureLocation(feature.location, genome.sequence.length);
        // Group equivalent transcripts, including contiguous join spellings, by physical
        // coordinates. Keep uncertainty in the signature so a partial duplicate cannot
        // be bypassed by selecting an apparently complete copy at the same location.
        const contiguous: Array<{ start: number; end: number; strand: '+' | '-' }> = [];
        for (const segment of segments) {
          const previous = contiguous.at(-1);
          if (previous?.strand === segment.strand && (segment.strand === '+' ? previous.end === segment.start : previous.start === segment.end)) {
            previous.start = Math.min(previous.start, segment.start); previous.end = Math.max(previous.end, segment.end);
          } else contiguous.push({ start: segment.start, end: segment.end, strand: segment.strand });
        }
        geometry = JSON.stringify(contiguous);
        partialBounds = analysisJson(segments.filter(segment => segment.partial5Prime || segment.partial3Prime));
        extractedBases += segments.reduce((sum, segment) => sum + segment.end - segment.start, 0);
        if (extractedBases > HOST_ANNOTATION_LIMITS.extractedBases) throw new Error('Annotation mapping exceeds 4000000 extracted CDS bases.');
        const gene: GeneInfo = { id: index + 1, name: null, locusTag, type: 'CDS', product: null,
          startPos: Math.min(...segments.map(segment => segment.start)), endPos: Math.max(...segments.map(segment => segment.end)),
          strand: segments.every(segment => segment.strand === segments[0].strand) ? segments[0].strand : null,
          qualifiers: { ...q, _location: feature.location, _segments: segments } };
        const translated = reconstructCdsReference(gene, genome.sequence);
        reasons.push(...translated.reasons);
        if (translated.cds && !translated.reasons.length) {
          const code = getGeneticCode(translated.geneticCode);
          if (translated.codonStart !== 1 || !code.starts.includes(translated.cds.slice(0, 3))) reasons.push('Complete CDS candidate requires an annotated initiation codon in its supported genetic code and codon_start=1.');
          if (!translated.protein?.endsWith('*')) reasons.push('Complete CDS candidate requires a terminal stop in its supported genetic code; reassigned codons are not stops.');
        }
        if (!translated.protein && !translated.reasons.length) reasons.push('A complete reconstructable CDS translation is required.');
      } catch (cause) {
        if (extractedBases > HOST_ANNOTATION_LIMITS.extractedBases) throw cause;
        reasons.push(cause instanceof Error ? cause.message : String(cause));
      }
      const candidates = candidatesFor(ecNumbers);
      if (!candidates.length) reasons.push('No exact complete EC match in the supplied model annotation["ec-code"] values.');
      if (candidates.length > 1) reasons.push('Multiple model reactions share this EC; compartment/substrate specificity is unresolved.');
      const sourceFeature = { index: index + 1, location: feature.location, qualifiers: analysisJson(q) };
      const signature = JSON.stringify(analysisJson({ partialBounds, qualifiers: Object.fromEntries(['EC_number', 'locus_tag', 'protein_id', 'translation', 'transl_table', 'codon_start',
        'pseudo', 'pseudogene', 'exception', 'transl_except', 'ribosomal_slippage', 'trans_splicing', 'artificial_location'].map(key => [key, q[key]])) }));
      const previous = grouped.get(geometry);
      if (previous) {
        duplicateCds++; previous.row.features.push(sourceFeature);
        if (previous.signature !== signature) {
          previous.row.status = 'ambiguous'; previous.row.reasons = unique([...previous.row.reasons, ...reasons, 'Conflicting duplicate CDS annotations at the same coding location.']);
          previous.row.ecNumbers = unique([...previous.row.ecNumbers, ...ecNumbers]);
          previous.row.unrecognizedEcValues = unique([...previous.row.unrecognizedEcValues, ...unrecognizedEcValues]);
          previous.row.candidates = candidatesFor(previous.row.ecNumbers);
          if (previous.row.locusTag !== locusTag) previous.row.locusTag = null;
        }
        previous.bytes = reserveRow(previous.row, previous.bytes);
        continue;
      }
      const row: HostAnnotationRow = { id: modelSha256 + ':' + metadata.contentId + ':cds:' + (index + 1), accession: genome.phage.accession,
        contentId: metadata.contentId, locusTag, features: [sourceFeature], ecNumbers, unrecognizedEcValues, candidates,
        status: reasons.length ? candidates.length > 1 || ecNumbers.length > 1 ? 'ambiguous' : 'unresolved' : 'candidate', reasons: unique(reasons) };
      const bytes = reserveRow(row);
      grouped.set(geometry, { row, signature, bytes }); rows.push(row);
    }
  }
  const report: HostAnnotationReport = { model: { id: network.id, sha256: modelSha256, accession: input.source.accession, version: input.source.version,
    annotatedReactions: [...reactionEcs.values()].filter(ecs => ecs.size > 0).length, totalReactions: network.reactions.length },
    genomes, rows, source: annotations.source, duplicateRecords, duplicateCds, warnings: [
      'Exact EC identifier agreement nominates a reaction candidate; it does not establish enzyme activity, substrate specificity, expression, host compatibility or an AMG phenotype.',
      'Only complete, reconstructable CDS with an initiation codon and terminal stop in the annotated supported code, one complete EC and one matching model reaction can be selected. Partial/missing annotations and ambiguous assignments remain unresolved.',
      'Only original CDS annotations and COBRA reaction annotation["ec-code"] are matched. Gene/product names, Pfam hits and incomplete EC wildcards are not used.',
      'Every selected bound is a user-specified conditional hypothesis. Annotation evidence does not establish the direction or size of a capacity effect.',
      'Duplicate records and duplicate CDS coding locations are counted once. All source annotations are preserved; conflicting duplicates cannot be selected.',
    ] };
  if (jsonBytes(report) > HOST_ANNOTATION_LIMITS.reportBytes) throw new Error('Annotation mapping report exceeds 3 MiB. Narrow the input; no evidence was truncated.');
  return report;
}

export function resolveHostAnnotationOptions(value: unknown = {}): HostAnnotationOptions {
  if (!object(value)) throw new Error('Host annotation settings must be an object.');
  keys(value, ['choices', 'variability', 'objectiveLoss', 'parsimonious'], 'host annotation parameter');
  const base = resolveHostFluxOptions({ variability: value.variability, objectiveLoss: value.objectiveLoss, parsimonious: value.parsimonious });
  const rawChoices = value.choices ?? [];
  if (!Array.isArray(rawChoices) || rawChoices.length > 50) throw new Error('Select at most 50 explicitly bounded annotation candidates.');
  const choices = rawChoices.map(choice => {
    if (!object(choice)) throw new Error('Invalid annotation candidate choice.');
    keys(choice, ['mappingId', 'reactionId', 'lowerBound', 'upperBound', 'assumption'], 'annotation choice');
    const mappingId = text(choice.mappingId, 'Mapping identity', 160), reactionId = text(choice.reactionId, 'Reaction ID', 256), assumption = text(choice.assumption, 'Capacity hypothesis');
    const bounds = resolveHostFluxOptions({ changes: [{ reactionId, lowerBound: choice.lowerBound, upperBound: choice.upperBound,
      evidence: { kind: 'assumption', reference: 'Explicit annotation scenario', description: assumption, gene: null } }] }).changes[0];
    return { mappingId, reactionId, lowerBound: bounds.lowerBound, upperBound: bounds.upperBound, assumption };
  });
  if (new Set(choices.map(choice => choice.reactionId)).size !== choices.length || new Set(choices.map(choice => choice.mappingId)).size !== choices.length) throw new Error('Select each CDS and reaction at most once; capacities from multiple annotations are never summed.');
  return { choices, variability: base.variability, objectiveLoss: base.objectiveLoss, ...(base.parsimonious ? { parsimonious: true } : {}) };
}
export async function analyzeHostAnnotationScenario(modelValue: HostModelInput, annotationValue: HostAnnotationInput, settings: unknown,
  progress: (phase: string) => void = () => {}): Promise<HostAnnotationResult> {
  const input = validateHostModelInput(modelValue), annotations = validateHostAnnotationInput(annotationValue), options = resolveHostAnnotationOptions(settings);
  if (!options.choices.length) throw new Error('Select at least one annotation candidate and explicitly specify its capacity hypothesis.');
  const report = await mapHostAnnotations(input, annotations, progress);
  const changes: HostFluxChange[] = options.choices.map(choice => {
    const row = report.rows.find(candidate => candidate.id === choice.mappingId);
    if (!row || row.status !== 'candidate' || row.candidates.length !== 1 || row.candidates[0].reactionId !== choice.reactionId || !row.locusTag) throw new Error('Selected mapping is absent, ambiguous or unresolved for these exact GenBank/model inputs.');
    return { reactionId: choice.reactionId, lowerBound: choice.lowerBound, upperBound: choice.upperBound,
      evidence: { kind: 'annotation', reference: annotations.source.reference,
        description: 'Exact EC ' + row.ecNumbers[0] + '; genome content ' + row.contentId + '; assumed capacity: ' + choice.assumption,
        gene: { accession: row.accession, locusTag: row.locusTag } } };
  });
  const flux = analyzeHostMetabolism(input, { changes, variability: options.variability, objectiveLoss: options.objectiveLoss, parsimonious: options.parsimonious }, progress);
  return { report, options, flux };
}
export function createHostAnnotationRecord(modelValue: HostModelInput, annotationValue: HostAnnotationInput, result: HostAnnotationResult): Promise<AnalysisRecord> {
  const input = validateHostModelInput(modelValue), annotations = validateHostAnnotationInput(annotationValue);
  return createAnalysisRecord({ method: HOST_ANNOTATION_METHOD, inputs: [
    { id: 'hostModel', accession: input.source.accession, source: input.source.kind === 'reference' ? 'external' : input.source.kind, description: input.source.name, data: analysisJson(input) },
    { id: 'annotations', accession: null, source: 'local', description: annotations.source.reference, data: analysisJson(annotations) },
  ], parameters: analysisJson(resolveHostAnnotationOptions(result.options)) as AnalysisRecord['parameters'], seed: null,
    references: [{ id: 'host-model', version: input.source.version, description: input.source.reference },
      { id: 'ec-annotation-candidates', version: '1', description: 'Exact complete INSDC /EC_number and COBRA annotation ec-code agreement; no enzyme-capacity inference.' }],
    fields: { experiment: { label: 'Source-bound annotation candidates and explicit conditional capacity scenario', kind: input.source.kind === 'demo' ? 'demo' : 'simulation',
      units: 'model-flux', value: analysisJson(result), coverage: { available: result.report.rows.filter(row => row.status === 'candidate').length,
        total: result.report.rows.length, unit: 'genes' }, assumptions: ['Exact recorded host model/medium and original GenBank. User-selected signed bounds are hypotheses, not measured AMG effects.'],
      limitations: [...result.report.warnings, ...result.flux.warnings] } } });
}
export async function replayHostAnnotationRecord(content: string, progress: (phase: string) => void = () => {}): Promise<{
  input: HostModelInput; annotations: HostAnnotationInput; result: HostAnnotationResult; record: AnalysisRecord;
}> {
  const saved = await parseAnalysisRecord(content, { methodId: HOST_ANNOTATION_METHOD.id, methodVersion: HOST_ANNOTATION_METHOD.version });
  if (saved.inputs.length !== 2 || saved.inputs[0].id !== 'hostModel' || saved.inputs[1].id !== 'annotations') throw new Error('Unsupported host-annotation experiment input contract.');
  const input = validateHostModelInput(saved.inputs[0].data), annotations = validateHostAnnotationInput(saved.inputs[1].data);
  const result = await analyzeHostAnnotationScenario(input, annotations, saved.parameters, progress), record = await createHostAnnotationRecord(input, annotations, result);
  if (record.resultId !== saved.resultId || record.cacheKey !== saved.cacheKey) throw new Error('Fresh annotation mappings or host scenarios differ from the saved experiment.');
  return { input, annotations, result, record };
}
