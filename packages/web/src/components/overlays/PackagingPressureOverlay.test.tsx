import React from 'react';
import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { makePackagingSimulation, packagingStateAt, analyzeCapsidPackagingEnergetics, type PhageFull } from '@phage-explorer/core';
import { PackagingCursorLoad, PackagingEnergeticsResults } from './PackagingPressureOverlay';
import { PackagingMotorVisualizer } from '../simulations/PackagingMotorVisualizer';

describe('packaging evidence at supported and unsupported geometry', () => {
  it('renders the computed load and internal pressure while duplex spacing is supported', () => {
    const state = packagingStateAt(20000, 50000, 'podovirus');
    const html = renderToStaticMarkup(<PackagingCursorLoad state={state} />);
    expect(html).toContain(`${state.forcePn.toFixed(1)} pN`);
    expect(html).toContain(`${state.pressureAtm.toFixed(1)} atm`);
    expect(html).not.toContain('Unavailable');
  });

  it('withholds both physical numbers beyond the non-overlap limit for a large private genome', () => {
    const state = packagingStateAt(1000000, 1000000, 'podovirus');
    expect(state.spacingNm!).toBeLessThan(2);
    const html = renderToStaticMarkup(<PackagingCursorLoad state={state} />);
    expect(html).toContain('DNA spacing below 2 nm');
    expect(html.match(/Unavailable/g)).toHaveLength(2);
    expect(html).not.toContain(`${state.forcePn.toFixed(1)} pN`);
    expect(html).not.toContain(`${state.pressureAtm.toFixed(1)} atm`);
  });

  it('distinguishes the empty capsid from unsupported packed geometry', () => {
    const state = packagingStateAt(0, 50000, 'podovirus');
    expect(state.spacingNm).toBeNull();
    const html = renderToStaticMarkup(<PackagingCursorLoad state={state} />);
    expect(html).toContain('0.0 atm');
    expect(html).not.toContain('Unavailable');
  });

  it('exposes real completion and model assumptions without inventing a stall probability', () => {
    const sim = makePackagingSimulation();
    const final = sim.step(sim.init(null, { genomeKb: 3, capsidRadius: 60, ionic: 200 }), 8);
    const html = renderToStaticMarkup(<PackagingMotorVisualizer state={final} />);
    expect(html).toContain('complete');
    expect(html).toContain('3000.0');
    expect(html).toContain('100.0 percent packaged');
    expect(html).toContain('nominal ATP');
    expect(html).toContain('Uncalibrated dsDNA teaching model');
    expect(html).not.toContain('Stall probability');
  });
});

describe('packaging and ejection scenario presentation', () => {
  const genome = { id: -1, name: '<img src=x onerror=alert(1)>', genomeLength: 40000, morphology: 'podovirus', genomeType: 'dsDNA' } as PhageFull;

  it('renders measured model outcomes, the two real energy terms and the terminal trajectory sample', () => {
    const result = analyzeCapsidPackagingEnergetics(genome, { observationTimeSec: 37 });
    const html = renderToStaticMarkup(<PackagingEnergeticsResults result={result} />);
    expect(html).toContain('Bending energy at full load');
    expect(html).toContain('Interaction energy at full load');
    expect(html).toContain('Observation window ended with DNA remaining');
    expect(html).toContain('Ejection completion time');
    expect(html).toContain('Unavailable');
    expect(html).toContain('37 s');
    expect(html).toContain('data-terminal="true"');
    expect(html).toContain('including the terminal sample');
    expect(html).toContain('&lt;img');
    expect(html).not.toContain('<img');
    expect(html).toContain('Download packaging scenario JSON');
    expect(html).not.toContain('Stability Score');
    expect(html).not.toContain('VIABLE');
    expect(html).not.toContain('Net Driving P');
  });

  it('keeps the supported force curve visible but withholds a too-dense full state and ejection', () => {
    const result = analyzeCapsidPackagingEnergetics({ ...genome, genomeLength: 200000 }, {
      capsidOverride: { name: 'Assumed small sphere', innerRadius: 20 },
      motorOverride: { name: 'Test motor', stallForce: 1000, velocity: 700, atpPerBp: 0.5 },
    });
    const html = renderToStaticMarkup(<PackagingEnergeticsResults result={result} />);
    expect(html).toContain('Non-overlap capacity reached before completion');
    expect(html).toContain('Full-load energy, force, pressure and ejection are unavailable');
    expect(html).toContain('aria-label="Packaging force curve"');
    expect(html).not.toContain('aria-label="Ejection trajectory"');
    expect(html).toContain('Beyond packing limit');
    expect(html).not.toContain('rupture');
  });

  it('distinguishes the numerical budget from an observation horizon and shows the actual elapsed time', () => {
    const result = analyzeCapsidPackagingEnergetics(genome, { integrationMaxSteps: 2 });
    const html = renderToStaticMarkup(<PackagingEnergeticsResults result={result} />);
    expect(html).toContain('Numerical step budget reached before the observation window ended');
    expect(html).toContain('0.1 s');
    expect(html).not.toContain('Observation window ended with DNA remaining');
  });
});
