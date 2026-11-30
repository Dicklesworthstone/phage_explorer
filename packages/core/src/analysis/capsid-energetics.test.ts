import { describe, expect, it } from 'bun:test';
import {
  analyzeCapsidPackagingEnergetics, calculatePackagingEnergetics, calculateEffectiveDebyeLength,
  generateForceCurve, simulateEjectionTrajectory, CANONICAL_CAPSIDS, CANONICAL_MOTORS,
  type PackagingModelInputs,
} from './capsid-energetics';
import { makePackagingSimulation, packagingStateAt, packagingEnergyPnNm, packagingEnergyComponentsPnNm,
  packagingCapacityBp, packagingMotorVelocityBpPerSec } from '../simulation-implementations';
import type { PhageFull } from '../types';

function inputs(overrides: Partial<PackagingModelInputs> = {}): PackagingModelInputs {
  return {
    genomeLengthBp: 40000, capsid: { name: 'Test sphere', innerRadius: 30 }, motor: { ...CANONICAL_MOTORS['T4-terminase'] },
    monovalentM: 0.1, magnesiumMm: 0, temperatureK: 298.15, targetOsmoticAtm: 3.5,
    excludedDnaRadiusNm: 1, ejectionMobilityBpPerSecPn: 500,
    observationTimeSec: 60, integrationStepSec: 0.05, integrationMaxSteps: 200000, ...overrides,
  };
}
function phage(overrides: Partial<PhageFull> = {}): PhageFull {
  return { id: 1, slug: 'private', name: 'Private T4-like name', accession: 'PRIVATE',
    family: null, host: null, genomeLength: 40000, gcContent: null, morphology: 'siphovirus', lifecycle: null,
    description: null, baltimoreGroup: null, genomeType: 'dsDNA', pdbIds: [], genes: [], codonUsage: null, hasModel: false, ...overrides };
}
/** Independent expression of the declared energy, in pN nm; no production helper. */
function referenceEnergy(bp: number, genome: number, volume: number, ionic: number, temperature: number): number {
  if (bp === 0) return 0;
  const radius = Math.cbrt(3 * volume / (4 * Math.PI));
  const fraction = bp / genome;
  const meanRadius = 0.75 * radius * (1 - (1 - fraction) ** (4 / 3)) / fraction;
  const contour = bp * 0.34;
  const spacing = Math.sqrt(2 * volume / (Math.sqrt(3) * contour));
  const kbt = 4.11 * temperature / 298.15;
  const lambda = 0.304 * Math.sqrt(temperature / 298.15) / Math.sqrt(ionic);
  return contour * (50 * kbt / (2 * meanRadius ** 2) + 380.84 * Math.exp(-spacing / lambda));
}

