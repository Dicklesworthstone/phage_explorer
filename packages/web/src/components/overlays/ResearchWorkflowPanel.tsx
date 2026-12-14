import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { usePhageStore } from '@phage-explorer/state';
import { analysisJson, exportLocalGenomeBundle, isAnnotatedGenomeSource, serializeAnalysisRecord, type AnalysisRecord, type GenomeImportResult } from '@phage-explorer/core';
import { useLocalGenomes } from '../../db/local-genomes';
import { ActionIds, ActionRegistry } from '../../keyboard/actionRegistry';
import { ResearchWorkflow, researchPangenomeParameters, researchPhylogenyParameters, researchReferenceCodonParameters, validateResearchDotPlot,
  researchMosaicParameters, researchMosaicDataset, researchSpacerParameters, researchSpacerGenome,
  researchRNAParameters, researchRNARequest, researchRNASource, researchNonBParameters, researchNonBRequest,
  researchComparisonParameters, researchSyntenyParameters, researchSyntenyInput,
  researchGenomicSignatureParameters, researchGenomicSignatureSources,
  readWorkflowResultsFile, type ResearchView } from '../../keyboard/ResearchWorkflow';
import { workflowResultIndex, type WorkflowResults } from '../../../../core/src/workflow-results';
import { COMMAND_LIMITS, parseCommandTape, serializeCommandPlan } from '../../../../core/src/command-session';
import { CODON_REFERENCE_METHOD, inspectCodonReferenceInput, referenceCodonMethod,
  type ReferenceCodonAnalysis, type ZeroCountReplacement } from '../../../../core/src/analysis/codon-reference';
import { EXACT_REPEAT_METHOD, CIRCULAR_EXACT_REPEAT_METHOD, resolveExactRepeatOptions, validateExactRepeatSourceTopology, exactRepeatArmSegments, exportExactRepeatPairsTsv, type ExactRepeatScan } from '../../../../core/src/analysis/exact-repeat-pairs';
import { GC_SKEW_METHOD, resolveGCSkewOptions, exportGCSkewTsv, type GCSkewWindow } from '../../../../core/src/analysis/gc-skew';
import { GENOMIC_SIGNATURE_METHOD, GENOMIC_SIGNATURE_LIMITS, type GenomicSignatureOptions,
  type ResolvedGenomicSignatureSource } from '../../../../core/src/analysis/genomic-signature-experiment';
import type { PCAResult, SignatureNeighborhood } from '../../../../core/src/analysis/pca';
import { RNA_PAIRING_METHOD, type RNAStructureAnalysis } from '../../../../core/src/analysis/rna-structure';
import { DEFAULT_NON_B_DNA_OPTIONS, NON_B_DNA_METHOD, exportNonBDNATsv,
  type NonBDNAOptions, type NonBDNARequest, type NonBDNAAnalysis } from '../../../../core/src/analysis/non-b-dna';
import { parseRNAInterval, mapRNAInterval, exportRNAStructureTsv, type RNAIntervalSource } from '../../../../core/src/analysis/rna-structure-experiment';
import { exportDotPlotExperimentTsv, exportPairwiseDotPlotExperimentTsv } from '../../../../core/src/analysis/dot-plot';
import { resolveRestrictionDigestOptions, exportRestrictionDigestTsv, type RestrictionDigestFragment } from '../../../../core/src/analysis/restriction-digest';
import { MOSAIC_METHOD, mosaicResultFromRecord, validateMosaicDataset, exportMosaicTsv } from '../../../../core/src/analysis/recombination-radar';
import { SPACER_METHOD, SPACER_LIMITS, parseSpacerLibrary, validateSpacerLibrary, validateSpacerGenome,
  type SpacerGenome, type SpacerLibrary, type ReferenceSpacerHit, type SpacerSearchResult } from '../../../../core/src/analysis/spacer-reference';
import { RESTRICTION_ENZYMES } from '../../../../core/src/data/restriction-enzymes';
import { parseCdsGeneIds } from '../../../../core/src/analysis/cds-consequences';
import { ALIGNMENT_GRAPH_LIMITS, type AlignmentGraphOptions } from '../../../../core/src/analysis/alignment-pangenome';
import { PANGENOME_PHYLOGENY_METHOD, MASKED_PANGENOME_PHYLOGENY_METHOD, BLOCK_PANGENOME_PHYLOGENY_METHOD, PHYLOGENY_LIMITS, parsePhylogenyExcludedRegions, type PhylogenyOptions, type AlignedPhylogenyResult,
  type PangenomePhylogenyOrigin, type PangenomePhylogenySource } from '../../../../core/src/analysis/aligned-phylogeny';
import { runPangenomeWorker } from '../../workers/PangenomeSession';
import { interruptsResearchNavigation, type ResearchNavigationTarget } from '../../keyboard/ResearchNavigation';
import { getOrchestrator } from '../../workers/ComputeOrchestrator';
import type { ResearchPlanEdit, ResearchWorkerRequest, ResearchWorkerResult } from '../../workers/research-workflow.worker';
import { downloadString } from '../../utils/export';
import { readLocalTextFile } from '../../utils/fileSystem';
import { AnalysisRecordDetails } from './primitives/OverlayProvenance';
import { SavedResearchPanel } from './SavedResearchPanel';
import { ResearchExperimentPanel } from './ResearchExperimentPanel';
import { GENOME_COMPARISON_METHOD, GENOME_COMPARISON_LIMITS, DEFAULT_GENOME_COMPARISON_OPTIONS, type ComparisonGenomeInput } from '../../../../comparison/src/comparison-experiment';
import type { GenomeComparisonResult } from '../../../../comparison/src/types';
import { SYNTENY_EXPERIMENT_METHOD, exportSyntenyTsv, type SyntenyExperiment } from '../../../../comparison/src/synteny-experiment';

const NON_B_SETTINGS: Array<{ key: keyof NonBDNAOptions; label: string; min: number; max: number; step: number | 'any' }> = [
  { key: 'g4Window', label: 'G4 window (bp)', min: 1, max: 1000, step: 1 },
  { key: 'g4Threshold', label: 'G4 minimum score (greater than 0 through 4)', min: 0, max: 4, step: 'any' },
  { key: 'zdnaWindow', label: 'Z-DNA window (bp)', min: 2, max: 1000, step: 1 },
  { key: 'zdnaThreshold', label: 'Z-DNA minimum score (greater than 0 through 1)', min: 0, max: 1, step: 'any' },
  { key: 'cruciformMinStem', label: 'Inverted-repeat minimum stem (bp)', min: 2, max: 32, step: 1 },
  { key: 'cruciformMaxStem', label: 'Inverted-repeat maximum stem (bp)', min: 2, max: 32, step: 1 },
  { key: 'cruciformMaxLoop', label: 'Inverted-repeat maximum loop (bp)', min: 0, max: 20, step: 1 },
  { key: 'cruciformMaxMismatches', label: 'Inverted-repeat maximum mismatches', min: 0, max: 3, step: 1 },
  { key: 'cruciformThreshold', label: 'Inverted-repeat minimum score (0–100)', min: 0, max: 100, step: 'any' },
];

const SPACER_STATUS: Record<SpacerSearchResult['status'], string> = {
  'no-spacer-data': 'No spacer records for this host scope. Nothing was searched.',
  'unsupported-references': 'The supplied records do not support this DNA comparison. Inspect the exclusions.',
  'no-usable-windows': 'No complete unambiguous genome windows were available for the supported spacers.',
  'no-sequence-match': 'No sequence matches within the submitted mismatch allowance and searchable coverage.',
  'sequence-matches': 'Sequence matches found. Supplied PAM and seed rules do not establish immunity.',
};

interface ReviewedResearchPlan {
  content: string;
  review: Extract<ResearchWorkerResult, { type: 'plan-reviewed' }>;
}

/** Loaded records have generic field validation, not producer-specific numerical
 * validation. Inspect their captured JSON without invoking trusted result renderers. */
function LoadedWorkflowAnalysis({ record, disabled, onExport }: {
  record: AnalysisRecord; disabled: boolean; onExport: () => void;
}): React.ReactElement {
  const [fieldId, setFieldId] = useState('');
  const selected = fieldId || Object.keys(record.fields)[0] || '';
  const field = record.fields[selected];
  const preview = useMemo(() => {
    const text = field ? JSON.stringify(field.value, null, 2) : '';
    return { text: text.slice(0, 20_000), truncated: text.length > 20_000 };
  }, [field]);
  return <div data-testid="workflow-loaded-analysis" data-result-id={record.resultId} style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
    <h5>Loaded analysis: {record.method.id} · version {record.method.version}</h5>
    <p>Integrity checked; numerical results not recomputed. Field kinds and limitations below are claims stored in the original record.</p>
    <p>Result identity: <code>{record.resultId}</code></p>
    <AnalysisRecordDetails record={record} />
    {field ? <>
      <label>Inspect loaded analysis field <select value={selected} disabled={disabled} onChange={event => setFieldId(event.target.value)}>
        {Object.entries(record.fields).map(([id, value]) => <option key={id} value={id}>{id}: {value.label} · {value.kind}</option>)}
      </select></label>
      <p>{field.label} · {field.kind}{field.units && ` · ${field.units}`}. Coverage: {field.coverage.available}/{field.coverage.total} {field.coverage.unit}.</p>
      <pre data-testid="workflow-loaded-field" style={{ whiteSpace: 'pre-wrap', maxHeight: '24rem', overflow: 'auto' }}>{preview.text}</pre>
      {preview.truncated && <p>Showing the first 20,000 characters of this field. Export the original analysis JSON for the complete value.</p>}
    </> : <p>This analysis has no captured result fields.</p>}
    <button type="button" disabled={disabled} onClick={onExport}>Export loaded execution analysis JSON</button>
  </div>;
}

export function runResearchWorker(request: ResearchWorkerRequest, signal: AbortSignal): Promise<ResearchWorkerResult> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new DOMException('Cancelled', 'AbortError')); return; }
    const worker = new Worker(new URL('../../workers/research-workflow.worker.ts', import.meta.url), { type: 'module' });
    let done = false;
    const finish = (result?: ResearchWorkerResult, error?: Error) => {
      if (done) return; done = true;
      signal.removeEventListener('abort', cancel);
      worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null;
      worker.terminate();
      if (error) reject(error); else resolve(result!);
    };
    const cancel = () => finish(undefined, new DOMException('Cancelled', 'AbortError'));
    signal.addEventListener('abort', cancel, { once: true });
    worker.onmessage = event => {
      if (event.data?.type === 'result') finish(event.data.result);
      else if (event.data?.type === 'error') finish(undefined, new Error(event.data.message));
      else finish(undefined, new Error('Unexpected research worker response.'));
    };
    worker.onerror = event => { event.preventDefault(); finish(undefined, new Error('Research worker failed.')); };
    worker.onmessageerror = () => finish(undefined, new Error('Research worker response could not be read.'));
    try { if (signal.aborted) cancel(); else worker.postMessage(request); } catch (cause) { finish(undefined, cause instanceof Error ? cause : new Error(String(cause))); }
  });
}
function currentView(): ResearchView | null {
  const state = usePhageStore.getState(), contentId = state.currentPhage?.localGenome?.contentId;
  return contentId ? { contentId, viewMode: state.viewMode, readingFrame: state.readingFrame, scrollPosition: state.scrollPosition, geneId: state.selectedGeneId } : null;
}
export function createBrowserResearchWorkflow(selectPhage: (index: number) => Promise<void>): { workflow: ResearchWorkflow; activate: () => void; dispose: () => void } {
  let navigating = false;
  let navigationOwner: ResearchNavigationTarget | null = null;
  let unsubscribe: (() => void) | null = null;
  const workflow = new ResearchWorkflow({ view: ActionIds.NavGoto, repeats: ActionIds.OverlayRepeats, codons: ActionIds.OverlayCodonAdaptation,
    pangenome: ActionIds.OverlayPangenomeGraph, phylogeny: ActionIds.OverlayPhylodynamics, gcSkew: ActionIds.OverlayGCSkew,
    dotPlot: ActionIds.OverlayDotPlot, comparison: ActionIds.OverlayComparison, digest: ActionIds.OverlayGel, mosaic: ActionIds.OverlayMosaicRadar,
    spacers: ActionIds.OverlayCRISPR, rna: ActionIds.OverlayRNAStructure, synteny: ActionIds.OverlaySynteny, nonB: ActionIds.OverlayNonBDNA,
    signaturePca: ActionIds.OverlayGenomicSignaturePCA, experiment: ActionIds.ResearchReplayExperiment }, {
    genomes: () => useLocalGenomes.getState().genomes,
    bundle: () => exportLocalGenomeBundle(useLocalGenomes.getState().genomes),
    parseBundle: async (content, signal) => {
      const response = await runResearchWorker({ type: 'parse', input: { name: 'workflow-genomes.json', text: content } }, signal);
      if (response.type !== 'parsed') throw new Error('Expected parsed workflow genomes.');
      return response.result;
    },
    currentView,
    applyView: async (view, signal) => {
      if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      if (useLocalGenomes.getState().requestedId !== null) throw new Error('Wait for the imported genome selection to finish, then replay.');
      const genome = useLocalGenomes.getState().genomes.find(g => g.phage.localGenome?.contentId === view.contentId);
      const index = usePhageStore.getState().phages.findIndex(p => p.id === genome?.phage.id);
      if (!genome || index < 0) throw new Error('Add the workflow genomes to the explorer before replay.');
      // Keep the target through the asynchronous loader's gene/scroll resets,
      // without suppressing navigation toward a different target or user view.
      const owner: ResearchNavigationTarget = { index, view, signal };
      navigationOwner = owner;
      try {
        let selection: Promise<void>;
        navigating = true;
        try { selection = selectPhage(index); } finally { navigating = false; }
        await selection;
        // Let the loaded genome's queued selection-reset effects run before
        // applying the requested CDS/view. The exact view is checked afterward.
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
        const state = usePhageStore.getState();
        if (state.isLoadingPhage || state.currentPhageIndex !== index || state.currentPhage?.localGenome?.contentId !== view.contentId) {
          throw new Error('Genome selection changed or failed before the saved view could be applied.');
        }
        navigating = true;
        try {
          state.setViewMode(view.viewMode); state.setReadingFrame(view.readingFrame); state.setSelectedGeneId(view.geneId); state.setScrollPosition(view.scrollPosition);
        } finally { navigating = false; }
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      } finally {
        if (navigationOwner === owner) navigationOwner = null;
      }
    },
    repeats: async (genome, options, signal) => {
      const result = await getOrchestrator().runAnalysisWithSharedBuffer(genome.phage.id, genome.sequence, 'repeats', options,
        { accession: genome.phage.accession, source: 'local' }, signal);
      if (result.type !== 'repeats' || !result.evidenceRecord) throw new Error('Repeat evidence is unavailable.');
      return result.evidenceRecord;
    },
    exactRepeats: async (genome, options, signal) => {
      const response = await runResearchWorker({ type: 'exact-repeats', genome, options }, signal);
      if (response.type !== 'analysis') throw new Error('Expected exact repeat evidence.');
      return response.record;
    },
    gcSkew: async (genome, options, signal) => {
      const response = await runResearchWorker({ type: 'gc-skew', genome, options }, signal);
      if (response.type !== 'analysis') throw new Error('Expected portable GC-skew evidence.');
      return response.record;
    },
    dotPlot: async (row, column, options, signal) => {
      const response = await runResearchWorker({ type: 'dot-plot', genome: row, comparison: column, options }, signal);
      if (response.type !== 'analysis') throw new Error('Expected portable dot-plot evidence.');
      return response.record;
    },
    comparison: async (genomeA, genomeB, options, signal) => {
      const response = await runResearchWorker({ type: 'comparison', genomeA, genomeB, options }, signal);
      if (response.type !== 'analysis') throw new Error('Expected complete genome comparison evidence.');
      return response.record;
    },
    synteny: async (input, signal) => {
      const response = await runResearchWorker({ type: 'synteny', input }, signal);
      if (response.type !== 'analysis') throw new Error('Expected complete annotation-order synteny evidence.');
      return response.record;
    },
    digest: async (genome, options, signal) => {
      const response = await runResearchWorker({ type: 'restriction-digest', sequence: genome.sequence, options,
        context: { accession: genome.phage.accession, source: 'local' } }, signal);
      if (response.type !== 'analysis') throw new Error('Expected portable restriction-digest evidence.');
      return response.record;
    },
    mosaic: async (dataset, options, signal) => {
      const response = await runResearchWorker({ type: 'mosaic', dataset, options }, signal);
      if (response.type !== 'analysis') throw new Error('Expected portable mosaic evidence.');
      return response.record;
    },
    spacers: async (genome, library, options, signal) => {
      const response = await runResearchWorker({ type: 'spacers', genome, library, options }, signal);
      if (response.type !== 'analysis') throw new Error('Expected sourced spacer evidence.');
      return response.record;
    },
    nonB: async (request, signal) => {
      const response = await runResearchWorker({ type: 'non-b-dna', request }, signal);
      if (response.type !== 'analysis') throw new Error('Expected portable non-B DNA evidence.');
      return response.record;
    },
    rna: async (request, signal) => {
      const response = await runResearchWorker({ type: 'rna', request }, signal);
      if (response.type !== 'analysis') throw new Error('Expected portable RNA pairing evidence.');
      return response.record;
    },
    codons: async (genome, geneId, signal) => {
      const response = await runResearchWorker({ type: 'codons', genome, geneId }, signal);
      if (response.type !== 'analysis') throw new Error('Expected CDS analysis evidence.');
      return response.record;
    },
    experiment: async (recordJson, signal) => {
      const response = await runResearchWorker({ type: 'experiment-replay', content: recordJson, format: 'none' }, signal);
      if (response.type !== 'experiment-replayed') throw new Error('Expected recomputed captured experiment evidence.');
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(recordJson));
      if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      const inputSha256 = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
      if (response.inputSha256 !== inputSha256 || response.exportText !== null) {
        throw new Error('Captured experiment reply differs from the original input bytes or requested output.');
      }
      return response.record;
    },
    referenceCodons: async (genome, referenceText, options, signal) => {
      const response = await runResearchWorker({ type: 'reference-codons', genome, referenceText, options }, signal);
      if (response.type !== 'analysis') throw new Error('Expected reference-backed CDS evidence.');
      return response.record;
    },
    pangenome: async (request, signal) => {
      const result = await runPangenomeWorker(request, signal,
        () => new Worker(new URL('../../workers/pangenome.worker.ts', import.meta.url), { type: 'module' }));
      if (!result.record) throw new Error('The pangenome worker did not produce analysis evidence.');
      return result.record;
    },
    phylogeny: async (source, options, signal) => {
      const result = await runResearchWorker({ type: 'phylogeny', source, options }, signal);
      if (result.type !== 'analysis') throw new Error('Expected pangenome-backed phylogeny evidence.');
      return result.record;
    },
    signaturePca: async (sources, options, signal) => {
      const result = await runResearchWorker({ type: 'signature-pca', sources, options }, signal);
      if (result.type !== 'analysis') throw new Error('Expected sequence-backed genomic signature PCA evidence.');
      return result.record;
    },
  });
  // Subscribe from the React effect, not render. StrictMode may discard a render
  // or run setup/cleanup/setup on the same binding.
  const activate = () => {
    if (unsubscribe) return;
    unsubscribe = usePhageStore.subscribe((next, previous) => {
      if (!navigating && interruptsResearchNavigation(next, previous, navigationOwner) &&
        !['idle', 'recording'].includes(workflow.commands.getSnapshot().mode)) workflow.commands.cancel();
    });
  };
  return { workflow, activate, dispose: () => { unsubscribe?.(); unsubscribe = null; workflow.commands.cancel(); } };
}

