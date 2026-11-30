import React, { useMemo, useState } from 'react';
import { useHotkey } from '../../hooks';
import { ActionIds } from '../../keyboard';
import { Overlay } from './Overlay';
import { useOverlay } from './OverlayProvider';
import { usePhageStore } from '../../store';
import { downloadString } from '../../utils/export';
import {
  packagingStateAt, PACKAGING_MIN_SPACING_NM, analyzeCapsidPackagingEnergetics,
  CANONICAL_CAPSIDS, CANONICAL_MOTORS, type CapsidPackagingEnergetics, type PackagingState,
} from '@phage-explorer/core';
import {
  OverlayDescription, OverlayEmptyState, OverlaySection, OverlaySectionHeader,
  OverlayStack, OverlayStatCard, OverlayStatGrid,
} from './primitives';

const metric = (value: number | null, unit = '', digits = 2): string => value === null
  ? 'Unavailable' : `${value.toLocaleString(undefined, { maximumFractionDigits: digits })}${unit ? ` ${unit}` : ''}`;
const tableStyle: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem', textAlign: 'left' };
const cellStyle: React.CSSProperties = { padding: '0.4rem', borderBottom: '1px solid var(--color-border-light)' };

/** Do not present extrapolated loads as physical evidence beyond duplex overlap. */
export function PackagingCursorLoad({ state }: {
  state: Pick<PackagingState, 'forcePn' | 'pressureAtm' | 'spacingNm'>;
}): React.ReactElement {
  const supported = state.spacingNm === null || state.spacingNm >= PACKAGING_MIN_SPACING_NM * (1 - 1e-12);
  return <>
    {!supported && <p role="status" style={{ gridColumn: '1 / -1' }}>
      This position would require DNA spacing below {PACKAGING_MIN_SPACING_NM} nm.
      Load and pressure are unavailable beyond the non-overlap limit of this spherical model.
    </p>}
    <OverlayStatCard label="Force" value={supported ? `${state.forcePn.toFixed(1)} pN` : 'Unavailable'} />
    <OverlayStatCard label="Model pressure" value={supported ? `${state.pressureAtm.toFixed(1)} atm` : 'Unavailable'} />
  </>;
}

const packagingStatus = {
  'complete-under-model': 'Complete under the assumed motor law',
  'motor-stall': 'Motor stall before completion',
  'packing-limit': 'Non-overlap capacity reached before completion',
} as const;
const ejectionStatus = {
  complete: 'Complete within the observation window',
  'force-balance': 'Osmotic force balance approached',
  'time-limit': 'Observation window ended with DNA remaining',
  'packing-limit': 'Unavailable: starting geometry exceeds the non-overlap limit',
  'integration-limit': 'Numerical step budget reached before the observation window ended',
} as const;

/** Export every numerical input and row, not only the sampled screen table. */
export function packagingScenarioJson(result: CapsidPackagingEnergetics): string {
  return JSON.stringify(result, null, 2) + '\n';
}

