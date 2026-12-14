/** Private input parsing and CDS analysis stay off the UI thread. No network operations. */
import { importLocalGenomes, type GenomeInput, type LocalGenome, type GenomeImportResult } from '../../../core/src/genome-import';
import { createReferenceCodonExperiment, referenceGenomeFromPhage, type ReferenceCodonOptions } from '../../../core/src/analysis/codon-reference';
import { parseAnalysisRecord, type AnalysisRecord } from '../../../core/src/analysis-result';
import { COMMAND_LIMITS, parseCommandTape, serializeCommandPlan, type CommandPlan } from '../../../core/src/command-session';
import { extendResearchPlanInputs, type ResearchPlanSourceBinding, type ResearchPlanSourceRebinding } from '../../../core/src/research-plan-inputs';
import type { ResearchRecordingResult, ResearchTapeInspection } from '../../../tui/src/research-replay';
import type { ComparisonGenomeInput, GenomeComparisonOptions } from '../../../comparison/src/comparison-experiment';
import type { SyntenyExperimentInput } from '../../../comparison/src/synteny-experiment';
import { ActionIds } from '../keyboard/actionRegistry';

import { createExactRepeatRecord, type ResolvedExactRepeatOptions } from '../../../core/src/analysis/exact-repeat-pairs';
import { createGCSkewRecord, replayGCSkewRecord, type ResolvedGCSkewOptions } from '../../../core/src/analysis/gc-skew';
import { createRestrictionDigestRecord, replayRestrictionDigestRecord, type RestrictionDigestOptions } from '../../../core/src/analysis/restriction-digest';
import { createDotPlotExperiment, createPairwiseDotPlotExperiment } from '../../../core/src/analysis/dot-plot';
import type { MosaicDataset, MosaicRadarConfig } from '../../../core/src/analysis/recombination-radar';
import type { RNAStructureRequest } from '../../../core/src/analysis/rna-structure-experiment';
import { executeNonBDNARequest, type NonBDNARequest } from '../../../core/src/analysis/non-b-dna';
import type { PangenomePhylogenySource, PhylogenyOptions } from '../../../core/src/analysis/aligned-phylogeny';
import type { GenomicSignatureOptions, ResolvedGenomicSignatureSource } from '../../../core/src/analysis/genomic-signature-experiment';
import { searchSpacerReferences, createSpacerRecord, type SpacerGenome, type SpacerLibrary,
  type SpacerSearchOptions } from '../../../core/src/analysis/spacer-reference';

export type ResearchWorkerRequest = { type: 'parse'; input: GenomeInput } |
  { type: 'experiment-inspect'; content: string } |
  { type: 'experiment-replay'; content: string; format: 'json' | 'tsv' | 'fasta' | 'none' } |
  { type: 'plan-review'; content: string } |
  { type: 'plan-fork'; content: string; name: string } |
  { type: 'plan-edit'; content: string; edit: ResearchPlanEdit } |
  { type: 'plan-add-genomes'; content: string; bundle: string; allowAccessionCollisions: boolean } |
  { type: 'plan-rebind'; content: string; name: string; bindings: ResearchPlanSourceBinding[] } |
  { type: 'plan-record'; content: string } |
  { type: 'rna'; request: RNAStructureRequest } |
  { type: 'non-b-dna'; request: NonBDNARequest } |
  { type: 'phylogeny'; source: PangenomePhylogenySource; options: PhylogenyOptions } |
  { type: 'signature-pca'; sources: ResolvedGenomicSignatureSource[]; options: GenomicSignatureOptions } |
  { type: 'spacers'; genome: SpacerGenome; library: SpacerLibrary; options: SpacerSearchOptions } |
  { type: 'mosaic'; dataset: MosaicDataset; options: Required<MosaicRadarConfig> } |
  { type: 'dot-plot'; genome: LocalGenome; comparison: LocalGenome | null; options: { bins: number; window: number } } |
  { type: 'comparison'; genomeA: ComparisonGenomeInput; genomeB: ComparisonGenomeInput; options: GenomeComparisonOptions } |
  { type: 'synteny'; input: SyntenyExperimentInput } |
  { type: 'codons'; genome: LocalGenome; geneId: number | null } |
  { type: 'reference-codons'; genome: LocalGenome; referenceText: string; options: ReferenceCodonOptions } |
  { type: 'gc-skew'; genome: LocalGenome; options: ResolvedGCSkewOptions } |
  { type: 'gc-skew-replay'; content: string } |
  { type: 'restriction-digest'; sequence: string; options: RestrictionDigestOptions; context: { accession: string | null; source: 'local' | 'catalog' } } |
  { type: 'restriction-digest-replay'; content: string } |
  { type: 'exact-repeats'; genome: LocalGenome; options: ResolvedExactRepeatOptions };
