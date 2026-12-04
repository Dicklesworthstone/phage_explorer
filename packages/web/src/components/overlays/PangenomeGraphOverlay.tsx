/** Private sequence-graph workspace, with the existing annotation illustration kept explicitly separate. */
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { exportPangenomeVcf, exportPangenomeReferenceFasta, constructPangenomeGraph, exportPangenomeOriginalFasta, mapPangenomeNodeToOriginal, exportAlignmentGfa, exportPangenomeAlignment, serializePangenomeInput, serializeAnalysisRecord,
  DEFAULT_AFFINE_PENALTIES, resolveAffinePenalties, type AffinePenalties,
  exportPangenomeInversionsTsv, resolvePangenomeInversionOptions,
  type AlignmentGraphOptions, type AlignmentPangenome, type AlignmentVariant } from '@phage-explorer/core';
import { useHotkey } from '../../hooks';
import { usePhageStore } from '@phage-explorer/state';
import { useTheme } from '../../hooks/useTheme';
import { ActionIds } from '../../keyboard';
import { Overlay } from './Overlay';
import { useOverlay } from './OverlayProvider';
import { AnalysisRecordDetails } from './primitives/OverlayProvenance';
import { downloadString } from '../../utils/export';
import { PangenomeSession, pangenomeLocalLocus, pangenomeVariantNode, pangenomeRequestFromLocalGenomes, pangenomeRequestFromFile,
  type PangenomeLocus, type PangenomeRequest, type PangenomeAccepted } from '../../workers/PangenomeSession';
import { useLocalGenomes } from '../../db/local-genomes';
import { browserViewSource, type BrowserNavigationSession } from '../../hooks/BrowserNavigationSession';
import { PangenomeCdsPanel } from './PangenomeCdsPanel';
import { SavedResearchPanel } from './SavedResearchPanel';

// Memory only, retained across panel close/reopen. Closing still cancels work.
const session = new PangenomeSession(() => new Worker(new URL('../../workers/pangenome.worker.ts', import.meta.url), { type: 'module' }));
const BLOCKS_PER_PAGE = 24;
const shortSequence = (sequence: string) => sequence ? sequence.length > 240 ? `${sequence.slice(0, 240)}… (${sequence.length} bases; full allele in export)` : sequence : '∅';

function SequenceGraph({ graph, pathId, page, inspect }: {
  graph: AlignmentPangenome; pathId: string; page: number; inspect: (id: string) => void;
}): React.ReactElement {
  const { theme } = useTheme(), colors = theme.colors;
  const start = page * BLOCKS_PER_PAGE;
  const visible = graph.nodes.filter(n => n.block >= start && n.block < start + BLOCKS_PER_PAGE);
  const levels = new Map<number, number>();
  const positions = new Map(visible.map(node => {
    const level = levels.get(node.block) ?? 0; levels.set(node.block, level + 1);
    return [node.id, { x: 50 + (node.block - start) * 84, y: 40 + level * 42 }];
  }));
  const width = Math.max(320, Math.min(BLOCKS_PER_PAGE, graph.diagnostics.blocks - start) * 84 + 20);
  const height = Math.max(130, Math.max(1, ...levels.values()) * 42 + 30);
  return <figure style={{ margin: 0 }}>
    <div style={{ overflow: 'auto', maxHeight: 520, border: `1px solid ${colors.borderLight}` }}>
      <svg width={width} height={height} role="img" aria-label="Alignment-derived sequence graph">
        <title>Exact sequence segments and input paths; horizontal spacing is by alignment block, not genomic distance.</title>
        {graph.edges.map(edge => {
          const from = positions.get(edge.from), to = positions.get(edge.to);
          if (!from || !to) return null;
          const selected = edge.pathIds.includes(pathId);
          return <line key={`${edge.from}:${edge.to}`} x1={from.x + 25} y1={from.y} x2={to.x - 25} y2={to.y}
            stroke={selected ? colors.accent : colors.textDim} strokeWidth={selected ? 3 : 1} opacity={selected ? 1 : 0.4} />;
        })}
        {visible.map(node => {
          const position = positions.get(node.id)!;
          return <g key={node.id} role="button" tabIndex={0} aria-label={`Inspect node ${node.id}`} onClick={() => inspect(node.id)}
            onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); inspect(node.id); } }}>
            <rect x={position.x - 25} y={position.y - 13} width={50} height={26} rx={4}
              fill={colors.backgroundAlt} stroke={node.pathIds.includes(pathId) ? colors.accent : node.core ? colors.primary : colors.textDim}
              strokeWidth={node.pathIds.includes(pathId) ? 3 : 1} strokeDasharray={node.ambiguous ? '3 2' : undefined} />
            <text x={position.x} y={position.y + 4} textAnchor="middle" fontSize={11} fill={colors.text}>{node.id}</text>
            <title>{node.sequence.length} bases; {node.pathIds.length} input paths; {node.core ? 'shared unambiguous' : node.ambiguous ? 'contains ambiguity' : 'variable membership'}</title>
          </g>;
        })}
      </svg>
    </div>
    <figcaption>Highlighted links follow the selected input sequence. Dashed nodes contain ambiguity. Only links with both ends on this page are drawn;
      exports contain the complete graph. A path skipping a node is not automatically a biological deletion.</figcaption>
  </figure>;
}

