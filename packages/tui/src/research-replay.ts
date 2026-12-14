/** Headless host for the existing browser command adapters. No second executor,
 * catalog, numerical implementation, implicit file access or UI renderer.
 * Loading is declarative; replay explicitly uses only the tape's embedded inputs.
 */
import { ActionIds } from '../../web/src/keyboard/actionRegistry';
import { ResearchWorkflow, researchCommandSources, type ResearchView, type ResearchPangenomeParameters } from '../../web/src/keyboard/ResearchWorkflow';
import { executePangenomeRequest } from '../../web/src/workers/PangenomeSession';
import { COMMAND_LIMITS, parseCommandTape, parseCommandPlan, serializeCommandTape, serializeCommandPlan, type CommandTape, type CommandPlan, type CommandValue } from '../../core/src/command-session';
import { importLocalGenomes, type LocalGenome, type GenomeImportResult } from '../../core/src/genome-import';
import { createExactRepeatRecord } from '../../core/src/analysis/exact-repeat-pairs';
import { createGCSkewRecord } from '../../core/src/analysis/gc-skew';
import { analysisJson, parseAnalysisRecord, type AnalysisRecord } from '../../core/src/analysis-result';
import { WorkflowResultCollector, parseWorkflowResults } from '../../core/src/workflow-results';
import { rebindResearchPlanInputs, type ResearchPlanSourceBinding, type ResearchPlanSourceRebinding,
  type ResearchPlanSourceRebindingOptions } from '../../core/src/research-plan-inputs';

const IDS = { view: ActionIds.NavGoto, repeats: ActionIds.OverlayRepeats,
  codons: ActionIds.OverlayCodonAdaptation, pangenome: ActionIds.OverlayPangenomeGraph, phylogeny: ActionIds.OverlayPhylodynamics, gcSkew: ActionIds.OverlayGCSkew,
  dotPlot: ActionIds.OverlayDotPlot, comparison: ActionIds.OverlayComparison, digest: ActionIds.OverlayGel, mosaic: ActionIds.OverlayMosaicRadar,
  spacers: ActionIds.OverlayCRISPR, rna: ActionIds.OverlayRNAStructure, synteny: ActionIds.OverlaySynteny, nonB: ActionIds.OverlayNonBDNA,
  experiment: ActionIds.ResearchReplayExperiment, signaturePca: ActionIds.OverlayGenomicSignaturePCA };
const SUPPORTED: readonly string[] = [IDS.view, IDS.codons, IDS.pangenome, IDS.phylogeny, IDS.gcSkew, IDS.dotPlot, IDS.comparison, IDS.digest, IDS.mosaic, IDS.spacers, IDS.rna, IDS.synteny, IDS.nonB, IDS.experiment, IDS.signaturePca];
const REPEAT_LIMIT = 'Legacy repeat recordings bind a browser transport and kernel implementation. Replay this tape in the browser; terminal execution will not relabel a different backend as verified.';
export interface ReplayProgress { phase: 'inputs' | 'commands'; completed: number; total: number; actionId: string | null }
export interface ReplayStep {
  execution: number; iteration: number; step: number; actionId: string;
  analysis: { method: AnalysisRecord['method']; cacheKey: string; resultId: string } | null;
  view: ResearchView | null;
}
export interface ResearchTapeInspection {
  format: 'phage-explorer-workflow-inspection'; version: 1; name: string; tapeSha256: string;
  canReplay: boolean; steps: Array<{ step: number; actionId: string; supported: boolean; reason: string | null }>;
  genomes: Array<{ contentId: string; accession: string; bases: number; mappedFeatures: number }>;
}
export interface ResearchReplayResult {
  report: {
    format: 'phage-explorer-workflow-replay'; version: 1; name: string; tapeSha256: string;
    verified: true; headless: true; repetitions: number; completed: number; steps: ReplayStep[];
    finalView: ResearchView | null; lastAnalysisExecution: number | null;
    interpretation: string;
  };
  /** Last verified ANALYSIS, even when later navigation clears the visible result.
   * Its actual execution index is recorded; never relabel it as the final view.
   */
  lastAnalysis: AnalysisRecord | null;
  /** Present only for explicitly requested complete-run capture. */
  allResultsJson?: string;
}
export interface ResearchReplayOptions { repetitions?: number; signal?: AbortSignal; onProgress?: (progress: ReplayProgress) => void; captureResults?: boolean }
export interface ResearchRecordingResult {
  report: {
    format: 'phage-explorer-workflow-recording'; version: 1; headless: true;
    name: string; planSha256: string; tapeSha256: string; completed: number;
    steps: ReplayStep[]; finalView: ResearchView | null; lastAnalysisExecution: number | null;
    interpretation: string;
  };
  tapeJson: string;
  allResultsJson?: string;
}

