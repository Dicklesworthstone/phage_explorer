/** Observed heavy-atom solvent-accessible area using spherical point quadrature.
 * Shrake & Rupley (1973), doi:10.1016/0022-2836(73)90011-9.
 * Bondi element radii (1964), doi:10.1021/j100785a001; H/D are omitted explicitly.
 * This independent implementation does not import or reproduce FreeSASA code.
 */
export const PROTEIN_SURFACE_LIMITS = {
  atoms: 32_768, pointsPerAtom: 9600, samplePoints: 16_000_000,
  neighborPairChecks: 20_000_000, neighborPairs: 1_000_000, pointChecks: 80_000_000,
  coordinateMagnitude: 1_000_000,
} as const;
export const PROTEIN_HEAVY_RADII = Object.freeze({ C: 1.70, N: 1.55, O: 1.52, S: 1.80 });
export type ProteinHeavyElement = keyof typeof PROTEIN_HEAVY_RADII;
/** Standard canonical residue atom names; optional terminal OXT is tracked separately.
 * wwPDB chemical component dictionary: https://www.wwpdb.org/data/ccd
 * A complete list here does not assert complete termini, hydrogens or biological structure.
 */
const STANDARD_HEAVY_NAMES: Readonly<Record<string, readonly string[]>> = Object.freeze(Object.fromEntries(Object.entries({
  A: 'N CA C O CB', R: 'N CA C O CB CG CD NE CZ NH1 NH2', N: 'N CA C O CB CG OD1 ND2',
  D: 'N CA C O CB CG OD1 OD2', C: 'N CA C O CB SG', Q: 'N CA C O CB CG CD OE1 NE2',
  E: 'N CA C O CB CG CD OE1 OE2', G: 'N CA C O', H: 'N CA C O CB CG ND1 CD2 CE1 NE2',
  I: 'N CA C O CB CG1 CG2 CD1', L: 'N CA C O CB CG CD1 CD2', K: 'N CA C O CB CG CD CE NZ',
  M: 'N CA C O CB CG SD CE', F: 'N CA C O CB CG CD1 CD2 CE1 CE2 CZ', P: 'N CA C O CB CG CD',
  S: 'N CA C O CB OG', T: 'N CA C O CB OG1 CG2', W: 'N CA C O CB CG CD1 CD2 NE1 CE2 CE3 CZ2 CZ3 CH2',
  Y: 'N CA C O CB CG CD1 CD2 CE1 CE2 CZ OH', V: 'N CA C O CB CG1 CG2',
}).map(([residue, names]) => [residue, Object.freeze(names.split(' '))])));

