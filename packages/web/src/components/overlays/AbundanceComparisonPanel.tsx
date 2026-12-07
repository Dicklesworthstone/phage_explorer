/** Sample comparisons share the existing local dataset, worker and saved-result lifecycle. */
import React, { useEffect, useMemo, useState } from 'react';
import { serializeAnalysisRecord, type AnalysisRecord } from '../../../../core/src/analysis-result';
import { exportAbundanceComparisonTsv, type AbundanceComparisonOptions,
  type AbundanceComparisonResult } from '../../../../core/src/analysis/abundance-comparison';
import type { AbundanceRequest, AbundanceWorkResult } from '../../workers/abundance-runtime';
import { downloadString } from '../../utils/export';
import { AnalysisRecordDetails } from './primitives/OverlayProvenance';

const numeric = (value: number | null) => value === null ? 'Unavailable' : value.toPrecision(6);
const label = (value: string | number | null) => value === null ? 'Not selected' : JSON.stringify(value);
const PAGE_SIZE = 50;
const tableStyle: React.CSSProperties = { width: '100%', textAlign: 'left', borderSpacing: '.5rem' };

export function AbundanceComparisonResults({ result, record, page = 0, onPageChange }: {
  result: AbundanceComparisonResult; record: AnalysisRecord; page?: number; onPageChange?: (page: number) => void;
}): React.ReactElement {
  const pairs = useMemo(() => {
    const rows: Array<{ i: number; j: number }> = [];
    for (let i = 0; i < result.samples.length; i++) for (let j = i + 1; j < result.samples.length; j++) rows.push({ i, j });
    return rows;
  }, [result]);
  const pages = Math.max(1, Math.ceil(pairs.length / PAGE_SIZE)), current = Math.max(0, Math.min(page, pages - 1));
  return <section aria-label="Accepted community comparison" data-result-id={record.resultId}>
    <h4>{record.inputs[0].source === 'demo' ? 'SYNTHETIC COMMUNITY COMPARISON' : 'USER-SUPPLIED COMMUNITY COMPARISON'}</h4>
    <p>{result.samples.length} retained samples × {result.taxa.length} taxa. Each sample is normalized by its own observed total.
      No missing cell or pseudocount enters either distance matrix.</p>
    <p>Grouping field: {result.options.groupField ?? 'none (distances only)'}. Permutation block: {result.options.permutationBlock ?? 'none (unrestricted)'}.</p>
    <p role="status">{result.test.status === 'estimated' ? 'Hellinger one-way PERMANOVA computed.' : result.test.reason}</p>
    <div style={{ overflowX: 'auto' }}><table style={tableStyle}>
      <caption>Hellinger variation and group comparison</caption>
      <thead><tr><th scope="col">Component</th><th scope="col">Sum of squares</th><th scope="col">Degrees of freedom</th></tr></thead>
      <tbody>
        <tr><th scope="row">Between groups</th><td>{numeric(result.test.betweenSS)}</td><td>{result.test.betweenDf ?? 'Unavailable'}</td></tr>
        <tr><th scope="row">Within groups</th><td>{numeric(result.test.withinSS)}</td><td>{result.test.withinDf ?? 'Unavailable'}</td></tr>
        <tr><th scope="row">Total</th><td>{numeric(result.test.totalSS)}</td><td>{result.samples.length - 1}</td></tr>
      </tbody>
    </table></div>
    <p data-testid="community-test">Pseudo-F: {numeric(result.test.pseudoF)} · R²: {numeric(result.test.rSquared)} ·
      Permutation p: {numeric(result.test.pvalue)}</p>
    {result.permutation && <p>{result.permutation.mode} · {result.permutation.used} evaluated assignments ·
      {` ${result.permutation.assignmentsPossible} distinct possible assignments (including the observed one)`} ·
      {` ${result.permutation.extreme ?? 'Unavailable'} at least as extreme`}.
      {result.permutation.mode === 'monte-carlo' && ' Uniform seeded draws with replacement; p = (extreme + 1)/(draws + 1).'}</p>}
    <p>Group differences in dispersion can affect this test. The summaries below do not establish equal dispersion,
      and this comparison does not establish an ecological mechanism or causal effect.</p>
    {result.groups.length > 0 && <div style={{ overflowX: 'auto' }}><table style={tableStyle}>
      <caption>Descriptive Hellinger distances to each group centroid</caption>
      <thead><tr><th scope="col">Group (typed label)</th><th scope="col">Samples</th><th scope="col">Mean distance</th><th scope="col">RMS distance</th></tr></thead>
      <tbody>{result.groups.map((group, i) => <tr key={i}><th scope="row">{label(group.value)}</th><td>{group.samples.length}</td>
        <td>{numeric(group.meanDistanceToCentroid)}</td><td>{numeric(group.rmsDistanceToCentroid)}</td></tr>)}</tbody>
    </table></div>}
    <details><summary>Sample assignments and dispersion ({result.assignments.length})</summary>
      <div style={{ overflowX: 'auto' }}><table style={tableStyle}>
        <thead><tr><th scope="col">Sample</th><th scope="col">Group</th><th scope="col">Block</th><th scope="col">Distance to centroid</th></tr></thead>
        <tbody>{result.assignments.map(row => <tr key={row.sample}><th scope="row">{row.sample}</th><td>{label(row.group)}</td>
          <td>{label(row.block)}</td><td>{numeric(row.distanceToCentroid)}</td></tr>)}</tbody>
      </table></div>
    </details>
    <h4>Sample distance pairs</h4>
    <p>Bray–Curtis uses relative abundances (0–1). Hellinger uses square-root relative abundances (0–√2).
      Only Hellinger enters the group test. Exports contain both complete symmetric matrices, including their zero diagonals.</p>
    <div style={{ overflowX: 'auto' }}><table style={tableStyle}>
      <thead><tr><th scope="col">Sample A</th><th scope="col">Sample B</th><th scope="col">Bray–Curtis</th><th scope="col">Hellinger</th></tr></thead>
      <tbody>{pairs.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE).map(({ i, j }) => <tr key={`${i}:${j}`} data-testid="community-distance">
        <th scope="row">{result.samples[i]}</th><td>{result.samples[j]}</td><td>{numeric(result.distances.brayCurtis[i][j])}</td>
        <td>{numeric(result.distances.hellinger[i][j])}</td></tr>)}</tbody>
    </table></div>
    <p>Distance pairs {current * PAGE_SIZE + 1}–{Math.min((current + 1) * PAGE_SIZE, pairs.length)} of {pairs.length}.</p>
    <button type="button" disabled={current === 0 || !onPageChange} onClick={() => onPageChange?.(current - 1)}>Previous distance pairs</button>
    <button type="button" disabled={current === pages - 1 || !onPageChange} onClick={() => onPageChange?.(current + 1)}>Next distance pairs</button>
    <details><summary>Excluded samples and taxa</summary>
      <p>{result.exclusions.samples.length ? result.exclusions.samples.map(row => `${row.id}: ${row.reason}`).join('; ') : 'No samples excluded.'}</p>
      <p>{result.exclusions.taxa.length ? `Taxa with no positive retained observation: ${result.exclusions.taxa.join(', ')}` : 'No taxa excluded.'}</p>
    </details>
    <details><summary>Assumptions and supported interpretation</summary>{result.warnings.map(warning => <p key={warning}>{warning}</p>)}</details>
    <AnalysisRecordDetails record={record} />
  </section>;
}

