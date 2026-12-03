/** Complete-genome periodicity scores with owned off-thread computation and portable replay. */
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { DEFAULT_PERIODICITY_OPTIONS, PERIODICITY_LIMITS, PERIODICITY_METHOD, resolvePeriodicityOptions,
  exportPeriodicityTsv, serializeAnalysisRecord, type PhageFull, type PeriodicityOptions,
  type PeriodicityRequest, type PeriodicityWorkResult } from '@phage-explorer/core';
import type { PhageRepository } from '../../db';
import { useTheme } from '../../hooks/useTheme';
import { useHotkey } from '../../hooks';
import { ActionIds } from '../../keyboard';
import { PeriodicitySession } from '../../workers/PeriodicitySession';
import { downloadString } from '../../utils/export';
import { readLocalTextFile } from '../../utils/fileSystem';
import { Overlay } from './Overlay';
import { useOverlay } from './OverlayProvider';
import { HeatmapCanvas } from '../primitives/HeatmapCanvas';
import { DEFAULT_HEATMAP_SCALE } from '../primitives/colorScales';
import type { HeatmapHover } from '../primitives/types';
import { AnalysisRecordDetails } from './primitives/OverlayProvenance';
import { OverlayLoadingState, OverlayEmptyState, OverlayErrorState } from './primitives';

const createSession = () => new PeriodicitySession(() =>
  new Worker(new URL('../../workers/periodicity.worker.ts', import.meta.url), { type: 'module' }));
type NumericOption = Exclude<keyof PeriodicityOptions, 'encoding'>;
const fields: { key: NumericOption; label: string; min: number; step: string }[] = [
  { key: 'windowSize', label: 'Window length (bases)', min: 2, step: '1' },
  { key: 'stepSize', label: 'Window step (bases)', min: 1, step: '1' },
  { key: 'minPeriod', label: 'Minimum lag (bases)', min: 1, step: '1' },
  { key: 'maxPeriod', label: 'Maximum lag (bases)', min: 1, step: '1' },
  { key: 'minValidPairs', label: 'Minimum resolved pairs per score', min: 1, step: '1' },
  { key: 'candidateThreshold', label: 'Candidate score threshold', min: 0, step: 'any' },
  { key: 'maxTopPeriods', label: 'Top lag summary limit', min: 1, step: '1' },
  { key: 'maxCandidates', label: 'Candidate summary limit', min: 0, step: '1' },
];
type Draft = Record<NumericOption, string> & { encoding: PeriodicityOptions['encoding'] };
const defaults = (): Draft => Object.fromEntries(Object.entries(DEFAULT_PERIODICITY_OPTIONS)
  .map(([key, value]) => [key, String(value)])) as Draft;
const score = (value: number | null) => value === null ? 'Unavailable' : value.toFixed(6);

