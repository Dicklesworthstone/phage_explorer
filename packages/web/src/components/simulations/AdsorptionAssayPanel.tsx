/** Raw free-phage plate counts and independent host-density controls. */
import React, { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ADSORPTION_LIMITS, ADSORPTION_METHOD, createAdsorptionTemplate, parseAdsorptionCSV, parseAdsorptionInput,
  type AdsorptionInput, type AdsorptionFit } from '../../../../core/src/analysis/adsorption-assay';
import { ADSORPTION_RECORD_LIMIT, AdsorptionAssaySession, readAdsorptionFile,
  type AcceptedAdsorption } from '../../workers/AdsorptionAssaySession';
import { downloadString } from '../../utils/export';
import { AnalysisRecordDetails } from '../overlays/primitives/OverlayProvenance';
import { SavedResearchPanel } from '../overlays/SavedResearchPanel';
import { replaySavedResearch } from '../../db/research-storage';

export interface AdsorptionDraft {
  title: string; kind: 'user-supplied' | 'synthetic'; source: string; reference: string; license: string;
  phageId: string; accession: string; batchId: string; hostId: string; assayHost: string;
  temperatureC: string; pH: string; buffer: string; separationMethod: string; densityMethod: string; description: string;
  constantHostDensity: boolean; preReplication: boolean; independentPlates: boolean; supportDeviance: string;
  runs: Array<{ id: string; hostCellsPerMl: string; csv: string }>;
}
const CSV_HEADER = 'time_min,plaque_count,dilution_fraction,volume_ml\n';
const EMPTY: AdsorptionDraft = {
  title: '', kind: 'user-supplied', source: '', reference: '', license: '', phageId: '', accession: '', batchId: '',
  hostId: '', assayHost: '', temperatureC: '', pH: '', buffer: '', separationMethod: '', densityMethod: '', description: '',
  constantHostDensity: false, preReplication: false, independentPlates: false, supportDeviance: '3.841458820694124',
  runs: [{ id: 'host-free-control', hostCellsPerMl: '0', csv: CSV_HEADER }, { id: 'host-exposure', hostCellsPerMl: '', csv: CSV_HEADER }],
};
const grid: React.CSSProperties = { display: 'grid', gap: '.65rem' };
const columns: React.CSSProperties = { ...grid, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' };
const control: React.CSSProperties = { width: '100%', minHeight: 44, boxSizing: 'border-box', padding: '.5rem',
  background: 'var(--color-background)', color: 'inherit', border: '1px solid var(--color-border)', borderRadius: 4 };
const numberText = (value: number | null): string => value === null ? 'Unresolved' : Number(value.toPrecision(6)).toString();

export function adsorptionDraftFor(input: AdsorptionInput): AdsorptionDraft {
  return { title: input.title, ...input.provenance, reference: input.provenance.reference ?? '',
    ...input.preparation, accession: input.preparation.accession ?? '', ...input.conditions,
    temperatureC: String(input.conditions.temperatureC), pH: input.conditions.pH === null ? '' : String(input.conditions.pH),
    constantHostDensity: input.constantHostDensityDeclared, preReplication: input.preReplicationDeclared,
    independentPlates: input.independentPlatesDeclared, supportDeviance: String(input.options.supportDeviance),
    runs: input.runs.map(run => ({ ...run, hostCellsPerMl: String(run.hostCellsPerMl) })) };
}

export function adsorptionDraftContent(draft: AdsorptionDraft): string {
  if (!draft.constantHostDensity || !draft.preReplication || !draft.independentPlates) {
    throw new Error('Declare independently measured constant host density, sampling before progeny release, and independent plate counts.');
  }
  const numeric = (raw: string, label: string): number => {
    if (!raw.trim() || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw.trim()) || !Number.isFinite(Number(raw))) {
      throw new Error('Provide an explicit finite ' + label + '.');
    }
    return Number(raw);
  };
  const input: AdsorptionInput = {
    format: 'phage-explorer-adsorption-input', version: 1, measurement: 'separated-free-phage-plaque-counts',
    constantHostDensityDeclared: true, preReplicationDeclared: true, independentPlatesDeclared: true,
    title: draft.title, provenance: { kind: draft.kind, source: draft.source, reference: draft.reference.trim() || null, license: draft.license },
    preparation: { phageId: draft.phageId, accession: draft.accession.trim() || null, batchId: draft.batchId },
    conditions: { hostId: draft.hostId, assayHost: draft.assayHost, temperatureC: numeric(draft.temperatureC, 'temperature in °C'),
      pH: draft.pH.trim() ? numeric(draft.pH, 'pH') : null, buffer: draft.buffer, separationMethod: draft.separationMethod,
      densityMethod: draft.densityMethod, description: draft.description },
    runs: draft.runs.map(run => ({ ...run, hostCellsPerMl: numeric(run.hostCellsPerMl, 'host density in cells/mL') })),
    options: { supportDeviance: numeric(draft.supportDeviance, 'profile deviance cutoff') },
  };
  const content = JSON.stringify(input, null, 2); parseAdsorptionInput(content); return content;
}

