/**
 * A versioned, uncalibrated dsDNA teaching scenario built on the same spherical
 * energy law as the cursor and packaging motor. No viability, rupture pressure,
 * measured geometry, or host-cell injection outcome is inferred from a name.
 */
import type { PhageFull } from '../types';
import {
  capsidRadiusNm, debyeLengthNm, packagingCapacityBp, packagingEnergyComponentsPnNm,
  packagingMotorVelocityBpPerSec, packagingStateAt, PACKAGING_MIN_SPACING_NM,
  PACKAGING_MODEL_CONSTANTS,
} from '../simulation-implementations';

export const PACKAGING_ENERGETICS_MODEL = {
  id: 'spherical-dsdna-packaging',
  version: '2.0.0',
  energy: 'E = L [lp kBT / (2 Reff²) + A exp(-d/lambda)]',
  geometry: 'L = 0.34 N; phi = N/G; V = 4 pi R³/3; Reff = 3 R [1-(1-phi)^(4/3)]/(4 phi); d = sqrt(2 V/(sqrt(3) L))',
  force: 'F = dE/dL at fixed V, G; P = -dE/dV at fixed L, G',
  screening: 'I = monovalentM + 3 magnesiumMm/1000; lambda = 0.304 sqrt(T/298.15)/sqrt(I) nm',
  motor: 'v = v0 max(0, 1-F/Fstall); nominal ATP = packedBp * atpPerBp',
  ejection: 'dN/dt = -mobility max(0, F(N)-Pexternal pi Rexcluded²); 1 atm = 101325 Pa',
  constants: PACKAGING_MODEL_CONSTANTS,
  minimumSpacingNm: PACKAGING_MIN_SPACING_NM,
  assumptions: [
    'Spherical dsDNA shell with uniform hexagonal spacing; genome length sets shell fill, not a measured capsid occupancy.',
    'Geometry and motor presets are illustrative assumptions, never selected by phage name or gene annotation.',
    'The interaction amplitude is an uncalibrated energy per length in pN, not the published Purohit pressure amplitude F0.',
    'Ideal MgCl2 contributes 3c to ionic strength. Divalent binding, condensation and solvent-specific interactions are not modeled.',
    'Temperature scales kBT and Debye length while persistence length, dielectric constant and interaction amplitude stay fixed.',
    'External osmotic pressure acts on an assumed excluded DNA area. Mobility is an explicit constant, not a fitted ejection rate.',
    'Ejection starts from an assumed fully loaded capsid; motor feasibility is reported separately. No host cell, receptor or active injection mechanism is modeled.',
    'No viability, capsid rupture, or infectivity prediction is supplied.',
  ],
  references: [
    'https://doi.org/10.1073/pnas.0737893100',
    'https://doi.org/10.1529/biophysj.104.047134',
  ],
} as const;

export interface CapsidGeometry { name: string; innerRadius: number }
export interface MotorProperties { name: string; stallForce: number; velocity: number; atpPerBp: number }
/** Historical preset keys retained for the UI; every geometry is a sphere. */
export const CANONICAL_CAPSIDS: Record<string, CapsidGeometry> = {
  T4: { name: 'T4-inspired sphere (43 nm)', innerRadius: 43 },
  Lambda: { name: 'Lambda-inspired sphere (29 nm)', innerRadius: 29 },
  T7: { name: 'T7-inspired sphere (28 nm)', innerRadius: 28 },
  Phi29: { name: 'Phi29-inspired sphere (21 nm)', innerRadius: 21 },
};
export const CANONICAL_MOTORS: Record<string, MotorProperties> = {
  'T4-terminase': { name: 'Headful teaching preset', stallForce: 60, velocity: 700, atpPerBp: 0.5 },
  'Lambda-terminase': { name: 'Cos teaching preset', stallForce: 52, velocity: 600, atpPerBp: 0.5 },
  'Phi29-portal': { name: 'Phi29 teaching preset', stallForce: 57, velocity: 120, atpPerBp: 0.25 },
  'T7-terminase': { name: 'T7 teaching preset', stallForce: 55, velocity: 500, atpPerBp: 0.5 },
};