export function standardProteinHeavyAtomNames(aminoAcid: string): readonly string[] {
  const names = STANDARD_HEAVY_NAMES[aminoAcid];
  if (!names) throw new Error('Surface coverage requires a canonical amino-acid residue.');
  return names;
}
export interface ProteinSurfaceOptions { probeRadiusAngstrom?: number; pointsPerAtom?: number }
export type ResolvedProteinSurfaceOptions = { probeRadiusAngstrom: number; pointsPerAtom: number };
export interface ProteinSurfaceResidue {
  proteinId: string; labelAsymId: string; authAsymId: string; proteinPosition: number;
  labelSeqId: number; authSeqId: number; insertionCode: string; aminoAcid: string;
  component: 'query' | 'partners';
  observedHeavyAtoms: number; expectedStandardHeavyAtoms: number; observedStandardHeavyAtoms: number;
  missingAtomNames: string[]; terminalOxygens: number;
  isolatedSasaAngstrom2: number; complexSasaAngstrom2: number; buriedSasaAngstrom2: number;
}
export interface ProteinSurfaceResult extends ResolvedProteinSurfaceOptions {
  algorithm: 'shrake-rupley-fibonacci'; radii: 'bondi-1964-heavy'; scope: 'chain' | 'assembly';
  queryIsolatedSasaAngstrom2: number;
  /** All partners stay together when the query is removed; this is not a sum of isolated chains. */
  partnersIsolatedSasaAngstrom2: number | null;
  complexSasaAngstrom2: number;
  totalBuriedSasaAngstrom2: number | null;
  /** Half the total lost SASA; both conventions are reported explicitly. */
  interfaceAreaAngstrom2: number | null;
  residues: ProteinSurfaceResidue[];
  coverage: {
    selectedChains: number; proteinResidues: number; residuesWithHeavyAtoms: number; missingResidues: number;
    completeResidues: number; incompleteResidues: number; heavyAtoms: number;
    expectedStandardHeavyAtoms: number; observedStandardHeavyAtoms: number; terminalOxygens: number;
    hydrogensOmitted: number; zeroOccupancyAtoms: number; omittedAlternateAtoms: number;
  };
  limitations: string[];
}
export function resolveProteinSurfaceOptions(value: unknown): ResolvedProteinSurfaceOptions {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => key !== 'probeRadiusAngstrom' && key !== 'pointsPerAtom')) {
    throw new Error('Surface settings require only a probe radius and points per atom.');
  }
  const raw = value as ProteinSurfaceOptions;
  const probeRadiusAngstrom = raw.probeRadiusAngstrom === undefined ? 1.4 : raw.probeRadiusAngstrom;
  const pointsPerAtom = raw.pointsPerAtom === undefined ? 960 : raw.pointsPerAtom;
  if (typeof probeRadiusAngstrom !== 'number' || !Number.isFinite(probeRadiusAngstrom)
    || probeRadiusAngstrom < 0 || probeRadiusAngstrom > 5) throw new Error('Surface probe radius must be between 0 and 5 Angstroms.');
  if (!Number.isSafeInteger(pointsPerAtom) || pointsPerAtom < 60 || pointsPerAtom > PROTEIN_SURFACE_LIMITS.pointsPerAtom) {
    throw new Error('Surface points per atom must be an integer from 60 to 9,600.');
  }
  return { probeRadiusAngstrom, pointsPerAtom };
}

export interface ExpandedSurfaceSphere {
  x: number; y: number; z: number; radius: number;
  /** Zero is the query chain, one is the group of supplied partners. */
  component: 0 | 1;
}
export interface SphereSurfaceAreas { isolated: number[]; complex: number[] }
const active = (signal?: AbortSignal) => { if (signal?.aborted) throw new DOMException('Protein surface calculation cancelled.', 'AbortError'); };

/** Surface of the supplied expanded spheres, before residue aggregation.
 * Isolated means the atom's component, so partner-partner occlusion is retained.
 * The exact same points measure isolated and complex area, ensuring burial is
 * nonnegative. Coincident equal spheres are ambiguous residue ownership and rejected.
 */
