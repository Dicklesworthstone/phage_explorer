import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Box, Text, useApp, useInput, useStdout } from 'ink';
import TextInput from 'ink-text-input';
import { usePhageStore } from '@phage-explorer/state';
import type { LocalGenomeView } from '../../../core/src/genome-import';
import type { ResearchView } from '../../../web/src/keyboard/ResearchWorkflow';
import { terminalGenomeLabel, terminalGenomePath, type TerminalGenomeSession, type TerminalGenomeAccepted } from '../local-genome-session';
import { TerminalResearchSession } from '../terminal-research-session';
import { TerminalNavigationSession } from '../terminal-navigation-session';
import { registerCommand, unregisterCommand } from '../commands/registry';
import { App } from './App';
import { readTerminalSize } from './terminal-size';
import { ResearchWorkflowView } from './ResearchWorkflowView';

const IMPORT_COMMAND = 'overlay.genomeImport';
const WORKFLOW_COMMAND = 'research.workflow';
export function currentTerminalGenomeView(): LocalGenomeView | undefined {
  const state = usePhageStore.getState();
  // App loads the selected record asynchronously. Never attach an old record's
  // identity to the position of a newly selected (not yet loaded) genome.
  if (state.isLoadingPhage || state.phages[state.currentPhageIndex]?.id !== state.currentPhage?.id) {
    throw new Error('The selected genome is still loading. Return to the explorer before exporting its view.');
  }
  const contentId = state.currentPhage?.localGenome?.contentId;
  return contentId ? { contentId, viewMode: state.viewMode, readingFrame: state.readingFrame, scrollPosition: state.scrollPosition,
    ...(state.selectedGeneId === null ? {} : { geneId: state.selectedGeneId }) } : undefined;
}
/** A workflow view explicitly records whether a feature was selected. */
export function currentTerminalResearchView(): ResearchView | null {
  const view = currentTerminalGenomeView();
  return view ? { ...view, geneId: view.geneId ?? null } : null;
}
/** The selected source and view are captured together before any catalog read.
 * Changing either while the worker runs invalidates the proposed snapshot.
 */
export function captureTerminalCatalogGenome(session: TerminalGenomeSession): Promise<boolean> {
  const source = usePhageStore.getState(), phage = source.currentPhage;
  if (source.isLoadingPhage || source.phages[source.currentPhageIndex]?.id !== phage?.id) {
    throw new Error('The selected genome is still loading. Return to the explorer before capturing it.');
  }
  if (!phage || phage.localGenome) throw new Error('Select a catalog genome in the explorer before capturing it for research.');
  const view = { viewMode: source.viewMode, readingFrame: source.readingFrame,
    scrollPosition: source.scrollPosition, geneId: source.selectedGeneId };
  return session.prepareCatalog(phage, view, () => {
    const current = usePhageStore.getState();
    return current.currentPhage === phage && current.phages === source.phages && current.currentPhageIndex === source.currentPhageIndex
      && current.phages[current.currentPhageIndex]?.id === phage.id && !current.isLoadingPhage
      && current.viewMode === view.viewMode && current.readingFrame === view.readingFrame
      && current.scrollPosition === view.scrollPosition && current.selectedGeneId === view.geneId;
  });
}
/** One store write: setters that individually reset scroll must not reorder the restored view. */
export function installTerminalGenomes(accepted: TerminalGenomeAccepted): void {
  const currentPhageIndex = accepted.phages.findIndex(phage => phage.id === accepted.selected.id);
  if (currentPhageIndex < 0) throw new Error('The selected local genome is not in the accepted repository.');
  usePhageStore.setState({
    phages: accepted.phages, currentPhageIndex, currentPhage: accepted.selected,
    viewMode: accepted.view.viewMode, readingFrame: accepted.view.readingFrame, scrollPosition: accepted.view.scrollPosition,
    selectedGeneId: accepted.selectedGeneId ?? accepted.view.geneId ?? null, overlays: [], overlayData: {}, model3DFullscreen: false, isLoadingPhage: false, error: null, quitConfirmPending: false,
    diffEnabled: false, diffReferencePhageId: null, diffReferenceSequence: null,
  });
}