export function AdsorptionAssayPanel(): React.ReactElement {
  const id = useId();
  const session = useMemo(() => new AdsorptionAssaySession(() => new Worker(
    new URL('../../workers/adsorption-assay.worker.ts', import.meta.url), { type: 'module' })), []);
  const { busy, phase, error, accepted } = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const [draft, setDraft] = useState<AdsorptionDraft>(() => structuredClone(EMPTY));
  const [dirty, setDirty] = useState(false), [reading, setReading] = useState(false), [libraryBusy, setLibraryBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null), [page, setPage] = useState(0);
  const reader = useRef<AbortController | null>(null), revision = useRef(0), exactInput = useRef<string | null>(null);
  useEffect(() => { session.activate(); return () => { revision.current++; reader.current?.abort(); session.deactivate(); }; }, [session]);
  const cancel = () => { revision.current++; reader.current?.abort(); reader.current = null; setReading(false); session.cancel(); };
  const edit = <K extends keyof AdsorptionDraft>(key: K, value: AdsorptionDraft[K]) => {
    cancel(); exactInput.current = null; setDraft(previous => ({ ...previous, [key]: value })); setDirty(true); setLocalError(null);
  };
  const editRun = (index: number, key: keyof AdsorptionDraft['runs'][number], value: string) =>
    edit('runs', draft.runs.map((run, i) => i === index ? { ...run, [key]: value } : run));
  const run = async (type: 'fit' | 'replay', source: string | ((signal: AbortSignal) => Promise<string>)) => {
    cancel(); const generation = revision.current; setLocalError(null);
    if (await session.run(type, source) && revision.current === generation) {
      const result = session.getSnapshot().accepted!;
      setDraft(adsorptionDraftFor(result.input)); exactInput.current = result.inputText; setDirty(false); setPage(0); return true;
    }
    return false;
  };
  const loadCsv = async (file: File, index: number) => {
    cancel(); const owner = new AbortController(); reader.current = owner; setReading(true); setLocalError(null);
    try {
      const csv = await readAdsorptionFile(file, ADSORPTION_LIMITS.bytes, owner.signal); parseAdsorptionCSV(csv);
      if (reader.current !== owner || owner.signal.aborted) return;
      exactInput.current = null;
      setDraft(previous => ({ ...previous, runs: previous.runs.map((item, i) => i === index ? { ...item, csv } : item) })); setDirty(true);
    } catch (cause) { if (!owner.signal.aborted) setLocalError(cause instanceof Error ? cause.message : 'Could not read adsorption counts.'); }
    finally { if (reader.current === owner) { reader.current = null; setReading(false); } }
  };
  const save = (content: string, filename: string, mime: string) => {
    try { downloadString(content, filename, mime); setLocalError(null); }
    catch (cause) { setLocalError(cause instanceof Error ? cause.message : 'Adsorption download failed.'); }
  };
  const locked = busy || reading || libraryBusy;
  type TextKey = Exclude<keyof AdsorptionDraft, 'kind' | 'runs' | 'constantHostDensity' | 'preReplication' | 'independentPlates'>;
  const input = (key: TextKey, label: string, required = true, decimal = false) => <label key={key}>{label}
    <input style={control} required={required} maxLength={1024} inputMode={decimal ? 'decimal' : undefined}
      value={draft[key]} onChange={event => edit(key, event.target.value)} /></label>;
  return <section aria-labelledby={id + '-title'} style={{ ...grid, overflowWrap: 'anywhere' }}>
    <h3 id={id + '-title'}>Controlled phage adsorption</h3>
    <p>Estimate host-dependent adsorption separately from background loss of infectious phage.
      Supply raw plaque counts for separated free phage at measured times, with at least one host-free control
      and one exposure at a known, constant host density. Each run has its own fitted starting concentration.</p>
    <p>Plate dilution and volume enter the Poisson count likelihood directly. Samples must precede progeny release.
      The supplied phage preparation, hosts and conditions define this experiment independently of the selected catalog genome.</p>
    <SavedResearchPanel kind="adsorption" suggestedName={accepted?.input.title ?? 'Controlled adsorption experiment'}
      disabled={busy || reading} onActivityChange={setLibraryBusy} capture={accepted ? () => accepted.json : null}
      restore={(content, signal) => replaySavedResearch(signal, { run: () => run('replay', content), cancel,
        error: () => session.getSnapshot().error })} />
    <div style={columns}>
      <label>Fit complete adsorption input JSON<input type="file" style={control} disabled={locked}
        accept=".json,application/json" onChange={event => {
          const file = event.currentTarget.files?.[0]; event.currentTarget.value = '';
          if (file) void run('fit', signal => readAdsorptionFile(file, ADSORPTION_LIMITS.bytes, signal));
        }} /></label>
      <label>Restore and verify adsorption evidence JSON<input type="file" style={control} disabled={locked}
        accept=".json,application/json" onChange={event => {
          const file = event.currentTarget.files?.[0]; event.currentTarget.value = '';
          if (file) void run('replay', signal => readAdsorptionFile(file, ADSORPTION_RECORD_LIMIT, signal));
        }} /></label>
    </div>
    <button type="button" disabled={locked} onClick={() => {
      cancel(); exactInput.current = null; setDraft(adsorptionDraftFor(createAdsorptionTemplate())); setDirty(true); setLocalError(null);
    }}>Load synthetic adsorption example</button>
    <form noValidate onSubmit={event => {
      event.preventDefault(); setLocalError(null);
      try { void run('fit', exactInput.current ?? adsorptionDraftContent(draft)); }
      catch (cause) { setLocalError(cause instanceof Error ? cause.message : 'Invalid adsorption draft.'); }
    }}><fieldset disabled={locked} style={grid}><legend>Count measurements and experimental conditions</legend>
      {input('title', 'Adsorption experiment title')}
      <label>Adsorption data provenance<select style={control} value={draft.kind} onChange={event => edit('kind', event.target.value as AdsorptionDraft['kind'])}>
        <option value="user-supplied">User supplied — source not independently verified</option>
        <option value="synthetic">Synthetic — not empirical adsorption evidence</option>
      </select></label>
      {input('source', 'Measurement source and attribution')}
      <details><summary>Phage preparation, hosts, source and assay conditions</summary><div style={columns}>
        {input('reference', 'Source reference (optional)', false)}{input('license', 'Source license or permission')}
        {input('phageId', 'Phage preparation identity')}{input('accession', 'Phage accession (optional)', false)}
        {input('batchId', 'Phage preparation batch')}{input('hostId', 'Adsorption host identity')}{input('assayHost', 'Plaque assay host')}
        {input('temperatureC', 'Assay temperature (°C)', true, true)}{input('pH', 'Assay pH (optional)', false, true)}
        {input('buffer', 'Buffer and composition')}{input('separationMethod', 'Free-phage separation method')}
        {input('densityMethod', 'Independent host-density measurement method')}{input('description', 'Assay context and sampling procedure')}
      </div></details>
      <p>Keep independent plate replicates as separate rows, including zero counts. Required columns:
        {' '}<code>time_min,plaque_count,dilution_fraction,volume_ml</code>.
        Enter the dilution as a fraction (for example, 0.000001) and the plated volume in mL.
        Set host-free controls to 0 cells/mL. Each run must have its own unique identity.</p>
      {draft.runs.map((item, index) => <fieldset key={index} style={grid}><legend>Adsorption run {index + 1}</legend>
        <div style={columns}>
          <label>Run {index + 1} identity<input style={control} required maxLength={1024} value={item.id}
            onChange={event => editRun(index, 'id', event.target.value)} /></label>
          <label>Run {index + 1} host density (cells/mL)<input style={control} required inputMode="decimal" value={item.hostCellsPerMl}
            onChange={event => editRun(index, 'hostCellsPerMl', event.target.value)} /></label>
        </div>
        <label>Run {index + 1} raw plate counts<textarea style={{ ...control, fontFamily: 'monospace' }} rows={6}
          spellCheck={false} maxLength={ADSORPTION_LIMITS.bytes} value={item.csv} onChange={event => editRun(index, 'csv', event.target.value)} /></label>
        <label>Load run {index + 1} plate CSV/TSV<input type="file" style={control}
          accept=".csv,.tsv,text/csv,text/tab-separated-values" onChange={event => {
            const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void loadCsv(file, index);
          }} /></label>
        <button type="button" disabled={draft.runs.length <= 2} onClick={() => edit('runs', draft.runs.filter((_, i) => i !== index))}>
          Remove run {index + 1}</button>
      </fieldset>)}
      <button type="button" disabled={draft.runs.length >= 16} onClick={() => edit('runs', [...draft.runs,
        { id: '', hostCellsPerMl: '', csv: CSV_HEADER }])}>Add adsorption run</button>
      {input('supportDeviance', 'Profile likelihood deviance cutoff', true, true)}
      <label><input type="checkbox" checked={draft.constantHostDensity} onChange={event => edit('constantHostDensity', event.target.checked)} />{' '}
        Host densities were independently measured and remained constant during the sampled interval.</label>
      <label><input type="checkbox" checked={draft.preReplication} onChange={event => edit('preReplication', event.target.checked)} />{' '}
        Counts measure separated free extracellular infectious phage before progeny release.</label>
      <label><input type="checkbox" checked={draft.independentPlates} onChange={event => edit('independentPlates', event.target.checked)} />{' '}
        Plate counts are independent Poisson observations; dilution fractions and plated volumes are known.</label>
      <button type="submit">Fit controlled adsorption</button>
    </fieldset></form>
    <button type="button" disabled={!busy && !reading} onClick={cancel}>Cancel adsorption work</button>
    <p role="status" aria-live="polite">{reading ? 'Reading local plate counts…' : phase}</p>
    {(localError || error) && <p role="alert">{localError ?? error}</p>}
    {accepted && accepted.record.method.version !== ADSORPTION_METHOD.version && <button type="button" disabled={locked}
      onClick={() => void run('fit', accepted.inputText)}>Refit accepted adsorption input using current method</button>}
    {accepted && <AdsorptionAssayResults accepted={accepted} dirty={dirty} page={page} setPage={setPage} save={save} />}
  </section>;
}