export interface PackagingEnergeticsOptions {
  /** Monovalent salt concentration, not total ionic strength. */
  ionicStrengthM?: number;
  magnesiumMm?: number;
  temperatureK?: number;
  capsidOverride?: CapsidGeometry;
  motorOverride?: MotorProperties;
  targetOsmoticAtm?: number;
  excludedDnaRadiusNm?: number;
  ejectionMobilityBpPerSecPn?: number;
  observationTimeSec?: number;
  integrationStepSec?: number;
  integrationMaxSteps?: number;
}
/** All numerical inputs required to reproduce a scenario without a catalog. */
export interface PackagingModelInputs {
  genomeLengthBp: number;
  capsid: CapsidGeometry;
  motor: MotorProperties;
  monovalentM: number;
  magnesiumMm: number;
  temperatureK: number;
  targetOsmoticAtm: number;
  excludedDnaRadiusNm: number;
  ejectionMobilityBpPerSecPn: number;
  observationTimeSec: number;
  integrationStepSec: number;
  integrationMaxSteps: number;
}
export interface ForceStep {
  fillFraction: number;
  packedBp: number;
  spacingNm: number | null;
  forcePn: number | null;
  pressureAtm: number | null;
  totalEnergyKbt: number | null;
  bendingEnergyKbt: number | null;
  interactionEnergyKbt: number | null;
  status: 'below-stall' | 'motor-stall' | 'packing-limit';
}
export interface EjectionTrajectoryStep {
  timeSec: number;
  fractionEjected: number;
  bpEjected: number;
  bpRemaining: number;
  velocityBpPerSec: number;
  internalPressureAtm: number;
  drivingForcePn: number;
  opposingForcePn: number;
  netForcePn: number;
}
export interface EjectionResult {
  status: 'complete' | 'force-balance' | 'time-limit' | 'packing-limit' | 'integration-limit';
  trajectory: EjectionTrajectoryStep[];
  elapsedTimeSec: number;
  completionTimeSec: number | null;
  equilibriumRemainingBp: number | null;
  remainingBp: number;
  /** Force balance is approached to this numerical length tolerance, never claimed exact at finite time. */
  balanceToleranceBp: number;
}
export interface PackagingEnergeticsResult {
  model: typeof PACKAGING_ENERGETICS_MODEL;
  inputs: PackagingModelInputs;
  effectiveIonicStrengthM: number;
  debyeLengthNm: number;
  capsidVolumeNm3: number;
  capacityBp: number;
  dnaPackingDensityMgMl: number;
  full: ForceStep;
  packaging: {
    status: 'complete-under-model' | 'motor-stall' | 'packing-limit';
    reachableBp: number;
    completionTimeSec: number | null;
    nominalAtpToReachableLength: number;
  };
  forceCurve: ForceStep[];
  ejection: EjectionResult;
}
export interface CapsidPackagingEnergetics extends PackagingEnergeticsResult {
  source: { phageId: number; phageName: string; genomeType: string | null; morphology: string | null };
}

function bounded(value: number, name: string, min: number, max: number): void {
  if (!Number.isFinite(value) || value < min || value > max) throw new Error(`${name} must be finite and between ${min} and ${max}.`);
}
function validateInputs(input: PackagingModelInputs): void {
  bounded(input.genomeLengthBp, 'Genome length (bp)', 0, 5_000_000);
  if (!Number.isInteger(input.genomeLengthBp)) throw new Error('Genome length must be an integer number of base pairs.');
  bounded(input.capsid.innerRadius, 'Spherical inner radius (nm)', 10, 100);
  bounded(input.motor.stallForce, 'Motor stall force (pN)', 0.01, 1000);
  bounded(input.motor.velocity, 'Unloaded motor velocity (bp/s)', 0.01, 100_000);
  bounded(input.motor.atpPerBp, 'Nominal ATP per bp', 0, 100);
  bounded(input.monovalentM, 'Monovalent salt (M)', 0, 1);
  bounded(input.magnesiumMm, 'Magnesium chloride (mM)', 0, 100);
  if (input.monovalentM + 3 * input.magnesiumMm / 1000 <= 0) throw new Error('Total ionic strength must be positive.');
  bounded(input.temperatureK, 'Temperature (K)', 273.15, 333.15);
  bounded(input.targetOsmoticAtm, 'External osmotic pressure (atm)', 0, 1000);
  bounded(input.excludedDnaRadiusNm, 'Excluded DNA radius (nm)', 0.5, 10);
  bounded(input.ejectionMobilityBpPerSecPn, 'Ejection mobility (bp/s/pN)', 0.01, 100_000);
  bounded(input.observationTimeSec, 'Observation duration (s)', 0, 600);
  bounded(input.integrationStepSec, 'Integration step (s)', 0.001, 0.1);
  bounded(input.integrationMaxSteps, 'Integration step budget', 1, 200_000);
  if (!Number.isInteger(input.integrationMaxSteps)) throw new Error('Integration step budget must be an integer.');
  if (input.observationTimeSec / input.integrationStepSec > 200_000) throw new Error('Ejection integration exceeds the 200000 step budget.');
}

