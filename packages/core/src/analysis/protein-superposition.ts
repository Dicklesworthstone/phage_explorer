/** Supplied aligned C-alpha structures: a unit-scale, proper rigid least-squares fit. */
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, type AnalysisRecord } from '../analysis-result';
import { parseProteinCoordinates, validateProteinAlignmentInput, validateProteinCoordinateInput,
  validateProteinCoordinateCds, proteinReferenceContentHash, type ProteinAlignmentInput,
  type ProteinCoordinateInput, type ParsedProteinCoordinates } from '../protein-reference';

export const PROTEIN_SUPERPOSITION_METHOD = { id: 'supplied-protein-rigid-superposition', version: '1',
  implementation: 'TypeScript Horn unit-quaternion proper rotation, symmetric Jacobi eigensolver, unit scale, equally weighted explicitly aligned observed C-alpha pairs' };
export const PROTEIN_SUPERPOSITION_LIMITS = { inputBytes: 8 * 1024 * 1024, recordBytes: 10 * 1024 * 1024,
  coordinateMagnitudeAngstrom: 1_000_000_000, relativeRankTolerance: 1e-12, relativeEigenGapTolerance: 1e-12 } as const;

export interface ProteinSuperpositionInput {
  format: 'phage-explorer-protein-superposition'; version: 1; name: string;
  reference: ProteinCoordinateInput; mobile: ProteinCoordinateInput;
  alignment: { input: ProteinAlignmentInput; referenceProteinId: string; mobileProteinId: string };
}
export interface ProteinSuperpositionOptions {
  /** One-based columns. null/omitted fits every pair with two observed C-alpha atoms. */
  fitColumns?: number[] | null;
}
export interface ResolvedProteinSuperpositionOptions { fitColumns: number[] | null }
export type ProteinSuperpositionPoint = [number, number, number];
export type ProteinSuperpositionRotation = [ProteinSuperpositionPoint, ProteinSuperpositionPoint, ProteinSuperpositionPoint];
type Coordinate = ParsedProteinCoordinates['chain']['coordinates'][number];
export interface ProteinSuperpositionResidue {
  column: number;
  reference: { position: number; aminoAcid: string; coordinate: Coordinate | null } | null;
  mobile: { position: number; aminoAcid: string; coordinate: Coordinate | null } | null;
  fitSelected: boolean; missing: string[]; displacementAngstrom: number | null;
}
export interface ProteinSuperpositionTransform {
  /** Column-vector convention: reference = rotation * mobile + translationAngstrom. */
  rotation: ProteinSuperpositionRotation; translationAngstrom: ProteinSuperpositionPoint; scale: 1;
  referenceCentroidAngstrom: ProteinSuperpositionPoint; mobileCentroidAngstrom: ProteinSuperpositionPoint;
  determinant: number; orthogonalityError: number;
}
export interface ProteinSuperpositionResult {
  status: 'available' | 'unavailable'; unavailableReasons: string[];
  reference: { protein: ProteinCoordinateInput['protein']; selection: ParsedProteinCoordinates['selection'] & {
    labelAsymId: string; authAsymId: string; proteinStart: number }; inputSha256: string };
  mobile: ProteinSuperpositionResult['reference'];
  alignment: { name: string; rows: number; columns: number; referenceProteinId: string; mobileProteinId: string; inputSha256: string };
  transform: ProteinSuperpositionTransform | null;
  fitRmsdAngstrom: number | null; matchedRmsdAngstrom: number | null; maximumDisplacementAngstrom: number | null;
  diagnostics: { referenceRank: number; mobileRank: number; eigenGapRelative: number | null;
    objectiveResidualRelative: number | null } | null;
  coverage: { columns: number; alignedResiduePairs: number; matchedCoordinatePairs: number; missingCoordinatePairs: number;
    referenceGapColumns: number; mobileGapColumns: number; referenceObservedResidues: number; mobileObservedResidues: number;
    fitRequestedColumns: number; fitObservedPairs: number; missingFitColumns: number[] };
  residues: ProteinSuperpositionResidue[]; limitations: string[];
}
export interface ProteinSuperpositionExperiment {
  input: ProteinSuperpositionInput; options: ResolvedProteinSuperpositionOptions;
  result: ProteinSuperpositionResult; record: AnalysisRecord;
}

