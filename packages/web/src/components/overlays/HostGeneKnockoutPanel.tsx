import React, { useEffect, useId, useMemo, useState } from 'react';
import { inspectHostGeneRules, resolveHostGeneOptions, resolveHostGeneInteractionOptions, exportHostGeneInteractionsTsv,
  type HostGeneOptions, type HostGeneInteractionResult } from '../../../../core/src/analysis/host-gene-knockout';
import type { HostFluxScenario } from '../../../../core/src/analysis/host-metabolism';
import type { HostMetabolismSession, HostMetabolismWork } from '../../workers/HostMetabolismSession';
import { AnalysisRecordDetails } from './primitives/OverlayProvenance';
import { downloadString } from '../../utils/export';

const number = (value: number | null | undefined) => value === null || value === undefined ? 'Unavailable' : value.toPrecision(7);
const flux = (scenario: HostFluxScenario, id: string) => Object.hasOwn(scenario.fluxes, id) ? scenario.fluxes[id] : undefined;
const range = (scenario: HostFluxScenario, id: string) => {
  const r = scenario.ranges.find(item => item.reactionId === id);
  return r ? `${number(r.minimum.value)} … ${number(r.maximum.value)} (${r.minimum.status}/${r.maximum.status})` : 'Not requested';
};

/** Uses the same accepted model and cancellation owner as imports and manual-bound scenarios. */
export function HostGeneKnockoutPanel({ accepted, session, busy }: {
  accepted: HostMetabolismWork; session: HostMetabolismSession; busy: boolean;
}): React.ReactElement {
  const id = useId();
  const [genes, setGenes] = useState<string[]>([]), [mode, setMode] = useState<HostGeneOptions['mode'] | 'pairs'>('joint');
  const [reference, setReference] = useState(''), [variability, setVariability] = useState<string[]>([]), [loss, setLoss] = useState('0');
  const [lossThreshold, setLossThreshold] = useState('0.01');
  const [selected, setSelected] = useState(0), [error, setError] = useState<string | null>(null);
  const preview = useMemo(() => {
    try { return { value: inspectHostGeneRules(accepted.input), error: null }; }
    catch (cause) { return { value: null, error: cause instanceof Error ? cause.message : String(cause) }; }
  }, [accepted.input]);
  const result = accepted.geneResult, interactions = accepted.interactionResult;
  useEffect(() => {
    const options = interactions?.options ?? result?.options;
    setGenes(options?.genes ?? []); setMode(interactions ? 'pairs' : result?.options.mode ?? 'joint'); setReference(options?.reference ?? '');
    setVariability(options?.variability ?? []); setLoss(String(options?.objectiveLoss ?? 0)); setSelected(0); setError(null);
    setLossThreshold(String(interactions?.options.lossThreshold ?? 0.01));
  }, [accepted]);
  const run = result?.runs[selected] ?? result?.runs[0];
  const dirty = result && (JSON.stringify(genes) !== JSON.stringify(result.options.genes) || mode !== result.options.mode || reference !== result.options.reference
    || JSON.stringify(variability) !== JSON.stringify(result.options.variability) || loss !== String(result.options.objectiveLoss));
  const pairDirty = interactions && (mode !== 'pairs' || JSON.stringify(genes) !== JSON.stringify(interactions.options.genes) || reference !== interactions.options.reference
    || JSON.stringify(variability) !== JSON.stringify(interactions.options.variability) || loss !== String(interactions.options.objectiveLoss) || lossThreshold !== String(interactions.options.lossThreshold));
  const pairScenarioCount = 1 + genes.length + genes.length * (genes.length - 1) / 2;
  return <section aria-label="Model gene knockout experiments" style={{ display: 'grid', gap: '.75rem' }}>
    <h4>Model-gene knockout experiments</h4>
    <p>Evaluate the supplied AND/OR gene–reaction rules. Unselected genes are assumed functional; inactive reactions receive bounds [0, 0], including reverse flux.
      This overrides any forced flux for those reactions. No genes are physically edited. These are conditional model experiments, not measured essentiality or AMG predictions.</p>
    {preview.error ? <p>Gene-rule analysis unavailable: {preview.error} Manual reaction-bound analysis remains available.</p> : <>
      <p>{preview.value!.genes.length} declared model genes; {preview.value!.unassociatedReactions.length} reactions lack a gene rule and will not be disabled by gene deletion.</p>
      <form onSubmit={event => {
        event.preventDefault();
        try {
          if (!loss.trim()) throw new Error('Supply an objective-loss value.');
          if (mode === 'pairs') {
            if (!lossThreshold.trim()) throw new Error('Supply a relative objective-loss threshold.');
            const options = resolveHostGeneInteractionOptions({ genes, reference, variability, objectiveLoss: Number(loss), lossThreshold: Number(lossThreshold) });
            setError(null); void session.run({ kind: 'interactions', input: accepted.input, options });
          } else {
            const options = resolveHostGeneOptions({ genes, mode, reference, variability, objectiveLoss: Number(loss) });
            setError(null); void session.run({ kind: 'knockout', input: accepted.input, options });
          }
        } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
      }}><fieldset disabled={busy} style={{ display: 'grid', gap: '.5rem' }}><legend>Gene-deletion draft</legend>
        <label htmlFor={`${id}-genes`}>Knockout model gene IDs (up to 32)</label>
        <select id={`${id}-genes`} multiple size={8} value={genes} onChange={event => setGenes(Array.from(event.target.selectedOptions, option => option.value))}>
          {preview.value!.genes.map(g => <option key={g.id} value={g.id}>{g.id} — {g.reactionIds.length} associated reactions</option>)}
        </select>
        <label htmlFor={`${id}-mode`}>Gene-deletion mode</label><select id={`${id}-mode`} value={mode} onChange={event => setMode(event.target.value as typeof mode)}>
          <option value="joint">Delete selected genes together</option><option value="single">Screen separate single-gene deletions</option>
          <option value="pairs">Screen all selected gene pairs</option>
        </select>
        {mode === 'pairs' && <>
          <p>Select 2–22 model genes. The complete screen contains one baseline, {genes.length} singles and {genes.length * (genes.length - 1) / 2} pairs;
            at most {pairScenarioCount * (1 + 2 * variability.length)} LP solves with these flux ranges (limit 256). Identical inactive reactions can reuse a solve. No pairs are truncated.</p>
          <label htmlFor={`${id}-threshold`}>Relative pair objective-loss threshold</label>
          <input id={`${id}-threshold`} required type="number" min={0} max={1} step="any" value={lossThreshold} onChange={event => setLossThreshold(event.target.value)} />
          <p>A conditional loss is reported when both single-deletion objective ratios exceed the accepted threshold plus numerical tolerance and the pair ratio is at or below it.
            The pair contrast subtracts the product of single ratios from the pair ratio. Neither is measured fitness or biological synthetic lethality.</p>
        </>}
        <label htmlFor={`${id}-reference`}>Gene-deletion source or what-if assumption</label>
        <input id={`${id}-reference`} required maxLength={2000} value={reference} onChange={event => setReference(event.target.value)} />
        <label htmlFor={`${id}-ranges`}>Knockout flux-range reactions</label><select id={`${id}-ranges`} multiple value={variability} onChange={event => setVariability(Array.from(event.target.selectedOptions, option => option.value))}>
          {accepted.network.reactions.map(r => <option key={r.id} value={r.id}>{r.id}</option>)}
        </select>
        <label htmlFor={`${id}-loss`}>Knockout allowed absolute objective loss</label><input id={`${id}-loss`} required type="number" min={0} max={1000000} step="any" value={loss} onChange={event => setLoss(event.target.value)} />
        <p>Up to 256 LP solves per experiment. Single mode is not cumulative. Ranges describe alternative optima, not confidence intervals.
          The manual reaction-change draft above is not applied to this separate experiment.</p>
        {dirty && <p>Gene-deletion draft changes are not applied. Exports retain the accepted experiment.</p>}
        {pairDirty && <p>Gene-pair draft changes are not applied. Exports retain the accepted experiment.</p>}
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={mode === 'pairs' ? genes.length < 2 : !genes.length}>{mode === 'pairs' ? 'Run gene pair interaction screen' : 'Run gene knockout experiments'}</button>
      </fieldset></form>
    </>}
    {result && run && accepted.record && <section data-testid="host-gene-result" data-result-id={accepted.record.resultId}>
      <h4>Accepted gene-deletion results</h4>
      <p data-testid="host-gene-baseline">Baseline: {result.baseline.status} / {number(result.baseline.objective)} {accepted.input.source.objectiveUnits}.</p>
      <p>Accepted mode: {result.options.mode}; source/assumption: {result.options.reference}. Export with “Export accepted host experiment” above.</p>
      <table aria-label="Gene-deletion scenario outcomes"><thead><tr><th>Deleted genes</th><th>Disabled reactions</th><th>Solver status</th><th>Objective</th><th>Difference</th><th>Objective / baseline</th><th>No associations</th></tr></thead>
        <tbody>{result.runs.map((row,i) => <tr key={i}><td>{row.genes.join(', ')}</td><td>{row.disabled.length}</td><td>{row.scenario.status}</td>
          <td>{number(row.scenario.objective)}</td><td>{number(row.objectiveDelta)}</td><td>{number(row.relativeObjective)}</td><td>{row.unassociatedGenes.join(', ') || 'None'}</td></tr>)}</tbody></table>
      <label htmlFor={`${id}-run`}>Inspect knockout scenario</label><select id={`${id}-run`} value={Math.min(selected, result.runs.length-1)} onChange={event => setSelected(Number(event.target.value))}>
        {result.runs.map((row,i) => <option key={i} value={i}>{row.genes.join(' + ')}</option>)}
      </select>
      <p>Scenario objective floor: {number(run.scenario.objectiveFloor)}; numerical slack: {number(run.scenario.objectiveSlack)}.
        Max balance residual: {number(run.scenario.certificate?.maxBalanceResidual)}; bound violation: {number(run.scenario.certificate?.maxBoundViolation)}; objective residual: {number(run.scenario.certificate?.objectiveResidual)}.</p>
      <details><summary>Disabled rules and overridden bounds ({run.disabled.length})</summary><table aria-label="Disabled gene reaction rules"><thead><tr><th>Reaction</th><th>Original rule</th><th>Previous medium bounds</th><th>New bounds</th></tr></thead>
        <tbody>{run.disabled.map(r => <tr key={r.reactionId}><td>{r.reactionId}</td><td>{r.rule}</td><td>{r.previousLowerBound} … {r.previousUpperBound}</td><td>0 … 0</td></tr>)}</tbody></table></details>
      <details><summary>Reaction fluxes and requested ranges</summary><div style={{ overflowX: 'auto' }}><table aria-label="Knockout fluxes and ranges"><thead><tr><th>Reaction</th><th>Baseline point</th><th>Knockout point</th><th>Baseline range</th><th>Knockout range</th></tr></thead><tbody>
        {accepted.network.reactions.map(r => <tr key={r.id}><td>{r.id}</td><td>{number(flux(result.baseline,r.id))}</td><td>{number(flux(run.scenario,r.id))}</td><td>{range(result.baseline,r.id)}</td><td>{range(run.scenario,r.id)}</td></tr>)}
      </tbody></table></div></details>
      {result.warnings.map(warning => <p key={warning}>{warning}</p>)}
      <AnalysisRecordDetails record={accepted.record} />
    </section>}
    {interactions && accepted.record && <HostGeneInteractionResults key={accepted.record.resultId} accepted={accepted} result={interactions} busy={busy} />}
  </section>;
}

