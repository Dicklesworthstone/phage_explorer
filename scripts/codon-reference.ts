#!/usr/bin/env bun
/** Database-free reference analysis. All computation shares the browser's core implementation. */
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename } from 'node:path';
import { GENOME_IMPORT_LIMITS, importLocalGenomes } from '../packages/core/src/genome-import';
import { parseAnalysisRecord, serializeAnalysisRecord } from '../packages/core/src/analysis-result';
import { isSupportedGeneticCode } from '../packages/core/src/codons';
import { CODON_REFERENCE_LIMITS, createReferenceCodonExperiment, referenceGenomeFromPhage,
  replayReferenceCodonExperiment, type ReferenceCodonExperiment, type ZeroCountReplacement } from '../packages/core/src/analysis/codon-reference';
import { createCodonReferenceCorpus, replayCodonReferenceCorpus, exportCodonCorpusReference, resolveCodonCorpusOptions,
  type CodonCorpusOptions, type CodonReferenceCorpus } from '../packages/core/src/analysis/codon-reference-corpus';
import { CODON_PAIR_REFERENCE_METHOD, createReferenceCodonPairExperiment, replayReferenceCodonPairExperiment,
  exportReferenceCodonPairTable, type ReferenceCodonPairExperiment } from '../packages/core/src/analysis/codon-pair-reference';
import { TRNA_REFERENCE_METHOD, TRNA_REFERENCE_LIMITS, createReferenceTrnaExperiment, replayReferenceTrnaExperiment,
  exportReferenceTrnaTable, type ReferenceTrnaExperiment } from '../packages/core/src/analysis/trna-reference';

export const CODON_REFERENCE_HELP = `Reference-backed codon adaptation (local files only)

bun scripts/codon-reference.ts analyze --genome query.gb --reference counts.json --output experiment.json
  [--record ACCESSION_OR_CONTENT_ID] [--gene-ids 1,2] [--zero-count 0|0.5]
bun scripts/codon-reference.ts analyze-pairs --genome query.gb --reference corpus.json --output pair-experiment.json
  [--record ACCESSION_OR_CONTENT_ID] [--gene-ids 1,2]
bun scripts/codon-reference.ts analyze-trna --genome query.gb --reference trna-reference.json --output trna-experiment.json
  [--record ACCESSION_OR_CONTENT_ID] [--gene-ids 1,2]
bun scripts/codon-reference.ts verify --experiment experiment.json [--output verified-copy.json]
bun scripts/codon-reference.ts export-pairs --experiment pair-experiment.json --output pair-evidence.tsv
bun scripts/codon-reference.ts export-trna --experiment trna-experiment.json --output trna-evidence.tsv
bun scripts/codon-reference.ts inspect --genome query.gb
bun scripts/codon-reference.ts build-reference --genome reference.gb --output corpus.json
  --name NAME --organism ORGANISM --citation CITATION --reference-version VERSION --genetic-code 1|4|11|15|25
  [--record ACCESSION_OR_CONTENT_ID] [--gene-ids 1,2] [--unavailable reject|exclude]
bun scripts/codon-reference.ts verify-reference --experiment corpus.json [--output verified-corpus.json]
bun scripts/codon-reference.ts export-reference --experiment corpus.json --output counts.json

analyze: import annotated GenBank/local bundle and calculate reference-relative CDS scores.
analyze-pairs: reparse a source corpus, count adjacent codon pairs and score supported query CDS.
analyze-trna: calculate tAI from attributed tRNA gene copies and explicit decoding efficiencies.
verify: validate CAI, codon-pair or tRNA identities and recompute all saved numerical outputs.
export-pairs: verify a complete codon-pair experiment before exporting all pair/CDS evidence.
export-trna: verify a complete tRNA experiment before exporting all codon/CDS evidence.
inspect: list record selectors and CDS IDs without printing genome sequences.
build-reference: count original GenBank CDS, with explicit provenance and per-CDS audit.
verify-reference/export-reference: reparse sources and recount before accepting/exporting counts.
For CAI, --reference accepts count JSON or a complete corpus experiment (recomputed before scoring).
analyze-pairs requires a complete source corpus; single-codon counts cannot recover adjacency.
Codon-pair scores have no zero-count replacement. Unsupported pairs keep a full gene score unavailable.
tRNA references require explicit versioned gene-copy and decoding sources; no host pool is inferred.
The reference declares its zero-weight policy. Missing decoding rows or unknown copy counts
remain unavailable. Supported tRNA codes are 1 and 11; complete initiators, methionine and stops are excluded.
Without --record, build-reference selects the whole input corpus; --gene-ids requires --record.
Unsupported CDS reject by default. --unavailable exclude deliberately excludes and reports them.
Corpus input is limited to 10 MiB; all 64 codons are reported, with observed zeros unsmoothed.
Count-only export loses source replay; keep corpus.json to retain original inputs and exclusions.

For a multi-record query, all analyze commands require --record; matching accessions must be unique,
otherwise select the full content ID shown by inspect. --gene-ids selects internal CDS IDs.
The default zero-count replacement is 0.5; omitted reference counts are never zeros.
New output files use exclusive creation and owner-only permissions. Existing files are
never overwritten. JSON summaries go to stdout; errors go to stderr. No network or DB.
CAI, CPB and tAI are reference-relative sequence scores, not expression, host range or infectivity.
`;
export type CodonReferenceCommand = { type: 'help' }
  | { type: 'inspect'; genomePath: string }
  | { type: 'verify'; experimentPath: string; outputPath?: string }
  | { type: 'export-pairs'; experimentPath: string; outputPath: string }
  | { type: 'export-trna'; experimentPath: string; outputPath: string }
  | { type: 'verify-reference'; experimentPath: string; outputPath?: string }
  | { type: 'export-reference'; experimentPath: string; outputPath: string }
  | { type: 'build-reference'; genomePath: string; outputPath: string; options: CodonCorpusOptions }
  | { type: 'analyze'; genomePath: string; referencePath: string; outputPath: string; record?: string; geneIds: number[] | null; zeroCountReplacement: ZeroCountReplacement }
  | { type: 'analyze-pairs'; genomePath: string; referencePath: string; outputPath: string; record?: string; geneIds: number[] | null }
  | { type: 'analyze-trna'; genomePath: string; referencePath: string; outputPath: string; record?: string; geneIds: number[] | null };

