import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ALIGNMENT_DIVERSITY_LIMITS, exportAlignmentDiversityTsv, exportAlignmentDiversitySpectrumTsv, exportAlignmentDiversitySitesTsv,
  type AlignmentDiversityInput, type AlignmentDiversityOptions, type AlignmentDiversityExperiment, type DiversityInterval,
} from '../../../../core/src/analysis/alignment-diversity';
import { serializeAnalysisRecord } from '../../../../core/src/analysis-result';
import { AlignmentDiversitySession, type AlignmentDiversityRequest, type AlignmentDiversityWorker } from '../../workers/AlignmentDiversitySession';
import { readCompatibilityFile } from '../../workers/AlignmentCompatibilitySession';
import { replaySavedResearch } from '../../db/research-storage';
import { downloadString } from '../../utils/export';
import { AnalysisRecordDetails } from './primitives/OverlayProvenance';
import { SavedResearchPanel } from './SavedResearchPanel';

export interface AlignmentDiversityDraft {
  name: string; kind: AlignmentDiversityInput['source']['kind']; reference: string; version: string; license: string;
  fasta: string; method: string; alignmentReference: string; homologous: boolean; haploid: boolean; sampling: string;
  whole: boolean; start: string; end: string; window: string; step: string; multiallelic: AlignmentDiversityOptions['multiallelic'];
}
const initial: AlignmentDiversityDraft = { name: 'Aligned haploid cohort', kind: 'local', reference: '', version: '', license: '',
  fasta: '', method: '', alignmentReference: '', homologous: false, haploid: false, sampling: '',
  whole: true, start: '1', end: '', window: '1000', step: '1000', multiallelic: 'retain-descriptive' };
const sample: AlignmentDiversityDraft = { ...initial, name: 'Synthetic four-genome diversity', kind: 'demo', reference: 'Four hand-constructed haploid sequences; not experimental data',
  version: 'synthetic-1', license: 'CC0', fasta: '>sample_a\nAAAAAAAA\n>sample_b\nACAAAAAA\n>sample_c\nACCAAAAA\n>sample_d\nGCCAAAAA\n',
  method: 'Hand-constructed homologous columns', alignmentReference: 'Eight declared synthetic columns; three segregating sites',
  homologous: true, haploid: true, sampling: 'Four distinct synthetic haploid observations; no population sampling claim', window: '4', step: '4' };