function abort(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('Research replay cancelled.', 'AbortError');
}
function bundleOf(tape: CommandTape): string | null {
  const context = tape.context;
  if (!context || typeof context !== 'object' || Array.isArray(context) || Object.keys(context).length !== 1
    || context.bundle !== null && typeof context.bundle !== 'string') {
    throw new Error('Research replay requires exactly the original embedded genome bundle or explicit null.');
  }
  return context.bundle;
}
async function checksum(content: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}
function stepsOf(tape: CommandTape): ResearchTapeInspection['steps'] {
  return tape.commands.map((command, i) => {
    const p = command.parameters;
    const exact = command.actionId === IDS.repeats && p !== null && typeof p === 'object' && !Array.isArray(p) && p.method === 'exact-pairs';
    const supported = SUPPORTED.includes(command.actionId) || exact;
    return { step: i + 1, actionId: command.actionId, supported,
      reason: supported ? null : command.actionId === IDS.repeats ? REPEAT_LIMIT : 'No terminal adapter exists for this action.' };
  });
}
function host(bundle: string | null) {
  let genomes: LocalGenome[] = [], view: ResearchView | null = null;
  let parsed: Promise<GenomeImportResult> | null = null;
  const parse = async (content: string | null, signal: AbortSignal): Promise<GenomeImportResult> => {
    abort(signal);
    if (content !== bundle) throw new Error('The replay input bundle changed.');
    if (content === null) return { genomes: [] };
    // One parse per invocation; the adapter and host receive independent copies.
    parsed ??= importLocalGenomes({ name: 'workflow-genomes.json', text: content });
    const result = await parsed; abort(signal); return structuredClone(result);
  };
  const workflow = new ResearchWorkflow(IDS, {
    genomes: () => genomes, bundle: () => {
      if (bundle === null) throw new Error('This experiment-only workflow has no genome bundle.');
      return bundle;
    }, parseBundle: parse, currentView: () => view,
    applyView: async (next, signal) => { abort(signal); view = structuredClone(next); },
    repeats: async () => { throw new Error(REPEAT_LIMIT); },
    experiment: async (recordJson, signal) => {
      abort(signal);
      const { replayAnalysisRecord } = await import('../../core/src/analysis-replay');
      abort(signal);
      const result = await replayAnalysisRecord(recordJson, 'none');
      abort(signal); return result.record;
    },
    nonB: async (request, signal) => {
      abort(signal);
      const { executeNonBDNARequest } = await import('../../core/src/analysis/non-b-dna');
      abort(signal);
      const result = await executeNonBDNARequest(request, signal);
      abort(signal); return result.record;
    },
    rna: async (request, signal) => {
      abort(signal);
      const { executeRNAStructureRequest } = await import('../../core/src/analysis/rna-structure-experiment');
      abort(signal);
      return (await executeRNAStructureRequest(request, signal)).record;
    },
    dotPlot: async (genome, comparison, options, signal) => {
      abort(signal);
      // Share the numerical producer, not a browser worker's global message handler.
      const { createDotPlotExperiment, createPairwiseDotPlotExperiment } = await import('../../core/src/analysis/dot-plot');
      abort(signal);
      const input = (item: LocalGenome) => ({ sequence: item.sequence, accession: item.phage.accession, source: 'local' as const });
      const result = comparison === null ? await createDotPlotExperiment(input(genome), options)
        : await createPairwiseDotPlotExperiment(input(genome), input(comparison), options);
      abort(signal); return result.record;
    },
    comparison: async (genomeA, genomeB, options, signal) => {
      abort(signal);
      const { createGenomeComparisonExperiment } = await import('../../comparison/src/comparison-experiment');
      abort(signal);
      const { record } = await createGenomeComparisonExperiment(genomeA, genomeB, options);
      abort(signal); return record;
    },
    synteny: async (input, signal) => {
      abort(signal);
      const { analyzeSyntenyExperiment } = await import('../../comparison/src/synteny-experiment');
      abort(signal);
      const { record } = await analyzeSyntenyExperiment(input);
      abort(signal); return record;
    },
    digest: async (genome, options, signal) => {
      abort(signal);
      const { createRestrictionDigestRecord } = await import('../../core/src/analysis/restriction-digest');
      abort(signal);
      const record = await createRestrictionDigestRecord(genome.sequence, options, { accession: genome.phage.accession, source: 'local' });
      abort(signal); return record;
    },
    gcSkew: async (genome, options, signal) => {
      abort(signal);
      const record = await createGCSkewRecord(genome.sequence, options, { accession: genome.phage.accession, source: 'local' });
      abort(signal); return record;
    },
    exactRepeats: async (genome, options, signal) => {
      abort(signal);
      const record = await createExactRepeatRecord(genome.sequence, options, { accession: genome.phage.accession, source: 'local' });
      abort(signal); return record;
    },
    codons: async (genome, geneId, signal) => {
      abort(signal);
      // Identical selection contract to research-workflow.worker.ts; the core
      // producer is shared. This command retains its illustrative host model.
      const { analyzePhageHostCodonAdaptation, createCodonAdaptationRecord } = await import('../../core/src/analysis/codon-pair-adaptation');
      abort(signal);
      const phage = structuredClone(genome.phage);
      phage.genes = phage.genes.filter(gene => gene.type === 'CDS' && (geneId === null || gene.id === geneId));
      if (!phage.genes.length) throw new Error('No supported CDS annotations are available for this command.');
      phage.codonUsage = null;
      const analysis = analyzePhageHostCodonAdaptation(phage, { genomeSequence: genome.sequence });
      const record = await createCodonAdaptationRecord(phage, genome.sequence, analysis);
      abort(signal); return record;
    },
    referenceCodons: async (genome, referenceText, options, signal) => {
      abort(signal);
      const { createReferenceCodonExperiment, referenceGenomeFromPhage } = await import('../../core/src/analysis/codon-reference');
      abort(signal);
      const result = await createReferenceCodonExperiment(referenceGenomeFromPhage(genome.phage), genome.sequence, referenceText, options);
      abort(signal); return result.record;
    },
    signaturePca: async (sources, options, signal) => {
      abort(signal);
      const { createGenomicSignatureExperiment } = await import('../../core/src/analysis/genomic-signature-experiment');
      abort(signal);
      return (await createGenomicSignatureExperiment(sources, options, signal)).record;
    },
    pangenome: async (request, signal) => {
      abort(signal);
      const result = await executePangenomeRequest(request);
      abort(signal);
      if (!result.record) throw new Error('Pangenome computation returned no evidence.');
      return result.record;
    },
    phylogeny: async (source, options, signal) => {
      abort(signal);
      const { createPangenomePhylogenyExperiment } = await import('../../core/src/analysis/aligned-phylogeny');
      abort(signal);
      return (await createPangenomePhylogenyExperiment(source, options, signal)).record;
    },
    mosaic: async (dataset, options, signal) => {
      abort(signal);
      const { createMosaicExperiment } = await import('../../core/src/analysis/recombination-radar');
      abort(signal);
      return (await createMosaicExperiment(dataset, options, signal)).record;
    },
    spacers: async (genome, library, options, signal) => {
      abort(signal);
      const { searchSpacerReferences, createSpacerRecord } = await import('../../core/src/analysis/spacer-reference');
      abort(signal);
      const result = searchSpacerReferences(genome, library, options);
      abort(signal);
      const record = await createSpacerRecord(genome, library, result);
      abort(signal); return record;
    },
  });
  return { workflow, parse, view: () => view,
    install(result: GenomeImportResult) {
      genomes = structuredClone(result.genomes);
      view = result.view ? { ...result.view, geneId: null } : null;
    } };
}