export function parseCodonReferenceCommand(args: readonly string[]): CodonReferenceCommand {
  if (args.length === 1 && ['--help', '-h', 'help'].includes(args[0])) return { type: 'help' };
  const [type, ...rest] = args;
  if (!['analyze', 'analyze-pairs', 'analyze-trna', 'verify', 'export-pairs', 'export-trna', 'inspect', 'build-reference', 'verify-reference', 'export-reference'].includes(type)) throw new Error('Choose analyze, analyze-pairs, analyze-trna, verify, export-pairs, export-trna, inspect, build-reference, verify-reference or export-reference. Use --help for usage.');
  const allowed = type === 'analyze' ? ['--genome', '--reference', '--output', '--record', '--gene-ids', '--zero-count']
    : type === 'analyze-pairs' || type === 'analyze-trna' ? ['--genome', '--reference', '--output', '--record', '--gene-ids']
    : type === 'build-reference' ? ['--genome', '--output', '--record', '--gene-ids', '--name', '--organism', '--citation', '--reference-version', '--genetic-code', '--unavailable']
    : ['verify', 'verify-reference', 'export-reference', 'export-pairs', 'export-trna'].includes(type) ? ['--experiment', '--output'] : ['--genome'];
  const options = new Map<string, string>();
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i], value = rest[i + 1];
    if (!allowed.includes(key)) throw new Error(`Unsupported ${type} option: ${key}`);
    if (options.has(key)) throw new Error(`Repeated option: ${key}`);
    if (typeof value !== 'string' || !value.trim() || value.startsWith('--') || /[\u0000-\u001f\u007f]/.test(value)) throw new Error(`Provide a value for ${key}.`);
    options.set(key, value);
  }
  const required = (name: string): string => {
    const value = options.get(name);
    if (!value) throw new Error(`Missing required option ${name}.`);
    return value;
  };
  if (type === 'inspect') return { type, genomePath: required('--genome') };
  if (type === 'export-reference' || type === 'export-pairs' || type === 'export-trna') return { type, experimentPath: required('--experiment'), outputPath: required('--output') };
  if (type === 'verify' || type === 'verify-reference') return { type, experimentPath: required('--experiment'), ...(options.has('--output') ? { outputPath: options.get('--output')! } : {}) };
  let geneIds: number[] | null = null;
  if (options.has('--gene-ids')) {
    const value = options.get('--gene-ids')!;
    if (!/^[1-9]\d*(,[1-9]\d*)*$/.test(value)) throw new Error('--gene-ids requires comma-separated positive integer IDs.');
    geneIds = value.split(',').map(Number);
    if (geneIds.length > CODON_REFERENCE_LIMITS.genes || !geneIds.every(Number.isSafeInteger) || new Set(geneIds).size !== geneIds.length) throw new Error('Invalid or duplicate CDS IDs.');
  }
  if (type === 'build-reference') {
    if (geneIds !== null && !options.has('--record')) throw new Error('--gene-ids requires --record when building a reference.');
    const codeText = required('--genetic-code'), code = Number(codeText);
    if (String(code) !== codeText || !isSupportedGeneticCode(code)) throw new Error('--genetic-code must be 1, 4, 11, 15 or 25.');
    const corpus = resolveCodonCorpusOptions({ name: required('--name'), organism: required('--organism'), geneticCode: code,
      citation: required('--citation'), version: required('--reference-version'),
      record: options.get('--record') ?? null, geneIds,
      unavailable: (options.get('--unavailable') ?? 'reject') as 'reject' | 'exclude' });
    return { type, genomePath: required('--genome'), outputPath: required('--output'), options: corpus };
  }
  if (type === 'analyze-pairs' || type === 'analyze-trna') return { type, genomePath: required('--genome'), referencePath: required('--reference'), outputPath: required('--output'),
    ...(options.has('--record') ? { record: options.get('--record')! } : {}), geneIds };
  const zero = options.get('--zero-count') ?? '0.5';
  if (zero !== '0' && zero !== '0.5') throw new Error('--zero-count must be 0 or 0.5.');
  return { type: 'analyze', genomePath: required('--genome'), referencePath: required('--reference'), outputPath: required('--output'),
    ...(options.has('--record') ? { record: options.get('--record')! } : {}), geneIds, zeroCountReplacement: Number(zero) as ZeroCountReplacement };
}