/** An explicit research-command surface inside the existing local-genome action, usable by keyboard or touch. */
export function ResearchWorkflowPanel({ onSelectPhage }: { onSelectPhage?: (index: number) => Promise<void> }): React.ReactElement {
  const selectionRef = useRef(onSelectPhage);
  selectionRef.current = onSelectPhage;
  const binding = useMemo(() => createBrowserResearchWorkflow(async index => {
    if (!selectionRef.current) throw new Error('Genome navigation is unavailable in this embedding. Open the workflow in the complete explorer.');
    await selectionRef.current(index);
  }), []), workflow = binding.workflow;
  const state = useSyncExternalStore(workflow.commands.subscribe, workflow.commands.getSnapshot, workflow.commands.getSnapshot);
  const research = useSyncExternalStore(workflow.subscribe, workflow.getSnapshot, workflow.getSnapshot);
  const [resultExecution, setResultExecution] = useState('');
  const [archiveReview, setArchiveReview] = useState<{ content: string; archive: WorkflowResults; repetitions: number; records: number } | null>(null);
  const [archiveExecution, setArchiveExecution] = useState('');
  const [archiveSaveSource, setArchiveSaveSource] = useState<'' | 'loaded' | 'verified'>('');
  const [planReview, setPlanReview] = useState<ReviewedResearchPlan | null>(null);
  const [extendCollisions, setExtendCollisions] = useState(false);
  const [rebindName, setRebindName] = useState('');
  const [rebindTargets, setRebindTargets] = useState<Record<string, string>>({});
  const [planReplacement, setPlanReplacement] = useState<ReviewedResearchPlan | null>(null);
  const [planName, setPlanName] = useState('');
  const [planStepEdit, setPlanStepEdit] = useState<{ index: number | null; actionId: string; parametersText: string } | null>(null);
  const [planRun, setPlanRun] = useState<Extract<ResearchWorkerResult, { type: 'plan-recorded' }>['result'] | null>(null);
  const [planRunContent, setPlanRunContent] = useState<string | null>(null);
  const [planNotice, setPlanNotice] = useState('');
  const [resultNotice, setResultNotice] = useState('');
  const completedRun = research.completeResults;
  const loadedArchiveDetails = useMemo(() => archiveReview ? {
    name: parseCommandTape(archiveReview.archive.tapeJson).name,
    entries: workflowResultIndex(archiveReview.archive.tapeJson, archiveReview.archive.repetitions),
  } : null, [archiveReview]);
  const loadedExecution = loadedArchiveDetails?.entries.find(entry => String(entry.execution) === archiveExecution);
  const loadedAnalysis = loadedExecution?.analysis
    ? archiveReview?.archive.records.find(record => record.resultId === loadedExecution.analysis!.resultId) ?? null : null;
  const runDetails = useMemo(() => completedRun ? {
    name: parseCommandTape(completedRun.tapeJson).name,
    entries: workflowResultIndex(completedRun.tapeJson, completedRun.repetitions),
  } : null, [completedRun]);
  useEffect(() => { setResultExecution(''); }, [completedRun]);
  const selectedExecution = runDetails?.entries.find(entry => String(entry.execution) === resultExecution);
  const acceptedAnalysis = resultExecution
    ? completedRun?.records.find(record => record.resultId === selectedExecution?.analysis?.resultId) ?? null
    : research.lastAnalysis;
  const genomes = useLocalGenomes(s => s.genomes);
  const [name, setName] = useState('Private genome workflow');
  const [selected, setSelected] = useState('');
  const genome = genomes.find(g => g.phage.localGenome?.contentId === selected);
  const [gene, setGene] = useState('all');
  const [position, setPosition] = useState('0');
  const [mode, setMode] = useState<ResearchView['viewMode']>('dna');
  const [frame, setFrame] = useState<ResearchView['readingFrame']>(0);
  const [minimum, setMinimum] = useState('8'), [gap, setGap] = useState('5000');
  const [gcWindow, setGcWindow] = useState('500'), [gcStep, setGcStep] = useState('125');
  const [nonBSettings, setNonBSettings] = useState(() => Object.fromEntries(
    NON_B_SETTINGS.map(field => [field.key, String(DEFAULT_NON_B_DNA_OPTIONS[field.key])]),
  ));
  const nonBDraft = useMemo(() => {
    try {
      if (!genome) throw new Error('Select an available workflow genome.');
      if (!NON_B_SETTINGS.every(field => nonBSettings[field.key]?.trim())) throw new Error('Enter every non-B DNA setting explicitly.');
      const parameters = researchNonBParameters(selected, Object.fromEntries(
        NON_B_SETTINGS.map(field => [field.key, Number(nonBSettings[field.key])]),
      ));
      researchNonBRequest(genome, parameters);
      return { parameters, error: null };
    } catch (cause) { return { parameters: null, error: cause instanceof Error ? cause.message : String(cause) }; }
  }, [genome, selected, nonBSettings]);
  const nonBResult = acceptedAnalysis?.method.id === NON_B_DNA_METHOD.id && acceptedAnalysis.method.version === NON_B_DNA_METHOD.version
    ? { record: acceptedAnalysis, input: acceptedAnalysis.inputs[0].data as unknown as Pick<NonBDNARequest, 'sequence' | 'source'>,
      analysis: acceptedAnalysis.fields.analysis.value as unknown as NonBDNAAnalysis } : null;
  const [rnaGene, setRnaGene] = useState('genome');
  const [rnaSettings, setRnaSettings] = useState<{
    sourceKey: string; start: string; end: string; strand: '+' | '-';
    windowSize: string; stepSize: string; minLoopSize: string; allowWobble: boolean; includeSynonymousStress: boolean;
  } | null>(null);
  const [dotComparison, setDotComparison] = useState('');
  const [dotBins, setDotBins] = useState('80'), [dotWindow, setDotWindow] = useState('20');
  const [comparisonId, setComparisonId] = useState('');
  const [comparisonKmers, setComparisonKmers] = useState(DEFAULT_GENOME_COMPARISON_OPTIONS.kmerSizes.join(','));
  const [comparisonExact, setComparisonExact] = useState(String(DEFAULT_GENOME_COMPARISON_OPTIONS.maxEditDistanceLength));
  const [comparisonWindow, setComparisonWindow] = useState(String(DEFAULT_GENOME_COMPARISON_OPTIONS.editDistanceWindowSize));
  const [comparisonCount, setComparisonCount] = useState(String(DEFAULT_GENOME_COMPARISON_OPTIONS.editDistanceWindowCount));
  const comparisonDraft = useMemo(() => {
    try {
      const second = genomes.find(item => item.phage.localGenome?.contentId === comparisonId);
      if (!genome || !second) throw new Error('Choose both captured genomes for the ordered comparison.');
      if ([genome, second].some(input => input.sequence.length > GENOME_COMPARISON_LIMITS.sequenceBases
        || input.phage.genes.length > GENOME_COMPARISON_LIMITS.genes)) {
        throw new Error('Choose captured genomes with at most 1,000,000 bases and 20,000 annotations each.');
      }
      if (![comparisonKmers, comparisonExact, comparisonWindow, comparisonCount].every(value => value.trim())) {
        throw new Error('Enter every comparison setting explicitly.');
      }
      const parameters = researchComparisonParameters(selected, comparisonId, {
        kmerSizes: comparisonKmers.split(',').map(value => value.trim() ? Number(value) : NaN),
        maxEditDistanceLength: Number(comparisonExact), editDistanceWindowSize: Number(comparisonWindow), editDistanceWindowCount: Number(comparisonCount),
      });
      return { parameters, error: null };
    } catch (cause) { return { parameters: null, error: cause instanceof Error ? cause.message : String(cause) }; }
  }, [selected, genome, genomes, comparisonId, comparisonKmers, comparisonExact, comparisonWindow, comparisonCount]);
  const comparisonResult = acceptedAnalysis?.method.id === GENOME_COMPARISON_METHOD.id
    && acceptedAnalysis.method.version === GENOME_COMPARISON_METHOD.version
    ? { record: acceptedAnalysis, inputs: acceptedAnalysis.inputs.map(input => input.data as unknown as ComparisonGenomeInput),
      result: acceptedAnalysis.fields.comparison.value as unknown as Pick<GenomeComparisonResult, 'editDistance' | 'biological' | 'kmerAnalysis' | 'geneContent'> } : null;
  const [syntenyId, setSyntenyId] = useState('');
  const syntenyDraft = useMemo(() => {
    try {
      const reference = genomes.find(item => item.phage.localGenome?.contentId === syntenyId);
      if (!genome || !reference) throw new Error('Choose both captured annotation sources.');
      researchSyntenyInput(genome, reference);
      return { parameters: researchSyntenyParameters(selected, syntenyId), error: null };
    } catch (cause) { return { parameters: null, error: cause instanceof Error ? cause.message : String(cause) }; }
  }, [genome, genomes, selected, syntenyId]);
  const syntenyResult = useMemo((): SyntenyExperiment | null => {
    if (acceptedAnalysis?.method.id !== SYNTENY_EXPERIMENT_METHOD.id
      || acceptedAnalysis.method.version !== SYNTENY_EXPERIMENT_METHOD.version) return null;
    const query = acceptedAnalysis.inputs[0].data as unknown as { genome: SyntenyExperiment['input']['query']; genes: SyntenyExperiment['input']['genesQuery'] };
    const reference = acceptedAnalysis.inputs[1].data as unknown as typeof query;
    return { record: acceptedAnalysis, result: acceptedAnalysis.fields.synteny.value as unknown as SyntenyExperiment['result'],
      input: { query: query.genome, reference: reference.genome, genesQuery: query.genes, genesReference: reference.genes } };
  }, [acceptedAnalysis]);
  const [digestNames, setDigestNames] = useState('EcoRI');
  const [digestTopology, setDigestTopology] = useState<'' | 'linear' | 'circular'>('');
  const [mosaicIds, setMosaicIds] = useState<string[]>([]);
  const [mosaicK, setMosaicK] = useState('5'), [mosaicWindow, setMosaicWindow] = useState('2000');
  const [mosaicStep, setMosaicStep] = useState('1000'), [mosaicSimilarity, setMosaicSimilarity] = useState('0.05');
  const [mosaicMaximum, setMosaicMaximum] = useState('30'), [mosaicTopN, setMosaicTopN] = useState('3');
  const [spacerLibrary, setSpacerLibrary] = useState<{ text: string; name: string; library: SpacerLibrary } | null>(null);
  const [spacerHost, setSpacerHost] = useState(''), [spacerMismatches, setSpacerMismatches] = useState('0');
  const [spacerTopology, setSpacerTopology] = useState<SpacerGenome['topology']>('unknown');
  useEffect(() => { setDigestTopology(''); }, [selected]);
  useEffect(() => { setRnaGene('genome'); }, [selected]);
  useEffect(() => {
    setSpacerTopology(genomes.find(g => g.phage.localGenome?.contentId === selected)?.phage.localGenome?.topology ?? 'unknown');
  }, [selected, genomes]);
  useEffect(() => { setMosaicIds(ids => ids.filter(id => id !== selected && genomes.some(g => g.phage.localGenome?.contentId === id))); }, [genomes, selected]);
  const mosaicDraft = useMemo(() => {
    try {
      const values = [mosaicK, mosaicWindow, mosaicStep, mosaicSimilarity, mosaicMaximum, mosaicTopN];
      if (values.some(value => !value.trim())) throw new Error('Enter every mosaic setting explicitly.');
      const parameters = researchMosaicParameters(selected, mosaicIds, { k: Number(mosaicK), window: Number(mosaicWindow),
        step: Number(mosaicStep), minSimilarity: Number(mosaicSimilarity), maxReferences: Number(mosaicMaximum), topN: Number(mosaicTopN) });
      if (parameters.options.window !== Number(mosaicWindow) || parameters.options.step !== Number(mosaicStep)) {
        throw new Error('Mosaic windows must be at least 200 bp and steps at least 100 bp.');
      }
      const dataset = researchMosaicDataset(genomes, parameters);
      return { parameters, bases: dataset.query.sequence.length + dataset.references.reduce((sum, reference) => sum + reference.sequence.length, 0), error: null };
    } catch (cause) { return { parameters: null, bases: 0, error: cause instanceof Error ? cause.message : String(cause) }; }
  }, [selected, mosaicIds, genomes, mosaicK, mosaicWindow, mosaicStep, mosaicSimilarity, mosaicMaximum, mosaicTopN]);
  const mosaicResult = useMemo(() => {
    const record = acceptedAnalysis;
    if (!record || record.method.id !== MOSAIC_METHOD.id || record.method.version !== MOSAIC_METHOD.version) return null;
    return { record, dataset: validateMosaicDataset(record.inputs[0].data), result: mosaicResultFromRecord(record) };
  }, [acceptedAnalysis]);
  const gcDraft = useMemo(() => {
    try {
      if (!gcWindow.trim() || !gcStep.trim()) throw new Error('Enter the GC-skew window and step sizes.');
      return { options: resolveGCSkewOptions({ windowSize: Number(gcWindow), stepSize: Number(gcStep) }), error: null };
    } catch (cause) { return { options: null, error: cause instanceof Error ? cause.message : String(cause) }; }
  }, [gcWindow, gcStep]);
  const gcResult = acceptedAnalysis?.method.id === GC_SKEW_METHOD.id && acceptedAnalysis.method.version === GC_SKEW_METHOD.version
    ? { record: acceptedAnalysis, windows: acceptedAnalysis.fields.windows.value as unknown as GCSkewWindow[] } : null;
  const [repetitions, setRepetitions] = useState('1');
  const [pairLimit, setPairLimit] = useState('2000');
  const [repeatTopology, setRepeatTopology] = useState<'linear' | 'circular'>('linear');
  const exactRepeatDraft = useMemo(() => {
    try {
      if (![minimum, gap, pairLimit].every(value => value.trim())) throw new Error('Enter an arm length, gap and pair limit.');
      const options = resolveExactRepeatOptions({ armLength: Number(minimum), maxGap: Number(gap), maxPairs: Number(pairLimit), topology: repeatTopology });
      if (genome) validateExactRepeatSourceTopology(genome.phage.localGenome!.topology, options);
      return { options, error: null };
    } catch (cause) { return { options: null, error: cause instanceof Error ? cause.message : String(cause) }; }
  }, [minimum, gap, pairLimit, repeatTopology, genome]);
  const exactRepeatResult = acceptedAnalysis?.method.id === EXACT_REPEAT_METHOD.id && [EXACT_REPEAT_METHOD.version, CIRCULAR_EXACT_REPEAT_METHOD.version].includes(acceptedAnalysis.method.version)
    ? { record: acceptedAnalysis, pairs: acceptedAnalysis.fields.pairs.value as unknown as ExactRepeatScan['pairs'],
      search: acceptedAnalysis.fields.search.value as unknown as ExactRepeatScan['search'] } : null;
  const circularResult = exactRepeatResult?.search.options.topology === 'circular';
  const armLabel = (start: number, end: number) => exactRepeatArmSegments(exactRepeatResult!.search.sequenceLength, start, end)
    .map(segment => `[${segment.start}, ${segment.end})`).join(' → ');
  const [codonReference, setCodonReference] = useState<{ text: string; name: string; kind: 'counts' | 'corpus' } | null>(null);
  const [referenceZeroPolicy, setReferenceZeroPolicy] = useState<ZeroCountReplacement>(0.5);
  const referenceDraft = useMemo(() => {
    if (!codonReference) return { parameters: null, error: 'Load count-reference JSON or a source-corpus experiment to record this method.' };
    try {
      return { parameters: researchReferenceCodonParameters(selected, codonReference.text,
        gene === 'all' ? null : [Number(gene)], referenceZeroPolicy), error: null };
    } catch (cause) { return { parameters: null, error: cause instanceof Error ? cause.message : String(cause) }; }
  }, [selected, gene, codonReference, referenceZeroPolicy]);
  const referenceResult = useMemo(() => {
    const record = acceptedAnalysis;
    if (!record || record.method.id !== CODON_REFERENCE_METHOD.id) return null;
    const referenceText = record.inputs.find(input => input.id === 'reference')?.data;
    if (typeof referenceText !== 'string') return null;
    try {
      const { geneticCode, sourceBacked, gff3 } = inspectCodonReferenceInput(referenceText);
      const expected = referenceCodonMethod(geneticCode, sourceBacked, gff3);
      if (record.method.version !== expected.version || record.method.implementation !== expected.implementation) return null;
      return { record, sourceBacked, geneticCode,
        summary: record.fields.summary.value as unknown as ReferenceCodonAnalysis['summary'],
        genes: record.fields.geneScores.value as unknown as ReferenceCodonAnalysis['genes'],
        reference: record.references[1], corpus: record.references.find(item => item.id === 'genbank-codon-reference') };
    } catch { return null; }
  }, [acceptedAnalysis]);
  const [graphIds, setGraphIds] = useState<string[]>([]);
  const [signatureIds, setSignatureIds] = useState<string[]>([]);
  const [signatureK, setSignatureK] = useState('4'), [signatureComponents, setSignatureComponents] = useState('3');
  const [signatureReverse, setSignatureReverse] = useState(true);
  const [signatureIterations, setSignatureIterations] = useState('100'), [signatureTolerance, setSignatureTolerance] = useState('1e-8');
  const signatureDraft = useMemo(() => {
    try {
      if (![signatureK, signatureComponents, signatureIterations, signatureTolerance].every(value => value.trim())) {
        throw new Error('Enter every genomic signature PCA setting explicitly.');
      }
      const parameters = researchGenomicSignatureParameters(signatureIds, { k: Number(signatureK),
        includeReverseComplement: signatureReverse, numComponents: Number(signatureComponents),
        maxIterations: Number(signatureIterations), tolerance: Number(signatureTolerance) });
      const sources = researchGenomicSignatureSources(genomes, parameters);
      return { parameters, bases: sources.reduce((sum, source) => sum + source.sequence.length, 0), error: null };
    } catch (cause) { return { parameters: null, bases: 0, error: cause instanceof Error ? cause.message : String(cause) }; }
  }, [genomes, signatureIds, signatureK, signatureReverse, signatureComponents, signatureIterations, signatureTolerance]);
  const signaturePlanSources = !!planReview && signatureIds.every(id => planReview.review.genomes.some(source => source.contentId === id));
  const signatureResult = useMemo(() => {
    const record = acceptedAnalysis;
    if (record?.method.id !== GENOMIC_SIGNATURE_METHOD.id || record.method.version !== GENOMIC_SIGNATURE_METHOD.version) return null;
    return { record, sources: record.inputs.map(input => input.data as unknown as ResolvedGenomicSignatureSource),
      options: record.parameters.options as unknown as GenomicSignatureOptions,
      pca: record.fields.pca.value as unknown as Pick<PCAResult, 'projections' | 'varianceExplained' | 'eigenvalues' | 'totalVariance'> | null,
      neighborhoods: record.fields.neighborhoods.value as unknown as SignatureNeighborhood[],
      exclusions: record.fields.exclusions.value as number[],
      unavailableReason: record.fields.pca.kind === 'unavailable' ? record.fields.pca.missingInputs.join(' ') : null };
  }, [acceptedAnalysis]);
  const [graphReference, setGraphReference] = useState('');
  const [graphAlignment, setGraphAlignment] = useState<AlignmentGraphOptions['alignment']>('wavefront');
  const [graphNormalization, setGraphNormalization] = useState<'none' | 'strand' | 'circular'>('none');
  const [graphTerminals, setGraphTerminals] = useState<AlignmentGraphOptions['terminalGaps']>('missing');
  const [graphMismatch, setGraphMismatch] = useState('4'), [graphOpening, setGraphOpening] = useState('6'), [graphExtension, setGraphExtension] = useState('1');
  const [graphAnnotate, setGraphAnnotate] = useState(false), [graphGeneIds, setGraphGeneIds] = useState('');
  const [treeName, setTreeName] = useState('Captured reference-backbone phylogeny'), [treeReference, setTreeReference] = useState('');
  const [treeDistance, setTreeDistance] = useState<PhylogenyOptions['distance']>('p-distance');
  const [treeBootstrap, setTreeBootstrap] = useState('0'), [treeSeed, setTreeSeed] = useState('1');
  const [treeBlockSize, setTreeBlockSize] = useState('1');
  const [treeExcludedRegions, setTreeExcludedRegions] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [inputBusy, setInputBusy] = useState(false);
  const [libraryBusy, setLibraryBusy] = useState(false);
  const [review, setReview] = useState<GenomeImportResult | null>(null);
  const [collisions, setCollisions] = useState(false);
  const inputOperation = useRef<AbortController | null>(null);
  useEffect(() => {
    binding.activate();
    return () => { inputOperation.current?.abort(); binding.dispose(); };
  }, [binding]);
  useEffect(() => { if (!genomes.some(g => g.phage.localGenome?.contentId === selected)) { setSelected(genomes[0]?.phage.localGenome?.contentId ?? ''); setGene('all'); setRepeatTopology('linear'); } }, [genomes, selected]);
  useEffect(() => { setGraphIds(ids => ids.filter(id => genomes.some(g => g.phage.localGenome?.contentId === id))); }, [genomes]);
  const graphGenomes = useMemo(() => genomes.filter(g => graphIds.includes(g.phage.localGenome!.contentId)), [genomes, graphIds]);
  useEffect(() => { if (!graphGenomes.some(g => g.phage.localGenome?.contentId === graphReference)) setGraphReference(graphGenomes[0]?.phage.localGenome?.contentId ?? ''); }, [graphGenomes, graphReference]);
  const annotationGenome = graphGenomes.find(g => g.phage.localGenome?.contentId === graphReference);
  const graphDraft = useMemo(() => {
    try {
      if (graphAnnotate && !isAnnotatedGenomeSource(annotationGenome?.phage)) throw new Error('Choose an annotated GenBank or embedded-FASTA GFF3 reference for coding consequences.');
      const number = (value: string) => value.trim() ? Number(value) : NaN;
      const parameters = researchPangenomeParameters(graphIds, {
        referenceId: `local-${graphReference}`, alignment: graphAlignment, terminalGaps: graphTerminals,
        ...(graphNormalization === 'none' ? {} : { normalization: graphNormalization }),
        ...(graphAlignment === 'affine' ? { affinePenalties: { mismatch: number(graphMismatch), gapOpen: number(graphOpening), gapExtend: number(graphExtension) } } : {}),
      }, graphAnnotate ? { contentId: graphReference, geneIds: parseCdsGeneIds(graphGeneIds) } : null);
      return { parameters, error: null };
    } catch (cause) { return { parameters: null, error: cause instanceof Error ? cause.message : String(cause) }; }
  }, [graphIds, graphReference, graphAlignment, graphTerminals, graphNormalization, graphMismatch, graphOpening, graphExtension, graphAnnotate, graphGeneIds, annotationGenome]);
  const treeDraft = useMemo(() => {
    try {
      if (!graphDraft.parameters) throw new Error(graphDraft.error ?? 'Choose the parent pangenome inputs and settings.');
      if (![treeBootstrap, treeBlockSize, treeSeed].every(value => /^\d+$/.test(value))) {
        throw new Error('Bootstrap count, block size and seed must be explicit decimal integers.');
      }
      const parameters = researchPhylogenyParameters(graphDraft.parameters, treeName, treeReference,
        { distance: treeDistance, deletion: 'complete', bootstrap: Number(treeBootstrap), seed: Number(treeSeed),
          bootstrapBlockSize: Number(treeBlockSize),
          excludedRegions: parsePhylogenyExcludedRegions(treeExcludedRegions) });
      return { parameters, error: null };
    } catch (cause) { return { parameters: null, error: cause instanceof Error ? cause.message : String(cause) }; }
  }, [graphDraft, treeName, treeReference, treeDistance, treeBootstrap, treeBlockSize, treeSeed, treeExcludedRegions]);
  const treeResult = acceptedAnalysis?.method.id === PANGENOME_PHYLOGENY_METHOD.id
    && ([PANGENOME_PHYLOGENY_METHOD.version, MASKED_PANGENOME_PHYLOGENY_METHOD.version, BLOCK_PANGENOME_PHYLOGENY_METHOD.version] as string[]).includes(acceptedAnalysis.method.version)
    ? { record: acceptedAnalysis, result: acceptedAnalysis.fields.phylogeny.value as unknown as AlignedPhylogenyResult,
      origin: acceptedAnalysis.fields.pangenome.value as unknown as Omit<PangenomePhylogenyOrigin, 'source'>,
      source: acceptedAnalysis.inputs[0].data as unknown as PangenomePhylogenySource } : null;
  const rnaSource = useMemo(() => {
    try {
      if (!genome) throw new Error('Select an available workflow genome.');
      return { target: researchRNASource(genome, rnaGene === 'genome' ? null : Number(rnaGene)), error: null };
    } catch (cause) { return { target: null, error: cause instanceof Error ? cause.message : String(cause) }; }
  }, [genome, rnaGene]);
  const rnaSourceKey = `${selected}:${rnaGene}`;
  const rnaControls = useMemo(() => {
    if (rnaSettings?.sourceKey === rnaSourceKey) return rnaSettings;
    const length = Math.min(rnaSource.target?.sequence.length ?? 1, 600), coding = rnaGene !== 'genome';
    return { sourceKey: rnaSourceKey, start: '1', end: String(length), strand: '+' as const,
      windowSize: String(Math.min(coding ? 60 : 120, length)), stepSize: String(Math.min(coding ? 15 : 30, length)),
      minLoopSize: '3', allowWobble: true, includeSynonymousStress: false };
  }, [rnaSettings, rnaSourceKey, rnaSource, rnaGene]);
  const rnaDraft = useMemo(() => {
    try {
      if (!genome || !rnaSource.target) throw new Error(rnaSource.error ?? 'Select an RNA source.');
      const interval = parseRNAInterval(rnaControls.start, rnaControls.end, rnaSource.target.sequence.length, rnaGene !== 'genome');
      const number = (value: string) => value.trim() ? Number(value) : NaN;
      const parameters = researchRNAParameters(selected, { geneId: rnaGene === 'genome' ? null : Number(rnaGene),
        ...interval, strand: rnaControls.strand }, { windowSize: number(rnaControls.windowSize), stepSize: number(rnaControls.stepSize),
        minLoopSize: number(rnaControls.minLoopSize), allowWobble: rnaControls.allowWobble, frame: 0,
        includeSynonymousStress: rnaControls.includeSynonymousStress });
      researchRNARequest(genome, parameters);
      return { parameters, error: null };
    } catch (cause) { return { parameters: null, error: cause instanceof Error ? cause.message : String(cause) }; }
  }, [genome, selected, rnaSource, rnaGene, rnaControls]);
  const spacerDraft = useMemo(() => {
    try {
      if (!spacerLibrary) throw new Error('Import a sourced spacer library to record this comparison.');
      if (!genome) throw new Error('Select an available workflow genome.');
      const parameters = researchSpacerParameters(selected, spacerLibrary.text, spacerTopology,
        { hostId: spacerHost || null, maxMismatches: spacerMismatches.trim() ? Number(spacerMismatches) : NaN });
      researchSpacerGenome(genome, spacerTopology);
      return { parameters, error: null };
    } catch (cause) { return { parameters: null, error: cause instanceof Error ? cause.message : String(cause) }; }
  }, [genome, selected, spacerLibrary, spacerHost, spacerMismatches, spacerTopology]);
  const dotDraft = useMemo(() => {
    try {
      const column = dotComparison ? genomes.find(g => g.phage.localGenome?.contentId === dotComparison) : null;
      if (!genome || (dotComparison && !column)) throw new Error('Choose available workflow genomes for both axes. A missing comparison is never replaced by a self plot.');
      const parameters = { contentId: selected, comparisonContentId: dotComparison || null,
        bins: dotBins.trim() ? Number(dotBins) : NaN, window: dotWindow.trim() ? Number(dotWindow) : NaN };
      validateResearchDotPlot(analysisJson(parameters));
      if (parameters.window > genome.sequence.length || column && parameters.window > column.sequence.length) throw new Error('The explicit dot-plot window must fit both selected genomes.');
      if (genome.sequence.length + (column?.sequence.length ?? 0) > 5000000) throw new Error('Dot-plot experiments allow at most 5,000,000 total input bases.');
      return { parameters, error: null };
    } catch (cause) { return { parameters: null, error: cause instanceof Error ? cause.message : String(cause) }; }
  }, [genome, genomes, selected, dotComparison, dotBins, dotWindow]);
  const digestDraft = useMemo(() => {
    try {
      if (!genome) throw new Error('Select an available workflow genome.');
      const options = resolveRestrictionDigestOptions({ enzymes: digestNames.trim() === 'none' ? [] : digestNames.split(',').map(name => name.trim()), topology: digestTopology });
      const declared = genome.phage.localGenome!.topology;
      if (declared !== 'unknown' && declared !== options.topology) throw new Error('The explicit digest topology must agree with the source annotation.');
      return { parameters: { contentId: selected, ...options }, error: null };
    } catch (cause) { return { parameters: null, error: cause instanceof Error ? cause.message : String(cause) }; }
  }, [genome, selected, digestNames, digestTopology]);
  // Accepted records own their labels, coordinates and settings. Editing a draft
  // or selecting another genome never relabels the retained analysis below.
  const dotResult = useMemo(() => {
    const record = acceptedAnalysis;
    if (!record || record.method.version !== '1' || !['sequence-dot-plot', 'sequence-pairwise-dot-plot'].includes(record.method.id)) return null;
    const pairwise = record.method.id === 'sequence-pairwise-dot-plot';
    return { record, pairwise, bins: Number(record.parameters.bins),
      rows: record.fields[pairwise ? 'rowWindows' : 'windows'].value as { start: number; end: number }[],
      columns: record.fields[pairwise ? 'columnWindows' : 'windows'].value as { start: number; end: number }[],
      rowCoverage: record.fields[pairwise ? 'rowResolvedPerWindow' : 'resolvedPerWindow'].value as number[],
      columnCoverage: record.fields[pairwise ? 'columnResolvedPerWindow' : 'resolvedPerWindow'].value as number[],
      direct: record.fields.direct.value as number[], inverted: record.fields.inverted.value as number[] };
  }, [acceptedAnalysis]);
  const digestResult = acceptedAnalysis?.method.id === 'restriction-digest' && acceptedAnalysis.method.version === '1'
    ? { record: acceptedAnalysis, fragments: acceptedAnalysis.fields.fragments.value as unknown as RestrictionDigestFragment[],
      cuts: acceptedAnalysis.fields.cutSites.value as number[], summary: acceptedAnalysis.fields.summary.value as { sequenceLength: number; uncutCircular: boolean } } : null;
  const spacerResult = useMemo(() => {
    const record = acceptedAnalysis;
    if (!record || record.method.id !== SPACER_METHOD.id || record.method.version !== SPACER_METHOD.version) return null;
    return { record, genome: validateSpacerGenome(record.inputs[0].data), library: validateSpacerLibrary(record.inputs[1].data),
      hits: record.fields.matches.value as unknown as ReferenceSpacerHit[],
      coverage: record.fields.coverage.value as unknown as {
        status: SpacerSearchResult['status']; hosts: SpacerSearchResult['hosts']; windows: SpacerSearchResult['coverage'];
        excluded: SpacerSearchResult['excluded']; distinctSequences: number; complete: true;
      } };
  }, [acceptedAnalysis]);
  const rnaResult = useMemo(() => {
    const record = acceptedAnalysis;
    if (!record || record.method.id !== RNA_PAIRING_METHOD.id || record.method.version !== RNA_PAIRING_METHOD.version) return null;
    return { record, source: (record.inputs[0].data as unknown as { source: RNAIntervalSource }).source,
      analysis: record.fields.analysis.value as unknown as RNAStructureAnalysis };
  }, [acceptedAnalysis]);
  const commandBusy = inputBusy || !['idle', 'recording'].includes(state.mode);
  const busy = commandBusy || libraryBusy;
  const active = state.mode === 'recording';
  const planDirty = planStepEdit !== null || !!planReview && planName !== planReview.review.plan.name;
  const planLocked = busy || active || planReplacement !== null;
  const canAppendPlan = !!planReview && !planLocked && !planDirty
    && planReview.review.plan.commands.length < COMMAND_LIMITS.commands;
  const formLocked = busy || (!active && !canAppendPlan);
  const invoke = (action: () => void | Promise<void>) => {
    setError(null);
    void Promise.resolve().then(action).catch(cause => { if (!(cause instanceof DOMException && cause.name === 'AbortError')) setError(workflow.commands.getSnapshot().error ?? (cause instanceof Error ? cause.message : String(cause))); });
  };
  const cancel = () => {
    inputOperation.current?.abort(); inputOperation.current = null; setInputBusy(false); workflow.commands.cancel();
    setResultNotice('Cancelled. Previously accepted complete results are unchanged.');
    setPlanNotice('Cancelled. The last completed plan output remains available.');
  };
  const load = async (file: File | undefined) => {
    if (!file) return;
    inputOperation.current?.abort(); const controller = new AbortController(); inputOperation.current = controller;
    setInputBusy(true); setError(null); setReview(null);
    try {
      const content = await readLocalTextFile(file, 10 * 1024 * 1024, controller.signal);
      if (controller.signal.aborted) return;
      const parsed = await workflow.loadAndReview(content, controller.signal); if (controller.signal.aborted) return;
      setName(workflow.commands.getSnapshot().tape.name);
      setReview(parsed); setArchiveReview(null);
    } catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { if (inputOperation.current === controller) { inputOperation.current = null; setInputBusy(false); } }
  };
  const acceptPlan = (next: ReviewedResearchPlan, notice: string) => {
    setPlanReview(next); setPlanReplacement(null); setPlanName(next.review.plan.name); setPlanStepEdit(null);
    setRebindName(`${next.review.plan.name.slice(0, 106)} (new sources)`); setRebindTargets({});
    setPlanNotice(notice);
  };
  const reviewPlanResponse = (reviewed: ResearchWorkerResult, notice: string, replacement: boolean) => {
    if (reviewed.type !== 'plan-reviewed') throw new Error('Expected command plan review.');
    const next = { content: serializeCommandPlan(reviewed.plan), review: reviewed };
    if (replacement && planReview && next.content !== planReview.content) {
      setPlanReplacement(next);
      setPlanNotice(reviewed.sourceRebinding
        ? 'New source bindings reviewed. Inspect the affected commands, then choose whether to use the proposed draft. No commands ran.'
        : 'Replacement reviewed. Choose whether to replace the editable plan. Completed outputs and the loaded recording are unchanged.');
    } else acceptPlan(next, notice);
  };
  const loadPlan = async (source: File | string, signal?: AbortSignal) => {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    if (inputOperation.current || planDirty || planReplacement || workflow.commands.getSnapshot().mode !== 'idle') {
      if (signal) throw new Error('Finish the current edit or review before opening a saved plan.');
      return;
    }
    const controller = new AbortController(); inputOperation.current = controller;
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    setInputBusy(true); setError(null); setPlanNotice('Checking every command and reading the embedded inputs.');
    try {
      const content = typeof source === 'string' ? source : await readLocalTextFile(source, COMMAND_LIMITS.bytes, controller.signal);
      if (inputOperation.current !== controller || controller.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      const reviewed = await runResearchWorker({ type: 'plan-review', content }, controller.signal);
      if (inputOperation.current !== controller || controller.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      reviewPlanResponse(reviewed, 'Plan reviewed. Edit its commands or compute from the captured inputs. No commands ran and the active workflow was not replaced.', true);
    } catch (cause) {
      if (inputOperation.current === controller) {
        if (controller.signal.aborted) setPlanNotice('Plan review cancelled.');
        else {
          setError(cause instanceof Error ? cause.message : 'Command plan could not be read.');
          setPlanNotice('Review failed. The preceding reviewed plan and completed output are unchanged.');
        }
      }
      if (signal) throw cause;
    } finally {
      signal?.removeEventListener('abort', abort);
      if (inputOperation.current === controller) { inputOperation.current = null; setInputBusy(false); }
    }
  };
  const changePlan = async (request: Extract<ResearchWorkerRequest, { type: 'plan-review' | 'plan-edit' | 'plan-fork' | 'plan-add-genomes' | 'plan-rebind' }>, replacement = false) => {
    if (planLocked) return;
    inputOperation.current?.abort(); const controller = new AbortController(); inputOperation.current = controller;
    setInputBusy(true); setError(null); setPlanNotice('Validating the complete proposed draft and its captured inputs…');
    try {
      const reviewed = await runResearchWorker(request, controller.signal);
      if (inputOperation.current !== controller || controller.signal.aborted) return;
      reviewPlanResponse(reviewed, request.type === 'plan-add-genomes' && reviewed.type === 'plan-reviewed' && reviewed.inputExtension
        ? `Added ${reviewed.inputExtension.added} captured genomes; ${reviewed.inputExtension.duplicates} already captured. Existing commands keep their original sources. Edit or add a step to use the new genomes, then compute a new baseline. Previous outputs remain available.`
        : request.type === 'plan-fork'
        ? 'Editable copy prepared with exact inputs and requested settings. Recorded expectations were omitted; the original recording and results remain available.'
        : 'Draft validated. No commands ran. Compute it to create a new baseline, or export it to continue later.', replacement);
    } catch (cause) {
      if (inputOperation.current === controller && !controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : 'The proposed plan could not be validated.');
        setPlanNotice('The edit was not applied. The accepted draft, recording and completed outputs are unchanged.');
      }
    } finally {
      if (inputOperation.current === controller) { inputOperation.current = null; setInputBusy(false); }
    }
  };
  const appendPlanButton = (label: string, actionId: string, parameters: (() => unknown) | null): React.ReactElement => (
    <button type="button" disabled={!canAppendPlan || !parameters} onClick={() => {
      if (!canAppendPlan || !parameters || !planReview || inputOperation.current
        || workflow.commands.getSnapshot().mode !== 'idle') return;
      try {
        // Preserve finite JSON values, exact form settings and captured sources.
        // Start ownership in this click so closing or cancelling cannot race it.
        const parametersText = JSON.stringify(analysisJson(parameters()));
        void changePlan({ type: 'plan-edit', content: planReview.content,
          edit: { kind: 'set-step', index: null, actionId, parametersText } });
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    }}>Add {label} to plan</button>
  );
  const editPlan = (edit: ResearchPlanEdit) => {
    if (planReview) void changePlan({ type: 'plan-edit', content: planReview.content, edit });
  };
  const forkPlan = () => {
    if (planLocked || planDirty || !state.tape.commands.length) return;
    invoke(() => changePlan({ type: 'plan-fork', content: workflow.commands.export(),
      name: `${state.tape.name.slice(0, 104)} (editable copy)` }, true));
  };
  const createPlan = () => {
    if (planLocked || planDirty) return;
    invoke(() => changePlan({ type: 'plan-review', content: serializeCommandPlan({
      format: 'phage-explorer-command-plan', version: 1, name: 'Private analysis plan',
      context: { bundle: genomes.length ? exportLocalGenomeBundle(genomes) : null }, commands: [],
    }) }, true));
  };
  const extendPlanInputs = () => {
    if (planLocked || planDirty || !planReview || !genomes.length || inputOperation.current
      || workflow.commands.getSnapshot().mode !== 'idle') return;
    try {
      // Capture the accepted sources and collision decision in this click.
      // Later imports cannot relabel the request or silently join its cohort.
      const bundle = exportLocalGenomeBundle(genomes);
      void changePlan({ type: 'plan-add-genomes', content: planReview.content, bundle, allowAccessionCollisions: extendCollisions });
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  const reviewPlanBindings = () => {
    if (planLocked || planDirty || !planReview || inputOperation.current
      || workflow.commands.getSnapshot().mode !== 'idle') return;
    const bindings = planReview.review.genomes.flatMap(source => {
      const target = rebindTargets[source.contentId];
      return target && target !== source.contentId ? [{ fromContentId: source.contentId, toContentId: target }] : [];
    });
    if (!bindings.length) { setError('Choose at least one new genome for the recipe.'); return; }
    void changePlan({ type: 'plan-rebind', content: planReview.content, name: rebindName, bindings }, true);
  };
  const preparePlanGenomes = async () => {
    if (planLocked || planDirty || !planReview || inputOperation.current
      || workflow.commands.getSnapshot().mode !== 'idle') return;
    const context = planReview.review.plan.context;
    if (!context || typeof context !== 'object' || Array.isArray(context) || typeof context.bundle !== 'string') {
      setError('The reviewed command plan has no captured genome bundle.'); return;
    }
    const expected = planReview.review.genomes.map(source => source.contentId).sort();
    const controller = new AbortController(); inputOperation.current = controller;
    setInputBusy(true); setError(null); setPlanNotice('Reading the captured plan genomes for import review.');
    try {
      const parsed = await runResearchWorker({ type: 'parse',
        input: { name: 'workflow-plan-genomes.json', text: context.bundle } }, controller.signal);
      if (inputOperation.current !== controller || controller.signal.aborted) return;
      if (parsed.type !== 'parsed') throw new Error('Expected parsed command plan genomes.');
      const actual = parsed.result.genomes.map(source => source.phage.localGenome?.contentId).sort();
      if (actual.length !== expected.length || actual.some((id, index) => id !== expected[index])) {
        throw new Error('Parsed genomes do not match the reviewed plan inputs.');
      }
      setReview(parsed.result); setCollisions(false);
      setPlanNotice('Captured plan genomes are ready for review. Choose Add workflow genomes below to make them available to the forms.');
    } catch (cause) {
      if (inputOperation.current === controller && !controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : 'Captured plan genomes could not be read.');
        setPlanNotice('Import preparation failed. The preceding genome review and completed outputs are unchanged.');
      }
    } finally {
      if (inputOperation.current === controller) { inputOperation.current = null; setInputBusy(false); }
    }
  };
  const recordPlan = () => {
    if (planLocked || planDirty || !planReview || !planReview.review.plan.commands.length) return;
    inputOperation.current?.abort(); const controller = new AbortController(); inputOperation.current = controller;
    setInputBusy(true); setError(null); setPlanNotice('Computing the reviewed plan from its embedded inputs. The previous completed output remains available.');
    const content = planReview.content;
    const task = runResearchWorker({ type: 'plan-record', content }, controller.signal);
    void task.then(output => {
      if (inputOperation.current !== controller || controller.signal.aborted) return;
      if (output.type !== 'plan-recorded') throw new Error('Expected a complete recorded command plan.');
      setPlanRun(output.result); setPlanRunContent(content);
      setPlanNotice('Every planned command completed. These fresh outputs form a new baseline; load the recorded workflow and replay it to verify the results.');
    }).catch(cause => {
      if (inputOperation.current === controller && !controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : 'Command plan failed.');
        setPlanNotice('The plan produced no complete output. The last completed plan output was not replaced.');
      }
    }).finally(() => {
      if (inputOperation.current === controller) { inputOperation.current = null; setInputBusy(false); }
    });
  };
  const loadPlannedWorkflow = async () => {
    if (busy || active || !planRun) return;
    inputOperation.current?.abort(); const controller = new AbortController(); inputOperation.current = controller;
    setInputBusy(true); setError(null);
    try {
      const reviewed = await workflow.loadResultsAndReview(planRun.allResultsJson, controller.signal);
      if (inputOperation.current !== controller || controller.signal.aborted) return;
      setName(workflow.commands.getSnapshot().tape.name); setReview(reviewed.inputs); setCollisions(false);
      setArchiveReview({ content: planRun.allResultsJson, archive: reviewed.archive, repetitions: reviewed.repetitions, records: reviewed.records });
      setArchiveExecution(''); setArchiveSaveSource('loaded');
      setResultNotice('Fresh plan outputs loaded for review. Add the bundled genomes, then replay and verify all results.');
    } catch (cause) {
      if (inputOperation.current === controller && !controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Computed workflow could not be loaded.');
    } finally {
      if (inputOperation.current === controller) { inputOperation.current = null; setInputBusy(false); }
    }
  };
  const loadResults = async (file: File | undefined) => {
    if (!file || busy || active) return;
    inputOperation.current?.abort(); const controller = new AbortController(); inputOperation.current = controller;
    setInputBusy(true); setError(null);
    try {
      const content = await readWorkflowResultsFile(file, controller.signal);
      if (inputOperation.current !== controller || controller.signal.aborted) return;
      const reviewed = await workflow.loadResultsAndReview(content, controller.signal);
      if (inputOperation.current !== controller || controller.signal.aborted) return;
      setName(workflow.commands.getSnapshot().tape.name); setReview(reviewed.inputs); setCollisions(false);
      setArchiveReview({ content, archive: reviewed.archive, repetitions: reviewed.repetitions, records: reviewed.records });
      setArchiveExecution(''); setArchiveSaveSource('loaded');
      setResultNotice('Archive integrity and source parsing passed. No commands ran; numerical verification is still required.');
    } catch (cause) {
      if (inputOperation.current === controller && !controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Complete results could not be read.');
    } finally {
      if (inputOperation.current === controller) { inputOperation.current = null; setInputBusy(false); }
    }
  };
  const replayComplete = (verifyArchive: boolean) => {
    if (busy || active || (verifyArchive && !archiveReview)) return;
    inputOperation.current?.abort(); const controller = new AbortController(); inputOperation.current = controller;
    setInputBusy(true); setError(null); setResultNotice('Recomputing all commands. The previous complete run remains available.');
    // Claim execution within the click; unmount/cancel cannot race a queued job.
    const task = verifyArchive ? workflow.verifyCompleteResults(archiveReview!.content, controller.signal)
      : workflow.replayWithResults(repetitions.trim() ? Number(repetitions) : NaN, controller.signal);
    void task.then(() => {
      if (inputOperation.current === controller && !controller.signal.aborted) setResultNotice('Every command completed and its numerical output was verified. Complete results are ready to inspect or export.');
    }).catch(cause => {
      if (inputOperation.current === controller && !controller.signal.aborted) {
        setError(workflow.commands.getSnapshot().error ?? (cause instanceof Error ? cause.message : String(cause)));
        setResultNotice('The run did not produce a complete archive. The preceding complete run was not replaced.');
      }
    }).finally(() => {
      if (inputOperation.current === controller) { inputOperation.current = null; setInputBusy(false); }
    });
  };
  const loadReference = async (file: File | undefined) => {
    if (!file || formLocked) return;
    inputOperation.current?.abort();
    const controller = new AbortController(); inputOperation.current = controller;
    setInputBusy(true); setError(null);
    try {
      const text = await readLocalTextFile(file, 10 * 1024 * 1024, controller.signal);
      if (inputOperation.current !== controller || controller.signal.aborted) return;
      // Reuse the canonical command validator for the draft envelope. Source
      // counts are not trusted here; the numerical worker recounts before use.
      researchReferenceCodonParameters(selected, text, null, referenceZeroPolicy);
      const kind = JSON.parse(text).format === 'phage-explorer-analysis' ? 'corpus' : 'counts';
      setCodonReference({ text, name: file.name, kind });
    } catch (cause) {
      if (inputOperation.current === controller && !controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Reference input could not be read.');
    } finally { if (inputOperation.current === controller) { inputOperation.current = null; setInputBusy(false); } }
  };
  const loadSpacerLibrary = async (file: File | undefined) => {
    if (!file || formLocked) return;
    inputOperation.current?.abort();
    const controller = new AbortController(); inputOperation.current = controller;
    setInputBusy(true); setError(null);
    try {
      const text = await readLocalTextFile(file, SPACER_LIMITS.libraryBytes, controller.signal);
      if (inputOperation.current !== controller || controller.signal.aborted) return;
      const library = parseSpacerLibrary(text);
      setSpacerLibrary({ text, name: file.name, library }); setSpacerHost(''); setSpacerMismatches('0');
    } catch (cause) {
      if (inputOperation.current === controller && !controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Spacer library could not be read.');
    } finally { if (inputOperation.current === controller) { inputOperation.current = null; setInputBusy(false); } }
  };
  const view = (): ResearchView => ({ contentId: selected, geneId: gene === 'all' ? null : Number(gene), scrollPosition: position.trim() ? Number(position) : NaN, viewMode: mode, readingFrame: frame });
  const restoreLocal = async (content: string, signal: AbortSignal) => {
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    inputOperation.current?.abort(); const controller = new AbortController(); inputOperation.current = controller;
    const abort = () => controller.abort(); signal.addEventListener('abort', abort, { once: true });
    setInputBusy(true); setError(null); setReview(null);
    try {
      const parsed = await workflow.loadAndReview(content, controller.signal);
      if (inputOperation.current !== controller || controller.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      setName(workflow.commands.getSnapshot().tape.name); setCollisions(false); setReview(parsed); setArchiveReview(null);
    } finally {
      signal.removeEventListener('abort', abort);
      if (inputOperation.current === controller) { inputOperation.current = null; setInputBusy(false); }
    }
  };
  const restoreLocalResults = async (content: string, signal: AbortSignal) => {
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    inputOperation.current?.abort(); const controller = new AbortController(); inputOperation.current = controller;
    const abort = () => controller.abort(); signal.addEventListener('abort', abort, { once: true });
    setInputBusy(true); setError(null);
    try {
      const reviewed = await workflow.loadResultsAndReview(content, controller.signal);
      if (inputOperation.current !== controller || controller.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      setName(workflow.commands.getSnapshot().tape.name); setReview(reviewed.inputs); setCollisions(false);
      setArchiveReview({ content, archive: reviewed.archive, repetitions: reviewed.repetitions, records: reviewed.records });
      setArchiveExecution(''); setArchiveSaveSource('loaded');
      setResultNotice('Saved archive integrity and source parsing passed. Choose an execution to inspect. Numerical results have not been recomputed.');
    } finally {
      signal.removeEventListener('abort', abort);
      if (inputOperation.current === controller) { inputOperation.current = null; setInputBusy(false); }
    }
  };
  return <section aria-label="Saved research workflows" style={{ borderTop: '1px solid var(--color-border)', paddingTop: '1rem', display: 'grid', gap: '.7rem' }}>
    <h3>Saved research workflows</h3>
    <ResearchExperimentPanel disabled={busy} workflowActions={[
      { label: 'Run and record captured experiment', disabled: busy || !active,
        run: recordJson => {
          if (busy || workflow.commands.getSnapshot().mode !== 'recording') return;
          // Own the operation in this click so closing the panel cancels it.
          const task = workflow.commands.dispatch(ActionIds.ResearchReplayExperiment, { recordJson });
          invoke(() => task);
        } },
      { label: 'Add captured experiment to plan', disabled: !canAppendPlan,
        run: recordJson => { if (canAppendPlan && planReview) void changePlan({ type: 'plan-edit', content: planReview.content,
          edit: { kind: 'set-step', index: null, actionId: ActionIds.ResearchReplayExperiment, parametersText: JSON.stringify({ recordJson }) } }); } },
    ]} />
    <p>Compose captured standalone experiments with explicit navigation, complete genome comparisons, genomic signature PCA, annotation-order synteny, RNA pairing intervals, self/pairwise dot plots, restriction digests, mosaic reference similarity, sourced spacer comparisons, GC skew, repeats, reference-backed or illustrative single-genome CDS, multi-genome pangenomes and their linked phylogenies below. Save their private inputs and replay with fresh result verification. Actions in other panels are not recorded automatically. Import required query and reference genomes before starting genome actions; an experiment-only workflow needs no genome import. Nothing is uploaded.</p>
    <SavedResearchPanel kind="workflow" suggestedName={state.tape.name} disabled={busy || active}
      capture={state.tape.commands.length && !active ? workflow.commands.export : null} restore={restoreLocal} onActivityChange={setLibraryBusy} />
    <label>Workflow name <input value={name} disabled={busy || active} onChange={event => setName(event.target.value)} /></label>
    <div><button type="button" disabled={busy || active} onClick={() => invoke(() => { workflow.start(name); setArchiveReview(null); })}>Start workflow recording</button>
      <button type="button" disabled={busy || !active} onClick={() => invoke(workflow.commands.stop)}>Stop workflow recording</button>
      <button type="button" disabled={busy || active || !state.tape.commands.length} onClick={() => invoke(() => downloadString(workflow.commands.export(), 'research-workflow.json', 'application/json'))}>Export research workflow</button></div>
    <label>Load research workflow JSON <input type="file" accept=".json,application/json" disabled={busy || active} onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void load(file); }} /></label>
    <section aria-label="Command plan authoring" style={{ border: '1px solid var(--color-border)', padding: '.75rem', display: 'grid', gap: '.5rem' }}>
      <h4>Edit and run a command plan</h4>
      <p>A plan contains captured inputs and requested settings. Import a plan, start from your local genomes or captured experiments, or make an editable copy of the loaded recording.
        Edit and save the draft before computing a new baseline. Completed results retain the exact plan that produced them. Saved views are recorded without moving the explorer.</p>
      <SavedResearchPanel kind="command-plan" suggestedName={planReview?.review.plan.name ?? 'Editable command plan'}
        disabled={planLocked || planDirty} capture={planReview && !planDirty && !planLocked ? () => planReview.content : null}
        restore={loadPlan} onActivityChange={setLibraryBusy} />
      <label>Review command plan JSON (up to 10 MiB)
        <input type="file" accept=".json,application/json" disabled={planLocked || planDirty} onChange={event => {
          const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void loadPlan(file);
        }} /></label>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.5rem' }}>
        <button type="button" disabled={planLocked || planDirty} onClick={createPlan}>{genomes.length ? 'New plan from local genomes' : 'New experiment-only plan'}</button>
        <button type="button" disabled={planLocked || planDirty || !state.tape.commands.length} onClick={forkPlan}>Make editable copy of loaded workflow</button>
      </div>
      <p>Forking preserves the original recording and omits its output expectations from the new draft.
        Replaying the original still verifies its original results; computing the edited plan records a separate baseline.</p>
      {planReplacement && <section aria-label="Review plan replacement">
        <h5>{planReplacement.review.sourceRebinding ? 'Use this recipe with new genomes?' : 'Replace the editable plan?'}</h5>
        <p>Current: {planReview?.review.plan.name} · {planReview?.review.plan.commands.length} commands.</p>
        <p>Proposed: {planReplacement.review.plan.name} · {planReplacement.review.plan.commands.length} commands · {planReplacement.review.genomes.length} captured genomes.</p>
        {planReplacement.review.sourceRebinding && <div data-testid="workflow-plan-bindings-review">
          <p>These replacements apply together. Original source files, analysis settings and embedded references remain captured. Computing this draft will create new results.</p>
          <ul aria-label="Reviewed source bindings">{planReplacement.review.sourceRebinding.bindings.map(binding => <li key={binding.fromContentId}>
            {planReview?.review.genomes.find(source => source.contentId === binding.fromContentId)?.accession}{' '}
            <code style={{ overflowWrap: 'anywhere' }}>{binding.fromContentId}</code> →{' '}
            {planReplacement.review.genomes.find(source => source.contentId === binding.toContentId)?.accession}{' '}
            <code style={{ overflowWrap: 'anywhere' }}>{binding.toContentId}</code>
          </li>)}</ul>
          <ol aria-label="Commands with new sources">{planReplacement.review.sourceRebinding.changedStepIndices.map(index => {
            const command = planReplacement.review.plan.commands[index];
            return <li key={index}>Step {index + 1}: {ActionRegistry[command.actionId as keyof typeof ActionRegistry]?.title ?? command.actionId}</li>;
          })}</ol>
        </div>}
        <button type="button" disabled={busy || active} onClick={() => acceptPlan(planReplacement,
          'Reviewed replacement installed as an unexecuted draft. The loaded recording and completed outputs are unchanged.')}>{planReplacement.review.sourceRebinding ? 'Use recipe with new genomes' : 'Replace editable plan'}</button>{' '}
        <button type="button" disabled={busy || active} onClick={() => { setPlanReplacement(null); setPlanNotice('Kept the current editable plan. The proposed replacement was discarded.'); }}>Keep current plan</button>
      </section>}
      {planReview && <div data-testid="workflow-plan-review">
        <p><strong>{planReview.review.plan.name}</strong> · {planReview.review.plan.commands.length} requested commands · {planReview.review.genomes.length} embedded genomes.</p>
        <label>Command plan name <input value={planName} maxLength={120} disabled={planLocked || planStepEdit !== null}
          onChange={event => setPlanName(event.target.value)} /></label>{' '}
        <button type="button" disabled={planLocked || planStepEdit !== null || planName === planReview.review.plan.name}
          onClick={() => editPlan({ kind: 'rename', name: planName })}>Apply plan name</button>{' '}
        <button type="button" disabled={planLocked || planStepEdit !== null || planName === planReview.review.plan.name}
          onClick={() => { setPlanName(planReview.review.plan.name); setError(null); }}>Discard name edit</button>
        <ul aria-label="Command plan genomes">{planReview.review.genomes.map(source => <li key={source.contentId}>
          {source.accession} · {source.bases} bases · {source.mappedFeatures} mapped features · <code style={{ overflowWrap: 'anywhere' }}>{source.contentId}</code>
        </li>)}</ul>
        <section aria-label="Extend captured plan inputs">
          <h5>Add samples or references to this plan</h5>
          <p>Append currently imported genomes to the editable plan. Exact duplicates are skipped; old sources and commands keep their content IDs.
            Edit or add analysis steps to include the new genomes. Existing computed results remain associated with their original plan.</p>
          <label><input type="checkbox" checked={extendCollisions} disabled={planLocked || planDirty}
            onChange={event => setExtendCollisions(event.target.checked)} /> Keep distinct plan inputs when accessions match. Existing sources are never replaced.</label>{' '}
          <button type="button" disabled={planLocked || planDirty || !genomes.length} onClick={extendPlanInputs}>Add imported genomes to editable plan</button>
          <p>{genomes.length} imported genomes available to append. Import or capture additional genomes above before extending this plan.</p>
        </section>
        <details aria-label="Reuse plan with new genomes">
          <summary>Reuse these commands with different genomes</summary>
          <p>Choose a replacement for each source you want to change. Add new genomes to this plan above first.
            Review the affected commands before accepting the new draft, then compute it to create a new baseline.</p>
          <fieldset disabled={planLocked || planDirty} style={{ display: 'grid', gap: '.5rem' }}>
            <legend>Choose new recipe sources</legend>
            <label>Recipe copy name <input value={rebindName} maxLength={120} onChange={event => setRebindName(event.target.value)} /></label>
            {planReview.review.genomes.map(source => <label key={source.contentId}>
              Replace {source.accession} ({source.bases} bases · {source.contentId.slice(0, 12)}){' '}
              <select value={rebindTargets[source.contentId] ?? ''} data-source-id={source.contentId}
                aria-label={`New genome for ${source.accession} (${source.contentId.slice(0, 12)})`}
                onChange={event => {
                  const target = event.target.value;
                  setRebindTargets(previous => ({ ...previous, [source.contentId]: target }));
                }}>
                <option value="">Keep this source</option>
                {planReview.review.genomes.filter(target => target.contentId !== source.contentId).map(target =>
                  <option key={target.contentId} value={target.contentId}>{target.accession} · {target.bases} bases · {target.contentId.slice(0, 12)}</option>)}
              </select>
            </label>)}
            <p>Replacements keep analysis settings and embedded references. Genome-specific CDS selections and intervals need explicit target edits before reuse;
              review identifies any blocked step. Captured standalone experiments retain their own original inputs.</p>
            <button type="button" disabled={planLocked || planDirty || !rebindName.trim()
              || !Object.values(rebindTargets).some(Boolean) || !planReview.review.plan.commands.length}
              onClick={reviewPlanBindings}>Review new source bindings</button>
          </fieldset>
        </details>
        <button type="button" disabled={planLocked || planDirty || !planReview.review.genomes.length} onClick={() => { void preparePlanGenomes(); }}>
          Prepare plan genomes for import
        </button>
        <p>If captured inputs are missing from the forms, prepare them and choose Add workflow genomes below. This imports the exact plan inputs without computing the plan.</p>
        <ol aria-label="Planned workflow commands">{planReview.review.plan.commands.map((command, index) => <li key={index}>
          {ActionRegistry[command.actionId as keyof typeof ActionRegistry]?.title ?? command.actionId}
          <details><summary>Requested parameters</summary><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '12rem', overflow: 'auto' }}>
            {JSON.stringify(command.parameters, (key, value: unknown) => (key === 'referenceText' || key === 'libraryText' || key === 'recordJson') && typeof value === 'string'
              ? `[${value.length} embedded characters; preserved in the original plan]` : value, 2)}
          </pre></details>
          <div role="group" aria-label={`Edit plan step ${index + 1}`} style={{ display: 'flex', flexWrap: 'wrap', gap: '.5rem', marginBottom: '.5rem' }}>
            <button type="button" disabled={planLocked || planDirty} onClick={() => {
              setPlanStepEdit({ index, actionId: command.actionId, parametersText: JSON.stringify(command.parameters, null, 2) }); setError(null);
            }}>Edit step {index + 1}</button>
            <button type="button" disabled={planLocked || planDirty || planReview.review.plan.commands.length >= COMMAND_LIMITS.commands}
              onClick={() => editPlan({ kind: 'duplicate-step', index })}>Duplicate step {index + 1}</button>
            <button type="button" disabled={planLocked || planDirty || index === 0}
              onClick={() => editPlan({ kind: 'move-step', index, direction: -1 })}>Move step {index + 1} up</button>
            <button type="button" disabled={planLocked || planDirty || index === planReview.review.plan.commands.length - 1}
              onClick={() => editPlan({ kind: 'move-step', index, direction: 1 })}>Move step {index + 1} down</button>
            <button type="button" disabled={planLocked || planDirty} onClick={() => editPlan({ kind: 'remove-step', index })}>Remove step {index + 1}</button>
          </div>
        </li>)}</ol>
        {planStepEdit && <fieldset disabled={planLocked} aria-label="Command plan step editor" style={{ display: 'grid', gap: '.5rem' }}>
          <legend>{planStepEdit.index === null ? 'Append a command' : `Edit step ${planStepEdit.index + 1}`}</legend>
          <label>Plan command action <select value={planStepEdit.actionId} onChange={event => {
            const actionId = event.target.value;
            setPlanStepEdit(previous => previous ? { ...previous, actionId } : null);
          }}>{Object.values(workflow.ids).filter((id): id is string => typeof id === 'string').map(id =>
            <option key={id} value={id}>{ActionRegistry[id as keyof typeof ActionRegistry]?.title ?? id} ({id})</option>)}</select></label>
          <label>Plan command parameters (JSON) <textarea rows={10} spellCheck={false} value={planStepEdit.parametersText}
            maxLength={COMMAND_LIMITS.bytes} onChange={event => {
              const parametersText = event.target.value;
              setPlanStepEdit(previous => previous ? { ...previous, parametersText } : null);
            }} style={{ width: '100%', fontFamily: 'var(--font-mono)' }} /></label>
          <p>Use the selected action's explicit parameters and the captured genome IDs above. Duplicate a step to reuse its settings.
            Embedded references stay in the parameters. The complete draft is validated before any edit is accepted.</p>
          <div><button type="button" onClick={() => editPlan({ kind: 'set-step', ...planStepEdit })}>Validate and save command</button>{' '}
            <button type="button" onClick={() => { setPlanStepEdit(null); setError(null); setPlanNotice('Command edit discarded. The accepted draft and completed outputs are unchanged.'); }}>Discard command edit</button></div>
        </fieldset>}
        {!planReview.review.plan.commands.length && <p>This is an empty draft. Add commands before running it.</p>}
        {planDirty && <p role="status">Apply or discard the current edit before exporting, computing or replacing this plan.</p>}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.5rem' }}>
          <button type="button" disabled={planLocked || planDirty || planReview.review.plan.commands.length >= COMMAND_LIMITS.commands} onClick={() => {
            const first = planReview.review.genomes[0];
            setPlanStepEdit({ index: null, actionId: first ? ActionIds.NavGoto : ActionIds.ResearchReplayExperiment,
              parametersText: JSON.stringify(first
                ? { contentId: first.contentId, geneId: null, viewMode: 'dna', readingFrame: 0, scrollPosition: 0 }
                : { recordJson: '' }, null, 2) }); setError(null);
          }}>Append command</button>
          <button type="button" disabled={planLocked || planDirty} onClick={() => invoke(() => downloadString(planReview.content, 'research-command-plan.json', 'application/json'))}>Export editable command plan</button>
          <button type="button" disabled={planLocked || planDirty || !planReview.review.plan.commands.length} onClick={recordPlan}>Compute command plan</button>
        </div>
      </div>}
      <button type="button" disabled={!inputBusy} onClick={cancel}>Cancel current work</button>
      <p role="status" data-testid="workflow-plan-status">{planNotice}</p>
      {planRun && <div data-testid="workflow-plan-output">
        <p>Completed plan: <strong>{planRun.report.name}</strong> · {planRun.report.completed} commands. These are newly recorded outputs, pending replay verification.</p>
        <p data-testid="workflow-plan-output-identity">{planRunContent === planReview?.content
          ? 'These outputs belong to the accepted draft shown above.'
          : 'The draft has changed since this computation. These outputs belong to the earlier plan; compute the edited draft for new results.'}
          {planDirty && ' The current form edit has not been applied.'}</p>
        <ol aria-label="Computed plan outputs">{planRun.report.steps.map(step => <li key={step.execution}>
          Step {step.step}: {step.analysis?.method.id ?? 'Saved view'}{step.analysis ? ` · result ${step.analysis.resultId.slice(0, 12)}` : ''}
        </li>)}</ol>
        <button type="button" disabled={busy} onClick={() => invoke(() => downloadString(planRun.tapeJson, 'computed-research-workflow.json', 'application/json'))}>Export computed workflow</button>
        <button type="button" disabled={busy} onClick={() => invoke(() => downloadString(planRun.allResultsJson, 'computed-workflow-results.json', 'application/json'))}>Export all computed results</button>
        <button type="button" disabled={busy || active} onClick={() => { void loadPlannedWorkflow(); }}>Load computed workflow for replay</button>
        <p>Both exports retain the original private genome bundle and reference inputs. No data is uploaded or saved to browser storage automatically.</p>
      </div>}
    </section>
    {review && review.genomes.length > 0 && <div><p>{review.genomes.length} bundled genomes validated. Adding them is separate from running any recorded command.</p>
      <label><input type="checkbox" checked={collisions} onChange={event => setCollisions(event.target.checked)} /> Keep distinct records with matching accessions</label>
      <button type="button" disabled={busy || active} onClick={() => invoke(() => { useLocalGenomes.getState().add(review, collisions, usePhageStore.getState().phages); setReview(null); })}>Add workflow genomes</button></div>}
    {planReview && <p>Use the forms below to add steps to <strong>{planReview.review.plan.name}</strong> without running them.
      Every selected genome must belong to that plan's captured inputs. Choose <strong>Compute command plan</strong> when ready.
      The original recording and completed results stay available.</p>}
    <fieldset disabled={formLocked || !genome} style={{ display: 'grid', gap: '.5rem' }}><legend>Configure content-bound commands</legend>
      <label htmlFor="workflow-genome">Workflow genome</label><select id="workflow-genome" value={selected} onChange={event => { setSelected(event.target.value); setGene('all'); setPosition('0'); setRepeatTopology('linear'); }}>
        {genomes.map(g => <option key={g.phage.id} value={g.phage.localGenome!.contentId}>{g.phage.name}</option>)}</select>
      <label htmlFor="workflow-cds">Workflow CDS</label><select id="workflow-cds" value={gene} onChange={event => { setGene(event.target.value); const g = genome?.phage.genes.find(g => g.id === Number(event.target.value)); if (g) setPosition(String(mode === 'aa' ? Math.floor(g.startPos / 3) : g.startPos)); }}>
        <option value="all">All supported CDS</option>{genome?.phage.genes.filter(g => g.type === 'CDS').map(g => <option key={g.id} value={g.id}>{g.locusTag ?? g.name ?? `CDS ${g.id}`} · {g.qualifiers?._location ? String(g.qualifiers._location) : `${g.startPos}–${g.endPos}`}</option>)}</select>
      <label>Workflow position (0-based view coordinate) <input type="number" min={0} max={Math.max(0, (mode === 'aa' ? Math.ceil((genome?.sequence.length ?? 1) / 3) : genome?.sequence.length ?? 1) - 1)} value={position} onChange={event => setPosition(event.target.value)} /></label>
      <p>Positions are base offsets in DNA/dual views and residue offsets in amino-acid view. CDS extraction uses the recorded annotation, independently of the displayed frame.</p>
      <label htmlFor="workflow-mode">Workflow view mode</label><select id="workflow-mode" value={mode} onChange={event => setMode(event.target.value as ResearchView['viewMode'])}><option value="dna">DNA</option><option value="aa">Amino acids</option><option value="dual">Dual</option></select>
      <label htmlFor="workflow-frame">Workflow reading frame</label><select id="workflow-frame" value={frame} onChange={event => setFrame(Number(event.target.value) as ResearchView['readingFrame'])}>{[0, 1, 2, -1, -2, -3].map(value => <option key={value} value={value}>{value}</option>)}</select>
      <button type="button" disabled={!active} onClick={() => invoke(() => workflow.commands.dispatch(ActionIds.NavGoto, analysisJson(view())))}>Apply and record view</button>
      {appendPlanButton('saved view', ActionIds.NavGoto, genome ? view : null)}
      <label>Workflow minimum repeat arm <input type="number" min={4} max={256} value={minimum} onChange={event => setMinimum(event.target.value)} /></label>
      <label>Workflow maximum repeat gap <input type="number" min={0} max={100000} value={gap} onChange={event => setGap(event.target.value)} /></label>
      <button type="button" disabled={!active} onClick={() => invoke(() => workflow.commands.dispatch(ActionIds.OverlayRepeats, { contentId: selected, minLength: minimum.trim() ? Number(minimum) : NaN, maxGap: gap.trim() ? Number(gap) : NaN }))}>Run and record repeats</button>
      <label>Workflow exact pair limit <input type="number" min={1} max={20000} value={pairLimit} onChange={event => setPairLimit(event.target.value)} /></label>
      <label htmlFor="workflow-repeat-topology">Exact repeat input topology</label>
      <select id="workflow-repeat-topology" value={repeatTopology} onChange={event => setRepeatTopology(event.target.value as typeof repeatTopology)}>
        <option value="linear">Linear or partial sequence (do not join ends)</option>
        <option value="circular">I assert this input is a complete circular molecule</option>
      </select>
      <p>Circular mode joins the sequence ends and searches origin-crossing arms using the shorter spacer arc. Do not use it for a linear molecule or a partial assembly.
        Known linear source annotations cannot be overridden. For unknown topology, circular mode is an explicit assumption.
        This choice applies only to exact pairs, is recorded explicitly, and resets when the selected genome changes.</p>
      <p>Exact pairs use the chosen arm length as a fixed length and visit every eligible direct/inverted partner. Arms cannot overlap; ambiguous bases can occur only in the spacer. Result limits return an explicitly marked prefix. Legacy repeat overview above remains sampled and browser-bound.</p>
      {exactRepeatDraft.error && <p>{exactRepeatDraft.error}</p>}
      <button type="button" disabled={busy || !active || !genome || !exactRepeatDraft.options} onClick={() => {
        if (busy || !active || !genome || !exactRepeatDraft.options) return;
        const parameters = { contentId: selected, method: 'exact-pairs', ...exactRepeatDraft.options };
        // Claim execution immediately: unmount/cancel cannot race a queued start.
        const task = workflow.commands.dispatch(ActionIds.OverlayRepeats, parameters);
        invoke(() => task);
      }}>Run and record exact repeat pairs</button>
      {appendPlanButton('exact repeat pairs', ActionIds.OverlayRepeats, exactRepeatDraft.options
        ? () => ({ contentId: selected, method: 'exact-pairs', ...exactRepeatDraft.options }) : null)}
      <button type="button" disabled={!active} onClick={() => invoke(() => workflow.commands.dispatch(ActionIds.OverlayCodonAdaptation, { contentId: selected, geneId: gene === 'all' ? null : Number(gene) }))}>Run and record CDS analysis</button>
      {appendPlanButton('illustrative CDS analysis', ActionIds.OverlayCodonAdaptation,
        genome ? () => ({ contentId: selected, geneId: gene === 'all' ? null : Number(gene) }) : null)}
      <p>The CDS button above uses the existing illustrative host model. It is not the reference-backed command below.</p>
    </fieldset>
    <fieldset disabled={formLocked || !genome} style={{ display: 'grid', gap: '.5rem' }}><legend>Record portable dot plots</legend>
      <p>Row/Y: {genome?.phage.name ?? 'select a workflow genome above'}. Column/X is chosen below, in that order. Linear windows are sampled even for circular input; a dot plot is not an alignment or an exhaustive repeat annotation.</p>
      <label htmlFor="workflow-dot-comparison">Workflow dot-plot comparison</label>
      <select id="workflow-dot-comparison" value={dotComparison} onChange={event => setDotComparison(event.target.value)}>
        <option value="">Self plot (single input)</option>
        {dotComparison && !genomes.some(g => g.phage.localGenome?.contentId === dotComparison) && <option value={dotComparison}>Unavailable comparison — choose an input</option>}
        {genomes.map(g => <option key={g.phage.id} value={g.phage.localGenome!.contentId}>{g.phage.name} · {g.phage.localGenome!.contentId.slice(0, 12)}</option>)}
      </select>
      <label>Workflow dot-plot bins <input type="number" min={1} max={200} value={dotBins} onChange={event => setDotBins(event.target.value)} /></label>
      <label>Workflow dot-plot window (bp) <input type="number" min={1} max={5000000} value={dotWindow} onChange={event => setDotWindow(event.target.value)} /></label>
      <p>Both settings are explicit in the recording; the window must fit each selected sequence. Selecting the same genome on both axes creates an explicit two-input control. Ambiguous bases retain their coordinates and never count as matching evidence.</p>
      {dotDraft.error && <p>{dotDraft.error}</p>}
      <button type="button" disabled={busy || !active || !dotDraft.parameters} onClick={() => {
        if (busy || !active || !dotDraft.parameters) return;
        const task = workflow.commands.dispatch(ActionIds.OverlayDotPlot, analysisJson(dotDraft.parameters));
        invoke(() => task);
      }}>Run and record dot plot</button>
      {appendPlanButton('dot plot', ActionIds.OverlayDotPlot, dotDraft.parameters ? () => dotDraft.parameters : null)}
    </fieldset>
    <fieldset disabled={formLocked || !genome} style={{ display: 'grid', gap: '.5rem' }}><legend>Record complete genome comparisons</legend>
      <p>Genome A: {genome?.phage.name ?? 'select a workflow genome above'}. Choose genome B explicitly. Input order, complete bases and captured annotations are retained; the same genome in both roles is a self-comparison control.</p>
      <label htmlFor="workflow-comparison-genome">Workflow comparison genome B</label>
      <select id="workflow-comparison-genome" value={comparisonId} onChange={event => setComparisonId(event.target.value)}>
        <option value="">Choose captured genome B</option>
        {comparisonId && !genomes.some(item => item.phage.localGenome?.contentId === comparisonId) && <option value={comparisonId}>Unavailable genome B — choose an input</option>}
        {genomes.map(item => <option key={item.phage.localGenome!.contentId} value={item.phage.localGenome!.contentId}>{item.phage.name} · {item.phage.localGenome!.contentId.slice(0, 12)}</option>)}
      </select>
      <label>Workflow comparison k-mer sizes <input value={comparisonKmers} onChange={event => setComparisonKmers(event.target.value)} /></label>
      <label>Workflow exact edit-distance limit (bp) <input type="number" min={0} max={10000} value={comparisonExact} onChange={event => setComparisonExact(event.target.value)} /></label>
      <label>Workflow sampled edit window (bp) <input type="number" min={1} max={2000} value={comparisonWindow} onChange={event => setComparisonWindow(event.target.value)} /></label>
      <label>Workflow sampled edit window count <input type="number" min={1} max={100} value={comparisonCount} onChange={event => setComparisonCount(event.target.value)} /></label>
      <p>Use 1–8 distinct comma-separated k-mer sizes from 1 to 31. Edit distance above the explicit limit is estimated from sampled windows, with operation counts unavailable. The separate bounded exact alignment reports its own availability. Null codon counts use sequence frame zero; this does not infer coding genes. Genome resemblance and shared gene names do not establish homology.</p>
      {comparisonDraft.error && <p>{comparisonDraft.error}</p>}
      <button type="button" disabled={busy || !active || !comparisonDraft.parameters} onClick={() => {
        if (busy || !active || !comparisonDraft.parameters) return;
        const task = workflow.commands.dispatch(ActionIds.OverlayComparison, analysisJson(comparisonDraft.parameters));
        invoke(() => task);
      }}>Run and record complete comparison</button>
      {appendPlanButton('genome comparison', ActionIds.OverlayComparison, comparisonDraft.parameters ? () => comparisonDraft.parameters : null)}
    </fieldset>
    <fieldset disabled={formLocked || !genome} style={{ display: 'grid', gap: '.5rem' }}><legend>Record annotation-order synteny</legend>
      <p>Query: {genome?.phage.name ?? 'select a workflow genome above'}. Compare the exact captured annotation rows in their original order.
        Both inputs need annotations; FASTA alone supplies none. Selecting the same source in both roles is an explicit control.</p>
      <label htmlFor="workflow-synteny-reference">Workflow synteny reference</label>
      <select id="workflow-synteny-reference" value={syntenyId} onChange={event => setSyntenyId(event.target.value)}>
        <option value="">Choose captured reference annotations</option>
        {syntenyId && !genomes.some(item => item.phage.localGenome?.contentId === syntenyId) && <option value={syntenyId}>Unavailable reference — choose an input</option>}
        {genomes.map(item => <option key={item.phage.localGenome!.contentId} value={item.phage.localGenome!.contentId}>
          {item.phage.name} · {item.phage.genes.length} annotations · {item.phage.localGenome!.contentId.slice(0, 12)}
        </option>)}
      </select>
      <p>The fixed annotation-name/domain matching settings are recorded with each command. Results describe annotation similarity and order;
        they do not establish sequence homology or validated rearrangements. At most 2,000 rows per source and 500,000 comparison cells are supported.</p>
      {syntenyDraft.error && <p>{syntenyDraft.error}</p>}
      <button type="button" disabled={busy || !active || !syntenyDraft.parameters} onClick={() => {
        if (busy || !active || !syntenyDraft.parameters) return;
        const task = workflow.commands.dispatch(ActionIds.OverlaySynteny, analysisJson(syntenyDraft.parameters));
        invoke(() => task);
      }}>Run and record annotation synteny</button>
      {appendPlanButton('annotation synteny', ActionIds.OverlaySynteny, syntenyDraft.parameters ? () => syntenyDraft.parameters : null)}
    </fieldset>
    <fieldset disabled={formLocked || !genome} style={{ display: 'grid', gap: '.5rem' }}><legend>Record restriction digests</legend>
      <p>Input: {genome?.phage.name ?? 'select a workflow genome above'}. Ideal complete digestion only, not measured gel mobility, partial digestion or methylation sensitivity.</p>
      <label>Workflow digest enzymes <input value={digestNames} onChange={event => setDigestNames(event.target.value)} /></label>
      <details><summary>Bundled enzyme names</summary><p>{RESTRICTION_ENZYMES.map(enzyme => enzyme.name).join(', ')}</p></details>
      <p>Use exact comma-separated names, or enter none for an explicit uncut control. Enzyme definitions are retained in each analysis; changed definitions stop replay verification.</p>
      <label>Workflow digest topology <select value={digestTopology} onChange={event => setDigestTopology(event.target.value as typeof digestTopology)}>
        <option value="">Choose explicitly</option><option value="linear">Linear</option><option value="circular">Complete circular molecule</option>
      </select></label>
      <p>Topology must agree with known source metadata. For unknown source topology this is an explicit assumption, not an inferred property. Choose again after changing the workflow genome.</p>
      {digestDraft.error && <p>{digestDraft.error}</p>}
      <button type="button" disabled={busy || !active || !digestDraft.parameters} onClick={() => {
        if (busy || !active || !digestDraft.parameters) return;
        const task = workflow.commands.dispatch(ActionIds.OverlayGel, analysisJson(digestDraft.parameters));
        invoke(() => task);
      }}>Run and record restriction digest</button>
      {appendPlanButton('restriction digest', ActionIds.OverlayGel, digestDraft.parameters ? () => digestDraft.parameters : null)}
    </fieldset>
    <fieldset disabled={formLocked || !genome} style={{ display: 'grid', gap: '.5rem' }}><legend>Record mosaic reference similarity</legend>
      <p>Query: {genome?.phage.name ?? 'select a workflow genome above'}. Choose up to 30 other imported genomes below.
        Complete supplied sequences are stored once in the workflow bundle; each command records the selected content identities and all effective settings.</p>
      <div style={{ maxHeight: 180, overflowY: 'auto' }}>{genomes.filter(g => g.phage.localGenome!.contentId !== selected).map(g => {
        const id = g.phage.localGenome!.contentId;
        return <label key={id} style={{ display: 'block' }}><input type="checkbox" aria-label={`Workflow mosaic reference ${g.phage.name} ${id.slice(0, 12)}`}
          checked={mosaicIds.includes(id)} disabled={!mosaicIds.includes(id) && mosaicIds.length >= 30}
          onChange={event => setMosaicIds(current => event.target.checked ? [...current, id] : current.filter(value => value !== id))} />
          {g.phage.name} · {g.sequence.length.toLocaleString()} bp · {id.slice(0, 12)}</label>;
      })}</div>
      <p>{mosaicIds.length} reference genomes selected. {mosaicIds.length === 0
        ? 'An empty panel is an explicit no-evidence control; no catalogue reference will be substituted.'
        : `${mosaicDraft.bases.toLocaleString()} total query/reference bases; at most 5,000,000 are accepted without truncation.`}</p>
      <label>Workflow mosaic k-mer length <input type="number" min={1} max={16} value={mosaicK} onChange={event => setMosaicK(event.target.value)} /></label>
      <label>Workflow mosaic window (bp) <input type="number" min={200} max={5000000} value={mosaicWindow} onChange={event => setMosaicWindow(event.target.value)} /></label>
      <label>Workflow mosaic step (bp) <input type="number" min={100} max={5000000} value={mosaicStep} onChange={event => setMosaicStep(event.target.value)} /></label>
      <label>Workflow mosaic minimum similarity <input type="number" min={0} max={1} step={0.01} value={mosaicSimilarity} onChange={event => setMosaicSimilarity(event.target.value)} /></label>
      <label>Workflow mosaic maximum references <input type="number" min={1} max={30} value={mosaicMaximum} onChange={event => setMosaicMaximum(event.target.value)} /></label>
      <label>Workflow mosaic retained candidates per window <input type="number" min={1} max={30} value={mosaicTopN} onChange={event => setMosaicTopN(event.target.value)} /></label>
      <p>A lower maximum compares the first selected references in recorded label order and reports the omissions.
        Ambiguous DNA breaks k-mers. Tied, below-threshold and missing evidence remain distinct; reference switches do not establish recombination events or donors.</p>
      {mosaicDraft.error && <p>{mosaicDraft.error}</p>}
      <button type="button" disabled={busy || !active || !mosaicDraft.parameters} onClick={() => {
        if (busy || !active || !mosaicDraft.parameters) return;
        const task = workflow.commands.dispatch(ActionIds.OverlayMosaicRadar, analysisJson(mosaicDraft.parameters));
        invoke(() => task);
      }}>Run and record mosaic similarity</button>
      {appendPlanButton('mosaic similarity', ActionIds.OverlayMosaicRadar, mosaicDraft.parameters ? () => mosaicDraft.parameters : null)}
    </fieldset>
    <fieldset disabled={formLocked || !genome} style={{ display: 'grid', gap: '.5rem' }}><legend>Record sourced spacer comparisons</legend>
      <p>Query: {genome?.phage.name ?? 'select a workflow genome above'}. Import the same versioned host/array library used by the CRISPR spacer view.
        The exact library travels with each command; replay does not fetch references or follow a file path.</p>
      <label>Workflow spacer reference library JSON <input type="file" accept=".json,application/json" onChange={event => {
        const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void loadSpacerLibrary(file);
      }} /></label>
      {spacerLibrary && <p data-testid="workflow-spacer-draft">Draft reference: {spacerLibrary.library.name} · {spacerLibrary.name} ·
        {' '}{spacerLibrary.library.source.kind === 'demo' ? 'Synthetic demonstration library' : `${spacerLibrary.library.source.kind} source; attribution supplied by its author`} ·
        {' '}version {spacerLibrary.library.source.version} · {spacerLibrary.library.hosts.length} hosts · {spacerLibrary.library.spacers.length} spacer records.
        Loading does not run or record a comparison.</p>}
      <label>Workflow spacer host scope <select value={spacerHost} onChange={event => setSpacerHost(event.target.value)}>
        <option value="">All supplied hosts</option>
        {spacerLibrary?.library.hosts.map(host => <option key={host.id} value={host.id}>{host.name} · {host.strain} · {host.accession}</option>)}
      </select></label>
      <label>Workflow spacer genome topology <select value={spacerTopology} onChange={event => setSpacerTopology(event.target.value as SpacerGenome['topology'])}>
        <option value="unknown">Unknown — no origin-spanning comparisons</option>
        <option value="linear">Linear molecule or partial assembly</option>
        <option value="circular">I assert this is a complete circular molecule</option>
      </select></label>
      <label>Workflow spacer maximum substitutions <input type="number" min={0} max={5} value={spacerMismatches} onChange={event => setSpacerMismatches(event.target.value)} /></label>
      <p>Topology must agree with an explicit source annotation and resets when the selected genome changes.
        Unknown systems and missing PAM/seed rules remain unknown. No hit does not imply susceptibility; matches do not establish immunity.</p>
      {spacerDraft.error && <p data-testid="workflow-spacer-draft-error">{spacerDraft.error}</p>}
      <button type="button" disabled={busy || !active || !spacerDraft.parameters} onClick={() => {
        if (busy || !active || !spacerDraft.parameters) return;
        const task = workflow.commands.dispatch(ActionIds.OverlayCRISPR, analysisJson(spacerDraft.parameters));
        invoke(() => task);
      }}>Run and record spacer comparison</button>
      {appendPlanButton('spacer comparison', ActionIds.OverlayCRISPR, spacerDraft.parameters ? () => spacerDraft.parameters : null)}
      <p>Libraries are limited to 2 MiB. All recorded commands and embedded inputs together must fit the 10 MiB workflow limit.
        Search budgets fail explicitly without accepting a partial result.</p>
    </fieldset>
    <fieldset disabled={formLocked || !genome} style={{ display: 'grid', gap: '.5rem' }}><legend>Record RNA pairing intervals</legend>
      <p>Input: {genome?.phage.name ?? 'select a workflow genome above'}. Choose a genomic interval or one annotated CDS.
        Joined and reverse-strand CDS use their extracted transcript coordinates after codon_start.</p>
      <label>Workflow RNA source <select value={rnaGene} onChange={event => setRnaGene(event.target.value)}>
        <option value="genome">Genomic coordinates</option>
        {genome?.phage.genes.filter(item => item.type === 'CDS').map(item => <option key={item.id} value={item.id}>
          CDS {item.id}: {item.locusTag ?? item.name ?? 'unnamed'}
        </option>)}
      </select></label>
      <p>{rnaSource.target ? `${rnaSource.target.sequence.length.toLocaleString()} source bases; ${rnaGene === 'genome' ? 'forward genome' : 'CDS transcript'} coordinates.` : rnaSource.error}
        {' '}Select at most 6,000 bases. Shorter intervals may be required by the shared computation budget.</p>
      <label>Workflow RNA start (1-based) <input type="number" min={1} value={rnaControls.start}
        onChange={event => setRnaSettings({ ...rnaControls, start: event.target.value })} /></label>
      <label>Workflow RNA end (inclusive) <input type="number" min={1} value={rnaControls.end}
        onChange={event => setRnaSettings({ ...rnaControls, end: event.target.value })} /></label>
      <label>Workflow RNA strand <select value={rnaControls.strand} disabled={rnaGene !== 'genome'}
        onChange={event => setRnaSettings({ ...rnaControls, strand: event.target.value as '+' | '-' })}>
        <option value="+">Forward / transcript order</option><option value="-">Reverse complement of genomic interval</option>
      </select></label>
      <label>Workflow RNA window (bases) <input type="number" min={1} max={240} value={rnaControls.windowSize}
        onChange={event => setRnaSettings({ ...rnaControls, windowSize: event.target.value })} /></label>
      <label>Workflow RNA step (bases) <input type="number" min={1} max={6000} value={rnaControls.stepSize}
        onChange={event => setRnaSettings({ ...rnaControls, stepSize: event.target.value })} /></label>
      <label>Workflow RNA minimum loop (bases) <input type="number" min={0} max={30} value={rnaControls.minLoopSize}
        onChange={event => setRnaSettings({ ...rnaControls, minLoopSize: event.target.value })} /></label>
      <label><input type="checkbox" checked={rnaControls.allowWobble}
        onChange={event => setRnaSettings({ ...rnaControls, allowWobble: event.target.checked })} /> Allow GU wobble in workflow RNA folds</label>
      <label><input type="checkbox" checked={rnaControls.includeSynonymousStress} disabled={!rnaSource.target?.synonymousSupported}
        onChange={event => setRnaSettings({ ...rnaControls, includeSynonymousStress: event.target.checked })} /> Include workflow RNA synonymous sensitivity</label>
      <p>Synonymous sensitivity requires a supported table 1 or 11 CDS, an annotation-defined codon boundary, and no exceptional or pseudogene annotations.
        Unit-weight maximum pairing is a sequence score; it does not estimate energy, stability or biological function.</p>
      {rnaDraft.error && <p>{rnaDraft.error}</p>}
      <button type="button" disabled={busy || !active || !rnaDraft.parameters} onClick={() => {
        if (busy || !active || !rnaDraft.parameters) return;
        const task = workflow.commands.dispatch(ActionIds.OverlayRNAStructure, analysisJson(rnaDraft.parameters));
        invoke(() => task);
      }}>Run and record RNA pairing</button>
      {appendPlanButton('RNA pairing', ActionIds.OverlayRNAStructure, rnaDraft.parameters ? () => rnaDraft.parameters : null)}
    </fieldset>
    <fieldset disabled={formLocked || !genome} style={{ display: 'grid', gap: '.5rem' }}><legend>Record non-B DNA motif candidates</legend>
      <p>Query: {genome?.phage.name ?? 'select a workflow genome above'}. Scan the complete captured sequence with explicit G4, Z-DNA and inverted-repeat settings.</p>
      {NON_B_SETTINGS.map(field => <label key={field.key}>Workflow {field.label} <input type="number" min={field.min} max={field.max} step={field.step}
        value={nonBSettings[field.key]} onChange={event => setNonBSettings(before => ({ ...before, [field.key]: event.target.value }))} /></label>)}
      {nonBDraft.error && <p>{nonBDraft.error}</p>}
      <button type="button" disabled={busy || !active || !nonBDraft.parameters} onClick={() => {
        if (busy || !active || !nonBDraft.parameters) return;
        const task = workflow.commands.dispatch(ActionIds.OverlayNonBDNA, analysisJson(nonBDraft.parameters));
        invoke(() => task);
      }}>Run and record non-B DNA</button>
      {appendPlanButton('non-B DNA', ActionIds.OverlayNonBDNA, nonBDraft.parameters ? () => nonBDraft.parameters : null)}
      <p>These are sequence-based candidates, not observed DNA structures. The scan is linear, including for circular source annotations.
        Unresolved windows remain outside reported G4/Z-DNA coverage. Up to 1,000,000 bases and 20,000 combined candidates are supported;
        an excessive computation fails without accepting a partial result.</p>
    </fieldset>
    <fieldset disabled={formLocked || !genome} style={{ display: 'grid', gap: '.5rem' }}><legend>Record portable GC skew</legend>
      <p>Query: {genome?.phage.name ?? 'select a workflow genome above'}. Complete linear windows only; topology is not inferred from a circular annotation.</p>
      <label>Workflow GC-skew window (bp) <input type="number" min={1} max={1000000} value={gcWindow} onChange={event => setGcWindow(event.target.value)} /></label>
      <label>Workflow GC-skew step (bp) <input type="number" min={1} max={5000000} value={gcStep} onChange={event => setGcStep(event.target.value)} /></label>
      {gcDraft.error && <p>{gcDraft.error}</p>}
      <button type="button" disabled={busy || !active || !genome || !gcDraft.options} onClick={() => {
        if (busy || !active || !genome || !gcDraft.options) return;
        const task = workflow.commands.dispatch(ActionIds.OverlayGCSkew, { contentId: selected, ...gcDraft.options });
        invoke(() => task);
      }}>Run and record GC skew</button>
      {appendPlanButton('GC skew', ActionIds.OverlayGCSkew, gcDraft.options
        ? () => ({ contentId: selected, ...gcDraft.options }) : null)}
      <p>Portable experiments retain exact nucleotide counts and replay in the browser or CLI. At most 20,000 windows are retained; an excessive request fails before computation.
        Zero-GC windows remain unavailable. Sampled cumulative extrema are sequence-composition candidates, not experimentally identified replication sites.</p>
    </fieldset>
    <fieldset disabled={formLocked || !genome} style={{ display: 'grid', gap: '.5rem' }}><legend>Record reference-backed codon adaptation</legend>
      <p>Query: {genome?.phage.name ?? 'select a workflow genome above'}; CDS: {gene === 'all' ? 'all supported annotations' : gene}.
        Use the genome/CDS selection above. Coding frames come from annotations, not the displayed reading frame.</p>
      <label>Workflow codon reference JSON <input type="file" accept=".json,application/json" onChange={event => {
        const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void loadReference(file);
      }} /></label>
      {codonReference && <p data-testid="workflow-reference-draft">Draft reference: {codonReference.name} · {codonReference.kind === 'corpus' ? 'source-corpus experiment; source replay required at execution' : 'user-supplied integer counts'}.
        Loading only reads the reference; it does not execute or record a command.</p>}
      <p>Use count JSON, or export a source-reference experiment from Reference-backed codon adaptation above.
        A source experiment retains its original GenBank or embedded-FASTA GFF3 and CDS selection and is freshly recounted on every execution.
        No reference file path is followed during replay. The exact JSON travels with each command; the whole tape must still fit 10 MiB.</p>
      <label>Workflow reference zero-count replacement <select value={referenceZeroPolicy} onChange={event => setReferenceZeroPolicy(Number(event.target.value) as ZeroCountReplacement)}>
        <option value={0.5}>Replace reported zeros with 0.5</option><option value={0}>Keep true zero weights</option>
      </select></label>
      {referenceDraft.error && <p>{referenceDraft.error}</p>}
      <button type="button" disabled={busy || !active || !genome || !referenceDraft.parameters} onClick={() => {
        if (busy || !active || !genome || !referenceDraft.parameters) return;
        const task = workflow.commands.dispatch(ActionIds.OverlayCodonAdaptation, analysisJson(referenceDraft.parameters));
        invoke(() => task);
      }}>Run and record reference-backed CDS</button>
      {appendPlanButton('reference-backed CDS', ActionIds.OverlayCodonAdaptation, referenceDraft.parameters ? () => referenceDraft.parameters : null)}
      <p>Missing reference families and unsupported CDS remain unavailable, not zero or fabricated scores.
        CAI is a reference-relative sequence score, not expression, host range or infection probability.</p>
    </fieldset>
    <fieldset disabled={formLocked} style={{ display: 'grid', gap: '.5rem' }}><legend>Record genomic signature PCA</legend>
      <p>Select 3–256 imported genomes by content identity. The recipe records the entire chosen cohort and every PCA setting.
        Exact source files stay in the workflow bundle, so the same recipe can be reviewed and rebound to a different cohort.</p>
      <div style={{ maxHeight: 200, overflowY: 'auto' }}>{genomes.map(source => {
        const id = source.phage.localGenome!.contentId;
        const captured = !planReview || active || planReview.review.genomes.some(item => item.contentId === id);
        return <label key={id} style={{ display: 'block' }}><input type="checkbox"
          aria-label={`Workflow PCA genome ${source.phage.name} ${id.slice(0, 12)}`} data-pca-source-id={id}
          checked={signatureIds.includes(id)} disabled={!signatureIds.includes(id) && (!captured || signatureIds.length >= GENOMIC_SIGNATURE_LIMITS.genomes)}
          onChange={event => setSignatureIds(ids => event.target.checked ? [...ids, id] : ids.filter(value => value !== id))} />
          {source.phage.name} · {source.sequence.length.toLocaleString()} bp · {id.slice(0, 12)}{!captured && ' · add to captured plan inputs first'}
        </label>;
      })}</div>
      <button type="button" disabled={signatureIds.length === 0} onClick={() => setSignatureIds([])}>Clear PCA cohort</button>
      <p data-testid="workflow-pca-cohort">{signatureIds.length} genomes selected{signatureDraft.parameters
        ? ` · ${signatureDraft.bases.toLocaleString()} exact bases · ${4 ** signatureDraft.parameters.options.k} frequency features per genome` : ''}.</p>
      {signatureIds.some(id => !genomes.some(source => source.phage.localGenome?.contentId === id)) &&
        <p>Selected sources are no longer imported. Restore them or clear and select the cohort again; missing sources are never silently omitted.</p>}
      <label>Workflow PCA k-mer length <input id="workflow-pca-k" type="number" min={1} max={GENOMIC_SIGNATURE_LIMITS.maxK}
        value={signatureK} onChange={event => setSignatureK(event.target.value)} /></label>
      <label><input id="workflow-pca-reverse" type="checkbox" checked={signatureReverse}
        onChange={event => setSignatureReverse(event.target.checked)} /> Include reverse complements in workflow PCA</label>
      <label>Workflow PCA components <input id="workflow-pca-components" type="number" min={1} max={3}
        value={signatureComponents} onChange={event => setSignatureComponents(event.target.value)} /></label>
      <label>Workflow PCA maximum solver sweeps <input id="workflow-pca-iterations" type="number" min={1} max={1000}
        value={signatureIterations} onChange={event => setSignatureIterations(event.target.value)} /></label>
      <label>Workflow PCA relative tolerance <input id="workflow-pca-tolerance" type="number" min={0} max={1} step="any"
        value={signatureTolerance} onChange={event => setSignatureTolerance(event.target.value)} /></label>
      <p>The tolerance must be greater than zero and less than one. Frequencies use all resolved linear k-mer windows;
        ambiguous bases interrupt windows and input ends are never joined. Reverse-complement inclusion counts both orientations before normalization.
        PCA centers features without scaling. Neighbor rankings use the complete frequency vectors, independently of the plotted components.</p>
      {signatureDraft.error && <p>{signatureDraft.error}</p>}
      {planReview && !active && !signaturePlanSources && <p>Every selected PCA genome must be captured in this plan. Add imported genomes to the editable plan before adding this step.</p>}
      <button type="button" disabled={busy || !active || !signatureDraft.parameters} onClick={() => {
        if (busy || !active || !signatureDraft.parameters) return;
        const task = workflow.commands.dispatch(ActionIds.OverlayGenomicSignaturePCA, analysisJson(signatureDraft.parameters));
        invoke(() => task);
      }}>Run and record genomic signature PCA</button>
      {appendPlanButton('genomic signature PCA', ActionIds.OverlayGenomicSignaturePCA,
        signatureDraft.parameters && signaturePlanSources ? () => signatureDraft.parameters : null)}
      <p>Up to 4 MiB of exact inputs and metadata are accepted. Matrix and complete-neighbor work limits may require a smaller cohort or k.
        Genomes with no counted windows remain explicit exclusions. Composition and projected proximity do not establish function or ancestry.</p>
    </fieldset>
    <fieldset disabled={formLocked} style={{ display: 'grid', gap: '.5rem' }}><legend>Record a real pangenome experiment</legend>
      <p>Select 2–24 imported genomes by content identity. Each run records its exact reference, alignment model and optional annotated CDS subset; the original inputs are stored once in the workflow bundle.</p>
      <div style={{ maxHeight: 180, overflowY: 'auto' }}>{genomes.map(g => {
        const id = g.phage.localGenome!.contentId;
        return <label key={id} style={{ display: 'block' }}><input type="checkbox" aria-label={`Workflow graph genome ${g.phage.name} ${id.slice(0, 12)}`}
          checked={graphIds.includes(id)} disabled={!graphIds.includes(id) && graphIds.length >= 24}
          onChange={event => setGraphIds(ids => event.target.checked ? [...ids, id] : ids.filter(value => value !== id))} />
          {g.phage.name} · {g.phage.accession} · {id.slice(0, 12)}</label>;
      })}</div>
      <label>Workflow graph reference <select id="workflow-graph-reference" value={graphReference} onChange={event => { setGraphReference(event.target.value); setGraphGeneIds(''); }}>
        {!graphGenomes.length && <option value="">Select genomes above</option>}
        {graphGenomes.map(g => <option key={g.phage.id} value={g.phage.localGenome!.contentId}>{g.phage.name} · {g.phage.localGenome!.contentId.slice(0, 12)}</option>)}
      </select></label>
      <label>Workflow alignment <select id="workflow-graph-alignment" value={graphAlignment} onChange={event => {
        const alignment = event.target.value as AlignmentGraphOptions['alignment']; setGraphAlignment(alignment);
        if (alignment !== 'wavefront' && alignment !== 'affine') setGraphNormalization('none');
      }}><option value="wavefront">Exact unit-edit wavefront</option><option value="affine">Exact affine-gap wavefront</option>
        <option value="global">Bounded global locus alignment</option><option value="provided">Treat equal columns as a supplied alignment</option></select></label>
      {graphAlignment === 'affine' && <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.5rem' }}>
        <label>Workflow mismatch cost <input id="workflow-graph-mismatch" type="number" min={1} max={64} value={graphMismatch} onChange={event => setGraphMismatch(event.target.value)} /></label>
        <label>Workflow gap opening <input id="workflow-graph-opening" type="number" min={0} max={64} value={graphOpening} onChange={event => setGraphOpening(event.target.value)} /></label>
        <label>Workflow gap extension <input id="workflow-graph-extension" type="number" min={1} max={64} value={graphExtension} onChange={event => setGraphExtension(event.target.value)} /></label>
      </div>}
      {(graphAlignment === 'wavefront' || graphAlignment === 'affine') && <label>Workflow strand and origin <select id="workflow-graph-normalization" value={graphNormalization} onChange={event => setGraphNormalization(event.target.value as typeof graphNormalization)}>
        <option value="none">Keep submitted representation</option><option value="strand">Normalize whole-sequence strand</option><option value="circular">Normalize complete circular inputs</option></select></label>}
      <label>Workflow terminal gaps <select id="workflow-graph-terminals" value={graphTerminals} onChange={event => setGraphTerminals(event.target.value as typeof graphTerminals)}>
        <option value="missing">Missing sequence coverage</option><option value="alleles">Alleles at complete sequence ends</option></select></label>
      <p>Equal lengths do not establish homology. Circular normalization asserts every input is a complete circle and requires terminal alleles. Non-identical normalization uses heuristic anchors; alignment scores are not biological likelihoods. All existing work limits apply.</p>
      <label><input id="workflow-graph-annotate" type="checkbox" checked={graphAnnotate} onChange={event => setGraphAnnotate(event.target.checked)} /> Include the reference's GenBank or GFF3 coding consequences</label>
      {graphAnnotate && <>
        <label>Workflow graph CDS IDs (blank means all) <input id="workflow-graph-genes" value={graphGeneIds} onChange={event => setGraphGeneIds(event.target.value)} /></label>
        <details><summary>Reference mapped CDS identifiers</summary><p>{annotationGenome?.phage.genes.filter(g => g.type === 'CDS').map(g => `${g.id}: ${g.locusTag ?? g.name ?? 'CDS'}`).join('; ') || 'No mapped CDS in this reference.'}</p></details>
      </>}
      {graphDraft.error && <p>{graphDraft.error}</p>}
      <button type="button" disabled={busy || !active || !graphDraft.parameters} onClick={() => {
        if (busy || !active || !graphDraft.parameters) return;
        const parameters = analysisJson(graphDraft.parameters);
        // Start within the click so an immediate close/unmount cancels this job.
        const task = workflow.commands.dispatch(ActionIds.OverlayPangenomeGraph, parameters);
        invoke(() => task);
      }}>Run and record pangenome</button>
      {appendPlanButton('pangenome', ActionIds.OverlayPangenomeGraph, graphDraft.parameters ? () => graphDraft.parameters : null)}
      <p>The result appears below and exports as a complete pangenome experiment for the graph viewer or CLI. This command does not overwrite an open pangenome workspace. The separate single-genome CDS command above retains its illustrative host model.</p>
      <fieldset style={{ display: 'grid', gap: '.5rem' }}><legend>Record a linked unrooted phylogeny</legend>
        <p>Use at least three selected genomes and the exact parent settings above. One command reconstructs and verifies the parent alignment, excludes every reference-gap column, then uses complete deletion before neighbor joining. The exported tree contains its complete parent experiment.</p>
        <label>Workflow phylogeny name <input value={treeName} maxLength={200} onChange={event => setTreeName(event.target.value)} /></label>
        <label>Backbone homology provenance <textarea value={treeReference} maxLength={2000} onChange={event => setTreeReference(event.target.value)} placeholder="State the source or assessment supporting homology of these backbone columns" /></label>
        <label>Workflow phylogeny distance <select value={treeDistance} onChange={event => setTreeDistance(event.target.value as PhylogenyOptions['distance'])}>
          <option value="p-distance">p-distance</option><option value="jc69">Jukes–Cantor (JC69)</option><option value="k80">Kimura two-parameter (K80)</option>
          <option value="tn93">Tamura–Nei unequal composition (TN93)</option>
        </select></label>
        <label>Workflow bootstrap replicates (0 or 20–200) <input type="number" min={0} max={200} step={1} value={treeBootstrap} onChange={event => setTreeBootstrap(event.target.value)} /></label>
        <label>Workflow bootstrap block size (1 = individual sites) <input type="number" min={1} max={PHYLOGENY_LIMITS.sites} step={1}
          value={treeBlockSize} onChange={event => setTreeBlockSize(event.target.value)} /></label>
        <label>Workflow bootstrap seed <input type="number" min={0} max={4294967295} value={treeSeed} onChange={event => setTreeSeed(event.target.value)} /></label>
        <label>Workflow excluded alignment regions (optional) <input maxLength={10000} value={treeExcludedRegions}
          onChange={event => setTreeExcludedRegions(event.target.value)} placeholder="0:10,25:30" /></label>
        <p>Use zero-based, half-open start:end ranges in the full reconstructed parent alignment, before reference-backbone projection.
          Exclusions remove those columns from every distance and bootstrap sample. Blank uses all eligible columns.
          Original coordinates and the supplied regions are retained in the command and every replay; no automatic recombination correction is claimed.</p>
        <p>Keep block size 1 for independent-site resampling. Larger blocks require 20–200 replicates and sample consecutive original columns within each retained run.
          Blocks wrap within their run and never cross excluded, missing or reference-gap columns. Each run keeps its observed site count; its last block is shortened when needed.
          A block covering every run cannot produce varying samples and is rejected. The chosen size is a scientific assumption, not an inferred linkage scale.</p>
        <p>Homology is an explicit user assessment. This unrooted tree and conditional resampling support do not establish ancestry, a donor or transfer direction.
          Reference backbones are limited to {Math.min(ALIGNMENT_GRAPH_LIMITS.columns, PHYLOGENY_LIMITS.sites).toLocaleString()} bases; all existing sequence and inference work limits apply.</p>
        {treeDraft.error && <p>{treeDraft.error}</p>}
        <button type="button" disabled={busy || !active || !treeDraft.parameters} onClick={() => {
          if (busy || !active || !treeDraft.parameters) return;
          const task = workflow.commands.dispatch(ActionIds.OverlayPhylodynamics, analysisJson(treeDraft.parameters));
          invoke(() => task);
        }}>Run and record pangenome-backed phylogeny</button>
        {appendPlanButton('linked phylogeny', ActionIds.OverlayPhylodynamics, treeDraft.parameters ? () => treeDraft.parameters : null)}
      </fieldset>
    </fieldset>
    <div><button type="button" disabled={busy || !research.undoAvailable} onClick={() => invoke(() => workflow.moveHistory(-1))}>Undo workflow view</button>
      <button type="button" disabled={busy || !research.redoAvailable} onClick={() => invoke(() => workflow.moveHistory(1))}>Redo workflow view</button></div>
    <label>Workflow replay repetitions <input type="number" min={1} max={10} disabled={busy || active} value={repetitions} onChange={event => setRepetitions(event.target.value)} /></label>
    <div><button type="button" disabled={busy || active || !state.tape.commands.length} onClick={() => invoke(() => workflow.commands.replay(Number(repetitions)))}>Replay research workflow</button>
      <button type="button" disabled={state.mode !== 'replaying'} onClick={workflow.commands.pause}>Pause workflow</button>
      <button type="button" disabled={state.mode !== 'paused'} onClick={workflow.commands.resume}>Resume workflow</button>
      <button type="button" disabled={!commandBusy} onClick={cancel}>Cancel workflow</button></div>
    <section aria-label="Complete workflow results" style={{ border: '1px solid var(--color-border)', padding: '.75rem', display: 'grid', gap: '.5rem' }}>
      <h4>Complete workflow results</h4>
      <p>Replay and retain every analysis, not just the last result. Identical evidence is stored once; each repeated execution keeps its original step number.
        Only a wholly successful run replaces the accepted archive. This does not automatically save to browser storage.</p>
      <button type="button" disabled={busy || active || !state.tape.commands.length} onClick={() => replayComplete(false)}>Replay and retain all results</button>
      <label>Load complete workflow results JSON (up to 32 MiB)
        <input type="file" accept=".json,application/json" disabled={busy || active} onChange={event => {
          const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void loadResults(file);
        }} /></label>
      {archiveReview && loadedArchiveDetails && <section aria-label="Loaded original workflow results" data-testid="workflow-loaded-results">
        <h5>Loaded original archive: {loadedArchiveDetails.name}</h5>
        <p data-testid="workflow-results-review">Reviewed archive: {archiveReview.records} distinct analyses and {archiveReview.repetitions} repetitions.
          Integrity and sources checked; numerical results not recomputed. Loading does not run commands or add its genomes to the explorer.</p>
        <label>Inspect loaded workflow execution <select value={archiveExecution} disabled={busy} onChange={event => setArchiveExecution(event.target.value)}>
          <option value="">Choose an execution from the loaded original</option>
          {loadedArchiveDetails.entries.map(entry => <option key={entry.execution} value={entry.execution}>
            {entry.execution}: repetition {entry.iteration}, step {entry.step} · {entry.analysis?.method.id ?? 'Navigation — no analysis'}
          </option>)}
        </select></label>
        {loadedExecution && <p>Loaded execution {loadedExecution.execution}, repetition {loadedExecution.iteration}, step {loadedExecution.step}. Inspection does not move the explorer or change draft settings.</p>}
        {loadedExecution && !loadedExecution.analysis && <p data-testid="workflow-loaded-navigation">This execution is navigation. It has no analysis to display or export.</p>}
        {loadedAnalysis && <LoadedWorkflowAnalysis key={loadedAnalysis.resultId} record={loadedAnalysis} disabled={busy}
          onExport={() => invoke(() => downloadString(serializeAnalysisRecord(loadedAnalysis), `loaded-workflow-execution-${archiveExecution}.json`, 'application/json'))} />}
        <button type="button" disabled={busy} onClick={() => invoke(() => downloadString(archiveReview.content, 'loaded-original-workflow-results.json', 'application/json'))}>Export loaded original results JSON</button>
        <p>Exports preserve the loaded evidence without verifying it. The archive includes private inputs and all original results; review before sharing.
          To verify numerically, add its bundled genomes using the review controls above, then replay.</p>
        <button type="button" disabled={busy || active} onClick={() => replayComplete(true)}>Replay and verify loaded complete results</button>
      </section>}
      <p role="status" data-testid="workflow-results-status">{resultNotice}</p>
      {completedRun && runDetails && <div data-testid="workflow-complete-results">
        <p>Accepted complete run: <strong>{runDetails.name}</strong> · {runDetails.entries.length} executions · {completedRun.records.length} distinct analyses.</p>
        <p>These outputs were recomputed and verified in this session. The loaded original archive remains separately available with its original evidence.</p>
        <label>Inspect workflow execution <select value={resultExecution} disabled={busy} onChange={event => setResultExecution(event.target.value)}>
          <option value="">Latest live result (not an archive execution)</option>
          {runDetails.entries.map(entry => <option key={entry.execution} value={entry.execution}>
            {entry.execution}: repetition {entry.iteration}, step {entry.step} · {entry.analysis?.method.id ?? 'Navigation — no analysis'}
          </option>)}
        </select></label>
        <p>Selecting stored evidence does not navigate the explorer or change draft settings. Export workflow analysis and the method-specific tables below use the selected original record.</p>
        {selectedExecution && !selectedExecution.analysis && <p data-testid="workflow-result-navigation">Execution {selectedExecution.execution} is navigation. It has no analysis to display or export.</p>}
        <button type="button" disabled={busy} onClick={() => invoke(() => downloadString(workflow.exportCompleteResults(), 'complete-workflow-results.json', 'application/json'))}>Export complete workflow results JSON</button>
        <p>The archive contains the full original workflow, private genomes, annotations and all retained results. Review it before sharing.
          Completed archives may be 32 MiB; individual workflows and analysis records still have their existing 10 MiB limits.</p>
      </div>}
      <section aria-label="Save complete workflow results" style={{ display: 'grid', gap: '.5rem' }}>
        <label>Complete results snapshot source <select value={archiveSaveSource} disabled={busy || active} onChange={event => setArchiveSaveSource(event.target.value as typeof archiveSaveSource)}>
          <option value="">Choose which archive to save</option>
          <option value="loaded" disabled={!archiveReview}>Loaded original · integrity checked, not recomputed</option>
          <option value="verified" disabled={!completedRun}>Verified complete run · recomputed in this session</option>
        </select></label>
        <p>Save the selected archive with every retained analysis. Reopening always checks integrity and sources for inspection;
          a previous verification is not carried into the new session. Replay explicitly to verify again.</p>
        <SavedResearchPanel kind="workflow-results" suggestedName={(archiveSaveSource === 'verified' ? runDetails?.name : loadedArchiveDetails?.name) ?? 'Complete workflow results'}
          disabled={busy || active} onActivityChange={setLibraryBusy}
          capture={archiveSaveSource === 'loaded' && archiveReview ? () => archiveReview.content
            : archiveSaveSource === 'verified' && completedRun ? workflow.exportCompleteResults : null}
          restore={restoreLocalResults} />
      </section>
    </section>
    <p aria-live="polite" data-testid="workflow-status">{state.mode} · {state.tape.commands.length} recorded commands · {state.completed}/{state.total} replay commands complete. {state.notice}</p>
    {(error || state.error) && <p role="alert">{error ?? state.error}</p>}
    <ol aria-label="Recorded workflow commands">{state.tape.commands.map((command, index) => {
      const parameters = command.parameters;
      // Embedded references belong in the export, not enormous DOM nodes.
      const preview = parameters !== null && typeof parameters === 'object' && !Array.isArray(parameters)
        && parameters.method === 'reference-cai' && typeof parameters.referenceText === 'string'
        ? { ...parameters, referenceText: `[${parameters.referenceText.length} characters embedded; retained exactly in the workflow export]` }
        : parameters !== null && typeof parameters === 'object' && !Array.isArray(parameters) && typeof parameters.libraryText === 'string'
          ? { ...parameters, libraryText: `[${parameters.libraryText.length} characters embedded; retained exactly in the workflow export]` }
          : parameters !== null && typeof parameters === 'object' && !Array.isArray(parameters) && typeof parameters.recordJson === 'string'
            ? { ...parameters, recordJson: `[${parameters.recordJson.length} characters embedded; retained exactly in the workflow export]` } : parameters;
      return <li key={index}>{ActionRegistry[command.actionId as keyof typeof ActionRegistry]?.title ?? command.actionId} <code>{JSON.stringify(preview)}</code></li>;
    })}</ol>
    {research.view && <p data-testid="workflow-view">Saved view: {research.view.contentId.slice(0, 12)} · {research.view.viewMode} · frame {research.view.readingFrame} · position {research.view.scrollPosition} · CDS {research.view.geneId ?? 'all'}</p>}
    {acceptedAnalysis && <div data-testid="workflow-result" data-result-id={acceptedAnalysis.resultId}>
      <p>Accepted result: {acceptedAnalysis.method.id}. Reproducibility is not biological validation.</p>
      {selectedExecution && <p role="status">Inspecting accepted archive execution {selectedExecution.execution}, repetition {selectedExecution.iteration}, step {selectedExecution.step}. Current drafts do not change this evidence.</p>}
      {!selectedExecution && !research.result && <p role="status">The latest command changed the view. The last accepted analysis remains available with its original inputs and parameters.</p>}
      <p>Analysis inputs: {acceptedAnalysis.inputs.map(input => input.accession ?? input.id).join(', ')}.</p>
      <p>Workflow and analysis JSON contain complete private source genomes. Review before sharing. RNA window TSV also contains the analyzed window sequences.</p>
      <button type="button" disabled={busy} onClick={() => invoke(() => downloadString(serializeAnalysisRecord(acceptedAnalysis), 'workflow-analysis.json', 'application/json'))}>Export workflow analysis</button>
      {comparisonResult && <section aria-label="Recorded genome comparison results">
        <h4>Accepted complete comparison: {comparisonResult.inputs[0].phage.name} → {comparisonResult.inputs[1].phage.name}</h4>
        <p>Genome A: {comparisonResult.result.biological.lengthA} bp; genome B: {comparisonResult.result.biological.lengthB} bp.
          {' '}Resolved GC bases: {comparisonResult.result.biological.gcResolvedBasesA} / {comparisonResult.result.biological.gcResolvedBasesB}.
          {' '}Captured annotations: {comparisonResult.inputs[0].genes.length} / {comparisonResult.inputs[1].genes.length}.</p>
        <p data-testid="workflow-comparison-distance">{comparisonResult.result.editDistance.isApproximate ? 'Sampled edit-distance estimate' : 'Exact edit distance'}: {comparisonResult.result.editDistance.levenshteinDistance}.</p>
        {comparisonResult.result.editDistance.operationsUnavailableReason
          ? <p>{comparisonResult.result.editDistance.operationsUnavailableReason}</p>
          : <p>Ordered A → B edits: {comparisonResult.result.editDistance.substitutions} substitutions,
            {' '}{comparisonResult.result.editDistance.insertions} insertions, {comparisonResult.result.editDistance.deletions} deletions.</p>}
        <div style={{ overflowX: 'auto' }}><table aria-label="Recorded comparison k-mer metrics"><thead><tr>
          <th>k</th><th>Distinct in A</th><th>Distinct in B</th><th>Shared</th><th>Jaccard</th>
        </tr></thead><tbody>{comparisonResult.result.kmerAnalysis.map(row => <tr key={row.k}>
          <td>{row.k}</td><td>{row.uniqueKmersA}</td><td>{row.uniqueKmersB}</td><td>{row.sharedKmers}</td><td>{row.jaccardIndex.toFixed(6)}</td>
        </tr>)}</tbody></table></div>
        <p>Draft inputs and settings never relabel this accepted result. Analysis JSON and complete workflow archives retain every metric,
          unavailable reason, exact alignment operation and display-mask value. The analysis JSON also reopens in the comparison workspace.</p>
        <details><summary>Comparison coverage and interpretation</summary><ul>{comparisonResult.record.fields.comparison.limitations.map((limitation, index) => <li key={index}>{limitation}</li>)}</ul></details>
      </section>}
      {syntenyResult && <section aria-label="Recorded annotation synteny results">
        <h4>Accepted annotation comparison: {syntenyResult.input.query.name} → {syntenyResult.input.reference.name}</h4>
        <p>{syntenyResult.input.genesQuery.length} query rows × {syntenyResult.input.genesReference.length} reference rows.
          {' '}{syntenyResult.result.stats.blockCount} annotation-order blocks; similarity {syntenyResult.result.stats.globalScore.toFixed(6)};
          {' '}forward DTW cost {syntenyResult.result.stats.dtwDistance.toFixed(6)}.</p>
        <p>Block spans cover {syntenyResult.result.stats.coverageQuery} query bases and {syntenyResult.result.stats.coverageReference} reference bases,
          including intervening sequence. These are annotation spans, not aligned bases or measured rearrangement counts.</p>
        {(['blocks', 'matrix', 'annotations'] as const).map(table => <button key={table} type="button" disabled={busy}
          onClick={() => invoke(() => downloadString(exportSyntenyTsv(syntenyResult, table), `workflow-synteny-${table}.tsv`, 'text/tab-separated-values'))}>
          Export workflow synteny {table} TSV
        </button>)}
        <p>The complete analysis JSON reopens in the synteny workspace. Source rows, ordered roles, every matrix cell and block remain in exports and complete workflow results.</p>
        <details><summary>Annotation comparison coverage and interpretation</summary><ul>{syntenyResult.record.fields.synteny.limitations.map((limitation, index) => <li key={index}>{limitation}</li>)}</ul></details>
      </section>}
      {signatureResult && <section aria-label="Recorded genomic signature PCA results">
        <h4>Accepted genomic signature PCA</h4>
        <p>{signatureResult.record.fields.pca.coverage.available}/{signatureResult.sources.length} genomes have counted k-mers;
          {' '}{signatureResult.exclusions.length} excluded. Accepted k: {signatureResult.options.k};
          {' '}reverse complements: {signatureResult.options.includeReverseComplement ? 'included' : 'excluded'};
          {' '}components: {signatureResult.options.numComponents}; solver sweeps: {signatureResult.options.maxIterations}; tolerance: {signatureResult.options.tolerance}.</p>
        {signatureResult.unavailableReason ? <p role="status">{signatureResult.unavailableReason}</p> : <p>
          Variance explained: {signatureResult.pca!.varianceExplained.map((fraction, index) => `PC${index + 1} ${(100 * fraction).toFixed(2)}%`).join(' · ')}.
          {' '}Total variance: {signatureResult.pca!.totalVariance.toPrecision(6)}.
        </p>}
        <div style={{ overflowX: 'auto' }}><table aria-label="Recorded PCA cohort projections"><thead><tr>
          <th>Genome</th><th>Content identity</th><th>Bases</th><th>PC1</th><th>PC2</th><th>PC3</th><th>Nearest full-frequency neighbor</th><th>Euclidean distance</th>
        </tr></thead><tbody>{signatureResult.sources.map(source => {
          const projection = signatureResult.pca?.projections.find(row => row.phageId === source.id);
          const neighborhood = signatureResult.neighborhoods.find(row => row.selectedPhageId === source.id);
          const nearest = neighborhood?.neighbors[0];
          return <tr key={source.id}><td>{source.name}{signatureResult.exclusions.includes(source.id) && ' · no counted windows'}</td>
            <td>{source.localContentId?.slice(0, 12) ?? source.accession ?? source.id}</td><td>{source.sequence.length}</td>
            <td>{projection?.pc1.toPrecision(6) ?? 'Unavailable'}</td>
            <td>{projection && signatureResult.options.numComponents >= 2 ? projection.pc2.toPrecision(6) : 'Unavailable'}</td>
            <td>{projection?.pc3?.toPrecision(6) ?? 'Unavailable'}</td>
            <td>{nearest?.name ?? neighborhood?.unavailableReason ?? 'Unavailable'}</td><td>{nearest?.featureDistance.toPrecision(6) ?? 'Unavailable'}</td>
          </tr>;
        })}</tbody></table></div>
        <p>The accepted cohort and settings stay attached to this result while you edit a new recipe.
          Export workflow analysis to retain every frequency, loading, projection and neighbor. That JSON also reopens in the genomic signature PCA workspace
          for the interactive plot, full matrix TSV and exact input FASTA.</p>
        <details><summary>PCA coverage and interpretation</summary><ul>{signatureResult.record.fields.pca.limitations.map((limitation, index) => <li key={index}>{limitation}</li>)}</ul></details>
      </section>}
      {treeResult && <section aria-label="Recorded phylogeny results">
        <h4>{treeResult.source.name}: accepted unrooted phylogeny</h4>
        <p>Homology provenance: {treeResult.source.reference}</p>
        <p>{treeResult.result.taxa.length} taxa · {treeResult.result.usedSites}/{treeResult.result.alignmentSites} backbone sites retained · {treeResult.origin.excludedReferenceGapColumns.length} independent-insertion columns excluded.</p>
        <p>Distance: {String(treeResult.record.parameters.distance)} · complete deletion · bootstrap {treeResult.result.bootstrap.completed}/{treeResult.result.bootstrap.requested} · seed {String(treeResult.record.seed)}.</p>
        {treeResult.result.blockResampling && <p>Accepted block size: {treeResult.result.blockResampling.requestedBlockSize} original columns;
          {' '}{treeResult.result.blockResampling.runs.length} retained runs, {treeResult.result.blockResampling.blocksPerReplicate} blocks per replicate.
          {' '}{treeResult.result.blockResampling.fixedSites} sites in short runs retain fixed weights.</p>}
        {treeResult.origin.regionExclusions && <p>Accepted excluded parent regions: {treeResult.origin.regionExclusions.excludedRegions.map(region => `[${region.start}, ${region.end})`).join(', ')}.
          The complete original-column mask and backbone projection are retained in the export.</p>}
        <p>Exact parent result: <code>{treeResult.origin.parentResultId}</code>. Export workflow analysis includes that complete parent and can be opened in the aligned phylogeny workspace or replayed by the CLI.</p>
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 180, overflow: 'auto' }}>{treeResult.result.newick}</pre>
        <button type="button" disabled={busy} onClick={() => downloadString(treeResult.result.newick + '\n', 'workflow-phylogeny.nwk', 'text/plain')}>Export accepted unrooted Newick</button>
        <details><summary>Tree interpretation and coverage</summary><ul>{treeResult.result.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details>
      </section>}
      {spacerResult && <section aria-label="Recorded spacer results">
        <h4>{spacerResult.genome.name}: accepted sourced spacer comparison</h4>
        <p data-testid="workflow-spacer-outcome">{SPACER_STATUS[spacerResult.coverage.status]}</p>
        <p>Accepted reference: {spacerResult.library.name} · version {spacerResult.library.source.version} ·
          {' '}{spacerResult.library.source.kind === 'demo' ? 'Synthetic demonstration library' : `${spacerResult.library.source.kind} source; attribution supplied by its author`}.
          {' '}Source: {spacerResult.library.source.reference}. Scope: {spacerResult.library.source.scope}. License/permission: {spacerResult.library.source.license}.</p>
        <p>Accepted topology: {spacerResult.genome.topology}; maximum substitutions: {String(spacerResult.record.parameters.maxMismatches)};
          {' '}host scope: {spacerResult.record.parameters.hostId === null ? 'All supplied hosts' : spacerResult.library.hosts.find(host => host.id === spacerResult.record.parameters.hostId)?.accession}.
          {' '}{spacerResult.record.fields.matches.coverage.available}/{spacerResult.record.fields.matches.coverage.total} reference records searched;
          {' '}{spacerResult.coverage.distinctSequences} distinct sequences; {spacerResult.hits.length} reference-hit rows.
          Draft controls never relabel this accepted evidence.</p>
        <p>Coordinates are 0-based, half-open forward-genome intervals. Wrapped hits list each covered segment.
          The preview shows at most 50 matches; the analysis and complete-result exports preserve every match, exclusion and original reference.</p>
        <div style={{ overflowX: 'auto' }}><table aria-label="Recorded spacer host coverage">
          <thead><tr><th>Host / strain / accession</th><th>Records</th><th>Searched</th><th>Excluded</th><th>Hit records</th><th>Unique oriented loci</th></tr></thead>
          <tbody>{spacerResult.coverage.hosts.map(row => {
            const host = spacerResult.library.hosts.find(host => host.id === row.hostId);
            return <tr key={row.hostId}><td>{host?.name} / {host?.strain} / {host?.accession}</td><td>{row.records}</td><td>{row.searched}</td>
              <td>{row.excluded}</td><td>{row.hitRecords}</td><td>{row.uniqueLoci}</td></tr>;
          })}</tbody>
        </table></div>
        <div style={{ overflowX: 'auto' }}><table aria-label="Recorded spacer matches">
          <thead><tr><th>Spacer / array / system</th><th>Host accession</th><th>Genome interval / strand</th><th>Guide-oriented target / substitutions</th><th>PAM</th><th>Seed</th></tr></thead>
          <tbody>{spacerResult.hits.slice(0, 50).map((hit, index) => {
            const reference = spacerResult.library.spacers.find(spacer => spacer.id === hit.spacerId);
            return <tr key={`${hit.spacerId}:${hit.start}:${hit.strand}:${index}`}><td>{hit.spacerId}<br />{reference?.arrayAccession}<br />{reference?.system ?? 'Unknown system'}</td>
              <td>{spacerResult.library.hosts.find(host => host.id === hit.hostId)?.accession}</td>
              <td>{hit.segments.map(segment => `[${segment.start},${segment.end})`).join(' + ')} {hit.strand}{hit.wrapsOrigin ? ' (origin crossing)' : ''}</td>
              <td><code>{hit.protospacer}</code><br />{hit.mismatchPositions.length} substitutions: {hit.mismatchPositions.join(', ') || 'none'}</td>
              <td>{hit.pam.status}: {hit.pam.sequence ?? '—'}<br />
                {reference?.pam ? `${reference.pam.side} ${reference.pam.motif}; ${reference.pam.reference}` : 'No supplied rule'}
                {hit.pam.reason ? ` · ${hit.pam.reason}` : ''}</td>
              <td>{hit.seed.status}{hit.seed.mismatches === null ? '' : `: ${hit.seed.mismatches} substitutions`}<br />
                {reference?.seed ? `[${reference.seed.start},${reference.seed.end}); ${reference.seed.reference}` : 'No supplied rule'}</td></tr>;
          })}</tbody>
        </table></div>
        <details><summary>Recorded spacer search coverage and exclusions</summary>
          <p>{spacerResult.coverage.windows.map(row => `${row.length} bp: ${row.unambiguousStarts}/${row.possibleStarts} starts have complete unambiguous DNA`).join('; ') || 'No supported spacer lengths.'}</p>
          <ul>{spacerResult.coverage.excluded.map(row => <li key={row.spacerId}>{row.spacerId} ({row.hostId}): {row.reason}</li>)}</ul>
        </details>
      </section>}
      {dotResult && <section aria-label="Recorded dot-plot results">
        <h4>Accepted {dotResult.pairwise ? 'pairwise' : 'self'} dot-plot experiment</h4>
        <p>Row/Y: {dotResult.record.inputs[0].accession ?? dotResult.record.inputs[0].id}.
          {' '}Column/X: {dotResult.record.inputs[dotResult.pairwise ? 1 : 0].accession ?? dotResult.record.inputs[dotResult.pairwise ? 1 : 0].id}.
          {' '}{dotResult.bins} × {dotResult.bins} cells; window {String(dotResult.record.parameters.window)} bp.</p>
        <p>Scores count resolved matches per full window. Coverage is counted independently for each axis, not inferred from the comparison diagonal.
          Only the first 50 cells are previewed; JSON and TSV retain the complete matrix and both coordinate sets.</p>
        <button type="button" disabled={busy} onClick={() => invoke(() => downloadString((dotResult.pairwise ? exportPairwiseDotPlotExperimentTsv : exportDotPlotExperimentTsv)(dotResult.record), 'workflow-dot-plot.tsv', 'text/tab-separated-values'))}>Export workflow dot-plot TSV</button>
        <div style={{ overflowX: 'auto' }}><table aria-label="Recorded dot-plot scores">
          <thead><tr><th>Row interval</th><th>Column interval</th><th>Direct</th><th>Inverted</th><th>Resolved row / column bases</th></tr></thead>
          <tbody>{dotResult.direct.slice(0, 50).map((direct, index) => {
            const y = Math.floor(index / dotResult.bins), x = index % dotResult.bins, row = dotResult.rows[y], column = dotResult.columns[x];
            return <tr key={index}><td>[{row.start}, {row.end})</td><td>[{column.start}, {column.end})</td><td>{direct.toFixed(6)}</td>
              <td>{dotResult.inverted[index].toFixed(6)}</td><td>{dotResult.rowCoverage[y]} / {dotResult.columnCoverage[x]}</td></tr>;
          })}</tbody>
        </table></div>
      </section>}
      {digestResult && <section aria-label="Recorded restriction-digest results">
        <h4>Accepted restriction-digest experiment</h4>
        <p>{digestResult.cuts.length} distinct cut boundaries; {digestResult.fragments.length} fragments; {digestResult.summary.sequenceLength} bp.
          {' '}Topology: {String(digestResult.record.parameters.topology)}. Enzymes: {(digestResult.record.parameters.enzymes as string[]).join(', ') || 'none (uncut control)'}.
          {' '}{digestResult.summary.uncutCircular ? 'The original molecule is an uncut circle, not a linear fragment.' : ''}</p>
        <p>Coordinates are 0-based, half-open. A wrapped fragment traverses start → genome length → 0 → end; its length is not end minus start.
          The first 50 fragments are shown; JSON and TSV preserve every cut and fragment.</p>
        <button type="button" disabled={busy} onClick={() => invoke(() => downloadString(exportRestrictionDigestTsv(digestResult.record), 'workflow-digest.tsv', 'text/tab-separated-values'))}>Export workflow digest TSV</button>
        <div style={{ overflowX: 'auto' }}><table aria-label="Recorded restriction fragments">
          <thead><tr><th>Start</th><th>End</th><th>Length</th><th>Crosses origin</th></tr></thead>
          <tbody>{digestResult.fragments.slice(0, 50).map((fragment, index) => <tr key={index}><td>{fragment.start}</td><td>{fragment.end}</td>
            <td>{fragment.length}</td><td>{fragment.wrapsOrigin ? 'Yes' : 'No'}</td></tr>)}</tbody>
        </table></div>
      </section>}
      {mosaicResult && <section aria-label="Recorded mosaic results">
        <h4>Accepted mosaic reference-similarity experiment</h4>
        <p>Analyzed query: {mosaicResult.dataset.query.label} · {mosaicResult.dataset.query.sequence.length.toLocaleString()} bp.
          {' '}{mosaicResult.dataset.references.length} supplied references; {mosaicResult.result.referencePanel.selected} selected by the accepted maximum;
          {' '}{mosaicResult.result.referencePanel.omitted} omitted. Draft selections above do not change this evidence.</p>
        <p>Accepted settings: k={String(mosaicResult.record.parameters.k)}, window={String(mosaicResult.record.parameters.window)} bp,
          step={String(mosaicResult.record.parameters.step)} bp, minimum similarity={String(mosaicResult.record.parameters.minSimilarity)},
          maximum references={String(mosaicResult.record.parameters.maxReferences)}, retained candidates={String(mosaicResult.record.parameters.topN)}.</p>
        <p>{mosaicResult.result.windows.length} sampled windows; {mosaicResult.result.referenceSwitches.length} reference-switch intervals.
          {' '}Unresolved display coverage: {mosaicResult.result.coverage.ambiguous} bp tied, {mosaicResult.result.coverage['below-threshold']} bp below threshold,
          {' '}{mosaicResult.result.coverage['no-evidence']} bp without evidence. Coordinates are 0-based, end-exclusive within the complete supplied query.</p>
        <p>Canonical k-mer Jaccard compares sequence sets. It is not aligned identity, host range, a donor assignment or a biological breakpoint.
          The preview shows at most 50 windows; the record and TSV tables retain all accepted evidence.</p>
        {(['windows', 'segments', 'switches'] as const).map(section => <button key={section} type="button" disabled={busy}
          onClick={() => invoke(() => downloadString(exportMosaicTsv(mosaicResult.record, section), `workflow-mosaic-${section}.tsv`, 'text/tab-separated-values'))}>
          Export workflow mosaic {section} TSV
        </button>)}
        <div style={{ overflowX: 'auto' }}><table aria-label="Recorded mosaic window evidence">
          <thead><tr><th>Query interval</th><th>Status</th><th>Closest reference</th><th>Jaccard</th></tr></thead>
          <tbody>{mosaicResult.result.windows.slice(0, 50).map(row => <tr key={row.start}><td>[{row.start}, {row.end})</td>
            <td>{row.status}</td><td>{row.donor ?? (row.tiedReferences.length ? row.tiedReferences.join(', ') : 'Unresolved')}</td><td>{row.score.toFixed(6)}</td></tr>)}</tbody>
        </table></div>
      </section>}
      {rnaResult && <section aria-label="Recorded RNA pairing results">
        <h4>Accepted RNA interval structures</h4>
        <p>{rnaResult.source.name} · {rnaResult.source.coordinateSystem} · [{rnaResult.source.start}, {rnaResult.source.end}) · strand {rnaResult.source.strand}
          {rnaResult.source.gene ? ` · CDS ${rnaResult.source.gene}` : ''}.</p>
        <p>{rnaResult.analysis.windows.length} complete windows. Scores are minus pair counts, with no energy unit.
          An unpaired window has a zero pair count and an unavailable score. Independent window structures need not form one compatible transcript structure.</p>
        <p>Window/source coordinates are zero-based and half-open. Only the first 50 windows are shown; exports retain every window.
          Draft edits do not change this accepted source or analysis.</p>
        <button type="button" disabled={busy} onClick={() => invoke(() => downloadString(exportRNAStructureTsv(rnaResult.record), 'workflow-rna-windows.tsv', 'text/tab-separated-values'))}>Export workflow RNA windows TSV</button>
        <div style={{ overflowX: 'auto' }}><table aria-label="Recorded RNA window structures">
          <thead><tr><th>Source interval</th><th>Pair count</th><th>Pairing score</th><th>Structure</th></tr></thead>
          <tbody>{rnaResult.analysis.windows.slice(0, 50).map(row => {
            const source = mapRNAInterval(rnaResult.source, row.start, row.end);
            return <tr key={row.start}><td>[{source.start}, {source.end})</td><td>{row.pairCount}</td>
              <td>{row.pairingScore ?? 'Unavailable'}</td><td><code>{row.structure}</code></td></tr>;
          })}</tbody>
        </table></div>
      </section>}
      {nonBResult && <section aria-label="Recorded non-B DNA results">
        <h4>Accepted non-B DNA motif candidates</h4>
        <p>Captured source: {nonBResult.input.source.name} · {nonBResult.analysis.sequenceLength.toLocaleString()} bp;
          {' '}{nonBResult.analysis.resolvedBases.toLocaleString()} resolved bases. Draft changes never relabel this result.</p>
        <p>{nonBResult.analysis.structures.length.toLocaleString()} candidates. G4 window coverage:
          {' '}{nonBResult.analysis.windows.g4.valid}/{nonBResult.analysis.windows.g4.total}; Z-DNA window coverage:
          {' '}{nonBResult.analysis.windows.zdna.valid}/{nonBResult.analysis.windows.zdna.total}.</p>
        <p>Scores describe sequence motifs and inverted-repeat stems; they do not establish folding, stability or regulatory function.
          Coordinates below are zero-based and half-open. The first 50 candidates are shown; JSON and TSV preserve the full result and settings.</p>
        <button type="button" disabled={busy} onClick={() => invoke(() => downloadString(exportNonBDNATsv(nonBResult.record), 'workflow-non-b-dna.tsv', 'text/tab-separated-values'))}>Export workflow non-B DNA TSV</button>
        <div style={{ overflowX: 'auto' }}><table aria-label="Recorded non-B DNA candidates">
          <thead><tr><th>Type</th><th>Interval [start, end)</th><th>Strand</th><th>Score</th><th>Sequence prefix</th></tr></thead>
          <tbody>{nonBResult.analysis.structures.slice(0, 50).map((row, index) => <tr key={index}>
            <td>{row.type}</td><td>[{row.start}, {row.end + 1})</td><td>{row.strand}</td><td>{row.score.toFixed(3)}</td>
            <td><code>{row.sequence.slice(0, 80)}{row.sequence.length > 80 ? '…' : ''}</code></td>
          </tr>)}</tbody>
        </table></div>
      </section>}
      {gcResult && <section aria-label="Recorded GC-skew results">
        <h4>Accepted GC-skew experiment</h4>
        <p>{gcResult.windows.length.toLocaleString()} complete sampled windows; {gcResult.windows.filter(row => row.skew !== null).length.toLocaleString()} with defined skew.
          {' '}Accepted window: {String(gcResult.record.parameters.windowSize)} bp; step: {String(gcResult.record.parameters.stepSize)} bp.</p>
        <p>Cumulative values count G minus C through each window start, inclusive. Undefined skew is shown as unavailable.
          Draft parameters above do not change the accepted result. The preview shows at most 50 rows; JSON and TSV retain every sampled window.</p>
        <button type="button" disabled={busy} onClick={() => invoke(() => downloadString(exportGCSkewTsv(gcResult.record), 'gc-skew-windows.tsv', 'text/tab-separated-values'))}>Export GC-skew windows TSV</button>
        <div style={{ overflowX: 'auto' }}><table aria-label="Recorded GC-skew window counts">
          <thead><tr><th>Interval [start, end)</th><th>G</th><th>C</th><th>Skew</th><th>Cumulative G−C</th></tr></thead>
          <tbody>{gcResult.windows.slice(0, 50).map(row => <tr key={row.start}><td>[{row.start}, {row.end})</td><td>{row.g}</td><td>{row.c}</td>
            <td>{row.skew === null ? 'Unavailable' : row.skew.toFixed(6)}</td><td>{row.cumulative}</td></tr>)}</tbody>
        </table></div>
      </section>}
      {referenceResult && <section aria-label="Recorded reference-codon results">
        <h4>Accepted reference-backed CDS analysis</h4>
        <p>Reference: {referenceResult.reference.id} · {referenceResult.reference.version} · NCBI table {referenceResult.geneticCode}. {referenceResult.reference.description}</p>
        <p>{referenceResult.sourceBacked ? 'Original reference corpus was reparsed and recounted before scoring.' : 'Counts were supplied directly; original source extraction is not verified.'}
          {' '}Attribution and reference suitability remain author assertions.</p>
        {referenceResult.corpus && <p>Verified corpus result: <code>{referenceResult.corpus.version}</code></p>}
        <p>Pooled CAI: {referenceResult.summary.cai === null ? 'Unavailable' : referenceResult.summary.cai.toFixed(6)}.
          {' '}Fully scored CDS: {referenceResult.summary.scoredGenes}/{referenceResult.summary.totalGenes}; scored codons: {referenceResult.summary.scoredCodons}.
          {' '}Accepted zero-count replacement: {String(referenceResult.record.parameters.zeroCountReplacement)}.</p>
        <p>The preview shows at most 50 CDS; Export workflow analysis retains all scores, exclusions, query annotations and exact reference input.
          Draft controls above never relabel this accepted result.</p>
        <div style={{ overflowX: 'auto' }}><table aria-label="Recorded reference-relative CDS scores">
          <thead><tr><th>CDS</th><th>CAI</th><th>Covered / eligible codons</th><th>Status</th></tr></thead>
          <tbody>{referenceResult.genes.slice(0, 50).map(row => <tr key={row.geneId}><td>{row.label} ({row.strand})</td>
            <td>{row.cai === null ? 'Unavailable' : row.cai.toFixed(6)}</td><td>{row.scoredCodons}/{row.eligibleCodons}</td><td>{row.reasons.join(' ') || 'Scored'}</td></tr>)}</tbody>
        </table></div>
      </section>}
      {exactRepeatResult && <section aria-label="Exact repeat-pair results">
        <h4>Exact repeat pairs</h4>
        <p role="status">{exactRepeatResult.pairs.length.toLocaleString()} pairs retained. {exactRepeatResult.search.complete
          ? `Complete for the submitted fixed-arm, ${circularResult ? 'circular shortest-spacer' : 'linear gap'} search.`
          : `Incomplete ordered prefix: the pair limit stopped enumeration at right-arm start ${exactRepeatResult.search.stoppedAtRightStart}.`}</p>
        <p>Submitted arm length: {exactRepeatResult.search.options.armLength} bases; maximum spacer: {exactRepeatResult.search.options.maxGap};
          pair limit: {exactRepeatResult.search.options.maxPairs}. Resolved bases: {exactRepeatResult.search.resolvedBases.toLocaleString()}/{exactRepeatResult.search.sequenceLength.toLocaleString()}.
          {' '}Submitted topology: {circularResult ? 'complete circular molecule (user asserted)' : 'linear'}.
          {' '}{circularResult ? 'Origin-crossing arms are included; each physical pair is counted once per orientation.' : 'Circular-origin crossings are not searched.'}
          {' '}This is not maximal-repeat annotation.</p>
        <button type="button" disabled={busy} onClick={() => invoke(() => downloadString(exportExactRepeatPairsTsv(exactRepeatResult.record), 'exact-repeat-pairs.tsv', 'text/tab-separated-values'))}>Export exact repeat pairs TSV</button>
        <p>Both arm intervals are 0-based and half-open. Showing the first {Math.min(50, exactRepeatResult.pairs.length)} retained pairs; TSV contains the entire retained set and its completeness flag.</p>
        {circularResult && <p>Wrapped arms are split at the sequence origin and listed in traversal order (→). First and second follow the shorter circular spacer,
          not numerical left-to-right order; equal spacer arcs choose the lower first start. TSV retains unrolled ends and explicit original-coordinate segments.</p>}
        <div style={{ overflowX: 'auto' }}><table aria-label="Exact repeat-pair coordinates">
          <thead><tr><th>Type</th><th>First arm</th><th>Second arm</th><th>Spacer</th></tr></thead>
          <tbody>{exactRepeatResult.pairs.slice(0, 50).map((pair, index) => <tr key={index}>
            <td>{pair.type}</td><td>{armLabel(pair.leftStart, pair.leftEnd)}</td><td>{armLabel(pair.rightStart, pair.rightEnd)}</td><td>{pair.gap}</td>
          </tr>)}</tbody>
        </table></div>
      </section>}
      <details><summary>Computed values (first 12,000 characters)</summary><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 300, overflow: 'auto' }}>{JSON.stringify(Object.fromEntries(Object.entries(acceptedAnalysis.fields).map(([key, field]) => [key, field.value])), null, 2).slice(0, 12000)}</pre></details>
      <AnalysisRecordDetails record={acceptedAnalysis} />
    </div>}
    <p>Limits: 128 recorded commands, 256 replay executions, 10 repetitions, 10 MiB including private inputs. Reference or execution-backend changes stop verification. Closing this panel cancels active work; stop recording and save a local snapshot or export JSON before closing to keep it.</p>
  </section>;
}