describe('one spherical energy law across packaging views', () => {
  it('matches independent force and volume derivatives at changed temperature and mixed ionic strength', () => {
    const input = inputs({ temperatureK: 313.15, magnesiumMm: 20 });
    const volume = 4 * Math.PI * input.capsid.innerRadius ** 3 / 3;
    const ionic = 0.1 + 3 * 20 / 1000;
    for (const fraction of [0.05, 0.5, 0.9]) {
      const bp = fraction * input.genomeLengthBp;
      const state = packagingStateAt(bp, input.genomeLengthBp, null, ionic, 30, 313.15);
      const hLength = 0.01, hVolume = volume * 1e-5;
      const dEdL = (referenceEnergy(bp + hLength / 0.34, 40000, volume, ionic, 313.15)
        - referenceEnergy(bp - hLength / 0.34, 40000, volume, ionic, 313.15)) / (2 * hLength);
      const minusDEdV = -(referenceEnergy(bp, 40000, volume + hVolume, ionic, 313.15)
        - referenceEnergy(bp, 40000, volume - hVolume, ionic, 313.15)) / (2 * hVolume);
      expect(state.forcePn).toBeCloseTo(dEdL, 6);
      expect(state.pressureAtm).toBeCloseTo(minusDEdV * 1e6 / 101325, 6);
      expect(packagingEnergyPnNm(bp, 40000, 30, ionic, 313.15)).toBeCloseTo(referenceEnergy(bp, 40000, volume, ionic, 313.15), 6);
    }
  });

  it('uses the exact curve endpoint as its full summary and the same cursor force, pressure and energy at every sample', () => {
    const result = calculatePackagingEnergetics(inputs());
    expect(result.full).toEqual(result.forceCurve[result.forceCurve.length - 1]);
    for (const row of result.forceCurve) {
      const cursor = packagingStateAt(row.packedBp, 40000, null, 0.1, 30);
      expect(row.forcePn).toBe(cursor.forcePn);
      expect(row.pressureAtm).toBe(cursor.pressureAtm);
      expect(row.spacingNm).toBe(cursor.spacingNm);
      const terms = packagingEnergyComponentsPnNm(row.packedBp, 40000, 30, 0.1);
      expect(row.totalEnergyKbt).toBeCloseTo(terms.totalPnNm / 4.11, 10);
      expect(row.totalEnergyKbt).toBeCloseTo(row.bendingEnergyKbt! + row.interactionEnergyKbt!, 10);
    }
    // The empty state has zero energy/pressure, but a finite thin-shell bending insertion force.
    expect(result.forceCurve[0].forcePn).toBe(50 * 4.11 / (2 * 30 ** 2));
    expect(result.forceCurve[0].pressureAtm).toBe(0);
    expect(result.forceCurve[0].totalEnergyKbt).toBe(0);
    expect(result.forceCurve[0].spacingNm).toBeNull();
  });

  it('derives ideal MgCl2 screening, temperature response and DNA mass density without rounding intermediate inputs', () => {
    expect(calculateEffectiveDebyeLength(0.1, 20, 313.15)).toBeCloseTo(0.304 / Math.sqrt(0.16) * Math.sqrt(313.15 / 298.15), 14);
    const lowSalt = calculatePackagingEnergetics(inputs());
    const highSalt = calculatePackagingEnergetics(inputs({ magnesiumMm: 20 }));
    const warm = calculatePackagingEnergetics(inputs({ temperatureK: 313.15 }));
    expect(highSalt.full.forcePn!).toBeLessThan(lowSalt.full.forcePn!);
    expect(warm.full.forcePn!).toBeGreaterThan(lowSalt.full.forcePn!);
    expect(lowSalt.dnaPackingDensityMgMl).toBeCloseTo(40000 * 660 / 6.02214076e23 / (4 * Math.PI * 30 ** 3 / 3 * 1e-21) * 1000, 10);
    expect(() => calculateEffectiveDebyeLength(0, 0)).toThrow('positive');
  });

  it('uses morphology assumptions consistently and never derives a measured capsid or strategy from a name', () => {
    const a = analyzeCapsidPackagingEnergetics(phage());
    const b = analyzeCapsidPackagingEnergetics(phage({ name: 'Lambda Phi29 T7' }));
    expect(a.inputs).toEqual(b.inputs);
    expect(a.inputs.capsid.innerRadius).toBe(29);
    expect(a.model.assumptions.join(' ')).toContain('uncalibrated');
    expect(a).not.toHaveProperty('isViable');
    expect(a).not.toHaveProperty('stabilityScore');
    expect(a).not.toHaveProperty('burstPressureThresholdAtm');
    expect(() => analyzeCapsidPackagingEnergetics(phage({ genomeLength: null }))).toThrow('known genome length');
  });

  it('records exact inputs and a versioned model that independently reconstructs every result after JSON round trip', () => {
    const original = analyzeCapsidPackagingEnergetics(phage(), { magnesiumMm: 7, temperatureK: 309.15, targetOsmoticAtm: 12.5,
      excludedDnaRadiusNm: 1.4, ejectionMobilityBpPerSecPn: 750, observationTimeSec: 7.5 });
    const saved = JSON.parse(JSON.stringify(original));
    const { source, ...result } = saved;
    expect(source.phageName).toBe('Private T4-like name');
    expect(saved.model.version).toBe('2.0.0');
    expect(calculatePackagingEnergetics(saved.inputs)).toEqual(result);
  });
});

