/** Local abundance workspace. Analysis is explicit, worker-backed and never falls back to synthetic input. */
import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { describeAbundanceMissingness, serializeAbundanceDataset, serializeAnalysisRecord,
  type AbundanceDataset, type AbundanceOptions, type AbundanceAnalysis } from '@phage-explorer/core';
import { useTheme } from '../../hooks/useTheme';
import { useHotkey } from '../../hooks';
import { ActionIds } from '../../keyboard';
import { Overlay } from './Overlay';
import { useOverlay } from './OverlayProvider';
import { AnalysisRecordDetails } from './primitives/OverlayProvenance';
import { downloadString } from '../../utils/export';
import { AbundanceSession } from '../../workers/AbundanceSession';
import type { AbundanceRequest } from '../../workers/abundance-runtime';
import { SavedResearchPanel } from './SavedResearchPanel';
import { replaySavedResearch } from '../../db/research-storage';
import { AbundanceComparisonPanel } from './AbundanceComparisonPanel';

type NumericOption = Exclude<keyof AbundanceOptions, 'includeNegative' | 'permutationBlock'>;
type Draft = Record<NumericOption, string> & { includeNegative: boolean; permutationBlock: string };
const CONTROLS: Array<{ id: NumericOption; label: string; min: number; max: number; step: number | 'any' }> = [
  { id: 'pseudocount', label: 'Pseudocount (input units)', min: 0, max: 1e12, step: 'any' },
  { id: 'numNiches', label: 'NMF factors', min: 1, max: 8, step: 1 },
  { id: 'correlationThreshold', label: 'Minimum absolute correlation', min: 0, max: 1, step: 'any' },
  { id: 'qvalueThreshold', label: 'Maximum BH-adjusted p-value', min: 0, max: 1, step: 'any' },
  { id: 'permutations', label: 'Pairing permutations', min: 19, max: 999, step: 1 },
  { id: 'seed', label: 'Abundance analysis seed', min: 0, max: 0xffffffff, step: 1 },
];
const toDraft = (options: AbundanceOptions): Draft => ({ ...Object.fromEntries(CONTROLS.map(({ id }) => [id, String(options[id])])),
  includeNegative: options.includeNegative, permutationBlock: options.permutationBlock ?? '' }) as Draft;
const fromDraft = (draft: Draft): AbundanceOptions => ({ ...Object.fromEntries(CONTROLS.map(({ id }) =>
  [id, draft[id].trim() === '' ? NaN : Number(draft[id])])), includeNegative: draft.includeNegative,
  ...(draft.permutationBlock ? { permutationBlock: draft.permutationBlock } : {}) }) as AbundanceOptions;

interface SourceDraft {
  description: string; reference: string; study: string; version: string; license: string;
  units: AbundanceDataset['units']; normalization: string;
}
const SOURCE_FIELDS = [
  ['description', 'Source description'], ['reference', 'Source reference or DOI'], ['study', 'Study identifier'],
  ['version', 'Source dataset version'], ['license', 'Source license'], ['normalization', 'Normalization description'],
] as const;
const toSourceDraft = (dataset: AbundanceDataset): SourceDraft => ({
  description: dataset.source.description, reference: dataset.source.reference ?? '', study: dataset.source.study ?? '',
  version: dataset.source.version ?? '', license: dataset.source.license ?? '', units: dataset.units,
  normalization: dataset.normalization?.description ?? '',
});

