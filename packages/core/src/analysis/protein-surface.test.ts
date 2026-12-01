import { describe, expect, test } from 'bun:test';
import { createAnalysisRecord, serializeAnalysisRecord } from '../analysis-result';
import { parseProteinCoordinates, prepareProteinCoordinateInput, parseProteinAlignmentFasta } from '../protein-reference';
import { createProteinCoordinateExperiment, exportProteinCoordinateTsv, replayProteinCoordinateExperiment } from './tail-fiber-structure';
import { measureExpandedSphereSurface, PROTEIN_SURFACE_LIMITS, resolveProteinSurfaceOptions, type ExpandedSurfaceSphere } from './protein-surface';

const headers = ['group_PDB', 'type_symbol', 'label_atom_id', 'label_alt_id', 'label_comp_id', 'label_asym_id',
  'label_seq_id', 'auth_asym_id', 'auth_seq_id', 'pdbx_PDB_ins_code', 'Cartn_x', 'Cartn_y', 'Cartn_z', 'occupancy', 'pdbx_PDB_model_num'];
const atomRows = [
  'ATOM N N . ALA A 1 X 10 ? -1.45 0 0 1 1',
  'ATOM C CA . ALA A 1 X 10 ? 0 0 0 1 1',
  'ATOM C C . ALA A 1 X 10 ? 1.52 0 0 1 1',
  'ATOM O O . ALA A 1 X 10 ? 2.1 1 0 1 1',
  'ATOM C CB . ALA A 1 X 10 ? 0 1.52 0 1 1',
  'ATOM N N . GLY B 1 Y 20 ? 4.55 0 0 1 1',
  'ATOM C CA . GLY B 1 Y 20 ? 6 0 0 1 1',
  'ATOM C C . GLY B 1 Y 20 ? 7.52 0 0 1 1',
  'ATOM O O . GLY B 1 Y 20 ? 8.1 1 0 1 1',
];
const cif = (rows = atomRows) => 'data_surface_fixture\nloop_\n' + headers.map(name => '_atom_site.' + name).join('\n') + '\n' + rows.join('\n') + '\n#\n';
const provenance = { kind: 'demo' as const, description: 'Hand-specified atom geometry; not a biological structure.', reference: null };
const input = (rows = atomRows, protein = 'A', start = 1) => prepareProteinCoordinateInput(cif(rows), '>query\n' + protein + '\n',
  'surface.cif', { labelAsymId: 'A', proteinStart: start }, provenance);
const alignment = { proteinId: 'query', input: parseProteinAlignmentFasta('>query\nA\n>other\nS\n', 'surface.faa', provenance) };
const partners = [{ protein: { id: 'partner', description: '', sequence: 'G' }, labelAsymId: 'B', proteinStart: 1, alternateLocation: null }];
function sphere(radius: number, z = 0, component: 0 | 1 = 0): ExpandedSurfaceSphere { return { x: 0, y: 0, z, radius, component }; }
function close(actual: number, expected: number, tolerance = 1e-10) { expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tolerance); }