/** The explorer is suspended while this full-screen form owns input. Cancelling
 * the form cannot leave App's key handlers consuming the filename as shortcuts.
 * On return App remounts, dropping old sequence/analysis caches while retaining
 * the accepted store selection and view. No active repository is closed here.
 */
export function LocalGenomeApp({ session, initiallyOpen = false, catalogPath }: {
  session: TerminalGenomeSession; initiallyOpen?: boolean; catalogPath?: string | null;
}): React.ReactElement {
  const [open, setOpen] = useState(initiallyOpen);
  const [researchOpen, setResearchOpen] = useState(false);
  const [research] = useState(() => new TerminalResearchSession());
  const [navigation] = useState(() => new TerminalNavigationSession(() => session.getSnapshot().repository));
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  useEffect(() => {
    registerCommand({ id: IMPORT_COMMAND, label: 'Local genomes: import, restore or export',
      description: 'Import private files, capture a catalog genome for research, or save accepted inputs and view.',
      keywords: ['file', 'fasta', 'genbank', 'gff3', 'bundle', 'private', 'import', 'export', 'catalog', 'capture', 'snapshot'], category: 'Research',
      action: () => { session.discardReview(); setResearchOpen(false); setOpen(true); } });
    registerCommand({ id: WORKFLOW_COMMAND, label: 'Research workflows: create, record and replay',
      description: 'Build a private analysis workflow, record complete results, or verify a saved recording.',
      keywords: ['workflow', 'record', 'draft', 'replay', 'results', 'archive', 'research'], category: 'Research',
      action: () => { session.discardReview(); setResearchOpen(true); setOpen(true); } });
    return () => { unregisterCommand(IMPORT_COMMAND); unregisterCommand(WORKFLOW_COMMAND); session.cancel(); research.cancel(); };
  }, [session, research]);
  return open
    ? researchOpen
      ? <ResearchWorkflowView session={research} genomes={session} onReturn={() => setResearchOpen(false)} onReviewGenomes={() => setResearchOpen(false)} captureView={currentTerminalResearchView} />
      : <TerminalGenomeView session={session} onReturn={() => setOpen(false)} onWorkflow={() => { session.discardReview(); setResearchOpen(true); }} />
    : <App repository={state.repository} navigation={navigation} catalogPath={catalogPath} />;
}