const grid: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(210px,1fr))', gap: '.6rem' };
const field: React.CSSProperties = { display: 'block', width: '100%', boxSizing: 'border-box' };
const actions: React.CSSProperties = { display: 'flex', gap: '.5rem', flexWrap: 'wrap', alignItems: 'center' };
const number = (value: number | null): string => value === null ? 'Unavailable' : value.toPrecision(6);
const status = (row: DiversityInterval): string => row.tajimaD.value === null ? 'Unavailable: ' + row.tajimaD.status.replaceAll('-', ' ') : number(row.tajimaD.value);
export function alignmentDiversityDraftFromExperiment(experiment: AlignmentDiversityExperiment): AlignmentDiversityDraft {
  const { input, options, result } = experiment;
  return { name: input.name, kind: input.source.kind, reference: input.source.reference, version: input.source.version,
    license: input.source.license ?? '', fasta: input.alignment.fasta, method: input.alignment.method, alignmentReference: input.alignment.reference,
    homologous: input.alignment.homologous, haploid: true, sampling: input.sampling.description,
    whole: options.start === 0 && options.end === result.alignmentColumns, start: String(options.start + 1), end: String(options.end),
    window: String(options.windowColumns), step: String(options.stepColumns), multiallelic: options.multiallelic };
}
export function alignmentDiversityRequestFromDraft(draft: AlignmentDiversityDraft, fasta = draft.fasta): Extract<AlignmentDiversityRequest, { kind: 'analyze' }> {
  if (!draft.homologous) throw new Error('Declare intended homology of the supplied alignment columns.');
  if (!draft.haploid) throw new Error('Declare that each record represents one sampled haploid genome.');
  for (const value of [draft.window, draft.step, ...(draft.whole ? [] : [draft.start, draft.end])]) {
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) throw new Error('Window, step and displayed coordinates must be positive integer columns.');
  }
  return { kind: 'analyze', input: { format: 'phage-explorer-alignment-diversity', version: 1, name: draft.name,
    source: { kind: draft.kind, reference: draft.reference, version: draft.version, license: draft.license.trim() || null },
    alignment: { fasta, homologous: true, method: draft.method, reference: draft.alignmentReference },
    sampling: { unit: 'haploid-genomes', description: draft.sampling } },
    options: { ...(draft.whole ? {} : { start: Number(draft.start) - 1, end: Number(draft.end) }),
      windowColumns: Number(draft.window), stepColumns: Number(draft.step), missing: 'complete', multiallelic: draft.multiallelic } };
}
function WindowPlot({ windows, metric }: { windows: DiversityInterval[]; metric: 'pi' | 'D' }): React.ReactElement {
  const values = windows.map(row => metric === 'pi' ? row.nucleotideDiversity : row.tajimaD.value), finite = values.filter((value): value is number => value !== null);
  const low = Math.min(0, ...finite), high = Math.max(0, ...finite), span = high - low || 1;
  const start = windows[0].start, end = windows[windows.length - 1].end;
  const x = (value: number) => 65 + 575 * (value - start) / Math.max(1, end - start), y = (value: number) => 215 - 175 * (value - low) / span;
  const segments: string[] = []; let current = '';
  windows.forEach((row, i) => {
    const value = values[i];
    if (value === null) { if (current) segments.push(current); current = ''; }
    else current += `${current ? 'L' : 'M'}${x((row.start + row.end) / 2)} ${y(value)}`;
  });
  if (current) segments.push(current);
  return <figure style={{ margin: 0 }}><svg viewBox="0 0 680 270" role="img" aria-label={metric === 'pi' ? 'Windowed nucleotide diversity per retained site' : 'Windowed conditional Tajima D'} style={{ width: '100%', maxHeight: 340 }}>
    <path d="M65 25V215H645" fill="none" stroke="currentColor" opacity={.5} />
    {segments.map((path, i) => <path key={i} d={path} fill="none" stroke="var(--color-primary,#2563eb)" strokeWidth={2} />)}
    {windows.map((row, i) => values[i] === null ? null : <circle key={row.start} cx={x((row.start + row.end) / 2)} cy={y(values[i]!)} r={windows.length > 200 ? 1.5 : 3} fill="var(--color-primary,#2563eb)">
      <title>{`Original columns ${row.start + 1}–${row.end}; retained ${row.retainedColumns}/${row.selectedColumns}; ${metric}: ${values[i]}`}</title>
    </circle>)}
    <text x={3} y={40} fill="currentColor" fontSize={11}>{number(high)}</text><text x={3} y={215} fill="currentColor" fontSize={11}>{number(low)}</text>
    <text x={65} y={238} fill="currentColor" fontSize={12}>{start + 1}</text><text x={600} y={238} fill="currentColor" fontSize={12}>{end}</text>
    <text x={170} y={260} fill="currentColor" fontSize={12}>Original alignment column · window midpoint</text>
  </svg><figcaption>{finite.length ? 'Hover a point for its original interval and retained denominator. Lines connect adjacent available windows; they do not locate individual mutations.' : 'No window has an available value for this metric. See the explicit availability reasons below.'}
    {' '}Overlapping windows and linked columns are not independent replicates.</figcaption></figure>;
}
function Spectrum({ row }: { row: DiversityInterval }): React.ReactElement {
  const maximum = Math.max(1, ...row.foldedSpectrum), width = 560 / row.foldedSpectrum.length;
  return <figure style={{ margin: 0 }}><svg viewBox="0 0 650 245" role="img" aria-label="Folded biallelic site frequency spectrum for the whole selected interval" style={{ width: '100%', maxHeight: 280 }}>
    <path d="M55 25V195H625" fill="none" stroke="currentColor" opacity={.5} />
    {row.foldedSpectrum.map((count, i) => <g key={i}><rect x={60 + i * width} y={195 - 155 * count / maximum} width={width * .75} height={155 * count / maximum} fill="var(--color-primary,#2563eb)"><title>{`${i + 1} copies of the minor allele: ${count} sites`}</title></rect>
      <text x={60 + (i + .25) * width} y={214} fill="currentColor" fontSize={11}>{i + 1}</text></g>)}
    <text x={8} y={40} fill="currentColor" fontSize={11}>{maximum}</text><text x={190} y={238} fill="currentColor" fontSize={12}>Minor-allele copies among sampled genomes</text>
  </svg><figcaption>{row.biallelicSites} retained biallelic polymorphic sites, including singletons. Multiallelic sites are not split into SNPs; ancestral states are not assigned.</figcaption></figure>;
}