/** Every label and export is bound to accepted evidence, independently of the editable controls. */
export function PeriodicityResults({ result, busy = false }: { result: PeriodicityWorkResult; busy?: boolean }): React.ReactElement {
  const { theme } = useTheme(), colors = theme.colors;
  const { request, analysis, record } = result, { spectrum, parameters } = analysis;
  const [hover, setHover] = useState<HeatmapHover | null>(null);
  const [scorePage, setScorePage] = useState(0), [candidatePage, setCandidatePage] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const available = spectrum.values.filter(value => value !== null).length;
  const lastEnd = spectrum.cols ? spectrum.windowStarts[spectrum.cols - 1] + spectrum.windowSize : 0;
  const trailing = analysis.sequenceLength - lastEnd;
  const skipped = Math.max(0, spectrum.cols - 1) * Math.max(0, spectrum.stepSize - spectrum.windowSize);
  // The sentinel exists only in visualization storage. The accepted record and exports retain null.
  const matrix = useMemo(() => ({ rows: spectrum.rows, cols: spectrum.cols,
    values: spectrum.values.map(value => value === null ? -1 : value), min: 0, max: 1 }), [spectrum]);
  const colorScale = useCallback((value: number) => value < 0 ? colors.textMuted : DEFAULT_HEATMAP_SCALE(value), [colors.textMuted]);
  const hovered = hover && hover.row >= 0 && hover.row < spectrum.rows && hover.col >= 0 && hover.col < spectrum.cols ? {
    period: spectrum.periods[hover.row], start: spectrum.windowStarts[hover.col],
    value: spectrum.values[hover.row * spectrum.cols + hover.col],
    pairs: spectrum.validPairs[hover.row * spectrum.cols + hover.col],
  } : null;
  const scorePages = Math.max(1, Math.ceil(spectrum.values.length / 100)), currentScorePage = Math.min(scorePage, scorePages - 1);
  const candidatePages = Math.max(1, Math.ceil(analysis.candidates.length / 100)), currentCandidatePage = Math.min(candidatePage, candidatePages - 1);
  const save = (format: 'json' | 'tsv') => {
    try {
      downloadString(format === 'json' ? serializeAnalysisRecord(record) : exportPeriodicityTsv(record),
        'periodicity-analysis.' + format, format === 'json' ? 'application/json' : 'text/tab-separated-values');
      setError(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  return <section aria-label="Accepted periodicity evidence" data-result-id={record.resultId}>
    <h3>{request.source.name}</h3>
    <p>{request.source.accession ?? 'No accession'} · {request.source.source} · {analysis.sequenceLength.toLocaleString()} bases.
      {' '}{analysis.resolvedBases.toLocaleString()} resolved A/C/G/T bases; {(analysis.sequenceLength - analysis.resolvedBases).toLocaleString()} ambiguous bases.
      {' '}Method {PERIODICITY_METHOD.id} v{PERIODICITY_METHOD.version}.</p>
    {busy && <p role="status">The previous accepted result remains below while the replacement is computed.</p>}
    <p>{parameters.encoding === 'purine' ? 'Purine/pyrimidine (A/G vs C/T)' : 'GC vs AT'};
      {' '}window {parameters.windowSize}, step {parameters.stepSize}; lags {parameters.minPeriod}–{parameters.maxPeriod};
      {' '}minimum {parameters.minValidPairs} resolved pairs; candidate threshold {parameters.candidateThreshold};
      {' '}top lag limit {parameters.maxTopPeriods}; candidate limit {parameters.maxCandidates}.</p>
    <p>{spectrum.cols.toLocaleString()} complete windows; {available.toLocaleString()} available scores / {spectrum.values.length.toLocaleString()} window–lag cells.
      {' '}{(spectrum.values.length - available).toLocaleString()} cells have insufficient resolved pairs.
      {' '}{trailing.toLocaleString()} trailing bases are outside the last complete window.
      {skipped > 0 && <> {skipped.toLocaleString()} additional bases lie in gaps between windows.</>}</p>
    <p>Each score is the uncentered mean product of paired ±1 base encodings, with negative values clipped to zero.
      Pairs touching an ambiguous base are omitted; too few resolved pairs make a score unavailable.
      Strong scores can arise from base composition. They are not probabilities or proof of exact tandem repeats or a biological mechanism.</p>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.5rem' }}>
      <button type="button" disabled={busy} onClick={() => save('json')}>Export replayable periodicity JSON</button>
      <button type="button" disabled={busy} onClick={() => save('tsv')}>Export all window scores TSV</button>
    </div>
    {error && <div role="alert">{error}</div>}
    {spectrum.rows > 0 && spectrum.cols > 0 ? <>
      <div style={{ overflowX: 'auto', marginTop: '.75rem' }}>
        <HeatmapCanvas width={Math.min(900, Math.max(480, spectrum.cols * 2))}
          height={Math.min(440, Math.max(220, spectrum.rows * 4))} matrix={matrix} colorScale={colorScale}
          backgroundColor={colors.backgroundAlt} onHover={setHover}
          ariaLabel="Periodicity score heatmap: genome windows left to right; increasing lags top to bottom; unavailable cells are gray" />
      </div>
      <p>Horizontal: genome window start; vertical: lag, {spectrum.minPeriod}–{spectrum.maxPeriod} bases.
        Dark cells indicate zero; red cells indicate one; gray cells are unavailable.</p>
      <p role="status">{hovered ? <>Lag {hovered.period}; positions {hovered.start + 1}–{hovered.start + spectrum.windowSize};
        {' '}{hovered.pairs} / {spectrum.windowSize - hovered.period} resolved pairs; score {score(hovered.value)}.</>
        : 'Hover over a cell for its exact window, lag, score, and resolved-pair coverage. All values are also available in the table.'}</p>
    </> : <p>No complete window fits this sequence. Choose a smaller window with a maximum lag below its length, then analyze again.</p>}
    {available === 0 && <p>No candidate is inferred from missing observations. Unavailable scores are not zero scores.</p>}
    <h4>Top lags</h4>
    {analysis.topPeriods.length ? <div style={{ overflowX: 'auto' }}><table aria-label="Top periodicity lags">
      <thead><tr><th>Lag (bases)</th><th>Mean score</th><th>Maximum score</th><th>Available windows / total</th></tr></thead>
      <tbody>{analysis.topPeriods.map(period => <tr key={period.period}><td>{period.period}</td>
        <td>{score(period.meanScore)}</td><td>{score(period.maxScore)}</td><td>{period.validWindows} / {period.totalWindows}</td></tr>)}</tbody>
    </table></div> : <p>No lags have sufficient observations.</p>}
    <h4>Candidate regions</h4>
    <p>{analysis.candidates.length.toLocaleString()} of {analysis.candidateCount.toLocaleString()} qualifying regions shown;
      {' '}{analysis.omittedCandidates.toLocaleString()} omitted by the candidate summary limit.
      The full window score matrix is retained regardless of this limit.</p>
    {analysis.candidates.length ? <div style={{ overflowX: 'auto', maxHeight: 340 }}><table aria-label="Periodicity candidate regions">
      <thead><tr><th>Lag (bases)</th><th>Inclusive positions (1-based)</th><th>Peak score</th></tr></thead>
      <tbody>{analysis.candidates.slice(currentCandidatePage * 100, (currentCandidatePage + 1) * 100).map((candidate, index) =>
        <tr key={index}><td>{candidate.period}</td><td>{candidate.start + 1}–{candidate.end}</td><td>{score(candidate.peakScore)}</td></tr>)}</tbody>
    </table></div> : analysis.candidateCount > 0
      ? <p>The candidate summary limit retains no regions. Increase the limit or inspect all window scores.</p>
      : <p>No positive available scores pass the candidate settings. This does not establish the absence of sequence repeats.</p>}
    {candidatePages > 1 && <div>
      <button type="button" disabled={currentCandidatePage === 0} onClick={() => setCandidatePage(currentCandidatePage - 1)}>Previous 100 candidates</button>
      <span> Page {currentCandidatePage + 1} of {candidatePages} </span>
      <button type="button" disabled={currentCandidatePage + 1 === candidatePages} onClick={() => setCandidatePage(currentCandidatePage + 1)}>Next 100 candidates</button>
    </div>}
    <details>
      <summary>Inspect all window scores and pair coverage</summary>
      <p>Displayed positions are 1-based and include both endpoints. JSON and TSV use explicitly labeled zero-based half-open coordinates.
        Exports retain all window scores, including unavailable cells, and every effective setting.
        Replayable JSON also embeds the exact source sequence.</p>
      <div style={{ overflowX: 'auto', maxHeight: 380 }}><table aria-label="All periodicity window scores">
        <thead><tr><th>Lag (bases)</th><th>Inclusive window (1-based)</th><th>Resolved / possible pairs</th><th>Score</th></tr></thead>
        <tbody>{spectrum.values.slice(currentScorePage * 100, (currentScorePage + 1) * 100).map((value, offset) => {
          const index = currentScorePage * 100 + offset, period = spectrum.periods[Math.floor(index / spectrum.cols)];
          const start = spectrum.windowStarts[index % spectrum.cols];
          return <tr key={index} data-testid="periodicity-window-score"><td>{period}</td><td>{start + 1}–{start + spectrum.windowSize}</td>
            <td>{spectrum.validPairs[index]} / {spectrum.windowSize - period}</td><td>{score(value)}</td></tr>;
        })}</tbody>
      </table></div>
      {scorePages > 1 && <div>
        <button type="button" disabled={currentScorePage === 0} onClick={() => setScorePage(currentScorePage - 1)}>Previous 100 scores</button>
        <span> Page {currentScorePage + 1} of {scorePages} </span>
        <button type="button" disabled={currentScorePage + 1 === scorePages} onClick={() => setScorePage(currentScorePage + 1)}>Next 100 scores</button>
      </div>}
    </details>
    <AnalysisRecordDetails record={record} />
  </section>;
}

function PeriodicityReplayPanel(): React.ReactElement {
  const session = useMemo(createSession, []);
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const read = useRef<AbortController | null>(null);
  const [reading, setReading] = useState(false), [error, setError] = useState<string | null>(null);
  useEffect(() => {
    session.activate();
    return () => { read.current?.abort(); read.current = null; session.deactivate(); };
  }, [session]);
  const cancel = () => { read.current?.abort(); read.current = null; setReading(false); session.cancel(); };
  const restore = async (file: File) => {
    cancel(); const owner = new AbortController(); read.current = owner;
    setReading(true); setError(null);
    try {
      const content = await readLocalTextFile(file, PERIODICITY_LIMITS.recordBytes, owner.signal);
      if (owner.signal.aborted || read.current !== owner) return;
      setReading(false);
      await session.restore(content);
    } catch (cause) {
      if (!owner.signal.aborted && read.current === owner) setError(cause instanceof Error ? cause.message : String(cause));
    } finally { if (read.current === owner) { read.current = null; setReading(false); } }
  };
  const busy = reading || snapshot.busy;
  return <details>
    <summary>Reopen an exported periodicity experiment</summary>
    <section aria-label="Periodicity experiment replay">
      <p>Recompute the embedded genome with every saved setting, then verify the complete score matrix, pair coverage, and candidates.
        Files stay on this device. The saved source below is separate from the explorer selection.
        A successful replay verifies reproducibility; it does not authenticate the source or establish biological significance.</p>
      <label>Periodicity JSON (up to 10 MiB) <input type="file" accept=".json,application/json" disabled={busy}
        onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void restore(file); }} /></label>
      <button type="button" disabled={!busy} onClick={cancel}>Cancel saved periodicity replay</button>
      <div role="status">{busy ? 'Reading and recomputing the saved periodicity experiment…'
        : snapshot.cancelled ? 'Replay cancelled.' : error || snapshot.error ? 'Reopen failed; any earlier accepted result remains below.'
          : snapshot.accepted ? 'Saved periodicity experiment verified by fresh computation.' : 'Choose an exported experiment.'}</div>
      {(error ?? snapshot.error) && <div role="alert">{error ?? snapshot.error}</div>}
      {snapshot.accepted && <PeriodicityResults key={snapshot.accepted.record.resultId} result={snapshot.accepted} busy={busy} />}
    </section>
  </details>;
}

interface PeriodicityOverlayProps { repository: PhageRepository | null; currentPhage: PhageFull | null }
interface GenomeInput { repository: PhageRepository; phage: PhageFull }
const makeRequest = (owner: GenomeInput, sequence: string, options: PeriodicityOptions): PeriodicityRequest => ({
  sequence, source: { name: owner.phage.name, accession: owner.phage.accession || null,
    source: owner.phage.localGenome ? 'local' : 'catalog' }, options,
});

export function PeriodicityOverlay({ repository, currentPhage }: PeriodicityOverlayProps): React.ReactElement | null {
  const { isOpen, toggle } = useOverlay(), active = isOpen('periodicity');
  const { theme } = useTheme(), colors = theme.colors;
  useHotkey(ActionIds.OverlayPeriodicity, () => toggle('periodicity'), { modes: ['NORMAL'] });
  const input = useMemo<GenomeInput | null>(() => repository && currentPhage ? { repository, phage: currentPhage } : null, [repository, currentPhage]);
  const session = useMemo(createSession, []);
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const [loaded, setLoaded] = useState<{ owner: GenomeInput; sequence: string | null; error: string | null } | null>(null);
  const [reload, setReload] = useState(0);
  const loading = active && !!input && loaded?.owner !== input;
  const read = useRef<{ cancelled: boolean } | null>(null);
  const [draft, setDraft] = useState<{ owner: GenomeInput; values: Draft } | null>(null);
  const [formError, setFormError] = useState<{ owner: GenomeInput; message: string } | null>(null);
  const values = draft?.owner === input ? draft.values : defaults();
  useEffect(() => { if (active) session.activate(); else session.deactivate(); return session.deactivate; }, [active, session]);
  useEffect(() => {
    session.reset();
    if (!active || !input) return;
    const owner = { cancelled: false }; read.current = owner; setLoaded(null); setFormError(null); setDraft(null);
    void (async () => {
      try {
        const length = await input.repository.getFullGenomeLength(input.phage.id);
        if (owner.cancelled) return;
        if (!Number.isSafeInteger(length) || length < 1 || length > PERIODICITY_LIMITS.sequenceBases) {
          throw new Error('Choose a genome of 1–' + PERIODICITY_LIMITS.sequenceBases.toLocaleString() + ' bases. No sequence was truncated.');
        }
        const sequence = await input.repository.getSequenceWindow(input.phage.id, 0, length);
        if (owner.cancelled) return;
        if (sequence.length !== length) throw new Error('The complete genome could not be loaded. Retry before analyzing.');
        setLoaded({ owner: input, sequence, error: null });
        void session.run(makeRequest(input, sequence, resolvePeriodicityOptions()), input);
      } catch (cause) {
        if (!owner.cancelled) setLoaded({ owner: input, sequence: null, error: cause instanceof Error ? cause.message : String(cause) });
      } finally { if (read.current === owner) read.current = null; }
    })();
    return () => { owner.cancelled = true; if (read.current === owner) read.current = null; };
  }, [active, input, reload, session]);
  // Identity is checked during render, before effects can reset an obsolete selection.
  const state = input && snapshot.owner === input ? snapshot : null;
  const accepted = state?.accepted ?? null;
  const sequence = loaded?.owner === input ? loaded.sequence : null;
  const busy = loading || !!state?.busy;
  const error = (loaded?.owner === input ? loaded.error : null)
    ?? (formError?.owner === input ? formError.message : null) ?? state?.error;
  const cancel = () => {
    if (read.current) {
      read.current.cancelled = true; read.current = null;
      if (input) setLoaded({ owner: input, sequence: null, error: 'Genome loading cancelled. Choose Reload genome to try again.' });
    }
    session.cancel();
  };
  const submit = (event: React.FormEvent) => {
    event.preventDefault(); if (!input || !sequence) return;
    try {
      if (Object.values(values).some(value => !value.trim())) throw new Error('Enter a value for every analysis setting.');
      const options = resolvePeriodicityOptions({ ...Object.fromEntries(fields.map(field => [field.key, Number(values[field.key])])), encoding: values.encoding });
      setFormError(null); void session.run(makeRequest(input, sequence, options), input);
    } catch (cause) { setFormError({ owner: input, message: cause instanceof Error ? cause.message : String(cause) }); }
  };
  if (!active) return null;
  return <Overlay id="periodicity" title="Periodicity Spectrogram" hotkey="Alt+W" size="xl">
    <div style={{ display: 'grid', gap: '1rem', color: colors.text }}>
      <p>Measure windowed association at different genome lags using GC/AT or purine/pyrimidine encoding.
        The complete linear genome and all effective settings are retained in a portable experiment.
        Scores identify patterns for further investigation, without assigning biological explanations to peaks.</p>
      <PeriodicityReplayPanel />
      <form onSubmit={submit} aria-label="Periodicity analysis settings">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.75rem' }}>
          <label style={{ display: 'grid', gap: '.25rem' }}>Encoding
            <select value={values.encoding} disabled={!input}
              onChange={event => input && setDraft({ owner: input, values: { ...values, encoding: event.target.value as PeriodicityOptions['encoding'] } })}>
              <option value="purine">Purine/pyrimidine (A/G vs C/T)</option><option value="gc">GC vs AT</option>
            </select>
          </label>
          {fields.map(field => <label key={field.key} style={{ display: 'grid', gap: '.25rem' }}>
            {field.label}<input type="number" required min={field.min} max={field.key === 'candidateThreshold' ? 1 : undefined} step={field.step}
              value={values[field.key]} disabled={!input}
              onChange={event => input && setDraft({ owner: input, values: { ...values, [field.key]: event.target.value } })}
              style={{ width: 130, color: colors.text, background: colors.backgroundAlt, border: '1px solid ' + colors.border }} />
          </label>)}
        </div>
        <p>Minimum lag must not exceed maximum lag, and maximum lag must be smaller than the window length.
          Draft edits do not change accepted evidence; choose Analyze genome to apply them. Reload genome restores the default settings.</p>
        <button type="submit" disabled={!sequence || loading}>Analyze genome</button>
        <button type="button" disabled={!busy} onClick={cancel}>Cancel analysis</button>
        <button type="button" disabled={!input || busy} onClick={() => setReload(value => value + 1)}>Reload genome</button>
      </form>
      {error && <OverlayErrorState message="Periodicity analysis unavailable" details={error} />}
      {busy && <OverlayLoadingState message={loading ? 'Loading the complete genome…' : 'Computing the periodicity experiment…'}>
        <p role="status">{loading ? 'Loading the complete genome…' : 'Computing the periodicity experiment…'}</p>
      </OverlayLoadingState>}
      {accepted ? <PeriodicityResults key={accepted.record.resultId} result={accepted} busy={busy} />
        : !busy && <OverlayEmptyState message={state?.cancelled ? 'Periodicity analysis cancelled' : 'No accepted periodicity analysis'}
          hint={input ? 'Choose Analyze genome or adjust the settings after a resource-limit error.' : 'Select a phage or reopen a saved experiment.'} />}
    </div>
  </Overlay>;
}
export default PeriodicityOverlay;
