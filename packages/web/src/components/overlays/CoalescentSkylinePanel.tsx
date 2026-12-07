import React, { useEffect, useId, useRef, useState } from 'react';
import { exportSkylineTsv, resolveSkylineOptions, SKYLINE_LIMITS, type SkylineResult } from '../../../../core/src/analysis/coalescent-skyline';
import { serializeAnalysisRecord } from '../../../../core/src/analysis-result';
import { temporalSkylineRequest, type TemporalRequest, type TemporalWorkResult } from '../../workers/TemporalSignalSession';
import { useTheme } from '../../hooks/useTheme';
import { downloadString } from '../../utils/export';
import { AnalysisRecordDetails } from './primitives/OverlayProvenance';

const number = (value: number): string => value.toPrecision(7);

function SkylinePlot({ result }: { result: SkylineResult }): React.ReactElement {
  const { theme } = useTheme();
  const finite = result.groups.filter(group => group.populationScaleYears !== null);
  if (!finite.length) return <p>No positive finite group estimate is available. Unavailable groups retain their reasons in the table and exports.</p>;
  const start = result.rootDate, end = result.latestSampleDate;
  const span = end > start ? end - start : 1, maximum = Math.max(...finite.map(group =>
    Math.max(group.populationScaleYears!, group.likelihoodSupport?.upperScaleYears ?? 0)));
  const x = (date: number) => 95 + 660 * (date - start) / span;
  const y = (scale: number) => 240 - 195 * (scale / maximum);
  return <figure style={{ margin: 0 }}>
    <svg viewBox="0 0 820 310" role="img" aria-label="Conditional coalescent scale in calendar years" style={{ width: '100%', maxHeight: 380 }}>
      <path d="M95 30V240H755" fill="none" stroke={theme.colors.textDim}/>
      {[0, .5, 1].map(fraction => <g key={fraction}>
        <path d={`M95 ${y(maximum * fraction)}H755`} stroke={theme.colors.textDim} strokeDasharray="3 4" opacity={.35}/>
        <text x={85} y={y(maximum * fraction) + 4} textAnchor="end" fill={theme.colors.text} fontSize={11}>{number(maximum * fraction)}</text>
      </g>)}
      {finite.map(group => group.likelihoodSupport?.status === 'available' && <rect key={`support-${group.index}`}
        data-skyline-support={group.index} x={x(group.olderDate)} y={y(group.likelihoodSupport.upperScaleYears!)}
        width={x(group.recentDate) - x(group.olderDate)}
        height={y(group.likelihoodSupport.lowerScaleYears!) - y(group.likelihoodSupport.upperScaleYears!)}
        fill={theme.colors.primary} opacity={.18}>
        <title>{`Group ${group.index} conditional likelihood support: ${group.likelihoodSupport.lowerScaleYears} to ${group.likelihoodSupport.upperScaleYears} years; deviance cutoff ${result.likelihoodSupport!.devianceCutoff}; individual group, uncalibrated`}</title>
      </rect>)}
      {finite.map(group => <path key={group.index} data-skyline-group={group.index}
        d={`M${x(group.olderDate)} ${y(group.populationScaleYears!)}H${x(group.recentDate)}`}
        fill="none" stroke={theme.colors.primary} strokeWidth={3}>
        <title>{`Group ${group.index}: ${group.olderDate} to ${group.recentDate}; Ne × generation time ${group.populationScaleYears} years; ${group.coalescentEvents} coalescent events`}</title>
      </path>)}
      {[0, .25, .5, .75, 1].map(fraction => <text key={fraction} x={95 + 660 * fraction} y={261}
        textAnchor="middle" fill={theme.colors.text} fontSize={11}>{(start + (end - start) * fraction).toFixed(3)}</text>)}
      <text x={425} y={284} textAnchor="middle" fill={theme.colors.text} fontSize={12}>Calendar year · older to more recent</text>
      <text x={95} y={18} fill={theme.colors.text} fontSize={12}>Ne × generation time (years); linear scale</text>
    </svg>
    <figcaption>Each segment is a conditional estimate for one recorded event group. Unavailable groups have no plotted segment;
      segments are not joined across gaps. {result.likelihoodSupport && <>Shading shows each group&apos;s relative-likelihood support
        with the dated genealogy and grouping fixed; it is not a simultaneous band. </>}No confidence or credible intervals are estimated.</figcaption>
  </figure>;
}