function AssociationNetwork({ analysis }: { analysis: AbundanceAnalysis }): React.ReactElement {
  const { theme } = useTheme();
  const colors = theme.colors;
  const positions = analysis.taxa.map((taxon, i) => ({ taxon, x: 250 + 175 * Math.cos(2 * Math.PI * i / analysis.taxa.length),
    y: 210 + 175 * Math.sin(2 * Math.PI * i / analysis.taxa.length) }));
  const byTaxon = new Map(positions.map(node => [node.taxon, node]));
  const visibleEdges = analysis.edges.slice(0, 300);
  return <figure style={{ margin: 0 }}>
    <svg viewBox="0 0 500 420" style={{ width: '100%', maxHeight: 360 }} role="img" aria-label="Exploratory abundance association network">
      {visibleEdges.map(edge => {
        const source = byTaxon.get(edge.source)!, target = byTaxon.get(edge.target)!;
        return <line key={`${edge.source}\0${edge.target}`} x1={source.x} y1={source.y} x2={target.x} y2={target.y}
          stroke={edge.correlation > 0 ? colors.primary : colors.warning} strokeWidth={1 + Math.abs(edge.correlation)}
          strokeDasharray={edge.correlation < 0 ? '5 4' : undefined} opacity={0.6} />;
      })}
      {positions.map((node, i) => <g key={node.taxon}>
        <circle cx={node.x} cy={node.y} r={10} fill={colors.backgroundAlt} stroke={colors.primary} />
        <text x={node.x} y={node.y + 4} textAnchor="middle" fontSize={11} fill={colors.text}>{i + 1}</text>
        <title>{node.taxon}</title>
      </g>)}
    </svg>
    <figcaption>Solid: positive CLR association. Dashed: negative. Neither establishes an ecological interaction.
      {analysis.edges.length > visibleEdges.length && ` Showing ${visibleEdges.length}/${analysis.edges.length} edges; all are available in the table and export.`}
    </figcaption>
  </figure>;
}