/** Inspect bounded inputs and action support, without computing any analysis. */
export async function inspectResearchTape(content: string, signal = new AbortController().signal): Promise<ResearchTapeInspection> {
  abort(signal);
  const tape = parseCommandTape(content), bundle = bundleOf(tape), steps = stepsOf(tape);
  // Known adapters still validate the whole tape's parameter shapes. Unknown
  // actions are reported, not interpreted or executed during inspection.
  if (steps.every(step => step.supported || step.actionId === IDS.repeats)) host(bundle).workflow.load(content);
  const parsed = bundle === null ? { genomes: [] } : await importLocalGenomes({ name: 'workflow-genomes.json', text: bundle });
  abort(signal);
  const tapeSha256 = await checksum(content); abort(signal);
  return { format: 'phage-explorer-workflow-inspection', version: 1, name: tape.name, tapeSha256,
    canReplay: steps.length > 0 && steps.every(step => step.supported), steps,
    genomes: parsed.genomes.map(genome => ({ contentId: genome.phage.localGenome!.contentId,
      accession: genome.phage.accession, bases: genome.sequence.length, mappedFeatures: genome.phage.genes.length })) };
}

/** Validate a proposed plan through the same canonical adapters before any
 * computation. Empty plans are valid drafts, never executable recordings.
 */