describe('independent expanded-sphere surface geometry', () => {
  test('single, separated and tangent spheres have their exact analytical areas', () => {
    const single = measureExpandedSphereSurface([sphere(2)], 60);
    close(single.isolated[0], 16 * Math.PI); close(single.complex[0], 16 * Math.PI);
    for (const distance of [4, 20]) {
      const areas = measureExpandedSphereSurface([sphere(2), sphere(2, distance, 1)], 960);
      areas.isolated.forEach(area => close(area, 16 * Math.PI));
      areas.complex.forEach(area => close(area, 16 * Math.PI));
    }
  });

  test('equal and unequal two-sphere overlaps agree with independently derived spherical caps', () => {
    // R=2,d=2: each hidden cap has h=1 and area 2*pi*R*h=4*pi.
    const equal = measureExpandedSphereSurface([sphere(2), sphere(2, 2, 1)], 960);
    equal.isolated.forEach(area => close(area, 16 * Math.PI));
    equal.complex.forEach(area => close(area, 12 * Math.PI));
    close(equal.isolated.reduce((sum, area) => sum + area, 0) - equal.complex.reduce((sum, area) => sum + area, 0), 8 * Math.PI);
    // R=3,r=2,d=4: intersection plane at 21/8 from the first center.
    // Cap heights 3/8 and 5/8 give lost areas 9*pi/4 and 5*pi/2.
    const unequal = measureExpandedSphereSurface([sphere(3), sphere(2, 4, 1)], 960);
    close(unequal.complex[0], 33.75 * Math.PI); close(unequal.complex[1], 13.5 * Math.PI);
    const contained = measureExpandedSphereSurface([sphere(3), sphere(1, 0.5, 1)], 960);
    close(contained.complex[0], 36 * Math.PI); close(contained.complex[1], 0);
  });

  test('partner groups retain their mutual occlusion when the query is removed', () => {
    // Three R=2 spheres along z=0,2,4. Query is z=0; both others are one group.
    // Partner-group area=24*pi, whole complex=32*pi, lost two-sided area=8*pi.
    const areas = measureExpandedSphereSurface([sphere(2), sphere(2, 2, 1), sphere(2, 4, 1)], 960);
    close(areas.isolated[0], 16 * Math.PI);
    close(areas.isolated[1] + areas.isolated[2], 24 * Math.PI);
    close(areas.complex.reduce((sum, area) => sum + area, 0), 32 * Math.PI);
    const sameComponent = measureExpandedSphereSurface([sphere(2), sphere(2, 2)], 960);
    expect(sameComponent.isolated).toEqual(sameComponent.complex);
    sameComponent.isolated.forEach(area => close(area, 12 * Math.PI));
  });

  test('translation and input permutation preserve areas; rotated caps agree within quadrature resolution', () => {
    const original = [sphere(2), sphere(2, 2, 1)], baseline = measureExpandedSphereSurface(original, 960);
    expect(measureExpandedSphereSurface(original.map(atom => ({ ...atom, x: atom.x - 20, y: atom.y + 7, z: atom.z + 9 })), 960)).toEqual(baseline);
    const reversed = measureExpandedSphereSurface([...original].reverse(), 960);
    expect(reversed.complex).toEqual([...baseline.complex].reverse());
    const direction = [1, 2, 3].map(value => value / Math.sqrt(14));
    for (const sign of [-1, 1]) {
      const rotated = measureExpandedSphereSurface([sphere(2), { ...sphere(2, 0, 1),
        x: sign * 2 * direction[0], y: sign * 2 * direction[1], z: sign * 2 * direction[2] }], 9600);
      rotated.complex.forEach(area => close(area, 12 * Math.PI, 0.002 * 12 * Math.PI));
    }
  });

  test('bounds coordinates, ambiguous centers, sample products and dense neighbor storage', () => {
    expect(() => measureExpandedSphereSurface([], 960)).toThrow(/selected heavy atoms/);
    expect(() => measureExpandedSphereSurface([sphere(2), sphere(2, 0, 1)], 960)).toThrow(/Coincident/);
    expect(() => measureExpandedSphereSurface([{ ...sphere(2), x: 1_000_001 }], 960)).toThrow(/coordinates/);
    expect(() => measureExpandedSphereSurface(Array.from({ length: PROTEIN_SURFACE_LIMITS.atoms + 1 }, () => sphere(2)), 60)).toThrow(/32,768/);
    expect(() => measureExpandedSphereSurface(Array.from({ length: 1667 }, (_, i) => sphere(2, 10 * i)), 9600)).toThrow(/16,000,000/);
    expect(() => measureExpandedSphereSurface(Array.from({ length: 1420 }, (_, i) => sphere(2, i / 100_000)), 60)).toThrow(/1,000,000 overlapping/);
    const controller = new AbortController(); controller.abort();
    expect(() => measureExpandedSphereSurface([sphere(2)], 960, controller.signal)).toThrow(/cancelled/);
  });
});

