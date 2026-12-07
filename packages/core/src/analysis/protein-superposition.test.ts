import { describe, expect, it } from 'bun:test';
import { createAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';
import { parseProteinAlignmentFasta, prepareProteinCoordinateInput, type ProteinCoordinateInput } from '../protein-reference';
import { createProteinSuperpositionExperiment, replayProteinSuperpositionExperiment, exportProteinSuperpositionTsv,
  validateProteinSuperpositionInput, PROTEIN_SUPERPOSITION_LIMITS, type ProteinSuperpositionInput,
  type ProteinSuperpositionPoint as Point, type ProteinSuperpositionRotation as Rotation } from './protein-superposition';

const columns = ['group_PDB', 'type_symbol', 'label_atom_id', 'label_alt_id', 'label_comp_id', 'label_asym_id', 'label_seq_id',
  'auth_asym_id', 'auth_seq_id', 'pdbx_PDB_ins_code', 'Cartn_x', 'Cartn_y', 'Cartn_z', 'occupancy', 'pdbx_PDB_model_num'];
function coordinates(points: Point[], id: string, positions = points.map((_p, i) => i + 1), length = Math.max(...positions)): ProteinCoordinateInput {
  const content = 'data_' + id + '\nloop_\n' + columns.map(column => '_atom_site.' + column).join('\n') + '\n' +
    points.map((p, i) => ['ATOM', 'C', 'CA', '.', 'ALA', 'A', positions[i], 'Z', positions[i] - 3, i === 1 ? 'B' : '?', ...p, 1, 1].join(' ')).join('\n') + '\n#\n';
  return prepareProteinCoordinateInput(content, '>' + id + ' supplied test protein\n' + 'A'.repeat(length), id + '.cif',
    { labelAsymId: 'A', proteinStart: 1 }, { kind: 'local', description: 'Analytic coordinate control ' + id, reference: 'https://example.test/' + id });
}
const source = { kind: 'local' as const, description: 'Explicit positional correspondence for analytic controls', reference: null };
function input(reference: Point[], mobile: Point[]): ProteinSuperpositionInput {
  return { format: 'phage-explorer-protein-superposition', version: 1, name: 'Analytic comparison',
    reference: coordinates(reference, 'reference'), mobile: coordinates(mobile, 'mobile'),
    alignment: { input: parseProteinAlignmentFasta('>reference\n' + 'A'.repeat(reference.length) + '\n>mobile\n' + 'A'.repeat(mobile.length), 'correspondence.faa', source),
      referenceProteinId: 'reference', mobileProteinId: 'mobile' } };
}
const mobile: Point[] = [[1, 2, 3], [4, 1, 0], [0, 5, 1], [-2, -1, 2]];
const rotation: Rotation = [[0, -1, 0], [1, 0, 0], [0, 0, 1]], translation: Point = [10, -5, 7];
function transform(points: Point[], r: Rotation, t: Point): Point[] {
  return points.map(p => r.map((row, i) => row[0] * p[0] + row[1] * p[1] + row[2] * p[2] + t[i]) as Point);
}
const reference = transform(mobile, rotation, translation);
function closeMatrix(actual: number[][], expected: number[][], digits = 11): void {
  for (let i = 0; i < expected.length; i++) for (let j = 0; j < expected[i].length; j++) expect(actual[i][j]).toBeCloseTo(expected[i][j], digits);
}
async function rehash(record: AnalysisRecord): Promise<AnalysisRecord> {
  return createAnalysisRecord({ method: record.method, inputs: record.inputs.map(({ sha256: _sha256, ...rest }) => rest),
    parameters: record.parameters, seed: record.seed, references: record.references, fields: record.fields });
}

describe('proper rigid superposition of independently positioned supplied structures', () => {
  it('recovers an independently specified rotation and translation in the mobile-to-reference orientation', async () => {
    const { result, record } = await createProteinSuperpositionExperiment(input(reference, mobile));
    expect(result.status).toBe('available');
    closeMatrix(result.transform!.rotation, rotation);
    result.transform!.translationAngstrom.forEach((value, i) => expect(value).toBeCloseTo(translation[i], 11));
    expect(result.transform!.scale).toBe(1); expect(result.transform!.determinant).toBeCloseTo(1, 13);
    expect(result.transform!.orthogonalityError).toBeLessThan(1e-12);
    expect(result.diagnostics!.objectiveResidualRelative).toBeLessThan(1e-12);
    expect(result.fitRmsdAngstrom!).toBeLessThan(1e-12); expect(result.matchedRmsdAngstrom!).toBeLessThan(1e-12);
    closeMatrix(transform(mobile, result.transform!.rotation, result.transform!.translationAngstrom), reference);
    expect(record.fields.fit.kind).toBe('fitted-estimate');
    expect(result.reference.selection.authAsymId).toBe('Z');
    expect(result.residues[1].reference!.coordinate!.insertionCode).toBe('B');
  });

  it('handles general-axis and half-turn rotations using a Rodrigues oracle, and gives the inverse on swapped inputs', async () => {
    const axis = [1 / Math.sqrt(14), 2 / Math.sqrt(14), 3 / Math.sqrt(14)];
    for (const angle of [0, 1.13, Math.PI]) {
      const c = Math.cos(angle), s = Math.sin(angle), [x, y, z] = axis;
      const r: Rotation = [[c + x * x * (1 - c), x * y * (1 - c) - z * s, x * z * (1 - c) + y * s],
        [y * x * (1 - c) + z * s, c + y * y * (1 - c), y * z * (1 - c) - x * s],
        [z * x * (1 - c) - y * s, z * y * (1 - c) + x * s, c + z * z * (1 - c)]];
      const target = transform(mobile, r, translation), forward = await createProteinSuperpositionExperiment(input(target, mobile)),
        backward = await createProteinSuperpositionExperiment(input(mobile, target));
      closeMatrix(forward.result.transform!.rotation, r);
      closeMatrix(backward.result.transform!.rotation, r.map((_row, i) => r.map(row => row[i])));
      expect(backward.result.fitRmsdAngstrom!).toBeLessThan(1e-11);
    }
  });

  it('accepts three noncollinear coplanar anchors', async () => {
    const plane: Point[] = [[0, 0, 0], [3, 0, 0], [0, 4, 0]];
    const { result } = await createProteinSuperpositionExperiment(input(transform(plane, rotation, translation), plane));
    expect(result.status).toBe('available'); expect(result.diagnostics!.referenceRank).toBe(2);
    expect(result.diagnostics!.mobileRank).toBe(2); closeMatrix(result.transform!.rotation, rotation);
  });

  it('does not reflect an anisotropic tetrahedron: the independently known proper-fit RMSD is 2 Angstroms', async () => {
    const tetra: Point[] = [[1, 2, 3], [1, -2, -3], [-1, 2, -3], [-1, -2, 3]];
    const mirror = tetra.map(([x, y, z]) => [-x, y, z] as Point);
    const { result } = await createProteinSuperpositionExperiment(input(tetra, mirror));
    expect(result.status).toBe('available'); expect(result.transform!.determinant).toBeCloseTo(1, 13);
    closeMatrix(result.transform!.rotation, [[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
    expect(result.fitRmsdAngstrom!).toBeCloseTo(2, 12);
    result.residues.forEach(row => expect(row.displacementAngstrom!).toBeCloseTo(2, 12));
  });

  it('never rescales structures to erase a real geometric size difference', async () => {
    const tetra: Point[] = [[1, 2, 3], [1, -2, -3], [-1, 2, -3], [-1, -2, 3]];
    const { result } = await createProteinSuperpositionExperiment(input(tetra.map(p => p.map(x => 2 * x) as Point), tetra));
    expect(result.transform!.scale).toBe(1); expect(result.fitRmsdAngstrom!).toBeCloseTo(Math.sqrt(14), 12);
  });

  it('reports too few, coincident and collinear anchors as unavailable instead of inventing a rotation', async () => {
    for (const points of [[[0, 0, 0], [1, 0, 0]], [[2, 2, 2], [2, 2, 2], [2, 2, 2]],
      [[0, 0, 0], [1, 1, 1], [3, 3, 3], [5, 5, 5]]] as Point[][]) {
      const { result, record } = await createProteinSuperpositionExperiment(input(points, transform(points, rotation, translation)));
      expect(result.status).toBe('unavailable'); expect(result.transform).toBeNull(); expect(result.fitRmsdAngstrom).toBeNull();
      expect(result.residues.every(row => row.displacementAngstrom === null)).toBe(true); expect(record.fields.fit.kind).toBe('unavailable');
      expect(result.unavailableReasons.join(' ')).toMatch(/three|collinear|deficient/);
    }
  });

  it('reports a nonunique proper fit for an isotropic reflected tetrahedron despite full point-cloud rank', async () => {
    const tetra: Point[] = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]];
    const { result } = await createProteinSuperpositionExperiment(input(tetra, tetra.map(([x, y, z]) => [-x, y, z] as Point)));
    expect(result.status).toBe('unavailable'); expect(result.diagnostics!.referenceRank).toBe(3);
    expect(result.unavailableReasons.join(' ')).toMatch(/nonunique|unique optimal/);
  });

  it('fits explicit anchor columns while measuring displaced residues outside the fit', async () => {
    const anchors: Point[] = [[0, 0, 0], [3, 0, 0], [0, 4, 0], [2, 2, 2]];
    const altered = structuredClone(anchors); altered[3][2] += 8;
    const { result, options } = await createProteinSuperpositionExperiment(input(anchors, altered), { fitColumns: [3, 1, 2] });
    expect(options.fitColumns).toEqual([1, 2, 3]); expect(result.coverage.fitObservedPairs).toBe(3);
    expect(result.fitRmsdAngstrom!).toBeLessThan(1e-12); expect(result.matchedRmsdAngstrom!).toBeCloseTo(4, 12);
    expect(result.residues[3].fitSelected).toBe(false); expect(result.residues[3].displacementAngstrom!).toBeCloseTo(8, 12);
  });

  it('retains alignment gaps, unobserved atoms and author numbering without pairing by array index', async () => {
    const value = input(reference, mobile);
    value.reference = coordinates(reference, 'reference', [1, 2, 3, 5], 5);
    value.mobile = coordinates(mobile, 'mobile', [1, 2, 3, 6], 6);
    value.alignment.input = parseProteinAlignmentFasta('>reference\nAAA-AA\n>mobile\nAAAAAA', 'gapped.faa', source);
    const { result } = await createProteinSuperpositionExperiment(value);
    expect(result.coverage).toMatchObject({ columns: 6, matchedCoordinatePairs: 4, referenceGapColumns: 1, missingCoordinatePairs: 1 });
    expect(result.residues[3].reference).toBeNull(); expect(result.residues[4].reference!.coordinate).toBeNull();
    expect(result.residues[5].reference!.position).toBe(5); expect(result.residues[5].mobile!.position).toBe(6);
    expect(result.fitRmsdAngstrom!).toBeLessThan(1e-12);
    const explicit = await createProteinSuperpositionExperiment(value, { fitColumns: [1, 2, 3, 5] });
    expect(explicit.result.status).toBe('unavailable'); expect(explicit.result.coverage.missingFitColumns).toEqual([5]);
    expect(explicit.result.coverage.fitObservedPairs).toBe(3); expect(explicit.result.transform).toBeNull();
  });

  it('allows the same exact alignment row for two conformations of the same protein', async () => {
    const value = input(reference, mobile); value.alignment.mobileProteinId = 'reference';
    expect((await createProteinSuperpositionExperiment(value)).result.status).toBe('available');
  });

  it('preserves precision with large coordinate origins and small local geometry', async () => {
    const shift: Point = [100_000_000, -200_000_000, 300_000_000], shifted = mobile.map(p => p.map((x, i) => x + shift[i]) as Point);
    const { result } = await createProteinSuperpositionExperiment(input(transform(shifted, rotation, translation), shifted));
    closeMatrix(result.transform!.rotation, rotation, 10); expect(result.fitRmsdAngstrom!).toBeLessThan(1e-10);
    closeMatrix(transform(shifted, result.transform!.rotation, result.transform!.translationAngstrom), transform(shifted, rotation, translation), 6);
  });

  it('keeps representable tiny residual distances instead of underflowing their squared sum to zero', async () => {
    const tiny: Point[] = [[1e-170, 2e-170, 3e-170], [1e-170, -2e-170, -3e-170], [-1e-170, 2e-170, -3e-170], [-1e-170, -2e-170, 3e-170]];
    const { result } = await createProteinSuperpositionExperiment(input(tiny.map(p => p.map(x => 2 * x) as Point), tiny));
    expect(result.status).toBe('available'); expect(result.fitRmsdAngstrom!).toBeGreaterThan(0);
    expect(result.fitRmsdAngstrom! / 1e-170).toBeCloseTo(Math.sqrt(14), 10);
  });

  it('rejects inconsistent full sequences, extra settings, duplicate/range-invalid fit columns and oversized sources', async () => {
    const value = input(reference, mobile); value.alignment.input.rows[0].alignedSequence = 'AAAC';
    expect(() => validateProteinSuperpositionInput(value)).toThrow(/complete ungapped/);
    for (const fitColumns of [[1, 1, 2], [0, 1, 2], [1, 2, 5], [], [1, 2, 2.5]]) await expect(createProteinSuperpositionExperiment(input(reference, mobile), { fitColumns })).rejects.toThrow(/Fit columns/);
    await expect(createProteinSuperpositionExperiment(input(reference, mobile), { scaling: true } as never)).rejects.toThrow(/Unsupported/);
    const large = { ...input(reference, mobile), name: 'x'.repeat(PROTEIN_SUPERPOSITION_LIMITS.inputBytes) };
    expect(() => validateProteinSuperpositionInput(large)).toThrow(/Combined/);
    const extreme = input(reference, mobile); extreme.mobile.structure.content = extreme.mobile.structure.content.replace('1 2 3 1 1', '1e10 2 3 1 1');
    await expect(createProteinSuperpositionExperiment(extreme)).rejects.toThrow(/magnitude/);
  });

  it('checks both retained genomic CDS sources before producing a fit', async () => {
    const value = input(reference, mobile);
    value.mobile.genomicCds = { input: { name: 'bad.fasta', content: '>not-an-annotated-cds\nGCTGCTGCTGCT' }, contentId: '0'.repeat(64), geneId: 1 } as never;
    await expect(createProteinSuperpositionExperiment(value)).rejects.toThrow();
  });

  it('preserves source identities and exact complete records on replay, and exports all residue evidence', async () => {
    const experiment = await createProteinSuperpositionExperiment(input(reference, mobile), { fitColumns: [1, 2, 3] });
    const replay = await replayProteinSuperpositionExperiment(serializeAnalysisRecord(experiment.record));
    expect(replay).toEqual(experiment);
    const tsv = exportProteinSuperpositionTsv(replay.record);
    expect(tsv).toContain(experiment.result.reference.inputSha256); expect(tsv).toContain(experiment.result.mobile.inputSha256);
    expect(tsv).toContain(experiment.result.alignment.inputSha256); expect(tsv).toContain('https://example.test/reference');
    expect(tsv).toContain('transform_mobile_to_reference='); expect(tsv).toContain('reference_auth_seq_id');
    expect(tsv.trim().split('\n').filter(line => !line.startsWith('#'))).toHaveLength(5);
    const changed = structuredClone(experiment.input); changed.mobile.structure.content += '\n# original source whitespace changes its identity\n';
    const different = await createProteinSuperpositionExperiment(changed, experiment.options);
    expect(different.record.cacheKey).not.toBe(experiment.record.cacheKey);
    expect(different.result.fitRmsdAngstrom).toBe(experiment.result.fitRmsdAngstrom);
    expect(different.result.mobile.inputSha256).not.toBe(experiment.result.mobile.inputSha256);
  });

  it('rejects self-consistently rehashed fabricated metrics and unknown top-level replay metadata', async () => {
    const { record } = await createProteinSuperpositionExperiment(input(reference, mobile));
    const altered = structuredClone(record);
    (altered.fields.comparison.value as Record<string, unknown>).fitRmsdAngstrom = 99;
    await expect(replayProteinSuperpositionExperiment(serializeAnalysisRecord(await rehash(altered)))).rejects.toThrow(/Fresh/);
    await expect(replayProteinSuperpositionExperiment(JSON.stringify({ ...record, inventedEvidence: true }))).rejects.toThrow(/Fresh/);
    const defaults = structuredClone(record); defaults.parameters = {};
    await expect(replayProteinSuperpositionExperiment(serializeAnalysisRecord(await rehash(defaults)))).rejects.toThrow(/Fresh/);
  });

  it('retains demo labels and aborts before producing any experiment', async () => {
    const value = input(reference, mobile); value.alignment.input.source.kind = 'demo';
    const experiment = await createProteinSuperpositionExperiment(value);
    expect(experiment.record.fields.comparison.kind).toBe('demo'); expect(experiment.record.fields.fit.kind).toBe('demo');
    const controller = new AbortController(); controller.abort();
    await expect(createProteinSuperpositionExperiment(value, {}, controller.signal)).rejects.toThrow();
  });
});