const REFERENCES = [{ id: 'doi:10.1364/JOSAA.4.000629', version: 'Horn-1987-unit-scale',
  description: 'Horn BK (1987), Closed-form solution of absolute orientation using unit quaternions, JOSA A 4:629–642. https://people.csail.mit.edu/bkph/papers/Absolute_Orientation.pdf . The most positive eigenvalue of the symmetric quaternion matrix gives the best proper rotation; scale is fixed to one here.' },
{ id: 'supplied-protein-superposition-conventions', version: '1',
  description: 'One-based supplied alignment columns and exact complete ungapped protein matches establish correspondence. Unweighted observed C-alpha pairs, Angstrom units, mobile-to-reference transform, no reflection/scaling/trimming. Both point clouds require rank at least two at relative eigenvalue tolerance 1e-12; a quaternion eigenvalue gap at most 1e-12 of the spectral radius makes rotation unavailable. Explicit missing fit columns are not silently dropped.' }];
const LIMITATIONS = [
  'Both coordinate documents, sequences, alignments and source attributions are supplied by the user. Exact sequence correspondence does not independently verify homology, structural accuracy, experimental provenance or source authenticity.',
  'The fit uses only the explicitly selected query chains, models, polymer offsets and alternate locations. Embedded partner chains and any separate per-input alignments are retained and validated but are not fit observations. Biological assembly transforms and symmetry mates are not generated.',
  'Only pairs of observed positive-occupancy C-alpha atoms at the supplied alignment columns are compared. Gaps and missing coordinates are reported, never interpolated. Other alignment rows do not change correspondence or weights.',
  'RMSD and per-pair displacement are descriptive distances in Angstroms after a unit-scale proper rigid fit. They do not measure affinity, host range, structural confidence, statistical significance or mutation effects. No automatic alignment, reflection, scaling, outlier trimming or uncertainty estimation is applied.',
  'Three noncollinear fit pairs are required. Planar noncollinear pairs are supported; rank-deficient or numerically nonunique fits are unavailable. A selected subset determines the transform; all matched observed pairs are measured under that same transform.',
];
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const canonical = (value: unknown) => JSON.stringify(analysisJson(value));
function keys(value: Record<string, unknown>, allowed: string[], name: string): void {
  if (Object.keys(value).some(key => !allowed.includes(key)) || allowed.some(key => !(key in value))) throw new Error(name + ' fields differ from the supported contract.');
}
function active(signal?: AbortSignal): void { signal?.throwIfAborted(); }
function budget(value: unknown, limit: number, pretty = false): void {
  if (new TextEncoder().encode(JSON.stringify(analysisJson(value), null, pretty ? 2 : undefined)).length > limit) {
    throw new Error('Combined protein superposition source or result exceeds the ' + limit / (1024 * 1024) + ' MiB limit.');
  }
}

export function validateProteinSuperpositionInput(value: unknown): ProteinSuperpositionInput {
  budget(value, PROTEIN_SUPERPOSITION_LIMITS.inputBytes);
  if (!object(value) || value.format !== 'phage-explorer-protein-superposition' || value.version !== 1) throw new Error('Unsupported protein superposition format/version.');
  keys(value, ['format', 'version', 'name', 'reference', 'mobile', 'alignment'], 'Protein superposition input');
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 500 || /[\u0000-\u001f\u007f]/.test(value.name)) throw new Error('Supply a comparison name of at most 500 characters without control characters.');
  const reference = validateProteinCoordinateInput(value.reference), mobile = validateProteinCoordinateInput(value.mobile);
  if (!object(value.alignment)) throw new Error('Supply one alignment with explicit reference and mobile row IDs.');
  keys(value.alignment, ['input', 'referenceProteinId', 'mobileProteinId'], 'Comparison alignment');
  const alignment = validateProteinAlignmentInput(value.alignment.input);
  for (const [field, protein] of [['referenceProteinId', reference.protein], ['mobileProteinId', mobile.protein]] as const) {
    const id = value.alignment[field], row = alignment.rows.find(item => item.id === id);
    if (typeof id !== 'string' || !row) throw new Error('Choose an explicit ' + field + ' present in the supplied alignment.');
    if (row.alignedSequence.replace(/-/g, '') !== protein.sequence) throw new Error('The complete ungapped ' + field + ' row must exactly match its supplied coordinate protein; labels, partial matches and unknown residues are insufficient.');
  }
  return { format: 'phage-explorer-protein-superposition', version: 1, name: value.name, reference, mobile,
    alignment: { input: alignment, referenceProteinId: value.alignment.referenceProteinId as string,
      mobileProteinId: value.alignment.mobileProteinId as string } };
}
export function resolveProteinSuperpositionOptions(input: ProteinSuperpositionInput, value: ProteinSuperpositionOptions = {}): ResolvedProteinSuperpositionOptions {
  if (!object(value) || Object.keys(value).some(key => key !== 'fitColumns')) throw new Error('Unsupported protein superposition settings.');
  if (value.fitColumns === undefined || value.fitColumns === null) return { fitColumns: null };
  const columns = input.alignment.input.rows[0].alignedSequence.length;
  if (!Array.isArray(value.fitColumns) || value.fitColumns.length < 1 || value.fitColumns.length > columns ||
      value.fitColumns.some(column => !Number.isSafeInteger(column) || column < 1 || column > columns) || new Set(value.fitColumns).size !== value.fitColumns.length) {
    throw new Error('Fit columns must be unique one-based alignment columns, or null for all observed pairs.');
  }
  return { fitColumns: [...value.fitColumns].sort((a, b) => a - b) };
}