export function calculateEffectiveDebyeLength(monovalentM: number, magnesiumMm: number, temperatureK = 298.15): number {
  bounded(monovalentM, 'Monovalent salt (M)', 0, 1);
  bounded(magnesiumMm, 'Magnesium chloride (mM)', 0, 100);
  return debyeLengthNm(monovalentM + 3 * magnesiumMm / 1000, temperatureK);
}

function evaluator(input: PackagingModelInputs) {
  const ionic = input.monovalentM + 3 * input.magnesiumMm / 1000;
  return (bp: number) => packagingStateAt(bp, input.genomeLengthBp, null, ionic, input.capsid.innerRadius, input.temperatureK);
}
function forceStep(input: PackagingModelInputs, packedBp: number): ForceStep {
  const state = evaluator(input)(packedBp);
  const beyondCapacity = packedBp > packagingCapacityBp(input.capsid.innerRadius) * (1 + 1e-12);
  const energies = beyondCapacity ? null : packagingEnergyComponentsPnNm(packedBp, input.genomeLengthBp,
    input.capsid.innerRadius, input.monovalentM + 3 * input.magnesiumMm / 1000, input.temperatureK);
  const kbt = PACKAGING_MODEL_CONSTANTS.thermalEnergyPnNm * (input.temperatureK / PACKAGING_MODEL_CONSTANTS.referenceTemperatureK);
  return {
    fillFraction: state.fillFraction, packedBp, spacingNm: state.spacingNm,
    forcePn: beyondCapacity ? null : state.forcePn, pressureAtm: beyondCapacity ? null : state.pressureAtm,
    totalEnergyKbt: energies === null ? null : energies.totalPnNm / kbt,
    bendingEnergyKbt: energies === null ? null : energies.bendingPnNm / kbt,
    interactionEnergyKbt: energies === null ? null : energies.interactionPnNm / kbt,
    status: beyondCapacity ? 'packing-limit' : state.forcePn >= input.motor.stallForce ? 'motor-stall' : 'below-stall',
  };
}

/** Includes empty/full endpoints and the exact geometric packing boundary. */
export function generateForceCurve(input: PackagingModelInputs, intervals = 20): ForceStep[] {
  validateInputs(input);
  bounded(intervals, 'Curve intervals', 1, 1000);
  if (!Number.isInteger(intervals)) throw new Error('Curve intervals must be an integer.');
  if (input.genomeLengthBp === 0) return [forceStep(input, 0)];
  const points = Array.from({ length: intervals + 1 }, (_, i) => input.genomeLengthBp * (i / intervals));
  const capacity = packagingCapacityBp(input.capsid.innerRadius);
  if (capacity < input.genomeLengthBp) points.push(capacity);
  return [...new Set(points)].sort((a, b) => a - b).map(bp => forceStep(input, bp));
}

/** Monotone force root with a length bracket; endpoint values handled by caller. */
function forceRoot(force: (bp: number) => number, target: number, maximumBp: number): number {
  let low = 0, high = maximumBp;
  for (let i = 0; i < 70; i++) {
    const mid = (low + high) / 2;
    if (force(mid) < target) low = mid; else high = mid;
  }
  return (low + high) / 2;
}