describe('geometric capacity and load-dependent motor completion', () => {
  it('withholds unsupported full loads and ejection while preserving the exact geometric boundary and earlier curve', () => {
    const input = inputs({ genomeLengthBp: 200000, capsid: CANONICAL_CAPSIDS.Lambda,
      motor: { name: 'High-force test assumption', stallForce: 1000, velocity: 700, atpPerBp: 0.5 } });
    const result = calculatePackagingEnergetics(input);
    const capacity = 2 * (4 * Math.PI * 29 ** 3 / 3) / (Math.sqrt(3) * 2 ** 2 * 0.34);
    expect(result.capacityBp).toBeCloseTo(capacity, 9);
    expect(packagingCapacityBp(29)).toBeCloseTo(capacity, 9);
    const boundary = result.forceCurve.find(row => row.packedBp === result.capacityBp)!;
    expect(boundary.spacingNm).toBeCloseTo(2, 12);
    expect(boundary.forcePn).not.toBeNull();
    expect(result.full.forcePn).toBeNull();
    expect(result.full.pressureAtm).toBeNull();
    expect(result.full.totalEnergyKbt).toBeNull();
    expect(result.packaging.status).toBe('packing-limit');
    expect(result.packaging.reachableBp).toBe(result.capacityBp);
    expect(result.packaging.completionTimeSec).toBeNull();
    expect(result.ejection.status).toBe('packing-limit');
    expect(result.ejection.trajectory).toEqual([]);
    expect(result.ejection.completionTimeSec).toBeNull();
  });

  it('locates a force-defined stall inside the supported geometry and never manufactures a completion time', () => {
    const input = inputs({ motor: { name: 'Weak motor', stallForce: 10, velocity: 700, atpPerBp: 0.25 } });
    const result = calculatePackagingEnergetics(input);
    expect(result.packaging.status).toBe('motor-stall');
    expect(result.packaging.reachableBp).toBeGreaterThan(0);
    expect(result.packaging.reachableBp).toBeLessThan(input.genomeLengthBp);
    expect(packagingStateAt(result.packaging.reachableBp, 40000, null, 0.1, 30).forcePn).toBeCloseTo(10, 10);
    expect(result.packaging.completionTimeSec).toBeNull();
    expect(result.packaging.nominalAtpToReachableLength).toBe(result.packaging.reachableBp * 0.25);
    const unableToStart = calculatePackagingEnergetics(inputs({ motor: { name: 'Insufficient initial force', stallForce: 0.01, velocity: 700, atpPerBp: 0.5 } }));
    expect(unableToStart.packaging.reachableBp).toBe(0);
  });

  it('integrates the shared motor law and agrees with the existing independent fixed-tick motor simulation', () => {
    const input = inputs({ genomeLengthBp: 3000, capsid: { name: 'Loose sphere', innerRadius: 60 }, monovalentM: 0.2 });
    const result = calculatePackagingEnergetics(input);
    const sim = makePackagingSimulation();
    const final = sim.step(sim.init(null, { genomeKb: 3, capsidRadius: 60, ionic: 200, mode: 'headful' }), 100);
    expect(final.status).toBe('complete');
    expect(result.packaging.status).toBe('complete-under-model');
    expect(result.packaging.completionTimeSec!).toBeGreaterThan(3000 / 700);
    expect(Math.abs(result.packaging.completionTimeSec! - final.time)).toBeLessThan(0.05);
    expect(result.packaging.nominalAtpToReachableLength).toBe(final.atpCount);
    expect(packagingMotorVelocityBpPerSec(15, { velocity: 700, stallForce: 60 })).toBe(525);
    expect(packagingMotorVelocityBpPerSec(70, { velocity: 700, stallForce: 60 })).toBe(0);
  });
});