/** This panel consumes the accepted dated experiment, never catalog similarity or draft dates. */
export function CoalescentSkylinePanel({ accepted, busy, run }: {
  accepted: TemporalWorkResult;
  busy: boolean;
  run: (request: TemporalRequest) => Promise<boolean>;
}): React.ReactElement {
  const id = useId(), operation = useRef(0);
  const [events, setEvents] = useState('1'), [confirmed, setConfirmed] = useState(false);
  const [support, setSupport] = useState('2');
  const [submitting, setSubmitting] = useState(false), [error, setError] = useState<string | null>(null);
  const parent = accepted.datingRecord, result = accepted.skyline, record = accepted.skylineRecord;
  const acceptedEvents = result?.options.eventsPerGroup ?? 1;
  const acceptedSupport = result?.options.supportDeviance;
  const available = !!parent && accepted.dating?.status === 'fitted' && accepted.dating.certificate.converged;
  const locked = busy || submitting;
  useEffect(() => {
    operation.current++;
    setEvents(String(acceptedEvents));
    setSupport(String(acceptedSupport ?? 2));
    setConfirmed(false); setError(null); setSubmitting(false);
    return () => { operation.current++; };
  }, [parent?.resultId, record?.resultId, acceptedEvents, acceptedSupport]);
  const compute = async (): Promise<void> => {
    if (locked || !available || !confirmed) return;
    const owner = ++operation.current;
    setSubmitting(true); setError(null);
    try {
      const options = resolveSkylineOptions({ eventsPerGroup: Number(events),
        ...(support.trim() ? { supportDeviance: Number(support) } : {}) });
      await run(temporalSkylineRequest(accepted, options));
    } catch (cause) {
      if (owner === operation.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (owner === operation.current) setSubmitting(false);
    }
  };
  const save = (tsv: boolean): void => {
    if (locked || !record) return;
    try {
      downloadString(tsv ? exportSkylineTsv(record) : serializeAnalysisRecord(record),
        tsv ? 'conditional-coalescent-skyline.tsv' : 'conditional-coalescent-skyline.json',
        tsv ? 'text/tab-separated-values' : 'application/json');
      setError(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  return <section aria-label="Conditional coalescent skyline" style={{ display: 'grid', gap: '.75rem' }}>
    <h3>Conditional coalescent skyline from the accepted dated tree</h3>
    <p>The haploid Kingman model estimates <strong>Ne × generation time in years</strong>. Interpreting Ne separately requires an independently
      justified generation time; no generation time or population count is inferred here. This is not a case, infection or reproduction-number curve.</p>
    <p>The topology, root and fitted node dates remain fixed. The model assumes neutral, unstructured, nonrecombining ancestry with exchangeable
      sampled lineages. Sampling times are conditioned on. Preferential sampling and model adequacy are not inferred;
      tree, root and node-date uncertainty are not propagated into the conditional likelihood support.</p>
    <p>The genealogy must be fully bifurcating, with 2–128 tips. Polytomies, unary nodes and sampled ancestors are not resolved into invented events.</p>
    {accepted.dataset.source.kind === 'demo' && <p role="note">Synthetic demonstration parent: this skyline is not empirical population-history evidence.</p>}
    {!available && <p role="status">A certified, fitted, fully bifurcating strict-clock tree with 2–128 tips is required.
      Rate-boundary and unresolved clock results cannot supply a skyline.</p>}
    {parent && <p>Accepted dated-tree result: <code>{parent.resultId}</code>. Computing the skyline first replays this entire experiment,
      including its alignment, root and diagnostic parents when present.</p>}
    <form aria-label="Conditional skyline settings" onSubmit={event => { event.preventDefault(); void compute(); }}>
      <fieldset disabled={locked || !available} style={{ display: 'grid', gap: '.5rem' }}>
        <legend>Explicit coalescent event grouping</legend>
        <label htmlFor={`${id}-events`}>Coalescent events per group</label>
        <input id={`${id}-events`} type="number" min={1} max={127} step={1} required value={events} onChange={event => setEvents(event.target.value)}/>
        <p>Groups accumulate backward from the latest sample. Equal-date coalescences stay together, so a group can exceed this count;
          the final group can be smaller. Sampling events change lineage counts without becoming coalescences.</p>
        <label htmlFor={`${id}-support`}>Likelihood support deviance cutoff (optional)</label>
        <input id={`${id}-support`} type="number" min={SKYLINE_LIMITS.minimumSupportDeviance} max={SKYLINE_LIMITS.maximumSupportDeviance}
          step="any" value={support} onChange={event => setSupport(event.target.value)}/>
        <p>A cutoff D includes scales with likelihood at least exp(−D/2) times the maximum for that group.
          D = 2 means relative likelihood at least 0.3678794. These are individual conditional support sets,
          with no confidence or credible-interval calibration. Clear the cutoff to request point estimates only.</p>
        <label><input type="checkbox" required checked={confirmed} onChange={event => setConfirmed(event.target.checked)}/>
          I accept the fixed dated genealogy and conditional haploid Kingman assumptions.</label>
        <button type="submit">Compute conditional skyline</button>
      </fieldset>
    </form>
    {error && <p role="alert">{error}</p>}
    {result && record && <section data-testid="coalescent-skyline-result" data-result-id={record.resultId}>
      <h4>Accepted conditional coalescent groups</h4>
      <p>{result.tipCount} sampled tips; {result.coalescentEvents} coalescent events; {result.groups.length} groups;
        {' '}{result.groups.filter(group => group.populationScaleYears === null).length} unavailable groups; {result.tiedCoalescentDates} tied coalescent dates.
        Accepted grouping: {result.options.eventsPerGroup} events per group. Editing the draft does not change these results or their exports.</p>
      {result.likelihoodSupport ? <p data-testid="skyline-support-settings">Accepted support deviance: {result.likelihoodSupport.devianceCutoff};
        minimum relative likelihood: {number(result.likelihoodSupport.minimumRelativeLikelihood)}.
        {' '}{result.likelihoodSupport.unavailableGroups} groups without both finite support endpoints.
        Support is conditional on the fixed dated genealogy and event grouping, for each group separately.</p>
        : <p>This accepted experiment contains point estimates only; conditional likelihood support was not requested.</p>}
      <SkylinePlot result={result}/>
      <div style={{ overflowX: 'auto' }}><table aria-label="Conditional skyline estimates and lineage exposure">
        <thead><tr><th>Group</th><th>Calendar years (older – recent)</th><th>Years before latest sample (recent – older)</th>
          <th>Lineage-pair years</th><th>Coalescent events</th><th>Ne × generation time (years)</th>
          {result.likelihoodSupport && <><th>Support lower (years)</th><th>Support upper (years)</th><th>Support status</th></>}
          <th>Coalescent nodes</th></tr></thead>
        <tbody>{result.groups.map(group => <tr key={group.index}><td>{group.index}</td>
          <td>{number(group.olderDate)} – {number(group.recentDate)}</td><td>{number(group.startTime)} – {number(group.endTime)}</td>
          <td>{number(group.lineagePairYears)}</td><td>{group.coalescentEvents}</td>
          <td>{group.populationScaleYears === null ? `Unavailable (${group.status === 'zero-exposure' ? 'zero exposure' : 'numeric range'})` : number(group.populationScaleYears)}</td>
          {result.likelihoodSupport && <>
            <td>{group.likelihoodSupport?.lowerScaleYears == null ? 'Unavailable' : number(group.likelihoodSupport.lowerScaleYears)}</td>
            <td>{group.likelihoodSupport?.upperScaleYears == null ? 'Unavailable' : number(group.likelihoodSupport.upperScaleYears)}</td>
            <td>{group.likelihoodSupport?.status}</td></>}
          <td>{group.coalescentNodeIds.join(', ')}</td></tr>)}</tbody>
      </table></div>
      <p>Each available scale equals accumulated lineage-pair years divided by coalescent events. Zero exposure has no positive finite maximum;
        unavailable values remain blank in TSV, never replaced with zero. Support endpoints outside finite numeric precision
        remain unavailable, with their status recorded separately.</p>
      {result.warnings.map(warning => <p key={warning}>{warning}</p>)}
      <button type="button" disabled={locked} onClick={() => save(false)}>Export complete skyline experiment JSON</button>{' '}
      <button type="button" disabled={locked} onClick={() => save(true)}>Export skyline groups TSV</button>
      <p>Restore JSON with the dated-workbench import control. It recomputes all recorded parents and the skyline before accepting any result.
        TSV contains group estimates, requested support cutoff, bounds, exposure, event counts and parent/result identifiers;
        it is not the complete replayable experiment.</p>
      <AnalysisRecordDetails record={record}/>
    </section>}
  </section>;
}
