/** Aligned FASTA or reconstructed pangenome -> unrooted NJ -> portable evidence. */
import React, { useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react';
import { serializeAnalysisRecord } from '../../../../core/src/analysis-result';
import { PHYLOGENY_LIMITS, parsePhylogenyExcludedRegions, resolvePhylogenyOptions, type AlignedPhylogenyResult, type PhylogenyOptions, type PhylogenySource } from '../../../../core/src/analysis/aligned-phylogeny';
import { resolveOutgroupRooting, type RootedPhylogenyResult } from '../../../../core/src/analysis/phylogeny-rooting';
import { ANCESTRAL_LIMITS } from '../../../../core/src/analysis/ancestral-reconstruction';
import { AlignedPhylogenySession, readAlignedPhylogenyFile } from '../../workers/AlignedPhylogenySession';
import { downloadString } from '../../utils/export';
import { preparePhylogenyDownload, type PhylogenyDownloadFormat } from '../../utils/phylogeny-download';
import { useTheme } from '../../hooks/useTheme';
import { AnalysisRecordDetails } from './primitives/OverlayProvenance';
import { SavedResearchPanel } from './SavedResearchPanel';
import { replaySavedResearch } from '../../db/research-storage';

const example: PhylogenySource = {
  name: 'Synthetic aligned quartet — not experimental data', kind: 'demo',
  reference: 'Hand-constructed alignment: four shared substitutions separate A/B from C/D; one private substitution in B and D. No biological samples.',
  fasta: '>A\nAAAAAAAAAAAA\n>B\nAAAAAAAATAAA\n>C\nGGGGAAAAAAAA\n>D\nGGGGAAAAATAA\n',
};
const number = (value: number): string => value === 0 ? '0' : value.toPrecision(6);

/** Topology-only layout avoids clipping or disguising signed NJ branch lengths. */
function Topology({ result, rooted }: { result: AlignedPhylogenyResult; rooted?: RootedPhylogenyResult }): React.ReactElement {
  const { theme } = useTheme();
  const tree = rooted?.tree ?? result.tree;
  const links = tree.nodes.map(() => [] as number[]);
  tree.edges.forEach(edge => { links[edge.a].push(edge.b); links[edge.b].push(edge.a); });
  const depth = tree.nodes.map(() => 0), y = tree.nodes.map(() => 0);
  const parent = tree.nodes.map(() => -1); let leaf = 0, maxDepth = 1;
  const visit = (id: number, previous: number, level: number): void => {
    parent[id] = previous; depth[id] = level; maxDepth = Math.max(maxDepth, level);
    if (tree.nodes[id].label !== null) { y[id] = 25 + leaf++ * 25; return; }
    const children = links[id].filter(next => next !== previous);
    children.forEach(next => visit(next, id, level + 1));
    y[id] = children.reduce((sum, next) => sum + y[next], 0) / children.length;
  };
  visit(tree.serializationRoot, -1, 0);
  const x = (id: number) => tree.nodes[id].label !== null ? 570 : 25 + depth[id] / maxDepth * 500;
  const epsilon = Number.EPSILON * 256 * Math.max(...result.distances.flat());
  return <figure style={{ margin: 0 }}>
    <div style={{ overflowX: 'auto' }}>
      <svg viewBox={`0 0 1180 ${leaf * 25 + 30}`} role="img" aria-label={rooted ? 'Explicit outgroup root hypothesis, not to branch-length scale' : 'Unrooted neighbor-joining topology, arbitrary display root, not to branch-length scale'}
        style={{ width: '100%', minWidth: 720, display: 'block' }}>
        <desc>Lines encode connectivity only, not branch lengths. Dashed edges are nonpositive or numerically zero. Signed lengths and positive split supports are in the tables and exports.</desc>
        {tree.edges.map((edge, index) => {
          const a = parent[edge.b] === edge.a ? edge.a : edge.b, b = a === edge.a ? edge.b : edge.a;
          return <path key={index} d={`M${x(a)} ${y[a]}V${y[b]}H${x(b)}`} fill="none" strokeWidth={1.5}
            stroke={edge.length < -epsilon ? theme.colors.error : theme.colors.primary} strokeDasharray={edge.length <= epsilon ? '4 3' : undefined}>
            <title>{`Nodes ${edge.a}–${edge.b}: signed branch length ${edge.length}`}</title>
          </path>;
        })}
        {tree.nodes.filter(node => node.label !== null).map(node => <text key={node.id} x={585} y={y[node.id] + 4} fill={theme.colors.text} fontSize={13}>{node.label}</text>)}
      </svg>
    </div>
    <figcaption>{rooted ? 'Connectivity under the supplied outgroup and branch-position hypothesis; the root is not independently inferred.' : 'Unrooted connectivity with an arbitrary display root.'} Spacing is not branch length or time. Dashed edges do not establish a resolved split; original lengths remain in the exports.</figcaption>
  </figure>;
}

export function AlignedPhylogenyPanel({ onTemporalRoot, onAncestralRoot }: {
  onTemporalRoot?: (root: { content: string; name: string; kind: 'local' | 'demo' }) => void;
  onAncestralRoot?: (root: { content: string; name: string; kind: 'local' | 'demo' }) => void;
} = {}): React.ReactElement {
  const { theme } = useTheme(); const id = useId();
  const session = useMemo(() => new AlignedPhylogenySession(() => new Worker(new URL('../../workers/aligned-phylogeny.worker.ts', import.meta.url), { type: 'module' })), []);
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const { accepted, busy: computeBusy, phase, error, verified } = snapshot;
  const [libraryBusy, setLibraryBusy] = useState(false);
  const busy = computeBusy || libraryBusy;
  const [source, setSource] = useState<PhylogenySource>({ name: '', fasta: '', kind: 'local', reference: '' });
  const [file, setFile] = useState<File | null>(null);
  const [inputMode, setInputMode] = useState<'alignment' | 'pangenome'>('alignment');
  const [pangenomeFile, setPangenomeFile] = useState<File | null>(null), [pangenomeContent, setPangenomeContent] = useState('');
  const [distance, setDistance] = useState<PhylogenyOptions['distance']>('p-distance');
  const [branchLengths, setBranchLengths] = useState<NonNullable<PhylogenyOptions['branchLengths']>>('nj');
  const [bootstrap, setBootstrap] = useState('0'), [seed, setSeed] = useState('1');
  const [blockSize, setBlockSize] = useState('1');
  const [excludedRegions, setExcludedRegions] = useState('');
  const [confirmed, setConfirmed] = useState(false), [localError, setLocalError] = useState<string | null>(null);
  const [distancePage, setDistancePage] = useState(0), [showDistances, setShowDistances] = useState(false);
  const [outgroup, setOutgroup] = useState<string[]>([]), [rootFraction, setRootFraction] = useState('');
  const [rootEvidence, setRootEvidence] = useState(''), [rootDateIndependent, setRootDateIndependent] = useState(false);
  useEffect(() => { session.activate(); return session.deactivate; }, [session]);
  useEffect(() => {
    if (!accepted) return;
    setSource(accepted.source); setFile(null); setDistance(accepted.options.distance);
    setInputMode(accepted.pangenome ? 'pangenome' : 'alignment'); setPangenomeFile(null);
    setPangenomeContent(accepted.pangenome?.source.experiment ?? '');
    setExcludedRegions(accepted.options.excludedRegions?.map(region => `${region.start}:${region.end}`).join(',') ?? '');
    setBootstrap(String(accepted.options.bootstrap)); setSeed(String(accepted.options.seed)); setConfirmed(true); setDistancePage(0);
    setBlockSize(String(accepted.options.bootstrapBlockSize ?? 1));
    setBranchLengths(accepted.options.branchLengths ?? 'nj');
    const rooting = accepted.rooting?.result.rooting;
    setOutgroup(rooting?.outgroup ?? []); setRootFraction(rooting ? String(rooting.fractionFromOutgroup) : '');
    setRootEvidence(rooting?.evidence ?? ''); setRootDateIndependent(rooting?.dateIndependent ?? false);
  }, [accepted]);
  const invalidate = () => { session.invalidate(); setLocalError(null); };
  const editSource = <K extends keyof PhylogenySource>(key: K, value: PhylogenySource[K]) => {
    invalidate(); if (key === 'fasta') setConfirmed(false); setSource(previous => ({ ...previous, [key]: value }));
  };
  const report = (cause: unknown) => setLocalError(cause instanceof Error ? cause.message : String(cause));
  const submit = (event: React.FormEvent) => {
    event.preventDefault(); invalidate();
    try {
      if (!confirmed) throw new Error(inputMode === 'pangenome'
        ? 'Confirm the reference-backbone column policy and the supplied homology provenance.'
        : 'Confirm that these are homologous, already aligned DNA columns.');
      if (!/^\d+$/.test(bootstrap) || !/^\d+$/.test(seed) || !/^\d+$/.test(blockSize)) throw new Error('Bootstrap count, block size and seed must be explicit decimal integers.');
      const options = resolvePhylogenyOptions({ distance, deletion: 'complete', bootstrap: Number(bootstrap), seed: Number(seed),
        bootstrapBlockSize: Number(blockSize), branchLengths,
        excludedRegions: parsePhylogenyExcludedRegions(excludedRegions) });
      if (inputMode === 'pangenome') {
        const captured = { name: source.name, reference: source.reference, experiment: pangenomeContent }, submittedFile = pangenomeFile;
        if (!submittedFile && !captured.experiment) throw new Error('Choose a saved pangenome experiment JSON.');
        void session.run(async () => ({ kind: 'pangenome', options, source: { ...captured,
          experiment: submittedFile ? await readAlignedPhylogenyFile(submittedFile, 10 * 1024 * 1024, true) : captured.experiment } }));
        return;
      }
      const captured = { ...source }, submittedFile = file;
      void session.run(async () => ({ kind: 'infer', options, source: { ...captured,
        fasta: submittedFile ? await readAlignedPhylogenyFile(submittedFile, PHYLOGENY_LIMITS.bytes) : captured.fasta } }));
    } catch (cause) { report(cause); }
  };
  const replay = (input: File) => {
    setLocalError(null);
    void session.run(async () => ({ kind: 'replay', content: await readAlignedPhylogenyFile(input, 10 * 1024 * 1024) }), { preserveAccepted: true });
  };
  const exportResult = (format: PhylogenyDownloadFormat) => {
    if (!accepted || busy) return;
    try {
      const download = preparePhylogenyDownload(accepted, format);
      downloadString(download.content, download.filename, download.mimeType); setLocalError(null);
    } catch (cause) { report(cause); }
  };
  const acceptedRoot = accepted?.rooting;
  const fractionValid = /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(rootFraction);
  const rootChanged = !acceptedRoot || !fractionValid || Number(rootFraction) !== acceptedRoot.result.rooting.fractionFromOutgroup
    || JSON.stringify([...outgroup].sort()) !== JSON.stringify(acceptedRoot.result.rooting.outgroup)
    || rootEvidence.trim() !== acceptedRoot.result.rooting.evidence || !rootDateIndependent;
  const root = (event: React.FormEvent) => {
    event.preventDefault(); setLocalError(null);
    if (!accepted || busy) return;
    try {
      if (!rootDateIndependent) throw new Error('Declare date-independent outgroup choice and branch placement.');
      if (!fractionValid) throw new Error('Provide an explicit decimal fraction strictly between 0 and 1.');
      const rooting = resolveOutgroupRooting({ outgroup, fractionFromOutgroup: Number(rootFraction), evidence: rootEvidence, dateIndependent: true });
      void session.run({ kind: 'root', content: serializeAnalysisRecord(accepted.record), rooting });
    } catch (cause) { report(cause); }
  };
  const exportRoot = (format: 'experiment' | 'newick') => {
    if (!acceptedRoot || rootChanged || busy) return;
    try {
      downloadString(format === 'experiment' ? serializeAnalysisRecord(acceptedRoot.record) : acceptedRoot.result.newick + '\n',
        format === 'experiment' ? 'rooted-phylogeny-experiment.json' : 'rooted-phylogeny.nwk', format === 'experiment' ? 'application/json' : 'text/plain');
      setLocalError(null);
    } catch (cause) { report(cause); }
  };
  const handoffRoot = (receive: typeof onTemporalRoot) => {
    if (!receive || !accepted || !acceptedRoot || rootChanged || busy || accepted.options.distance === 'p-distance') return;
    try {
      receive({ content: serializeAnalysisRecord(acceptedRoot.record), name: accepted.source.name, kind: accepted.source.kind });
      setLocalError(null);
    } catch (cause) { report(cause); }
  };
  const result = accepted?.result;
  const pairs = result?.taxa.flatMap((a, i) => result.taxa.slice(i + 1).map((b, offset) => ({ a, b, distance: result.distances[i][i + offset + 1] }))) ?? [];
  const pages = Math.max(1, Math.ceil(pairs.length / 50)), page = Math.min(distancePage, pages - 1);
  const label: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: '.25rem', minWidth: 0 };
  const control: React.CSSProperties = { minHeight: 44, maxWidth: '100%', boxSizing: 'border-box' };
  return <section aria-labelledby={`${id}-heading`} style={{ display: 'grid', gap: '.75rem', minWidth: 0, overflowWrap: 'anywhere', color: theme.colors.text }}
    onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation(); }}>
    <h3 id={`${id}-heading`}>Aligned DNA · unrooted phylogeny</h3>
    <p>Infer a neighbor-joining tree from your aligned DNA or a saved pangenome experiment. A pangenome is freshly reconstructed with its recorded alignment settings before inference.
      This workspace never searches a catalog or uploads sequences. Homology and a biological root are not independently established.
      Save a snapshot locally or export JSON before closing. Reopening a snapshot recomputes its complete recorded inference and any parent experiments.</p>
    <form onSubmit={submit} style={{ display: 'grid', gap: '.75rem' }}>
      <fieldset disabled={libraryBusy} style={{ display: 'contents', border: 0, padding: 0, margin: 0 }}>
      <label style={label}>Phylogeny input<select style={control} value={inputMode} onChange={e => { invalidate(); setInputMode(e.target.value as typeof inputMode); setExcludedRegions(''); setConfirmed(false); }}>
        <option value="alignment">Already aligned DNA FASTA</option><option value="pangenome">Saved pangenome experiment · reference backbone</option></select></label>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,220px),1fr))', gap: '.75rem' }}>
        <label style={label}>Alignment name<input style={control} required maxLength={200} value={source.name} onChange={e => editSource('name', e.target.value)} /></label>
        <label style={label}>Alignment source and homology provenance<input style={control} required maxLength={2000} value={source.reference} onChange={e => editSource('reference', e.target.value)} /></label>
        {inputMode === 'alignment' && <label style={label}>Alignment provenance type<select style={control} value={source.kind} onChange={e => editSource('kind', e.target.value as PhylogenySource['kind'])}>
          <option value="local">User-supplied local alignment — not independently verified</option><option value="demo">Synthetic demonstration — not experimental evidence</option></select></label>}
        <label style={label}>Sequence distance<select style={control} value={distance} onChange={e => { invalidate(); setDistance(e.target.value as PhylogenyOptions['distance']); }}>
          <option value="p-distance">Observed p-distance</option><option value="jc69">JC69 correction (rejects saturation)</option><option value="k80">K80 transition/transversion correction (rejects saturation)</option>
          <option value="tn93">TN93 unequal base frequencies and two transition classes</option></select></label>
        <label style={label}>Branch lengths<select style={control} value={branchLengths}
          onChange={event => { invalidate(); setBranchLengths(event.target.value as NonNullable<PhylogenyOptions['branchLengths']>); }}>
          <option value="nj">Original signed NJ lengths</option>
          <option value="nonnegative-least-squares">Fit nonnegative lengths on the NJ topology</option></select></label>
        <label style={label}>Site-bootstrap replicates (0 or 20–200)<input style={control} type="number" required min={0} max={200} step={1} value={bootstrap} onChange={e => { invalidate(); setBootstrap(e.target.value); }} /></label>
        <label style={label}>Bootstrap block size (1 = individual sites)<input style={control} type="number" required min={1} max={PHYLOGENY_LIMITS.sites} step={1}
          value={blockSize} aria-describedby={`${id}-block-help`} onChange={event => { invalidate(); setBlockSize(event.target.value); }} /></label>
        <label style={label}>Phylogeny seed (0–4294967295)<input style={control} type="number" required min={0} max={0xffffffff} step={1} value={seed} onChange={e => { invalidate(); setSeed(e.target.value); }} /></label>
      </div>
      <p>Nonnegative fitting estimates every branch jointly by least squares against the observed pairwise distances, with equal pair weights and a fixed NJ topology.
        It retains original signed lengths and both residuals. Every bootstrap tree receives the same fit.
        Zero branches remain unresolved; this choice supplies neither a biological root nor a validated clock.</p>
      <p id={`${id}-block-help`}>Keep 1 for independent-site resampling. Larger blocks require 20–200 replicates and sample consecutive original alignment columns within each retained run.
        Blocks wrap within a run and never cross excluded, missing or reference-gap columns; each run keeps its observed site count.
        The last block is shortened when needed. A block covering every run cannot provide varying samples and is rejected.
        Choose the block size from your scientific assumptions: this control does not detect or correct recombination or estimate block-size uncertainty.</p>
      {distance === 'tn93' && <p>TN93 estimates each pair's pooled A/C/G/T composition on retained sites, with separate A↔G and C↔T transitions.
        It assumes stationary composition and equal rates among sites. Nonidentical pairs need all four nucleotides and nonsaturated logarithms;
        missing composition is an explicit failure, without pseudocounts or a substitute model.</p>}
      <label style={label}>Exclude alignment regions (optional)<input style={control} maxLength={10000} value={excludedRegions}
        placeholder="0:10,25:30" aria-describedby={`${id}-excluded-regions-help`}
        onChange={event => { invalidate(); setExcludedRegions(event.target.value); }} /></label>
      <p id={`${id}-excluded-regions-help`}>Use zero-based, half-open start:end ranges: 0:10 excludes columns 0 through 9.
        {inputMode === 'pangenome' ? ' Coordinates name the full reconstructed parent alignment, before reference-backbone projection.'
          : ' Coordinates name the original supplied aligned FASTA, before complete deletion.'}
        {' '}These regions are removed from every pairwise distance and bootstrap sample. Blank uses all eligible columns.
        This records your supplied selection; it does not detect or correct recombination. Out-of-range intervals are rejected.</p>
      {inputMode === 'alignment' ? <>
      <label style={label}>Already aligned DNA FASTA<textarea rows={6} maxLength={PHYLOGENY_LIMITS.bytes} value={source.fasta} disabled={!!file} spellCheck={false} onChange={e => editSource('fasta', e.target.value)} /></label>
      <label style={label}>Or choose aligned FASTA (up to 2 MiB)<input style={control} type="file" accept=".fa,.fasta,.fas,.fna,.txt" onChange={e => { const selected = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (selected) { invalidate(); setFile(selected); setConfirmed(false); } }} /></label>
      {file && <p>Selected: {file.name}. <button type="button" onClick={() => { invalidate(); setFile(null); setConfirmed(false); }}>Use pasted alignment instead</button></p>}
      </> : <>
        <label style={label}>Pangenome experiment JSON (up to 10 MiB)<input style={control} type="file" accept=".json,application/json" onChange={e => {
          const selected = e.currentTarget.files?.[0]; e.currentTarget.value = '';
          if (selected) { invalidate(); setPangenomeFile(selected); setPangenomeContent(''); setConfirmed(false); }
        }} /></label>
        <p>{pangenomeFile ? `Selected: ${pangenomeFile.name}.` : pangenomeContent ? 'Original pangenome experiment retained from the accepted inference.' : 'Export an experiment JSON from the sequence pangenome workspace, then choose it here.'}</p>
        <p>The parent inputs, normalization and alignment settings are replayed and checked. Only columns where the reference has a base enter the backbone;
          independently placed insertions are excluded because their mutual homology is unknown. Complete deletion then removes missing or ambiguous backbone columns.
          Local or synthetic provenance is inherited from the parent. The complete original parent is kept in every inference and linked rooted record.</p>
      </>}
      <p>3–64 unique FASTA IDs, equal nonzero sequence lengths, up to 500,000 columns and 2 MiB across the entire aligned FASTA. Pangenome parents retain their own 250,000-column limit.
        Every column with a gap, missing value or ambiguous base in any taxon is removed from every pair. A work budget may require fewer taxa, sites or bootstrap replicates.</p>
      <label style={{ display: 'flex', alignItems: 'center', minHeight: 44, gap: '.5rem' }}><input type="checkbox" checked={confirmed} onChange={e => { invalidate(); setConfirmed(e.target.checked); }} />{inputMode === 'pangenome'
        ? 'I accept the reference-backbone column policy and have supplied the biological basis for treating the retained columns as homologous.'
        : 'I confirm these are homologous, already aligned DNA columns, not unaligned genomes.'}</label>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.5rem' }}>
        <button type="submit" style={control} disabled={busy}>Infer unrooted tree</button>
        <button type="button" style={control} onClick={() => { invalidate(); setInputMode('alignment'); setPangenomeFile(null); setPangenomeContent(''); setSource({ ...example }); setFile(null); setDistance('p-distance'); setBranchLengths('nj'); setExcludedRegions(''); setBootstrap('20'); setBlockSize('1'); setSeed('0'); setConfirmed(true); }}>Load synthetic quartet</button>
        <button type="button" style={control} disabled={!busy} onClick={session.cancel}>Cancel tree computation</button>
      </div>
      </fieldset>
    </form>
    <label style={label}>Restore verified phylogeny experiment JSON (up to 10 MiB)<input style={control} type="file" accept=".json,application/json" disabled={busy} onChange={e => { const selected = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (selected) replay(selected); }} /></label>
    <SavedResearchPanel kind="phylogeny" suggestedName={`${accepted?.source.name || 'Aligned phylogeny'}${acceptedRoot ? ' · rooted' : ''}`}
      disabled={computeBusy} onActivityChange={setLibraryBusy}
      capture={accepted && (!acceptedRoot || !rootChanged) ? () => serializeAnalysisRecord(acceptedRoot?.record ?? accepted.record) : null}
      restore={(content, signal) => {
        setLocalError(null);
        return replaySavedResearch(signal, { run: () => session.run({ kind: 'replay', content }),
          cancel: session.cancel, error: () => session.getSnapshot().error });
      }} />
    <p>A phylogeny snapshot includes the accepted root when present and the original pangenome parent when used.
      Draft changes are not saved; create the new root hypothesis before saving changed rooting settings.</p>
    <p role="status" data-testid="aligned-phylogeny-status">{phase || (accepted ? 'The previous accepted phylogeny remains available.' : 'No alignment has been analyzed.')}</p>
    {(localError || error) && <p role="alert">{localError ?? error}</p>}
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.5rem' }}>
      <button type="button" style={control} disabled={!accepted || busy} onClick={() => exportResult('experiment')}>Export phylogeny experiment JSON</button>
      <button type="button" style={control} disabled={!accepted || busy} onClick={() => exportResult('newick')}>Export unrooted Newick</button>
      <button type="button" style={control} disabled={!accepted || busy} onClick={() => exportResult('distances')}>Export distance matrix TSV</button>
      <button type="button" style={control} disabled={!accepted || busy} onClick={() => exportResult('splits')}>Export split supports JSON</button>
      <button type="button" style={control} disabled={!accepted || busy} onClick={() => exportResult('splits-tsv')}>Export split supports TSV</button>
      <button type="button" style={control} disabled={!accepted || busy} onClick={() => exportResult('branches-tsv')}>Export original and accepted branches TSV</button>
      <button type="button" style={control} disabled={!accepted || busy} onClick={() => exportResult('alignment-fasta')}>{accepted?.pangenome ? 'Export reference-backbone FASTA' : 'Export original aligned FASTA'}</button>
      {accepted?.pangenome && <button type="button" style={control} disabled={busy} onClick={() => exportResult('pangenome-experiment')}>Export original pangenome experiment</button>}
    </div>
    {accepted && result && <section aria-label="Accepted aligned phylogeny" data-result-id={accepted.record.resultId}>
      <h4>{accepted.source.name}</h4>
      <p><strong>{accepted.source.kind === 'demo' ? 'SYNTHETIC — NOT EXPERIMENTAL EVIDENCE' : 'USER-SUPPLIED ALIGNMENT — HOMOLOGY NOT INDEPENDENTLY VERIFIED'}</strong></p>
      <p>{accepted.source.reference}</p>
      {accepted.pangenome && <section aria-label="Pangenome backbone coverage">
        <h5>Verified pangenome → reference backbone</h5>
        <p>Reference: {accepted.pangenome.referenceId}. Of {accepted.pangenome.alignmentColumns} original alignment columns,
          {' '}{accepted.pangenome.excludedReferenceGapColumns.length} reference-gap columns were excluded before inference.
          {' '}{accepted.pangenome.backboneColumns.length} backbone columns remain, of which {accepted.pangenome.retainedAlignmentColumns.length} passed explicit exclusions and complete deletion.</p>
        <p>Parent result: {accepted.pangenome.parentResultId}. Bootstrap support is conditional on this reference, alignment and column policy.</p>
        <details><summary>Original pangenome column mapping (0-based)</summary>
          <p>Excluded reference-gap columns: {accepted.pangenome.excludedReferenceGapColumns.join(', ') || 'None'}</p>
          <p>Retained inference columns: {accepted.pangenome.retainedAlignmentColumns.join(', ')}</p>
        </details>
      </section>}
      <p>{verified ? 'Replay verified against fresh computation. ' : ''}{result.taxa.length} taxa; {result.usedSites}/{result.alignmentSites} columns retained; {result.variableSites} variable sites.
        {' '}{result.negativeEdges} negative and {result.zeroEdges} numerically zero edges; distance reconstruction RMSE {number(result.distanceResidualRMSE)}.</p>
      {result.branchFit && <section aria-label="Nonnegative branch-length fit">
        <h5>Nonnegative lengths on the fixed NJ topology</h5>
        <p>{result.branchFit.pairs} observed pairs with equal weights. Original NJ RMSE: {number(result.branchFit.originalResidualRMSE)};
          accepted fit RMSE: {number(result.branchFit.residualRMSE)}. Original negative limbs: {result.branchFit.originalNegativeEdges}.
          The nonnegative constraint can increase residual error.</p>
        <p>{result.branchFit.iterations} optimization steps; {result.branchFit.bootstrapFits} bootstrap trees refitted.
          Maximum scaled optimality residual: {number(Math.max(result.branchFit.certificate.normalizedStationarity,
            result.branchFit.certificate.normalizedDualViolation, result.branchFit.certificate.normalizedComplementarity))}
          {' '}(tolerance {number(result.branchFit.certificate.tolerance)}). This checks the numerical fit and does not estimate biological confidence.</p>
        <p>The experiment and branch TSV retain every original signed NJ length beside its accepted value.
          Zero or numerically unresolved edges cannot determine a root placement.</p>
      </section>}
      {accepted.options.excludedRegions && <section aria-label="Explicit alignment region exclusions">
        <h5>User-selected alignment exclusions</h5>
        <p>Requested intervals: {accepted.options.excludedRegions.map(region => `[${region.start}, ${region.end})`).join(', ')}.
          {' '}Coordinates refer to the {accepted.pangenome ? 'full parent alignment before backbone projection' : 'original aligned FASTA'}.
          Distances and bootstrap draws use the same retained columns.</p>
        <details><summary>Exact retained source columns (0-based)</summary>
          <p>{(accepted.pangenome?.retainedAlignmentColumns ?? result.columnSelection?.retainedColumns)?.join(', ')}</p>
        </details>
      </section>}
      <Topology result={result} />
      {result.blockResampling && <section aria-label="Block bootstrap sampling policy">
        <h4>Stratified circular block bootstrap</h4>
        <p>Requested block size: {result.blockResampling.requestedBlockSize} columns; {result.blockResampling.runs.length} retained source-alignment runs;
          {' '}{result.blockResampling.blocksPerReplicate} block draws per replicate, including {result.blockResampling.truncatedBlocksPerReplicate} shortened final blocks.</p>
        <p>{result.blockResampling.fixedRuns} short runs ({result.blockResampling.fixedSites} sites) retain fixed weights; the other runs resample.
          Each run retains its observed length. Circular wrapping is a sampling convention, not evidence of a circular genome.</p>
        <p>Exact zero-based, half-open original-column runs and their effective block sizes are retained in the experiment JSON and distance/split TSV exports.
          Gaps and exclusions split runs before sampling, including reference-gap columns omitted from a pangenome backbone.</p>
      </section>}
      <p>{result.blockResampling ? 'Block resampling' : 'Site resampling'}: {result.bootstrap.completed}/{result.bootstrap.requested} completed; {result.bootstrap.saturated} saturated.
        {result.bootstrap.missingComposition !== undefined && <> {result.bootstrap.missingComposition} missing TN93 composition.</>}
        {' '}{result.bootstrap.supportAvailable ? 'Reported support is a resampling proportion, not the probability a split is true.' : 'Split support is unavailable (disabled or at least one bootstrap could not be estimated).'}</p>
      <div style={{ overflowX: 'auto' }}><table aria-label="Positive-length unrooted splits"><thead><tr><th>Split side</th><th>Complement</th><th>Length</th><th>Bootstrap count</th><th>Proportion</th></tr></thead>
        <tbody>{result.splits.map(split => <tr key={JSON.stringify(split.side)}><td>{split.side.join(', ')}</td><td>{split.other.join(', ')}</td><td>{number(split.length)}</td><td>{split.bootstrapCount ?? 'Unavailable'}</td><td>{split.support === null ? 'Unavailable' : number(split.support)}</td></tr>)}</tbody></table></div>
      {!result.splits.length && <p>No positive-length internal splits were resolved. Drawn binary connections are not evidence of resolution.</p>}
      <details><summary>Branch lengths (display-node IDs, not ancestral identities)</summary><table aria-label={result.branchFit ? 'Original and fitted branch lengths' : 'Signed NJ branch lengths'}><thead><tr><th>First endpoint</th><th>Second endpoint</th><th>Original signed NJ length</th>{result.branchFit && <th>Accepted nonnegative length</th>}</tr></thead>
        <tbody>{result.tree.edges.map((edge, index) => <tr key={index}><td>{result.tree.nodes[edge.a].label ?? `Display node ${edge.a}`}</td><td>{result.tree.nodes[edge.b].label ?? `Display node ${edge.b}`}</td><td>{number(result.branchFit?.originalEdges[index].length ?? edge.length)}</td>{result.branchFit && <td>{number(edge.length)}</td>}</tr>)}</tbody></table></details>
      <button type="button" style={control} aria-expanded={showDistances} onClick={() => setShowDistances(!showDistances)}>Inspect pairwise distances</button>
      {showDistances && <><table aria-label="Aligned DNA pairwise distances"><thead><tr><th>First taxon</th><th>Second taxon</th><th>{accepted.options.distance}</th></tr></thead><tbody>
        {pairs.slice(page * 50, (page + 1) * 50).map(pair => <tr key={`${pair.a}:${pair.b}`}><td>{pair.a}</td><td>{pair.b}</td><td>{number(pair.distance)}</td></tr>)}</tbody></table>
        {result.tn93Comparisons && <><p>TN93 evidence for these pairs: frequencies pool both sequences over the common retained columns.
          The three difference counts use one observation per column; pooled base counts use two. Bootstrap frequencies are re-estimated in each sample.</p>
          <div style={{ overflowX: 'auto' }}><table aria-label="TN93 pairwise composition and substitution counts"><thead><tr>
            <th>Taxa</th><th>Sites</th><th>A↔G</th><th>C↔T</th><th>Transversions</th><th>A frequency</th><th>C frequency</th><th>G frequency</th><th>T frequency</th>
          </tr></thead><tbody>{result.tn93Comparisons.slice(page * 50, (page + 1) * 50).map(pair => <tr key={`${pair.taxonA}:${pair.taxonB}`}>
            <td>{pair.taxonA} / {pair.taxonB}</td><td>{pair.comparedSites}</td><td>{pair.purineTransitions}</td><td>{pair.pyrimidineTransitions}</td><td>{pair.transversions}</td>
            <td>{number(pair.pooledBaseFrequencies.A)}</td><td>{number(pair.pooledBaseFrequencies.C)}</td><td>{number(pair.pooledBaseFrequencies.G)}</td><td>{number(pair.pooledBaseFrequencies.T)}</td>
          </tr>)}</tbody></table></div></>}
        <div><button type="button" disabled={!page} onClick={() => setDistancePage(page - 1)}>Previous distances</button> {page + 1}/{pages} <button type="button" disabled={page + 1 === pages} onClick={() => setDistancePage(page + 1)}>Next distances</button></div></>}
      <details><summary>Excluded alignment columns (0-based)</summary><p>{result.excludedColumns.length ? result.excludedColumns.join(', ') : 'None'}</p></details>
      <details open><summary>Method assumptions and limits</summary>{result.warnings.map(warning => <p key={warning}>{warning}</p>)}</details>
      <p>Unrooted Newick preserves the accepted {result.branchFit ? 'nonnegative fitted' : 'signed NJ'} lengths and labels supported internal branches with bootstrap percentages (0–100), not probabilities.
        The split table and TSV use fractions (0–1); unavailable support is omitted, not zero. The arbitrary serialization root has no support label.
        Do not feed that root into dated-tree diagnostics as a biological rooting decision. Independently justified rooting and compatible nonnegative lengths are separate prerequisites.</p>
      <p>Distance and split TSV include method and result identity in # metadata comments.
        {accepted.pangenome ? ' Reference-backbone FASTA retains all projected columns before region exclusions and complete deletion. The original pangenome JSON retains every input sequence and alignment setting, including excluded insertions.'
          : ' Original FASTA retains submitted descriptions, gaps and ambiguous columns, including columns excluded from inference.'}
        {' '}These downloads contain private data and are not anonymized.</p>
      <details><summary>Replay this unrooted experiment without a browser</summary>
        <p>Save the experiment JSON for a complete, reproducible record; Newick and TSV alone cannot be replayed.
          The headless command recomputes the saved tree and all support before accepting or exporting it. No database or network is required.</p>
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{`bun run phylogeny verify --experiment aligned-phylogeny-experiment.json
bun run phylogeny export --experiment aligned-phylogeny-experiment.json --format newick --output NEW_TREE.nwk`}</pre>
      </details>
      <AnalysisRecordDetails record={accepted.record} />
      <section aria-label="Explicit outgroup rooting">
        <h4>Record an explicit outgroup root hypothesis</h4>
        <p>Choose the outgroup and position along its separating branch. No midpoint, rooting evidence or date-independence is assumed.
          The accepted inference and any parent pangenome are freshly replayed. This operation does not independently infer a biological root, validate a clock or supply root confidence.</p>
        <form onSubmit={root}><fieldset disabled={busy} style={{ display: 'grid', gap: '.75rem' }}><legend>User-specified rooting decision</legend>
          <label style={label}>Outgroup taxa (explicit selection)<select multiple required value={outgroup} size={Math.min(result.taxa.length, 8)}
            onChange={event => { setOutgroup(Array.from(event.target.selectedOptions, option => option.value)); setLocalError(null); }}>
            {result.taxa.map(taxon => <option key={taxon} value={taxon}>{taxon}</option>)}
          </select></label>
          <label style={label}>Root fraction from the outgroup-side endpoint<input style={control} required inputMode="decimal" value={rootFraction}
            onChange={event => { setRootFraction(event.target.value); setLocalError(null); }} placeholder="Explicit value strictly between 0 and 1" /></label>
          <label style={label}>Outgroup and branch-placement evidence<input style={control} required maxLength={2000} value={rootEvidence}
            onChange={event => { setRootEvidence(event.target.value); setLocalError(null); }} /></label>
          <label style={{ display: 'flex', gap: '.5rem', alignItems: 'center', minHeight: 44 }}><input type="checkbox" required checked={rootDateIndependent}
            onChange={event => { setRootDateIndependent(event.target.checked); setLocalError(null); }} />I confirm that neither the outgroup choice nor root placement used collection dates.</label>
          <p>Every taxon and accepted parent path is retained. At least two ingroup taxa must remain. Nonseparable outgroups, zero-length root edges,
            numerically unresolved refitted edges and any negative accepted branch (including roundoff negatives) are rejected.</p>
          <button type="submit" style={control} disabled={busy}>Create rooted hypothesis</button>
        </fieldset></form>
        {acceptedRoot && rootChanged && <p role="status">Root draft changed. The original unrooted result remains available; create the new hypothesis before exporting a root.</p>}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.5rem', marginTop: '.75rem' }}>
          <button type="button" style={control} disabled={!acceptedRoot || rootChanged || busy} onClick={() => exportRoot('experiment')}>Export rooted experiment JSON</button>
          <button type="button" style={control} disabled={!acceptedRoot || rootChanged || busy} onClick={() => exportRoot('newick')}>Export explicit-root Newick</button>
        </div>
        {onTemporalRoot && <div>
          <button type="button" style={control} disabled={!acceptedRoot || rootChanged || busy || accepted.options.distance === 'p-distance'}
            onClick={() => handoffRoot(onTemporalRoot)}>Use this rooted experiment for temporal diagnostics</button>
          <p>The handoff keeps the original alignment and rooting evidence. Supply collection dates and their provenance in the dated-tree form.
            It requires JC69, K80 or TN93 branches; p-distance is not silently reinterpreted as substitutions/site.</p>
        </div>}
        {onAncestralRoot && <div>
          <button type="button" style={control} disabled={!acceptedRoot || rootChanged || busy || accepted.options.distance === 'p-distance' || result.alignmentSites > ANCESTRAL_LIMITS.columns}
            onClick={() => handoffRoot(onAncestralRoot)}>Use this rooted experiment for ancestral reconstruction</button>
          <p>Carry the exact original alignment and root into conditional reconstruction. Supply the alignment license or permission,
            then choose the reconstruction model. Tree exclusions and source-column mappings stay in the lineage; the ancestral window and gap policy remain separate.
            JC69, K80 or TN93 branch lengths are required; no dates or fitted clock branches are used.</p>
          {result.alignmentSites > ANCESTRAL_LIMITS.columns && <p role="status">Ancestral reconstruction accepts at most {ANCESTRAL_LIMITS.columns.toLocaleString('en-US')} columns in its complete input alignment.
            This {result.alignmentSites.toLocaleString('en-US')}-column phylogeny can still be rooted, exported or used for dated-tree diagnostics. A shorter reconstruction window does not reduce the ancestral input limit.</p>}
        </div>}
        {acceptedRoot && !rootChanged && <section aria-label="Accepted root hypothesis" data-root-result-id={acceptedRoot.record.resultId}>
          <p><strong>USER-CONDITIONED ROOT — NOT INDEPENDENTLY INFERRED</strong>{accepted.source.kind === 'demo' ? ' · SYNTHETIC INPUT' : ''}</p>
          <p>Outgroup: {acceptedRoot.result.rooting.outgroup.join(', ')}. Fraction from its endpoint: {number(acceptedRoot.result.rooting.fractionFromOutgroup)}.</p>
          <p>{acceptedRoot.result.rooting.evidence}</p>
          <p>{acceptedRoot.result.distancePreservation.pairs} pairwise paths checked; maximum absolute difference {number(acceptedRoot.result.distancePreservation.maxAbsoluteDifference)}.</p>
          <Topology result={result} rooted={acceptedRoot.result} />
          <details><summary>Rooted Newick and conditional interpretation</summary><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{acceptedRoot.result.newick}</pre>
            {acceptedRoot.result.warnings.map(warning => <p key={warning}>{warning}</p>)}</details>
          <AnalysisRecordDetails record={acceptedRoot.record} />
        </section>}
      </section>
    </section>}
  </section>;
}
