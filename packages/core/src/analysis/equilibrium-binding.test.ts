import { describe, expect, it } from 'bun:test';
import { analysisJson, createAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';
import { BINDING_LIMITS, createBindingRecord, createBindingTemplate, equilibriumBindingState, exportBindingTsv,
  fitBinding, parseBindingCSV, parseBindingInput, replayBindingRecord, resolveBindingOptions,
  type BindingFit, type BindingInput, type BindingObservation } from './equilibrium-binding';

const occupancies = [0, .1, .25, .5, .75, .9];
/** Independent inverse mass action, not output from the forward model. */
const oracleRows = (kd = 5): BindingObservation[] => occupancies.map(f => ({
  ligandTotalNm: f * 20 + kd * f / (1 - f), signal: 3 + 7 * f, sigma: .05,
}));
const options = () => ({ kdMinNm: .0001, kdMaxNm: 100000, gridPoints: 257, supportDeltaChiSquare: 3.841458820694124 });
const content = (input = createBindingTemplate()) => JSON.stringify(input, null, 2);
const fitOf = (record: AnalysisRecord) => record.fields.fit.value as unknown as BindingFit;
async function rehash(record: AnalysisRecord): Promise<AnalysisRecord> {
  return createAnalysisRecord({ method: record.method, inputs: record.inputs.map(({ sha256: _hash, ...input }) => input),
    parameters: record.parameters, seed: record.seed, references: record.references, fields: record.fields });
}
const near = (actual: number, expected: number, tolerance: number) => expect(Math.abs(actual - expected)).toBeLessThan(tolerance);

describe('finite-depletion equilibrium binding', () => {
  it('recovers independently prescribed occupancies, background, amplitude and Kd', () => {
    const rows = oracleRows(), fit = fitBinding(rows, 20, options());
    expect(fit.status).toBe('estimated'); near(fit.kdNm!, 5, 1e-7);
    near(fit.bestWithinBounds.background, 3, 1e-8); near(fit.bestWithinBounds.amplitude, 7, 1e-8);
    expect(fit.bestWithinBounds.chiSquare).toBeLessThan(1e-14);
    for (let i = 0; i < rows.length; i++) {
      near(fit.fitted[i].receptorOccupancy, occupancies[i], 1e-9);
      near(fit.fitted[i].complexNm, 20 * occupancies[i], 1e-8);
      near(fit.fitted[i].predictedSignal, rows[i].signal, 1e-8);
    }
    expect(fit.identifiability.jacobianRank).toBe(3);
    expect(fit.search.evaluations).toBeLessThan(BINDING_LIMITS.evaluations);
  });

  it('matches independent 70-digit Decimal normal-equation profile ordinates and support roots', () => {
    // Oracle: Python decimal (70 digits), subtractive quadratic at high precision,
    // uncentered 2x2 weighted normal equations, direct-Kd bisection. No TS fitter.
    const fit = fitBinding(oracleRows(), 20, { ...options(), kdMinNm: 1, kdMaxNm: 100, gridPoints: 129 });
    const one = fit.profile.find(point => point.kdNm === 1)!;
    const ten = fit.profile.reduce((best, point) => Math.abs(point.kdNm - 10) < Math.abs(best.kdNm - 10) ? point : best);
    const hundred = fit.profile.find(point => point.kdNm === 100)!;
    near(one.chiSquare, 172.54656905782806, 1e-9);
    near(one.background, 2.8992248363559993, 1e-10); near(one.amplitude, 6.065604298086422, 1e-10);
    near(ten.chiSquare, 61.65467486722628, 1e-9);
    near(hundred.chiSquare, 1062.7896097001662, 1e-8);
    near(hundred.background, 3.6894727457113656, 1e-10); near(hundred.amplitude, 17.79540428634182, 1e-10);
    const interval = fit.support.intervals[0];
    expect(interval.lowerStatus).toBe('crossed'); expect(interval.upperStatus).toBe('crossed');
    near(interval.lowerNm, 4.139849470567006, 1e-8); near(interval.upperNm, 5.990554609076012, 1e-8);
    const crossings = fit.profile.filter(point => Math.abs(point.deltaChiSquare - options().supportDeltaChiSquare) < 1e-7);
    expect(crossings.length).toBe(2);
  });

  it('matches an independently optimized heterogeneous-sigma noisy fixture', () => {
    const changes = [0, .02, -.03, .06, -.04, .01], sigmas = [.05, .08, .06, .05, .09, .07];
    const rows = oracleRows().map((row, i) => ({ ...row, signal: row.signal + changes[i], sigma: sigmas[i] }));
    const fit = fitBinding(rows, 20, options());
    // Decimal normal equations plus direct-Kd golden-section search, 70 digits.
    near(fit.kdNm!, 4.721285041160051, 2e-6);
    near(fit.bestWithinBounds.background, 2.9969767679457367, 1e-7);
    near(fit.bestWithinBounds.amplitude, 6.962491835902172, 1e-6);
    near(fit.bestWithinBounds.chiSquare, 1.5314973240482964, 1e-9);
  });

  it('uses total-concentration depletion, preserves conservation and stays finite at extreme ratios', () => {
    const state = equilibriumBindingState(20, 15, 5);
    expect(state.complexNm).toBe(10); expect(state.receptorOccupancy).toBe(.5);
    // Treating the 15 nM total ligand as free would instead produce .75.
    expect(Math.abs(state.receptorOccupancy - 15 / (15 + 5))).toBeGreaterThan(.2);
    for (const [receptor, ligand, kd] of [[1e12, 1e-12, 1], [1e-12, 1e12, 1], [1e12, 1e12, 1e-12], [1e-12, 1e-12, 1e12], [20, 0, 5]]) {
      const current = equilibriumBindingState(receptor, ligand, kd);
      expect(Object.values(current).every(Number.isFinite)).toBe(true);
      expect(current.complexNm).toBeGreaterThanOrEqual(0);
      expect(current.complexNm).toBeLessThanOrEqual(Math.min(receptor, ligand));
      if (ligand) near(current.complexNm, equilibriumBindingState(ligand, receptor, kd).complexNm, Math.max(1e-20, current.complexNm * 1e-12));
    }
    near(state.derivativeLogKd, -.125, 1e-14); // -Kd*f/(R+L+Kd-2C) = -2.5/20.
  });

  it('does not manufacture affinity for flat, decreasing, one-level or two-level signals', () => {
    const examples = [
      oracleRows().map(row => ({ ...row, signal: 9 })),
      oracleRows().map(row => ({ ...row, signal: -row.signal })),
      oracleRows().map(row => ({ ...row, ligandTotalNm: 10 })),
      oracleRows().slice(0, 2),
    ];
    for (const rows of examples) {
      const fit = fitBinding(rows, 20, options());
      expect(fit.status).toBe('unidentifiable'); expect(fit.kdNm).toBeNull();
      expect(fit.support.intervals[0].lowerStatus).toBe('search-boundary');
      expect(fit.support.intervals.at(-1)!.upperStatus).toBe('search-boundary');
    }
    expect(fitBinding(examples[1], 20, options()).reason).toContain('decreasing');
  });

  it('retains conditional bounds without claiming small Kd in a severe depletion regime', () => {
    const fit = fitBinding(oracleRows(1e-10), 20, { ...options(), kdMinNm: 1e-6 });
    expect(fit.kdNm).toBeNull(); expect(fit.status).not.toBe('estimated');
    expect(fit.support.intervals[0].lowerStatus).toBe('search-boundary');
    expect(fit.warnings.join(' ')).toContain('quadratic fit alone');
  });

  it('distinguishes computational bounds from measured affinity limits', () => {
    const fit = fitBinding(oracleRows(), 20, { ...options(), kdMinNm: 6, kdMaxNm: 100 });
    expect(fit.status).toBe('range-limited'); expect(fit.kdNm).toBeNull();
    expect(fit.bestWithinBounds.kdNm).toBe(6);
    expect(fit.identifiability.optimumAtSearchBoundary).toBe(true);
    expect(fit.support.intervals[0].lowerStatus).toBe('search-boundary');
  });

  it('profiles nuisance parameters anew and preserves independent replicate observations', () => {
    const rows = oracleRows(), fit = fitBinding([...rows, ...rows].reverse(), 20, options());
    expect(fit.observations).toBe(12); expect(fit.fitted.length).toBe(12);
    expect(fit.distinctLigandConcentrations).toBe(6); near(fit.kdNm!, 5, 1e-7);
    const single = fitBinding(rows, 20, options());
    expect(fit.support.intervals[0].upperNm - fit.support.intervals[0].lowerNm)
      .toBeLessThan(single.support.intervals[0].upperNm - single.support.intervals[0].lowerNm);
    expect(new Set(fit.profile.map(point => point.amplitude.toFixed(4))).size).toBeGreaterThan(10);
  });

  it('reports residual disagreement with the supplied known sigmas', () => {
    const rows = oracleRows(); rows[3].signal += 3;
    const fit = fitBinding(rows, 20, options());
    expect(fit.reducedChiSquare!).toBeGreaterThan(4);
    expect(fit.warnings.join(' ')).toContain('Residual variation is large');
  });
});

describe('binding input and portable evidence', () => {
  it('requires exact units, fixed-receptor observation model and complete provenance', () => {
    const input = createBindingTemplate(); expect(parseBindingInput(content(input))).toEqual(input);
    const invalid: Array<(value: Record<string, unknown>) => void> = [
      value => { value.concentrationUnits = 'uM'; }, value => { value.equilibriumDeclared = false; },
      value => { value.signalModel = 'decreasing-signal'; }, value => { value.stoichiometry = '2:1'; },
      value => { value.receptorTotalNm = 0; }, value => { value.unsupported = 1; },
      value => { (value.conditions as Record<string, unknown>).sigmaSource = ''; },
      value => { (value.ligand as Record<string, unknown>).construct = ''; },
      value => { delete (value.provenance as Record<string, unknown>).license; },
    ];
    for (const alter of invalid) { const raw = structuredClone(input) as unknown as Record<string, unknown>; alter(raw); expect(() => parseBindingInput(JSON.stringify(raw))).toThrow(); }
  });

  it('rejects absent/nonpositive uncertainties, malformed CSV and oversized work before fitting', () => {
    for (const csv of ['ligand_total_nM,signal,signal_sd\n1,2,0', 'ligand_total_nM,signal,signal_sd\n1,2,',
      'ligand_total_nM,signal,signal_sd\n1,2,NaN', 'ligand_free_nM,signal,signal_sd\n1,2,.1',
      'ligand_total_nM,signal,signal_sd\n-1,2,.1', 'ligand_total_nM,signal,signal_sd\n1,2,.1,4']) {
      expect(() => parseBindingCSV(csv)).toThrow();
    }
    expect(() => parseBindingInput(' '.repeat(BINDING_LIMITS.bytes + 1))).toThrow('bytes');
    expect(() => parseBindingCSV('ligand_total_nM,signal,signal_sd\n' + '1,2,.1\n'.repeat(513))).toThrow('512');
    expect(() => resolveBindingOptions({ ...options(), gridPoints: 64 })).toThrow();
    expect(() => resolveBindingOptions({ ...options(), gridPoints: 100000 })).toThrow();
    expect(() => resolveBindingOptions({ ...options(), kdMinNm: 10, kdMaxNm: 1 })).toThrow();
  });

  it('accepts TSV, BOM and retained replicates without interpreting blanks as zeros', () => {
    const rows = parseBindingCSV('\uFEFFligand_total_nM\tsignal\tsignal_sd\r\n0\t3\t.1\r\n0\t3.1\t.1\r\n');
    expect(rows.length).toBe(2); expect(rows[0].ligandTotalNm).toBe(0);
  });

  it('retains full source and every fitted/profile row; fresh replay is canonical', async () => {
    const original = content(), record = await createBindingRecord(original);
    expect(record.inputs[0].data).toBe(original); expect(record.inputs[0].source).toBe('demo');
    expect(record.fields.fit.kind).toBe('demo'); expect(record.fields.measurements.kind).toBe('demo');
    expect(serializeAnalysisRecord(await replayBindingRecord(serializeAnalysisRecord(record)))).toBe(serializeAnalysisRecord(record));
    const tsv = exportBindingTsv(record), fit = fitOf(record);
    expect(tsv).toContain('synthetic'); expect(tsv).toContain('profile_Kd_nM'); expect(tsv).toContain('known standard deviations');
    expect(tsv.split('\n').filter(line => line && !line.startsWith('#')).length).toBe(fit.fitted.length + fit.profile.length + 2);
  });

  it('marks user-supplied signals as observations and conditional fit without inventing calibration', async () => {
    const input: BindingInput = createBindingTemplate();
    input.provenance = { kind: 'user-supplied', source: 'Private fixture used to verify the input contract', reference: null, license: 'Private' };
    const record = await createBindingRecord(content(input));
    expect(record.inputs[0].source).toBe('local'); expect(record.fields.measurements.kind).toBe('observation');
    expect(record.fields.fit.kind).toBe('fitted-estimate');
    if (record.fields.fit.kind === 'fitted-estimate') expect(record.fields.fit.fit.uncertainty.kind).toBe('not-estimated');
    expect(fitOf(record).support.interpretation).toContain('No coverage calibration');
  });

  it('rejects rehashed forged fits, sources, interpretation and extra top-level claims', async () => {
    const original = await createBindingRecord(content());
    for (const change of [
      (record: AnalysisRecord) => { const value = fitOf(record); value.kdNm = 999; record.fields.fit.value = analysisJson(value); },
      (record: AnalysisRecord) => { record.fields.fit.limitations = ['Forged biological calibration']; },
      (record: AnalysisRecord) => { record.inputs[0].description = 'Authenticated experimental result'; },
      (record: AnalysisRecord) => { record.references[0].description = 'Different source'; },
      (record: AnalysisRecord) => { record.parameters.kdMinNm = 2; },
    ]) {
      const changed = structuredClone(original); change(changed);
      const forged = await rehash(changed);
      await expect(replayBindingRecord(serializeAnalysisRecord(forged))).rejects.toThrow('differs');
    }
    const extra = JSON.parse(serializeAnalysisRecord(original)); extra.calibrated = true;
    await expect(replayBindingRecord(JSON.stringify(extra))).rejects.toThrow('differs');
  });
});
