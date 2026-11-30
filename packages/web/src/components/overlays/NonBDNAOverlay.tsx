/**
 * Whole-genome motif candidates from the shared core method.
 * Computation and saved-experiment replay run in cancellable owned workers.
 */
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { DEFAULT_NON_B_DNA_OPTIONS, NON_B_DNA_LIMITS, NON_B_DNA_METHOD, resolveNonBDNAOptions,
  exportNonBDNATsv, serializeAnalysisRecord, type PhageFull, type NonBDNAOptions,
  type NonBDNARequest, type NonBDNAWorkResult, type NonBStructure } from '@phage-explorer/core';
import type { PhageRepository } from '../../db';
import { useTheme } from '../../hooks/useTheme';
import { useHotkey } from '../../hooks';
import { ActionIds } from '../../keyboard';
import { NonBDNASession } from '../../workers/NonBDNASession';
import { downloadString } from '../../utils/export';
import { readLocalTextFile } from '../../utils/fileSystem';
import { Overlay } from './Overlay';
import { useOverlay } from './OverlayProvider';
import { GenomeTrack } from './primitives/GenomeTrack';
import { AnalysisRecordDetails } from './primitives/OverlayProvenance';
import { OverlayLoadingState, OverlayEmptyState, OverlayErrorState } from './primitives';

const createSession = () => new NonBDNASession(() =>
  new Worker(new URL('../../workers/non-b-dna.worker.ts', import.meta.url), { type: 'module' }));
const families: NonBStructure['type'][] = ['G4', 'Z-DNA', 'Cruciform'];
const familyName = (type: NonBStructure['type']) => type === 'Cruciform' ? 'Inverted repeats' : type + ' candidates';
const fields: { key: keyof NonBDNAOptions; label: string; min: number; max: number; step: string }[] = [
  { key: 'g4Window', label: 'G4 window (bases)', min: 1, max: 1000, step: '1' },
  { key: 'g4Threshold', label: 'G4 minimum score', min: 0, max: 4, step: 'any' },
  { key: 'zdnaWindow', label: 'Z-DNA window (bases)', min: 2, max: 1000, step: '1' },
  { key: 'zdnaThreshold', label: 'Z-DNA minimum score', min: 0, max: 1, step: 'any' },
  { key: 'cruciformMinStem', label: 'Minimum stem (bases)', min: 2, max: 32, step: '1' },
  { key: 'cruciformMaxStem', label: 'Maximum stem (bases)', min: 2, max: 32, step: '1' },
  { key: 'cruciformMaxLoop', label: 'Maximum loop (bases)', min: 0, max: 20, step: '1' },
  { key: 'cruciformMaxMismatches', label: 'Allowed mismatched pairs', min: 0, max: 3, step: '1' },
  { key: 'cruciformThreshold', label: 'Inverted-repeat minimum score', min: 0, max: 100, step: 'any' },
];
type Draft = Record<keyof NonBDNAOptions, string>;
const defaults = (): Draft => Object.fromEntries(Object.entries(DEFAULT_NON_B_DNA_OPTIONS).map(([key, value]) => [key, String(value)])) as Draft;

