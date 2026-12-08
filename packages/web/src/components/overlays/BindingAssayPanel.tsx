/** Supplied affinity measurements remain independent of catalog selection. */
import React, { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { BINDING_LIMITS, createBindingTemplate, parseBindingCSV, type BindingFit } from '../../../../core/src/analysis/equilibrium-binding';
import { BINDING_RECORD_LIMIT, BindingAssaySession, bindingDraftContent, bindingDraftFor, readBindingFile,
  type AcceptedBinding, type BindingDraft } from '../../workers/BindingAssaySession';
import { downloadString } from '../../utils/export';
import { AnalysisRecordDetails } from './primitives/OverlayProvenance';
import { SavedResearchPanel } from './SavedResearchPanel';
import { replaySavedResearch } from '../../db/research-storage';

const EMPTY: BindingDraft = {
  title: '', kind: 'user-supplied', source: '', reference: '', license: '',
  ligandId: '', ligandAccession: '', ligandConstruct: '', receptorId: '', receptorAccession: '', receptorConstruct: '', receptorTotalNm: '',
  temperatureC: '', pH: '', buffer: '', signalUnits: '', sigmaSource: '', description: '', equilibrium: false,
  csv: 'ligand_total_nM,signal,signal_sd\n', kdMinNm: '0.0001', kdMaxNm: '100000', gridPoints: '257', support: '3.841458820694124',
};
const numberText = (value: number | null): string => value === null ? 'Unresolved' : Number(value.toPrecision(6)).toString();
const grid: React.CSSProperties = { display: 'grid', gap: '.6rem' };
const control: React.CSSProperties = { width: '100%', minHeight: 44, boxSizing: 'border-box', padding: '.5rem',
  background: 'var(--color-background)', color: 'inherit', border: '1px solid var(--color-border)', borderRadius: 4 };

function BindingChart({ fit, kind, units }: { fit: BindingFit; kind: 'curve' | 'profile' | 'residuals'; units: string }): React.ReactElement {
  const id = useId(), rows = fit.fitted;
  const first = kind === 'profile' ? Math.log10(fit.search.kdMinNm) : rows[0].ligandTotalNm;
  const last = kind === 'profile' ? Math.log10(fit.search.kdMaxNm) : rows.at(-1)!.ligandTotalNm;
  const ceiling = kind === 'profile' ? Math.max(fit.support.deltaChiSquare * 4, 10) : 0;
  const residualMaximum = Math.max(3, ...rows.map(row => Math.abs(row.standardizedResidual)));
  let minimum = kind === 'residuals' ? -residualMaximum : kind === 'profile' ? 0
    : Math.min(...rows.map(row => Math.min(row.signal - row.sigma, row.predictedSignal)));
  let maximum = kind === 'residuals' ? residualMaximum : kind === 'profile' ? ceiling
    : Math.max(...rows.map(row => Math.max(row.signal + row.sigma, row.predictedSignal)));
  if (maximum === minimum) { minimum -= 1; maximum += 1; }
  const x = (value: number) => first === last ? 335 : 90 + 490 * (value - first) / (last - first);
  const y = (value: number) => 190 - 155 * (value - minimum) / (maximum - minimum);
  const title = kind === 'curve' ? 'Observed binding signal, supplied standard deviations and fitted signal at observed concentrations'
    : kind === 'profile' ? 'Profile likelihood across the declared log Kd range, with cutoff and explicit support boundaries'
      : 'Binding standardized residuals across total ligand concentrations';
  return <svg viewBox="0 0 620 240" role="img" aria-labelledby={id} style={{ width: '100%', maxHeight: 340 }}>
    <title id={id}>{title}</title>
    <path d="M90 30V190H580" fill="none" stroke="currentColor" />
    {[0, .5, 1].map(f => <text key={f} x={85} y={y(minimum + f * (maximum - minimum)) + 4}
      fontSize={10} textAnchor="end" fill="currentColor">{numberText(minimum + f * (maximum - minimum))}</text>)}
    {(first === last ? [.5] : [0, .5, 1]).map(f => <text key={f} x={90 + 490 * f} y={210} fontSize={10}
      textAnchor="middle" fill="currentColor">{numberText(kind === 'profile' ? 10 ** (first + (last - first) * f) : first + (last - first) * f)}</text>)}
    <text x={335} y={232} fontSize={11} textAnchor="middle" fill="currentColor">{kind === 'profile' ? 'Kd (nM), logarithmic display' : 'Total ligand (nM), linear display'}</text>
    <text x={90} y={18} fontSize={11} fill="currentColor">{kind === 'profile' ? 'Profile Δχ²; clipped above ' + numberText(ceiling)
      : kind === 'residuals' ? '(Observed − fitted) / supplied SD' : 'Signal (' + units + '), bars ±1 supplied SD'}</text>
    {kind === 'profile' ? <>
      {fit.support.intervals.map((interval, index) => <rect key={index}
        x={x(Math.log10(interval.lowerNm))} y={30} width={Math.max(0, x(Math.log10(interval.upperNm)) - x(Math.log10(interval.lowerNm)))}
        height={160} fill="var(--color-primary, currentColor)" opacity={.09} />)}
      <path d={'M90 ' + y(fit.support.deltaChiSquare) + 'H580'} stroke="currentColor" strokeDasharray="5 4" />
      <polyline points={fit.profile.map(point => x(Math.log10(point.kdNm)) + ',' + y(Math.min(ceiling, point.deltaChiSquare))).join(' ')}
        fill="none" stroke="var(--color-primary, currentColor)" strokeWidth={2} />
    </> : <>
      {kind === 'residuals' ? <path d={'M90 ' + y(0) + 'H580'} stroke="currentColor" strokeDasharray="5 4" />
        : <polyline points={rows.map(row => x(row.ligandTotalNm) + ',' + y(row.predictedSignal)).join(' ')}
          fill="none" stroke="var(--color-primary, currentColor)" strokeWidth={2} />}
      {rows.map((row, index) => <g key={index}>
        {kind === 'curve' && <path d={'M' + x(row.ligandTotalNm) + ' ' + y(row.signal - row.sigma) + 'V' + y(row.signal + row.sigma)} stroke="currentColor" opacity={.5} />}
        <circle cx={x(row.ligandTotalNm)} cy={y(kind === 'curve' ? row.signal : row.standardizedResidual)} r={3} fill="currentColor" opacity={.8}>
          <title>{row.ligandTotalNm + ' nM; signal ' + row.signal + '; SD ' + row.sigma + '; fitted ' + numberText(row.predictedSignal) + '; standardized residual ' + numberText(row.standardizedResidual)}</title>
        </circle>
      </g>)}
    </>}
  </svg>;
}

export function BindingAssayPanel(): React.ReactElement {
  const id = useId();
  const session = useMemo(() => new BindingAssaySession(() => new Worker(
    new URL('../../workers/binding-assay.worker.ts', import.meta.url), { type: 'module' })), []);
  const { busy, phase, error, accepted } = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const [draft, setDraft] = useState<BindingDraft>({ ...EMPTY });
  const [dirty, setDirty] = useState(false), [reading, setReading] = useState(false), [libraryBusy, setLibraryBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null), [page, setPage] = useState(0), [profilePage, setProfilePage] = useState(0);
  const reader = useRef<AbortController | null>(null), revision = useRef(0), exactInput = useRef<string | null>(null);
  useEffect(() => { session.activate(); return () => { revision.current++; reader.current?.abort(); session.deactivate(); }; }, [session]);
  const cancel = () => { revision.current++; reader.current?.abort(); reader.current = null; setReading(false); session.cancel(); };
  const edit = <K extends keyof BindingDraft>(key: K, value: BindingDraft[K]) => {
    cancel(); exactInput.current = null; setDraft(previous => ({ ...previous, [key]: value })); setDirty(true); setLocalError(null);
  };
  const run = async (type: 'fit' | 'replay', source: string | ((signal: AbortSignal) => Promise<string>)) => {
    cancel(); const generation = revision.current; setLocalError(null);
    if (await session.run(type, source) && revision.current === generation) {
      const result = session.getSnapshot().accepted!;
      setDraft(bindingDraftFor(result.input)); exactInput.current = result.inputText; setDirty(false); setPage(0); setProfilePage(0);
      return true;
    }
    return false;
  };
  const loadCsv = async (file: File) => {
    cancel(); const owner = new AbortController(); reader.current = owner; setReading(true); setLocalError(null);
    try {
      const csv = await readBindingFile(file, BINDING_LIMITS.bytes, owner.signal); parseBindingCSV(csv);
      if (reader.current !== owner || owner.signal.aborted) return;
      exactInput.current = null; setDraft(previous => ({ ...previous, csv })); setDirty(true);
    } catch (cause) { if (!owner.signal.aborted) setLocalError(cause instanceof Error ? cause.message : 'Could not read binding measurements.'); }
    finally { if (reader.current === owner) { reader.current = null; setReading(false); } }
  };
  const save = (text: string, filename: string, mime: string) => {
    try { downloadString(text, filename, mime); setLocalError(null); }
    catch (cause) { setLocalError(cause instanceof Error ? cause.message : 'Binding download failed.'); }
  };
  const locked = busy || reading || libraryBusy;
  const input = (key: Exclude<keyof BindingDraft, 'equilibrium' | 'kind'>, label: string, required = true, decimal = false) => <label key={key}>{label}
    <input style={control} required={required} maxLength={1024} inputMode={decimal ? 'decimal' : undefined}
      value={draft[key]} onChange={event => edit(key, event.target.value)} /></label>;
  return <section aria-labelledby={id + '-title'} style={{ ...grid, overflowWrap: 'anywhere' }}>
    <h3 id={id + '-title'}>Measured protein–receptor binding</h3>
    <p>Fit a supplied soluble 1:1 equilibrium titration using total ligand and fixed receptor concentrations.
      The exact depletion equation profiles background and a nonnegative signal amplitude at every Kd.
      The likelihood profile shows whether the measurements constrain affinity.</p>
    <p>This experiment uses the molecular constructs you supply below, independently of the selected phage or deposited structure.
      Local inputs stay in session memory unless you explicitly save an accepted experiment.
      Downloads include your measurements, identities and experimental conditions.</p>
    <SavedResearchPanel kind="binding" suggestedName={accepted?.input.title ?? 'Measured binding experiment'}
      disabled={busy || reading} onActivityChange={setLibraryBusy} capture={accepted ? () => accepted.json : null}
      restore={(content, signal) => replaySavedResearch(signal, { run: () => run('replay', content), cancel,
        error: () => session.getSnapshot().error })} />
    <div style={grid}>
      <label>Load binding CSV/TSV for review (up to 1 MB)<input type="file" style={control} disabled={locked}
        accept=".csv,.tsv,text/csv,text/tab-separated-values" onChange={event => {
          const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void loadCsv(file);
        }} /></label>
      <label>Fit complete binding input JSON (up to 1 MB)<input type="file" style={control} disabled={locked}
        accept=".json,application/json" onChange={event => {
          const file = event.currentTarget.files?.[0]; event.currentTarget.value = '';
          if (file) void run('fit', signal => readBindingFile(file, BINDING_LIMITS.bytes, signal));
        }} /></label>
      <label>Restore and verify binding evidence JSON (up to 10 MiB)<input type="file" style={control} disabled={locked}
        accept=".json,application/json" onChange={event => {
          const file = event.currentTarget.files?.[0]; event.currentTarget.value = '';
          if (file) void run('replay', signal => readBindingFile(file, BINDING_RECORD_LIMIT, signal));
        }} /></label>
    </div>
    <button type="button" disabled={locked} onClick={() => {
      cancel(); exactInput.current = null; setDraft(bindingDraftFor(createBindingTemplate())); setDirty(true); setLocalError(null);
    }}>Load synthetic binding example</button>
    <form onSubmit={event => {
      event.preventDefault(); setLocalError(null);
      try { void run('fit', exactInput.current ?? bindingDraftContent(draft)); }
      catch (cause) { setLocalError(cause instanceof Error ? cause.message : 'Invalid binding draft.'); }
    }}><fieldset disabled={locked} style={grid}><legend>Binding measurements and fixed assay conditions</legend>
      {input('title', 'Binding experiment title')}
      <label>Binding data provenance<select style={control} value={draft.kind} onChange={event => edit('kind', event.target.value as BindingDraft['kind'])}>
        <option value="user-supplied">User supplied — source not independently verified</option>
        <option value="synthetic">Synthetic — not empirical affinity evidence</option>
      </select></label>
      {input('source', 'Measurement source and attribution')}
      <div style={{ ...grid, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
        {input('reference', 'Source reference (optional)', false)}{input('license', 'Source license or permission')}
        {input('ligandId', 'Ligand identity')}{input('ligandAccession', 'Ligand accession (optional)', false)}
        {input('ligandConstruct', 'Exact ligand construct and preparation')}
        {input('receptorId', 'Receptor identity')}{input('receptorAccession', 'Receptor accession (optional)', false)}
        {input('receptorConstruct', 'Exact receptor construct and preparation')}
        {input('receptorTotalNm', 'Fixed active total receptor (nM)', true, true)}
        {input('temperatureC', 'Assay temperature (°C)', true, true)}{input('pH', 'Assay pH (optional)', false, true)}
        {input('buffer', 'Buffer and composition')}{input('signalUnits', 'Measured signal units')}
      </div>
      {input('sigmaSource', 'Source and meaning of the supplied signal standard deviations')}
      {input('description', 'Assay context and equilibration procedure')}
      <label>Raw binding measurements<textarea rows={9} style={{ ...control, fontFamily: 'monospace' }} spellCheck={false}
        maxLength={BINDING_LIMITS.bytes} value={draft.csv} onChange={event => edit('csv', event.target.value)} aria-describedby={id + '-format'} /></label>
      <p id={id + '-format'}>Columns: ligand_total_nM,signal,signal_sd. Supply total ligand in nM, including zero-ligand controls where available,
        and a positive known Gaussian standard deviation for each independent measurement. Keep replicate rows. Maximum 512 measurements.
        Receptor total is constant throughout the curve. Decreasing signals, multivalent avidity and kinetic traces require different models.</p>
      <label><input type="checkbox" checked={draft.equilibrium} onChange={event => edit('equilibrium', event.target.checked)} />{' '}
        I declare equilibrium soluble 1:1 binding, fixed active receptor concentration, and an increasing signal proportional to receptor occupancy.</label>
      <div style={{ ...grid, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
        {input('kdMinNm', 'Lower Kd search bound (nM)', true, true)}{input('kdMaxNm', 'Upper Kd search bound (nM)', true, true)}
        {input('gridPoints', 'Log-Kd grid points (65–1025)', true, true)}{input('support', 'Likelihood support Δχ² cutoff', true, true)}
      </div>
      <p>The cutoff defines likelihood support, not a confidence percentage. If support reaches a search bound, expand the range and review sensitivity.
        A tight-binding depletion curve may not resolve Kd even with the exact quadratic equation.</p>
      <button type="submit">Fit supplied binding curve</button>
    </fieldset></form>
    <button type="button" disabled={!busy && !reading} onClick={cancel}>Cancel binding work</button>
    <p role="status" aria-live="polite" data-testid="binding-status">{reading ? 'Reading binding measurements…' : phase}</p>
    {(localError || error) && <p role="alert">{localError ?? error}</p>}
    {accepted && <BindingAssayResults accepted={accepted} dirty={dirty} locked={locked} page={page} onPage={setPage}
      profilePage={profilePage} onProfilePage={setProfilePage} save={save} />}
  </section>;
}

export function BindingAssayResults({ accepted, dirty = false, locked = false, page = 0, onPage,
  profilePage = 0, onProfilePage, save }: {
  accepted: AcceptedBinding; dirty?: boolean; locked?: boolean; page?: number; onPage?: (value: number) => void;
  profilePage?: number; onProfilePage?: (value: number) => void;
  save: (text: string, filename: string, mime: string) => void;
}): React.ReactElement {
  const fit = accepted.record.fields.fit.value as unknown as BindingFit, source = accepted.input;
  return <section aria-label="Accepted binding experiment" data-testid="binding-result" data-result-id={accepted.record.resultId} style={grid}>
    <h4>{source.title}</h4>
    <p><strong>{source.provenance.kind === 'synthetic' ? 'SYNTHETIC — NOT EMPIRICAL AFFINITY EVIDENCE' : 'USER-SUPPLIED — SOURCE NOT INDEPENDENTLY VERIFIED'}</strong></p>
    <p>{source.provenance.source}</p>
    <p>Ligand: {source.ligand.id} ({source.ligand.accession ?? 'accession unsupplied'}); {source.ligand.construct}.</p>
    <p>Receptor: {source.receptor.id} ({source.receptor.accession ?? 'accession unsupplied'}); {source.receptor.construct}.
      Fixed active total: {numberText(source.receptorTotalNm)} nM.</p>
    <p>Assay: {source.conditions.temperatureC} °C; pH {source.conditions.pH ?? 'unsupplied'}; {source.conditions.buffer}.
      {source.conditions.description} Supplied SDs: {source.conditions.sigmaSource}</p>
    <p>{accepted.verifiedReplay ? 'Saved numerical evidence verified by fresh replay.' : 'Fresh numerical fit from the supplied input.'}</p>
    {dirty && <p role="status">Draft edits are not applied. Results, saved evidence and exports still use the accepted experiment above.</p>}
    <p data-testid="binding-fit-status"><strong>Conditional Kd: {numberText(fit.kdNm)}{fit.kdNm === null ? '' : ' nM'}.</strong> Status: {fit.status}. {fit.reason}</p>
    <p>{fit.observations} measurements at {fit.distinctLigandConcentrations} distinct ligand totals.
      Local Jacobian rank: {fit.identifiability.jacobianRank}/3; profiled log-Kd information: {numberText(fit.identifiability.profileLogKdInformation)}.</p>
    <BindingChart fit={fit} kind="curve" units={source.conditions.signalUnits} />
    <p>The line joins fitted values at observed total concentrations. Bars show the supplied signal SDs; they are not confidence intervals for Kd.</p>
    <h5>Profile likelihood and support</h5>
    <BindingChart fit={fit} kind="profile" units={source.conditions.signalUnits} />
    <p>Shading shows each discovered support component; the dashed line is Δχ² = {numberText(fit.support.deltaChiSquare)}.
      Large profile values are clipped only in the chart. The table and exports retain the complete numerical profile.</p>
    <div style={{ overflowX: 'auto' }}><table aria-label="Binding Kd likelihood support" data-testid="binding-support"><thead><tr>
      <th>Lower Kd (nM)</th><th>Lower endpoint</th><th>Upper Kd (nM)</th><th>Upper endpoint</th>
    </tr></thead><tbody>{fit.support.intervals.map((interval, index) => <tr key={index}>
      <td>{numberText(interval.lowerNm)}</td><td>{interval.lowerStatus}</td><td>{numberText(interval.upperNm)}</td><td>{interval.upperStatus}</td>
    </tr>)}</tbody></table></div>
    <p>A search-boundary endpoint is a computational limit and leaves values beyond that bound unresolved.
      These conditional likelihood-support ranges are not calibrated confidence intervals. {fit.support.interpretation}</p>
    <details><summary>Bounded optimum, fitted measurements and residuals</summary>
      <p>The best fit found within the declared bounds has Kd {numberText(fit.bestWithinBounds.kdNm)} nM,
        background {numberText(fit.bestWithinBounds.background)} and amplitude {numberText(fit.bestWithinBounds.amplitude)} {source.conditions.signalUnits}.
        This bounded optimum is diagnostic when Kd is unresolved above.</p>
      <p>χ²: {numberText(fit.bestWithinBounds.chiSquare)}; nominal residual degrees of freedom: {fit.residualDegreesOfFreedom};
        reduced χ²: {numberText(fit.reducedChiSquare)}. Residuals are diagnostics, not a calibrated model adequacy test.</p>
      <BindingChart fit={fit} kind="residuals" units={source.conditions.signalUnits} />
      <p>Measurements {page * 50 + 1}–{Math.min((page + 1) * 50, fit.fitted.length)} of {fit.fitted.length}; every row is exported.</p>
      <div style={{ overflowX: 'auto' }}><table aria-label="Binding measurements and residuals"><thead><tr>
        <th>Total ligand (nM)</th><th>Signal</th><th>Known SD</th><th>Complex (nM)</th><th>Occupancy</th><th>Fitted signal</th><th>Standardized residual</th>
      </tr></thead><tbody>{fit.fitted.slice(page * 50, (page + 1) * 50).map((row, index) => <tr key={index} data-testid="binding-observation">
        {[row.ligandTotalNm, row.signal, row.sigma, row.complexNm, row.receptorOccupancy, row.predictedSignal, row.standardizedResidual]
          .map((value, column) => <td key={column}>{numberText(value)}</td>)}
      </tr>)}</tbody></table></div>
      <button type="button" disabled={page === 0} onClick={() => onPage?.(page - 1)}>Previous binding measurements</button>{' '}
      <button type="button" disabled={(page + 1) * 50 >= fit.fitted.length} onClick={() => onPage?.(page + 1)}>Next binding measurements</button>
    </details>
    <details><summary>Complete profile values and numerical search</summary>
      <p>Search {numberText(fit.search.kdMinNm)}–{numberText(fit.search.kdMaxNm)} nM; {fit.search.gridPoints} initial log-grid points;
        spacing {numberText(fit.search.log10GridStep)} log10 units; {fit.search.evaluations} evaluations including local minima and support crossings.
        Every sampled local minimum is refined. Features narrower than the finite scan can still be missed.</p>
      <p>Profile rows {profilePage * 50 + 1}–{Math.min((profilePage + 1) * 50, fit.profile.length)} of {fit.profile.length}.</p>
      <div style={{ overflowX: 'auto' }}><table aria-label="Binding numerical likelihood profile"><thead><tr>
        <th>Kd (nM)</th><th>χ²</th><th>Δχ²</th><th>Profiled background</th><th>Profiled amplitude</th>
      </tr></thead><tbody>{fit.profile.slice(profilePage * 50, (profilePage + 1) * 50).map((point, index) => <tr key={index}>
        {[point.kdNm, point.chiSquare, point.deltaChiSquare, point.background, point.amplitude].map((value, column) => <td key={column}>{numberText(value)}</td>)}
      </tr>)}</tbody></table></div>
      <button type="button" disabled={profilePage === 0} onClick={() => onProfilePage?.(profilePage - 1)}>Previous profile values</button>{' '}
      <button type="button" disabled={(profilePage + 1) * 50 >= fit.profile.length} onClick={() => onProfilePage?.(profilePage + 1)}>Next profile values</button>
    </details>
    <ul>{fit.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
    <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap' }}>
      <button type="button" disabled={locked} onClick={() => save(accepted.inputText, 'binding-input.json', 'application/json')}>Export accepted binding input JSON</button>
      <button type="button" disabled={locked} onClick={() => save(accepted.json, 'binding-evidence.json', 'application/json')}>Export binding evidence JSON</button>
      <button type="button" disabled={locked} onClick={() => save(accepted.tsv, 'binding-measurements-profile.tsv', 'text/tab-separated-values')}>Export all binding measurements and profile TSV</button>
    </div>
    <AnalysisRecordDetails record={accepted.record} />
  </section>;
}