function HostGeneInteractionResults({ accepted, result, busy }: { accepted: HostMetabolismWork; result: HostGeneInteractionResult; busy: boolean }): React.ReactElement {
  const id = useId(), [selected, setSelected] = useState(0), [sort, setSort] = useState<'interaction' | 'objective' | 'genes'>('interaction');
  const [exportError, setExportError] = useState<string | null>(null);
  const record = accepted.record!, baseline = result.scenarios[0].scenario;
  const ordered = useMemo(() => result.pairs.map((pair, index) => ({ pair, index })).sort((a, b) => {
    if (sort === 'genes') return a.index - b.index;
    const av = sort === 'interaction' ? a.pair.interaction : a.pair.relativeObjective;
    const bv = sort === 'interaction' ? b.pair.interaction : b.pair.relativeObjective;
    return av === null ? bv === null ? a.index - b.index : 1 : bv === null ? -1 : av - bv || a.index - b.index;
  }), [result, sort]);
  const pair = result.pairs[selected], a = result.singles[pair.singleA], b = result.singles[pair.singleB];
  const together = result.scenarios[pair.scenarioIndex], singleA = result.scenarios[a.scenarioIndex].scenario, singleB = result.scenarios[b.scenarioIndex].scenario;
  return <section data-testid="host-gene-interaction-result" data-result-id={record.resultId} style={{ display: 'grid', gap: '.75rem' }}>
    <h4>Accepted model-gene pair interactions</h4>
    <p data-testid="host-gene-interaction-baseline">Baseline: {baseline.status} / {number(baseline.objective)} {accepted.input.source.objectiveUnits}.</p>
    <p>Accepted source/assumption: {result.options.reference}. Relative loss threshold: {number(result.options.lossThreshold)}.
      {result.pairs.length} pairs; {result.pairs.filter(row => row.interaction !== null).length} with available interactions;
      {' '}{result.pairs.filter(row => row.syntheticLoss === true).length} conditional objective-loss pairs.</p>
    <p>{result.work.requestedScenarios} requested scenarios; {result.work.uniqueScenarios} distinct inactive-reaction sets; {result.work.cachedScenarios} reused scenarios;
      {' '}{result.work.lpSolves} LP solves, within the accepted upper bound of {result.work.lpSolveUpperBound}. Reuse retains every requested pair.</p>
    <button type="button" disabled={busy} onClick={() => {
      try { downloadString(exportHostGeneInteractionsTsv(record), 'host-gene-interactions.tsv', 'text/tab-separated-values'); setExportError(null); }
      catch (cause) { setExportError(cause instanceof Error ? cause.message : String(cause)); }
    }}>Export accepted gene pair TSV</button>
    {exportError && <p role="alert">{exportError}</p>}
    <label htmlFor={`${id}-sort`}>Order model-gene pairs</label><select id={`${id}-sort`} value={sort} onChange={event => setSort(event.target.value as typeof sort)}>
      <option value="interaction">Most negative interaction first</option><option value="objective">Lowest pair objective ratio first</option><option value="genes">Model gene IDs</option>
    </select>
    <div style={{ overflowX: 'auto' }}><table aria-label="Gene pair interaction outcomes"><thead><tr><th>Deleted genes</th><th>Pair status</th><th>Pair objective</th>
      <th>Single A ratio</th><th>Single B ratio</th><th>Pair ratio</th><th>Multiplicative expectation</th><th>Interaction</th><th>Conditional objective loss</th><th>Unavailable evidence</th></tr></thead>
      <tbody>{ordered.map(({ pair: row, index }) => <tr key={index}>
        <td><button type="button" onClick={() => setSelected(index)} aria-pressed={selected === index}>{row.genes.join(' + ')}</button></td>
        <td>{result.scenarios[row.scenarioIndex].scenario.status}</td><td>{number(result.scenarios[row.scenarioIndex].scenario.objective)}</td>
        <td>{number(result.singles[row.singleA].relativeObjective)}</td><td>{number(result.singles[row.singleB].relativeObjective)}</td><td>{number(row.relativeObjective)}</td>
        <td>{number(row.expectedRelativeObjective)}</td><td>{number(row.interaction)}</td><td>{row.syntheticLoss === null ? 'Unavailable' : row.syntheticLoss ? 'Yes, under model threshold' : 'No, under model threshold'}</td>
        <td>{row.unavailableReasons.join(' ') || 'None'}</td>
      </tr>)}</tbody></table></div>
    <details><summary>All component single-gene deletions</summary><table aria-label="Pair screen single-gene outcomes"><thead><tr><th>Gene</th><th>Solver status</th><th>Objective</th><th>Objective ratio</th><th>Association gaps</th></tr></thead>
      <tbody>{result.singles.map(row => <tr key={row.genes[0]}><td>{row.genes[0]}</td><td>{result.scenarios[row.scenarioIndex].scenario.status}</td>
        <td>{number(result.scenarios[row.scenarioIndex].scenario.objective)}</td><td>{number(row.relativeObjective)}</td><td>{row.unassociatedGenes.join(', ') || 'None'}</td></tr>)}</tbody></table></details>
    <label htmlFor={`${id}-pair`}>Inspect gene pair</label><select id={`${id}-pair`} value={selected} onChange={event => setSelected(Number(event.target.value))}>
      {result.pairs.map((row, i) => <option key={i} value={i}>{row.genes.join(' + ')}</option>)}
    </select>
    <p>Selected pair: {pair.genes.join(' + ')}. Interaction: {number(pair.interaction)}.
      Relative threshold numerical tolerance: {number(pair.lossThresholdTolerance)}; comparison cutoff: {number(pair.lossThresholdTolerance === null ? null : result.options.lossThreshold + pair.lossThresholdTolerance)}.
      The tolerance stabilizes solver roundoff; it is not a confidence interval.</p>
    {pair.unavailableReasons.map(reason => <p key={reason}>{reason}</p>)}
    <details><summary>Selected pair rules, original medium bounds and solver certificates</summary>
      <table aria-label="Pair disabled gene reaction rules"><thead><tr><th>Reaction</th><th>GPR rule</th><th>Previous medium bounds</th><th>New bounds</th></tr></thead>
        <tbody>{together.disabled.map(row => <tr key={row.reactionId}><td>{row.reactionId}</td><td>{row.rule}</td><td>{row.previousLowerBound} … {row.previousUpperBound}</td><td>0 … 0</td></tr>)}</tbody></table>
      {[{ label: 'Baseline', scenario: baseline }, { label: 'Single ' + pair.genes[0], scenario: singleA }, { label: 'Single ' + pair.genes[1], scenario: singleB }, { label: 'Pair', scenario: together.scenario }].map(({ label, scenario }) =>
        <p key={label}>{label}: {scenario.status}; objective {number(scenario.objective)}; objective floor {number(scenario.objectiveFloor)}; numerical slack {number(scenario.objectiveSlack)};
          maximum balance residual {number(scenario.certificate?.maxBalanceResidual)}; bound violation {number(scenario.certificate?.maxBoundViolation)}; objective residual {number(scenario.certificate?.objectiveResidual)}.</p>)}
    </details>
    <details><summary>Selected pair and single-deletion fluxes and ranges</summary><div style={{ overflowX: 'auto' }}><table aria-label="Pair screen component fluxes and ranges"><thead><tr><th>Reaction</th>
      <th>Baseline point / range</th><th>Single {pair.genes[0]} point / range</th><th>Single {pair.genes[1]} point / range</th><th>Pair point / range</th></tr></thead>
      <tbody>{accepted.network.reactions.map(row => <tr key={row.id}><td>{row.id}</td>{[baseline, singleA, singleB, together.scenario].map((scenario, i) =>
        <td key={i}>{number(flux(scenario, row.id))} / {range(scenario, row.id)}</td>)}</tr>)}</tbody></table></div></details>
    <details><summary>Model association gaps ({result.index.unassociatedReactions.length} reactions)</summary><p>{result.index.unassociatedReactions.join(', ') || 'None'}.
      Reactions with empty rules remain available. Genes with no associated reactions do not receive an interaction classification.</p></details>
    {result.warnings.map(warning => <p key={warning}>{warning}</p>)}
    <AnalysisRecordDetails record={record} />
  </section>;
}
