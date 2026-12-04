import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Box, Text, useInput, useApp, useStdout, useStdin } from 'ink';
import { usePhageStore, useOverlayStack } from '@phage-explorer/state';
import type { OverlayId, ExperienceLevel } from '@phage-explorer/state';
import type { PhageRepository } from '@phage-explorer/db-runtime';

import { Header } from './Header';
import { PhageList } from './PhageList';
import { SequenceGrid } from './SequenceGrid';
import { Model3DView } from './Model3DView';
import { GeneMap } from './GeneMap';
import { Footer } from './Footer';
import { readTerminalSize } from './terminal-size';
import { bindTerminalFunctionKeys } from './terminal-function-keys';
import { HelpOverlay } from './HelpOverlay';
import { AAKeyOverlay } from './AAKeyOverlay';
import { SearchOverlay } from './SearchOverlay';
import { ComparisonOverlay } from './ComparisonOverlay';
import { AALegend } from './AALegend';
import { AnalysisMenuOverlay } from './MenuOverlays';
import { GCOverlay } from './GCOverlay';
import { CommandPalette } from './CommandPalette';
import { SelectedCdsView } from './SelectedCdsView';
import { LogoOverlay } from './LogoOverlay';
import { SavedViewsView } from './SavedViewsView';
import { TerminalNavigationSession } from '../terminal-navigation-session';
import { SequenceComplexityOverlay } from './SequenceComplexityOverlay';
import { BendabilityOverlay } from './BendabilityOverlay';
import { PromoterOverlay } from './PromoterOverlay';
import { RepeatOverlay } from './RepeatOverlay';
import { PackagingPressureOverlay } from './PackagingPressureOverlay';
import { VirionStabilityOverlay } from './VirionStabilityOverlay';
import { TranscriptionFlowOverlay } from './TranscriptionFlowOverlay';
import { PhasePortraitOverlay } from './PhasePortraitOverlay';
import { NonBDNAOverlay } from './NonBDNAOverlay';
import { AnomalyOverlay } from './AnomalyOverlay';
import { DotPlotOverlay } from './DotPlotOverlay';
import { CGROverlay } from './CGROverlay';
import { HilbertOverlay } from './HilbertOverlay';
import { GelOverlay } from './GelOverlay';
import { CRISPROverlay } from './CRISPROverlay';
import { SelectionPressureOverlay } from './SelectionPressureOverlay';
import { SyntenyOverlay } from './SyntenyOverlay';
import { TropismOverlay } from './TropismOverlay';
import { StructureConstraintOverlay } from './StructureConstraintOverlay';
import { MosaicRadarView } from './MosaicRadarView';
import {
  computeGCskew,
  computeComplexity,
  computeBendability,
  computePromoterMarks,
  computeRepeatMarks,
  computeKmerAnomaly,
} from '../overlay-computations';
import { SimulationHubOverlay } from './SimulationHubOverlay';
import { SimulationView } from './SimulationView';
import { KmerAnomalyOverlay } from './KmerAnomalyOverlay';
import type { KmerAnomalyOverlay as KmerOverlayType } from '../overlay-computations';
import { ModuleOverlay } from './ModuleOverlay';
import { FoldQuickview } from './FoldQuickview';
import { HGTOverlay } from './HGTOverlay';
import { BiasDecompositionOverlay } from './BiasDecompositionOverlay';
import { analyzeHGTProvenance, analyzeTailFiberTropism } from '@phage-explorer/comparison';
import type { FoldEmbedding, StructuralConstraintReport, MosaicDataset, MosaicSequenceInput, PhageSummary, PhageFull, SelectedCdsSource } from '@phage-explorer/core';
import { analyzeStructuralConstraints, MOSAIC_LIMITS } from '@phage-explorer/core';
import { reconstructCdsReference } from '../../../core/src/analysis/cds-consequences';
import { initializeCommands } from '../commands/definitions';
import { unregisterCommand } from '../commands/registry';
import {
  findNextGenePosition,
  findPreviousGenePosition,
} from './gene-navigation';

const ANALYSIS_MENU_ID: OverlayId = 'analysisMenu';
const SIMULATION_MENU_ID: OverlayId = 'simulationHub';
const SIMULATION_VIEW_ID: OverlayId = 'simulationView';
const COMPLEXITY_ID: OverlayId = 'complexity';
const GC_SKEW_ID: OverlayId = 'gcSkew';
const BENDABILITY_ID: OverlayId = 'bendability';
const PROMOTER_ID: OverlayId = 'promoter';
const REPEAT_ID: OverlayId = 'repeats';
const KMER_ID: OverlayId = 'kmerAnomaly';
const MODULES_ID: OverlayId = 'modules';
const PRESSURE_ID: OverlayId = 'pressure';
const STABILITY_ID: OverlayId = 'stability';
const TRANSCRIPTION_ID: OverlayId = 'transcriptionFlow';
const BIAS_ID: OverlayId = 'biasDecomposition';
const HGT_ID: OverlayId = 'hgt';
const CRISPR_ID: OverlayId = 'crispr';
const SYNTENY_ID: OverlayId = 'synteny';
const TROPISM_ID: OverlayId = 'tropism';
const STRUCTURE_ID = 'structureConstraints' as const satisfies OverlayId;
const MOSAIC_ID: OverlayId = 'mosaicRadar';
const ANOMALY_ID: OverlayId = 'anomaly';
const DOTPLOT_ID: OverlayId = 'dotPlot';
const NONB_ID: OverlayId = 'non-b-dna';
const FOLD_EMBEDDING_MODEL = 'facebook/esm2_t6_8M_UR50D';

/** Fallback terminal geometry when the host reports nothing usable. */
export const DEFAULT_TERMINAL_COLS = 80;
export const DEFAULT_TERMINAL_ROWS = 24;

/**
 * Accept a reported terminal dimension only if it is a positive finite number.
 *
 * Guards against 0 (pty with no controlling terminal), negatives, NaN and
 * Infinity, any of which propagate into layout arithmetic and produce negative
 * widths downstream.
 */
export function sanitizeTerminalDimension(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

function proteinKmerHashEmbedding(aa: string, options?: { k?: number; dims?: number }): number[] {
  const k = options?.k ?? 3;
  const dims = options?.dims ?? 256;
  const vec = new Array<number>(dims).fill(0);
  const seq = aa.toUpperCase();
  if (seq.length < k) return vec;

  for (let i = 0; i <= seq.length - k; i++) {
    let hash = 2166136261; // FNV-1a
    for (let j = 0; j < k; j++) {
      const code = seq.charCodeAt(i + j);
      // Skip kmers that contain stop/unknowns (common in partial translations).
      if (code < 65 || code > 90 || code === 42) {
        hash = 0;
        break;
      }
      hash ^= code;
      hash = Math.imul(hash, 16777619);
    }
    if (hash === 0) continue;
    vec[(hash >>> 0) % dims] += 1;
  }

  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < vec.length; i++) vec[i] /= norm;
  return vec;
}

export async function computeEmbeddingsForPhage(args: {
  repository: PhageRepository;
  phageId: number;
  model: string;
}): Promise<FoldEmbedding[]> {
  const { repository, phageId } = args;
  const length = await repository.getFullGenomeLength(phageId);
  const genome = await repository.getSequenceWindow(phageId, 0, length);
  const genes = await repository.getGenes(phageId);

  const embeddings: FoldEmbedding[] = [];
  for (const gene of genes) {
    if (gene.type !== 'CDS') continue;
    const cds = reconstructCdsReference(gene, genome);
    if (cds.reasons.length > 0 || !cds.protein) continue;
    const aa = cds.protein.replace(/\*$/, '');
    // A terminal stop is not a residue; fewer than three residues have no 3-mers.
    if (aa.length < 3) continue;
    embeddings.push({
      geneId: gene.id,
      vector: proteinKmerHashEmbedding(aa, { k: 3, dims: 256 }),
      length: aa.length,
      name: gene.name ?? null,
      product: gene.product ?? null,
    });
  }

  // FoldEmbedding doesn't include model metadata; keep it implicit in the caller.
  void args.model;

  return embeddings;
}