export function AbundanceComparisonPanel({ accepted, disabled, run }: {
  accepted: AbundanceWorkResult; disabled: boolean; run: (request: AbundanceRequest) => Promise<unknown>;
}): React.ReactElement {
  const [groupField, setGroupField] = useState(''), [permutationBlock, setPermutationBlock] = useState('');
  const [permutations, setPermutations] = useState('199'), [seed, setSeed] = useState('42');
  const [error, setError] = useState<string | null>(null), [page, setPage] = useState(0);
  useEffect(() => {
    const options = accepted.comparison?.options;
    setGroupField(options?.groupField ?? ''); setPermutationBlock(options?.permutationBlock ?? '');
    setPermutations(String(options?.permutations ?? 199)); setSeed(String(options?.seed ?? 42)); setPage(0); setError(null);
  }, [accepted]);
  const fields = [...new Set(accepted.dataset.metadata.flatMap(row => Object.keys(row).filter(field => field !== 'sampleId')))].sort();
  const options: AbundanceComparisonOptions = { groupField: groupField || null, permutationBlock: permutationBlock || null,
    permutations: permutations.trim() ? Number(permutations) : NaN, seed: seed.trim() ? Number(seed) : NaN };
  const result = accepted.comparison, record = result ? accepted.record : null;
  const dirty = result && Object.entries(options).some(([key, value]) => result.options[key as keyof AbundanceComparisonOptions] !== value);
  const save = (format: 'json' | 'tsv') => {
    if (!record) return;
    try {
      downloadString(format === 'json' ? serializeAnalysisRecord(record) : exportAbundanceComparisonTsv(record),
        `community-comparison.${format}`, format === 'json' ? 'application/json' : 'text/tab-separated-values');
      setError(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Community comparison export failed.'); }
  };
  return <section aria-label="Community composition comparison">
    <h3>Compare sample communities</h3>
    <p>Compute distances between complete, nonempty samples. To compare habitats or treatments, attach sample metadata above
      and explicitly choose its grouping field. At least two samples per group are required for the optional Hellinger test.</p>
    <form onSubmit={event => { event.preventDefault(); setError(null); void run({ kind: 'compare', dataset: accepted.dataset, options }); }}>
      <fieldset disabled={disabled}>
        <legend>Community comparison parameters</legend>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '.75rem' }}>
          <label>Community grouping field<select aria-label="Community grouping field" value={groupField}
            style={{ display: 'block', minHeight: 44, width: '100%' }} onChange={event => {
              setGroupField(event.target.value); if (!event.target.value) setPermutationBlock('');
            }}><option value="">Distances only (no group test)</option>{fields.map(field => <option key={field} value={field}>{field}</option>)}</select></label>
          <label>Community permutation block<select aria-label="Community permutation block" value={permutationBlock} disabled={!groupField}
            style={{ display: 'block', minHeight: 44, width: '100%' }} onChange={event => setPermutationBlock(event.target.value)}>
            <option value="">Unrestricted sample units</option>{fields.map(field => <option key={field} value={field}>{field}</option>)}</select></label>
          <label>Community permutation draws<input aria-label="Community permutation draws" type="number" required min={19} max={999} step={1}
            value={permutations} onChange={event => setPermutations(event.target.value)} style={{ display: 'block', minHeight: 44, width: '100%' }} /></label>
          <label>Community permutation seed<input aria-label="Community permutation seed" type="number" required min={0} max={0xffffffff} step={1}
            value={seed} onChange={event => setSeed(event.target.value)} style={{ display: 'block', minHeight: 44, width: '100%' }} /></label>
        </div>
        <p>{permutationBlock ? 'Labels are shuffled only within declared blocks. This requires within-block exchangeability; no covariate or time-order model is fitted.'
          : 'Unrestricted permutations require exchangeable sample units. Repeated or correlated samples need an appropriate design.'}</p>
        <button type="submit">Compare communities</button>
      </fieldset>
    </form>
    {dirty && <p>Draft comparison edits are not applied. Current results and exports retain the accepted parameters.</p>}
    {error && <p role="alert">{error}</p>}
    {result && record && <>
      <button type="button" onClick={() => save('json')}>Export community comparison JSON</button>
      <button type="button" onClick={() => save('tsv')}>Export full community comparison TSV</button>
      <AbundanceComparisonResults result={result} record={record} page={page} onPageChange={setPage} />
    </>}
  </section>;
}