function packagingOutcome(input: PackagingModelInputs): PackagingEnergeticsResult['packaging'] {
  const force = (bp: number) => evaluator(input)(bp).forcePn;
  const limit = Math.min(input.genomeLengthBp, packagingCapacityBp(input.capsid.innerRadius));
  let status: PackagingEnergeticsResult['packaging']['status'] = limit < input.genomeLengthBp ? 'packing-limit' : 'complete-under-model';
  let reachableBp = limit;
  if (input.genomeLengthBp > 0 && force(limit) >= input.motor.stallForce) {
    status = 'motor-stall';
    reachableBp = force(0) >= input.motor.stallForce ? 0 : forceRoot(force, input.motor.stallForce, limit);
  }
  let completionTimeSec: number | null = null;
  if (status === 'complete-under-model') {
    // bp = G(1-u^3) regularizes the shell's endpoint cube root. Simpson's
    // quadrature integrates dt = dbp/v(F), with an explicit convergence check.
    const integrand = (u: number) => u === 0 ? 0 : 3 * input.genomeLengthBp * u * u /
      packagingMotorVelocityBpPerSec(force(input.genomeLengthBp * (1 - u ** 3)), input.motor);
    let previous = NaN;
    for (let n = 64; n <= 32768; n *= 2) {
      let sum = integrand(0) + integrand(1);
      for (let j = 1; j < n; j++) sum += (j % 2 === 0 ? 2 : 4) * integrand(j / n);
      const value = sum / (3 * n);
      if (Number.isFinite(previous) && Math.abs(value - previous) <= 1e-6 * Math.max(1, value)) {
        completionTimeSec = value;
        break;
      }
      previous = value;
    }
    if (completionTimeSec === null) throw new Error('Packaging time did not converge within the numerical budget.');
  }
  return { status, reachableBp, completionTimeSec, nominalAtpToReachableLength: reachableBp * input.motor.atpPerBp };
}

/**
 * Constant-mobility ejection under the same stored-energy derivative as loading.
 * Osmotic resistance is FORCE = external pressure * excluded DNA cross-section,
 * not a subtraction from the internal thermodynamic pressure (Purohit 2005,
 * equations 35-36). The trajectory never starts outside the spacing domain.
 */
export function simulateEjectionTrajectory(input: PackagingModelInputs): EjectionResult {
  validateInputs(input);
  const genome = input.genomeLengthBp, tolerance = 0.01;
  if (genome > packagingCapacityBp(input.capsid.innerRadius) * (1 + 1e-12)) {
    return { status: 'packing-limit', trajectory: [], elapsedTimeSec: 0, completionTimeSec: null,
      equilibriumRemainingBp: null, remainingBp: genome, balanceToleranceBp: tolerance };
  }
  const stateAt = evaluator(input);
  const opposing = input.targetOsmoticAtm * PACKAGING_MODEL_CONSTANTS.pascalsPerAtm / 1e6 * Math.PI * input.excludedDnaRadiusNm ** 2;
  const velocity = (bp: number) => bp <= 0 ? 0 : input.ejectionMobilityBpPerSecPn * Math.max(0, stateAt(bp).forcePn - opposing);
  const startForce = stateAt(genome).forcePn;
  const equilibrium = genome === 0 ? 0 : startForce <= opposing ? genome : stateAt(0).forcePn >= opposing ? 0
    : forceRoot(bp => stateAt(bp).forcePn, opposing, genome);
  let remaining = genome, time = 0;
  const point = (): EjectionTrajectoryStep => {
    const state = stateAt(remaining);
    return { timeSec: time, fractionEjected: genome > 0 ? (genome - remaining) / genome : 0,
      bpEjected: genome - remaining, bpRemaining: remaining, velocityBpPerSec: velocity(remaining),
      internalPressureAtm: state.pressureAtm, drivingForcePn: remaining > 0 ? state.forcePn : 0,
      opposingForcePn: opposing, netForcePn: remaining > 0 ? Math.max(0, state.forcePn - opposing) : 0 };
  };
  const trajectory = [point()];
  let status: EjectionResult['status'] = genome === 0 ? 'complete' : equilibrium === genome ? 'force-balance' : 'time-limit';
  for (let i = 0; status === 'time-limit' && time < input.observationTimeSec && i < input.integrationMaxSteps; i++) {
    const speed = velocity(remaining);
    if ((equilibrium > 0 || stateAt(0).forcePn <= opposing) && remaining - equilibrium <= tolerance) {
      status = 'force-balance'; break;
    }
    if (speed <= 0) { status = 'force-balance'; break; }
    let dt = Math.min(input.integrationStepSec, input.observationTimeSec - time);
    // Resolve the final fraction of a base pair with a partial time step; a
    // zero-speed empty limit is an asymptotic force balance, not completion.
    if (equilibrium === 0 && remaining <= tolerance && stateAt(0).forcePn > opposing) {
      const finishTime = remaining / velocity(remaining / 2);
      if (finishTime <= dt) { time += finishTime; remaining = 0; status = 'complete'; trajectory.push(point()); break; }
    }
    // Keep every midpoint inside the length bracket, including tiny genomes
    // with a high assumed mobility. Never step past a force-balance root.
    dt = Math.min(dt, (remaining - equilibrium) / (2 * speed));
    const midpoint = Math.max(equilibrium, remaining - speed * dt / 2);
    const midpointSpeed = velocity(midpoint);
    const displacement = midpointSpeed * dt;
    remaining = Math.max(equilibrium, remaining - displacement); time += dt;
    if (i % 20 === 19) trajectory.push(point());
  }
  if (status === 'time-limit' && equilibrium > 0 && remaining - equilibrium <= tolerance) status = 'force-balance';
  if (status === 'time-limit' && time < input.observationTimeSec) status = 'integration-limit';
  const last = trajectory[trajectory.length - 1];
  if (last.timeSec !== time || last.bpRemaining !== remaining) trajectory.push(point());
  return { status, trajectory, elapsedTimeSec: time, completionTimeSec: status === 'complete' ? time : null,
    equilibriumRemainingBp: equilibrium, remainingBp: remaining, balanceToleranceBp: tolerance };
}