/** The cache retains the exact consumed inputs; numeric IDs and sampled hashes
 * cannot distinguish replaced repositories, annotations or unsampled edits. */
export interface TerminalOverlayCacheEntry {
  repository: PhageRepository;
  sequence: string;
  phageJson: string;
  refVersion: number;
  data: Record<string, unknown>;
}
export function matchesTerminalOverlaySource(
  entry: TerminalOverlayCacheEntry | undefined, repository: PhageRepository,
  sequence: string, phageJson: string
): entry is TerminalOverlayCacheEntry {
  return entry !== undefined && entry.repository === repository
    && entry.sequence === sequence && entry.phageJson === phageJson;
}

interface AppProps {
  repository: PhageRepository;
  catalogPath?: string | null;
  foldEmbeddings?: FoldEmbedding[]; // Optional preloaded embeddings
  navigation?: TerminalNavigationSession;
}

/**
 * One modifier-bearing key binding.
 *
 * Exported with `matchModifierBinding` so the dispatch rule can be tested. The
 * bindings themselves live inside the input handler because they close over
 * component state, but the rule that decides which one fires does not, and it
 * is the rule that was wrong.
 */
export interface ModifierBinding {
  ctrl?: boolean;
  shift?: boolean;
  keys: readonly string[];
  run: () => void;
}

/**
 * Find the binding for a key press, or undefined.
 *
 * Matching is EXACT on both modifiers. That is the whole point: a binding that
 * wants ctrl must see ctrl and not shift, so plain 'p' cannot fall into the
 * Ctrl+P entry and Ctrl+P cannot fall into a plain-letter branch.
 *
 * Ink reports Ctrl+F as input 'f' with ctrl set, and Shift+Y as input 'Y' with
 * shift set, so a handler that tests `input` alone cannot tell them apart from
 * the unmodified letters. Three documented shortcuts were unreachable for
 * exactly that reason.
 */
export function matchModifierBinding(
  bindings: ReadonlyArray<ModifierBinding>,
  input: string,
  key: { ctrl?: boolean; shift?: boolean }
): ModifierBinding | undefined {
  return bindings.find(
    b =>
      (b.ctrl ?? false) === (key.ctrl ?? false) &&
      (b.shift ?? false) === (key.shift ?? false) &&
      b.keys.includes(input)
  );
}


