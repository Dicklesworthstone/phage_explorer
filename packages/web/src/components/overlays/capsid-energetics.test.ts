import { describe, expect, it } from 'bun:test';
import { analyzeCapsidPackagingEnergetics, calculatePackagingEnergetics, type PhageFull } from '@phage-explorer/core';
import { packagingScenarioJson } from './PackagingPressureOverlay';

const genome = { id: -12, name: 'Private <genome>', genomeLength: 30000, morphology: 'podovirus', genomeType: 'dsDNA' } as PhageFull;

describe('packaging scenario exports', () => {
  it('preserves exact source labels, model version, all inputs and all rows for independent reconstruction', () => {
    const result = analyzeCapsidPackagingEnergetics(genome, { ionicStrengthM: 0.13, magnesiumMm: 4, temperatureK: 310.15,
      capsidOverride: { name: 'Custom sphere', innerRadius: 32.5 }, targetOsmoticAtm: 8.5,
      excludedDnaRadiusNm: 1.3, ejectionMobilityBpPerSecPn: 650, observationTimeSec: 37 });
    const saved = JSON.parse(packagingScenarioJson(result));
    expect(saved.source.phageName).toBe('Private <genome>');
    expect(saved.model.id).toBe('spherical-dsdna-packaging');
    expect(saved.model.version).toBe('2.0.0');
    expect(saved.inputs).toEqual(result.inputs);
    expect(saved.ejection.trajectory).toEqual(result.ejection.trajectory);
    expect(saved.ejection.trajectory.length).toBeGreaterThan(10);
    expect(saved.ejection.trajectory.at(-1).timeSec).toBe(saved.ejection.elapsedTimeSec);
    expect(saved.forceCurve).toEqual(result.forceCurve);
    const { source: _source, ...calculation } = saved;
    expect(calculatePackagingEnergetics(saved.inputs)).toEqual(calculation);
  });

  it('encodes unsupported metrics as null and never exports fabricated viability or finite completion claims', () => {
    const result = analyzeCapsidPackagingEnergetics({ ...genome, genomeLength: 200000 }, { capsidOverride: { name: 'Small sphere', innerRadius: 15 } });
    const json = packagingScenarioJson(result), saved = JSON.parse(json);
    expect(saved.full.forcePn).toBeNull();
    expect(saved.full.pressureAtm).toBeNull();
    expect(saved.ejection.trajectory).toEqual([]);
    expect(saved.ejection.completionTimeSec).toBeNull();
    expect(saved.packaging.completionTimeSec).toBeNull();
    expect(saved).not.toHaveProperty('isViable');
    expect(saved).not.toHaveProperty('stabilityScore');
    expect(json).not.toContain('Infinity');
    expect(json).not.toContain('NaN');
  });
});
