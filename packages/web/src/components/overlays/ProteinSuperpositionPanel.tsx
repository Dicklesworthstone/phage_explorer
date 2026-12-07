import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { serializeAnalysisRecord } from '../../../../core/src/analysis-result';
import { parseProteinAlignmentFasta, type ProteinAlignmentInput } from '../../../../core/src/protein-reference';
import { exportProteinSuperpositionTsv, PROTEIN_SUPERPOSITION_LIMITS,
  type ProteinSuperpositionInput, type ProteinSuperpositionExperiment } from '../../../../core/src/analysis/protein-superposition';
import { ProteinEvidenceSession, readProteinEvidenceFile } from '../../workers/ProteinEvidenceSession';
import { replaySavedResearch } from '../../db/research-storage';
import { SavedResearchPanel } from './SavedResearchPanel';
import { OverlayStatCard, OverlayStatGrid } from './primitives';

function download(content: string, name: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type })), anchor = document.createElement('a');
  anchor.href = url; anchor.download = name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 0);
}
const distance = (value: number | null) => value === null ? 'unavailable' : value === 0 ? '0' : value.toPrecision(6);

export function ProteinSuperpositionResults({ experiment, verified }: {
  experiment: ProteinSuperpositionExperiment; verified: boolean;
}): React.ReactElement {
  const { result, record, options, input } = experiment;
  const [start, setStart] = useState(1), [error, setError] = useState<string | null>(null);
  useEffect(() => { setStart(1); setError(null); }, [record.resultId]);
  const first = Math.max(1, Math.min(result.coverage.columns, Number.isSafeInteger(start) ? start : 1));
  const save = (format: 'json' | 'tsv') => {
    try {
      download(format === 'json' ? serializeAnalysisRecord(record) : exportProteinSuperpositionTsv(record),
        'protein-superposition-' + record.resultId.slice(0, 12) + '.' + format, format === 'json' ? 'application/json' : 'text/tab-separated-values');
      setError(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  return <section aria-label="Protein superposition results">
    <h4>{input.name}</h4>
    <p>{verified ? 'Fresh replay verified.' : 'Fresh structure comparison.'} Mobile {result.mobile.protein.id} → reference {result.reference.protein.id}.
      {' '}This result uses its two retained coordinate sources and supplied alignment; it does not verify the genome currently displayed.</p>
    {record.fields.comparison.kind === 'demo' && <p>Teaching demonstration: at least one coordinate source or the alignment was explicitly marked as a demo.</p>}
    <OverlayStatGrid columns={4}>
      <OverlayStatCard label="Fit-anchor RMSD (Å)" value={distance(result.fitRmsdAngstrom)} />
      <OverlayStatCard label="All-matched RMSD (Å)" value={distance(result.matchedRmsdAngstrom)} />
      <OverlayStatCard label="Observed fit pairs" value={result.coverage.fitObservedPairs + ' / ' + result.coverage.fitRequestedColumns} />
      <OverlayStatCard label="Matched C-alpha pairs" value={result.coverage.matchedCoordinatePairs + ' / ' + result.coverage.columns} />
    </OverlayStatGrid>
    <p>Fit selection: {options.fitColumns === null ? 'every aligned pair with two observed C-alpha atoms' : 'explicit one-based alignment columns ' + options.fitColumns.join(', ')}.
      {' '}The same rigid transform measures every matched pair, including residues outside the fit selection.</p>
    {result.status === 'unavailable' && <div role="status"><p>The rigid fit is unavailable.</p><ul>{result.unavailableReasons.map(reason => <li key={reason}>{reason}</li>)}</ul></div>}
    <p>{result.coverage.referenceGapColumns} reference gap columns; {result.coverage.mobileGapColumns} mobile gap columns;
      {' '}{result.coverage.missingCoordinatePairs} aligned residue pairs with missing coordinates. Maximum observed displacement: {distance(result.maximumDisplacementAngstrom)} Å.</p>
    <button type="button" onClick={() => save('json')}>Export superposition experiment JSON</button>{' '}
    <button type="button" onClick={() => save('tsv')}>Export superposition residue TSV</button>
    {error && <p role="alert">{error}</p>}
    {result.transform && <details>
      <summary>Proper rigid transform: mobile → reference</summary>
      <p>Column-vector convention: reference position = rotation × mobile position + translation. Scale is fixed to 1.
        {' '}Determinant {result.transform.determinant.toPrecision(8)}; maximum orthogonality error {result.transform.orthogonalityError.toExponential(2)}.</p>
      <table><caption>Rotation coefficients and translation in Å</caption><thead><tr><th>Reference axis</th><th>Mobile x</th><th>Mobile y</th><th>Mobile z</th><th>Translation</th></tr></thead>
        <tbody>{result.transform.rotation.map((row, index) => <tr key={index}><th>{['x', 'y', 'z'][index]}</th>
          {row.map((value, column) => <td key={column}>{value.toPrecision(9)}</td>)}<td>{result.transform!.translationAngstrom[index].toPrecision(9)}</td></tr>)}</tbody></table>
    </details>}
    <h4>Aligned residue displacement</h4>
    <label>First comparison column <input aria-label="First comparison column" type="number" min={1} max={result.coverage.columns} value={first}
      onChange={event => setStart(Number(event.target.value))} /></label>
    <button type="button" disabled={first === 1} onClick={() => setStart(Math.max(1, first - 25))}>Previous comparison columns</button>
    <button type="button" disabled={first + 24 >= result.coverage.columns} onClick={() => setStart(first + 25)}>Next comparison columns</button>
    <p>Showing columns {first}–{Math.min(first + 24, result.coverage.columns)}. JSON and TSV retain every column, including gaps and missing observations.
      {' '}Protein positions, alignment columns and label-sequence IDs are one-based; author numbering and insertion codes retain their source labels.</p>
    <div style={{ overflowX: 'auto' }}><table><caption>Per-column C-alpha displacement under the single fitted transform</caption>
      <thead><tr><th>Column</th><th>Fit anchor</th><th>Reference position / AA</th><th>Reference label / author</th><th>Mobile position / AA</th><th>Mobile label / author</th><th>Displacement (Å)</th><th>Missing evidence</th></tr></thead>
      <tbody>{result.residues.slice(first - 1, first + 24).map(row => <tr key={row.column}>
        <td>{row.column}</td><td>{row.fitSelected ? 'selected' : 'no'}</td>
        {[row.reference, row.mobile].map((residue, side) => <React.Fragment key={side}>
          <td>{residue ? residue.position + ' / ' + residue.aminoAcid : 'gap'}</td>
          <td>{residue?.coordinate ? residue.coordinate.labelSeqId + ' / ' + residue.coordinate.authSeqId + residue.coordinate.insertionCode : 'unobserved'}</td>
        </React.Fragment>)}<td>{distance(row.displacementAngstrom)}</td><td>{row.missing.join(' ') || 'paired observations'}</td>
      </tr>)}</tbody></table></div>
    <details><summary>Original sources, selections and method limits</summary>
      {[['Reference', input.reference, result.reference], ['Mobile', input.mobile, result.mobile]] .map(([label, supplied, measured]) => {
        const original = supplied as ProteinSuperpositionInput['reference'], mapped = measured as typeof result.reference;
        return <div key={String(label)}><h5>{String(label)}: {original.name}</h5>
          <p>{original.source.description}{original.source.reference ? '; ' + original.source.reference : ''}.</p>
          <p>Protein {original.protein.id}; label chain {mapped.selection.labelAsymId}, author chain {mapped.selection.authAsymId}, model {mapped.selection.model};
            {' '}label position 1 → protein position {mapped.selection.proteinStart}; alternate location {mapped.selection.alternateLocation ?? 'unambiguous atoms'}.</p>
          <p>Complete coordinate input SHA-256, including source and selections: {mapped.inputSha256}</p></div>;
      })}
      <p>Alignment {input.alignment.input.name}: {input.alignment.input.source.description}; selected rows {input.alignment.referenceProteinId} and {input.alignment.mobileProteinId}.
        {' '}{input.alignment.input.source.reference ?? ''} Alignment input SHA-256: {result.alignment.inputSha256}.</p>
      <p>{record.method.id}, version {record.method.version}. <a href="https://people.csail.mit.edu/bkph/papers/Absolute_Orientation.pdf" target="_blank" rel="noreferrer">Horn (1987), unit-quaternion least-squares rotation</a>.</p>
      <ul>{result.limitations.map(text => <li key={text}>{text}</li>)}</ul><p>Complete result identity: {record.resultId}</p>
    </details>
  </section>;
}

/** An independent scope preserves comparisons across reads but invalidates their exports when inputs or fit settings change. */
export function ProteinSuperpositionPanel({ context }: { context: object }): React.ReactElement {
  const session = useMemo(() => new ProteinEvidenceSession(() => new Worker(new URL('../../workers/protein-evidence.worker.ts', import.meta.url), { type: 'module' })), []);
  const [revision, setRevision] = useState(0), scope = useMemo(() => ({ context, revision }), [context, revision]);
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot), state = snapshot.scope === scope ? snapshot : null;
  const [loaded, setLoaded] = useState<{ context: object; input: ProteinSuperpositionInput } | null>(null);
  const [reference, setReference] = useState<File | null>(null), [mobile, setMobile] = useState<File | null>(null), [alignment, setAlignment] = useState<File | null>(null);
  const [referenceRow, setReferenceRow] = useState(''), [mobileRow, setMobileRow] = useState(''), [name, setName] = useState('');
  const [description, setDescription] = useState(''), [citation, setCitation] = useState(''), [demo, setDemo] = useState(false), [fitColumns, setFitColumns] = useState('');
  const [error, setError] = useState<string | null>(null), [storageBusy, setStorageBusy] = useState(false);
  const current = loaded?.context === context ? loaded.input : null, busy = !!state?.busy || storageBusy;
  useEffect(() => { session.activate(); return session.deactivate; }, [session]);
  useEffect(() => { session.setScope(scope); }, [session, scope]);
  useEffect(() => {
    if (snapshot.scope !== scope || !snapshot.superposition) return;
    setLoaded({ context, input: snapshot.superposition });
    if (snapshot.superpositionAccepted) setFitColumns(snapshot.superpositionAccepted.options.fitColumns?.join(',') ?? '');
  }, [snapshot.scope, snapshot.superposition, snapshot.superpositionAccepted, scope, context]);
  const invalidate = (source: boolean) => { session.cancel(); setRevision(value => value + 1); setError(null); if (source) setLoaded(null); };
  const review = () => {
    if (!reference || !mobile || !alignment) return;
    const r = reference, m = mobile, msa = alignment, rId = referenceRow.trim(), mId = mobileRow.trim(), title = name.trim();
    const source: ProteinAlignmentInput['source'] = { kind: demo ? 'demo' : 'local', description: description.trim() || msa.name, reference: citation.trim() || null };
    setError(null);
    void session.run(scope, async signal => {
      const [rText, mText, aligned] = await Promise.all([readProteinEvidenceFile(r, 'coordinates'), readProteinEvidenceFile(m, 'coordinates'), readProteinEvidenceFile(msa, 'alignment')]);
      signal.throwIfAborted();
      return { kind: 'inspect-superposition', input: { format: 'phage-explorer-protein-superposition', version: 1,
        name: title || r.name + ' versus ' + m.name, reference: JSON.parse(rText.replace(/^\uFEFF/, '')), mobile: JSON.parse(mText.replace(/^\uFEFF/, '')),
        alignment: { input: parseProteinAlignmentFasta(aligned, msa.name, source), referenceProteinId: rId, mobileProteinId: mId } } };
    }, { kind: 'reference-file', name: title || r.name + ' versus ' + m.name });
  };
  const analyze = () => {
    if (!current) return;
    const value = fitColumns.trim();
    if (value && !/^[1-9]\d*(\s*,\s*[1-9]\d*)*$/.test(value)) { setError('Use comma-separated one-based alignment columns, or leave blank for all observed pairs.'); return; }
    setError(null);
    void session.run(scope, { kind: 'analyze-superposition', input: current, options: { fitColumns: value ? value.split(',').map(Number) : null } },
      { kind: 'reference-file', name: current.name });
  };
  const read = (file: File, replay: boolean) => {
    setError(null);
    void session.run(scope, async signal => {
      const content = await readProteinEvidenceFile(file, replay ? 'experiment' : 'superposition'); signal.throwIfAborted();
      return replay ? { kind: 'replay-superposition', content } : { kind: 'inspect-superposition', input: JSON.parse(content) };
    }, { kind: replay ? 'saved-experiment' : 'reference-file', name: file.name });
  };
  const saveInput = () => {
    try {
      const content = JSON.stringify(current, null, 2);
      if (new TextEncoder().encode(content).length > PROTEIN_SUPERPOSITION_LIMITS.inputBytes) throw new Error('Prepared comparison exceeds the 8 MiB input-file limit.');
      download(content, 'protein-superposition-input.json', 'application/json'); setError(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  return <section aria-label="Two-structure protein comparison">
    <h3>Compare two aligned protein structures</h3>
    <p>Fit a proper rigid rotation and translation between two independently positioned structures. Prepare and export each coordinate input using the local mmCIF workbench above,
      then supply an alignment and its two exact protein row IDs. All sources stay in this browser.</p>
    <fieldset disabled={busy}><legend>Two original structures and explicit correspondence</legend>
      <label>Reference coordinate input JSON <input aria-label="Reference coordinate input JSON" type="file" accept=".json,application/json"
        onChange={event => { invalidate(true); setReference(event.currentTarget.files?.[0] ?? null); }} /></label>
      <label>Mobile coordinate input JSON <input aria-label="Mobile coordinate input JSON" type="file" accept=".json,application/json"
        onChange={event => { invalidate(true); setMobile(event.currentTarget.files?.[0] ?? null); }} /></label>
      <label>Comparison aligned protein FASTA <input aria-label="Comparison aligned protein FASTA" type="file" accept=".fasta,.fa,.faa,.aln,.txt"
        onChange={event => { invalidate(true); setAlignment(event.currentTarget.files?.[0] ?? null); }} /></label>
      <label>Reference alignment row ID <input aria-label="Reference alignment row ID" value={referenceRow} onChange={event => { invalidate(true); setReferenceRow(event.target.value); }} /></label>
      <label>Mobile alignment row ID <input aria-label="Mobile alignment row ID" value={mobileRow} onChange={event => { invalidate(true); setMobileRow(event.target.value); }} /></label>
      <label>Comparison name <input aria-label="Comparison name" value={name} onChange={event => { invalidate(true); setName(event.target.value); }} /></label>
      <label>Comparison alignment source <input aria-label="Comparison alignment source" value={description} onChange={event => { invalidate(true); setDescription(event.target.value); }} /></label>
      <label>Comparison alignment citation <input aria-label="Comparison alignment citation" value={citation} onChange={event => { invalidate(true); setCitation(event.target.value); }} /></label>
      <label><input type="checkbox" checked={demo} onChange={event => { invalidate(true); setDemo(event.target.checked); }} /> Comparison alignment is a teaching demonstration</label>
      <button type="button" disabled={!reference || !mobile || !alignment || !referenceRow.trim() || !mobileRow.trim()} onClick={review}>Review structure comparison mappings</button>
      <label>Load prepared superposition input JSON <input aria-label="Load prepared superposition input JSON" type="file" accept=".json,application/json"
        onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) read(file, false); }} /></label>
      <label>Replay superposition experiment JSON <input aria-label="Replay superposition experiment JSON" type="file" accept=".json,application/json"
        onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) read(file, true); }} /></label>
    </fieldset>
    {current && <p role="status">Validated comparison {current.name}: mobile {current.mobile.protein.id} ({current.alignment.mobileProteinId}) → reference {current.reference.protein.id} ({current.alignment.referenceProteinId}).</p>}
    <fieldset disabled={!current || busy}><legend>Rigid-fit selection</legend>
      <label>Fit alignment columns <input aria-label="Fit alignment columns" placeholder="All observed pairs, or 1,2,3,4" value={fitColumns}
        onChange={event => { invalidate(false); setFitColumns(event.target.value); }} /></label>
      <p>Leave blank to use every pair with two observed C-alpha atoms. An explicit comma-separated selection requires every requested pair to be observed.
        {' '}At least three noncollinear pairs are required; coplanar anchors are supported. Scale is fixed to one, and reflections are prohibited.</p>
      <button type="button" onClick={analyze}>Compare supplied protein structures</button>{' '}
      <button type="button" onClick={saveInput}>Export prepared superposition input JSON</button>
    </fieldset>
    <p>Limits: 4 MiB per coordinate input, 2 MiB for the alignment, 8 MiB combined input and 10 MiB saved result. Coordinates, full supplied sequences, source attribution and all selections are retained.</p>
    {state?.busy && <button type="button" onClick={session.cancel}>Cancel protein superposition</button>}
    {state?.phase && <p aria-live="polite">{state.phase}</p>}{(error || state?.error) && <p role="alert">{error || state?.error}</p>}
    <SavedResearchPanel kind="protein-superposition" suggestedName={(state?.superpositionAccepted?.input.name ?? 'Protein structures') + ' · rigid comparison'}
      capture={state?.superpositionAccepted ? () => serializeAnalysisRecord(state.superpositionAccepted!.record) : null}
      disabled={!!state?.busy} onActivityChange={setStorageBusy} restore={(content, signal) => {
        setError(null); return replaySavedResearch(signal, { run: () => session.run(scope, { kind: 'replay-superposition', content },
          { kind: 'saved-experiment', name: 'Saved protein superposition' }), cancel: session.cancel, error: () => session.getSnapshot().error });
      }} />
    {state?.superpositionAccepted && <ProteinSuperpositionResults experiment={state.superpositionAccepted} verified={state.verified} />}
  </section>;
}