/** Recompute directly from the exact numerical inputs included in JSON exports. */
export function calculatePackagingEnergetics(input: PackagingModelInputs): PackagingEnergeticsResult {
  validateInputs(input);
  const inputs = { ...input, capsid: { ...input.capsid }, motor: { ...input.motor } };
  const volume = 4 * Math.PI * inputs.capsid.innerRadius ** 3 / 3;
  return {
    model: PACKAGING_ENERGETICS_MODEL, inputs,
    effectiveIonicStrengthM: inputs.monovalentM + 3 * inputs.magnesiumMm / 1000,
    debyeLengthNm: calculateEffectiveDebyeLength(inputs.monovalentM, inputs.magnesiumMm, inputs.temperatureK),
    capsidVolumeNm3: volume, capacityBp: packagingCapacityBp(inputs.capsid.innerRadius),
    // 660 g/mol per bp, Avogadro molecules/mol, 1 nm^3 = 1e-21 mL.
    dnaPackingDensityMgMl: inputs.genomeLengthBp * 660 / 6.02214076e23 * 1000 / (volume * 1e-21),
    full: forceStep(inputs, inputs.genomeLengthBp), packaging: packagingOutcome(inputs),
    forceCurve: generateForceCurve(inputs), ejection: simulateEjectionTrajectory(inputs),
  };
}

export function analyzeCapsidPackagingEnergetics(phage: PhageFull, options: PackagingEnergeticsOptions = {}): CapsidPackagingEnergetics {
  if (phage.genomeLength === null) throw new Error('A known genome length is required for the packaging scenario.');
  return {
    source: { phageId: phage.id, phageName: phage.name, genomeType: phage.genomeType ?? null, morphology: phage.morphology ?? null },
    ...calculatePackagingEnergetics({
      genomeLengthBp: phage.genomeLength,
      capsid: options.capsidOverride ?? { name: 'Morphology teaching sphere', innerRadius: capsidRadiusNm(phage.morphology) },
      motor: options.motorOverride ?? CANONICAL_MOTORS['T4-terminase'],
      monovalentM: options.ionicStrengthM ?? 0.1, magnesiumMm: options.magnesiumMm ?? 0,
      temperatureK: options.temperatureK ?? 298.15, targetOsmoticAtm: options.targetOsmoticAtm ?? 3.5,
      excludedDnaRadiusNm: options.excludedDnaRadiusNm ?? 1, ejectionMobilityBpPerSecPn: options.ejectionMobilityBpPerSecPn ?? 500,
      observationTimeSec: options.observationTimeSec ?? 60, integrationStepSec: options.integrationStepSec ?? 0.05,
      integrationMaxSteps: options.integrationMaxSteps ?? 200_000,
    }),
  };
}