type Point = ProteinSuperpositionPoint;
const point = (atom: Coordinate): Point => [atom.x, atom.y, atom.z];
const subtract = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const rotate = (rotation: ProteinSuperpositionRotation, value: Point): Point => rotation.map(row => row[0] * value[0] + row[1] * value[1] + row[2] * value[2]) as Point;
function sum(values: number[]): number {
  let total = 0, correction = 0;
  for (const value of values) { const next = value - correction, accumulated = total + next; correction = accumulated - total - next; total = accumulated; }
  return total;
}
/** Center in an anchored local frame to avoid cancellation from a large coordinate origin. */
function center(points: Point[]): { origin: Point; offset: Point; centroid: Point; points: Point[] } {
  const origin = points[0], offsets = points.map(item => subtract(item, origin));
  const offset = [0, 1, 2].map(axis => sum(offsets.map(item => item[axis])) / points.length) as Point;
  return { origin, offset, centroid: origin.map((value, axis) => value + offset[axis]) as Point,
    points: offsets.map(item => subtract(item, offset)) };
}
/** Maximum-pivot Jacobi for tiny symmetric matrices. Select the largest algebraic eigenvalue, never the largest magnitude. */
function symmetricEigen(matrix: number[][]): { values: number[]; vectors: number[][] } {
  const n = matrix.length, a = matrix.map(row => [...row]), vectors = matrix.map((_row, i) => Array.from({ length: n }, (_v, j) => Number(i === j)));
  const norm = Math.max(...a.flat().map(Math.abs));
  let converged = norm === 0;
  for (let sweep = 0; !converged && sweep < 160; sweep++) {
    let p = 0, q = 1, maximum = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (Math.abs(a[i][j]) > maximum) { maximum = Math.abs(a[i][j]); p = i; q = j; }
    if (maximum <= Number.EPSILON * 16 * norm) { converged = true; break; }
    const tau = (a[q][q] - a[p][p]) / (2 * a[p][q]);
    const t = (tau < 0 ? -1 : 1) / (Math.abs(tau) + Math.hypot(1, tau)), c = 1 / Math.hypot(1, t), s = t * c;
    const off = a[p][q]; a[p][p] -= t * off; a[q][q] += t * off; a[p][q] = a[q][p] = 0;
    for (let k = 0; k < n; k++) {
      if (k !== p && k !== q) { const kp = a[k][p], kq = a[k][q]; a[k][p] = a[p][k] = c * kp - s * kq; a[k][q] = a[q][k] = s * kp + c * kq; }
      const vp = vectors[k][p], vq = vectors[k][q]; vectors[k][p] = c * vp - s * vq; vectors[k][q] = s * vp + c * vq;
    }
  }
  if (!converged) throw new Error('The symmetric rigid-fit eigensolver did not converge.');
  const order = Array.from({ length: n }, (_value, index) => index).sort((aIndex, bIndex) => a[bIndex][bIndex] - a[aIndex][aIndex] || aIndex - bIndex);
  return { values: order.map(index => a[index][index]), vectors: order.map(index => vectors.map(row => row[index])) };
}
function gramRank(points: Point[]): number {
  const gram = [0, 1, 2].map(i => [0, 1, 2].map(j => sum(points.map(p => p[i] * p[j]))));
  const values = symmetricEigen(gram).values;
  return values[0] > 0 ? values.filter(value => value > values[0] * PROTEIN_SUPERPOSITION_LIMITS.relativeRankTolerance).length : 0;
}
function rigidFit(referencePoints: Point[], mobilePoints: Point[]): {
  transform: ProteinSuperpositionTransform | null; reasons: string[]; diagnostics: NonNullable<ProteinSuperpositionResult['diagnostics']>;
  displacement: (reference: Point, mobile: Point) => number;
} {
  const reference = center(referencePoints), mobile = center(mobilePoints);
  const scale = Math.max(...reference.points.flat().map(Math.abs), ...mobile.points.flat().map(Math.abs));
  const scaledReference = reference.points.map(p => p.map(x => scale ? x / scale : 0) as Point), scaledMobile = mobile.points.map(p => p.map(x => scale ? x / scale : 0) as Point);
  const diagnostics: NonNullable<ProteinSuperpositionResult['diagnostics']> = { referenceRank: gramRank(scaledReference), mobileRank: gramRank(scaledMobile), eigenGapRelative: null, objectiveResidualRelative: null };
  const missing = (reason: string) => ({ transform: null, reasons: [reason], diagnostics, displacement: () => 0 });
  if (diagnostics.referenceRank < 2 || diagnostics.mobileRank < 2) return missing('Fit pairs are collinear, coincident or numerically rank deficient; at least three noncollinear pairs are required in both structures.');
  // S_ij = sum(mobile_i * reference_j), Horn (1987), section 4.
  const covariance = [0, 1, 2].map(i => [0, 1, 2].map(j => sum(scaledMobile.map((p, k) => p[i] * scaledReference[k][j]))));
  const [[xx, xy, xz], [yx, yy, yz], [zx, zy, zz]] = covariance;
  const horn = [[xx + yy + zz, yz - zy, zx - xz, xy - yx],
    [yz - zy, xx - yy - zz, xy + yx, zx + xz],
    [zx - xz, xy + yx, -xx + yy - zz, yz + zy],
    [xy - yx, zx + xz, yz + zy, -xx - yy + zz]];
  const eigen = symmetricEigen(horn), spectralRadius = Math.max(...eigen.values.map(Math.abs));
  diagnostics.eigenGapRelative = spectralRadius ? (eigen.values[0] - eigen.values[1]) / spectralRadius : 0;
  if (diagnostics.eigenGapRelative <= PROTEIN_SUPERPOSITION_LIMITS.relativeEigenGapTolerance) return missing('These correspondences do not identify a numerically unique optimal proper rotation (the leading quaternion eigenvalues are tied).');
  const qnorm = Math.hypot(...eigen.vectors[0]), [w, x, y, z] = eigen.vectors[0].map(value => value / qnorm);
  const rotation: ProteinSuperpositionRotation = [[1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
    [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
    [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)]];
  const [[a, b, c], [d, e, f], [g, h, i]] = rotation;
  const determinant = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  const orthogonalityError = Math.max(...rotation.flatMap((row, j) => rotation.map((other, k) => Math.abs(sum(row.map((value, axis) => value * other[axis])) - Number(j === k)))));
  const normSquared = sum(scaledReference.flat().map(value => value * value)) + sum(scaledMobile.flat().map(value => value * value));
  const directObjective = sum(scaledMobile.map((p, index) => subtract(rotate(rotation, p), scaledReference[index])).flat().map(value => value * value));
  diagnostics.objectiveResidualRelative = Math.abs(directObjective - (normSquared - 2 * eigen.values[0])) / normSquared;
  if (![determinant, orthogonalityError, diagnostics.objectiveResidualRelative].every(Number.isFinite) || Math.abs(determinant - 1) > 1e-10 ||
      orthogonalityError > 1e-10 || diagnostics.objectiveResidualRelative > 1e-10) throw new Error('The rigid fit failed its proper-rotation or direct least-squares residual certificate.');
  const transform: ProteinSuperpositionTransform = { rotation, translationAngstrom: subtract(reference.centroid, rotate(rotation, mobile.centroid)),
    scale: 1, referenceCentroidAngstrom: reference.centroid, mobileCentroidAngstrom: mobile.centroid, determinant, orthogonalityError };
  return { transform, reasons: [], diagnostics,
    // Evaluate residuals in the anchored centered frame, avoiding cancellation between large translations.
    displacement: (r, m) => Math.hypot(...subtract(rotate(rotation, subtract(subtract(m, mobile.origin), mobile.offset)), subtract(subtract(r, reference.origin), reference.offset))) };
}

export async function createProteinSuperpositionExperiment(value: unknown, settings: ProteinSuperpositionOptions = {}, signal?: AbortSignal): Promise<ProteinSuperpositionExperiment> {
  active(signal);
  const input = validateProteinSuperpositionInput(analysisJson(value)), options = resolveProteinSuperpositionOptions(input, settings);
  await validateProteinCoordinateCds(input.reference, signal); await validateProteinCoordinateCds(input.mobile, signal); active(signal);
  const reference = parseProteinCoordinates(input.reference), mobile = parseProteinCoordinates(input.mobile);
  for (const parsed of [reference, mobile]) for (const atom of parsed.chain.coordinates) {
    if (point(atom).some(value => Math.abs(value) > PROTEIN_SUPERPOSITION_LIMITS.coordinateMagnitudeAngstrom)) throw new Error('Superposition coordinates must have magnitude at most 1e9 Angstroms.');
  }
  const rows = input.alignment.input.rows, rseq = rows.find(row => row.id === input.alignment.referenceProteinId)!.alignedSequence,
    mseq = rows.find(row => row.id === input.alignment.mobileProteinId)!.alignedSequence;
  const rmap = new Map(reference.chain.coordinates.map(atom => [reference.chain.start + atom.labelSeqId - 1, atom])),
    mmap = new Map(mobile.chain.coordinates.map(atom => [mobile.chain.start + atom.labelSeqId - 1, atom]));
  const selected = options.fitColumns === null ? null : new Set(options.fitColumns), residues: ProteinSuperpositionResidue[] = [];
  let rpos = 0, mpos = 0;
  for (let col = 0; col < rseq.length; col++) {
    if (col % 256 === 0) active(signal);
    const r = rseq[col] === '-' ? null : { position: ++rpos, aminoAcid: rseq[col], coordinate: rmap.get(rpos) ?? null };
    const m = mseq[col] === '-' ? null : { position: ++mpos, aminoAcid: mseq[col], coordinate: mmap.get(mpos) ?? null };
    const missing = [...(!r ? ['Reference alignment gap.'] : !r.coordinate ? ['Reference C-alpha coordinate is unobserved.'] : []),
      ...(!m ? ['Mobile alignment gap.'] : !m.coordinate ? ['Mobile C-alpha coordinate is unobserved.'] : [])];
    residues.push({ column: col + 1, reference: r, mobile: m, fitSelected: selected ? selected.has(col + 1) : missing.length === 0, missing, displacementAngstrom: null });
  }
  const matched = residues.filter(row => !row.missing.length), requested = residues.filter(row => row.fitSelected), fitPairs = requested.filter(row => !row.missing.length),
    missingFitColumns = requested.filter(row => row.missing.length).map(row => row.column), unavailableReasons: string[] = [];
  if (missingFitColumns.length) unavailableReasons.push('Explicitly selected fit columns lack a paired observed C-alpha coordinate: ' + missingFitColumns.join(', ') + '. Change the selection explicitly to omit them.');
  if (fitPairs.length < 3) unavailableReasons.push('At least three paired observed C-alpha atoms are required for a rigid fit; only ' + fitPairs.length + ' are available.');
  const fitted = unavailableReasons.length ? null : rigidFit(fitPairs.map(row => point(row.reference!.coordinate!)), fitPairs.map(row => point(row.mobile!.coordinate!)));
  if (fitted) unavailableReasons.push(...fitted.reasons);
  if (fitted?.transform) for (const row of matched) row.displacementAngstrom = fitted.displacement(point(row.reference!.coordinate!), point(row.mobile!.coordinate!));
  const rmsd = (selectedRows: ProteinSuperpositionResidue[]) => selectedRows.reduce((norm, row) => Math.hypot(norm, row.displacementAngstrom!), 0) / Math.sqrt(selectedRows.length);
  const [referenceHash, mobileHash, alignmentHash] = await Promise.all([proteinReferenceContentHash(input.reference), proteinReferenceContentHash(input.mobile), proteinReferenceContentHash(input.alignment.input)]); active(signal);
  const describe = (parsed: ParsedProteinCoordinates, inputSha256: string): ProteinSuperpositionResult['reference'] => ({ protein: { ...parsed.input.protein },
    selection: { ...parsed.selection, labelAsymId: parsed.chain.labelAsymId, authAsymId: parsed.chain.authAsymId, proteinStart: parsed.chain.start }, inputSha256 });
  const result: ProteinSuperpositionResult = { status: fitted?.transform ? 'available' : 'unavailable', unavailableReasons,
    reference: describe(reference, referenceHash), mobile: describe(mobile, mobileHash), alignment: { name: input.alignment.input.name,
      rows: rows.length, columns: rseq.length, referenceProteinId: input.alignment.referenceProteinId, mobileProteinId: input.alignment.mobileProteinId, inputSha256: alignmentHash },
    transform: fitted?.transform ?? null, fitRmsdAngstrom: fitted?.transform ? rmsd(fitPairs) : null,
    matchedRmsdAngstrom: fitted?.transform ? rmsd(matched) : null, maximumDisplacementAngstrom: fitted?.transform ? Math.max(...matched.map(row => row.displacementAngstrom!)) : null,
    diagnostics: fitted?.diagnostics ?? null,
    coverage: { columns: residues.length, alignedResiduePairs: residues.filter(row => row.reference && row.mobile).length,
      matchedCoordinatePairs: matched.length, missingCoordinatePairs: residues.filter(row => row.reference && row.mobile && row.missing.length).length,
      referenceGapColumns: residues.filter(row => !row.reference).length, mobileGapColumns: residues.filter(row => !row.mobile).length,
      referenceObservedResidues: reference.chain.coordinates.length, mobileObservedResidues: mobile.chain.coordinates.length,
      fitRequestedColumns: requested.length, fitObservedPairs: fitPairs.length, missingFitColumns }, residues, limitations: [...LIMITATIONS] };
  const demo = [input.reference.source, input.mobile.source, input.alignment.input.source].some(source => source.kind === 'demo');
  const context = { limitations: result.limitations, units: 'records' as const,
    coverage: { available: matched.length, total: residues.length, unit: 'residues' as const } };
  const fitValue = { transform: result.transform, fitRmsdAngstrom: result.fitRmsdAngstrom,
    matchedRmsdAngstrom: result.matchedRmsdAngstrom, maximumDisplacementAngstrom: result.maximumDisplacementAngstrom, diagnostics: result.diagnostics };
  const assumptions = ['At least one of the two coordinate sources or supplied alignment was explicitly identified as a teaching demonstration.'];
  const recordOptions = { method: PROTEIN_SUPERPOSITION_METHOD,
    inputs: [{ id: 'comparison', accession: null, source: demo ? 'demo' as const : 'local' as const,
      description: 'Both exact original coordinate inputs and attributed alignment, including explicit row, chain, model, alternate-location and polymer-offset selections.', data: analysisJson(input) }],
    parameters: analysisJson(options) as AnalysisRecord['parameters'], seed: null, references: REFERENCES,
    fields: {
      comparison: demo ? { ...context, label: 'Supplied aligned structure correspondence and residual evidence', value: analysisJson(result), kind: 'demo' as const, assumptions }
        : { ...context, label: 'Supplied aligned structure correspondence and residual evidence', value: analysisJson(result), kind: 'sequence-score' as const },
      fit: result.transform ? demo
        ? { ...context, label: 'Unit-scale mobile-to-reference proper rigid fit', value: analysisJson(fitValue), kind: 'demo' as const, assumptions }
        : { ...context, label: 'Unit-scale mobile-to-reference proper rigid fit', value: analysisJson(fitValue), kind: 'fitted-estimate' as const,
          fit: { dataInput: 'comparison', objective: 'Minimize the unweighted sum of squared C-alpha residual distances over the explicit fit selection, subject to R^T R = I, det(R) = +1, and scale = 1.', uncertainty: { kind: 'not-estimated' as const } } }
        : { ...context, units: null, label: 'Unit-scale mobile-to-reference proper rigid fit', value: null, kind: 'unavailable' as const, missingInputs: unavailableReasons },
    } };
  budget({ ...recordOptions, format: 'phage-explorer-analysis', version: 1, cacheKey: '0'.repeat(64), resultId: '0'.repeat(64),
    inputs: recordOptions.inputs.map(item => ({ ...item, sha256: '0'.repeat(64) })) }, PROTEIN_SUPERPOSITION_LIMITS.recordBytes, true);
  const record = await createAnalysisRecord(recordOptions); active(signal);
  return { input, options, result, record };
}

export async function replayProteinSuperpositionExperiment(content: string, signal?: AbortSignal): Promise<ProteinSuperpositionExperiment> {
  active(signal);
  const saved = await parseAnalysisRecord(content, { methodId: PROTEIN_SUPERPOSITION_METHOD.id, methodVersion: PROTEIN_SUPERPOSITION_METHOD.version }); active(signal);
  if (saved.inputs.length !== 1 || saved.inputs[0].id !== 'comparison' || saved.seed !== null || canonical(saved.method) !== canonical(PROTEIN_SUPERPOSITION_METHOD) ||
      canonical(saved.references) !== canonical(REFERENCES)) throw new Error('Protein superposition method, references, seed or input contract differs.');
  const fresh = await createProteinSuperpositionExperiment(saved.inputs[0].data, saved.parameters, signal);
  if (canonical(fresh.record) !== canonical(saved) || canonical(fresh.options) !== canonical(saved.parameters)) throw new Error('Fresh protein superposition differs from the saved sources, settings, mappings or result.');
  return fresh;
}

/** Call only with a freshly produced or replay-accepted record. Imported results require replay first. */
export function exportProteinSuperpositionTsv(record: AnalysisRecord): string {
  budget(record, PROTEIN_SUPERPOSITION_LIMITS.recordBytes, true);
  if (canonical(record.method) !== canonical(PROTEIN_SUPERPOSITION_METHOD) || record.inputs.length !== 1 || record.inputs[0].id !== 'comparison') throw new Error('Expected a produced or replayed protein superposition record.');
  const input = validateProteinSuperpositionInput(record.inputs[0].data), result = record.fields.comparison?.value as unknown as ProteinSuperpositionResult;
  if (!result || !Array.isArray(result.residues) || !result.coverage) throw new Error('Protein superposition residue evidence is missing.');
  const clean = (value: unknown) => value === null || value === undefined ? '' : String(value).replace(/[\t\r\n]/g, ' ');
  const side = (residue: ProteinSuperpositionResidue['reference']) => [residue?.position, residue?.aminoAcid,
    residue?.coordinate?.labelSeqId, residue?.coordinate?.authSeqId, residue?.coordinate?.insertionCode,
    residue?.coordinate?.x, residue?.coordinate?.y, residue?.coordinate?.z];
  return ['# method=' + record.method.id + '; version=' + record.method.version + '; result=' + record.resultId + '; inputSha256=' + record.inputs[0].sha256,
    '# name=' + canonical(input.name), '# reference=' + canonical({ name: input.reference.name, protein: result.reference.protein.id,
      inputSha256: result.reference.inputSha256, selection: result.reference.selection, source: input.reference.source }),
    '# mobile=' + canonical({ name: input.mobile.name, protein: result.mobile.protein.id, inputSha256: result.mobile.inputSha256, selection: result.mobile.selection, source: input.mobile.source }),
    '# alignment=' + canonical({ ...result.alignment, source: input.alignment.input.source }), '# options=' + canonical(record.parameters),
    '# transform_mobile_to_reference=' + canonical(result.transform), '# rmsd_angstrom=' + canonical({ fit: result.fitRmsdAngstrom, allMatched: result.matchedRmsdAngstrom }),
    '# coverage=' + canonical(result.coverage), '# unavailable=' + canonical(result.unavailableReasons),
    ...result.limitations.map(text => '# ' + clean(text)),
    'alignment_column\tfit_selected\treference_position\treference_aa\treference_label_seq_id\treference_auth_seq_id\treference_insertion_code\treference_x_angstrom\treference_y_angstrom\treference_z_angstrom\tmobile_position\tmobile_aa\tmobile_label_seq_id\tmobile_auth_seq_id\tmobile_insertion_code\tmobile_x_angstrom\tmobile_y_angstrom\tmobile_z_angstrom\tdisplacement_angstrom\tmissing',
    ...result.residues.map(row => [row.column, row.fitSelected, ...side(row.reference), ...side(row.mobile), row.displacementAngstrom, row.missing.join(' ')].map(clean).join('\t'))].join('\n') + '\n';
}