export function NicheNetworkOverlay(): React.ReactElement | null {
  const { theme } = useTheme();
  const { isOpen, toggle } = useOverlay();
  const open = isOpen('nicheNetwork');
  const session = useMemo(() => new AbundanceSession(() => new Worker(new URL('../../workers/abundance.worker.ts', import.meta.url), { type: 'module' })), []);
  const { accepted, loading, phase, error, notice } = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [sourceDraft, setSourceDraft] = useState<SourceDraft | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [taxon, setTaxon] = useState('');
  const [page, setPage] = useState(0);
  const [showAllPairs, setShowAllPairs] = useState(false);
  const [libraryBusy, setLibraryBusy] = useState(false);
  useHotkey(ActionIds.OverlayNicheNetwork, () => toggle('nicheNetwork'), { modes: ['NORMAL'] });
  useEffect(() => { if (open) session.activate(); else session.deactivate(); return session.deactivate; }, [open, session]);
  useEffect(() => {
    if (accepted) { setDraft(toDraft(accepted.options)); setSourceDraft(toSourceDraft(accepted.dataset)); }
    setFileError(null); setPage(0); setTaxon(accepted?.analysis?.taxa[0] ?? '');
  }, [accepted]);
  useEffect(() => { setPage(0); }, [showAllPairs]);
  if (!open) return null;

  const colors = theme.colors;
  const analysis = accepted?.analysis;
  const record = accepted?.record;
  const pairs = analysis ? showAllPairs ? analysis.associations : analysis.edges : [];
  const pageCount = Math.max(1, Math.ceil(pairs.length / 100));
  const currentPage = Math.min(page, pageCount - 1);
  const profile = analysis?.profiles.find(item => item.taxon === taxon);
  const missingness = accepted ? describeAbundanceMissingness(accepted.dataset) : null;
  const blockFields = [...new Set(accepted?.dataset.metadata.flatMap(row => Object.keys(row).filter(key => key !== 'sampleId')) ?? [])].sort();
  const permutationDesign = analysis?.diagnostics.permutationDesign;
  const fieldStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: '.3rem' };
  const inputStyle: React.CSSProperties = { padding: '.5rem', minHeight: 44, width: '100%', color: colors.text,
    background: colors.background, border: `1px solid ${colors.borderLight}`, borderRadius: 4 };
  const draftChanged = draft && accepted && (CONTROLS.some(({ id }) => Number(draft[id]) !== accepted.options[id]) ||
    draft.includeNegative !== accepted.options.includeNegative || draft.permutationBlock !== (accepted.options.permutationBlock ?? ''));
  const sourceChanged = sourceDraft && accepted && JSON.stringify(sourceDraft) !== JSON.stringify(toSourceDraft(accepted.dataset));
  const loadFile = (file: File | undefined, metadata: boolean) => {
    if (!file) return;
    setFileError(null);
    const prior = accepted;
    const options = draft ? fromDraft(draft) : {};
    const request: Promise<AbundanceRequest> = file.size > 10 * 1024 * 1024
      ? Promise.reject(new Error('File exceeds the 10 MiB limit.'))
      : file.text().then(content => {
        if (metadata) {
          if (!prior) throw new Error('Load an abundance dataset before its metadata.');
          return { kind: 'metadata', content, dataset: prior.dataset, options };
        }
        return { kind: 'import', content, filename: file.name };
      });
    void session.run(request);
  };
  const exportData = (result: boolean) => {
    try {
      if (!accepted) return;
      const content = result && accepted.record ? serializeAnalysisRecord(accepted.record) : serializeAbundanceDataset(accepted.dataset);
      downloadString(content, result ? 'abundance-analysis.json' : 'abundance-dataset.json', 'application/json');
      setFileError(null);
    } catch (cause) { setFileError(cause instanceof Error ? cause.message : 'Could not export abundance data.'); }
  };

  return <Overlay id="nicheNetwork" title="COMMUNITY COMPARISONS, ASSOCIATIONS & NICHE FACTORS" size="xl"
    provenanceBadge={<span data-testid="abundance-header-source" style={{ fontSize: '.75rem', color: colors.textDim }}
      title="Input provenance applies to the accepted dataset. Statistical associations are not measured ecological interactions.">
      {!accepted ? 'No input data' : accepted.dataset.source.kind === 'demo' ? 'Synthetic example' : 'User-supplied local data'}
    </span>}>
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', color: colors.text, overflowWrap: 'anywhere' }}>
      <SavedResearchPanel kind="abundance" suggestedName={accepted?.dataset.name ?? 'Abundance experiment'}
        disabled={loading} onActivityChange={setLibraryBusy}
        capture={record ? () => serializeAnalysisRecord(record) : null}
        restore={(content, signal) => replaySavedResearch(signal, {
          run: () => session.run({ kind: 'import', content, filename: 'Saved abundance experiment' }),
          cancel: session.cancel, error: () => session.getSnapshot().error })} />
      <fieldset disabled={libraryBusy} style={{ display: 'contents' }} aria-label="Abundance experiment controls">
      <section aria-label="Abundance data source" style={{ padding: '.75rem', border: `1px solid ${colors.borderLight}` }}>
        <strong data-testid="abundance-source">{accepted ? accepted.dataset.source.kind === 'demo'
          ? 'SYNTHETIC EXAMPLE — not observed community data' : 'LOCAL DATA — user-supplied, not independently verified' : 'NO DATA LOADED'}</strong>
        <p>Files are processed locally in a worker and are not uploaded. This community dataset is independent of the selected catalog phage;
          matching a taxon name does not establish a host or ecological relationship.</p>
        <label style={fieldStyle}>Import abundance CSV, TSV, dataset JSON or saved analysis
          <input type="file" accept=".csv,.tsv,.json,text/csv,text/tab-separated-values,application/json" disabled={loading}
            onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; loadFile(file, false); }} />
        </label>
        <button type="button" disabled={loading} onClick={() => void session.run({ kind: 'demo', seed: 42 })}>Load synthetic example</button>
        <button type="button" disabled={!loading} onClick={session.cancel}>Cancel abundance work</button>
        {loading && <p role="status">{phase}. The last accepted dataset and result remain unchanged.</p>}
        {notice && <p role="status">{notice}</p>}
        {(error || fileError) && <p role="alert">{error ?? fileError}</p>}
      </section>
      <details>
        <summary>Input layout, metadata and supported scope</summary>
        <p>CSV/TSV header: <code>taxon,S1,S2,S3</code>. Subsequent rows: taxon identifier followed by finite nonnegative counts.
          Quoted fields and Unicode identifiers are supported. Blank or NA cells are missing measurements; use 0 for an observed zero.</p>
        <p>Load separate metadata with <code>sampleId,habitat,host,location</code> headers, or a JSON array of sampleId objects.
          Metadata joins by sample ID, not row order. Missing optional fields may be left blank.</p>
        <p>Dataset JSON preserves source, study, version, license, normalization, sample metadata and missing cells.
          Units are counts or relative-abundance; CSV/TSV defaults to counts. Complete relative-abundance samples must sum to one (or zero for an empty sample).
          Incomplete samples retain the observed fractions without rescaling.</p>
        <p>CLR associations and NMF use only samples observed for every submitted taxon. Incomplete samples are excluded as whole columns;
          no missing measurement is imputed. Empty taxa and samples are then excluded before applying pseudocounts.</p>
        <p>Limits: 100 taxa, 500 samples, 4 MiB per dataset, 10 MiB per saved analysis, and a bounded pairwise computation budget.
          At least two nonempty taxa and three complete, nonempty samples are needed. No reference index is bundled or queried.</p>
      </details>
      {accepted && <>
        <h3 data-testid="abundance-dataset-name">{accepted.dataset.name}</h3>
        <p>{accepted.dataset.source.description}{accepted.dataset.source.reference ? ` · ${accepted.dataset.source.reference}` : ' · No external reference supplied.'}</p>
        <p>{accepted.dataset.table.taxa.length} taxa × {accepted.dataset.table.samples.length} samples; units: {accepted.dataset.units}.
          {` ${accepted.dataset.metadata.length} sample metadata records.`}</p>
        <p data-testid="abundance-attribution">Study: {accepted.dataset.source.study || 'not supplied'} ·
          Version: {accepted.dataset.source.version || 'not supplied'} · License: {accepted.dataset.source.license || 'not supplied'} ·
          Normalization: {accepted.dataset.normalization?.description || 'not declared'}.</p>
        {missingness && <section aria-label="Abundance observation coverage" data-testid="abundance-missingness">
          <p>{missingness.observedCells} observed cells; {missingness.missingCells} missing cells.
            {` ${accepted.dataset.table.samples.length - missingness.incompleteSamples.length} complete samples before removing empty samples.`}</p>
          <p>Analysis policy: use complete samples. Missing values remain unobserved; zeros remain observed zeros.</p>
          {missingness.incompleteSamples.length > 0 && <details><summary>Samples excluded for missing measurements ({missingness.incompleteSamples.length})</summary>
            <p>{missingness.incompleteSamples.join(', ')}</p></details>}
          {missingness.allMissingTaxa.length > 0 && <p>Entirely unobserved taxa: {missingness.allMissingTaxa.join(', ')}.
            Every sample is incomplete for these taxa; supply measurements or explicitly prepare a table with the taxa you intend to analyze.</p>}
          {missingness.excludedCompleteSamples.length > 0 && <p>Complete but empty samples: {missingness.excludedCompleteSamples.join(', ')}.</p>}
        </section>}
        {sourceDraft && <details>
          <summary>Study, source and normalization</summary>
          <form onSubmit={event => {
            event.preventDefault(); setFileError(null);
            void session.run({ kind: 'source', dataset: accepted.dataset, units: sourceDraft.units,
              source: { kind: accepted.dataset.source.kind, description: sourceDraft.description,
                reference: sourceDraft.reference.trim() || null,
                ...(sourceDraft.study.trim() ? { study: sourceDraft.study.trim() } : {}),
                ...(sourceDraft.version.trim() ? { version: sourceDraft.version.trim() } : {}),
                ...(sourceDraft.license.trim() ? { license: sourceDraft.license.trim() } : {}) },
              normalization: sourceDraft.normalization.trim() ? {
                kind: sourceDraft.units === 'counts' ? 'none' : 'sample-total', description: sourceDraft.normalization,
              } : undefined, options: draft ? fromDraft(draft) : accepted.options });
          }}>
            <fieldset disabled={loading} style={{ padding: '.75rem', border: `1px solid ${colors.borderLight}` }}>
              <legend>Attribution for the supplied measurements</legend>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '.75rem' }}>
                {SOURCE_FIELDS.map(([id, label]) => <label key={id} style={fieldStyle}>{label}
                  <input value={sourceDraft[id]} maxLength={512} required={id === 'description'} style={inputStyle}
                    onChange={event => setSourceDraft({ ...sourceDraft, [id]: event.target.value })} />
                </label>)}
                <label style={fieldStyle}>Input units (values unchanged)
                  <select value={sourceDraft.units} style={inputStyle}
                    onChange={event => setSourceDraft({ ...sourceDraft, units: event.target.value as SourceDraft['units'] })}>
                    <option value="counts">Counts</option><option value="relative-abundance">Relative abundance</option>
                  </select>
                </label>
              </div>
              <p>Describe the data as supplied. Applying attribution does not transform its values.
                Leave unknown source fields blank. Only raw counts and fractions of each sample total are supported.</p>
              {sourceChanged && <p>Source edits have not been applied. Exports still contain the accepted dataset and attribution.</p>}
              <button type="submit" disabled={!sourceChanged}>Apply source details</button>
            </fieldset>
          </form>
        </details>}
        <label style={fieldStyle}>Attach sample metadata CSV, TSV or JSON
          <input type="file" accept=".csv,.tsv,.json,text/csv,text/tab-separated-values,application/json" disabled={loading}
            onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; loadFile(file, true); }} />
        </label>
        <AbundanceComparisonPanel accepted={accepted} disabled={loading} run={session.run} />
        {draft && <form onSubmit={event => { event.preventDefault(); setFileError(null);
          void session.run({ kind: 'analyze', dataset: accepted.dataset, options: fromDraft(draft) }); }}>
          <fieldset disabled={loading} style={{ padding: '.75rem', border: `1px solid ${colors.borderLight}` }}>
            <legend>Explicit analysis parameters</legend>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '.75rem' }}>
              {CONTROLS.map(control => <label key={control.id} style={fieldStyle}>{control.label}
                <input type="number" required min={control.min} max={control.max} step={control.step} value={draft[control.id]}
                  style={inputStyle} onChange={event => setDraft({ ...draft, [control.id]: event.target.value })} />
              </label>)}
            </div>
            <label style={fieldStyle}>Permutation blocks (sample metadata)
              <select value={draft.permutationBlock} style={inputStyle}
                onChange={event => setDraft({ ...draft, permutationBlock: event.target.value })}>
                <option value="">All retained samples (unrestricted)</option>
                {draft.permutationBlock && !blockFields.includes(draft.permutationBlock) &&
                  <option value={draft.permutationBlock}>{draft.permutationBlock} (missing from current metadata)</option>}
                {blockFields.map(field => <option key={field} value={field}>{field}</option>)}
              </select>
            </label>
            <p>{draft.permutationBlock
              ? 'Pairings stay within each value of the selected field. Every retained sample needs a block value; singleton blocks stay fixed. This explicitly assumes exchangeable pairings within those blocks.'
              : 'Unrestricted pairings assume all retained samples are exchangeable. Attach sample metadata to declare a within-block design.'}
              {' '}The statistic remains global Pearson correlation. Blocks do not adjust covariates or model time order; choosing a field does not establish validity for repeated measures or longitudinal studies.</p>
            <label><input type="checkbox" checked={draft.includeNegative}
              onChange={event => setDraft({ ...draft, includeNegative: event.target.checked })} /> Include negative associations</label>
            <p>Seed controls the permutation draws and NMF initialization, not the input measurements.
              {draftChanged && ' Edited values have not been applied; the displayed result and exports still use the last submitted parameters.'}</p>
            <button type="submit">Run abundance analysis</button>
          </fieldset>
        </form>}
        <div><button type="button" disabled={loading} onClick={() => exportData(false)}>Export abundance dataset</button>
          <button type="button" disabled={loading || !record} onClick={() => exportData(true)}>Export abundance analysis</button></div>
      </>}
      {analysis && record && <section data-testid="abundance-result" data-result-id={record.resultId}>
        <h3>Exploratory associations, not inferred interactions</h3>
        <p data-testid="abundance-summary">{analysis.taxa.length} retained taxa; {analysis.samples.length} retained samples;
          {` ${analysis.associations.length} tested pairs; ${analysis.edges.length} retained edges.`}</p>
        <p>Computed with pseudocount {analysis.options.pseudocount}, {analysis.options.numNiches} NMF factors, seed {analysis.options.seed};
          {` ${analysis.diagnostics.permutationMode} pairing test (${analysis.diagnostics.permutationsUsed} pairings); `}
          |r| ≥ {analysis.options.correlationThreshold}, adjusted p ≤ {analysis.options.qvalueThreshold}.</p>
        <p>Matched metadata: {analysis.diagnostics.metadataSamples}/{analysis.samples.length} retained samples.
          Taxa excluded after selecting complete samples: {analysis.diagnostics.excludedTaxa.join(', ') || 'none'}.
          Samples excluded for missing or empty data: {analysis.diagnostics.excludedSamples.join(', ') || 'none'}.
          Undefined constant CLR trajectories: {analysis.diagnostics.constantTaxa.join(', ') || 'none'}.</p>
        {permutationDesign && <section aria-label="Permutation exchangeability blocks" data-testid="abundance-permutation-blocks">
          <h4>Within-block pairing design: {permutationDesign.metadataField}</h4>
          <p>{permutationDesign.blocks.length} declared blocks; {permutationDesign.movableSamples} samples can move;
            {' '}{permutationDesign.fixedSamples.length} singleton samples stay fixed.
            {' '}{permutationDesign.permutationsPossible} possible index pairings, including identity.
            Tied measurements can give identical statistics.</p>
          <div style={{ overflowX: 'auto' }}><table aria-label="Retained sample permutation blocks" style={{ width: '100%' }}>
            <thead><tr><th>Block value</th><th>Value type</th><th>Retained samples</th></tr></thead>
            <tbody>{permutationDesign.blocks.map((block, index) => <tr key={index}>
              <td>{String(block.value)}</td><td>{typeof block.value}</td><td>{block.samples.join(', ')}</td>
            </tr>)}</tbody>
          </table></div>
        </section>}
        <AssociationNetwork analysis={analysis} />
        <label><input type="checkbox" checked={showAllPairs} onChange={event => setShowAllPairs(event.target.checked)} /> Show all tested pairs, including filtered associations</label>
        <div style={{ overflowX: 'auto' }}><table aria-label="Abundance association statistics" style={{ width: '100%' }}>
          <thead><tr><th>Taxon A</th><th>Taxon B</th><th>Pearson r</th><th>Permutation p</th><th>BH-adjusted p</th></tr></thead>
          <tbody>{pairs.slice(currentPage * 100, (currentPage + 1) * 100).map(pair => <tr key={`${pair.source}\0${pair.target}`} data-testid="abundance-association">
            <td>{pair.source}</td><td>{pair.target}</td><td>{pair.correlation.toPrecision(6)}</td><td>{pair.pvalue.toPrecision(6)}</td><td>{pair.qvalue.toPrecision(6)}</td>
          </tr>)}</tbody>
        </table></div>
        {pairs.length === 0 && <p>No associations pass the selected filters. This is not evidence that ecological interactions are absent.</p>}
        {pageCount > 1 && <div><button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous pairs</button>
          <span> Page {currentPage + 1}/{pageCount} </span>
          <button type="button" disabled={currentPage === pageCount - 1} onClick={() => setPage(currentPage + 1)}>Next pairs</button></div>}
        <h3>Descriptive NMF factors and sample-linked habitats</h3>
        <div style={fieldStyle}>
          <label htmlFor="abundance-inspect-taxon">Inspect taxon</label>
          <select id="abundance-inspect-taxon" style={inputStyle} value={taxon} onChange={event => setTaxon(event.target.value)}>
            {analysis.taxa.map((name, index) => <option value={name} key={name}>{index + 1}. {name}</option>)}
          </select>
        </div>
        {profile && <div data-testid="abundance-profile">
          <p>Factor weights: {profile.factorWeights.map((value, index) => `F${index + 1} ${(100 * value).toFixed(2)}%`).join(' · ')}.
            These are descriptive memberships, not probabilities. Reconstruction residual: {analysis.nmfResult.error.toPrecision(6)}.</p>
          <table aria-label="Sample-linked habitat summaries"><thead><tr><th>Habitat</th><th>Matched samples</th><th>Mean relative abundance</th></tr></thead>
            <tbody>{profile.habitats.map(habitat => <tr key={habitat.habitat}><td>{habitat.habitat}</td><td>{habitat.samples}</td>
              <td>{(100 * habitat.meanRelativeAbundance).toFixed(4)}%</td></tr>)}</tbody></table>
          {profile.habitats.length === 0 && <p>No matched habitat metadata is available for this dataset.</p>}
        </div>}
        {analysis.diagnostics.warnings.map(warning => <p key={warning}>{warning}</p>)}
        <AnalysisRecordDetails record={record} />
      </section>}
      </fieldset>
    </div>
  </Overlay>;
}