export function measureExpandedSphereSurface(spheres: readonly ExpandedSurfaceSphere[], pointsPerAtom: number,
  signal?: AbortSignal): SphereSurfaceAreas {
  active(signal);
  if (!Array.isArray(spheres) || !spheres.length || spheres.length > PROTEIN_SURFACE_LIMITS.atoms) throw new Error('Surface calculation requires 1–32,768 selected heavy atoms.');
  resolveProteinSurfaceOptions({ pointsPerAtom });
  if (spheres.length * pointsPerAtom > PROTEIN_SURFACE_LIMITS.samplePoints) throw new Error('Surface calculation exceeds 16,000,000 atom/sample points. Reduce the sampling resolution or select fewer chains.');
  let maxRadius = 0;
  const centers = new Map<string, Set<number>>();
  for (const sphere of spheres) {
    if (!sphere || ![sphere.x, sphere.y, sphere.z].every(value => typeof value === 'number' && Number.isFinite(value)
      && Math.abs(value) <= PROTEIN_SURFACE_LIMITS.coordinateMagnitude)
      || typeof sphere.radius !== 'number' || !Number.isFinite(sphere.radius) || sphere.radius <= 0 || sphere.radius > 10
      || sphere.component !== 0 && sphere.component !== 1) throw new Error('Surface spheres require finite coordinates within ±1,000,000 Angstroms, positive radii at most 10, and an explicit component.');
    const center = JSON.stringify([sphere.x, sphere.y, sphere.z]), radii = centers.get(center) ?? new Set<number>();
    if (radii.has(sphere.radius)) throw new Error('Coincident equal-radius heavy atoms have ambiguous surface ownership; select a consistent structure or alternate conformer.');
    radii.add(sphere.radius); centers.set(center, radii);
    maxRadius = Math.max(maxRadius, sphere.radius);
  }
  const width = 2 * maxRadius;
  const key = (x: number, y: number, z: number) => x + ',' + y + ',' + z;
  const cells = new Map<string, number[]>(), own = spheres.map(() => [] as number[]), other = spheres.map(() => [] as number[]);
  let pairChecks = 0, neighborPairs = 0;
  // Cell width is at least every sum of radii. Only 27 adjacent cells can occlude.
  for (let i = 0; i < spheres.length; i++) {
    if (i % 128 === 0) active(signal);
    const a = spheres[i], cx = Math.floor(a.x / width), cy = Math.floor(a.y / width), cz = Math.floor(a.z / width);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      for (const j of cells.get(key(cx + dx, cy + dy, cz + dz)) ?? []) {
        if (++pairChecks > PROTEIN_SURFACE_LIMITS.neighborPairChecks) throw new Error('Surface calculation exceeds 20,000,000 neighbor-pair checks. Select fewer atoms/chains.');
        const b = spheres[j], x = a.x - b.x, y = a.y - b.y, z = a.z - b.z, sum = a.radius + b.radius;
        if (x * x + y * y + z * z >= sum * sum) continue; // Tangent spheres bury zero area.
        if (++neighborPairs > PROTEIN_SURFACE_LIMITS.neighborPairs) throw new Error('Surface calculation exceeds 1,000,000 overlapping sphere pairs. The supplied coordinates are too dense for this bounded method.');
        const lists = a.component === b.component ? own : other;
        lists[i].push(j); lists[j].push(i);
      }
    }
    const cellKey = key(cx, cy, cz), cell = cells.get(cellKey) ?? [];
    cell.push(i); cells.set(cellKey, cell);
  }
  const points = new Float64Array(3 * pointsPerAtom), angle = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < pointsPerAtom; i++) {
    const z = 1 - 2 * (i + 0.5) / pointsPerAtom, radius = Math.sqrt(Math.max(0, 1 - z * z)), theta = angle * i;
    points[3 * i] = radius * Math.cos(theta); points[3 * i + 1] = radius * Math.sin(theta); points[3 * i + 2] = z;
  }
  const isolated: number[] = [], complex: number[] = [];
  let pointChecks = 0;
  for (let i = 0; i < spheres.length; i++) {
    active(signal);
    const a = spheres[i], area = 4 * Math.PI * a.radius * a.radius;
    if (!own[i].length && !other[i].length) { isolated.push(area); complex.push(area); continue; }
    const hidden = (neighbors: number[], x: number, y: number, z: number): boolean => {
      for (const j of neighbors) {
        if (++pointChecks > PROTEIN_SURFACE_LIMITS.pointChecks) throw new Error('Surface calculation exceeds 80,000,000 point-occlusion checks. Reduce the sampling resolution or select fewer atoms/chains.');
        const b = spheres[j], dx = a.x - b.x + x, dy = a.y - b.y + y, dz = a.z - b.z + z;
        if (dx * dx + dy * dy + dz * dz < b.radius * b.radius) return true;
      }
      return false;
    };
    let ownExposed = 0, complexExposed = 0;
    for (let p = 0; p < pointsPerAtom; p++) {
      if (p % 512 === 0) active(signal);
      const x = points[3 * p] * a.radius, y = points[3 * p + 1] * a.radius, z = points[3 * p + 2] * a.radius;
      if (hidden(own[i], x, y, z)) continue;
      ownExposed++;
      if (!hidden(other[i], x, y, z)) complexExposed++;
    }
    isolated.push(area * ownExposed / pointsPerAtom);
    complex.push(area * complexExposed / pointsPerAtom);
  }
  active(signal);
  return { isolated, complex };
}