export function TerminalGenomeView({ session, onReturn, onWorkflow }: {
  session: TerminalGenomeSession; onReturn: () => void; onWorkflow?: () => void;
}): React.ReactElement {
  const { exit } = useApp(), { stdout } = useStdout();
  const { colors } = usePhageStore(state => state.currentTheme);
  const canReturn = usePhageStore(state => state.phages.length > 0);
  const catalog = usePhageStore(state => !state.isLoadingPhage && !state.currentPhage?.localGenome
    && state.phages[state.currentPhageIndex]?.id === state.currentPhage?.id ? state.currentPhage : null);
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const [mode, setMode] = useState<'menu' | 'import' | 'pair-annotation' | 'pair-sequence' | 'export'>('menu');
  const [path, setPath] = useState('');
  const [annotationPath, setAnnotationPath] = useState('');
  const [allowCollisions, setAllowCollisions] = useState(false);
  const [page, setPage] = useState(0);
  const [formError, setFormError] = useState<string | null>(null);
  const [rows, setRows] = useState(readTerminalSize(stdout).rows || 24);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    const resize = () => setRows(readTerminalSize(stdout).rows || 24);
    stdout.on?.('resize', resize);
    return () => { mounted.current = false; stdout.off?.('resize', resize); session.cancel(); };
  }, [session, stdout]);
  const perPage = Math.max(1, Math.min(8, Math.floor((rows - 15) / 3)));
  const review = state.review;
  const pages = Math.max(1, Math.ceil((review?.genomes.length ?? 0) / perPage));
  const currentPage = Math.min(page, pages - 1);
  const leave = () => { session.discardReview(); if (canReturn) onReturn(); else exit(); };
  const submitPath = () => {
    if (session.getSnapshot().busy) return;
    try {
      const selectedPath = terminalGenomePath(path);
      setFormError(null);
      if (mode === 'pair-annotation') {
        setAnnotationPath(selectedPath); setPath(''); setMode('pair-sequence');
      } else if (mode === 'import' || mode === 'pair-sequence') {
        setAllowCollisions(false); setPage(0); setMode('menu');
        const loading = mode === 'pair-sequence' ? session.prepare(annotationPath, selectedPath) : session.prepare(selectedPath);
        setAnnotationPath('');
        void loading.catch(cause => {
          if (mounted.current) setFormError(terminalGenomeLabel(String(cause)));
        });
      } else if (mode === 'export') {
        const view = currentTerminalGenomeView();
        void session.save(selectedPath, view).then(saved => {
          if (saved && mounted.current) { setMode('menu'); setPath(''); }
        }).catch(cause => { if (mounted.current) setFormError(terminalGenomeLabel(String(cause))); });
      }
    } catch (cause) { setFormError(terminalGenomeLabel(cause instanceof Error ? cause.message : String(cause))); }
  };
  useInput((input, key) => {
    // Consult the session synchronously: two input events before React rerenders
    // must not submit or accept a second operation.
    if (session.getSnapshot().busy) { if (key.escape) session.cancel(); return; }
    if (mode !== 'menu') {
      if (key.escape) { setMode('menu'); setPath(''); setAnnotationPath(''); setFormError(null); }
      return; // TextInput exclusively owns filename editing and Enter.
    }
    if (key.escape || input === 'q') { leave(); return; }
    if (input.toLowerCase() === 'i') { session.discardReview(); setMode('import'); setPath(''); setFormError(null); return; }
    if (input.toLowerCase() === 'g') { session.discardReview(); setMode('pair-annotation'); setPath(''); setAnnotationPath(''); setFormError(null); return; }
    if (input.toLowerCase() === 'k') {
      setFormError(null); setAllowCollisions(false); setPage(0);
      try {
        void captureTerminalCatalogGenome(session).catch(cause => {
          if (mounted.current) setFormError(terminalGenomeLabel(cause instanceof Error ? cause.message : String(cause)));
        });
      } catch (cause) { setFormError(terminalGenomeLabel(cause instanceof Error ? cause.message : String(cause))); }
      return;
    }
    if (input.toLowerCase() === 'e' && state.localCount) { setMode('export'); setPath(''); setFormError(null); return; }
    if (input.toLowerCase() === 'w' && onWorkflow) { onWorkflow(); return; }
    if (!review) return;
    if (input.toLowerCase() === 'c') { setAllowCollisions(value => !value); return; }
    if (key.leftArrow) setPage(Math.max(0, currentPage - 1));
    else if (key.rightArrow) setPage(Math.min(pages - 1, currentPage + 1));
    else if (key.return) {
      void session.accept(allowCollisions, installTerminalGenomes).then(accepted => {
        if (accepted && mounted.current) onReturn();
      }).catch(cause => { if (mounted.current) setFormError(terminalGenomeLabel(String(cause))); });
    }
  });
  return <Box flexDirection="column" borderStyle="round" borderColor={colors.borderLight} paddingX={1}>
    <Text bold color={colors.accent}>LOCAL GENOMES — PRIVATE SESSION</Text>
    <Text>{state.localCount} accepted local records · {state.localBases.toLocaleString()} bases</Text>
    <Text color={colors.textDim}>Importing never replaces existing records or writes genome data to the catalog.</Text>
    {state.notice && <Text color={colors.text}>{state.notice}</Text>}
    {(formError || state.error) && <Text color={colors.accent}>{formError ?? state.error}</Text>}
    {state.busy ? <>
      <Text>Working: {state.busy}. Press Esc to cancel.</Text>
      {state.busy === 'saving' && <Text color={colors.textDim}>An interrupted disk write can leave a partial new file. Existing files are never overwritten.</Text>}
    </> : mode !== 'menu' ? <>
      <Text bold>{mode === 'import' ? 'FASTA, GenBank, GFF3 or portable bundle path:'
        : mode === 'pair-annotation' ? 'Separate GFF3 annotation path (plain or gzip):'
          : mode === 'pair-sequence' ? 'Matching genomic FASTA path (plain or gzip):' : 'New portable bundle destination:'}</Text>
      {mode === 'pair-sequence' && <Text wrap="truncate-end">Annotations: {terminalGenomeLabel(annotationPath)}</Text>}
      {(mode === 'pair-annotation' || mode === 'pair-sequence') && <Text color={colors.textDim}>Both files are retained. Sequence IDs must match; the GFF3 must not also embed FASTA.</Text>}
      <TextInput value={path} onChange={setPath} onSubmit={submitPath} />
      <Text color={colors.textDim}>Enter submits · Esc returns · Paths are literal (~/ is supported; do not add shell quotes).</Text>
    </> : review ? <>
      <Text bold>Review {review.genomes.length} parsed records — not yet added</Text>
      {review.genomes.slice(currentPage * perPage, (currentPage + 1) * perPage).map(genome => <Box key={genome.phage.id} flexDirection="column">
        <Text wrap="truncate-end">{terminalGenomeLabel(genome.phage.accession)} · {terminalGenomeLabel(genome.phage.name)}</Text>
        <Text>{genome.sequence.length.toLocaleString()} bases · {genome.phage.genes.filter(g => g.type === 'CDS').length} mapped CDS · {genome.phage.localGenome!.contentId.slice(0, 12)}</Text>
        <Text wrap="truncate-end" color={colors.textDim}>{genome.warnings.length ? `${genome.warnings.length} warnings: ${terminalGenomeLabel(genome.warnings.join(' | '))}` : 'No parser warnings.'}</Text>
      </Box>)}
      <Text>Page {currentPage + 1}/{pages} · Left/Right changes page</Text>
      <Text>{review.view ? `Restore saved ${review.view.viewMode} view, frame ${review.view.readingFrame}, position ${review.view.scrollPosition}.` : 'Select the first imported record in DNA view.'}</Text>
      {state.reviewGeneId !== null && <Text>Restore selected feature {state.reviewGeneId} from the saved annotation.</Text>}
      <Text>[C] Keep different records with matching accessions: {allowCollisions ? 'YES — keep both' : 'NO — reject collisions'}</Text>
      <Text bold>Enter: add reviewed records and return · I: another file · G: GFF3 + FASTA · Esc: discard</Text>
    </> : <>
      <Text>[I] Import or restore a local file</Text>
      <Text>[G] Import separate GFF3 annotations and genomic FASTA</Text>
      <Text dimColor={!catalog} wrap="truncate-end">[K] Capture selected catalog genome for research{catalog ? ': ' + terminalGenomeLabel(catalog.name) : ''}</Text>
      <Text color={colors.textDim} wrap="truncate-end">Catalog captures preserve bases, annotations and this view; external references remain separate.</Text>
      <Text dimColor={!state.localCount}>[E] Export ALL accepted original inputs and the current local view</Text>
      {onWorkflow && <Text>[W] Create or open research workflows and browse their results</Text>}
      <Text>[Esc] {canReturn ? 'Return to the current explorer session' : 'Quit (or import a file to begin)'}</Text>
      <Text color={colors.textDim}>Local records stay in memory. Export before quitting to retain them.</Text>
    </>}
  </Box>;
}
