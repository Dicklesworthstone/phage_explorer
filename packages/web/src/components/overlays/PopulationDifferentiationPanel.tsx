import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { POPULATION_DIFFERENTIATION_LIMITS, exportPopulationDifferentiationTsv, exportPopulationDifferentiationSitesTsv,
  exportPopulationAssignmentsTsv, type PopulationDifferentiationInput, type PopulationDifferentiationExperiment,
  type PopulationDifferentiationInterval } from '../../../../core/src/analysis/population-differentiation';
import { serializeAnalysisRecord } from '../../../../core/src/analysis-result';
import { PopulationDifferentiationSession, type PopulationDifferentiationRequest, type PopulationDifferentiationWorker } from '../../workers/PopulationDifferentiationSession';
import { readCompatibilityFile } from '../../workers/AlignmentCompatibilitySession';
import { replaySavedResearch } from '../../db/research-storage';
import { downloadString } from '../../utils/export';
import { AnalysisRecordDetails } from './primitives/OverlayProvenance';
import { SavedResearchPanel } from './SavedResearchPanel';

export interface PopulationDifferentiationDraft {
  name: string; kind: PopulationDifferentiationInput['source']['kind']; reference: string; version: string; license: string;
  fasta: string; method: string; alignmentReference: string; sampling: string; homologous: boolean; haploid: boolean;
  populations: [{ id: string; description: string; samples: string }, { id: string; description: string; samples: string }];
  whole: boolean; start: string; end: string; window: string; step: string;
}
const initial: PopulationDifferentiationDraft = { name: 'Two sampled populations', kind: 'local', reference: '', version: '', license: '',
  fasta: '', method: '', alignmentReference: '', sampling: '', homologous: false, haploid: false,
  populations: [{ id: 'A', description: '', samples: '' }, { id: 'B', description: '', samples: '' }],
  whole: true, start: '1', end: '', window: '1000', step: '1000' };
const synthetic: PopulationDifferentiationDraft = { ...initial, name: 'Synthetic two-population comparison', kind: 'demo',
  reference: 'Hand-enumerated haploid columns; not experimental population data', version: 'synthetic-1', license: 'CC0',
  fasta: '>S1\nAAA\n>S2\nCAA\n>S3\nACA\n>S4\nCCA\n', method: 'Three hand-constructed homologous columns',
  alignmentReference: 'Shared polymorphism, fixed population difference and invariant column', sampling: 'Four explicit synthetic haploid observations; no natural population sampling claim',
  homologous: true, haploid: true, populations: [{ id: 'A', description: 'Two synthetic genomes in sample group A', samples: 'S1\nS2' },
    { id: 'B', description: 'Two synthetic genomes in sample group B', samples: 'S3\nS4' }], window: '1', step: '1' };