describe('ejection force balance, timing and conservation', () => {
  it('uses osmotic pressure times excluded DNA area, retains the terminal sample, and conserves DNA', () => {
    const input = inputs({ excludedDnaRadiusNm: 1.4, targetOsmoticAtm: 10, observationTimeSec: 3 });
    const ejection = simulateEjectionTrajectory(input);
    expect(ejection.status).toBe('time-limit');
    expect(ejection.completionTimeSec).toBeNull();
    expect(ejection.elapsedTimeSec).toBe(3);
    expect(ejection.trajectory[0].timeSec).toBe(0);
    const opposite = 10 * 101325 / 1e6 * Math.PI * 1.4 ** 2;
    let priorRemaining = input.genomeLengthBp, priorTime = -1;
    for (const row of ejection.trajectory) {
      expect(row.opposingForcePn).toBeCloseTo(opposite, 12);
      const state = packagingStateAt(row.bpRemaining, input.genomeLengthBp, null, 0.1, 30);
      expect(row.drivingForcePn).toBe(state.forcePn);
      expect(row.internalPressureAtm).toBe(state.pressureAtm);
      expect(row.netForcePn).toBeCloseTo(Math.max(0, state.forcePn - opposite), 12);
      expect(row.velocityBpPerSec).toBeCloseTo(row.netForcePn * 500, 9);
      expect(row.bpEjected + row.bpRemaining).toBeCloseTo(input.genomeLengthBp, 9);
      expect(row.bpRemaining).toBeLessThanOrEqual(priorRemaining);
      expect(row.bpRemaining).toBeGreaterThanOrEqual(ejection.equilibriumRemainingBp!);
      expect(row.timeSec).toBeGreaterThan(priorTime);
      priorRemaining = row.bpRemaining; priorTime = row.timeSec;
    }
    expect(ejection.trajectory.at(-1)!.timeSec).toBe(ejection.elapsedTimeSec);
    expect(ejection.trajectory.at(-1)!.bpRemaining).toBe(ejection.remainingBp);
  });

  it('separates force-balance, no-start, finite observation and numerical step-budget outcomes', () => {
    const balance = simulateEjectionTrajectory(inputs({ targetOsmoticAtm: 10, ejectionMobilityBpPerSecPn: 2000, observationTimeSec: 120 }));
    expect(balance.status).toBe('force-balance');
    expect(balance.equilibriumRemainingBp!).toBeGreaterThan(0);
    expect(balance.remainingBp - balance.equilibriumRemainingBp!).toBeLessThanOrEqual(0.01);
    expect(balance.completionTimeSec).toBeNull();
    expect(balance.remainingBp).toBeGreaterThan(0);
    const still = simulateEjectionTrajectory(inputs({ targetOsmoticAtm: 1000 }));
    expect(still.status).toBe('force-balance');
    expect(still.elapsedTimeSec).toBe(0);
    expect(still.remainingBp).toBe(40000);
    expect(still.trajectory[0].velocityBpPerSec).toBe(0);
    const short = simulateEjectionTrajectory(inputs({ observationTimeSec: 0.001 }));
    expect(short.status).toBe('time-limit');
    expect(short.elapsedTimeSec).toBe(0.001);
    const budget = simulateEjectionTrajectory(inputs({ integrationMaxSteps: 2 }));
    expect(budget.status).toBe('integration-limit');
    expect(budget.elapsedTimeSec).toBe(0.1);
    expect(budget.completionTimeSec).toBeNull();
    expect(budget.trajectory.at(-1)!.timeSec).toBe(0.1);
  });

  it('finishes small genomes with a partial final step, and reports zero elapsed time for an empty capsid', () => {
    const input = inputs({ genomeLengthBp: 1000, targetOsmoticAtm: 0 });
    const complete = simulateEjectionTrajectory(input);
    expect(complete.status).toBe('complete');
    expect(complete.remainingBp).toBe(0);
    expect(complete.completionTimeSec).toBe(complete.elapsedTimeSec);
    expect(complete.trajectory.at(-1)!.fractionEjected).toBe(1);
    expect(complete.trajectory.at(-1)!.velocityBpPerSec).toBe(0);
    const tiny = simulateEjectionTrajectory(inputs({ genomeLengthBp: 1, targetOsmoticAtm: 0, ejectionMobilityBpPerSecPn: 100000 }));
    expect(tiny.status).toBe('complete');
    expect(tiny.completionTimeSec!).toBeGreaterThan(0);
    expect(tiny.completionTimeSec!).toBeLessThan(0.01);
    const empty = calculatePackagingEnergetics(inputs({ genomeLengthBp: 0 }));
    expect(empty.ejection.status).toBe('complete');
    expect(empty.ejection.completionTimeSec).toBe(0);
    expect(empty.packaging.completionTimeSec).toBe(0);
    expect(empty.full.forcePn).toBe(0);
  });

  it('converges under step refinement and scales kinetics, not equilibrium, with mobility', () => {
    const coarse = simulateEjectionTrajectory(inputs({ observationTimeSec: 5, integrationStepSec: 0.05 }));
    const fine = simulateEjectionTrajectory(inputs({ observationTimeSec: 5, integrationStepSec: 0.025 }));
    const reference = simulateEjectionTrajectory(inputs({ observationTimeSec: 5, integrationStepSec: 0.0125 }));
    expect(Math.abs(fine.remainingBp - reference.remainingBp)).toBeLessThan(Math.abs(coarse.remainingBp - reference.remainingBp));
    expect(Math.abs(coarse.remainingBp - reference.remainingBp)).toBeLessThan(5);
    const fast = simulateEjectionTrajectory(inputs({ observationTimeSec: 2.5, ejectionMobilityBpPerSecPn: 1000, integrationStepSec: 0.0125 }));
    expect(fast.equilibriumRemainingBp).toBe(fine.equilibriumRemainingBp);
    expect(fast.remainingBp).toBeCloseTo(fine.remainingBp, 7);
  });
});

describe('supported numerical domain', () => {
  it('rejects malformed parameters and oversized budgets rather than quietly clamping the evidence', () => {
    for (const bad of [NaN, Infinity, -1, 5000001, 1.5]) expect(() => calculatePackagingEnergetics(inputs({ genomeLengthBp: bad }))).toThrow();
    for (const bad of [NaN, 0, -1, 200001, 2.5]) expect(() => simulateEjectionTrajectory(inputs({ integrationMaxSteps: bad }))).toThrow();
    expect(() => calculatePackagingEnergetics(inputs({ temperatureK: 0 }))).toThrow();
    expect(() => calculatePackagingEnergetics(inputs({ monovalentM: 0, magnesiumMm: 0 }))).toThrow();
    expect(() => simulateEjectionTrajectory(inputs({ observationTimeSec: 600, integrationStepSec: 0.001 }))).toThrow('budget');
    expect(() => generateForceCurve(inputs(), 0)).toThrow();
    expect(() => generateForceCurve(inputs(), 2.5)).toThrow();
    expect(() => packagingMotorVelocityBpPerSec(-1, { velocity: 700, stallForce: 60 })).toThrow();
    expect(() => packagingCapacityBp(0)).toThrow();
    expect(() => packagingEnergyComponentsPnNm(100, 1000, 30, 0.1, NaN)).toThrow();
  });
});