export function App({ repository, foldEmbeddings = [], navigation: suppliedNavigation, catalogPath }: AppProps): React.ReactElement {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const { stdin } = useStdin();
  const overlayCacheRef = React.useRef<Map<number, TerminalOverlayCacheEntry>>(new Map());
  // Update during render so a late read cannot publish between a repository
  // replacement and the preceding effect's cleanup.
  const currentRepositoryRef = React.useRef(repository);
  currentRepositoryRef.current = repository;
  const [ownNavigation] = useState(() => new TerminalNavigationSession(() => currentRepositoryRef.current));
  const navigation = suppliedNavigation ?? ownNavigation;
  const navigationState = useSyncExternalStore(navigation.subscribe, navigation.getSnapshot, navigation.getSnapshot);
  const [savedViewsOpen, setSavedViewsOpen] = useState(false);
  const savedViewsOpenRef = React.useRef(savedViewsOpen);
  savedViewsOpenRef.current = savedViewsOpen;
  const navigationMounted = React.useRef(false);
  useEffect(() => {
    navigationMounted.current = true;
    const disconnect = navigation.connect();
    return () => { navigationMounted.current = false; disconnect(); };
  }, [navigation]);
  const moveHistory = React.useCallback((direction: -1 | 1) => {
    void navigation.moveHistory(direction).then(accepted => { if (!accepted && navigationMounted.current) setSavedViewsOpen(true); });
  }, [navigation]);
  const acceptedSourceRef = React.useRef<{
    repository: PhageRepository; phages: PhageSummary[]; index: number;
    phage: PhageFull; sequence: string; phageJson: string;
  } | null>(null);
  const referenceSketchesRef = React.useRef<Record<string, string>>({});
  const mosaicReferencesRef = React.useRef<{ repository: PhageRepository; phages: PhageSummary[]; records: MosaicSequenceInput[];
    excluded: MosaicDataset['excludedReferences'] } | null>(null);
  const referenceVersionRef = React.useRef(0);
  const [referenceVersion, setReferenceVersion] = useState(0);

  // Store state
  const phages = usePhageStore(s => s.phages);
  const setPhages = usePhageStore(s => s.setPhages);
  const currentPhageIndex = usePhageStore(s => s.currentPhageIndex);
  const setCurrentPhage = usePhageStore(s => s.setCurrentPhage);
  const setLoadingPhage = usePhageStore(s => s.setLoadingPhage);
  const viewMode = usePhageStore(s => s.viewMode);
  const scrollPosition = usePhageStore(s => s.scrollPosition);
  const theme = usePhageStore(s => s.currentTheme);
  const overlayStack = useOverlayStack();
  const activeOverlay = savedViewsOpen ? 'savedViews' : overlayStack.at(-1) ?? null;
  const terminalCols = usePhageStore(s => s.terminalCols);
  const terminalRows = usePhageStore(s => s.terminalRows);
  const setTerminalSize = usePhageStore(s => s.setTerminalSize);
  const error = usePhageStore(s => s.error);
  const setError = usePhageStore(s => s.setError);
  const overlayData = usePhageStore(s => s.overlayData);
  const currentError = usePhageStore(s => s.error);
  const diffEnabled = usePhageStore(s => s.diffEnabled);
  const diffReferencePhageId = usePhageStore(s => s.diffReferencePhageId);
  const setDiffReference = usePhageStore(s => s.setDiffReference);

  // Actions
  const nextPhage = usePhageStore(s => s.nextPhage);
  const prevPhage = usePhageStore(s => s.prevPhage);
  const scrollBy = React.useCallback((delta: number) => {
    const state = usePhageStore.getState();
    const bases = state.currentPhage?.genomeLength ?? 0;
    const positions = state.viewMode === 'aa' ? Math.ceil(bases / 3) : bases;
    state.setScrollPosition(Math.min(Math.max(0, positions - 1), Math.max(0, state.scrollPosition + delta)));
  }, []);
  const scrollToStart = usePhageStore(s => s.scrollToStart);
  const scrollToEnd = usePhageStore(s => s.scrollToEnd);
  const setScrollPosition = usePhageStore(s => s.setScrollPosition);
  const toggleViewMode = usePhageStore(s => s.toggleViewMode);
  const cycleReadingFrame = usePhageStore(s => s.cycleReadingFrame);
  const cycleTheme = usePhageStore(s => s.cycleTheme);
  const toggleDiff = usePhageStore(s => s.toggleDiff);
  const toggle3DModel = usePhageStore(s => s.toggle3DModel);
  const toggle3DModelPause = usePhageStore(s => s.toggle3DModelPause);
  const toggle3DModelFullscreen = usePhageStore(s => s.toggle3DModelFullscreen);
  const cycle3DModelQuality = usePhageStore(s => s.cycle3DModelQuality);
  const setOverlayData = usePhageStore(s => s.setOverlayData);
  const model3DFullscreen = usePhageStore(s => s.model3DFullscreen);
  const openOverlay = usePhageStore(s => s.openOverlay);
  const closeOverlay = usePhageStore(s => s.closeOverlay);
  const toggleOverlay = usePhageStore(s => s.toggleOverlay);
  const openComparison = usePhageStore(s => s.openComparison);
  const experienceLevel = usePhageStore(s => s.experienceLevel);
  const promoteExperienceLevel = usePhageStore(s => s.promoteExperienceLevel);
  const currentPhage = usePhageStore(s => s.currentPhage);
  // Fresh incremental jobs and cache hits publish to the same source-owned data.
  // A separate report state only updated on cache hits hid the first result.
  const structureSource = acceptedSourceRef.current;
  const structureReport = structureSource !== null && structureSource.repository === repository
    && structureSource.phage === currentPhage && structureSource.index === currentPhageIndex
    && structureSource.phages === phages
    ? (overlayData[STRUCTURE_ID] as StructuralConstraintReport | undefined) ?? null : null;
  const quitConfirmPending = usePhageStore(s => s.quitConfirmPending);
  const setQuitConfirmPending = usePhageStore(s => s.setQuitConfirmPending);

  // Initialize commands
  useEffect(() => {
    initializeCommands({ back: () => moveHistory(-1), forward: () => moveHistory(1), views: () => setSavedViewsOpen(true) });
    return () => { for (const id of ['nav.back', 'nav.forward', 'nav.savedViews']) unregisterCommand(id); };
  }, [moveHistory]);

  // Sequence state
  const [sequence, setSequence] = useState<string>('');
  const [mosaicQuery, setMosaicQuery] = useState<{ repository: PhageRepository; phage: PhageFull; input: MosaicSequenceInput } | null>(null);
  const [analysisProgress, setAnalysisProgress] = useState<string>('');

  // The inspector receives only the sequence/annotation pair accepted by the
  // current loader. Its export guard also consults the live store, before React
  // has had a chance to render a newly selected source.
  const isCurrentCdsSource = React.useCallback((source: SelectedCdsSource): boolean => {
    const accepted = acceptedSourceRef.current, state = usePhageStore.getState();
    return !!accepted && currentRepositoryRef.current === repository && source.owner === repository
      && accepted.repository === repository && accepted.phage === source.phage && accepted.sequence === source.sequence
      && accepted.phages === state.phages && accepted.index === state.currentPhageIndex
      && state.currentPhage === source.phage && state.phages[state.currentPhageIndex]?.id === source.phage.id;
  }, [repository]);
  const selectedCdsSource = React.useMemo<SelectedCdsSource | null>(() => {
    const accepted = acceptedSourceRef.current;
    if (!accepted || accepted.phage !== currentPhage || accepted.sequence !== sequence) return null;
    const source = { owner: repository, phage: accepted.phage, sequence: accepted.sequence };
    return isCurrentCdsSource(source) ? source : null;
  }, [repository, phages, currentPhageIndex, currentPhage, sequence, isCurrentCdsSource]);

  const mosaicDataset = React.useMemo<MosaicDataset | null>(() => {
    const panel = mosaicReferencesRef.current;
    if (!mosaicQuery || mosaicQuery.repository !== repository || panel?.repository !== repository || panel.phages !== phages
      || currentPhage !== mosaicQuery.phage || phages[currentPhageIndex]?.id !== mosaicQuery.phage.id) return null;
    const references = panel.records.filter(item => item.id !== mosaicQuery.input.id);
    const selected: MosaicSequenceInput[] = [];
    const excluded = panel.excluded.filter(item => item.id !== mosaicQuery.input.id);
    let remainingBases = MOSAIC_LIMITS.bases - mosaicQuery.input.sequence.length;
    for (const reference of [...references].sort((a, b) => a.label < b.label ? -1 : a.label > b.label ? 1 : 0)) {
      const reason = selected.length >= MOSAIC_LIMITS.references ? 'Omitted by the 30-reference terminal panel limit.'
        : reference.sequence.length > remainingBases ? 'Omitted: reference would exceed the 5,000,000-base portable panel budget.' : null;
      if (reason) excluded.push({ id: reference.id, label: reference.label, accession: reference.accession, reason });
      else { selected.push(reference); remainingBases -= reference.sequence.length; }
    }
    return { format: 'phage-explorer-mosaic-dataset', version: 1, name: 'Terminal reference-similarity panel',
      query: mosaicQuery.input, references: selected, excludedReferences: excluded };
  }, [mosaicQuery, repository, currentPhage, phages, currentPhageIndex, referenceVersion]);

  // Fold Quickview corpus (all phage fold embeddings)
  const [foldCorpus, setFoldCorpus] = useState<FoldEmbedding[]>(foldEmbeddings);
  const [foldCorpusLoading, setFoldCorpusLoading] = useState(false);
  const [foldCorpusError, setFoldCorpusError] = useState<string | null>(null);
  const [foldCorpusSource, setFoldCorpusSource] = useState<'db' | 'computed'>('db');

  // If embeddings are injected (e.g., tests), prefer them and skip DB loads.
  useEffect(() => {
    if (foldEmbeddings.length === 0) return;
    setFoldCorpus(foldEmbeddings);
    setFoldCorpusLoading(false);
    setFoldCorpusError(null);
    setFoldCorpusSource('db');
  }, [foldEmbeddings]);

  const loadFoldCorpus = React.useCallback(async () => {
    if (foldEmbeddings.length > 0) return;
    if (foldCorpusLoading) return;
    if (phages.length === 0) return;

    setFoldCorpusLoading(true);
    setFoldCorpusError(null);

    try {
      // 1) Prefer DB-backed embeddings when the table exists and is populated.
      if (repository.getFoldEmbeddings) {
        const perPhage = await Promise.all(
          phages.filter(p => !p.localGenome).map((p) => repository.getFoldEmbeddings?.(p.id, FOLD_EMBEDDING_MODEL) ?? Promise.resolve([]))
        );
        const flattened = perPhage.flat();
        if (flattened.length > 0) {
          setFoldCorpus(flattened);
          setFoldCorpusSource('db');
          return;
        }
      }

      // 2) Fallback: compute lightweight embeddings on demand from sequences.
      const computed: FoldEmbedding[] = [];
      for (const phage of phages) {
        if (phage.localGenome) continue;
        const perPhage = await computeEmbeddingsForPhage({
          repository,
          phageId: phage.id,
          model: FOLD_EMBEDDING_MODEL,
        });
        computed.push(...perPhage);
      }
      setFoldCorpus(computed);
      setFoldCorpusSource('computed');
      if (computed.length === 0) {
        setFoldCorpusError('No fold embeddings available (DB missing and fallback produced zero CDS embeddings).');
      }
    } catch (err) {
      setFoldCorpus([]);
      setFoldCorpusError(err instanceof Error ? err.message : String(err));
    } finally {
      setFoldCorpusLoading(false);
    }
  }, [foldEmbeddings.length, foldCorpusLoading, phages, repository]);

  // Load fold embeddings corpus on-demand when Fold Quickview opens.
  useEffect(() => {
    if (activeOverlay !== 'foldQuickview') return;
    if (currentPhage?.localGenome) return;
    if (foldEmbeddings.length > 0) return;
    if (foldCorpusLoading) return;
    if (foldCorpus.length > 0) return;
    if (phages.length === 0) return;
    if (foldCorpusError) return;
    void loadFoldCorpus();
  }, [activeOverlay, currentPhage, foldEmbeddings.length, foldCorpus.length, foldCorpusError, foldCorpusLoading, loadFoldCorpus, phages.length]);

  // Update terminal size
  useEffect(() => {
    const updateSize = () => {
      // `??` only substitutes for null/undefined, so a pty reporting 0 columns
      // (no controlling terminal, some CI harnesses) used to pass 0 straight
      // through and take the layout negative. Validate instead of coalescing.
      const { columns, rows } = readTerminalSize(stdout);
      setTerminalSize(
        sanitizeTerminalDimension(columns, DEFAULT_TERMINAL_COLS),
        sanitizeTerminalDimension(rows, DEFAULT_TERMINAL_ROWS),
      );
    };

    updateSize();
    stdout.on?.('resize', updateSize);

    return () => {
      stdout.off?.('resize', updateSize);
    };
  }, [stdout, setTerminalSize]);

  // Load phage list on mount
  useEffect(() => {
    let cancelled = false;
    const loadPhages = async () => {
      try {
        const list = await repository.listPhages();
        if (!cancelled && currentRepositoryRef.current === repository) setPhages(list);
      } catch (err) {
        if (!cancelled && currentRepositoryRef.current === repository) setError(`Failed to load phages: ${err}`);
      }
    };

    loadPhages();
    return () => { cancelled = true; };
  }, [repository, setPhages, setError]);

  // Preload reference sketches (lightweight sampled genomes) for donor inference in HGT tracer
  useEffect(() => {
    if (phages.length === 0) return;
    if (mosaicReferencesRef.current?.repository === repository && mosaicReferencesRef.current.phages === phages
      && Object.keys(referenceSketchesRef.current).length > 0) return;
    let cancelled = false;
    const load = async () => {
      try {
        const sampleSequence = (seq: string): string => {
          // Take a contiguous slice to preserve k-mers for HGT analysis.
          // Cap at 200k to cover most phages (T4 is ~169k) while limiting memory.
          return seq.substring(0, 200_000);
        };

        const entries = await Promise.all(
          phages.slice(0, 50).map(async (p): Promise<{ label: string; sketch: string; input: MosaicSequenceInput }
            | { excluded: MosaicDataset['excludedReferences'][number] }> => {
            const label = `${p.name ?? `phage-${p.id}`} (${p.host ?? 'unknown host'}) #${p.id}`;
            try {
              const len = await repository.getFullGenomeLength(p.id);
              const seq = await repository.getSequenceWindow(p.id, 0, Math.min(len, 200_000));
              if (!Number.isSafeInteger(len) || len < seq.length || !seq.length || /[^ACGTRYSWKMBDHVN]/i.test(seq)) {
                throw new Error('Reference sequence or length is unavailable.');
              }
              const sketch = sampleSequence(seq);
              const input: MosaicSequenceInput = { id: `phage-${p.id}`, label, accession: p.accession || null,
                sequence: sketch.slice(0, 150_000), source: p.localGenome ? 'local' : 'catalog',
                sourceDescription: 'Contiguous terminal repository snapshot; source range is recorded explicitly.',
                sourceReference: p.localGenome ? null : p.accession || null, sourceLicense: null,
                sourceStart: 0, sourceLength: len };
              return { label, sketch, input };
            } catch {
              // One missing shard must not prevent useful references from being
              // analyzed. Its omission remains part of the exact saved evidence.
              return { excluded: { id: `phage-${p.id}`, label, accession: p.accession || null,
                reason: 'Reference sequence could not be read as a nonempty IUPAC DNA slice from this repository snapshot.' } };
            }
          })
        );
        const sketches: Record<string, string> = {};
        for (const entry of entries) {
          if ('input' in entry) sketches[entry.label] = entry.sketch;
        }
        if (!cancelled && currentRepositoryRef.current === repository
          && usePhageStore.getState().phages === phages) {
          referenceSketchesRef.current = sketches;
          mosaicReferencesRef.current = { repository, phages, records: entries.flatMap(entry => 'input' in entry ? [entry.input] : []),
            excluded: [...entries.flatMap(entry => 'excluded' in entry ? [entry.excluded] : []), ...phages.slice(50).map(p => ({ id: `phage-${p.id}`,
              label: `${p.name ?? `phage-${p.id}`} (${p.host ?? 'unknown host'}) #${p.id}`,
              accession: p.accession || null, reason: 'Not loaded: terminal reference preload is limited to 50 genomes.' }))] };
          referenceVersionRef.current += 1;
          setReferenceVersion(v => v + 1);
        }
      } catch (err) {
        if (!cancelled && currentRepositoryRef.current === repository
          && usePhageStore.getState().phages === phages && !currentError) {
          setError(`Failed to preload donor sketches: ${err}`);
        }
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [phages, repository, setError, currentError]);

  // Load current phage data when index changes
  useEffect(() => {
    if (phages.length === 0) return;
    const selectedId = phages[currentPhageIndex]?.id;
    if (selectedId === undefined) return;
    let cancelled = false;
    const isStale = () => {
      const state = usePhageStore.getState();
      return cancelled || currentRepositoryRef.current !== repository
        || state.phages !== phages || state.currentPhageIndex !== currentPhageIndex
        || state.phages[state.currentPhageIndex]?.id !== selectedId;
    };

    const loadPhage = async () => {
      setLoadingPhage(true);
      setAnalysisProgress('Loading sequence...');
      acceptedSourceRef.current = null;
      usePhageStore.setState({ overlayData: {} });
      try {
        const prepared = navigation.takePreparedSource(repository, phages, currentPhageIndex);
        const fetched = prepared?.phage ?? await repository.getPhageById(selectedId);
        if (isStale()) return;
        // An annotation snapshot must not change while its sequence is loading.
        const phage = prepared?.phage ?? (fetched ? structuredClone(fetched) : null);

        // Load sequence
        if (phage) {
          const length = prepared?.sequence.length ?? await repository.getFullGenomeLength(phage.id);
          const seq = prepared?.sequence ?? await repository.getSequenceWindow(phage.id, 0, length);
          if (isStale()) return;
          const phageJson = JSON.stringify(phage);
          acceptedSourceRef.current = { repository, phages, index: currentPhageIndex, phage, sequence: seq, phageJson };
          setSequence(seq);
          setCurrentPhage(phage);
          navigation.acceptSource({ repository, phages, index: currentPhageIndex, phage, sequence: seq });
          setMosaicQuery({ repository, phage, input: {
            id: `phage-${phage.id}`, label: `${phage.name ?? `phage-${phage.id}`} (${phage.host ?? 'unknown host'}) #${phage.id}`,
            accession: phage.accession || null, sequence: seq, source: phage.localGenome ? 'local' : 'catalog',
            sourceDescription: 'Query from the selected terminal repository snapshot; source range is recorded explicitly.',
            sourceReference: phage.localGenome ? null : phage.accession || null, sourceLicense: null,
            sourceStart: 0, sourceLength: length,
          } });
          
          // Capture one reference context for every incremental job. A newer
          // panel is applied after this run finishes, never mixed into its cache.
          const panel = mosaicReferencesRef.current;
          const hasReferences = panel?.repository === repository && panel.phages === phages;
          const analysisReferences = hasReferences ? referenceSketchesRef.current : {};
          const analysisReferenceVersion = hasReferences ? referenceVersionRef.current : 0;
          const cache = overlayCacheRef.current.get(phage.id);
          
         if (matchesTerminalOverlaySource(cache, repository, seq, phageJson) && cache.refVersion === analysisReferenceVersion) {
             // Refresh LRU order (delete and re-set)
             overlayCacheRef.current.delete(phage.id);
             overlayCacheRef.current.set(phage.id, cache);
             
             usePhageStore.setState({ overlayData: cache.data });
             setAnalysisProgress('');
             setLoadingPhage(false);
          } else {
             // Start incremental analysis
             setLoadingPhage(false); // Allow UI to render sequence
             const partialData: any = {};
             
             const analyses = [
               { id: 'gcSkew', label: 'GC Skew', fn: () => computeGCskew(seq) },
             { id: 'complexity', label: 'Complexity', fn: () => computeComplexity(seq) },
             { id: 'bendability', label: 'Bendability', fn: () => computeBendability(seq) },
             { id: 'promoter', label: 'Promoters', fn: () => computePromoterMarks(seq) },
             { id: 'repeats', label: 'Repeats', fn: () => computeRepeatMarks(seq) },
             { id: 'kmerAnomaly', label: 'K-mer Anomaly', fn: () => computeKmerAnomaly(seq) },
             { id: 'hgt', label: 'HGT Analysis', fn: () => analyzeHGTProvenance(seq, phage.genes ?? [], analysisReferences) },
             {
               id: STRUCTURE_ID,
               label: 'Structural constraints',
               fn: () => analyzeStructuralConstraints(seq, phage.genes ?? []),
             },
             {
               id: 'tropism',
               label: 'Tail Fiber Tropism',
               fn: () => {
                 const predictions =
                   phage.tropismPredictions?.map(p => ({
                     geneId: p.geneId ?? null,
                     locusTag: p.locusTag ?? null,
                     receptor: p.receptor,
                     confidence: p.confidence,
                     evidence: p.evidence,
                     startPos: phage.genes.find(g => g.id === p.geneId)?.startPos,
                     endPos: phage.genes.find(g => g.id === p.geneId)?.endPos,
                     strand: phage.genes.find(g => g.id === p.geneId)?.strand ?? null,
                     product: phage.genes.find(g => g.id === p.geneId)?.product ?? null,
                   })) ?? [];
                 return analyzeTailFiberTropism(phage, seq, predictions);
               },
             },
             ];

             for (const job of analyses) {
               if (isStale()) return;
               setAnalysisProgress(`Analyzing ${job.label}...`);
               // Yield to UI
               await new Promise(resolve => setTimeout(resolve, 10));
               if (isStale()) return;
               
               const result = job.fn();
               partialData[job.id] = result;
               setOverlayData({ ...partialData });
             }
             
             // Cache result (LRU eviction)
             if (overlayCacheRef.current.size >= 10) {
               const oldest = overlayCacheRef.current.keys().next().value;
               if (typeof oldest === 'number') {
                 overlayCacheRef.current.delete(oldest);
               }
             }
             overlayCacheRef.current.set(phage.id, { repository, sequence: seq, phageJson,
               refVersion: analysisReferenceVersion, data: partialData });
             setAnalysisProgress('');
          }
        } else {
          setCurrentPhage(null);
          setSequence('');
          setLoadingPhage(false);
        }

        // Prefetch nearby phages
        await repository.prefetchAround(currentPhageIndex, 3);
      } catch (err) {
        if (isStale()) return;
        navigation.failSource(err);
        setError(`Failed to load phage: ${err}`);
        setLoadingPhage(false);
        setAnalysisProgress('');
      }
    };

    loadPhage();
    return () => { cancelled = true; };
  }, [repository, phages, currentPhageIndex, navigation, navigationState.loadRevision, setCurrentPhage, setLoadingPhage, setError, setOverlayData])

  // Recompute donor-contextual overlays once reference sketches have loaded
  // (or if the current phage was analyzed before sketches were available).
  useEffect(() => {
    if (!currentPhage || !sequence || analysisProgress) return;
    const source = acceptedSourceRef.current;
    const panel = mosaicReferencesRef.current;
    const state = usePhageStore.getState();
    if (!source || currentRepositoryRef.current !== repository || source.repository !== repository
      || source.phages !== phages || source.index !== currentPhageIndex
      || source.phage !== currentPhage || source.sequence !== sequence
      || state.phages !== phages || state.currentPhageIndex !== currentPhageIndex
      || state.currentPhage !== currentPhage || panel?.repository !== repository || panel.phages !== phages) return;
    const cached = overlayCacheRef.current.get(currentPhage.id);
    if (!matchesTerminalOverlaySource(cached, repository, sequence, source.phageJson)
      || cached.refVersion === referenceVersionRef.current) return;

    const hgtResult = analyzeHGTProvenance(sequence, currentPhage.genes ?? [], referenceSketchesRef.current);
    const predictions =
      currentPhage.tropismPredictions?.map(p => ({
        geneId: p.geneId ?? null,
        locusTag: p.locusTag ?? null,
        receptor: p.receptor,
        confidence: p.confidence,
        evidence: p.evidence,
        startPos: currentPhage.genes.find(g => g.id === p.geneId)?.startPos,
        endPos: currentPhage.genes.find(g => g.id === p.geneId)?.endPos,
        strand: currentPhage.genes.find(g => g.id === p.geneId)?.strand ?? null,
        product: currentPhage.genes.find(g => g.id === p.geneId)?.product ?? null,
      })) ?? [];
    const tropismResult = analyzeTailFiberTropism(currentPhage, sequence, predictions);

    setOverlayData({
      hgt: hgtResult,
      tropism: tropismResult,
    });

    // Keep the LRU cache consistent so returning to this phage does not
    // show the pre-sketch result.
    cached.data = { ...cached.data, hgt: hgtResult, tropism: tropismResult };
    cached.refVersion = referenceVersionRef.current;
  }, [repository, currentPhage, currentPhageIndex, phages, sequence, referenceVersion, analysisProgress, setOverlayData]);

  // Load diff reference sequence when needed
  useEffect(() => {
    if (!diffEnabled || !diffReferencePhageId) {
      // Only clear if we have something to clear, to avoid infinite loop if setDiffReference triggers this
      if (diffEnabled === false) {
         // We don't clear here because setDiffReference might trigger re-render.
         // But actually setDiffReference(null, null) is fine.
      }
      return;
    }

    let cancelled = false;
    const loadDiffRef = async () => {
      try {
        const length = await repository.getFullGenomeLength(diffReferencePhageId);
        const seq = await repository.getSequenceWindow(diffReferencePhageId, 0, length);
        if (!cancelled) {
          setDiffReference(diffReferencePhageId, seq);
        }
      } catch (err) {
        if (!cancelled) {
          setError(`Failed to load reference phage: ${err}`);
        }
      }
    };
    loadDiffRef();
    return () => {
      cancelled = true;
    };
  }, [diffEnabled, diffReferencePhageId, repository, setDiffReference, setError]);

  // Progressive disclosure: auto-promote after time in app (5m -> intermediate, 60m -> power)
  useEffect(() => {
    const t1 = setTimeout(() => promoteExperienceLevel('intermediate' as ExperienceLevel), 5 * 60 * 1000);
    const t2 = setTimeout(() => promoteExperienceLevel('power' as ExperienceLevel), 60 * 60 * 1000);
    
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [promoteExperienceLevel]);

  // Layout constants
  const sidebarWidth = 32;
  const gridWidth = Math.max(40, terminalCols - sidebarWidth - 4);
  const mainHeight = terminalRows - 12;

  // Ink 8 intentionally omits function keys from useInput. One raw bridge owns them,
  // including on older Ink versions; the ordinary input handler never dispatches F-keys.
  useEffect(() => bindTerminalFunctionKeys(stdin, fKey => {
    const state = usePhageStore.getState();
    if (savedViewsOpenRef.current || state.overlays.length > 0 || state.error) return;
    state.setQuitConfirmPending(false);
    const { toggleOverlay, toggle3DModel, promoteExperienceLevel, openComparison, openOverlay } = state;

    // F1: Help
    if (fKey === 'F1') {
      toggleOverlay('help');
      return;
    }

    // F2: 3D Model toggle (visually impressive)
    if (fKey === 'F2') {
      toggle3DModel();
      return;
    }

    // F3: Phase Portraits - AA property PCA (visually stunning)
    if (fKey === 'F3') {
      promoteExperienceLevel('intermediate');
      toggleOverlay('phasePortrait');
      return;
    }

    // F4: Bias Decomposition - PCA scatter plot
    if (fKey === 'F4') {
      promoteExperienceLevel('intermediate');
      toggleOverlay(BIAS_ID);
      return;
    }

    // F5: HGT Passport - Genomic islands visualization
    if (fKey === 'F5') {
      promoteExperienceLevel('intermediate');
      toggleOverlay(HGT_ID);
      return;
    }

    // F6: CRISPR spacer-reference workbench
    if (fKey === 'F6') {
      promoteExperienceLevel('intermediate');
      toggleOverlay(CRISPR_ID);
      return;
    }

    // F7: Comparison View
    if (fKey === 'F7') {
      openComparison();
      return;
    }

    // F8: Simulation Hub
    if (fKey === 'F8') {
      promoteExperienceLevel('power');
      openOverlay(SIMULATION_MENU_ID);
      return;
    }

    // F9: GC Skew
    if (fKey === 'F9') {
      promoteExperienceLevel('intermediate');
      toggleOverlay(GC_SKEW_ID);
      return;
    }

    // F10: Analysis Menu
    if (fKey === 'F10') {
      promoteExperienceLevel('intermediate');
      openOverlay(ANALYSIS_MENU_ID);
      return;
    }

  }), [stdin]);

  // Handle keyboard input (global layer is disabled while an overlay is open)
  useInput((input, key) => {
    if (key.escape && navigationState.busy) { navigation.cancel(); return; }
    if (error) {
      if (key.escape) setError(null);
      else if (input === 'q' || input === 'Q') exit();
      return;
    }
    // Clear quit confirm if user presses anything other than Esc
    if (!key.escape && quitConfirmPending) {
      setQuitConfirmPending(false);
    }

    // Global quit (only when no overlay is open)
    if (input === 'q' || input === 'Q') {
      if (quitConfirmPending) {
        exit();
      } else {
        setQuitConfirmPending(true);
      }
      return;
    }

    // Escape: fullscreen exit or quit confirmation (overlay handling is above)
    if (key.escape) {
      if (quitConfirmPending) {
        // Second Esc = quit
        exit();
        return;
      }
      if (model3DFullscreen) {
        toggle3DModelFullscreen();
      } else {
        // No overlay, no fullscreen → start quit confirmation
        setQuitConfirmPending(true);
      }
      return;
    }

    // If in fullscreen 3D mode, only allow limited controls
    if (model3DFullscreen) {
      if (input === 'z' || input === 'Z') {
        toggle3DModelFullscreen();
      } else if (input === 'p' || input === 'P' || input === 'o' || input === 'O') {
        toggle3DModelPause();
      } else if (input === 'r' || input === 'R') {
        cycle3DModelQuality();
      }
      // Ignore all other keys in fullscreen mode
      return;
    }

    const promote = (level: ExperienceLevel) => promoteExperienceLevel(level);
    const isIntermediate = experienceLevel !== 'novice';
    const isPower = experienceLevel === 'power';

    // ---------------------------------------------------------------------
    // Modifier-bearing bindings, dispatched BEFORE the plain-letter chain.
    //
    // Ink reports Ctrl+F as input 'f' with key.ctrl set, and Shift+Y as input
    // 'Y' with key.shift set. The chain below tests `input` without first
    // checking modifiers, so whichever branch came earlier won:
    //
    //   Ctrl+F  documented as fold quickview   -> cycled the reading frame
    //   Ctrl+P  documented as command palette  -> opened the promoter overlay
    //   Shift+Y documented as synteny          -> opened transcription flow
    //
    // All three were documented and unreachable. Shift+A, Shift+G, Shift+P and
    // Shift+S happened to sit before their plain-letter branches and so worked,
    // which is why the bug looked partial: the behaviour depended on the order
    // two unrelated branches happened to be written in.
    //
    // A table rather than more `if`s, for two reasons. It removes the ordering
    // dependency entirely, and it can be enumerated -- which is the precondition
    // for generating the TUI's key documentation from its bindings instead of
    // maintaining a second list by hand.
    //
    // Matching is exact on both modifiers: a binding that wants ctrl must see
    // ctrl and no shift, so plain 'p' cannot fall into the Ctrl+P entry.
    // ---------------------------------------------------------------------
    const modifierBindings: ReadonlyArray<ModifierBinding> = [
      { ctrl: true, keys: ['b', 'B'], run: () => moveHistory(-1) },
      { ctrl: true, keys: ['n', 'N'], run: () => moveHistory(1) },
      {
        shift: true,
        keys: ['a', 'A'],
        run: () => {
          promote('power');
          openOverlay(ANOMALY_ID);
        },
      },
      {
        shift: true,
        keys: ['g', 'G'],
        run: () => {
          promote('intermediate');
          toggleOverlay(NONB_ID);
        },
      },
      {
        shift: true,
        keys: ['p', 'P'],
        run: () => {
          if (!isIntermediate) {
            setError('Phase portraits unlock after ~5 minutes or once promoted.');
            return;
          }
          promote('intermediate');
          toggleOverlay('phasePortrait');
        },
      },
      {
        shift: true,
        keys: ['s', 'S'],
        run: () => {
          if (!isPower) {
            setError('Simulation hub unlocks at power tier (≈60 min or manual promotion).');
            return;
          }
          promote('power');
          openOverlay(SIMULATION_MENU_ID);
        },
      },
      {
        shift: true,
        keys: ['y', 'Y'],
        run: () => {
          if (!isIntermediate) {
            setError('Synteny alignment unlocks after ~5 minutes or once promoted.');
            return;
          }
          promote('intermediate');
          toggleOverlay(SYNTENY_ID);
        },
      },
      {
        ctrl: true,
        keys: ['f', 'F'],
        run: () => {
          promote('power');
          openOverlay('foldQuickview');
        },
      },
      {
        ctrl: true,
        keys: ['p', 'P'],
        run: () => {
          openOverlay('commandPalette');
        },
      },
    ];

    const modifierMatch = matchModifierBinding(modifierBindings, input, key);
    if (modifierMatch) {
      modifierMatch.run();
      return;
    }

    // Navigation
    if (key.downArrow) {
      nextPhage();
    } else if (key.upArrow) {
      prevPhage();
    } else if (key.leftArrow) {
      scrollBy(-10);
    } else if (key.rightArrow) {
      scrollBy(10);
    } else if (key.pageDown) {
      scrollBy(100);
    } else if (key.pageUp) {
      scrollBy(-100);
    }
    // Home/End keys - handled via common terminal escape sequences
    else if (input === '\x1b[H' || input === '\x1b[1~' || input === '\x1bOH') {
      scrollToStart();
    } else if (input === '\x1b[F' || input === '\x1b[4~' || input === '\x1bOF') {
      scrollToEnd();
    }
    // Jump to previous/next gene start
    else if (input === '[') {
      const pos = findPreviousGenePosition(currentPhage?.genes ?? [], scrollPosition, viewMode);
      if (pos !== null) setScrollPosition(pos);
    } else if (input === ']') {
      const pos = findNextGenePosition(currentPhage?.genes ?? [], scrollPosition, viewMode);
      if (pos !== null) setScrollPosition(pos);
    }

    // View controls
    else if (input === 'n' || input === 'N' || input === 'c' || input === 'C' || input === ' ') {
      toggleViewMode();
    } else if (input === 'f' || input === 'F') {
      cycleReadingFrame();
    } else if (input === 't' || input === 'T') {
      cycleTheme();
    } else if (input === 'd' || input === 'D') {
      toggleDiff();
    } else if (input === 'g' || input === 'G') {
      if (!isIntermediate) {
        setError('Advanced overlays unlock after ~5 minutes or once promoted.');
        return;
      }
      promote('intermediate');
      toggleOverlay(GC_SKEW_ID);
    } else if (input === 'y' || input === 'Y') {
      if (!isIntermediate) {
        setError('Transcription flow unlocks after ~5 minutes or once promoted.');
        return;
      }
      promote('intermediate');
      toggleOverlay(TRANSCRIPTION_ID);
    } else if (input === 'v' || input === 'V') {
      if (!isIntermediate) {
        setError('Pressure gauge unlocks after ~5 minutes or once promoted.');
        return;
      }
      promote('intermediate');
      toggleOverlay(PRESSURE_ID);
    } else if (input === 'j' || input === 'J') {
      if (!isIntermediate) {
        setError('K-mer anomaly unlocks after ~5 minutes or once promoted.');
        return;
      }
      promote('intermediate');
      toggleOverlay(KMER_ID);
    } else if (input === 'l' || input === 'L') {
      if (!isIntermediate) {
        setError('Module coherence unlocks after ~5 minutes or once promoted.');
        return;
      }
      promote('intermediate');
      toggleOverlay(MODULES_ID);
    } else if (input === 'h' || input === 'H') {
      if (!isIntermediate) {
        setError('HGT overlay unlocks after ~5 minutes or once promoted.');
        return;
      }
      promote('intermediate');
      toggleOverlay(HGT_ID);
    } else if (input === 'u' || input === 'U') {
      promote('intermediate');
      toggleOverlay(STRUCTURE_ID);
    } else if (input === 'm' || input === 'M') {
      toggle3DModel();
    } else if (input === 'z' || input === 'Z') {
      toggle3DModelFullscreen();
    } else if (input === 'b' || input === 'B') {
      if (!isIntermediate) {
        setError('Bendability overlay unlocks after ~5 minutes or once promoted.');
        return;
      }
      promote('intermediate');
      toggleOverlay(BENDABILITY_ID);
    } else if (input === 'p' || input === 'P') {
      if (!isIntermediate) {
        setError('Promoter overlay unlocks after ~5 minutes or once promoted.');
        return;
      }
      promote('intermediate');
      toggleOverlay(PROMOTER_ID);
    } else if (input === 'r' || input === 'R') {
      if (!isIntermediate) {
        setError('Repeat overlay unlocks after ~5 minutes or once promoted.');
        return;
      }
      promote('intermediate');
      toggleOverlay(REPEAT_ID);
    } else if (input === 'i' || input === 'I') {
      if (!isIntermediate) {
        setError('CRISPR overlay unlocks after ~5 minutes or once promoted.');
        return;
      }
      promote('intermediate');
      toggleOverlay(CRISPR_ID);
    } else if (input === 'e' || input === 'E') {
      if (!isIntermediate) {
        setError('Tail fiber tropism unlocks after ~5 minutes or once promoted.');
        return;
      }
      promote('intermediate');
      toggleOverlay(TROPISM_ID);
    }

    // Overlays (we already returned early if overlay is active, so just open)
    else if (input === '?') {
      toggleOverlay('help');
    } else if (input === 'k' || input === 'K') {
      toggleOverlay('aaKey');
    } else if (input === 'a' || input === 'A') {
      if (!isIntermediate) {
        setError('Analysis menu unlocks after ~5 minutes or once promoted.');
        return;
      }
      promote('intermediate');
      openOverlay(ANALYSIS_MENU_ID);
    } else if (input === 'x' || input === 'X') {
      if (!isIntermediate) {
        setError('Complexity overlay unlocks after ~5 minutes or once promoted.');
        return;
      }
      promote('intermediate');
      toggleOverlay(COMPLEXITY_ID);
    } else if (input === 's' || input === '/') {
      openOverlay('search');
    } else if (input === 'w' || input === 'W') {
      openComparison();
    } else if (input === ':') {
      openOverlay('commandPalette');
    }
  }, { isActive: !savedViewsOpen && (!activeOverlay || Boolean(error)) });

  const colors = theme.colors;

  // Calculate list height (account for 3D model view)
  const listHeight = Math.max(5, mainHeight - 18);

  // Keep the source loader alive while this full-screen view owns input.
  if (savedViewsOpen) return <SavedViewsView session={navigation} onClose={() => setSavedViewsOpen(false)} />;

  // Error display
  if (error) {
    return (
      <Box flexDirection="column" padding={2}>
        <Text color="red" bold>Error: {error}</Text>
        <Text color="gray">Escape to return to the genome · Q to quit</Text>
      </Box>
    );
  }

  // The full-screen inspector owns input while remaining on this exact loader.
  if (activeOverlay === 'selectedCds') {
    return <SelectedCdsView source={selectedCdsSource} isCurrentSource={isCurrentCdsSource}
      onClose={() => closeOverlay('selectedCds')} />;
  }
  if (activeOverlay === 'logo') {
    return <LogoOverlay source={selectedCdsSource} isCurrentSource={isCurrentCdsSource}
      onClose={() => closeOverlay('logo')} />;
  }

  // Loading display
  if (phages.length === 0) {
    return (
      <Box flexDirection="column" padding={2}>
        <Text color={colors.accent}>Loading phage database...</Text>
      </Box>
    );
  }

  // Fullscreen 3D model mode
  if (model3DFullscreen) {
    return (
      <Box flexDirection="column" width={terminalCols} height={terminalRows}>
        <Model3DView
          width={terminalCols}
          height={terminalRows - 1}
          fullscreen
        />
        <Box paddingX={1}>
          <Text color={colors.textDim}>
            Z: Exit Fullscreen  O/P: Pause  R: Quality  Q: Quit
          </Text>
        </Box>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" width={terminalCols} height={terminalRows}>
      {/* Header */}
      <Header />

      {/* Main content area */}
      <Box flexGrow={1}>
        {/* Sidebar: Phage list + 3D model */}
        <Box flexDirection="column" width={sidebarWidth}>
          <PhageList width={sidebarWidth} height={listHeight} />
          <Model3DView width={sidebarWidth} height={16} />
        </Box>

        {/* Sequence grid */}
        <SequenceGrid
          sequence={sequence}
          width={gridWidth}
          height={mainHeight}
          genomeLength={currentPhage?.genomeLength ?? sequence.length}
          kmerOverlay={overlayData.kmerAnomaly as KmerOverlayType | null}
        />
      </Box>

      {/* Gene map */}
      <GeneMap width={terminalCols - 2} />

      {/* Amino acid legend (shows in corner when in AA view mode) */}
      {viewMode === 'aa' && (
        <Box position="absolute" marginLeft={Math.max(0, terminalCols - 28)} marginTop={1}>
          <AALegend />
        </Box>
      )}

      {/* Quit Confirmation Bar */}
      {quitConfirmPending && (
        <Box
          borderStyle="round"
          borderColor={theme.colors.error}
          paddingX={2}
          justifyContent="center"
        >
          <Text color={theme.colors.error} bold>
            ⚠ Press Esc or Q again to quit, any other key to cancel
          </Text>
        </Box>
      )}

      {/* Footer */}
      {!quitConfirmPending && <Footer />}

      {/* Analysis Progress */}
      {analysisProgress && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, terminalCols - 24)}
          marginTop={Math.max(0, terminalRows - 3)}
        >
          <Text color="cyan">⟳ {analysisProgress}</Text>
        </Box>
      )}

      {/* Overlays */}
      {activeOverlay === 'help' && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 50) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 20) / 2))}
        >
          <HelpOverlay catalogPath={catalogPath} />
        </Box>
      )}

      {activeOverlay === 'aaKey' && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 60) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 18) / 2))}
        >
          <AAKeyOverlay />
        </Box>
      )}

      {activeOverlay === 'search' && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 84) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 22) / 2))}
        >
          <SearchOverlay repository={repository} width={Math.min(84, terminalCols)} height={Math.min(22, terminalRows)} />
        </Box>
      )}

      {activeOverlay === ANALYSIS_MENU_ID && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 70) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 20) / 2))}
        >
          <AnalysisMenuOverlay onClose={() => closeOverlay(ANALYSIS_MENU_ID)} />
        </Box>
      )}

      {activeOverlay === SIMULATION_MENU_ID && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 80) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 24) / 2))}
        >
          <SimulationHubOverlay
            onClose={() => closeOverlay(SIMULATION_MENU_ID)}
            genomeSequence={mosaicQuery?.repository === repository && mosaicQuery.phage === currentPhage
              && phages[currentPhageIndex]?.id === currentPhage?.id ? mosaicQuery.input.sequence : null}
          />
        </Box>
      )}

      {activeOverlay === 'gcSkew' && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 80) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 14) / 2))}
        >
          <GCOverlay sequence={sequence} />
        </Box>
      )}

      {activeOverlay === 'bendability' && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 80) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 12) / 2))}
        >
          <BendabilityOverlay sequence={sequence} />
        </Box>
      )}

      {activeOverlay === 'promoter' && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 72) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 12) / 2))}
        >
          <PromoterOverlay sequence={sequence} />
        </Box>
      )}

      {activeOverlay === PRESSURE_ID && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 90) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 14) / 2))}
        >
          <PackagingPressureOverlay />
        </Box>
      )}

      {activeOverlay === STABILITY_ID && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 96) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 18) / 2))}
        >
          <VirionStabilityOverlay />
        </Box>
      )}

      {activeOverlay === TRANSCRIPTION_ID && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 90) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 14) / 2))}
        >
          <TranscriptionFlowOverlay
            sequence={sequence}
            genomeLength={currentPhage?.genomeLength ?? sequence.length}
          />
        </Box>
      )}

      {activeOverlay === 'repeats' && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 72) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 12) / 2))}
        >
          <RepeatOverlay sequence={sequence} />
        </Box>
      )}

      {activeOverlay === 'modules' && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 84) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 18) / 2))}
        >
          <ModuleOverlay />
        </Box>
      )}

      {activeOverlay === 'hgt' && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 92) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 24) / 2))}
        >
          <HGTOverlay />
        </Box>
      )}

      {activeOverlay === TROPISM_ID && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 84) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 20) / 2))}
        >
          <TropismOverlay repository={repository} />
        </Box>
      )}

      {activeOverlay === STRUCTURE_ID && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 94) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 24) / 2))}
        >
          <StructureConstraintOverlay proteinReport={structureReport} />
        </Box>
      )}

      {activeOverlay === NONB_ID && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 80) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 20) / 2))}
        >
          <NonBDNAOverlay sequence={sequence} />
        </Box>
      )}

      {activeOverlay === 'cgr' && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 86) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 24) / 2))}
        >
          <CGROverlay sequence={sequence} />
        </Box>
      )}

      {activeOverlay === DOTPLOT_ID && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 94) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 26) / 2))}
        >
          <DotPlotOverlay sequence={sequence} />
        </Box>
      )}

      {activeOverlay === 'selectionPressure' && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 90) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 22) / 2))}
        >
          <SelectionPressureOverlay repository={repository} />
        </Box>
      )}

      {activeOverlay === 'hilbert' && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 80) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 24) / 2))}
        >
          <HilbertOverlay sequence={sequence} />
        </Box>
      )}

      {activeOverlay === 'gel' && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 96) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 24) / 2))}
        >
          <GelOverlay sequence={sequence} />
        </Box>
      )}

      {activeOverlay === CRISPR_ID && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - Math.min(94, terminalCols - 2)) / 2))}
          marginTop={2}
        >
          <CRISPROverlay repository={repository} />
        </Box>
      )}

      {activeOverlay === SYNTENY_ID && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 94) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 24) / 2))}
        >
          <SyntenyOverlay repository={repository} />
        </Box>
      )}

      {activeOverlay === MOSAIC_ID && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 96) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 20) / 2))}
        >
          <MosaicRadarView
            dataset={mosaicDataset}
          />
        </Box>
      )}

      {activeOverlay === BIAS_ID && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 96) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 24) / 2))}
        >
          <BiasDecompositionOverlay repository={repository} />
        </Box>
      )}

      {activeOverlay === 'phasePortrait' && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 84) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 22) / 2))}
        >
          <PhasePortraitOverlay sequence={sequence} />
        </Box>
      )}

      {activeOverlay === 'foldQuickview' && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 90) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 22) / 2))}
        >
          <FoldQuickview
            embeddings={foldEmbeddings.length > 0 ? foldEmbeddings : foldCorpus}
            genomeSequence={sequence}
            loading={foldEmbeddings.length === 0 && foldCorpusLoading}
            error={foldEmbeddings.length === 0 ? foldCorpusError : null}
            corpusSource={foldEmbeddings.length > 0 ? 'db' : foldCorpusSource}
            onReload={foldEmbeddings.length > 0 ? undefined : () => void loadFoldCorpus()}
          />
        </Box>
      )}

      {activeOverlay === 'kmerAnomaly' && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 80) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 16) / 2))}
        >
          <KmerAnomalyOverlay />
        </Box>
      )}

      {activeOverlay === 'anomaly' && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 80) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 16) / 2))}
        >
          <AnomalyOverlay sequence={sequence} />
        </Box>
      )}

      {activeOverlay === 'complexity' && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 90) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 26) / 2))}
        >
          <SequenceComplexityOverlay
            sequence={sequence}
            phageName={currentPhage?.name ?? 'Unknown phage'}
            genomeLength={currentPhage?.genomeLength ?? sequence.length}
            onClose={() => closeOverlay('complexity')}
          />
        </Box>
      )}

      {activeOverlay === 'commandPalette' && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 70) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 18) / 2))}
        >
          <CommandPalette onClose={() => closeOverlay('commandPalette')} />
        </Box>
      )}

      {activeOverlay === 'comparison' && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 90) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 35) / 2))}
        >
          <ComparisonOverlay repository={repository} />
        </Box>
      )}

      {activeOverlay === SIMULATION_VIEW_ID && (
        <Box
          position="absolute"
          marginLeft={Math.max(0, Math.floor((terminalCols - 90) / 2))}
          marginTop={Math.max(0, Math.floor((terminalRows - 24) / 2))}
        >
          <SimulationView onClose={() => closeOverlay(SIMULATION_VIEW_ID)} />
        </Box>
      )}
    </Box>
  );
}