export function PangenomeInversionPanel({ accepted, busy, run }: {
  accepted: PangenomeAccepted; busy: boolean; run: (request: PangenomeRequest) => Promise<void>;
}): React.ReactElement | null {
  const experiment = accepted.inversions;
  const [minimumLength, setMinimumLength] = useState('20');
  const [flankLength, setFlankLength] = useState('10');
  const [minimumChangedBases, setMinimumChangedBases] = useState('2');
  const [page, setPage] = useState(0);
  const [exportError, setExportError] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const scanOwner = useRef<symbol | null>(null);
  useEffect(() => {
    setScanError(null);
    return () => { scanOwner.current = null; };
  }, [accepted]);
  useEffect(() => {
    const options = experiment?.result.options ?? resolvePangenomeInversionOptions();
    setMinimumLength(String(options.minimumLength)); setFlankLength(String(options.flankLength));
    setMinimumChangedBases(String(options.minimumChangedBases)); setPage(0); setExportError(null);
  }, [accepted.record?.resultId, experiment?.record.resultId]);
  if (!accepted.graph || !accepted.record) return null;
  let options: ReturnType<typeof resolvePangenomeInversionOptions> | null = null;
  let optionError: string | null = null;
  try {
    if (![minimumLength, flankLength, minimumChangedBases].every(value => /^\d+$/.test(value))) {
      throw new Error('Inversion scan settings require whole numbers.');
    }
    options = resolvePangenomeInversionOptions({ minimumLength: Number(minimumLength),
      flankLength: Number(flankLength), minimumChangedBases: Number(minimumChangedBases) });
  } catch (cause) { optionError = cause instanceof Error ? cause.message : String(cause); }
  const supplied = accepted.graph.options.alignment === 'provided';
  const candidates = experiment?.result.candidates ?? [];
  const pages = Math.max(1, Math.ceil(candidates.length / 100)), currentPage = Math.min(page, pages - 1);
  const changed = !!experiment && !!options && (['minimumLength', 'flankLength', 'minimumChangedBases'] as const)
    .some(key => options![key] !== experiment.result.options[key]);
  const scan = async () => {
    if (busy || !options || !accepted.record) return;
    const owner = Symbol(); scanOwner.current = owner; setScanError(null);
    try {
      await run({ kind: 'inversions',
        parentContent: experiment?.parentContent ?? accepted.recordContent ?? serializeAnalysisRecord(accepted.record), options });
    } catch (cause) {
      if (scanOwner.current === owner) setScanError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const save = (format: 'json' | 'tsv') => {
    if (!experiment) return;
    try {
      const content = format === 'json' ? serializeAnalysisRecord(experiment.record) : exportPangenomeInversionsTsv(experiment);
      downloadString(content, 'pangenome-inversion-signatures.' + format,
        format === 'json' ? 'application/json' : 'text/tab-separated-values');
      setExportError(null);
    } catch (cause) { setExportError(cause instanceof Error ? cause.message : String(cause)); }
  };
  return <section aria-label="Exact inversion-compatible blocks" style={{ border: '1px solid var(--color-border)', padding: '.75rem' }}>
    <h3>Exact inversion-compatible blocks</h3>
    <p>Scan a supplied coordinate alignment for query blocks equal to the reverse complement of the reference block,
      with changed bases and exact unchanged flanks. Gaps and ambiguous bases break the evidence.
      The scan reports the largest supported core at each center; shorter alternatives at that center are not listed.
      Sequence signatures alone do not establish a rearrangement event, its direction, or its time.</p>
    {!supplied ? <p>Supply an external coordinate alignment and build with “Use provided alignment” to enable this scan.
      The automatic collinear aligners do not establish correspondence through an internal inversion.</p> :
      <form onSubmit={event => { event.preventDefault(); void scan(); }}>
        <fieldset disabled={busy} style={{ display: 'flex', flexWrap: 'wrap', gap: '.75rem' }}>
          <legend>Scan the accepted supplied alignment</legend>
          <label>Minimum block length <input type="number" min={2} step={1} value={minimumLength}
            onChange={event => setMinimumLength(event.target.value)} /></label>
          <label>Exact flank length <input type="number" min={1} max={256} step={1} value={flankLength}
            onChange={event => setFlankLength(event.target.value)} /></label>
          <label>Minimum changed bases <input type="number" min={1} step={1} value={minimumChangedBases}
            onChange={event => setMinimumChangedBases(event.target.value)} /></label>
          <button type="submit" disabled={!!optionError}>Scan inversion-compatible blocks</button>
        </fieldset>
        {optionError && <p role="alert">{optionError}</p>}
      </form>}
    {scanError && <p role="alert">{scanError}</p>}
    {experiment && <div data-testid="pangenome-inversions" data-result-id={experiment.record.resultId}>
      <p>{candidates.length} inversion-compatible {candidates.length === 1 ? 'block' : 'blocks'} in the accepted alignment.
        Submitted minimum length / flank / changed bases: {experiment.result.options.minimumLength} / {experiment.result.options.flankLength} / {experiment.result.options.minimumChangedBases}.
        {changed && ' Edited settings are not applied; the displayed result and exports retain the submitted settings.'}</p>
      <p>Reference: {experiment.result.referenceId}. All intervals below are 0-based, half-open. Equivalent unchanged-end
        extensions are retained as maximal tract intervals; they do not identify unique biological breakpoints.</p>
      {experiment.result.warnings.map((warning, index) => <p key={index}>{warning}</p>)}
      {candidates.length === 0 ? <p>No exact supported block met these settings. This does not exclude inversions outside
        the supplied correspondence, through ambiguous sequence or gaps, or with additional changes.</p> : <>
        <div style={{ overflowX: 'auto' }}><table aria-label="Exact inversion-compatible block coordinates">
          <thead><tr><th>Query</th><th>Alignment columns</th><th>Reference interval</th><th>Query interval</th><th>Bases</th><th>Changed bases</th><th>Maximal alignment tract</th></tr></thead>
          <tbody>{candidates.slice(currentPage * 100, (currentPage + 1) * 100).map(candidate => <tr key={candidate.id}>
            <td>{candidate.sequenceId}</td><td>[{candidate.alignmentStart}, {candidate.alignmentEnd})</td>
            <td>[{candidate.referenceStart}, {candidate.referenceEnd})</td><td>[{candidate.queryStart}, {candidate.queryEnd})</td>
            <td>{candidate.length}</td><td>{candidate.changedBases}</td><td>[{candidate.maximalTractStart}, {candidate.maximalTractEnd})</td>
          </tr>)}</tbody>
        </table></div>
        {pages > 1 && <div><button type="button" disabled={busy || currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous inversion blocks</button>
          <span> Page {currentPage + 1} of {pages} </span>
          <button type="button" disabled={busy || currentPage + 1 === pages} onClick={() => setPage(currentPage + 1)}>Next inversion blocks</button></div>}
      </>}
      <button type="button" disabled={busy} onClick={() => save('json')}>Export inversion experiment JSON</button>
      <button type="button" disabled={busy} onClick={() => save('tsv')}>Export inversion blocks TSV</button>
      <p>The JSON retains the complete parent experiment for numerical replay. The TSV includes every accepted block,
        independent of this table's page. Import an inversion experiment JSON above to verify and restore it.</p>
      <AnalysisRecordDetails record={experiment.record} />
    </div>}
    {exportError && <p role="alert">{exportError}</p>}
  </section>;
}

export function PangenomeGraphOverlay({ navigationSession }: { navigationSession: BrowserNavigationSession }): React.ReactElement | null {
  const { isOpen, toggle, close } = useOverlay(), { theme } = useTheme(), colors = theme.colors;
  const open = isOpen('pangenomeGraph');
  const phage = usePhageStore(state => state.currentPhage);
  const localGenomes = useLocalGenomes(state => state.genomes);
  const [localIds, setLocalIds] = useState<string[]>([]);
  useEffect(() => { setLocalIds(ids => ids.filter(id => localGenomes.some(g => g.phage.localGenome?.contentId === id))); }, [localGenomes]);
  const [illustratedPhageId, setIllustratedPhageId] = useState<number | null>(null);
  const illustration = useMemo(() => phage && phage.id === illustratedPhageId
    ? constructPangenomeGraph(phage, [], { demonstration: true }) : null, [phage, illustratedPhageId]);
  useEffect(() => { setIllustratedPhageId(null); }, [phage?.id]);
  useHotkey(ActionIds.OverlayPangenomeGraph, () => toggle('pangenomeGraph'));
  const { accepted, busy: computeBusy, phase, error, notice } = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const [libraryBusy, setLibraryBusy] = useState(false);
  const [navigationBusy, setNavigationBusy] = useState(false);
  const navigationOwner = useRef<AbortController | null>(null);
  const busy = computeBusy || libraryBusy || navigationBusy;
  const [pasted, setPasted] = useState('');
  const [draft, setDraft] = useState<AlignmentGraphOptions | null>(null);
  const [pathId, setPathId] = useState('');
  const [blockPage, setBlockPage] = useState(0);
  const [nodeId, setNodeId] = useState('');
  const [variantId, setVariantId] = useState('');
  const [variantPage, setVariantPage] = useState(0);
  const [typeFilter, setTypeFilter] = useState<AlignmentVariant['type'] | 'all'>('all');
  const [pathOnly, setPathOnly] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  useEffect(() => { if (open) session.activate(); else session.deactivate(); return session.deactivate; }, [open]);
  useEffect(() => {
    setNavigationBusy(false);
    return () => {
      const owner = navigationOwner.current; navigationOwner.current = null; owner?.abort();
    };
  }, [open, accepted]);
  useEffect(() => {
    if (accepted) setDraft({ ...accepted.options });
    setPathId(accepted?.graph?.paths.find(p => p.sequenceId === accepted.options.referenceId)?.id ?? '');
    setNodeId(''); setVariantId(''); setBlockPage(0); setVariantPage(0); setExportError(null);
  }, [accepted]);
  useEffect(() => { setVariantPage(0); }, [typeFilter, pathOnly, pathId]);
  const graph = accepted?.graph, record = accepted?.record;
  const variants = useMemo(() => graph?.variants.filter(v => (typeFilter === 'all' || v.type === typeFilter) &&
    (!pathOnly || v.pathIds.includes(pathId))) ?? [], [graph, typeFilter, pathOnly, pathId]);
  if (!open) return null;
  const selectedNode = graph?.nodes.find(n => n.id === nodeId);
  const selectedVariant = graph?.variants.find(v => v.id === variantId);
  const originalSegments = graph && selectedNode?.pathIds.includes(pathId)
    ? mapPangenomeNodeToOriginal(graph, pathId, selectedNode.id) : null;
  const pathName = (id: string) => graph?.paths.find(p => p.id === id)?.sequenceId ?? id;
  const changed = !!draft && !!accepted && ((['referenceId', 'alignment', 'terminalGaps', 'normalization'] as const).some(key => draft[key] !== accepted.options[key]) ||
    (['mismatch', 'gapOpen', 'gapExtend'] as const).some(key => draft.affinePenalties?.[key] !== accepted.options.affinePenalties?.[key]));
  let penaltyError: string | null = null;
  if (draft?.alignment === 'affine') {
    try { resolveAffinePenalties(draft.affinePenalties); }
    catch (cause) { penaltyError = cause instanceof Error ? cause.message : String(cause); }
  }
  const blockPages = Math.max(1, Math.ceil((graph?.diagnostics.blocks ?? 0) / BLOCKS_PER_PAGE));
  const variantPages = Math.max(1, Math.ceil(variants.length / 100)), currentVariantPage = Math.min(variantPage, variantPages - 1);
  const loadFile = (file: File | undefined) => {
    if (!file) return;
    void session.run(pangenomeRequestFromFile(file));
  };
  const save = (kind: 'input' | 'record' | 'gfa' | 'alignment' | 'original' | 'vcf' | 'reference') => {
    if (!accepted) return;
    try {
      if (kind === 'input') downloadString(serializePangenomeInput(accepted.input), 'pangenome-input.json', 'application/json');
      else if (kind === 'record' && record) downloadString(serializeAnalysisRecord(record), 'pangenome-analysis.json', 'application/json');
      else if (kind === 'gfa' && graph) downloadString(exportAlignmentGfa(graph), 'pangenome.gfa', 'text/plain');
      else if (kind === 'alignment' && graph) downloadString(exportPangenomeAlignment(graph), 'pangenome-alignment.fasta', 'text/plain');
      else if (kind === 'original' && graph) downloadString(exportPangenomeOriginalFasta(graph), 'pangenome-original.fasta', 'text/plain');
      else if (kind === 'vcf' && graph && record) downloadString(exportPangenomeVcf(graph, record.resultId), 'pangenome.vcf', 'text/plain');
      else if (kind === 'reference' && graph) downloadString(exportPangenomeReferenceFasta(graph), 'pangenome-reference.fasta', 'text/plain');
      setExportError(null);
    } catch (cause) { setExportError(cause instanceof Error ? cause.message : String(cause)); }
  };
  const restoreLocal = async (content: string, signal: AbortSignal) => {
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    const previous = session.getSnapshot().accepted;
    const cancel = () => session.cancel(); signal.addEventListener('abort', cancel, { once: true });
    try {
      await session.run({ kind: 'import', content, filename: 'saved-pangenome-analysis.json' });
      if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      const next = session.getSnapshot();
      if (next.error) throw new Error(next.error);
      if (next.accepted === previous || !next.accepted?.verified) throw new DOMException('Pangenome restore cancelled', 'AbortError');
    } finally { signal.removeEventListener('abort', cancel); }
  };
  const openLocus = async (locus: PangenomeLocus) => {
    if (!accepted || busy) return;
    const owner = new AbortController(); navigationOwner.current = owner;
    const origin = usePhageStore.getState();
    setNavigationBusy(true); setExportError(null);
    try {
      const target = pangenomeLocalLocus(accepted, useLocalGenomes.getState().genomes, locus);
      const source = await browserViewSource({ phage: target.genome.phage, sequence: target.genome.sequence });
      if (owner.signal.aborted || navigationOwner.current !== owner) return;
      const current = usePhageStore.getState();
      if (session.getSnapshot().accepted !== accepted || current.phages !== origin.phages || current.currentPhage !== origin.currentPhage
        || current.currentPhageIndex !== origin.currentPhageIndex || current.scrollPosition !== origin.scrollPosition
        || current.viewMode !== origin.viewMode || current.readingFrame !== origin.readingFrame || current.selectedGeneId !== origin.selectedGeneId) {
        throw new Error('The graph or explorer view changed before navigation. Choose the locus again.');
      }
      // The local workspace can change while its source fingerprint is computed.
      pangenomeLocalLocus(accepted, useLocalGenomes.getState().genomes, locus);
      const restored = await navigationSession.restoreView({ source, view: { ...target.view, geneId: null } }, owner.signal);
      if (owner.signal.aborted || navigationOwner.current !== owner) return;
      if (!restored) throw new Error(navigationSession.getSnapshot().error ?? navigationSession.getSnapshot().notice ?? 'Locus navigation was cancelled.');
      close('pangenomeGraph');
    } catch (cause) {
      if (!owner.signal.aborted && navigationOwner.current === owner) setExportError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (navigationOwner.current === owner) { navigationOwner.current = null; setNavigationBusy(false); }
    }
  };
  return <Overlay id="pangenomeGraph" title="SEQUENCE PANGENOME & VARIANTS" size="xl"
    provenanceBadge={<span data-testid="pangenome-source">{!accepted ? 'No sequence input' : accepted.input.source === 'demo' ? 'Synthetic sequence example' : 'Local sequence input'}</span>}>
    <div style={{ display: 'grid', gap: '1rem', color: colors.text, overflowWrap: 'anywhere', minWidth: 0 }}>
      <p>Build graphs from your own sequences, not annotation templates. Inputs remain in browser memory and are not uploaded by this tool.
        This workspace is independent of the catalog selection. Save a completed experiment locally or export JSON before reloading.</p>
      <SavedResearchPanel kind="pangenome" suggestedName={accepted?.input.name ?? 'Pangenome experiment'} disabled={computeBusy || navigationBusy}
        capture={record ? () => serializeAnalysisRecord(accepted?.inversions?.record ?? record) : null} restore={restoreLocal} onActivityChange={setLibraryBusy} />
      {!accepted && <p>Comparative sequence evidence has not been supplied. Import sequences below to construct a real graph.</p>}
      {localGenomes.length > 0 && <fieldset disabled={busy} style={{ display: 'grid', gap: '.5rem' }}>
        <legend>Compare genomes already imported into the explorer</legend>
        <p>Choose 2–24 genomes. Content IDs keep different records with the same accession separate. This takes a private sequence snapshot;
          no annotations, catalog data or current sequence selection are modified.</p>
        <div style={{ maxHeight: 220, overflowY: 'auto' }}>{localGenomes.map(genome => {
          const id = genome.phage.localGenome!.contentId;
          return <label key={id} style={{ display: 'block' }}><input type="checkbox" checked={localIds.includes(id)}
            disabled={!localIds.includes(id) && localIds.length >= 24}
            onChange={event => setLocalIds(ids => event.target.checked ? [...ids, id] : ids.filter(value => value !== id))} />
            {genome.phage.name} · {genome.phage.accession} · {genome.sequence.length.toLocaleString()} bases · {id.slice(0, 12)}
          </label>;
        })}</div>
        <button type="button" disabled={localIds.length < 2} onClick={() => {
          try { setExportError(null); void session.run(pangenomeRequestFromLocalGenomes(localGenomes, localIds)); }
          catch (cause) { setExportError(cause instanceof Error ? cause.message : String(cause)); }
        }}>Load selected genomes into pangenome workspace</button>
      </fieldset>}
      <label htmlFor="pangenome-input">Import pangenome FASTA, dataset JSON or saved analysis</label>
      <input id="pangenome-input" type="file" accept=".fa,.fasta,.fna,.aln,.json,text/plain,application/json" disabled={busy}
        onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; loadFile(file); }} />
      <details><summary>Paste sequences or inspect supported input</summary>
        <p>Supply 2–24 DNA FASTA records with unique identifiers. Existing alignments may use - for gaps; IUPAC ambiguity is retained.
          For unaligned input, choose global locus or related-genome wavefront alignment after loading. RNA, protein sequences, dots and question marks are rejected.</p>
        <label htmlFor="pangenome-paste">Paste pangenome FASTA</label>
        <textarea id="pangenome-paste" rows={5} value={pasted} disabled={busy} onChange={event => setPasted(event.target.value)} style={{ width: '100%' }} />
        <button type="button" disabled={busy || !pasted.trim()} onClick={() => void session.run({ kind: 'import', content: pasted, filename: 'Pasted sequence input' })}>Load pasted sequences</button>
        <p>Sequence datasets: 4 MiB, 250,000 columns, 4,000,000 total cells. Global alignment: 12,000,000 total dynamic-programming cells;
          wavefront mode handles related collinear genomes within explicit work budgets. Graphs are bounded to 4,000 blocks and 12,000 nodes. Saved analyses: 10 MiB.</p>
      </details>
      <div><button type="button" disabled={busy} onClick={() => void session.run({ kind: 'demo' })}>Load synthetic sequence example</button>
        <button type="button" disabled={!computeBusy} onClick={session.cancel}>Cancel pangenome work</button></div>
      {navigationBusy && <p role="status">Verifying the original genome before opening its locus… <button type="button" onClick={() => {
        const owner = navigationOwner.current; navigationOwner.current = null; owner?.abort(); setNavigationBusy(false);
      }}>Cancel locus navigation</button></p>}
      {computeBusy && <p role="status">{phase}. The last accepted input and result remain unchanged.</p>}
      {notice && <p role="status">{notice}</p>}
      {(error || exportError) && <p role="alert">{error ?? exportError}</p>}
      {accepted && draft && <>
        <h3 data-testid="pangenome-input-name">{accepted.input.name}</h3>
        <p>{accepted.input.sequences.length} sequences loaded; {accepted.input.source === 'demo' ? 'synthetic example, not observations' : 'user-supplied data, not independently validated'}.</p>
        <form onSubmit={event => { event.preventDefault(); if (!penaltyError) void session.run({ kind: 'analyze', input: accepted.input, options: draft }); }}>
          <fieldset disabled={busy} style={{ display: 'grid', gap: '.5rem', border: `1px solid ${colors.borderLight}` }}>
            <legend>Explicit graph construction settings</legend>
            <label htmlFor="pangenome-reference">Pangenome reference sequence</label>
            <select id="pangenome-reference" value={draft.referenceId} onChange={event => setDraft({ ...draft, referenceId: event.target.value })}>
              {accepted.input.sequences.map(s => <option key={s.id} value={s.id}>{s.description || s.id} · {s.id}</option>)}
            </select>
            <label htmlFor="pangenome-alignment">Pangenome alignment mode</label>
            <select id="pangenome-alignment" value={draft.alignment} onChange={event => {
              const alignment = event.target.value as AlignmentGraphOptions['alignment'];
              const { normalization: _normalization, affinePenalties: _penalties, ...base } = draft;
              setDraft({ ...base, alignment,
                ...(['wavefront', 'affine'].includes(alignment) && draft.normalization ? { normalization: draft.normalization } : {}),
                ...(alignment === 'affine' ? { affinePenalties: { ...(draft.affinePenalties ?? DEFAULT_AFFINE_PENALTIES) } } : {}),
              });
            }}>
              <option value="provided">Use supplied multiple-sequence alignment</option><option value="global">Align ungapped loci (exact global unit-edit alignment)</option>
              <option value="wavefront">Align related collinear genomes (exact unit-edit wavefront)</option>
              <option value="affine">Align with separate gap opening and extension costs (exact affine)</option>
            </select>
            {draft.alignment === 'affine' && <>
              <p>Matches cost 0; substitutions cost mismatch; a gap of L bases costs opening + L × extension.
                These are explicit model choices, not calibrated biological probabilities.</p>
              {([['mismatch', 'Mismatch cost'], ['gapOpen', 'Gap opening cost'], ['gapExtend', 'Gap extension cost']] as const).map(([key, label]) =>
                <label key={key} htmlFor={`pangenome-affine-${key}`}>{label}
                  <input id={`pangenome-affine-${key}`} type="number" min={key === 'gapOpen' ? 0 : 1} max={64} step={1}
                    value={Number.isFinite(draft.affinePenalties?.[key]) ? draft.affinePenalties![key] : ''}
                    onChange={event => setDraft({ ...draft, affinePenalties: {
                      ...(draft.affinePenalties ?? DEFAULT_AFFINE_PENALTIES),
                      [key]: event.target.value.trim() ? Number(event.target.value) : NaN,
                    } as AffinePenalties })} />
                </label>)}
              {penaltyError && <p role="alert">{penaltyError}</p>}
            </>}
            {['wavefront', 'affine'].includes(draft.alignment) && <>
              <label htmlFor="pangenome-normalization">Strand and origin handling</label>
              <select id="pangenome-normalization" value={draft.normalization ?? ''} onChange={event => {
                const { normalization: _normalization, ...base } = draft;
                const normalization = event.target.value as AlignmentGraphOptions['normalization'];
                setDraft(normalization ? { ...base, normalization } : base);
              }}>
                <option value="">Keep submitted strand and origin</option>
                <option value="strand">Normalize whole-sequence strand (linear or partial input)</option>
                <option value="circular">Normalize strand and origin (all inputs are complete circles)</option>
              </select>
              <p>Exact equivalent representations are recognized first. Otherwise unique 15-mer anchors select a strand/origin;
                this is not exhaustive circular optimization or internal inversion detection. Weak or conflicting anchors stop the analysis.</p>
              {draft.normalization === 'circular' && <p role="note">You are asserting that every input is a complete circular molecule.
                Choose complete-sequence terminal alleles below; do not use this mode for linear or partial assemblies.</p>}
            </>}
            <label htmlFor="pangenome-terminals">Terminal gap interpretation</label>
            <select id="pangenome-terminals" value={draft.terminalGaps} onChange={event => setDraft({ ...draft, terminalGaps: event.target.value as AlignmentGraphOptions['terminalGaps'] })}>
              <option value="missing">Missing coverage: exclude terminal differences</option><option value="alleles">Complete sequences: treat terminal gaps as alleles</option>
            </select>
            <p>Equal lengths do not establish homology. Global mode is a bounded locus aligner, not a rearrangement-aware whole-genome method.
              Wavefront mode uses unit-edit costs; affine mode uses the submitted mismatch/opening/extension costs. Both are exact conditional on the selected normalization. Internal inversions and rearrangements remain unsupported.
              Each permits 4 million frontier entries and 50 million symbol comparisons per pair, with dataset totals of 12 million and 100 million.
              Affine search also caps score layers at 100,000 per pair and 300,000 per dataset. Inputs exceeding budgets require an external alignment, not an approximate fallback.
              {changed && ' Edited settings are not applied: existing results and exports retain their submitted parameters.'}</p>
            <button type="submit" disabled={!!penaltyError || draft.normalization === 'circular' && draft.terminalGaps !== 'alleles'}>Build sequence graph</button>
          </fieldset>
        </form>
        <div><button type="button" disabled={busy} onClick={() => save('input')}>Export pangenome dataset</button>
          <button type="button" disabled={busy || !record} onClick={() => save('record')}>Export pangenome analysis</button>
          <button type="button" disabled={busy || !graph} onClick={() => save('gfa')}>Export sequence graph GFA</button>
          <button type="button" disabled={busy || !graph} onClick={() => save('alignment')}>Export graph alignment FASTA</button>
          <button type="button" disabled={busy || !graph} onClick={() => save('original')}>Export original sequence FASTA</button>
          <button type="button" disabled={busy || !graph || !record} onClick={() => save('vcf')}>Export haploid variants VCF</button>
          <button type="button" disabled={busy || !graph} onClick={() => save('reference')}>Export VCF reference FASTA</button></div>
        <p>VCF exports every query from the accepted alignment, regardless of graph/table filters or draft settings.
          Use the matching reference FASTA from this same experiment: its contig is named reference and retains the submitted reference origin.
          Haploid calls are alignment-conditional; unresolved or uncovered loci use a missing genotype, not reference.
          Each combined locus is left-aligned and parsimonious; complex locus grouping remains alignment-dependent.
          Missing original or normalization context stays a missing genotype. Unresolved reference context prevents export.
          QUAL and FILTER are unspecified, not confidence or PASS. No read depth or gVCF coverage is provided.
          Sample headers map safe query identifiers back to the original names. Overlapping padded indels form combined loci;
          if a resolved reference anchor or fully observed alternate cannot be represented, export fails without a partial file.</p>
        <PangenomeCdsPanel accepted={accepted} options={draft} localGenomes={localGenomes} busy={busy || !!penaltyError} run={session.run} />
        <PangenomeInversionPanel accepted={accepted} busy={busy} run={session.run} />
      </>}
      {phage && <section aria-label="Annotation illustration" style={{ border: `1px solid ${colors.borderLight}`, padding: '.75rem' }}>
        <h3>Separate educational illustration</h3>
        <p>The legacy annotation-template illustration is not a graph computed from your sequence input. Opening it never replaces or exports evidence from the sequence workspace.</p>
        {!illustration ? <button type="button" onClick={() => setIllustratedPhageId(phage.id)}>Show illustrative pangenome</button> : <>
          <strong>DEMONSTRATION — invented companion variants, not sequence evidence</strong>
          <p role="note" aria-label="Demonstration assumptions">{illustration.assumptions}</p>
          <p>{illustration.summary}</p>
          <div style={{ overflowX: 'auto' }}><table aria-label="Illustrative variant examples"><thead><tr><th>Illustration</th><th>Template type</th><th>Invented interval</th></tr></thead>
            <tbody>{illustration.variantCards.map(card => <tr key={card.id}><td>{card.id}</td><td>{card.type}</td><td>[{card.locusStartBp}, {card.locusEndBp})</td></tr>)}</tbody></table></div>
          <button type="button" onClick={() => setIllustratedPhageId(null)}>Return to available data</button>
        </>}
      </section>}
      {graph && record && <section data-testid="pangenome-result" data-result-id={record.resultId} style={{ minWidth: 0 }}>
        <h3>Sequence-derived graph</h3>
        <p data-testid="pangenome-summary">{graph.nodes.length} sequence nodes; {graph.edges.length} links; {graph.paths.length} {graph.diagnostics.normalization ? 'reversibly normalized paths' : 'exact input paths'};
          {` ${graph.variants.length} reference-relative variants.`}</p>
        <p data-testid="pangenome-reference-used">Submitted reference: {graph.options.referenceId} ({graph.referenceLength} bases).
          Alignment: {graph.options.alignment}. Terminal gaps: {graph.options.terminalGaps}. Normalization: {graph.options.normalization ?? 'none'}.</p>
        <p>{graph.diagnostics.sharedUnambiguousBases} unambiguous bases shared by every input path; {graph.diagnostics.allGapColumns} all-gap columns omitted.
          These are properties of this input set, not species-wide core/accessory estimates.</p>
        {graph.diagnostics.wavefront && <details><summary>Exact alignment distances and work</summary>
          <p>{graph.diagnostics.wavefront.states.toLocaleString()} frontier entries; {graph.diagnostics.wavefront.comparisons.toLocaleString()} symbol comparisons.
            Edit distance counts literal symbol substitutions, insertions and deletions, not biological events or evolutionary time.</p>
          <table aria-label="Wavefront alignment distances"><thead><tr><th>Sequence</th><th>Edit distance</th><th>Frontier entries</th></tr></thead>
            <tbody>{graph.diagnostics.wavefront.pairs.map(pair => <tr key={pair.sequenceId}>
              <td>{accepted?.input.sequences.find(s => s.id === pair.sequenceId)?.description || pair.sequenceId}</td>
              <td>{pair.distance}</td><td>{pair.states.toLocaleString()}</td>
            </tr>)}</tbody>
          </table>
        </details>}
        {graph.diagnostics.affine && <section aria-label="Affine alignment scores">
          <h4>Gap-affine model costs and work</h4>
          <p>Submitted mismatch/opening/extension: {graph.diagnostics.affine.penalties.mismatch} / {graph.diagnostics.affine.penalties.gapOpen} / {graph.diagnostics.affine.penalties.gapExtend}.
            {' '}{graph.diagnostics.affine.states.toLocaleString()} frontier entries, {graph.diagnostics.affine.comparisons.toLocaleString()} symbol comparisons,
            {' '}{graph.diagnostics.affine.scoreLayers.toLocaleString()} score layers. Scores are costs, not edit distances or event counts.</p>
          <p>Search cost is optimal at the chosen strand/origin. Restoring a circular reference origin may split a gap between the sequence ends;
            the reference-origin cost explicitly includes that change. Neither score asserts an exhaustive circular optimum or a jointly optimal multiple alignment.</p>
          <div style={{ overflowX: 'auto' }}><table aria-label="Affine alignment costs"><thead><tr><th>Sequence</th><th>Search cost</th><th>Reference-origin cost</th><th>Frontier entries</th></tr></thead>
            <tbody>{graph.diagnostics.affine.pairs.map(pair => <tr key={pair.sequenceId}>
              <td>{accepted?.input.sequences.find(row => row.id === pair.sequenceId)?.description || pair.sequenceId}</td>
              <td>{pair.score}</td><td>{pair.representationScore}</td><td>{pair.states.toLocaleString()}</td>
            </tr>)}</tbody>
          </table></div>
        </section>}
        {graph.diagnostics.normalization && <section aria-label="Sequence normalization evidence">
          <h4>Submitted-to-aligned coordinate transforms</h4>
          <p>The reference retains its submitted origin. For each query, reverse-complement when strand is −, then rotate left by the
            0-based offset shown below. These transforms are included in the experiment and GFA; original FASTA reverses them.</p>
          <div style={{ overflowX: 'auto' }}><table aria-label="Sequence strand and origin transforms">
            <thead><tr><th>Sequence</th><th>Strand</th><th>Offset</th><th>Evidence</th></tr></thead>
            <tbody>{graph.diagnostics.normalization.sequences.map(entry => <tr key={entry.sequenceId}>
              <td>{entry.sequenceId}</td><td>{entry.transform.strand}</td><td>{entry.transform.offset}</td>
              <td>{!entry.evidence ? 'Submitted reference (unchanged)' : entry.evidence.method === 'exact-equivalence'
                ? `Exact symbol equivalence; ${entry.evidence.equivalentForwardOrigins} forward / ${entry.evidence.equivalentReverseOrigins} reverse origins`
                : `Unique non-overlapping 15-mers: ${entry.evidence.forwardSupport} forward / ${entry.evidence.reverseSupport} reverse`}</td>
            </tr>)}</tbody>
          </table></div>
          <p>Anchor support is not a confidence probability. Multiple exact transforms do not identify a biological origin.
            GFA/alignment FASTA paths use the normalized representation, not necessarily the original strand or start.</p>
        </section>}
        <label htmlFor="pangenome-path">Highlight input sequence path</label>
        <select id="pangenome-path" value={pathId} onChange={event => setPathId(event.target.value)}>
          {graph.paths.map(p => <option key={p.id} value={p.id}>{p.sequenceId} ({p.length} bases)</option>)}
        </select>
        <SequenceGraph graph={graph} pathId={pathId} page={blockPage} inspect={setNodeId} />
        <div><button type="button" disabled={blockPage === 0} onClick={() => setBlockPage(blockPage - 1)}>Previous graph blocks</button>
          <span> Blocks page {blockPage + 1}/{blockPages} </span>
          <button type="button" disabled={blockPage + 1 >= blockPages} onClick={() => setBlockPage(blockPage + 1)}>Next graph blocks</button></div>
        <label htmlFor="pangenome-node">Inspect sequence node</label>
        <select id="pangenome-node" value={selectedNode && Math.floor(selectedNode.block / BLOCKS_PER_PAGE) === blockPage ? nodeId : ''} onChange={event => setNodeId(event.target.value)}>
          <option value="">Select a node in this graph page</option>
          {graph.nodes.filter(node => Math.floor(node.block / BLOCKS_PER_PAGE) === blockPage).map(node => <option key={node.id} value={node.id}>{node.id} · {node.sequence.length} bases</option>)}
        </select>
        {selectedNode && <aside aria-label="Sequence node details">
          <h4>{selectedNode.id}: {selectedNode.sequence.length} bases</h4>
          <p>Alignment columns [{selectedNode.alignmentStart}, {selectedNode.alignmentEnd}); reference span [{selectedNode.referenceStart}, {selectedNode.referenceEnd}).
            Traversed by: {selectedNode.pathIds.map(pathName).join(', ')}.</p>
          <code>{shortSequence(selectedNode.sequence)}</code>
          {originalSegments && <p aria-label="Original input node coordinates">Original coordinates on {pathName(pathId)}:
            {' '}{originalSegments.map(segment => `[${segment.start}, ${segment.end}) strand ${segment.strand}`).join(' then ')}.
            {' '}Coordinates are 0-based, half-open and listed in path traversal order; reverse-strand segments are reverse-complemented.</p>}
          {originalSegments && accepted.input.source === 'local' && <div>
            <p>Open a span in the original genome's forward-coordinate DNA view. Wrapped spans remain separate; no strand or origin is silently changed.</p>
            {originalSegments.map((segment, segmentIndex) => <button key={`${segment.start}:${segment.end}`} type="button" disabled={busy}
              onClick={() => void openLocus({ kind: 'node', pathId, nodeId: selectedNode.id, segmentIndex })}>
              Open original span [{segment.start}, {segment.end}) in explorer
            </button>)}
          </div>}
          {!originalSegments && <p>The highlighted path does not traverse this node. Choose a supporting input path to inspect its original coordinates.</p>}
        </aside>}
        <h3>Reference-relative variant cards</h3>
        <p>Coordinates are 0-based, half-open [start, end). Insertions have start = end at the reference boundary; ∅ is an empty allele.
          These are sequence differences, not inferred structural rearrangements, gene impacts or donor assignments.</p>
        <label htmlFor="pangenome-variant-type">Variant type</label>
        <select id="pangenome-variant-type" value={typeFilter} onChange={event => setTypeFilter(event.target.value as typeof typeFilter)}>
          {['all', 'snv', 'substitution', 'insertion', 'deletion', 'replacement'].map(type => <option key={type} value={type}>{type}</option>)}
        </select>
        <label><input type="checkbox" checked={pathOnly} onChange={event => setPathOnly(event.target.checked)} /> Only differences for the highlighted sequence</label>
        <div style={{ overflowX: 'auto' }}><table aria-label="Reference-relative variants" style={{ width: '100%' }}>
          <thead><tr><th>Variant</th><th>Type</th><th>Reference interval</th><th>Reference allele</th><th>Alternate allele</th><th>Input sequences</th></tr></thead>
          <tbody>{variants.slice(currentVariantPage * 100, (currentVariantPage + 1) * 100).map(v => <tr key={v.id} data-testid="pangenome-variant">
            <td><button type="button" onClick={() => {
              setVariantId(v.id);
              const selected = pangenomeVariantNode(graph, v.id);
              const node = selected && graph.nodes.find(n => n.id === selected.nodeId);
              if (node && selected) { setBlockPage(Math.floor(node.block / BLOCKS_PER_PAGE)); setNodeId(node.id); setPathId(selected.pathId); }
            }}>{v.id}</button></td><td>{v.type}</td><td>[{v.referenceStart}, {v.referenceEnd})</td>
            <td><code>{v.reference.length > 30 ? `${v.reference.slice(0, 30)}…` : v.reference || '∅'}</code></td>
            <td><code>{v.alternate.length > 30 ? `${v.alternate.slice(0, 30)}…` : v.alternate || '∅'}</code></td>
            <td>{v.pathIds.map(pathName).join(', ')}</td>
          </tr>)}</tbody>
        </table></div>
        {variants.length === 0 && <p>No callable differences pass the display filter. Missing or ambiguous sequence is not evidence of biological identity.</p>}
        {variantPages > 1 && <div><button type="button" disabled={currentVariantPage === 0} onClick={() => setVariantPage(currentVariantPage - 1)}>Previous variants</button>
          <span> {currentVariantPage + 1}/{variantPages} </span><button type="button" disabled={currentVariantPage + 1 >= variantPages} onClick={() => setVariantPage(currentVariantPage + 1)}>Next variants</button></div>}
        {selectedVariant && <aside aria-label="Variant allele details"><h4>{selectedVariant.id}: exact allele evidence</h4>
          <p>Reference: <code>{shortSequence(selectedVariant.reference)}</code></p><p>Alternate: <code>{shortSequence(selectedVariant.alternate)}</code></p>
          <p>Net length change: {selectedVariant.alternate.length - selectedVariant.reference.length} bases. Supporting input sequences: {selectedVariant.pathIds.map(pathName).join(', ')}.</p>
          {accepted.input.source === 'local' && <>
            <button type="button" disabled={busy} onClick={() => void openLocus({ kind: 'variant', variantId: selectedVariant.id })}>Open reference locus in explorer</button>
            {selectedVariant.referenceStart === graph.referenceLength && <p>This insertion is at the end boundary. The viewer opens the last reference base, not an invented base beyond the genome.</p>}
          </>}
        </aside>}
        <h3>Comparison coverage</h3>
        <div style={{ overflowX: 'auto' }}><table aria-label="Pangenome comparison coverage"><thead><tr><th>Sequence</th><th>Comparable columns</th><th>Ambiguous columns</th><th>Missing terminal columns</th></tr></thead>
          <tbody>{graph.diagnostics.comparisons.map(c => <tr key={c.pathId}><td>{pathName(c.pathId)}</td><td>{c.comparableColumns}</td><td>{c.ambiguousColumns}</td><td>{c.missingTerminalColumns}</td></tr>)}</tbody>
        </table></div>
        <details><summary>Method assumptions and limitations</summary>{graph.diagnostics.limitations.map(limit => <p key={limit}>{limit}</p>)}</details>
        <AnalysisRecordDetails record={record} />
      </section>}
    </div>
  </Overlay>;
}