function AdsorptionRunChart({ fit, runId, residuals = false }: { fit: AdsorptionFit; runId: string; residuals?: boolean }): React.ReactElement {
  const id = useId(), rows = fit.fitted.filter(row => row.runId === runId);
  const first = Math.min(...rows.map(row => row.timeMin)), last = Math.max(...rows.map(row => row.timeMin));
  const maximum = residuals ? Math.max(3, ...rows.map(row => Math.abs(row.devianceResidual ?? 0)))
    : Math.max(1, ...rows.flatMap(row => [row.count / (row.dilution * row.volumeMl), row.predictedPFUPerMl ?? 0]));
  const minimum = residuals ? -maximum : 0;
  const x = (value: number) => first === last ? 340 : 100 + 480 * (value - first) / (last - first);
  const y = (value: number) => 190 - 155 * (value - minimum) / (maximum - minimum);
  const modeled = rows.filter(row => row.predictedPFUPerMl !== null);
  return <svg viewBox="0 0 620 240" role="img" aria-labelledby={id} style={{ width: '100%', maxHeight: 320 }}>
    <title id={id}>{runId + ': ' + (residuals ? 'Signed Poisson deviance residuals at observed times' : 'Observed free-phage counts divided by plate exposure, and fitted free-phage concentration at observed times')}</title>
    <path d="M100 30V190H580" fill="none" stroke="currentColor" />
    {[0, .5, 1].map(f => <text key={f} x={95} y={y(minimum + f * (maximum - minimum)) + 4}
      fontSize={10} textAnchor="end" fill="currentColor">{numberText(minimum + f * (maximum - minimum))}</text>)}
    {(first === last ? [.5] : [0, .5, 1]).map(f => <text key={f} x={100 + 480 * f} y={210} fontSize={10}
      textAnchor="middle" fill="currentColor">{numberText(first + (last - first) * f)}</text>)}
    <text x={340} y={232} fontSize={11} textAnchor="middle" fill="currentColor">Sampling time (min)</text>
    <text x={100} y={18} fontSize={11} fill="currentColor">{residuals ? 'Signed Poisson deviance residual' : 'Separated free phage (PFU/mL), linear display'}</text>
    {residuals ? <path d={'M100 ' + y(0) + 'H580'} stroke="currentColor" strokeDasharray="5 4" />
      : modeled.length > 0 && <polyline points={modeled.map(row => x(row.timeMin) + ',' + y(row.predictedPFUPerMl!)).join(' ')}
        fill="none" stroke="var(--color-primary, currentColor)" strokeWidth={2} />}
    {rows.map((row, index) => residuals && row.devianceResidual === null ? null : <circle key={index}
      cx={x(row.timeMin)} cy={y(residuals ? row.devianceResidual! : row.count / (row.dilution * row.volumeMl))} r={3}
      fill="currentColor" opacity={.8}><title>{row.timeMin + ' min; ' + row.count + ' plaques; dilution ' + row.dilution + '; volume ' + row.volumeMl
        + ' mL; expected plaques ' + numberText(row.expectedCount) + '; fitted PFU/mL ' + numberText(row.predictedPFUPerMl)
        + '; residual ' + numberText(row.devianceResidual)}</title></circle>)}
  </svg>;
}