describe('mapped observed-heavy-atom surface experiments', () => {
  test('preserves all four captured legacy records when surface is omitted', async () => {
    // Recorded before changing parser/producer; these are compatibility controls, not geometric oracles.
    const cases = [
      [input(), '1', '36e45e74fb47a831a67a820821bcb6b2c01614cccdbcca9996d6ec569edf0a5b'],
      [{ ...input(), alignment }, '2', '883eea251a0902b2cd96cf9bdbe716ac4d394002c4f9b8cf2e8b1bb513bb5020'],
      [{ ...input(), partners }, '3', '0c07f4a0906e0019433c960dacadedcd6c16a9a70eaaaded0fccf2fa79a3e4ca'],
      [{ ...input(), alignment, partners }, '3', 'fdb2fedef5d4c43f68e2aefc6358403f63b97a50ccffe79ccc0610c7ec2c4622'],
    ] as const;
    for (const [raw, version, resultId] of cases) {
      const experiment = await createProteinCoordinateExperiment(raw);
      expect(experiment.record.method.version).toBe(version);
      expect(experiment.record.resultId).toBe(resultId);
      expect(experiment.result.surface).toBeUndefined();
      expect((await replayProteinCoordinateExperiment(serializeAnalysisRecord(experiment.record))).record).toEqual(experiment.record);
      expect(() => exportProteinCoordinateTsv(experiment.record, 'surface')).toThrow(/opt-in heavy-atom surface/);
    }
  });

  test('CA-only geometry is explicitly incomplete and a single observed atom has exact Bondi-plus-probe area', async () => {
    const raw = input([atomRows[1]], 'GA', 2);
    const experiment = await createProteinCoordinateExperiment(raw, { surface: {} }), surface = experiment.result.surface!;
    expect(experiment.record.method.version).toBe('4');
    expect(experiment.options.surface).toEqual({ probeRadiusAngstrom: 1.4, pointsPerAtom: 960 });
    close(surface.queryIsolatedSasaAngstrom2, 4 * Math.PI * 3.1 ** 2);
    expect(surface.complexSasaAngstrom2).toBe(surface.queryIsolatedSasaAngstrom2);
    expect(surface.partnersIsolatedSasaAngstrom2).toBeNull();
    expect(surface.totalBuriedSasaAngstrom2).toBeNull(); expect(surface.interfaceAreaAngstrom2).toBeNull();
    expect(surface.coverage).toEqual({ selectedChains: 1, proteinResidues: 2, residuesWithHeavyAtoms: 1, missingResidues: 1,
      completeResidues: 0, incompleteResidues: 1, heavyAtoms: 1, expectedStandardHeavyAtoms: 9, observedStandardHeavyAtoms: 1,
      terminalOxygens: 0, hydrogensOmitted: 0, zeroOccupancyAtoms: 0, omittedAlternateAtoms: 0 });
    expect(surface.residues[0]).toMatchObject({ proteinPosition: 2, labelSeqId: 1, authSeqId: 10, authAsymId: 'X',
      aminoAcid: 'A', expectedStandardHeavyAtoms: 5, missingAtomNames: ['N', 'C', 'O', 'CB'] });
    const zeroProbe = await createProteinCoordinateExperiment(raw, { surface: { probeRadiusAngstrom: 0 } });
    close(zeroProbe.result.surface!.queryIsolatedSasaAngstrom2, 4 * Math.PI * 1.7 ** 2);
    expect(zeroProbe.record.resultId).not.toBe(experiment.record.resultId);
  });

  test('two mapped CA spheres expose independently known interface area and all source identities', async () => {
    const raw = { ...input([atomRows[1], 'ATOM C CA . GLY B 1 Y 20 ? 0 0 3.1 1 1']), partners };
    const experiment = await createProteinCoordinateExperiment(raw, { surface: {} }), surface = experiment.result.surface!;
    // Equal expanded R=3.1 spheres at d=R: each hidden spherical cap is pi*R^2.
    close(surface.queryIsolatedSasaAngstrom2, 4 * Math.PI * 3.1 ** 2);
    close(surface.partnersIsolatedSasaAngstrom2!, 4 * Math.PI * 3.1 ** 2);
    close(surface.complexSasaAngstrom2, 6 * Math.PI * 3.1 ** 2);
    close(surface.totalBuriedSasaAngstrom2!, 2 * Math.PI * 3.1 ** 2);
    close(surface.interfaceAreaAngstrom2!, Math.PI * 3.1 ** 2);
    expect(surface.residues.map(row => [row.component, row.labelAsymId, row.proteinId, row.authSeqId])).toEqual([
      ['query', 'A', 'query', 10], ['partners', 'B', 'partner', 20] ]);
    expect(surface.coverage.incompleteResidues).toBe(2);
    expect(surface.residues[0].missingAtomNames).toEqual(['N', 'C', 'O', 'CB']);
    expect(surface.residues[1].missingAtomNames).toEqual(['N', 'C', 'O']);
    const exported = exportProteinCoordinateTsv(experiment.record, 'surface');
    expect(exported).toContain('interfaceAreaAngstrom2');
    expect(exported).toContain('missing_heavy_atom_names');
    expect(exported).toContain('partners\tpartner\tB\tY\t1\t1\t20');
    expect(exportProteinCoordinateTsv(experiment.record)).toContain('isolated_sasa_angstrom2');
  });

  test('representative complete alanine/glycine residues retain nine heavy atoms and coexist with the exact MSA', async () => {
    const raw = { ...input(), partners, alignment };
    const parsed = parseProteinCoordinates(raw, { heavyAtoms: 'all' });
    expect(parsed.chain.coordinates).toHaveLength(1); expect(parsed.heavyAtoms).toHaveLength(5);
    expect(parsed.partners![0].heavyAtoms).toHaveLength(4);
    const experiment = await createProteinCoordinateExperiment(raw, { surface: { pointsPerAtom: 240 } });
    const surface = experiment.result.surface!;
    expect(surface.coverage).toMatchObject({ heavyAtoms: 9, selectedChains: 2, proteinResidues: 2, completeResidues: 2,
      incompleteResidues: 0, missingResidues: 0, expectedStandardHeavyAtoms: 9, observedStandardHeavyAtoms: 9 });
    expect(surface.residues.map(row => row.missingAtomNames)).toEqual([[], []]);
    expect(surface.totalBuriedSasaAngstrom2!).toBeGreaterThan(0);
    close(surface.interfaceAreaAngstrom2! * 2, surface.totalBuriedSasaAngstrom2!);
    close(surface.queryIsolatedSasaAngstrom2 + surface.partnersIsolatedSasaAngstrom2! - surface.complexSasaAngstrom2, surface.totalBuriedSasaAngstrom2!);
    expect(experiment.result.residues[0].alignment?.entropyBits).toBe(1);
    expect(experiment.record.inputs[0].data).toEqual(raw);
    expect((await replayProteinCoordinateExperiment(serializeAnalysisRecord(experiment.record))).record).toEqual(experiment.record);
    const chainOnly = await createProteinCoordinateExperiment(raw, { contactScope: 'chain', surface: { pointsPerAtom: 240 } });
    expect(chainOnly.result.surface!.coverage.selectedChains).toBe(1);
    expect(chainOnly.result.surface!.coverage.heavyAtoms).toBe(5);
    expect(chainOnly.result.surface!.totalBuriedSasaAngstrom2).toBeNull();
  });

  test('heavy-atom alternate selection and missing atoms retain exact source coverage', async () => {
    const alternateRows = [...atomRows.slice(0, 4), atomRows[4].replace('CB .', 'CB A'),
      'ATOM C CB B ALA A 1 X 10 ? 0 -1.52 0 1 1'];
    const raw = input(alternateRows);
    expect(() => parseProteinCoordinates(raw, { heavyAtoms: 'query' })).toThrow(/Alternate heavy-atom/);
    const selected = { ...raw, structure: { ...raw.structure, alternateLocation: 'A' } };
    const result = await createProteinCoordinateExperiment(selected, { surface: {} });
    expect(result.result.surface!.coverage).toMatchObject({ heavyAtoms: 5, completeResidues: 1, omittedAlternateAtoms: 1 });
    const inspected = parseProteinCoordinates(selected);
    expect(inspected.chain.coordinates).toEqual(parseProteinCoordinates(raw).chain.coordinates);
    expect(inspected.selection).toMatchObject({ alternateLocation: 'A', omittedAlternateAtoms: 0, zeroOccupancyAtoms: 0 });
    expect(inspected.heavyAtoms).toBeUndefined();
    const caOnly = await createProteinCoordinateExperiment(selected);
    expect(caOnly.record.method.version).toBe('1');
    expect(caOnly.result.surface).toBeUndefined();
    expect((await replayProteinCoordinateExperiment(serializeAnalysisRecord(caOnly.record))).record).toEqual(caOnly.record);
    // A conformer witness may precede its shared C-alpha in an atom_site loop.
    const beforeCa = { ...selected, structure: { ...selected.structure, content: cif([...alternateRows].reverse()) } };
    expect(parseProteinCoordinates(beforeCa).chain).toEqual(inspected.chain);
    expect(() => parseProteinCoordinates({ ...selected, structure: { ...selected.structure, alternateLocation: 'C' } })).toThrow(/requested alternate location is absent/);
    for (const invalidWitness of [
      alternateRows[4].replace('ATOM C CB', 'HETATM C CB'), alternateRows[4].replace('ATOM C CB', 'ATOM O CB'),
      alternateRows[4].replace('CB A', 'QQ A'), alternateRows[4].replace('ALA A 1', 'GLY A 1'),
      alternateRows[4].replace('X 10', 'X 11'), alternateRows[4].replace('X 10', 'Y 10'),
      alternateRows[4].replace('0 1.52 0', 'NaN 1.52 0'), alternateRows[4].replace('0 1 1', '0 0 1'),
      alternateRows[4].replace('0 1 1', '0 1 2'),
    ]) {
      expect(() => parseProteinCoordinates({ ...selected, structure: { ...selected.structure,
        content: cif([...atomRows.slice(0, 4), invalidWitness]) } })).toThrow(/requested alternate location is absent/);
    }
    const partialRows = [...atomRows.slice(0, 3), atomRows[3].replace('0 1 1', '0 0 1'), atomRows[4],
      'ATOM H HA . ALA A 1 X 10 ? 0 0 1 1 1', 'ATOM O OXT . ALA A 1 X 10 ? 2.1 -1 0 0.5 1'];
    const partial = await createProteinCoordinateExperiment(input(partialRows), { surface: {} });
    expect(partial.result.surface!.coverage).toMatchObject({ heavyAtoms: 5, observedStandardHeavyAtoms: 4, incompleteResidues: 1,
      zeroOccupancyAtoms: 1, hydrogensOmitted: 1, terminalOxygens: 1 });
    expect(partial.result.surface!.residues[0].missingAtomNames).toEqual(['O']);
    const fullOccupancy = await createProteinCoordinateExperiment(input(partialRows.map(row => row.replace('0 0.5 1', '0 1 1'))), { surface: {} });
    expect(fullOccupancy.result.surface!.complexSasaAngstrom2).toBe(partial.result.surface!.complexSasaAngstrom2);
  });

  test('rejects malformed heavy-atom mappings and unsupported settings instead of inventing geometry', async () => {
    const invalid = [
      [...atomRows.slice(0, 5), atomRows[4]],
      [...atomRows.slice(0, 4), atomRows[4].replace('ATOM C CB', 'ATOM O CB')],
      [...atomRows.slice(0, 4), atomRows[4].replace('CB .', 'QQ .')],
      [...atomRows.slice(0, 4), atomRows[4].replace('X 10', 'X 11')],
      [...atomRows.slice(0, 4), atomRows[4].replace('ALA A 1', 'GLY A 1')],
      [...atomRows.slice(0, 4), atomRows[4].replace('0 1.52 0', 'NaN 1.52 0')],
    ];
    for (const rows of invalid) await expect(createProteinCoordinateExperiment(input(rows), { surface: {} })).rejects.toThrow();
    for (const settings of [null, false, { pointsPerAtom: 59 }, { pointsPerAtom: 9601 }, { pointsPerAtom: 61.5 },
      { probeRadiusAngstrom: -1 }, { probeRadiusAngstrom: 5.1 }, { probeRadiusAngstrom: null }, { unknown: 1 }]) {
      expect(() => resolveProteinSurfaceOptions(settings)).toThrow();
    }
    const controller = new AbortController(); controller.abort();
    await expect(createProteinCoordinateExperiment(input(), { surface: {} }, controller.signal)).rejects.toThrow(/cancelled/);
  });

  test('replay rejects correctly rehashed fabricated areas and mismatched surface method parameters', async () => {
    const experiment = await createProteinCoordinateExperiment({ ...input(), partners }, { surface: {} });
    for (const change of ['area', 'coverage', 'version', 'probe']) {
      const original = structuredClone(experiment.record), geometry = original.fields.geometry.value as unknown as typeof experiment.result;
      if (change === 'area') geometry.surface!.totalBuriedSasaAngstrom2 = 999;
      if (change === 'coverage') geometry.surface!.coverage.completeResidues = 999;
      if (change === 'version') original.method.version = '3';
      if (change === 'probe') (original.parameters.surface as Record<string, unknown>).probeRadiusAngstrom = 2;
      const { cacheKey: _cacheKey, resultId: _resultId, ...rest } = original;
      const forged = await createAnalysisRecord(rest);
      await expect(replayProteinCoordinateExperiment(serializeAnalysisRecord(forged))).rejects.toThrow();
    }
    const mutation = structuredClone(input()), pending = createProteinCoordinateExperiment(mutation, { surface: {} });
    mutation.structure.content = 'changed after submission';
    expect((await pending).input.structure.content).toBe(cif());
  });
});