export function PackagingEnergeticsResults({ result, onExport }: {
  result: CapsidPackagingEnergetics;
  onExport?: () => void;
}): React.ReactElement {
  const { full, packaging, ejection, inputs } = result;
  const samples = ejection.trajectory.filter((_, index, rows) => index === 0 || index === rows.length - 1 ||
    index % Math.max(1, Math.ceil((rows.length - 1) / 10)) === 0);
  return <div data-testid="packaging-energetics-results">
    <p>Length source: {result.source.phageName} · {inputs.genomeLengthBp.toLocaleString()} bp · assumed sphere radius {metric(inputs.capsid.innerRadius, 'nm')}.</p>
    <p role="status" data-testid="packaging-outcome"><strong>{packagingStatus[packaging.status]}.</strong>{' '}
      Reachable length: {metric(packaging.reachableBp, 'bp')} / {inputs.genomeLengthBp.toLocaleString()} bp.
      {packaging.status === 'motor-stall' && ' The stall length is an asymptotic motor limit; no finite completion time is reported.'}
    </p>
    {full.status === 'packing-limit' && <p role="status">
      The requested full genome exceeds {metric(result.capacityBp, 'bp')} at the {PACKAGING_MIN_SPACING_NM} nm spacing limit.
      Full-load energy, force, pressure and ejection are unavailable. The supported part of the force curve remains inspectable.
    </p>}
    <OverlayStatGrid>
      <OverlayStatCard label="Full-load force" value={metric(full.forcePn, 'pN')} />
      <OverlayStatCard label="Full-load pressure" value={metric(full.pressureAtm, 'atm')} />
      <OverlayStatCard label="Implied full-load spacing" value={metric(full.spacingNm, 'nm')} />
      <OverlayStatCard label="DNA mass / assumed volume" value={metric(result.dnaPackingDensityMgMl, 'mg/mL')} />
      <OverlayStatCard label="Packaging completion time" value={metric(packaging.completionTimeSec, 's')} />
      <OverlayStatCard label="Nominal ATP to reachable length" value={metric(packaging.nominalAtpToReachableLength)} />
      <OverlayStatCard label="Bending energy at full load" value={metric(full.bendingEnergyKbt, 'kBT')} />
      <OverlayStatCard label="Interaction energy at full load" value={metric(full.interactionEnergyKbt, 'kBT')} />
      <OverlayStatCard label="Total energy at full load" value={metric(full.totalEnergyKbt, 'kBT')} />
    </OverlayStatGrid>

    <OverlaySection header={<OverlaySectionHeader title="Packaging force and pressure" description="Force is dE/dL; pressure is −dE/dV. Both use the same two-term energy law." />}>
      <div style={{ overflowX: 'auto' }}>
        <table style={tableStyle} aria-label="Packaging force curve">
          <thead><tr>{['Genome packaged', 'Packed bp', 'Spacing (nm)', 'Force (pN)', 'Pressure (atm)', 'Energy (kBT)', 'Model status'].map(label => <th key={label} style={cellStyle}>{label}</th>)}</tr></thead>
          <tbody>{result.forceCurve.map(step => <tr key={step.packedBp}>
            <td style={cellStyle}>{metric(step.fillFraction * 100, '%')}</td>
            <td style={cellStyle}>{metric(step.packedBp)}</td>
            <td style={cellStyle}>{metric(step.spacingNm)}</td>
            <td style={cellStyle}>{metric(step.forcePn)}</td>
            <td style={cellStyle}>{metric(step.pressureAtm)}</td>
            <td style={cellStyle}>{metric(step.totalEnergyKbt)}</td>
            <td style={cellStyle}>{step.status === 'packing-limit' ? 'Beyond packing limit' : step.status === 'motor-stall' ? 'At or above motor stall' : 'Below motor stall'}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </OverlaySection>

    <OverlaySection header={<OverlaySectionHeader title="Ejection under assumed osmotic resistance" description="Starts from an assumed fully loaded capsid. External pressure acts on an excluded DNA area; the capsid pressure is a separate quantity." />}>
      <p role="status" data-testid="ejection-outcome"><strong>{ejectionStatus[ejection.status]}.</strong></p>
      <OverlayStatGrid>
        <OverlayStatCard label="Elapsed observation time" value={metric(ejection.elapsedTimeSec, 's')} />
        <OverlayStatCard label="Ejection completion time" value={metric(ejection.completionTimeSec, 's')} />
        <OverlayStatCard label="DNA remaining at last sample" value={metric(ejection.remainingBp, 'bp')} />
        <OverlayStatCard label="Force-balance remaining length" value={metric(ejection.equilibriumRemainingBp, 'bp')} />
      </OverlayStatGrid>
      <p>Mobility: {metric(inputs.ejectionMobilityBpPerSecPn, 'bp/s/pN')}; excluded DNA radius: {metric(inputs.excludedDnaRadiusNm, 'nm')}.
        {' '}Force-balance tolerance: {ejection.balanceToleranceBp} bp. These assumptions do not establish an observed ejection time or a host-cell outcome.</p>
      {samples.length > 0 && <div style={{ overflowX: 'auto' }}>
        <table style={tableStyle} aria-label="Ejection trajectory">
          <thead><tr>{['Time (s)', 'Ejected bp', 'Remaining bp', 'Speed (bp/s)', 'Stored-energy force (pN)', 'Osmotic force (pN)', 'Net force (pN)', 'Internal pressure (atm)'].map(label => <th key={label} style={cellStyle}>{label}</th>)}</tr></thead>
          <tbody>{samples.map((step, index) => <tr key={index} data-terminal={step === ejection.trajectory[ejection.trajectory.length - 1] ? 'true' : undefined}>
            {[step.timeSec, step.bpEjected, step.bpRemaining, step.velocityBpPerSec, step.drivingForcePn,
              step.opposingForcePn, step.netForcePn, step.internalPressureAtm].map((value, column) => <td key={column} style={cellStyle}>{metric(value, '', 3)}</td>)}
          </tr>)}</tbody>
        </table>
        <p>{samples.length} of {ejection.trajectory.length} recorded samples shown, including the terminal sample. JSON includes every recorded sample.</p>
      </div>}
    </OverlaySection>
    <button type="button" onClick={onExport}>Download packaging scenario JSON</button>
  </div>;
}

function Slider({ label, value, unit, min, max, step, onChange }: {
  label: string; value: number; unit: string; min: number; max: number; step: number; onChange: (value: number) => void;
}): React.ReactElement {
  return <label style={{ display: 'grid', gap: '0.3rem' }}>
    <span>{label}: {metric(value, unit)}</span>
    <input type="range" aria-label={label} min={min} max={max} step={step} value={value}
      onChange={event => onChange(Number(event.target.value))} />
  </label>;
}

export function PackagingPressureOverlay(): React.ReactElement | null {
  const { isOpen, toggle } = useOverlay();
  const phage = usePhageStore(s => s.currentPhage);
  const scrollPosition = usePhageStore(s => s.scrollPosition);
  const viewMode = usePhageStore(s => s.viewMode);
  const [activeTab, setActiveTab] = useState<'cursor' | 'energetics'>('cursor');
  const [monovalentM, setMonovalentM] = useState(0.1);
  const [magnesiumMm, setMagnesiumMm] = useState(0);
  const [temperatureK, setTemperatureK] = useState(298.15);
  const [osmoticAtm, setOsmoticAtm] = useState(3.5);
  const [excludedRadius, setExcludedRadius] = useState(1);
  const [mobility, setMobility] = useState(500);
  const [observationSec, setObservationSec] = useState(60);
  const [capsidKey, setCapsidKey] = useState('morphology');
  const [customRadius, setCustomRadius] = useState(30);
  const [motorKey, setMotorKey] = useState('T4-terminase');
  const [downloadError, setDownloadError] = useState<string | null>(null);
  useHotkey(ActionIds.OverlayPackagingPressure, () => toggle('pressure'), { modes: ['NORMAL'] });

  const analysis = useMemo(() => {
    if (!phage) return { result: null, error: null };
    try {
      return { result: analyzeCapsidPackagingEnergetics(phage, {
        ionicStrengthM: monovalentM, magnesiumMm, temperatureK, targetOsmoticAtm: osmoticAtm,
        excludedDnaRadiusNm: excludedRadius, ejectionMobilityBpPerSecPn: mobility, observationTimeSec: observationSec,
        capsidOverride: capsidKey === 'custom' ? { name: 'User-defined sphere', innerRadius: customRadius }
          : capsidKey === 'morphology' ? undefined : CANONICAL_CAPSIDS[capsidKey],
        motorOverride: CANONICAL_MOTORS[motorKey],
      }), error: null };
    } catch (error) {
      return { result: null, error: error instanceof Error ? error.message : 'Unable to calculate the packaging scenario.' };
    }
  }, [phage, monovalentM, magnesiumMm, temperatureK, osmoticAtm, excludedRadius, mobility, observationSec, capsidKey, customRadius, motorKey]);
  const result = analysis.result;
  const cursor = useMemo(() => {
    if (!result) return null;
    const bp = Math.max(0, Math.min(result.inputs.genomeLengthBp, viewMode === 'aa' ? scrollPosition * 3 : scrollPosition));
    return packagingStateAt(bp, result.inputs.genomeLengthBp, null, result.effectiveIonicStrengthM,
      result.inputs.capsid.innerRadius, result.inputs.temperatureK);
  }, [result, viewMode, scrollPosition]);
  const download = () => {
    if (!result) return;
    try { downloadString(packagingScenarioJson(result), `packaging-scenario-${result.source.phageId}.json`, 'application/json'); setDownloadError(null); }
    catch (error) { setDownloadError(error instanceof Error ? error.message : 'Unable to download the scenario.'); }
  };

  if (!isOpen('pressure')) return null;
  return <Overlay id="pressure" title="PACKAGING & EJECTION ENERGETICS" hotkey="Shift+V" size="lg">
    <OverlayStack>
      {!phage ? <OverlayEmptyState message="No phage loaded." hint="Load a phage genome to explore a hypothetical dsDNA packaging scenario." /> : <>
        <OverlayDescription title="Spherical dsDNA teaching model">
          Both views use the same stored energy, geometry and buffer. The selected genome supplies its length;
          shell dimensions and motor behavior are assumptions. This model is uncalibrated for the selected phage.
          {phage.genomeType !== 'dsDNA' && ` The selected genome is ${phage.genomeType ?? 'of unspecified type'}; results are only a hypothetical dsDNA scenario of that length.`}
        </OverlayDescription>
        <OverlaySection header={<OverlaySectionHeader title="Shared geometry and buffer" description="Changing these inputs updates both the cursor and the complete scenario." />}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0.8rem' }}>
            <label>Assumed spherical capsid
              <select aria-label="Assumed spherical capsid" value={capsidKey} onChange={event => setCapsidKey(event.target.value)}>
                <option value="morphology">Morphology teaching default</option>
                <option value="custom">Custom inner radius</option>
                {Object.entries(CANONICAL_CAPSIDS).map(([key, value]) => <option key={key} value={key}>{value.name}</option>)}
              </select>
            </label>
            {capsidKey === 'custom' && <Slider label="Custom inner radius" unit="nm" min={10} max={100} step={0.5} value={customRadius} onChange={setCustomRadius} />}
            <Slider label="Monovalent salt concentration" unit="M" min={0.01} max={0.5} step={0.01} value={monovalentM} onChange={setMonovalentM} />
            <Slider label="Magnesium chloride concentration" unit="mM" min={0} max={30} step={1} value={magnesiumMm} onChange={setMagnesiumMm} />
            <Slider label="Temperature" unit="K" min={273.15} max={333.15} step={1} value={temperatureK} onChange={setTemperatureK} />
          </div>
          {result && <p data-testid="packaging-shared-inputs">Sphere radius {metric(result.inputs.capsid.innerRadius, 'nm')}; total ideal ionic strength {metric(result.effectiveIonicStrengthM, 'M', 3)};
            {' '}Debye length {metric(result.debyeLengthNm, 'nm')}; non-overlap capacity {metric(result.capacityBp, 'bp')}.</p>}
        </OverlaySection>
        <div role="tablist" aria-label="Packaging views" style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
          <button type="button" role="tab" aria-selected={activeTab === 'cursor'} onClick={() => setActiveTab('cursor')}>Cursor state</button>
          <button type="button" role="tab" aria-selected={activeTab === 'energetics'} onClick={() => setActiveTab('energetics')}>Packaging and ejection scenario</button>
        </div>
        {analysis.error && <p role="alert">{analysis.error}</p>}
        {downloadError && <p role="alert">{downloadError}</p>}
        {activeTab === 'cursor' && cursor && result && <>
          <p>The genome cursor represents an assumed packaged length. Sequence bases and genes do not determine these forces.</p>
          <OverlayStatGrid>
            <OverlayStatCard label="Assumed packaged length" value={`${metric(cursor.bpPackaged)} / ${result.inputs.genomeLengthBp.toLocaleString()} bp`} />
            <OverlayStatCard label="Genome packaged" value={metric(cursor.fillFraction * 100, '%')} />
            <PackagingCursorLoad state={cursor} />
            <OverlayStatCard label="Implied DNA spacing" value={metric(cursor.spacingNm, 'nm')} />
            <OverlayStatCard label="Nominal ATP at selected motor ratio" value={metric(cursor.bpPackaged * result.inputs.motor.atpPerBp)} />
          </OverlayStatGrid>
        </>}
        {activeTab === 'energetics' && <>
          <OverlaySection header={<OverlaySectionHeader title="Motor and ejection assumptions" />}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0.8rem' }}>
              <label>Assumed packaging motor
                <select aria-label="Assumed packaging motor" value={motorKey} onChange={event => setMotorKey(event.target.value)}>
                  {Object.entries(CANONICAL_MOTORS).map(([key, value]) => <option key={key} value={key}>{value.name} ({value.stallForce} pN, {value.velocity} bp/s)</option>)}
                </select>
              </label>
              <Slider label="External osmotic pressure" unit="atm" min={0} max={100} step={0.5} value={osmoticAtm} onChange={setOsmoticAtm} />
              <Slider label="Excluded DNA radius" unit="nm" min={0.5} max={3} step={0.1} value={excludedRadius} onChange={setExcludedRadius} />
              <Slider label="Assumed ejection mobility" unit="bp/s/pN" min={50} max={2000} step={50} value={mobility} onChange={setMobility} />
              <Slider label="Observation window" unit="s" min={1} max={120} step={1} value={observationSec} onChange={setObservationSec} />
            </div>
          </OverlaySection>
          {result && <PackagingEnergeticsResults result={result} onExport={download} />}
        </>}
        {result && <details>
          <summary>Model equations, assumptions and source notes</summary>
          <p>{result.model.id} · version {result.model.version}</p>
          <p>{result.model.energy}</p><p>{result.model.geometry}</p><p>{result.model.force}</p>
          <p>{result.model.screening}</p><p>{result.model.motor}</p><p>{result.model.ejection}</p>
          <ul>{result.model.assumptions.map(assumption => <li key={assumption}>{assumption}</li>)}</ul>
          <p>The papers motivate derivative and osmotic-force relationships; the simplified energy law here is not their fitted or minimized-spacing model.</p>
          <ul>{result.model.references.map(reference => <li key={reference}><a href={reference} target="_blank" rel="noreferrer">{reference}</a></li>)}</ul>
        </details>}
      </>}
    </OverlayStack>
  </Overlay>;
}
export default PackagingPressureOverlay;