export function AdsorptionAssayResults({ accepted, dirty = false, page = 0, setPage, save }: {
  accepted: AcceptedAdsorption; dirty?: boolean; page?: number; setPage?: (value: number) => void;
  save: (content: string, filename: string, mime: string) => void;
}): React.ReactElement {
  const fit = accepted.record.fields.fit.value as unknown as AdsorptionFit, source = accepted.input;
  const [selectedRun, setSelectedRun] = useState(''), [profilePage, setProfilePage] = useState(0);
  const runId = fit.runs.some(run => run.id === selectedRun) ? selectedRun : fit.runs[0].id;
  const shownProfilePage = Math.min(profilePage, Math.max(0, Math.ceil(fit.profile.length / 50) - 1));
  const bounds = [
    { name: 'Adsorption k', unit: 'mL/(cell·min)', support: fit.support.adsorptionRate },
    { name: 'Background loss d', unit: 'min⁻¹', support: fit.support.backgroundLoss },
  ];
  return <section aria-label="Accepted adsorption experiment" data-testid="adsorption-result" data-result-id={accepted.record.resultId} style={grid}>
    <h4>{source.title}</h4>
    <p><strong>{source.provenance.kind === 'synthetic' ? 'SYNTHETIC — NOT EMPIRICAL ADSORPTION EVIDENCE' : 'USER-SUPPLIED — SOURCE NOT INDEPENDENTLY VERIFIED'}</strong></p>
    <p>{source.provenance.source} Source reference: {source.provenance.reference ?? 'unsupplied'}. License or permission: {source.provenance.license}.</p>
    <p>Phage: {source.preparation.phageId}; accession {source.preparation.accession ?? 'unsupplied'}; batch {source.preparation.batchId}.
      Adsorption host: {source.conditions.hostId}. Plaque assay host: {source.conditions.assayHost}.</p>
    <p>Conditions: {source.conditions.temperatureC} °C; pH {source.conditions.pH ?? 'unsupplied'}; {source.conditions.buffer}.
      Separation: {source.conditions.separationMethod}. Host-density measurement: {source.conditions.densityMethod}.
      {source.conditions.description}</p>
    <p>{accepted.verifiedReplay ? 'Saved numerical evidence verified by fresh replay.' : 'Fresh count-likelihood fit from the supplied input.'}</p>
    {accepted.record.method.version !== ADSORPTION_METHOD.version && <p role="status">Legacy method version {accepted.record.method.version}.
      Its convergence rule can stop too early for unevenly spaced sampling times. Refitting the retained input with the current method
      creates a separate corrected result; this saved evidence keeps its original method and numerical identity.</p>}
    {dirty && <p role="status">Draft edits are not applied. Results, saved evidence and exports still use the accepted experiment above.</p>}
    <p data-testid="adsorption-fit-status"><strong>Conditional adsorption k: {numberText(fit.adsorptionRateMlPerCellMin)} mL/(cell·min).</strong>{' '}
      <strong>Background loss d: {numberText(fit.backgroundLossPerMin)} min⁻¹.</strong> Status: {fit.status}. {fit.reason}</p>
    <p>{fit.observations} independent plates; {fit.totalPlaques} total plaques; {fit.identifiability.informativeRuns} informative runs.
      Rate-design rank: {fit.identifiability.rank}/2. Poisson deviance: {numberText(fit.deviance)}.
      Nominal residual degrees of freedom: {numberText(fit.residualDegreesOfFreedom)}.</p>
    <h5>Conditional profile likelihood support</h5>
    <p>Declared deviance increase: {numberText(fit.support.deviance)}. {fit.support.interpretation}</p>
    <div style={{ overflowX: 'auto' }}><table aria-label="Adsorption and background loss likelihood support" data-testid="adsorption-support"><thead><tr>
      <th>Parameter</th><th>Units</th><th>Lower</th><th>Lower endpoint</th><th>Upper</th><th>Upper endpoint</th>
    </tr></thead><tbody>{bounds.map(row => <tr key={row.name}><th scope="row">{row.name}</th><td>{row.unit}</td>
      <td>{numberText(row.support.lower)}</td><td>{row.support.lowerStatus}</td><td>{numberText(row.support.upper)}</td><td>{row.support.upperStatus}</td>
    </tr>)}</tbody></table></div>
    <p>A zero boundary is the physical nonnegative-rate boundary. A numerical limit leaves support unresolved beyond the computational range.
      These ranges are not calibrated confidence intervals. The fixed-density model does not propagate host-density or dilution uncertainty.</p>
    <h5>Control and host-exposure runs</h5>
    <div style={{ overflowX: 'auto' }}><table aria-label="Adsorption run concentrations and effective losses"><thead><tr>
      <th>Run</th><th>Host cells/mL</th><th>Reference time (min)</th><th>Free phage at reference (PFU/mL)</th><th>Effective loss (min⁻¹)</th><th>Rate informative</th>
    </tr></thead><tbody>{fit.runs.map(row => <tr key={row.id}><th scope="row">{row.id}</th><td>{numberText(row.hostCellsPerMl)}</td>
      <td>{numberText(row.referenceTimeMin)}</td><td>{numberText(row.referencePFUPerMl)}</td><td>{numberText(row.effectiveLossPerMin)}</td>
      <td>{row.informative ? 'Yes' : 'No'}</td></tr>)}</tbody></table></div>
    <p>Each concentration is profiled at that run’s earliest measured time. Effective loss is d + k × host cells/mL.
      Host-free controls share the background loss and retain their own concentration.</p>
    <label>Show adsorption run<select style={control} value={runId} onChange={event => setSelectedRun(event.target.value)}>
      {fit.runs.map(run => <option key={run.id} value={run.id}>{run.id}{run.hostCellsPerMl === 0 ? ' — host-free control' : ''}</option>)}
    </select></label>
    <AdsorptionRunChart fit={fit} runId={runId} />
    <p>Points show individual counts divided by known plate exposure; lines join fitted concentrations at observed times.
      Fitting uses raw Poisson counts, including zeros. These displayed concentrations have no supplied Gaussian error bars.</p>
    <details><summary>Plate counts, fitted expectations and residuals</summary>
      <AdsorptionRunChart fit={fit} runId={runId} residuals />
      <p>Plates {page * 50 + 1}–{Math.min((page + 1) * 50, fit.fitted.length)} of {fit.fitted.length}; every plate is retained in exports.</p>
      <div style={{ overflowX: 'auto' }}><table aria-label="Adsorption plate measurements and residuals"><thead><tr>
        <th>Run</th><th>Time (min)</th><th>Plaques</th><th>Dilution fraction</th><th>Volume (mL)</th><th>Expected plaques</th><th>Fitted PFU/mL</th><th>Deviance residual</th>
      </tr></thead><tbody>{fit.fitted.slice(page * 50, (page + 1) * 50).map((row, index) => <tr key={index} data-testid="adsorption-observation">
        <td>{row.runId}</td>{[row.timeMin, row.count, row.dilution, row.volumeMl, row.expectedCount, row.predictedPFUPerMl, row.devianceResidual]
          .map((value, column) => <td key={column}>{numberText(value)}</td>)}
      </tr>)}</tbody></table></div>
      <button type="button" disabled={page === 0} onClick={() => setPage?.(page - 1)}>Previous adsorption plates</button>{' '}
      <button type="button" disabled={(page + 1) * 50 >= fit.fitted.length} onClick={() => setPage?.(page + 1)}>Next adsorption plates</button>
    </details>
    <details><summary>Numerical profile and identifiability diagnostics</summary>
      <p>{fit.search.evaluations} of {fit.search.budget} allowed likelihood evaluations; scaled rate ceiling {numberText(fit.search.maxScaledRate)}.
        Time scale: {numberText(fit.search.timeScaleMin)} min; host-density scale: {numberText(fit.search.hostDensityScale)} cells/mL.
        Projected gradient: {numberText(fit.identifiability.projectedGradientMax)}; scaled Hessian condition: {numberText(fit.identifiability.conditionNumber)}.</p>
      <p>Profile rows {fit.profile.length ? shownProfilePage * 50 + 1 : 0}–{Math.min((shownProfilePage + 1) * 50, fit.profile.length)} of {fit.profile.length}.
        The table retains a bounded diagnostic selection of evaluated profile ordinates; every recorded point is exported.</p>
      <div style={{ overflowX: 'auto' }}><table aria-label="Adsorption numerical likelihood profile"><thead><tr>
        <th>Fixed parameter</th><th>Value</th><th>Deviance increase</th><th>Other fitted rate</th>
      </tr></thead><tbody>{fit.profile.slice(shownProfilePage * 50, (shownProfilePage + 1) * 50).map((row, index) => <tr key={index}>
        <td>{row.parameter === 'adsorptionRateMlPerCellMin' ? 'k (mL/(cell·min))' : 'd (min⁻¹)'}</td>
        <td>{numberText(row.value)}</td><td>{numberText(row.deltaDeviance)}</td><td>{numberText(row.nuisanceRate)}</td>
      </tr>)}</tbody></table></div>
      <button type="button" disabled={shownProfilePage === 0} onClick={() => setProfilePage(shownProfilePage - 1)}>Previous adsorption profile values</button>{' '}
      <button type="button" disabled={(shownProfilePage + 1) * 50 >= fit.profile.length} onClick={() => setProfilePage(shownProfilePage + 1)}>Next adsorption profile values</button>
    </details>
    <ul>{fit.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
    <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap' }}>
      <button type="button" onClick={() => save(accepted.inputText, 'adsorption-input.json', 'application/json')}>Export accepted adsorption input JSON</button>
      <button type="button" onClick={() => save(accepted.json, 'adsorption-evidence.json', 'application/json')}>Export adsorption evidence JSON</button>
      <button type="button" onClick={() => save(accepted.tsv, 'adsorption-measurements-profile.tsv', 'text/tab-separated-values')}>Export all adsorption measurements and profile TSV</button>
    </div>
    <AnalysisRecordDetails record={accepted.record} />
  </section>;
}