export function validateResearchPlan(content: string): CommandPlan {
  const plan = parseCommandPlan(content);
  const tape: CommandTape = { ...plan, format: 'phage-explorer-commands',
    commands: plan.commands.map(command => ({ ...command, expected: null })) };
  const bundle = bundleOf(tape);
  const unsupported = stepsOf(tape).find(step => !step.supported);
  if (unsupported) throw new Error(`Step ${unsupported.step} (${unsupported.actionId}): ${unsupported.reason}`);
  host(bundle).workflow.load(serializeCommandTape(tape));
  return plan;
}

/** Explicit source reuse produces a new draft, never another expected result.
 * Reuse the canonical adapters and source validators on both sides of every
 * transformation. No analysis, annotation inference or accession matching runs.
 */
export async function rebindResearchPlan(content: string, name: string, bindings: readonly ResearchPlanSourceBinding[],
  options: ResearchPlanSourceRebindingOptions = {}): Promise<ResearchPlanSourceRebinding> {
  validateResearchPlan(content);
  const result = await rebindResearchPlanInputs(content, name, bindings, async (command, replace, genomes, signal) => {
    const referenced = researchCommandSources(IDS, command, genomes);
    const replacements = new Map(referenced.map(id => [id, replace(id)]));
    const changed = (id: string) => replacements.get(id) !== id;
    if (command.actionId === IDS.experiment) {
      await parseAnalysisRecord((command.parameters as { recordJson: string }).recordJson.replace(/^\uFEFF/, ''));
      abort(signal); return command;
    }
    if (!referenced.some(changed)) return command;
    const parameters = command.parameters as Record<string, CommandValue>;
    const map = (id: string): string => replacements.get(id) ?? id;
    const graph = (old: ResearchPangenomeParameters): ResearchPangenomeParameters => {
      if (old.annotation && changed(old.annotation.contentId) && old.annotation.geneIds !== null) {
        throw new Error('Selected pangenome CDS IDs belong to the original annotation. Choose all CDS or explicitly edit the new annotation/CDS selection before source reuse.');
      }
      return { ...old, contentIds: old.contentIds.map(map).sort(),
        options: { ...old.options, referenceId: 'local-' + map(old.options.referenceId.slice('local-'.length)) },
        annotation: old.annotation ? { ...old.annotation, contentId: map(old.annotation.contentId) } : null };
    };
    let updated: CommandValue;
    if (command.actionId === IDS.signaturePca) {
      updated = { ...parameters, contentIds: (parameters.contentIds as string[]).map(map).sort() };
    } else if (command.actionId === IDS.pangenome) {
      updated = analysisJson(graph(command.parameters as unknown as ResearchPangenomeParameters));
    } else if (command.actionId === IDS.phylogeny) {
      updated = { ...parameters, pangenome: analysisJson(graph(parameters.pangenome as unknown as ResearchPangenomeParameters)) };
    } else if (command.actionId === IDS.mosaic) {
      updated = { ...parameters, queryContentId: map(parameters.queryContentId as string),
        referenceContentIds: (parameters.referenceContentIds as string[]).map(map).sort() };
    } else {
      const sourceChanged = changed(parameters.contentId as string);
      if (sourceChanged && command.actionId === IDS.view
        && (parameters.geneId !== null || parameters.scrollPosition !== 0 || parameters.viewMode !== 'dna' || parameters.readingFrame !== 0)) {
        throw new Error('This saved view contains a source-specific feature, position or reading frame. Use an unselected DNA view at position 0/frame 0, or explicitly edit the replacement view first.');
      }
      if (sourceChanged && command.actionId === IDS.rna) {
        throw new Error('RNA intervals and CDS coordinates belong to their original genome. Explicitly edit the RNA source, interval and CDS selection before reusing other steps.');
      }
      if (sourceChanged && command.actionId === IDS.codons
        && (parameters.method === 'reference-cai' ? parameters.geneIds !== null : parameters.geneId !== null)) {
        throw new Error('Selected CDS IDs belong to the original annotation. Choose all CDS or explicitly edit the target CDS selection before source reuse.');
      }
      updated = { ...parameters, contentId: map(parameters.contentId as string) };
      if (command.actionId === IDS.dotPlot || command.actionId === IDS.comparison || command.actionId === IDS.synteny) {
        updated.comparisonContentId = parameters.comparisonContentId === null ? null : map(parameters.comparisonContentId as string);
      }
    }
    const next = { actionId: command.actionId, parameters: updated };
    // This also rejects repeated cohort members, conflicting topology, short
    // axes and reference/annotation disagreement before a draft is returned.
    researchCommandSources(IDS, next, genomes);
    abort(signal); return next;
  }, options);
  validateResearchPlan(serializeCommandPlan(result.plan));
  return result;
}

