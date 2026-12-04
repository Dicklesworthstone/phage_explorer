/** Complete source-bound composition islands and reference evidence. */
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { PhageFull } from '@phage-explorer/core';
import { serializeAnalysisRecord } from '@phage-explorer/core';
import { exportCompositionIslandsTsv, resolveHGTOptions, serializeCompositionIslandInput, type ResolvedHGTOptions } from '@phage-explorer/comparison';
import type { PhageRepository } from '../../db';
import { useTheme } from '../../hooks/useTheme';
import { useHotkey } from '../../hooks';
import { ActionIds } from '../../keyboard';
import { Overlay } from './Overlay';
import { useOverlay } from './OverlayProvider';
import { CompositionIslandSession, readRepositoryCompositionInput } from '../../workers/CompositionIslandSession';
import { readMosaicFile } from '../../workers/MosaicSession';
import { downloadString } from '../../utils/export';

const settings: Array<{ key: keyof ResolvedHGTOptions; label: string; step: number; min: number; max: number }> = [
  { key: 'window', label: 'Window (bp)', step: 1, min: 1, max: 5000000 },
  { key: 'step', label: 'Step (bp)', step: 1, min: 1, max: 5000000 },
  { key: 'zThreshold', label: 'Absolute descriptive z', step: .1, min: 0, max: 100 },
  { key: 'minValidRatio', label: 'Minimum resolved fraction', step: .05, min: 0, max: 1 },
  { key: 'k', label: 'Canonical k-mer length', step: 1, min: 1, max: 16 },
  { key: 'minSimilarity', label: 'Minimum Jaccard', step: .01, min: 0, max: 1 },
  { key: 'topN', label: 'Initial reference rows', step: 1, min: 1, max: 30 },
];
const number = (value: number | null, places = 4) => value === null ? 'unavailable' : value.toFixed(places);
export function HGTOverlay({ repository, currentPhage }: { repository: PhageRepository | null; currentPhage: PhageFull | null }): React.ReactElement | null {
  const colors = useTheme().theme.colors;
  const { isOpen, toggle } = useOverlay(), open = isOpen('hgt');
  const scope = useMemo(() => ({ repository, currentPhage, open }), [repository, currentPhage, open]);
  const session = useMemo(() => new CompositionIslandSession(), []);
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const accepted = snapshot.scope === scope ? snapshot.accepted : null;
  const busy = snapshot.scope === scope && snapshot.busy;
  const [options, setOptions] = useState(() => resolveHGTOptions()), optionsRef = useRef(options);
  const [selected, setSelected] = useState(0), [windowPage, setWindowPage] = useState(0), [allReferences, setAllReferences] = useState(false);
  const [error, setError] = useState<string | null>(null);
  optionsRef.current = options;
  const current = useRef({ scope, accepted }); current.current = { scope, accepted };
  useHotkey(ActionIds.OverlayHGT, () => toggle('hgt'), { modes: ['NORMAL'] });
  useEffect(() => { session.activate(); return () => session.deactivate(); }, [session]);
  useEffect(() => {
    session.setScope(scope); setSelected(0); setWindowPage(0); setError(null); setAllReferences(false);
    if (open && repository && currentPhage) void session.run(scope, async signal => ({ kind: 'analyze',
      input: await readRepositoryCompositionInput(repository, currentPhage, signal), options: optionsRef.current }));
    return () => session.cancel();
  }, [session, scope, repository, currentPhage, open]);
  const load = async (file: File, replay: boolean) => {
    setError(null);
    const okay = await session.run(scope, async () => ({ kind: replay ? 'replay' : 'import', content: await readMosaicFile(file), options: optionsRef.current }));
    if (okay && current.current.scope === scope) {
      const value = session.getSnapshot().accepted;
      if (value) setOptions(value.options);
      setSelected(0); setWindowPage(0); setAllReferences(false);
    }
  };
  const rerun = () => {
    setError(null);
    if (accepted) void session.run(scope, { kind: 'analyze', input: accepted.input, options });
    else if (repository && currentPhage) void session.run(scope, async signal => ({ kind: 'analyze',
      input: await readRepositoryCompositionInput(repository, currentPhage, signal), options }));
  };
  const exportFile = (kind: 'json' | 'tsv' | 'input') => {
    if (!accepted || current.current.scope !== scope || current.current.accepted !== accepted || busy) return;
    try {
      const text = kind === 'json' ? serializeAnalysisRecord(accepted.record) : kind === 'tsv' ? exportCompositionIslandsTsv(accepted) : serializeCompositionIslandInput(accepted.input);
      downloadString(text, `composition-islands-${accepted.record.resultId.slice(0, 12)}.${kind === 'input' ? 'input.json' : kind}`, kind === 'tsv' ? 'text/tab-separated-values' : 'application/json');
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  if (!open) return null;
  const analysis = accepted?.result, dataset = accepted?.input.dataset;
  const region = analysis?.islands[Math.min(selected, Math.max(0, analysis.islands.length - 1))];
  const displayMatches = region ? allReferences ? region.referenceMatches : region.referenceMatches.slice(0, accepted!.options.topN) : [];
  const box: React.CSSProperties = { padding: '0.85rem', border: `1px solid ${colors.border}`, borderRadius: 6, marginBottom: '0.8rem' };
  const table: React.CSSProperties = { width: '100%', textAlign: 'left', borderCollapse: 'collapse', fontSize: '.82rem' };
  const changed = accepted && JSON.stringify(options) !== JSON.stringify(accepted.options);
  return <Overlay id="hgt" title="Composition islands & reference evidence" hotkey="H" size="xl"
    provenanceBadge={<span>{accepted?.record.fields.analysis.kind === 'demo' ? 'Demonstration input' : accepted ? 'Exact supplied sequence evidence' : 'Awaiting complete sources'}</span>}>
    <p>Inspect GC-deviating genomic regions and exact canonical k-mer overlap with an explicit reference panel. These scores do not establish transfer, donor identity, direction, mechanism or age.</p>
    <section style={box} aria-label="Composition analysis input">
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.6rem' }}>
        <button type="button" disabled={busy || !repository || !currentPhage} onClick={() => {
          setError(null); void session.run(scope, async signal => ({ kind: 'analyze', input: await readRepositoryCompositionInput(repository!, currentPhage!, signal), options }));
        }}>Use current genome + repository panel</button>
        <label>Import captured input JSON <input type="file" accept=".json,application/json" disabled={busy} onChange={event => {
          const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void load(file, false);
        }} /></label>
        <label>Replay experiment JSON <input type="file" accept=".json,application/json" disabled={busy} onChange={event => {
          const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void load(file, true);
        }} /></label>
      </div>
      <p style={{ color: colors.textMuted }}>The query must be complete. Repository references use up to 30 other genomes by ID, at most 150,000 bp each and 5,000,000 total supplied bases. Input JSON can supply full private references and captured annotations; download the current inputs as an editable template.</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: '.6rem' }}>
        {settings.map(setting => <label key={setting.key}>{setting.label}<input type="number" aria-label={setting.label} value={Number.isNaN(options[setting.key]) ? '' : options[setting.key]} min={setting.min} max={setting.max} step={setting.step} disabled={busy}
          onChange={event => setOptions(previous => ({ ...previous, [setting.key]: event.currentTarget.value === '' ? NaN : Number(event.currentTarget.value) }))} style={{ display: 'block', width: '100%' }} /></label>)}
      </div>
      <p>Linear end-anchored windows; 0-based half-open coordinates. Ambiguous bases keep their positions and contribute neither GC counts nor k-mers. Limits: 5,000 windows and 50 million scan/comparison operations.</p>
      <button type="button" disabled={busy || !accepted && (!repository || !currentPhage)} onClick={rerun}>Calculate captured sources</button>{' '}
      {busy && <button type="button" onClick={() => session.cancel()}>Cancel</button>}
      {changed && <p>Settings have changed. The displayed evidence and exports retain the last completed settings until Calculate succeeds.</p>}
      <p role="status">{snapshot.scope === scope ? snapshot.phase : ''}</p>
      {(error || snapshot.scope === scope && snapshot.error) && <p role="alert" style={{ color: colors.warning }}>{error || snapshot.error}</p>}
    </section>
    {!accepted && !busy && <p>Choose a complete genome and reference panel, import captured input JSON, or replay a complete experiment.</p>}
    {accepted && analysis && dataset && <>
      <section style={box} aria-label="Composition evidence summary">
        <h3>{dataset.query.label}</h3>
        <p>{dataset.query.sequence.length.toLocaleString()} query bases; GC {number(analysis.genomeGC)}% over {analysis.resolvedBases.toLocaleString()} resolved bases. {analysis.diagnostics.validWindows} usable / {analysis.windows.length} windows; {analysis.islands.length} candidate regions.</p>
        <p>{analysis.referencePanel.usable} usable / {dataset.references.length} supplied references; {dataset.excludedReferences.length} excluded references. {accepted.input.genes.length - analysis.diagnostics.excludedFeatures.length} accepted / {accepted.input.genes.length} captured annotations.</p>
        {!analysis.islands.length && <p>{analysis.diagnostics.validWindows ? 'No windows exceeded these descriptive thresholds. This is not evidence that horizontal transfer is absent.' : 'GC evidence is unavailable: no windows meet the resolved-base requirement.'}</p>}
        {snapshot.verified && <p>Saved experiment verified by fresh recomputation of every recorded field.</p>}
        <button type="button" disabled={busy} onClick={() => exportFile('json')}>Export complete experiment JSON</button>{' '}
        <button type="button" disabled={busy} onClick={() => exportFile('tsv')}>Export complete numerical TSV</button>{' '}
        <button type="button" disabled={busy} onClick={() => exportFile('input')}>Download captured inputs</button>
      </section>
      {region && <section style={box} aria-label="Candidate region evidence">
        <h3>Candidate regions</h3>
        <label>Inspect region <select value={Math.min(selected, analysis.islands.length - 1)} onChange={event => { setSelected(Number(event.currentTarget.value)); setAllReferences(false); }}>
          {analysis.islands.map((value, index) => <option key={index} value={index}>{index + 1}: [{value.start}, {value.end}) — {value.referenceStatus}</option>)}
        </select></label>
        <p>[{region.start}, {region.end}): {region.end - region.start} bp; actual union GC {number(region.gc)}% ({region.gcBases} / {region.resolvedBases} resolved bases); ΔGC {number(region.gcDelta)} percentage points; maximum |window z| {number(region.maxAbsZ)}. {region.supportingWindows.length} contributing windows.</p>
        <p>{region.distinctKmers} distinct canonical {accepted.options.k}-mers from {region.validKmerCount} valid occurrences. {region.referenceStatus === 'matched' ? `Closest supplied reference: ${region.closestReference}` : region.referenceStatus === 'ambiguous' ? `Equal best scores; unresolved: ${region.tiedReferences.join(', ')}` : region.referenceStatus === 'below-threshold' ? 'No positive reference similarity meets the selected threshold.' : 'No comparable query/reference k-mers are available.'}</p>
        <div style={{ overflowX: 'auto' }}><table style={table}><thead><tr><th>Reference</th><th>Shared</th><th>Query distinct</th><th>Reference distinct</th><th>Jaccard</th><th>Query containment</th><th>Reference containment</th></tr></thead><tbody>
          {displayMatches.map(reference => <tr key={reference.label}><td>{reference.label}</td><td>{reference.sharedKmers}</td><td>{reference.queryDistinctKmers}</td><td>{reference.referenceDistinctKmers}</td><td>{number(reference.jaccard, 6)}</td><td>{number(reference.queryContainment, 6)}</td><td>{number(reference.referenceContainment, 6)}</td></tr>)}
        </tbody></table></div>
        {displayMatches.length < region.referenceMatches.length && <button type="button" onClick={() => setAllReferences(true)}>Show all {region.referenceMatches.length} reference comparisons</button>}
        <p>Jaccard = shared / union of distinct words. Containment uses each source's distinct-word denominator. All comparisons, including zero scores, are retained in both exports.</p>
        <details><summary>{region.features.length} actual annotated feature overlaps</summary><ul>{region.features.map(feature => <li key={feature.geneId}>{feature.name}: {feature.product || 'product not annotated'}; {feature.segments.map(part => `[${part.start}, ${part.end})`).join(', ')}</li>)}</ul></details>
        <p>Annotation text hints: {region.annotationHints.join('; ') || 'none'}. Annotation wording is not validated biological function or mechanism.</p>
      </section>}
      <details style={box}><summary>Inspect every GC window ({analysis.windows.length})</summary>
        <p>Population mean {number(analysis.diagnostics.meanWindowGC)}%; standard deviation {number(analysis.diagnostics.windowGCStandardDeviation)} percentage points. Overlapping-window z scores are descriptive, not p-values.</p>
        <div style={{ overflowX: 'auto' }}><table style={table}><thead><tr><th>Index</th><th>Interval</th><th>GC / resolved bases</th><th>GC%</th><th>z</th><th>Selected</th></tr></thead><tbody>
          {analysis.windows.slice(windowPage * 40, (windowPage + 1) * 40).map((window, index) => <tr key={window.start}><td>{windowPage * 40 + index}</td><td>[{window.start}, {window.end})</td><td>{window.gcBases} / {window.resolvedBases}</td><td>{number(window.gc)}</td><td>{number(window.zScore)}</td><td>{window.aboveThreshold ? 'yes' : 'no'}</td></tr>)}
        </tbody></table></div>
        <button type="button" disabled={!windowPage} onClick={() => setWindowPage(value => value - 1)}>Previous windows</button>{' '}
        <button type="button" disabled={(windowPage + 1) * 40 >= analysis.windows.length} onClick={() => setWindowPage(value => value + 1)}>Next windows</button>
      </details>
      <details style={box}><summary>Complete source coverage, exclusions and identities</summary>
        <ul>{[dataset.query, ...dataset.references].map(source => <li key={source.id}>{source.label} ({source.source}; {source.accession || 'no accession'}): [{source.sourceStart}, {source.sourceStart + source.sequence.length}) / {source.sourceLength} source bases; {source.sourceLength - source.sequence.length} omitted. {source.sourceDescription}{source.sourceReference ? ` — ${source.sourceReference}` : ''}</li>)}</ul>
        <ul>{dataset.excludedReferences.map(source => <li key={source.id}>Excluded {source.label}: {source.reason}</li>)}{analysis.referencePanel.excluded.map(source => <li key={source.label}>Unusable {source.label}: {source.reason}</li>)}{analysis.diagnostics.excludedFeatures.map(feature => <li key={feature.geneId}>Excluded feature {feature.geneId}: {feature.reason}</li>)}</ul>
        <p style={{ overflowWrap: 'anywhere' }}>Input SHA-256: {accepted.record.inputs[0].sha256}<br />Result: {accepted.record.resultId}<br />Method: {accepted.record.method.id}/{accepted.record.method.version}</p>
        <ul>{analysis.diagnostics.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>
      </details>
    </>}
  </Overlay>;
}
export default HGTOverlay;
