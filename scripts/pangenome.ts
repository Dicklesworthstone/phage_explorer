#!/usr/bin/env bun
/** Database-free sequence graphs. Shared algorithms and experiment identities with the web workspace. */
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename } from 'node:path';
import { ALIGNMENT_GRAPH_LIMITS, buildAlignmentPangenome, createAlignmentPangenomeRecord, exportAlignmentGfa,
  exportPangenomeAlignment, exportPangenomeOriginalFasta, parsePangenomeInput, replayAlignmentPangenome, serializePangenomeInput,
  createAnnotatedAlignmentPangenome, DEFAULT_AFFINE_PENALTIES, resolveAffinePenalties, type PangenomeCdsSelection,
  type AlignmentGraphOptions, type AlignmentPangenome } from '../packages/core/src/analysis/alignment-pangenome';
import { exportPangenomeVcf, exportPangenomeReferenceFasta } from '../packages/core/src/analysis/pangenome-vcf';
import { createPangenomeInversionExperiment, replayPangenomeInversionExperiment, exportPangenomeInversionsTsv,
  resolvePangenomeInversionOptions, type PangenomeInversionOptions, type PangenomeInversionExperiment } from '../packages/core/src/analysis/pangenome-inversions';
import { parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../packages/core/src/analysis-result';
import { GENOME_IMPORT_LIMITS, importLocalGenomes, type GenomeInput } from '../packages/core/src/genome-import';
import { exportCdsConsequenceFasta, exportCdsConsequenceTable, parseCdsGeneIds,
  type CdsConsequenceExperiment } from '../packages/core/src/analysis/cds-consequences';

export const PANGENOME_HELP = `Local pangenome graphs, inversion candidates and coding consequences

bun scripts/pangenome.ts inspect --input genomes.fasta
bun scripts/pangenome.ts inspect-annotations --annotation reference.gb
bun scripts/pangenome.ts build --input genomes.fasta --reference SEQUENCE_ID
  --alignment provided|global|wavefront|affine --output experiment.json [--terminal-gaps missing|alleles]
  [--mismatch 4 --gap-open 6 --gap-extend 1] (affine mode only)
  [--normalization none|strand|circular] [--annotation reference.gb]
  [--annotation-record ACCESSION_OR_CONTENT_ID] [--gene-ids 1,2,3]
bun scripts/pangenome.ts annotate --experiment experiment.json --annotation reference.gb
  --output annotated.json [--annotation-record ACCESSION_OR_CONTENT_ID] [--gene-ids 1,2,3]
bun scripts/pangenome.ts inversions --experiment aligned-experiment.json --output inversions.json
  [--minimum-length 20] [--flank-length 10] [--minimum-changed-bases 2]
bun scripts/pangenome.ts verify --experiment experiment.json [--output verified-copy.json]
bun scripts/pangenome.ts export --experiment experiment.json --format FORMAT --output PATH
  FORMAT: json|gfa|fasta|original-fasta|reference-fasta|vcf|dataset|consequences-tsv|cds-fasta|protein-fasta|inversions-tsv

Inversion candidates require a saved graph built with --alignment provided.
They are exact reverse-complement signatures with unchanged flanks, conditional on
that supplied alignment. Gaps, unresolved bases and insufficient changed bases are
excluded. The largest supported core at each center is retained; shorter alternatives
at that center are not enumerated. These signatures do not prove an inversion event
or exact breakpoints.
Minimum length: 2-250000 bases; flank length: 1-256; changed bases: 1-250000.
The child experiment retains the exact original parent JSON and every setting;
verify and export recompute the parent and candidates. Export the child as json
or inversions-tsv. Other graph formats require the original parent experiment.

VCF: alignment-derived haploid calls; missing coverage is not a reference call. No QUAL,
read depth or filter PASS is invented. Export reference-fasta from the same experiment
for the matching reference contig. Alleles are left-aligned and parsimonious per combined
locus; complex locus decomposition remains alignment-dependent. No gVCF. Unresolved
reference normalization context fails; unknown query context stays a missing genotype.

Input: 2-24 DNA sequences in FASTA or pangenome dataset JSON (not GenBank).
provided: use an existing multiple-sequence alignment; equal lengths alone do not establish homology.
global: exact quadratic unit-edit locus alignment, capped at 12 million DP cells.
wavefront: exact unit-edit alignment for closely related collinear genomes with bounded work.
affine: exact gap-affine alignment; a length-L gap costs gap-open + L * gap-extend.
Mismatch/extension must be integers 1-64, opening 0-64. Affine costs are not edit distances
or calibrated biological likelihoods. Both wavefront and affine support normalization.
Computed modes retain supplied strands/origins unless normalization is requested.
strand: orient whole sequences; circular: normalize strand/origin of complete circular inputs.
Circular mode requires --terminal-gaps alleles. Anchor-based normalization is not exhaustive
circular optimization or internal inversion detection; weak/conflicting anchors are rejected.
FASTA exports use normalized aligned paths; original-fasta recovers the original input bases.
Terminal gaps default to missing coverage. Use alleles only for complete sequence ends.

Annotation input: GenBank or a local genome bundle. Bases/origin must exactly match the reference;
accession alone is insufficient. inspect-annotations lists mapped CDS IDs without printing bases.
annotate verifies the old experiment then rebuilds graph and CDS together from original inputs.
Omitting --gene-ids selects all mapped CDS, including when reannotating a prior subset.
Coding exports require an annotated experiment. TSV includes unavailable/deleted rows; FASTA
contains supported reference and nonempty available projected query sequences. Proteins retain
'*' stop symbols. Consequences are alignment-conditional, not functional or clinical predictions.

verify and export recompute the saved graph and compare full result identities before writing.
Output files are created exclusively, with owner-only permissions; existing files and symlinks
are never overwritten. A failed disk write can leave a partial new file; use a new destination.
Summaries contain metadata and counts, not genome bases or variant alleles. No network or database.
`;
interface AnnotationSource { annotationPath: string; selection: PangenomeCdsSelection }
export type PangenomeExportFormat = 'json' | 'gfa' | 'fasta' | 'original-fasta' | 'reference-fasta' | 'vcf' | 'dataset' | 'consequences-tsv' | 'cds-fasta' | 'protein-fasta' | 'inversions-tsv';
export type PangenomeCommand = { type: 'help' }
  | { type: 'inspect'; inputPath: string }
  | { type: 'inspect-annotations'; annotationPath: string }
  | { type: 'build'; inputPath: string; outputPath: string; options: AlignmentGraphOptions; annotation?: AnnotationSource }
  | { type: 'annotate'; experimentPath: string; outputPath: string; annotation: AnnotationSource }
  | { type: 'inversions'; experimentPath: string; outputPath: string; options: PangenomeInversionOptions }
  | { type: 'verify'; experimentPath: string; outputPath?: string }
  | { type: 'export'; experimentPath: string; outputPath: string; format: PangenomeExportFormat };

export function parsePangenomeCommand(args: readonly string[]): PangenomeCommand {
  if (args.length === 1 && ['help', '--help', '-h'].includes(args[0])) return { type: 'help' };
  const [type, ...rest] = args;
  if (!['inspect', 'inspect-annotations', 'build', 'annotate', 'inversions', 'verify', 'export'].includes(type)) throw new Error('Choose inspect, inspect-annotations, build, annotate, inversions, verify or export. Use --help for usage.');
  const annotationFlags = ['--annotation', '--annotation-record', '--gene-ids'];
  const allowed = type === 'inspect' ? ['--input'] : type === 'inspect-annotations' ? ['--annotation'] : type === 'build'
    ? ['--input', '--reference', '--alignment', '--output', '--terminal-gaps', '--normalization', '--mismatch', '--gap-open', '--gap-extend', ...annotationFlags]
    : type === 'annotate' ? ['--experiment', '--output', ...annotationFlags]
      : type === 'inversions' ? ['--experiment', '--output', '--minimum-length', '--flank-length', '--minimum-changed-bases']
      : type === 'verify' ? ['--experiment', '--output'] : ['--experiment', '--format', '--output'];
  const values = new Map<string, string>();
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i], value = rest[i + 1];
    if (!allowed.includes(key)) throw new Error(`Unsupported ${type} option: ${key}`);
    if (values.has(key)) throw new Error(`Repeated option: ${key}`);
    if (typeof value !== 'string' || !value.trim() || value.startsWith('--') || /[\u0000-\u001f\u007f-\u009f]/.test(value)) throw new Error(`Provide a value for ${key}.`);
    values.set(key, value);
  }
  const required = (name: string): string => {
    const value = values.get(name); if (!value) throw new Error(`Missing required option ${name}.`); return value;
  };
  const annotation = (): AnnotationSource => ({ annotationPath: required('--annotation'), selection: {
    annotationRecord: values.get('--annotation-record') ?? null, geneIds: parseCdsGeneIds(values.get('--gene-ids') ?? ''),
  } });
  if (type === 'inspect') return { type, inputPath: required('--input') };
  if (type === 'inspect-annotations') return { type, annotationPath: required('--annotation') };
  if (type === 'annotate') return { type, experimentPath: required('--experiment'), outputPath: required('--output'), annotation: annotation() };
  if (type === 'inversions') {
    const options: Partial<PangenomeInversionOptions> = {};
    for (const [flag, key] of [['--minimum-length', 'minimumLength'], ['--flank-length', 'flankLength'],
      ['--minimum-changed-bases', 'minimumChangedBases']] as const) {
      const value = values.get(flag);
      if (value !== undefined) {
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error(`${flag} must be a bounded integer.`);
        options[key] = Number(value);
      }
    }
    return { type, experimentPath: required('--experiment'), outputPath: required('--output'), options: resolvePangenomeInversionOptions(options) };
  }
  if (type === 'verify') return { type, experimentPath: required('--experiment'),
    ...(values.has('--output') ? { outputPath: values.get('--output')! } : {}) };
  if (type === 'export') {
    const format = required('--format');
    if (!['json', 'gfa', 'fasta', 'original-fasta', 'reference-fasta', 'vcf', 'dataset', 'consequences-tsv', 'cds-fasta', 'protein-fasta', 'inversions-tsv'].includes(format)) {
      throw new Error('--format must be json, gfa, fasta, original-fasta, reference-fasta, vcf, dataset, consequences-tsv, cds-fasta, protein-fasta or inversions-tsv.');
    }
    return { type, experimentPath: required('--experiment'), outputPath: required('--output'), format: format as PangenomeExportFormat };
  }
  if (!values.has('--annotation') && (values.has('--annotation-record') || values.has('--gene-ids'))) throw new Error('CDS selection requires --annotation.');
  const alignment = required('--alignment'), terminalGaps = values.get('--terminal-gaps') ?? 'missing';
  if (alignment !== 'provided' && alignment !== 'global' && alignment !== 'wavefront' && alignment !== 'affine') throw new Error('--alignment must be provided, global, wavefront or affine.');
  if (terminalGaps !== 'missing' && terminalGaps !== 'alleles') throw new Error('--terminal-gaps must be missing or alleles.');
  const rawNormalization = values.get('--normalization');
  const normalization = rawNormalization === 'none' ? undefined : rawNormalization;
  if (normalization !== undefined && normalization !== 'strand' && normalization !== 'circular') throw new Error('--normalization must be none, strand or circular.');
  if (normalization && alignment !== 'wavefront' && alignment !== 'affine') throw new Error('Normalization requires --alignment wavefront or affine.');
  if (normalization === 'circular' && terminalGaps !== 'alleles') throw new Error('Complete circular inputs require --terminal-gaps alleles.');
  const penaltyFlags = ['--mismatch', '--gap-open', '--gap-extend'];
  if (alignment !== 'affine' && penaltyFlags.some(flag => values.has(flag))) throw new Error('Penalty flags require --alignment affine.');
  const penalty = (flag: string, fallback: number) => {
    const value = values.get(flag);
    if (value !== undefined && !/^\d+$/.test(value)) throw new Error(`${flag} must be an integer.`);
    return value === undefined ? fallback : Number(value);
  };
  const affinePenalties = alignment === 'affine' ? resolveAffinePenalties({
    mismatch: penalty('--mismatch', DEFAULT_AFFINE_PENALTIES.mismatch),
    gapOpen: penalty('--gap-open', DEFAULT_AFFINE_PENALTIES.gapOpen),
    gapExtend: penalty('--gap-extend', DEFAULT_AFFINE_PENALTIES.gapExtend),
  }) : undefined;
  return { type: 'build', inputPath: required('--input'), outputPath: required('--output'),
    options: { referenceId: required('--reference'), alignment, terminalGaps, ...(normalization ? { normalization } : {}),
      ...(affinePenalties ? { affinePenalties } : {}) },
    ...(values.has('--annotation') ? { annotation: annotation() } : {}) };
}