/** Accepted evidence renders from its own source and effective parameters, never from the form draft. */
export function NonBDNAResults({ result, busy = false }: { result: NonBDNAWorkResult; busy?: boolean }): React.ReactElement {
  const { theme } = useTheme(), colors = theme.colors;
  const { request, analysis, record } = result;
  const [family, setFamily] = useState<'all' | NonBStructure['type']>('all');
  const [page, setPage] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const visible = useMemo(() => analysis.structures.filter(hit => family === 'all' || hit.type === family), [analysis, family]);
  const pages = Math.max(1, Math.ceil(visible.length / 100)), currentPage = Math.min(page, pages - 1);
  const color = (type: NonBStructure['type']) => type === 'G4' ? colors.warning : type === 'Z-DNA' ? colors.info : colors.accent;
  const save = (format: 'json' | 'tsv') => {
    try {
      downloadString(format === 'json' ? serializeAnalysisRecord(record) : exportNonBDNATsv(record),
        'non-b-dna-analysis.' + format, format === 'json' ? 'application/json' : 'text/tab-separated-values');
      setError(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  return <section aria-label="Accepted non-B DNA evidence" data-result-id={record.resultId}>
    <h3>{request.source.name}</h3>
    <p>{request.source.accession ?? 'No accession'} · {request.source.source} · {analysis.sequenceLength.toLocaleString()} bases.
      {' '}{analysis.resolvedBases.toLocaleString()} resolved A/C/G/T bases; {(analysis.sequenceLength - analysis.resolvedBases).toLocaleString()} ambiguous bases.
      {' '}Method {NON_B_DNA_METHOD.id} v{NON_B_DNA_METHOD.version}.</p>
    {busy && <p role="status">The previous accepted result remains below while the replacement is computed.</p>}
    <p>G4: window {analysis.parameters.g4Window}, threshold {analysis.parameters.g4Threshold};
      {' '}Z-DNA: window {analysis.parameters.zdnaWindow}, threshold {analysis.parameters.zdnaThreshold}.
      {' '}Inverted repeats: stems {analysis.parameters.cruciformMinStem}–{analysis.parameters.cruciformMaxStem},
      loops 0–{analysis.parameters.cruciformMaxLoop}, at most {analysis.parameters.cruciformMaxMismatches} mismatches,
      threshold {analysis.parameters.cruciformThreshold}.</p>
    <p>Resolved windows: G4 {analysis.windows.g4.valid.toLocaleString()} / {analysis.windows.g4.total.toLocaleString()};
      {' '}Z-DNA {analysis.windows.zdna.valid.toLocaleString()} / {analysis.windows.zdna.total.toLocaleString()}.
      {' '}Ambiguous windows, stems, and loops are excluded.</p>
    <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap' }}>
      <button type="button" disabled={busy} onClick={() => save('json')}>Export replayable JSON</button>
      <button type="button" disabled={busy} onClick={() => save('tsv')}>Export all candidates TSV</button>
    </div>
    {error && <div role="alert">{error}</div>}
    {families.map(type => {
      const hits = analysis.structures.filter(hit => hit.type === type);
      return <div key={type} style={{ marginTop: '.75rem', overflowX: 'auto' }}>
        <p style={{ color: color(type) }}>{familyName(type)}: {hits.length.toLocaleString()}</p>
        <GenomeTrack genomeLength={analysis.sequenceLength} width={560} height={36}
          ariaLabel={familyName(type) + ' on the forward genome'}
          segments={hits.map(hit => ({ start: hit.start, end: hit.end + 1, color: color(type) }))} />
      </div>;
    })}
    <p>Displayed positions are 1-based and include both endpoints; JSON and TSV use explicitly labeled zero-based inclusive coordinates.
      {' '}The sequence column always follows the forward genome, including minus-strand G4 candidates.
      {' '}Scores have different meanings across families and are not comparable probabilities.</p>
    <label>Candidate family <select value={family} onChange={event => { setFamily(event.target.value as typeof family); setPage(0); }}>
      <option value="all">All families</option>
      {families.map(type => <option key={type} value={type}>{familyName(type)}</option>)}
    </select></label>
    {visible.length === 0 ? <p>No candidates pass these settings. This does not establish an absence of non-B DNA structure.</p>
      : <div style={{ overflowX: 'auto', maxHeight: 380 }}><table aria-label="Non-B DNA candidates">
        <thead><tr><th>Family</th><th>Inclusive positions (1-based)</th><th>Strand</th><th>Score</th>
          <th>Stem / loop / mismatches</th><th>Forward sequence</th></tr></thead>
        <tbody>{visible.slice(currentPage * 100, (currentPage + 1) * 100).map((hit, index) => <tr key={index} data-testid="non-b-dna-candidate">
          <td>{hit.type === 'Cruciform' ? 'Inverted repeat' : hit.type}</td>
          <td>{(hit.start + 1).toLocaleString()}–{(hit.end + 1).toLocaleString()}</td><td>{hit.strand}</td>
          <td>{hit.score.toFixed(3)}</td><td>{hit.type === 'Cruciform' ? hit.stemLength + ' / ' + hit.loopLength + ' / ' + hit.mismatches : '—'}</td>
          <td><code style={{ overflowWrap: 'anywhere' }}>{hit.sequence.length > 120 ? hit.sequence.slice(0, 120) + '…' : hit.sequence}</code></td>
        </tr>)}</tbody>
      </table></div>}
    {pages > 1 && <div>
      <button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous 100 candidates</button>
      <span> Page {currentPage + 1} of {pages} </span>
      <button type="button" disabled={currentPage + 1 === pages} onClick={() => setPage(currentPage + 1)}>Next 100 candidates</button>
    </div>}
    <p>Exports retain every candidate and its full sequence. These are motif hypotheses; structural, thermodynamic and functional validation require additional evidence.</p>
    <AnalysisRecordDetails record={record} />
  </section>;
}

function NonBDNAReplayPanel(): React.ReactElement {
  const session = useMemo(createSession, []);
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const read = useRef<AbortController | null>(null);
  const [reading, setReading] = useState(false), [error, setError] = useState<string | null>(null);
  useEffect(() => {
    session.activate();
    return () => { read.current?.abort(); read.current = null; session.deactivate(); };
  }, [session]);
  const cancel = () => {
    read.current?.abort(); read.current = null; setReading(false); session.cancel();
  };
  const restore = async (file: File) => {
    cancel(); const owner = new AbortController(); read.current = owner;
    setReading(true); setError(null);
    try {
      const content = await readLocalTextFile(file, NON_B_DNA_LIMITS.recordBytes, owner.signal);
      if (owner.signal.aborted || read.current !== owner) return;
      setReading(false);
      await session.restore(content);
    } catch (cause) {
      if (!owner.signal.aborted && read.current === owner) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (read.current === owner) { read.current = null; setReading(false); }
    }
  };
  const busy = reading || snapshot.busy;
  return <details>
    <summary>Reopen an exported non-B DNA experiment</summary>
    <section aria-label="Non-B DNA experiment replay">
      <p>Recompute the embedded genome with every saved setting, then verify all candidates and evidence.
        Files stay on this device. The saved source below is separate from the explorer selection.
        A successful replay verifies reproducibility; it does not authenticate the source or prove a folded structure.</p>
      <label>Non-B DNA JSON (up to 10 MiB) <input type="file" accept=".json,application/json" disabled={busy}
        onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void restore(file); }} /></label>
      <button type="button" disabled={!busy} onClick={cancel}>Cancel saved experiment replay</button>
      <div role="status">{busy ? 'Reading and recomputing the saved experiment…'
        : snapshot.cancelled ? 'Replay cancelled.' : snapshot.accepted ? 'Saved experiment verified by fresh computation.' : 'Choose an exported experiment.'}</div>
      {(error ?? snapshot.error) && <div role="alert">{error ?? snapshot.error}</div>}
      {snapshot.accepted && <NonBDNAResults key={snapshot.accepted.record.resultId} result={snapshot.accepted} busy={busy} />}
    </section>
  </details>;
}

interface NonBDNAOverlayProps { repository: PhageRepository | null; currentPhage: PhageFull | null }
interface GenomeInput { repository: PhageRepository; phage: PhageFull }
export function NonBDNAOverlay({ repository, currentPhage }: NonBDNAOverlayProps): React.ReactElement | null {
  const { isOpen, toggle } = useOverlay(), active = isOpen('nonBDNA');
  const { theme } = useTheme(), colors = theme.colors;
  useHotkey(ActionIds.OverlayNonBDNA, () => toggle('nonBDNA'), { modes: ['NORMAL'] });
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
  const makeRequest = (owner: GenomeInput, sequence: string, options: NonBDNAOptions): NonBDNARequest => ({
    sequence, source: { name: owner.phage.name, accession: owner.phage.accession || null,
      source: owner.phage.localGenome ? 'local' : 'catalog' }, options,
  });
  useEffect(() => { if (active) session.activate(); else session.deactivate(); return session.deactivate; }, [active, session]);
  useEffect(() => {
    session.reset();
    if (!active || !input) return;
    const owner = { cancelled: false }; read.current = owner; setLoaded(null);
    void (async () => {
      try {
        const length = await input.repository.getFullGenomeLength(input.phage.id);
        if (owner.cancelled) return;
        if (!Number.isSafeInteger(length) || length < 1 || length > NON_B_DNA_LIMITS.sequenceBases) {
          throw new Error('Choose a genome of 1–' + NON_B_DNA_LIMITS.sequenceBases.toLocaleString() + ' bases. No sequence was truncated.');
        }
        const sequence = await input.repository.getSequenceWindow(input.phage.id, 0, length);
        if (owner.cancelled) return;
        if (sequence.length !== length) throw new Error('The complete genome could not be loaded. Retry before analyzing.');
        setLoaded({ owner: input, sequence, error: null });
        void session.run(makeRequest(input, sequence, resolveNonBDNAOptions()), input);
      } catch (cause) {
        if (!owner.cancelled) setLoaded({ owner: input, sequence: null, error: cause instanceof Error ? cause.message : String(cause) });
      } finally { if (read.current === owner) read.current = null; }
    })();
    return () => { owner.cancelled = true; if (read.current === owner) read.current = null; };
  }, [active, input, reload, session]);
  const state = snapshot.owner === input ? snapshot : null;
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
      const options = resolveNonBDNAOptions(Object.fromEntries(Object.entries(values).map(([key, value]) => [key, Number(value)])));
      setFormError(null); void session.run(makeRequest(input, sequence, options), input);
    } catch (cause) { setFormError({ owner: input, message: cause instanceof Error ? cause.message : String(cause) }); }
  };
  if (!active) return null;
  return <Overlay id="nonBDNA" title="NON-B DNA MOTIF EXPLORER" hotkey="Alt+N" size="lg">
    <div style={{ display: 'grid', gap: '1rem', color: colors.text }}>
      <p>Scan the complete linear genome for G4Hunter-style G/C window scores, a Z-DNA dinucleotide heuristic,
        and approximate inverted repeats. These uncalibrated motif scores identify candidates for further study.
        The shared method and exact input are available in both browser and terminal research workflows.</p>
      <NonBDNAReplayPanel />
      <form onSubmit={submit} aria-label="Non-B DNA analysis settings">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.75rem' }}>
          {fields.map(field => <label key={field.key} style={{ display: 'grid', gap: '.25rem' }}>
            {field.label}<input type="number" required min={field.min} max={field.max} step={field.step}
              value={values[field.key]} disabled={!input}
              onChange={event => input && setDraft({ owner: input, values: { ...values, [field.key]: event.target.value } })}
              style={{ width: 130, color: colors.text, background: colors.backgroundAlt, border: '1px solid ' + colors.border }} />
          </label>)}
        </div>
        <p>Window score thresholds must be positive. Maximum mismatches must be smaller than the minimum stem.
          Draft edits do not change the accepted result; choose Analyze genome to apply them.</p>
        <button type="submit" disabled={!sequence || loading}>Analyze genome</button>
        <button type="button" disabled={!busy} onClick={cancel}>Cancel analysis</button>
        <button type="button" disabled={!input || busy} onClick={() => setReload(value => value + 1)}>Reload genome</button>
      </form>
      {error && <OverlayErrorState message="Non-B DNA analysis unavailable" details={error} />}
      {busy && <OverlayLoadingState message={loading ? 'Loading the complete genome…' : 'Computing non-B DNA motif candidates…'}>
        <p role="status">{loading ? 'Loading the complete genome…' : 'Computing non-B DNA motif candidates…'}</p>
      </OverlayLoadingState>}
      {accepted ? <NonBDNAResults key={accepted.record.resultId} result={accepted} busy={busy} />
        : !busy && <OverlayEmptyState message={state?.cancelled ? 'Non-B DNA analysis cancelled' : 'No accepted non-B DNA analysis'}
          hint={input ? 'Choose Analyze genome or adjust the settings after a resource-limit error.' : 'Select a phage or reopen a saved experiment.'} />}
    </div>
  </Overlay>;
}
export default NonBDNAOverlay;