/** Read at most the limit plus one byte, including when a file grows during reading. */
export async function readCodonInput(path: string, maximum: number): Promise<string> {
  // A blocking open would hang on a FIFO before stat() can reject it.
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('Inputs must be regular files.');
    if (stat.size > maximum) throw new Error(`Input exceeds the ${maximum}-byte limit.`);
    const bytes = Buffer.alloc(maximum + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset > maximum) throw new Error(`Input exceeds the ${maximum}-byte limit.`);
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset));
  } finally { await handle.close(); }
}

async function writeContent(path: string, content: string): Promise<void> {
  // Serialization/verification finishes before creating a destination. O_EXCL also refuses existing symlinks.
  const output = await open(path, 'wx', 0o600);
  try { await output.writeFile(content, 'utf8'); await output.sync(); }
  finally { await output.close(); }
}
async function writeExperiment(path: string, experiment: ReferenceCodonExperiment | ReferenceCodonPairExperiment | ReferenceTrnaExperiment | CodonReferenceCorpus): Promise<void> {
  await writeContent(path, serializeAnalysisRecord(experiment.record));
}
function summarizeCorpus(experiment: CodonReferenceCorpus, verified: boolean): Record<string, unknown> {
  return { method: experiment.record.method, resultId: experiment.record.resultId, verified, ...experiment.summary,
    reference: { name: experiment.reference.name, version: experiment.reference.source.version },
    interpretation: 'Counts of selected supported CDS; neither high expression nor reference suitability is inferred.' };
}
function summarize(experiment: ReferenceCodonExperiment | ReferenceCodonPairExperiment | ReferenceTrnaExperiment, verified: boolean): Record<string, unknown> {
  return { method: experiment.record.method.id, resultId: experiment.record.resultId, verified,
    reference: { name: experiment.analysis.reference.name, version: experiment.analysis.reference.source.version },
    ...experiment.analysis.summary,
    interpretation: 'Reference-relative sequence score; not expression, host range or infectivity.' };
}
/** Returns a safe summary; private sequence/reference data are written only to the chosen file. */
export async function executeCodonReferenceCommand(command: Exclude<CodonReferenceCommand, { type: 'help' }>): Promise<Record<string, unknown>> {
  if (command.type === 'build-reference') {
    const text = await readCodonInput(command.genomePath, GENOME_IMPORT_LIMITS.bytes);
    const corpus = await createCodonReferenceCorpus({ name: basename(command.genomePath), text }, command.options);
    await writeExperiment(command.outputPath, corpus);
    return summarizeCorpus(corpus, false);
  }
  if (command.type === 'verify-reference' || command.type === 'export-reference') {
    const content = await readCodonInput(command.experimentPath, GENOME_IMPORT_LIMITS.bytes);
    const corpus = await replayCodonReferenceCorpus(content);
    if (command.type === 'export-reference') await writeContent(command.outputPath, exportCodonCorpusReference(corpus));
    else if (command.outputPath) await writeExperiment(command.outputPath, corpus);
    return summarizeCorpus(corpus, true);
  }
  if (command.type === 'verify') {
    const content = (await readCodonInput(command.experimentPath, GENOME_IMPORT_LIMITS.bytes)).replace(/^\uFEFF/, '');
    const saved = await parseAnalysisRecord(content);
    const experiment = saved.method.id === CODON_PAIR_REFERENCE_METHOD.id
      ? await replayReferenceCodonPairExperiment(content)
      : saved.method.id === TRNA_REFERENCE_METHOD.id ? await replayReferenceTrnaExperiment(content) : await replayReferenceCodonExperiment(content);
    if (command.outputPath) await writeExperiment(command.outputPath, experiment);
    return summarize(experiment, true);
  }
  if (command.type === 'export-pairs') {
    const content = (await readCodonInput(command.experimentPath, GENOME_IMPORT_LIMITS.bytes)).replace(/^\uFEFF/, '');
    const experiment = await replayReferenceCodonPairExperiment(content);
    await writeContent(command.outputPath, exportReferenceCodonPairTable(experiment));
    return summarize(experiment, true);
  }
  if (command.type === 'export-trna') {
    const content = (await readCodonInput(command.experimentPath, GENOME_IMPORT_LIMITS.bytes)).replace(/^\uFEFF/, '');
    const experiment = await replayReferenceTrnaExperiment(content);
    await writeContent(command.outputPath, exportReferenceTrnaTable(experiment));
    return summarize(experiment, true);
  }
  const content = await readCodonInput(command.genomePath, GENOME_IMPORT_LIMITS.bytes);
  const { genomes } = await importLocalGenomes({ name: basename(command.genomePath), text: content });
  if (command.type === 'inspect') return { records: genomes.map(({ phage }) => ({ name: phage.name, accession: phage.accession,
    contentId: phage.localGenome!.contentId, genomeLength: phage.genomeLength, cds: phage.genes.filter(gene => !gene.type || gene.type === 'CDS').map(gene => ({
      id: gene.id, name: gene.locusTag ?? gene.name ?? `CDS ${gene.id}`, start: gene.startPos, end: gene.endPos, strand: gene.strand,
    })) })), coordinates: '0-based, half-open; joined transcript segments remain in the original annotations.' };
  const matching = command.record ? genomes.filter(genome => genome.phage.accession === command.record || genome.phage.localGenome?.contentId === command.record) : genomes;
  if (matching.length !== 1) throw new Error('Select exactly one record with --record. Run inspect to find a unique accession or full content ID.');
  const genome = matching[0];
  const referenceText = await readCodonInput(command.referencePath, command.type === 'analyze-trna' ? TRNA_REFERENCE_LIMITS.bytes : GENOME_IMPORT_LIMITS.bytes);
  const experiment = command.type === 'analyze-pairs'
    ? await createReferenceCodonPairExperiment(referenceGenomeFromPhage(genome.phage), genome.sequence, referenceText, { geneIds: command.geneIds })
    : command.type === 'analyze-trna'
      ? await createReferenceTrnaExperiment(referenceGenomeFromPhage(genome.phage), genome.sequence, referenceText, { geneIds: command.geneIds })
    : await createReferenceCodonExperiment(referenceGenomeFromPhage(genome.phage), genome.sequence, referenceText,
      { geneIds: command.geneIds, zeroCountReplacement: command.zeroCountReplacement });
  await writeExperiment(command.outputPath, experiment);
  return summarize(experiment, false);
}
export async function codonReferenceMain(args: readonly string[], output: (text: string) => void, error: (text: string) => void,
  invocation = 'bun scripts/codon-reference.ts'): Promise<number> {
  try {
    const command = parseCodonReferenceCommand(args);
    if (command.type === 'help') output(CODON_REFERENCE_HELP.replaceAll('bun scripts/codon-reference.ts', invocation));
    else output(JSON.stringify(await executeCodonReferenceCommand(command), null, 2) + '\n');
    return 0;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : 'Reference analysis failed.';
    error(message.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ') + '\n');
    return 1;
  }
}
if (import.meta.main) {
  void codonReferenceMain(process.argv.slice(2), text => { process.stdout.write(text); }, text => { process.stderr.write(text); })
    .then(code => { process.exitCode = code; });
}