/** Bound the read even if the file grows; nonblocking open permits rejecting FIFO/device inputs. */
async function readInput(path: string, maximum: number, preserveBom = false): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error('Pangenome input must be a regular file.');
    if (stat.size > maximum) throw new Error(`Pangenome input exceeds the ${maximum}-byte limit.`);
    const bytes = Buffer.alloc(maximum + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > maximum) throw new Error(`Pangenome input exceeds the ${maximum}-byte limit.`);
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: preserveBom }).decode(bytes.subarray(0, offset));
  } finally { await file.close(); }
}
async function writeNew(path: string, content: string): Promise<void> {
  // All scientific computation/serialization completes BEFORE creating a file.
  const file = await open(path, 'wx', 0o600);
  try { await file.writeFile(content, 'utf8'); await file.sync(); }
  finally { await file.close(); }
}
async function readAnnotation(path: string): Promise<GenomeInput> {
  return { name: basename(path), text: await readInput(path, GENOME_IMPORT_LIMITS.bytes) };
}
function summarize(graph: AlignmentPangenome, record: AnalysisRecord, verified: boolean, cds?: CdsConsequenceExperiment): Record<string, unknown> {
  const effects = new Map<string, number>();
  for (const row of cds?.consequences ?? []) for (const effect of row.effects) effects.set(effect, (effects.get(effect) ?? 0) + 1);
  return { method: record.method, resultId: record.resultId, cacheKey: record.cacheKey, verified,
    options: graph.options, sequences: graph.paths.length, referenceLength: graph.referenceLength,
    columns: graph.diagnostics.columns, nodes: graph.nodes.length, edges: graph.edges.length, variants: graph.variants.length,
    ...(graph.diagnostics.wavefront ? { wavefront: graph.diagnostics.wavefront } : {}),
    ...(graph.diagnostics.affine ? { affine: graph.diagnostics.affine } : {}),
    ...(graph.diagnostics.normalization ? { normalization: graph.diagnostics.normalization } : {}),
    ...(cds ? { coding: { ...cds.summary, annotationAccession: cds.reference.accession, annotationContentId: cds.reference.contentId,
      cdsResultId: cds.record.resultId, effects: Object.fromEntries(effects), interpretation: 'Whole-CDS sequence consequences; effect labels may overlap. No functional or phenotype inference.' } } : {}),
    interpretation: 'Exact sequence differences conditional on the alignment, not inferred biological rearrangements or donor assignments.' };
}
function summarizeInversions(experiment: PangenomeInversionExperiment, verified: boolean): Record<string, unknown> {
  const { record, parent, result } = experiment;
  return { method: record.method, resultId: record.resultId, cacheKey: record.cacheKey, verified,
    parentResultId: parent.record.resultId, options: result.options, sequences: parent.input.sequences.length,
    referenceId: result.referenceId, referenceLength: result.referenceLength, columns: result.alignmentColumns,
    inversionCandidates: result.candidates.length, comparisons: result.comparisons, warnings: result.warnings,
    interpretation: 'Exact reverse-complement signatures conditional on the supplied alignment; not confirmed inversion events, exact breakpoints or evolutionary history.' };
}
export async function executePangenomeCommand(command: Exclude<PangenomeCommand, { type: 'help' }>): Promise<Record<string, unknown>> {
  if (command.type === 'inspect-annotations') {
    const parsed = await importLocalGenomes(await readAnnotation(command.annotationPath));
    const genomes = parsed.genomes.filter(genome => genome.phage.localGenome?.format === 'genbank');
    if (!genomes.length) throw new Error('Annotation input contains no GenBank records.');
    return { records: genomes.map(({ phage, warnings }) => ({ accession: phage.accession, contentId: phage.localGenome!.contentId,
      bases: phage.genomeLength, warnings, cds: phage.genes.filter(gene => gene.type === 'CDS').map(gene => ({
        id: gene.id, name: gene.locusTag ?? gene.name, product: gene.product, location: gene.qualifiers?._location ?? null,
      })) })), interpretation: 'Mapped reference CDS IDs, not a claim all annotations support translation.' };
  }
  if (command.type === 'inversions') {
    const parentContent = await readInput(command.experimentPath, 10 * 1024 * 1024, true);
    const experiment = await createPangenomeInversionExperiment(parentContent, command.options);
    await writeNew(command.outputPath, serializeAnalysisRecord(experiment.record));
    return summarizeInversions(experiment, false);
  }
  if (command.type === 'verify' || command.type === 'export' || command.type === 'annotate') {
    const saved = await readInput(command.experimentPath, 10 * 1024 * 1024, true);
    const submitted = await parseAnalysisRecord(saved.replace(/^\uFEFF/, ''));
    if (submitted.method.id === 'pangenome-aligned-inversions') {
      if (command.type === 'annotate') throw new Error('Annotate the original parent graph before deriving inversion candidates.');
      if (command.type === 'export' && command.format !== 'json' && command.format !== 'inversions-tsv') {
        throw new Error('Inversion experiments export json or inversions-tsv; other graph formats require the original parent experiment.');
      }
      const experiment = await replayPangenomeInversionExperiment(saved);
      if (command.outputPath) await writeNew(command.outputPath,
        command.type === 'export' && command.format === 'inversions-tsv'
          ? exportPangenomeInversionsTsv(experiment) : serializeAnalysisRecord(experiment.record));
      return { ...summarizeInversions(experiment, true), ...(command.type === 'export' ? { exportedFormat: command.format } : {}) };
    }
    if (command.type === 'export' && command.format === 'inversions-tsv') {
      throw new Error('Run inversions on the saved supplied-alignment graph before exporting inversions-tsv.');
    }
    const { input, graph, record, cds } = await replayAlignmentPangenome(saved.replace(/^\uFEFF/, ''));
    if (command.type === 'annotate') {
      const fresh = await createAnnotatedAlignmentPangenome(input, graph.options,
        await readAnnotation(command.annotation.annotationPath), command.annotation.selection);
      await writeNew(command.outputPath, serializeAnalysisRecord(fresh.record));
      return summarize(fresh.graph, fresh.record, false, fresh.cds);
    }
    if (command.type === 'export') {
      let content: string;
      if (command.format === 'consequences-tsv' || command.format === 'cds-fasta' || command.format === 'protein-fasta') {
        if (!cds) throw new Error('This experiment has no coding consequences. Run annotate with a matching GenBank reference first.');
        content = command.format === 'consequences-tsv' ? exportCdsConsequenceTable(cds)
          : exportCdsConsequenceFasta(cds, command.format === 'cds-fasta' ? 'cds' : 'protein');
      } else content = command.format === 'json' ? serializeAnalysisRecord(record)
        : command.format === 'vcf' ? exportPangenomeVcf(graph, record.resultId)
        : command.format === 'reference-fasta' ? exportPangenomeReferenceFasta(graph)
          : command.format === 'gfa' ? exportAlignmentGfa(graph)
        : command.format === 'fasta' ? exportPangenomeAlignment(graph)
          : command.format === 'original-fasta' ? exportPangenomeOriginalFasta(graph) : serializePangenomeInput(input);
      await writeNew(command.outputPath, content);
    } else if (command.outputPath) await writeNew(command.outputPath, serializeAnalysisRecord(record));
    return { ...summarize(graph, record, true, cds), ...(command.type === 'export' ? { exportedFormat: command.format } : {}) };
  }
  const content = await readInput(command.inputPath, ALIGNMENT_GRAPH_LIMITS.bytes);
  const input = parsePangenomeInput(content, basename(command.inputPath));
  if (command.type === 'inspect') return { name: input.name, source: input.source,
    sequences: input.sequences.map(row => ({ id: row.id, description: row.description, columns: row.sequence.length,
      ungappedLength: row.sequence.replaceAll('-', '').length, ambiguousBases: row.sequence.replace(/[ACGT-]/g, '').length })),
    hasGaps: input.sequences.some(row => row.sequence.includes('-')),
    equalColumnCounts: input.sequences.every(row => row.sequence.length === input.sequences[0].sequence.length),
    interpretation: 'Equal column counts alone do not establish an alignment. Choose --alignment explicitly.' };
  if (command.annotation) {
    const { graph, record, cds } = await createAnnotatedAlignmentPangenome(input, command.options,
      await readAnnotation(command.annotation.annotationPath), command.annotation.selection);
    await writeNew(command.outputPath, serializeAnalysisRecord(record));
    return summarize(graph, record, false, cds);
  }
  const graph = buildAlignmentPangenome(input, command.options);
  const record = await createAlignmentPangenomeRecord(input, graph);
  await writeNew(command.outputPath, serializeAnalysisRecord(record));
  return summarize(graph, record, false);
}
export async function pangenomeMain(args: readonly string[], output: (text: string) => void, error: (text: string) => void,
  invocation = 'bun scripts/pangenome.ts'): Promise<number> {
  try {
    const command = parsePangenomeCommand(args);
    output(command.type === 'help' ? PANGENOME_HELP.replaceAll('bun scripts/pangenome.ts', invocation) : JSON.stringify(await executePangenomeCommand(command), null, 2) + '\n');
    return 0;
  } catch (cause) {
    error((cause instanceof Error ? cause.message : 'Pangenome operation failed.').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ') + '\n');
    return 1;
  }
}
if (import.meta.main) {
  void pangenomeMain(process.argv.slice(2), text => { process.stdout.write(text); }, text => { process.stderr.write(text); })
    .then(code => { process.exitCode = code; });
}