export type ResearchWorkerResult = { type: 'parsed'; result: GenomeImportResult } | { type: 'analysis'; record: AnalysisRecord } |
  { type: 'experiment-inspected'; record: AnalysisRecord; inputSha256: string } |
  { type: 'experiment-replayed'; record: AnalysisRecord; inputSha256: string; exportText: string | null; formats: Array<'json' | 'tsv' | 'fasta'> } |
  { type: 'plan-reviewed'; plan: CommandPlan; genomes: ResearchTapeInspection['genomes']; inputExtension?: { added: number; duplicates: number };
    sourceRebinding?: Omit<ResearchPlanSourceRebinding, 'plan'> } |
  { type: 'plan-recorded'; result: ResearchRecordingResult & { allResultsJson: string } };

/** Edits never carry output expectations or replace captured input sources. */
export type ResearchPlanEdit =
  { kind: 'rename'; name: string } |
  { kind: 'set-step'; index: number | null; actionId: string; parametersText: string } |
  { kind: 'remove-step'; index: number } |
  { kind: 'duplicate-step'; index: number } |
  { kind: 'move-step'; index: number; direction: -1 | 1 };

async function reviewPlan(content: string): Promise<Extract<ResearchWorkerResult, { type: 'plan-reviewed' }>> {
  // The existing native/browser adapters validate every action and parameter.
  // Reopening inputs is inspection only; no analysis is run to edit a plan.
  const { validateResearchPlan } = await import('../../../tui/src/research-replay');
  const plan = validateResearchPlan(content);
  const context = plan.context as { bundle: string | null };
  const parsed = context.bundle === null ? { genomes: [] }
    : await importLocalGenomes({ name: 'workflow-genomes.json', text: context.bundle });
  const inputs = new Set(parsed.genomes.map(genome => genome.phage.localGenome!.contentId));
  // Parameter shapes already passed their canonical adapters. Check every
  // content reference, including nested pangenome/annotation inputs, against
  // this captured bundle before accepting an editable/exportable draft.
  const references = new Set(['contentId', 'comparisonContentId', 'queryContentId', 'contentIds', 'referenceContentIds']);
  const checkSources = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (references.has(key)) {
        for (const id of Array.isArray(item) ? item : item === null ? [] : [item]) {
          if (typeof id !== 'string' || !inputs.has(id)) throw new Error('A requested genome is not present in the plan\'s captured input bundle.');
        }
      } else checkSources(item);
    }
  };
  for (const [index, command] of plan.commands.entries()) {
    try {
      checkSources(command.parameters);
      if (command.actionId === ActionIds.ResearchReplayExperiment) {
        const { recordJson } = command.parameters as { recordJson: string };
        await parseAnalysisRecord(recordJson.replace(/^\uFEFF/, ''));
      }
    }
    catch (cause) { throw new Error(`Step ${index + 1} (${command.actionId}): ${cause instanceof Error ? cause.message : String(cause)}`); }
  }
  return { type: 'plan-reviewed', plan, genomes: parsed.genomes.map(genome => ({
    contentId: genome.phage.localGenome!.contentId, accession: genome.phage.accession,
    bases: genome.sequence.length, mappedFeatures: genome.phage.genes.length,
  })) };
}

async function editPlan(content: string, edit: ResearchPlanEdit): Promise<ResearchWorkerResult> {
  const { validateResearchPlan } = await import('../../../tui/src/research-replay');
  const plan = validateResearchPlan(content);
  if (!edit || typeof edit !== 'object') throw new Error('Invalid command plan edit.');
  const expectedKeys = edit.kind === 'rename' ? ['kind', 'name']
    : edit.kind === 'set-step' ? ['kind', 'index', 'actionId', 'parametersText']
    : edit.kind === 'move-step' ? ['kind', 'index', 'direction']
    : edit.kind === 'remove-step' || edit.kind === 'duplicate-step' ? ['kind', 'index'] : null;
  if (!expectedKeys || Object.keys(edit).sort().join('|') !== expectedKeys.sort().join('|')) throw new Error('Unsupported command plan edit.');
  if (edit.kind !== 'rename' && !(edit.kind === 'set-step' && edit.index === null)
    && (!Number.isSafeInteger(edit.index) || edit.index! < 0 || edit.index! >= plan.commands.length)) {
    throw new Error('The selected command is no longer in this plan.');
  }
  if (edit.kind === 'rename') plan.name = edit.name;
  else if (edit.kind === 'set-step') {
    if (typeof edit.parametersText !== 'string' || edit.parametersText.length > COMMAND_LIMITS.bytes
      || new TextEncoder().encode(edit.parametersText).length > COMMAND_LIMITS.bytes) {
      throw new Error('Command parameters exceed the 10 MiB limit.');
    }
    const command = { actionId: edit.actionId, parameters: JSON.parse(edit.parametersText) };
    if (edit.index === null) plan.commands.push(command);
    else plan.commands[edit.index] = command;
  } else if (edit.kind === 'remove-step') plan.commands.splice(edit.index, 1);
  else if (edit.kind === 'duplicate-step') plan.commands.splice(edit.index + 1, 0, structuredClone(plan.commands[edit.index]));
  else {
    if (edit.direction !== -1 && edit.direction !== 1) throw new Error('Move a command one position up or down.');
    const target = edit.index + edit.direction;
    if (target < 0 || target >= plan.commands.length) throw new Error('The command is already at the end of the plan.');
    [plan.commands[edit.index], plan.commands[target]] = [plan.commands[target], plan.commands[edit.index]];
  }
  // Serialize and review the whole proposed replacement before returning it.
  // Failed edits leave the caller's previously accepted draft intact.
  return reviewPlan(serializeCommandPlan(plan));
}