export function AlignmentDiversityPanel(): React.ReactElement {
  const session = useMemo(() => new AlignmentDiversitySession(() => new Worker(new URL('../../workers/alignment-diversity.worker.ts', import.meta.url), { type: 'module' }) as unknown as AlignmentDiversityWorker), []);
  const { accepted, busy: computing, phase, error, notice } = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const [draft, setDraft] = useState<AlignmentDiversityDraft>(initial), [fastaFile, setFastaFile] = useState<File | null>(null);
  const [libraryBusy, setLibraryBusy] = useState(false), [exportError, setExportError] = useState<string | null>(null);
  const [page, setPage] = useState(0), [metric, setMetric] = useState<'pi' | 'D'>('pi');
  const busy = computing || libraryBusy;
  useEffect(() => { session.activate(); return session.deactivate; }, [session]);
  useEffect(() => { if (accepted) { setDraft(alignmentDiversityDraftFromExperiment(accepted)); setFastaFile(null); setPage(0); setExportError(null); } }, [accepted]);
  const changed = !!accepted && (!!fastaFile || JSON.stringify(draft) !== JSON.stringify(alignmentDiversityDraftFromExperiment(accepted)));
  const shown = changed ? null : accepted, result = shown?.result, overall = result?.overall;
  const update = <K extends keyof AlignmentDiversityDraft>(key: K, value: AlignmentDiversityDraft[K]) => {
    session.cancel(); setDraft(previous => ({ ...previous, [key]: value })); setExportError(null);
  };
  const restore = (content: string, signal: AbortSignal) => replaySavedResearch(signal, {
    run: () => session.run({ kind: 'replay', content }), cancel: session.cancel, error: () => session.getSnapshot().error,
  });
  const save = (format: 'json' | 'input' | 'tsv' | 'sfs' | 'sites' | 'fasta') => {
    if (!shown) return;
    try {
      const content = format === 'json' ? serializeAnalysisRecord(shown.record) : format === 'input' ? JSON.stringify(shown.input)
        : format === 'tsv' ? exportAlignmentDiversityTsv(shown) : format === 'sfs' ? exportAlignmentDiversitySpectrumTsv(shown)
        : format === 'sites' ? exportAlignmentDiversitySitesTsv(shown) : shown.input.alignment.fasta;
      const filename = format === 'json' ? 'alignment-diversity.json' : format === 'input' ? 'alignment-diversity-input.json' : format === 'fasta' ? 'alignment-diversity-original.fasta' : `alignment-diversity-${format}.tsv`;
      downloadString(content, filename, format === 'json' || format === 'input' ? 'application/json' : 'text/plain;charset=utf-8'); setExportError(null);
    } catch (cause) { setExportError(cause instanceof Error ? cause.message : String(cause)); }
  };
  const rows = result?.windows ?? [], pages = Math.max(1, Math.ceil(rows.length / 50)), currentPage = Math.min(page, pages - 1);
  return <section aria-label="Aligned haploid-cohort diversity" style={{ display: 'grid', gap: '.8rem', overflowWrap: 'anywhere' }}>
    <h3>Nucleotide diversity and conditional Tajima D</h3>
    <p>Compare 2–64 aligned haploid genomes as sampled observations. This local cohort is independent of the catalog selection.
      Identical sequences remain separate samples. Complete-column deletion removes gaps or ambiguous calls in any sample; complete invariant columns remain in the denominator.</p>
    <form onSubmit={event => { event.preventDefault(); const captured = { ...draft }, file = fastaFile;
      void session.run(async signal => alignmentDiversityRequestFromDraft(captured, file ? await readCompatibilityFile(file, signal, ALIGNMENT_DIVERSITY_LIMITS.inputBytes) : captured.fasta)); }}>
      <fieldset disabled={libraryBusy} style={{ display: 'grid', gap: '.7rem', border: '1px solid var(--color-border)' }}>
        <legend>Alignment and sampling provenance</legend>
        <div style={grid}>
          <label>Cohort name<input style={field} value={draft.name} onChange={event => update('name', event.target.value)} /></label>
          <label>Source type<select style={field} value={draft.kind} onChange={event => update('kind', event.target.value as AlignmentDiversityDraft['kind'])}><option value="local">Local research data</option><option value="external">Attributed external data</option><option value="demo">Synthetic demonstration</option></select></label>
          <label>Source reference<input style={field} value={draft.reference} onChange={event => update('reference', event.target.value)} /></label>
          <label>Source version<input style={field} value={draft.version} onChange={event => update('version', event.target.value)} /></label>
          <label>License (optional)<input style={field} value={draft.license} onChange={event => update('license', event.target.value)} /></label>
          <label>Alignment method<input style={field} value={draft.method} onChange={event => update('method', event.target.value)} /></label>
          <label>Alignment homology evidence<input style={field} value={draft.alignmentReference} onChange={event => update('alignmentReference', event.target.value)} /></label>
        </div>
        <label>Sampling description<textarea rows={2} style={field} value={draft.sampling} onChange={event => update('sampling', event.target.value)} placeholder="How each genome was sampled, inclusion criteria, population and independence limitations" /></label>
        <label><input type="checkbox" checked={draft.homologous} onChange={event => update('homologous', event.target.checked)} /> I declare these supplied alignment columns are intended to be homologous.</label>
        <label><input type="checkbox" checked={draft.haploid} onChange={event => update('haploid', event.target.checked)} /> I declare each record is one sampled haploid genome, including repeated haplotypes.</label>
        <label>Aligned DNA FASTA<textarea rows={7} style={field} disabled={!!fastaFile} value={draft.fasta} onChange={event => update('fasta', event.target.value)} spellCheck={false} /></label>
        <label>Choose aligned FASTA file<input type="file" accept=".fa,.fasta,.fas,.fna,.aln,text/plain" onChange={event => { session.cancel(); setFastaFile(event.currentTarget.files?.[0] ?? null); event.currentTarget.value = ''; }} /></label>
        {fastaFile && <p>Selected: {fastaFile.name} <button type="button" onClick={() => { session.cancel(); setFastaFile(null); }}>Use pasted alignment instead</button></p>}
        <p>At most 500000 original columns and 2 MiB including metadata. Sequences must have unique identifiers and equal aligned lengths. Source and homology declarations are recorded, not independently established.</p>
        <div style={grid}>
          <label>Multiallelic columns<select style={field} value={draft.multiallelic} onChange={event => update('multiallelic', event.target.value as AlignmentDiversityDraft['multiallelic'])}>
            <option value="retain-descriptive">Retain descriptive statistics; withhold affected D</option><option value="exclude">Exclude complete multiallelic columns from all statistics</option></select></label>
          <label>Window columns<input type="number" min={1} max={500000} style={field} value={draft.window} onChange={event => update('window', event.target.value)} /></label>
          <label>Step columns<input type="number" min={1} max={500000} style={field} value={draft.step} onChange={event => update('step', event.target.value)} /></label>
        </div>
        <label><input type="checkbox" checked={draft.whole} onChange={event => update('whole', event.target.checked)} /> Use the whole original alignment</label>
        {!draft.whole && <div style={grid}><label>First original column (1-based)<input type="number" min={1} value={draft.start} onChange={event => update('start', event.target.value)} /></label>
          <label>Last original column (included)<input type="number" min={1} value={draft.end} onChange={event => update('end', event.target.value)} /></label></div>}
        <p>Windows start at regular steps, stopping when the first window reaches the selected end; that last window can be truncated. Step cannot exceed width; at most 1024 windows.</p>
        {draft.multiallelic === 'exclude' && <p role="note">Excluding multiallelic columns changes every denominator and creates an ascertained subset. The conditional D can be biased by this filtering; original exclusions remain recoverable.</p>}
        <div style={actions}><button type="submit" disabled={busy}>Calculate aligned diversity</button>
          <button type="button" disabled={libraryBusy} onClick={() => { session.cancel(); setDraft({ ...sample }); setFastaFile(null); }}>Load synthetic four-genome example</button></div>
      </fieldset>
    </form>
    <div style={actions}><label>Analyze prepared input or replay saved experiment<input type="file" accept=".json,application/json" disabled={libraryBusy} onChange={event => {
      const file = event.currentTarget.files?.[0]; event.currentTarget.value = '';
      if (file) void session.run(async signal => ({ kind: 'import', content: await readCompatibilityFile(file, signal, ALIGNMENT_DIVERSITY_LIMITS.recordBytes) }));
    }} /></label><button type="button" disabled={!computing} onClick={session.cancel}>Cancel diversity work</button></div>
    <p>Prepared input JSON computes with default whole-alignment, 1000-column non-overlapping windows and retain-descriptive policy. Saved experiment JSON restores and recomputes every recorded setting. Neither imports sequences from a network.</p>
    {computing && <p role="status">{phase}</p>}{notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}{exportError && <p role="alert">{exportError}</p>}
    {changed && <p role="status">The draft differs from the last accepted experiment. Calculate it to display or export matching evidence, or reopen the saved experiment.</p>}
    <div style={actions}>
      {([['json', 'Export diversity experiment JSON'], ['input', 'Export prepared alignment input'], ['tsv', 'Export whole and window statistics TSV'], ['sfs', 'Export folded spectrum TSV'], ['sites', 'Export original-column evidence TSV'], ['fasta', 'Export exact original FASTA']] as const).map(([format, label]) =>
        <button type="button" key={format} disabled={!shown || busy} onClick={() => save(format)}>{label}</button>)}
    </div>
    <SavedResearchPanel kind="alignment-diversity" suggestedName={shown?.input.name ?? 'Aligned cohort diversity'} capture={shown ? () => serializeAnalysisRecord(shown.record) : null}
      restore={restore} disabled={computing} onActivityChange={setLibraryBusy} />
    {shown && result && overall && <section aria-label="Accepted aligned diversity" data-result-id={shown.record.resultId} style={{ display: 'grid', gap: '.7rem' }}>
      <h4>{shown.input.name} · {shown.input.source.kind === 'demo' ? 'Synthetic demonstration' : 'Attributed sampled-genome alignment'}</h4>
      <p>{result.sampleSize} sampled genomes · original columns {overall.start + 1}–{overall.end} · retained {overall.retainedColumns}/{overall.selectedColumns}.
        {' '}Missing columns: {overall.missingColumns}; multiallelic columns: {overall.multiallelicColumns}; explicitly excluded multiallelic: {overall.excludedMultiallelicColumns}.</p>
      <dl style={grid}><div><dt>Segregating sites S</dt><dd>{overall.segregatingSites}</dd></div>
        <div><dt>Mean pairwise differences</dt><dd>{number(overall.meanPairwiseDifferences)}</dd></div>
        <div><dt>Nucleotide diversity π per retained site</dt><dd>{number(overall.nucleotideDiversity)}</dd></div>
        <div><dt>Watterson θ = S/a₁</dt><dd>{number(overall.wattersonTheta)}</dd></div>
        <div><dt>Watterson θ per retained site</dt><dd>{number(overall.wattersonThetaPerSite)}</dd></div>
        <div><dt>Conditional Tajima D</dt><dd>{status(overall)}</dd></div></dl>
      <p>D has no calibrated p-value, confidence interval or selection label here. Its neutral variance assumes constant-size, random single-population sampling and infinite sites without recombination. A supplied alignment cannot establish these assumptions.</p>
      <Spectrum row={overall} />
      <label>Window plot metric<select value={metric} onChange={event => setMetric(event.target.value as 'pi' | 'D')}><option value="pi">Nucleotide diversity per retained site</option><option value="D">Conditional Tajima D</option></select></label>
      <WindowPlot windows={rows} metric={metric} />
      <div style={{ overflowX: 'auto' }}><table style={{ width: '100%', textAlign: 'left', fontSize: '.85rem' }} aria-label="All diversity windows">
        <caption>Original alignment columns, 1-based inclusive · all {rows.length} windows available in exports</caption>
        <thead><tr><th>Window</th><th>Columns</th><th>Retained / selected</th><th>Missing</th><th>Multiallelic / excluded</th><th>S</th><th>π per site</th><th>θ per site</th><th>Tajima D / status</th></tr></thead>
        <tbody>{rows.slice(currentPage * 50, (currentPage + 1) * 50).map((row, index) => <tr key={row.start}><th scope="row">{currentPage * 50 + index + 1}</th>
          <td>{row.start + 1}–{row.end}</td><td>{row.retainedColumns} / {row.selectedColumns}</td><td>{row.missingColumns}</td><td>{row.multiallelicColumns} / {row.excludedMultiallelicColumns}</td>
          <td>{row.segregatingSites}</td><td>{number(row.nucleotideDiversity)}</td><td>{number(row.wattersonThetaPerSite)}</td><td>{status(row)}</td></tr>)}</tbody>
      </table></div>
      <div style={actions}><button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous diversity windows</button>
        <span>Page {currentPage + 1} of {pages}</span><button type="button" disabled={currentPage + 1 >= pages} onClick={() => setPage(currentPage + 1)}>Next diversity windows</button></div>
      <details><summary>Exact sampling, site policies and scientific limitations</summary><p>{shown.input.sampling.description}</p>
        <p>Accepted missing policy: complete-column. Accepted multiallelic policy: {shown.options.multiallelic}. Whole-interval estimates pool counts; they are not averages of window estimates.</p>
        <ul>{result.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul></details>
      <AnalysisRecordDetails record={shown.record} />
    </section>}
  </section>;
}