const grid: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(210px,1fr))', gap: '.6rem' };
const field: React.CSSProperties = { display: 'block', width: '100%', boxSizing: 'border-box' };
const actions: React.CSSProperties = { display: 'flex', gap: '.5rem', flexWrap: 'wrap', alignItems: 'center' };
const number = (value: number | null): string => value === null ? 'Unavailable' : value.toPrecision(6);
const fst = (row: PopulationDifferentiationInterval): string => row.fst.value === null ? 'Unavailable: ' + row.fst.status.replaceAll('-', ' ') : number(row.fst.value);
export function populationDifferentiationDraftFromExperiment(experiment: PopulationDifferentiationExperiment): PopulationDifferentiationDraft {
  const { input, result, options } = experiment;
  return { name: input.name, kind: input.source.kind, reference: input.source.reference, version: input.source.version, license: input.source.license ?? '',
    fasta: input.alignment.fasta, method: input.alignment.method, alignmentReference: input.alignment.reference,
    sampling: input.sampling.description, homologous: true, haploid: true,
    populations: input.populations.map(population => ({ ...population, samples: population.samples.join('\n') })) as PopulationDifferentiationDraft['populations'],
    whole: options.start === 0 && options.end === result.alignmentColumns, start: String(options.start + 1), end: String(options.end),
    window: String(options.windowColumns), step: String(options.stepColumns) };
}
export function populationDifferentiationRequestFromDraft(draft: PopulationDifferentiationDraft, fasta = draft.fasta): Extract<PopulationDifferentiationRequest, { kind: 'analyze' }> {
  if (!draft.homologous) throw new Error('Declare intended homology of the supplied alignment columns.');
  if (!draft.haploid) throw new Error('Declare that every record is one sampled haploid genome.');
  for (const value of [draft.window, draft.step, ...(draft.whole ? [] : [draft.start, draft.end])]) {
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) throw new Error('Displayed coordinates, window and step must be positive integer columns.');
  }
  return { kind: 'analyze', input: { format: 'phage-explorer-population-differentiation', version: 1, name: draft.name,
    source: { kind: draft.kind, reference: draft.reference, version: draft.version, license: draft.license.trim() || null },
    alignment: { fasta, homologous: true, method: draft.method, reference: draft.alignmentReference },
    sampling: { unit: 'haploid-genomes', description: draft.sampling },
    populations: draft.populations.map(population => ({ ...population, samples: population.samples.trim().split(/[\s,]+/) })) as PopulationDifferentiationInput['populations'] },
    options: { ...(draft.whole ? {} : { start: Number(draft.start) - 1, end: Number(draft.end) }),
      windowColumns: Number(draft.window), stepColumns: Number(draft.step), missing: 'complete', multiallelic: 'exclude' } };
}
function WindowPlot({ rows, metric }: { rows: PopulationDifferentiationInterval[]; metric: 'fst' | 'dxy' }): React.ReactElement {
  const values = rows.map(row => metric === 'fst' ? row.fst.value : row.dxy), finite = values.filter((value): value is number => value !== null);
  const low = Math.min(0, ...finite), high = Math.max(0, ...finite), span = high - low || 1;
  const start = rows[0].start, end = rows[rows.length - 1].end;
  const x = (value: number) => 65 + 575 * (value - start) / Math.max(1, end - start), y = (value: number) => 210 - 175 * (value - low) / span;
  const segments: string[] = []; let current = '';
  rows.forEach((row, i) => {
    if (values[i] === null) { if (current) segments.push(current); current = ''; }
    else current += `${current ? 'L' : 'M'}${x((row.start + row.end) / 2)} ${y(values[i]!)}`;
  });
  if (current) segments.push(current);
  const name = metric === 'fst' ? 'Hudson F_ST' : 'Dxy per retained site';
  return <figure style={{ margin: 0 }}><svg viewBox="0 0 670 260" role="img" aria-label={`Windowed ${name}`} style={{ width: '100%', maxHeight: 300 }}>
    <path d="M65 30V210H645" stroke="currentColor" fill="none" />
    <path d={`M65 ${y(0)}H645`} stroke="currentColor" strokeDasharray="3 3" opacity={.35} />
    {segments.map((path, i) => <path key={i} d={path} stroke="var(--color-primary, #60a5fa)" strokeWidth={2} fill="none" />)}
    {rows.map((row, i) => values[i] === null ? null : <circle key={row.start} cx={x((row.start + row.end) / 2)} cy={y(values[i]!)} r={3} fill="var(--color-primary, #60a5fa)">
      <title>{`Columns ${row.start + 1}–${row.end}: ${name} ${values[i]}; ${row.retainedColumns} retained`}</title></circle>)}
    <text x={2} y={39} fill="currentColor" fontSize={11}>{high.toPrecision(4)}</text><text x={2} y={213} fill="currentColor" fontSize={11}>{low.toPrecision(4)}</text>
    <text x={65} y={234} fill="currentColor" fontSize={12}>{start + 1}</text><text x={610} y={234} fill="currentColor" fontSize={12}>{end}</text>
    <text x={205} y={255} fill="currentColor" fontSize={12}>Original alignment columns · window centers</text>
  </svg><figcaption>{name} by original-coordinate window. Unavailable intervals break the line. Negative F_ST estimates remain visible; linked sites and overlapping windows do not provide independent uncertainty estimates.</figcaption></figure>;
}
export function PopulationDifferentiationPanel(): React.ReactElement {
  const session = useMemo(() => new PopulationDifferentiationSession(() => new Worker(new URL('../../workers/population-differentiation.worker.ts', import.meta.url), { type: 'module' }) as PopulationDifferentiationWorker), []);
  const { accepted, busy: computing, phase, error, notice } = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const [draft, setDraft] = useState<PopulationDifferentiationDraft>(initial), [fastaFile, setFastaFile] = useState<File | null>(null);
  const [libraryBusy, setLibraryBusy] = useState(false), [exportError, setExportError] = useState<string | null>(null);
  const [page, setPage] = useState(0), [metric, setMetric] = useState<'fst' | 'dxy'>('fst'), busy = computing || libraryBusy;
  useEffect(() => { session.activate(); return session.deactivate; }, [session]);
  useEffect(() => { if (accepted) { setDraft(populationDifferentiationDraftFromExperiment(accepted)); setFastaFile(null); setPage(0); setExportError(null); } }, [accepted]);
  const changed = !!accepted && (!!fastaFile || JSON.stringify(draft) !== JSON.stringify(populationDifferentiationDraftFromExperiment(accepted)));
  const shown = changed ? null : accepted, result = shown?.result, overall = result?.overall;
  const update = <K extends keyof PopulationDifferentiationDraft>(key: K, value: PopulationDifferentiationDraft[K]) => {
    session.cancel(); setDraft(previous => ({ ...previous, [key]: value })); setExportError(null);
  };
  const updatePopulation = (index: number, key: 'id' | 'description' | 'samples', value: string) => {
    update('populations', draft.populations.map((population, i) => i === index ? { ...population, [key]: value } : population) as PopulationDifferentiationDraft['populations']);
  };
  const restore = (content: string, signal: AbortSignal) => replaySavedResearch(signal, {
    run: () => session.run({ kind: 'replay', content }), cancel: session.cancel, error: () => session.getSnapshot().error,
  });
  const save = (format: 'json' | 'input' | 'tsv' | 'sites' | 'assignments' | 'fasta') => {
    if (!shown) return;
    try {
      const content = format === 'json' ? serializeAnalysisRecord(shown.record) : format === 'input' ? JSON.stringify(shown.input)
        : format === 'tsv' ? exportPopulationDifferentiationTsv(shown) : format === 'sites' ? exportPopulationDifferentiationSitesTsv(shown)
        : format === 'assignments' ? exportPopulationAssignmentsTsv(shown) : shown.input.alignment.fasta;
      const filename = format === 'json' ? 'population-differentiation.json' : format === 'input' ? 'population-differentiation-input.json'
        : format === 'fasta' ? 'population-differentiation-original.fasta' : `population-differentiation-${format}.tsv`;
      downloadString(content, filename, format === 'json' || format === 'input' ? 'application/json' : 'text/plain;charset=utf-8'); setExportError(null);
    } catch (cause) { setExportError(cause instanceof Error ? cause.message : String(cause)); }
  };
  const rows = result?.windows ?? [], pages = Math.max(1, Math.ceil(rows.length / 50)), currentPage = Math.min(page, pages - 1);
  return <section aria-label="Two-population differentiation" style={{ display: 'grid', gap: '.8rem', overflowWrap: 'anywhere' }}>
    <h3>Compare two sampled populations</h3>
    <p>Measure within-population nucleotide diversity, between-population Dxy and Hudson F_ST from explicitly assigned aligned haploid genomes.
      Each group needs at least two samples, with at most 64 total. This local comparison is independent of the catalog selection.</p>
    <form onSubmit={event => { event.preventDefault(); const captured = structuredClone(draft), file = fastaFile;
      void session.run(async signal => populationDifferentiationRequestFromDraft(captured, file ? await readCompatibilityFile(file, signal, POPULATION_DIFFERENTIATION_LIMITS.inputBytes) : captured.fasta)); }}>
      <fieldset disabled={libraryBusy} style={{ display: 'grid', gap: '.7rem', border: '1px solid var(--color-border)' }}>
        <legend>Alignment, populations and sampling</legend>
        <div style={grid}>
          <label>Comparison name<input style={field} value={draft.name} onChange={event => update('name', event.target.value)} /></label>
          <label>Source type<select style={field} value={draft.kind} onChange={event => update('kind', event.target.value as PopulationDifferentiationDraft['kind'])}><option value="local">Local research data</option><option value="external">Attributed external data</option><option value="demo">Synthetic demonstration</option></select></label>
          <label>Source reference<input style={field} value={draft.reference} onChange={event => update('reference', event.target.value)} /></label>
          <label>Source version<input style={field} value={draft.version} onChange={event => update('version', event.target.value)} /></label>
          <label>License (optional)<input style={field} value={draft.license} onChange={event => update('license', event.target.value)} /></label>
          <label>Alignment method<input style={field} value={draft.method} onChange={event => update('method', event.target.value)} /></label>
          <label>Alignment homology evidence<input style={field} value={draft.alignmentReference} onChange={event => update('alignmentReference', event.target.value)} /></label>
        </div>
        <label>Sampling description<textarea rows={2} style={field} value={draft.sampling} onChange={event => update('sampling', event.target.value)} placeholder="How genomes were sampled, inclusion criteria, sampling independence and limitations" /></label>
        <div style={grid}>{draft.populations.map((population, i) => <fieldset key={i} style={{ minWidth: 0 }}><legend>Population {i === 0 ? 'A' : 'B'}</legend>
          <label>Population {i === 0 ? 'A' : 'B'} ID<input style={field} value={population.id} onChange={event => updatePopulation(i, 'id', event.target.value)} /></label>
          <label>Population {i === 0 ? 'A' : 'B'} sampling description<textarea rows={2} style={field} value={population.description} onChange={event => updatePopulation(i, 'description', event.target.value)} /></label>
          <label>Population {i === 0 ? 'A' : 'B'} sample IDs<textarea rows={4} style={field} value={population.samples} onChange={event => updatePopulation(i, 'samples', event.target.value)} spellCheck={false} placeholder="Exact FASTA IDs, separated by newlines, spaces or commas" /></label>
        </fieldset>)}</div>
        <p>Assign every exact FASTA ID once. Populations are supplied groups; neither clustering nor ancestry is inferred. Identical sequences remain separate sampled genomes.</p>
        <label><input type="checkbox" checked={draft.homologous} onChange={event => update('homologous', event.target.checked)} /> I declare the supplied alignment columns are intended to be homologous.</label>
        <label><input type="checkbox" checked={draft.haploid} onChange={event => update('haploid', event.target.checked)} /> I declare each record is one sampled haploid genome, including repeated haplotypes.</label>
        <label>Aligned DNA FASTA<textarea rows={7} style={field} disabled={!!fastaFile} value={draft.fasta} onChange={event => update('fasta', event.target.value)} spellCheck={false} /></label>
        <label>Choose aligned FASTA file<input type="file" accept=".fa,.fasta,.fas,.fna,.aln,text/plain" onChange={event => { session.cancel(); setFastaFile(event.currentTarget.files?.[0] ?? null); event.currentTarget.value = ''; }} /></label>
        {fastaFile && <p>Selected: {fastaFile.name} <button type="button" onClick={() => { session.cancel(); setFastaFile(null); }}>Use pasted alignment instead</button></p>}
        <p>Unique IDs, equal nonzero aligned lengths, at most 500000 original columns and 2 MiB including metadata. Both populations share complete-column deletion and exclusion of complete multiallelic sites. Invariant complete columns remain in denominators.</p>
        <div style={grid}><label>Window columns<input type="number" min={1} max={500000} style={field} value={draft.window} onChange={event => update('window', event.target.value)} /></label>
          <label>Step columns<input type="number" min={1} max={500000} style={field} value={draft.step} onChange={event => update('step', event.target.value)} /></label></div>
        <label><input type="checkbox" checked={draft.whole} onChange={event => update('whole', event.target.checked)} /> Use the whole original alignment</label>
        {!draft.whole && <div style={grid}><label>First original column (1-based)<input type="number" min={1} value={draft.start} onChange={event => update('start', event.target.value)} /></label>
          <label>Last original column (included)<input type="number" min={1} value={draft.end} onChange={event => update('end', event.target.value)} /></label></div>}
        <p>Regular windows stop when the first reaches the selected end; the last can be truncated. Step cannot exceed width; at most 1024 windows.</p>
        <div style={actions}><button type="submit" disabled={busy}>Calculate population differentiation</button>
          <button type="button" onClick={() => { session.cancel(); setDraft(structuredClone(synthetic)); setFastaFile(null); }}>Load synthetic population comparison</button></div>
      </fieldset>
    </form>
    <div style={actions}><label>Analyze prepared population input or replay saved experiment<input type="file" accept=".json,application/json" disabled={libraryBusy} onChange={event => {
      const file = event.currentTarget.files?.[0]; event.currentTarget.value = '';
      if (file) void session.run(async signal => ({ kind: 'import', content: await readCompatibilityFile(file, signal, POPULATION_DIFFERENTIATION_LIMITS.recordBytes) }));
    }} /></label><button type="button" disabled={!computing} onClick={session.cancel}>Cancel population comparison</button></div>
    <p>Prepared input uses the whole alignment and default 1000-column non-overlapping windows. Saved experiment JSON restores and recomputes every recorded assignment and setting.</p>
    {computing && <p role="status">{phase}</p>}{notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}{exportError && <p role="alert">{exportError}</p>}
    {changed && <p role="status">The draft differs from the accepted population comparison. Calculate it to display or export matching evidence, or reopen the saved experiment.</p>}
    <div style={actions}>{([['json', 'Export population experiment JSON'], ['input', 'Export prepared population input'], ['tsv', 'Export population statistics TSV'],
      ['sites', 'Export population site evidence TSV'], ['assignments', 'Export sample assignments TSV'], ['fasta', 'Export exact original FASTA']] as const).map(([format, label]) =>
      <button type="button" key={format} disabled={!shown || busy} onClick={() => save(format)}>{label}</button>)}</div>
    <SavedResearchPanel kind="population-differentiation" suggestedName={shown?.input.name ?? 'Two sampled populations'} capture={shown ? () => serializeAnalysisRecord(shown.record) : null}
      restore={restore} disabled={computing} onActivityChange={setLibraryBusy} />
    {shown && result && overall && <section aria-label="Accepted population differentiation" data-result-id={shown.record.resultId} style={{ display: 'grid', gap: '.7rem' }}>
      <h4>{shown.input.name} · {shown.input.source.kind === 'demo' ? 'Synthetic demonstration' : 'Attributed sampled populations'}</h4>
      <p>{result.populations[0].id}: {result.populations[0].sampleSize} genomes; {result.populations[1].id}: {result.populations[1].sampleSize} genomes.
        {' '}Original columns {overall.start + 1}–{overall.end}; retained {overall.retainedColumns}/{overall.selectedColumns}; missing {overall.missingColumns}; excluded multiallelic {overall.excludedMultiallelicColumns}.</p>
      <dl style={grid}><div><dt>Within-population π: {result.populations[0].id}</dt><dd>{number(overall.nucleotideDiversity[0])}</dd></div>
        <div><dt>Within-population π: {result.populations[1].id}</dt><dd>{number(overall.nucleotideDiversity[1])}</dd></div>
        <div><dt>Between-population Dxy per retained site</dt><dd>{number(overall.dxy)}</dd></div>
        <div><dt>Hudson F_ST</dt><dd>{fst(overall)}</dd></div>
        <div><dt>Pooled Hudson numerator</dt><dd>{number(overall.fst.numerator)}</dd></div><div><dt>Pooled Hudson denominator</dt><dd>{number(overall.fst.denominator)}</dd></div></dl>
      <p>F_ST divides pooled components across sites. It does not average site or window ratios. Negative finite estimates are retained; zero between-population diversity makes F_ST unavailable. No confidence interval, p-value, migration rate or selection claim is inferred.</p>
      <label>Population window plot metric<select value={metric} onChange={event => setMetric(event.target.value as 'fst' | 'dxy')}><option value="fst">Hudson F_ST</option><option value="dxy">Dxy per retained site</option></select></label>
      <WindowPlot rows={rows} metric={metric} />
      <div style={{ overflowX: 'auto' }}><table style={{ width: '100%', textAlign: 'left', fontSize: '.85rem' }} aria-label="All population comparison windows">
        <caption>Original columns, 1-based inclusive · all {rows.length} windows are exported</caption><thead><tr><th>Window</th><th>Columns</th><th>Retained / selected</th><th>Missing / multiallelic excluded</th><th>π {result.populations[0].id}</th><th>π {result.populations[1].id}</th><th>Dxy</th><th>Hudson numerator / denominator</th><th>F_ST / status</th></tr></thead>
        <tbody>{rows.slice(currentPage * 50, (currentPage + 1) * 50).map((row, i) => <tr key={row.start}><th scope="row">{currentPage * 50 + i + 1}</th>
          <td>{row.start + 1}–{row.end}</td><td>{row.retainedColumns} / {row.selectedColumns}</td><td>{row.missingColumns} / {row.excludedMultiallelicColumns}</td>
          <td>{number(row.nucleotideDiversity[0])}</td><td>{number(row.nucleotideDiversity[1])}</td><td>{number(row.dxy)}</td>
          <td>{number(row.fst.numerator)} / {number(row.fst.denominator)}</td><td>{fst(row)}</td></tr>)}</tbody></table></div>
      <div style={actions}><button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous population windows</button>
        <span>Page {currentPage + 1} of {pages}</span><button type="button" disabled={currentPage + 1 >= pages} onClick={() => setPage(currentPage + 1)}>Next population windows</button></div>
      <details><summary>Accepted assignments, sampling and scientific limitations</summary><p>{shown.input.sampling.description}</p>
        {shown.input.populations.map(population => <div key={population.id}><h5>{population.id}</h5><p>{population.description}</p><p>Exact sample IDs: {population.samples.join(', ')}</p></div>)}
        <ul>{result.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul></details><AnalysisRecordDetails record={shown.record} />
    </section>}
  </section>;
}