/** Author an ordinary portable tape through the SAME adapters used by replay.
 * The isolated host never publishes a partial tape on error or cancellation.
 * This records fresh results; it does not claim independent replay verification.
 */
export async function recordResearchPlan(content: string,
  options: Omit<ResearchReplayOptions, 'repetitions'> = {}): Promise<ResearchRecordingResult> {
  const signal = options.signal ?? new AbortController().signal;
  abort(signal);
  const plan = validateResearchPlan(content);
  const validationTape: CommandTape = { ...plan, format: 'phage-explorer-commands',
    commands: plan.commands.map(command => ({ ...command, expected: null })) };
  const bundle = bundleOf(validationTape);
  if (!plan.commands.length) throw new Error('There are no planned commands to record.');
  const environment = host(bundle), workflow = environment.workflow;
  const total = plan.commands.length, steps: ReplayStep[] = [];
  const collector = options.captureResults ? new WorkflowResultCollector() : null;
  let lastAnalysisExecution: number | null = null;
  const progress = (phase: ReplayProgress['phase'], actionId: string | null) => {
    options.onProgress?.({ phase, completed: steps.length, total, actionId }); abort(signal);
  };
  const cancel = () => workflow.commands.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    abort(signal); progress('inputs', null);
    environment.install(await environment.parse(bundle, signal));
    const planSha256 = await checksum(content); abort(signal);
    workflow.start(plan.name);
    progress('commands', null);
    for (const command of plan.commands) {
      abort(signal);
      try { await workflow.commands.dispatch(command.actionId, command.parameters); }
      catch (cause) {
        if (signal.aborted) throw new DOMException('Research recording cancelled.', 'AbortError');
        throw new Error(`Step ${steps.length + 1} (${command.actionId}): ${cause instanceof Error ? cause.message : String(cause)}`);
      }
      abort(signal);
      const result = workflow.getSnapshot().result, execution = steps.length + 1;
      if (result) { lastAnalysisExecution = execution; collector?.add(result); }
      steps.push({ execution, iteration: 1, step: execution, actionId: command.actionId,
        view: structuredClone(environment.view()),
        analysis: result ? { method: { ...result.method }, cacheKey: result.cacheKey, resultId: result.resultId } : null });
      progress('commands', command.actionId);
    }
    workflow.commands.stop();
    const tapeJson = workflow.commands.export(), tapeSha256 = await checksum(tapeJson);
    const allResultsJson = collector ? await collector.finish(tapeJson, 1, signal) : undefined;
    abort(signal);
    return { tapeJson, ...(allResultsJson === undefined ? {} : { allResultsJson }), report: { format: 'phage-explorer-workflow-recording', version: 1, headless: true,
      name: plan.name, planSha256, tapeSha256, completed: steps.length, steps,
      finalView: structuredClone(environment.view()), lastAnalysisExecution,
      interpretation: 'Fresh computation recorded through canonical adapters. This is a new baseline, not replay verification or biological validation. Replay the tape to verify its recorded outputs.' } };
  } finally {
    signal.removeEventListener('abort', cancel); workflow.commands.cancel();
  }
}

