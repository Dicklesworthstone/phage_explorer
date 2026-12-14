/** Sample comparisons share the existing local dataset, worker and saved-result lifecycle. */
import React, { useEffect, useId, useMemo, useState } from 'react';
import { serializeAnalysisRecord, type AnalysisRecord } from '../../../../core/src/analysis-result';
import { exportAbundanceComparisonTsv, type AbundanceComparisonOptions,
  type AbundanceComparisonResult, type AbundanceHellingerOrdination } from '../../../../core/src/analysis/abundance-comparison';
import type { AbundanceRequest, AbundanceWorkResult } from '../../workers/abundance-runtime';
import { downloadString } from '../../utils/export';
import { AnalysisRecordDetails } from './primitives/OverlayProvenance';

const numeric = (value: number | null) => value === null ? 'Unavailable' : value.toPrecision(6);
const label = (value: string | number | null) => value === null ? 'Not selected' : JSON.stringify(value);
const PAGE_SIZE = 50;
const tableStyle: React.CSSProperties = { width: '100%', textAlign: 'left', borderSpacing: '.5rem' };

/** Display accepted scores only. Changing the selected sample or axis pair never
 * refits the model or changes the complete values retained by the export. */
export function AbundanceOrdinationView({ ordination, assignments }: {
  ordination: AbundanceHellingerOrdination; assignments: AbundanceComparisonResult['assignments'];
}): React.ReactElement {
  const plotId = useId();
  const [selectedSample, setSelectedSample] = useState(ordination.sampleOrder[0] ?? '');
  const [axisChoice, setAxisChoice] = useState('0,1');
  const pairs = ordination.dimensions === 3 ? [[0, 1], [0, 2], [1, 2]] : [[0, 1]];
  const [axisX, axisY] = pairs.find(pair => pair.join(',') === axisChoice) ?? pairs[0];
  const selectedIndex = Math.max(0, ordination.sampleOrder.indexOf(selectedSample));
  const selected = ordination.sampleOrder[selectedIndex];
  const assigned = new Map(assignments.map(row => [row.sample, row]));
  const groupLabels = [...new Set(ordination.sampleOrder.map(sample => label(assigned.get(sample)?.group ?? null)))];
  const groupIndex = (sample: string) => groupLabels.indexOf(label(assigned.get(sample)?.group ?? null));
  const color = (index: number) => `hsl(${(index * 137.508 + 215) % 360} 65% 52%)`;
  const fraction = (axis: number) => ordination.explainedInertia[axis] === null ? 'inertia unavailable'
    : `${(100 * ordination.explainedInertia[axis]!).toFixed(2)}% inertia`;
  const axisLabel = (axis: number) => `Hellinger PC${axis + 1} (${fraction(axis)})`;
  const plot = { left: 76, top: 32, width: 520, height: 320 };
  const centerX = plot.left + plot.width / 2, centerY = plot.top + plot.height / 2;
  // One shared coordinate scale preserves distances within the displayed plane.
  // A zero axis stays zero instead of being expanded into apparent variation.
  const perPixel = Math.max(...ordination.coordinates.map(row => Math.max(Math.abs(row[axisX]) / (plot.width / 2),
    Math.abs(row[axisY]) / (plot.height / 2))));
  const scale = perPixel > 0 ? 0.9 / perPixel : 1;
  const x = (value: number) => centerX + value * scale, y = (value: number) => centerY - value * scale;
  const ticks = [-1, -.5, 0, .5, 1];
  const displayedInertia = ordination.totalInertia > 0
    ? (ordination.axisInertia[axisX] + ordination.axisInertia[axisY]) / ordination.totalInertia : null;
  return <section aria-label="Accepted Hellinger ordination">
    <h4>Hellinger PCA of sample composition</h4>
    <p>Square-root sample-relative abundances, centered across samples without scaling taxon features.
      {' '}{ordination.sampleOrder.length} samples × {ordination.featureOrder.length} retained taxa; {ordination.dimensions} recorded axes.</p>
    {ordination.status === 'no-variation' ? <p role="status">No between-sample composition variation remains.
      Every coordinate is zero; explained inertia is unavailable. Coincident samples are not plotted as separate structure.</p> : <>
      <label>Community ordination axis pair <select aria-label="Community ordination axis pair" value={axisChoice}
        onChange={event => setAxisChoice(event.target.value)} style={{ minHeight: 44 }}>
        {pairs.map(pair => <option key={pair.join(',')} value={pair.join(',')}>PC{pair[0] + 1} / PC{pair[1] + 1}</option>)}
      </select></label>
      <svg viewBox="0 0 640 425" role="group" aria-labelledby={plotId + '-title'} aria-describedby={plotId + '-description'}
        data-testid="community-ordination-plot" style={{ display: 'block', width: '100%', maxWidth: 720, height: 'auto' }}>
        <title id={plotId + '-title'}>Accepted Hellinger PCA sample plot</title>
        <desc id={plotId + '-description'}>Select a sample point with Enter, Space or a pointer, or use the sample selector and complete coordinate table below.
          The axes have equal coordinate scales. This plane may omit variation present in the full Hellinger distance matrix.</desc>
        {ticks.map(tick => {
          const horizontal = tick * plot.width / 2, vertical = tick * plot.height / 2;
          return <g key={tick} aria-hidden="true">
            <line x1={centerX + horizontal} x2={centerX + horizontal} y1={plot.top} y2={plot.top + plot.height}
              stroke="currentColor" opacity={tick === 0 ? .6 : .15} />
            <line x1={plot.left} x2={plot.left + plot.width} y1={centerY - vertical} y2={centerY - vertical}
              stroke="currentColor" opacity={tick === 0 ? .6 : .15} />
            <text x={centerX + horizontal} y={plot.top + plot.height + 20} fill="currentColor" textAnchor="middle" fontSize={11}>{(horizontal / scale).toPrecision(3)}</text>
            <text x={plot.left - 8} y={centerY - vertical + 4} fill="currentColor" textAnchor="end" fontSize={11}>{(vertical / scale).toPrecision(3)}</text>
          </g>;
        })}
        <text x={centerX} y={405} fill="currentColor" textAnchor="middle" fontSize={13}>{axisLabel(axisX)}</text>
        <text transform={`translate(17 ${centerY}) rotate(-90)`} fill="currentColor" textAnchor="middle" fontSize={13}>{axisLabel(axisY)}</text>
        {ordination.sampleOrder.map((sample, index) => <circle key={sample} data-sample={sample}
          cx={x(ordination.coordinates[index][axisX])} cy={y(ordination.coordinates[index][axisY])}
          r={sample === selected ? 7 : 5} fill={color(groupIndex(sample))} stroke="currentColor" strokeWidth={sample === selected ? 2.5 : 1}
          role="button" tabIndex={0} aria-pressed={sample === selected}
          aria-label={`Select sample ${sample}; group ${label(assigned.get(sample)?.group ?? null)}; PC${axisX + 1} ${numeric(ordination.coordinates[index][axisX])}; PC${axisY + 1} ${numeric(ordination.coordinates[index][axisY])}`}
          onClick={() => setSelectedSample(sample)} onKeyDown={event => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedSample(sample); }
          }} style={{ cursor: 'pointer' }}><title>{sample}</title></circle>)}
      </svg>
      <ul aria-label="Ordination group labels" style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', paddingLeft: '1.2rem' }}>
        {groupLabels.map((group, index) => <li key={group}><span aria-hidden="true" style={{ color: color(index) }}>● </span>{group}</li>)}
      </ul>
      <p>Displayed axes retain {displayedInertia === null ? 'unavailable' : (100 * displayedInertia).toFixed(2) + '%'} of total Hellinger inertia.
        Distances on two axes are projections; use the complete sample distance matrix for full Hellinger distances. Group labels are descriptive.</p>
    </>}
    <label>Inspect ordination sample <select aria-label="Inspect ordination sample" value={selected}
      onChange={event => setSelectedSample(event.target.value)} style={{ minHeight: 44, maxWidth: '100%' }}>
      {ordination.sampleOrder.map(sample => <option key={sample} value={sample}>{sample}</option>)}
    </select></label>
    <p role="status" data-testid="community-ordination-selected">Selected sample: {selected} · group {label(assigned.get(selected)?.group ?? null)}.
      {' '}{ordination.coordinates[selectedIndex].map((value, axis) => `PC${axis + 1}: ${numeric(value)}`).join(' · ')}</p>
    <p>Total Hellinger inertia: {numeric(ordination.totalInertia)}; residual inertia outside all {ordination.dimensions} recorded axes: {numeric(ordination.residualInertia)}.
      Exports retain the complete accepted ordination, including taxon loadings and solver settings.</p>
    <div style={{ overflowX: 'auto' }}><table style={tableStyle}>
      <caption>All accepted Hellinger PCA coordinates</caption>
      <thead><tr><th scope="col">Sample</th><th scope="col">Group (typed label)</th>
        {Array.from({ length: ordination.dimensions }, (_, axis) => <th scope="col" key={axis}>{axisLabel(axis)}</th>)}
      </tr></thead><tbody>{ordination.sampleOrder.map((sample, index) => <tr key={sample} data-testid="community-ordination-coordinate">
        <th scope="row"><button type="button" aria-pressed={sample === selected} onClick={() => setSelectedSample(sample)} style={{ minHeight: 44 }}>{sample}</button></th>
        <td>{label(assigned.get(sample)?.group ?? null)}</td>{ordination.coordinates[index].map((value, axis) => <td key={axis}>{numeric(value)}</td>)}
      </tr>)}</tbody>
    </table></div>
  </section>;
}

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
    {result.ordination && <AbundanceOrdinationView key={record.resultId} ordination={result.ordination} assignments={result.assignments} />}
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
  const [ordinationDimensions, setOrdinationDimensions] = useState<'' | '2' | '3'>(() => String(accepted.comparison?.options.ordinationDimensions ?? '') as '' | '2' | '3');
  const [error, setError] = useState<string | null>(null), [page, setPage] = useState(0);
  useEffect(() => {
    const options = accepted.comparison?.options;
    setGroupField(options?.groupField ?? ''); setPermutationBlock(options?.permutationBlock ?? '');
    setOrdinationDimensions(String(options?.ordinationDimensions ?? '') as '' | '2' | '3');
    setPermutations(String(options?.permutations ?? 199)); setSeed(String(options?.seed ?? 42)); setPage(0); setError(null);
  }, [accepted]);
  const fields = [...new Set(accepted.dataset.metadata.flatMap(row => Object.keys(row).filter(field => field !== 'sampleId')))].sort();
  const options: AbundanceComparisonOptions = { groupField: groupField || null, permutationBlock: permutationBlock || null,
    permutations: permutations.trim() ? Number(permutations) : NaN, seed: seed.trim() ? Number(seed) : NaN,
    ...(ordinationDimensions ? { ordinationMetric: 'hellinger' as const, ordinationDimensions: Number(ordinationDimensions) as 2 | 3 } : {}) };
  const result = accepted.comparison, record = result ? accepted.record : null;
  const dirty = result && [...new Set([...Object.keys(options), ...Object.keys(result.options)])]
    .some(key => result.options[key as keyof AbundanceComparisonOptions] !== options[key as keyof AbundanceComparisonOptions]);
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
          <label>Community ordination<select aria-label="Community ordination" value={ordinationDimensions}
            style={{ display: 'block', minHeight: 44, width: '100%' }} onChange={event => setOrdinationDimensions(event.target.value as '' | '2' | '3')}>
            <option value="">None (distances and optional group test)</option>
            <option value="2">Hellinger PCA: 2 axes</option><option value="3">Hellinger PCA: 3 axes</option>
          </select></label>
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
        <p>Optional ordination fits PCA to square-root sample-relative abundances with centered, unscaled taxon features.
          It summarizes composition variation; it is separate from the group test. Three recorded axes can be inspected as selectable two-axis projections.</p>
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