export async function executeResearchRequest(request: ResearchWorkerRequest): Promise<ResearchWorkerResult> {
  if (request.type === 'experiment-inspect') {
    if (typeof request.content !== 'string' || request.content.length > COMMAND_LIMITS.bytes
      || new TextEncoder().encode(request.content).length > COMMAND_LIMITS.bytes) throw new Error('Standalone experiment exceeds the 10 MiB limit.');
    const record = await parseAnalysisRecord(request.content.replace(/^\uFEFF/, ''));
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(request.content));
    const inputSha256 = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    return { type: 'experiment-inspected', record, inputSha256 };
  }
  if (request.type === 'experiment-replay') {
    const { replayAnalysisRecord } = await import('../../../core/src/analysis-replay');
    return { type: 'experiment-replayed', ...await replayAnalysisRecord(request.content, request.format) };
  }
  if (request.type === 'plan-review') return reviewPlan(request.content);
  if (request.type === 'plan-edit') return editPlan(request.content, request.edit);
  if (request.type === 'plan-add-genomes') {
    if (Object.keys(request).sort().join('|') !== 'allowAccessionCollisions|bundle|content|type'
      || typeof request.allowAccessionCollisions !== 'boolean') throw new Error('Invalid plan input extension request.');
    const extension = await extendResearchPlanInputs(request.content, request.bundle, { allowAccessionCollisions: request.allowAccessionCollisions });
    const reviewed = await reviewPlan(serializeCommandPlan(extension.plan));
    return { ...reviewed, inputExtension: { added: extension.added, duplicates: extension.duplicates } };
  }
  if (request.type === 'plan-rebind') {
    if (Object.keys(request).sort().join('|') !== 'bindings|content|name|type') throw new Error('Invalid plan source binding request.');
    const { rebindResearchPlan } = await import('../../../tui/src/research-replay');
    const rebinding = await rebindResearchPlan(request.content, request.name, request.bindings);
    const reviewed = await reviewPlan(serializeCommandPlan(rebinding.plan));
    return { ...reviewed, sourceRebinding: { bindings: rebinding.bindings, changedStepIndices: rebinding.changedStepIndices } };
  }
  if (request.type === 'plan-fork') {
    const tape = parseCommandTape(request.content);
    return reviewPlan(serializeCommandPlan({ format: 'phage-explorer-command-plan', version: 1,
      name: request.name, context: tape.context,
      commands: tape.commands.map(({ actionId, parameters }) => ({ actionId, parameters })) }));
  }
  if (request.type === 'plan-record') {
    // Run the existing isolated authoring host off-thread. It validates the
    // whole plan first and returns no partial tape/archive on failure. Aborting
    // runResearchWorker terminates this worker, including synchronous CPU work.
    const { recordResearchPlan } = await import('../../../tui/src/research-replay');
    const result = await recordResearchPlan(request.content, { captureResults: true });
    if (result.allResultsJson === undefined) throw new Error('The command plan did not produce complete results.');
    return { type: 'plan-recorded', result: { ...result, allResultsJson: result.allResultsJson } };
  }
  if (request.type === 'parse') return { type: 'parsed', result: await importLocalGenomes(request.input) };
  if (request.type === 'comparison') {
    const { createGenomeComparisonExperiment } = await import('../../../comparison/src/comparison-experiment');
    return { type: 'analysis', record: (await createGenomeComparisonExperiment(request.genomeA, request.genomeB, request.options)).record };
  }
  if (request.type === 'synteny') {
    const { analyzeSyntenyExperiment } = await import('../../../comparison/src/synteny-experiment');
    return { type: 'analysis', record: (await analyzeSyntenyExperiment(request.input)).record };
  }
  if (request.type === 'phylogeny') {
    const { createPangenomePhylogenyExperiment } = await import('../../../core/src/analysis/aligned-phylogeny');
    return { type: 'analysis', record: (await createPangenomePhylogenyExperiment(request.source, request.options)).record };
  }
  if (request.type === 'signature-pca') {
    const { createGenomicSignatureExperiment } = await import('../../../core/src/analysis/genomic-signature-experiment');
    return { type: 'analysis', record: (await createGenomicSignatureExperiment(request.sources, request.options)).record };
  }
  if (request.type === 'rna') {
    const { executeRNAStructureRequest } = await import('../../../core/src/analysis/rna-structure-experiment');
    return { type: 'analysis', record: (await executeRNAStructureRequest(request.request)).record };
  }
  if (request.type === 'non-b-dna') {
    return { type: 'analysis', record: (await executeNonBDNARequest(request.request)).record };
  }
  if (request.type === 'spacers') {
    const result = searchSpacerReferences(request.genome, request.library, request.options);
    return { type: 'analysis', record: await createSpacerRecord(request.genome, request.library, result) };
  }
  if (request.type === 'mosaic') {
    const { createMosaicExperiment } = await import('../../../core/src/analysis/recombination-radar');
    return { type: 'analysis', record: (await createMosaicExperiment(request.dataset, request.options)).record };
  }
  if (request.type === 'dot-plot') {
    const input = (genome: LocalGenome) => ({ sequence: genome.sequence, accession: genome.phage.accession, source: 'local' as const });
    const result = request.comparison === null
      ? await createDotPlotExperiment(input(request.genome), request.options)
      : await createPairwiseDotPlotExperiment(input(request.genome), input(request.comparison), request.options);
    return { type: 'analysis', record: result.record };
  }
  if (request.type === 'restriction-digest') return { type: 'analysis', record: await createRestrictionDigestRecord(request.sequence, request.options, request.context) };
  if (request.type === 'restriction-digest-replay') return { type: 'analysis', record: await replayRestrictionDigestRecord(request.content) };
  if (request.type === 'gc-skew-replay') return { type: 'analysis', record: await replayGCSkewRecord(request.content) };
  if (request.type === 'gc-skew') return { type: 'analysis', record: await createGCSkewRecord(request.genome.sequence, request.options,
    { accession: request.genome.phage.accession, source: 'local' }) };
  if (request.type === 'reference-codons') return { type: 'analysis', record: (await createReferenceCodonExperiment(
    referenceGenomeFromPhage(request.genome.phage), request.genome.sequence, request.referenceText, request.options)).record };
  if (request.type === 'exact-repeats') return { type: 'analysis', record: await createExactRepeatRecord(
    request.genome.sequence, request.options, { accession: request.genome.phage.accession, source: 'local' }) };
  if (request.type !== 'codons') throw new Error('Unsupported research worker operation.');
  // Reference-backed runs must not initialize or substitute the illustrative model.
  const { analyzePhageHostCodonAdaptation, createCodonAdaptationRecord } = await import('../../../core/src/analysis/codon-pair-adaptation');
  const phage = structuredClone(request.genome.phage);
  phage.genes = phage.genes.filter(gene => gene.type === 'CDS' && (request.geneId === null || gene.id === request.geneId));
  if (!phage.genes.length) throw new Error('No supported CDS annotations are available for this command.');
  // The existing parser/analysis preserves complement(), join(), codon_start and genetic-code qualifiers.
  phage.codonUsage = null;
  const analysis = analyzePhageHostCodonAdaptation(phage, { genomeSequence: request.genome.sequence });
  return { type: 'analysis', record: await createCodonAdaptationRecord(phage, request.genome.sequence, analysis) };
}

// This producer is also imported by native hosts. Describe only the worker
// endpoint we use so importing it does not require DOM globals or browser libs.
type WorkerResponse = { type: 'result'; result: ResearchWorkerResult } | { type: 'error'; message: string };
const scope = globalThis as unknown as {
  document?: unknown;
  postMessage?: (response: WorkerResponse) => void;
  onmessage?: ((event: { data: ResearchWorkerRequest }) => void) | null;
};
if (scope.document === undefined && typeof scope.postMessage === 'function') {
  const post = scope.postMessage.bind(scope);
  scope.onmessage = event => {
    void executeResearchRequest(event.data)
      .then(result => post({ type: 'result', result }))
      .catch((cause: unknown) => post({ type: 'error', message: cause instanceof Error ? cause.message : 'Research worker failed.' }));
  };
}