/** Compute every recorded output and verify it BEFORE the existing adapter applies
 * that step. A thrown error returns no report or publishable final analysis.
 * For interruptible CPU work, call this inside the terminal replay worker.
 */
export async function replayResearchTape(content: string, options: ResearchReplayOptions = {}): Promise<ResearchReplayResult> {
  const signal = options.signal ?? new AbortController().signal;
  abort(signal);
  const tape = parseCommandTape(content), bundle = bundleOf(tape), repetitions = options.repetitions ?? 1;
  const unsupported = stepsOf(tape).find(step => !step.supported);
  if (unsupported) throw new Error(`Step ${unsupported.step} (${unsupported.actionId}): ${unsupported.reason}`);
  if (!tape.commands.length) throw new Error('There are no recorded commands to replay.');
  if (!Number.isSafeInteger(repetitions) || repetitions < 1 || repetitions > COMMAND_LIMITS.repetitions || tape.commands.length * repetitions > COMMAND_LIMITS.executions) {
    throw new Error('Replay allows 1–10 repetitions and at most 256 executions.');
  }
  const environment = host(bundle), workflow = environment.workflow;
  workflow.load(content); // All command parameters checked before parsing/computation.
  const total = tape.commands.length * repetitions;
  const collector = options.captureResults ? new WorkflowResultCollector() : null;
  const progress = (phase: ReplayProgress['phase'], completed: number, actionId: string | null) => {
    options.onProgress?.({ phase, completed, total, actionId }); abort(signal);
  };
  const cancel = () => workflow.commands.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  let unsubscribe = () => {};
  try {
    progress('inputs', 0, null);
    environment.install(await environment.parse(bundle, signal));
    const tapeSha256 = await checksum(content); abort(signal);
    const steps: ReplayStep[] = [];
    let lastAnalysis: AnalysisRecord | null = null, lastAnalysisExecution: number | null = null;
    unsubscribe = workflow.commands.subscribe(() => {
      const completed = workflow.commands.getSnapshot().completed;
      if (completed <= steps.length) return;
      const index = (completed - 1) % tape.commands.length;
      const result = workflow.getSnapshot().result;
      if (result) { lastAnalysis = result; lastAnalysisExecution = completed; collector?.add(result); }
      steps.push({ execution: completed, iteration: Math.floor((completed - 1) / tape.commands.length) + 1,
        step: index + 1, actionId: tape.commands[index].actionId,
        view: structuredClone(environment.view()),
        analysis: result ? { method: { ...result.method }, cacheKey: result.cacheKey, resultId: result.resultId } : null });
      progress('commands', completed, tape.commands[index].actionId);
    });
    progress('commands', 0, null);
    await workflow.commands.replay(repetitions);
    const allResultsJson = collector ? await collector.finish(content, repetitions, signal) : undefined;
    abort(signal);
    return { report: { format: 'phage-explorer-workflow-replay', version: 1, name: tape.name, tapeSha256,
      verified: true, headless: true, repetitions, completed: steps.length, steps,
      finalView: structuredClone(environment.view()), lastAnalysisExecution,
      interpretation: 'Fresh recorded-output verification with headless view state, not a rendered TUI or biological validation. The legacy single-genome codon action remains illustrative.' },
      lastAnalysis, ...(allResultsJson === undefined ? {} : { allResultsJson }) };
  } catch (cause) {
    if (signal.aborted) throw new DOMException('Research replay cancelled.', 'AbortError');
    throw new Error(workflow.commands.getSnapshot().error ?? (cause instanceof Error ? cause.message : 'Research replay failed.'));
  } finally {
    unsubscribe(); signal.removeEventListener('abort', cancel); workflow.commands.cancel();
  }
}

/** Recompute the entire archived tape, not just its last method or stored hashes.
 * Unknown actions, changed evidence and cancellation return no partial archive.
 */
export async function replayResearchResults(content: string, options: Omit<ResearchReplayOptions, 'repetitions' | 'captureResults'> = {}) {
  const saved = await parseWorkflowResults(content, options.signal);
  const result = await replayResearchTape(saved.tapeJson, { ...options, repetitions: saved.repetitions, captureResults: true });
  const fresh = await parseWorkflowResults(result.allResultsJson!, options.signal);
  if (JSON.stringify(saved) !== JSON.stringify(fresh)) throw new Error('Recomputed workflow results differ from the saved archive.');
  return { report: result.report, archiveJson: result.allResultsJson! };
}
