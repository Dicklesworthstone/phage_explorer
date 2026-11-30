import { describe, test, expect } from 'bun:test';
import {
  HOST_RANGE_METHOD, HOST_RANGE_LIMITS, parseHostRangeCSV, validateHostRangeObservations,
  hostRangeContexts, buildHostRangeMatrix, evaluateHostRangeCoverage, selectHostRangeCoverage,
  parseHostRangeExperiment, serializeHostRangeExperiment,
  type HostRangeObservation, type HostRangeQuery, type HostRangeExperiment,
  PLAQUE_EOP_METHOD, PLAQUE_EOP_LIMITS, parsePlaqueEopCSV, validatePlaqueEopInput, parsePlaqueEopInput,
  createPlaqueEopExperiment, replayPlaqueEopExperiment, plaqueEopResultFromRecord,
  exportPlaqueEopTsv, validatePlaqueEopTsvProjection, createPlaqueEopTemplate, type PlaqueEopInput, type PlaqueEopComparison,
} from './host-range-evidence';
import { analysisJson, createAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';
const observation = (overrides: Partial<HostRangeObservation> = {}): HostRangeObservation => ({
  phageId: 'P1', hostId: 'H1', assay: 'plaque', condition: 'batch A', replicate: 'r1', outcome: 'positive', source: 'fixture', ...overrides,
});
const rows = [observation(), observation({ hostId: 'H2', outcome: 'negative' }), observation({ phageId: 'P2', hostId: 'H2' }), observation({ phageId: 'P3', hostId: 'H3', outcome: 'indeterminate' })];
const query: HostRangeQuery = { assay: 'plaque', condition: 'batch A', minReplicates: 1, phageIds: ['P1', 'P2', 'P3'], hostIds: ['H1', 'H2', 'H3'] };
const header = 'phage_id,host_id,assay,condition,replicate,outcome,source';
const csv = header + '\nP1,H1,plaque,batch A,r1,positive,fixture';
const experiment: HostRangeExperiment = { schemaVersion: 1, method: HOST_RANGE_METHOD, title: 'Synthetic tests', provenance: 'synthetic', observations: rows, query, selectedPhageIds: ['P1'], maxSize: 3 };
const status = (input: HostRangeObservation[], minReplicates = 1) => buildHostRangeMatrix(input, { ...query, minReplicates, phageIds: ['P1'], hostIds: ['H1'] }).cells[0][0].status;

describe('strict host-range import', () => {
  test('parses CSV and TSV with BOM, CRLF and quoted fields', () => {
    expect(parseHostRangeCSV(csv)).toEqual([observation()]);
    expect(parseHostRangeCSV('\ufeff' + csv.replaceAll(',', '\t').replaceAll('\n', '\r\n'))).toEqual([observation()]);
    expect(parseHostRangeCSV(header + '\n"P,1",H1,plaque,batch A,r1,positive,"a ""quoted"" source"')[0].source).toBe('a "quoted" source');
  });
  for (const bad of [header, header + '\nP1,H1,plaque,A,r1,positive', csv + ',extra', csv.replace('positive', ''), csv.replace('positive', 'true'), csv.replace('plaque,batch', 'eop,batch'), csv.replace('fixture', '"unterminated'), csv.replace('fixture', '"closed"junk'), csv.replace('fixture', 'un"quoted')]) {
    test(`rejects malformed or ambiguous input ${bad.slice(-35)}`, () => expect(() => parseHostRangeCSV(bad)).toThrow());
  }
  test('rejects oversized UTF-8 rather than counting only characters', () => {
    expect(() => parseHostRangeCSV('é'.repeat(HOST_RANGE_LIMITS.bytes / 2 + 1))).toThrow('2 MB');
  });
  test('rejects sparse or missing observations', () => {
    const sparse = [observation()]; sparse.length++;
    expect(() => validateHostRangeObservations(sparse)).toThrow('Observation 2');
    expect(() => validateHostRangeObservations([])).toThrow();
  });
  test('rejects duplicate assay/source/replicate identity even with contradictory outcomes', () => {
    expect(() => validateHostRangeObservations([observation(), observation()])).toThrow('duplicate');
    expect(() => validateHostRangeObservations([observation(), observation({ outcome: 'negative' })])).toThrow('duplicate');
  });
  test('retains same replicate label in independently sourced records', () => {
    expect(validateHostRangeObservations([observation(), observation({ source: 'other laboratory' })])).toHaveLength(2);
  });
  test('does not collapse strain IDs, case, or delimiter-containing IDs', () => {
    const input = [observation({ phageId: 'a|b', hostId: 'c' }), observation({ phageId: 'a', hostId: 'b|c' }), observation({ phageId: 'A', hostId: 'H1' })];
    expect(validateHostRangeObservations(input)).toHaveLength(3);
  });
  test('rejects population and context dimensions above hard bounds', () => {
    expect(() => validateHostRangeObservations(Array.from({ length: 129 }, (_, i) => observation({ phageId: String(i) })))).toThrow('128');
    expect(() => validateHostRangeObservations(Array.from({ length: 257 }, (_, i) => observation({ hostId: String(i) })))).toThrow('256');
    expect(() => validateHostRangeObservations(Array.from({ length: 65 }, (_, i) => observation({ condition: String(i) })))).toThrow('64');
  });
});

describe('evidence matrix and observational coverage', () => {
  test('distinguishes positive, negative, untested, indeterminate, mixed and insufficient', () => {
    const matrix = buildHostRangeMatrix(rows, query);
    expect(matrix.cells[0].map(cell => cell.status)).toEqual(['positive', 'negative', 'untested']);
    expect(matrix.cells[2][2].status).toBe('indeterminate');
    expect(status([observation()], 2)).toBe('insufficient');
    expect(status([observation(), observation({ replicate: 'r2', outcome: 'negative' })])).toBe('mixed');
    expect(status([observation(), observation({ replicate: 'r2', outcome: 'indeterminate' })])).toBe('indeterminate');
    expect(status([observation(), observation({ replicate: 'r2' })], 2)).toBe('positive');
  });
  test('never pools different assays or conditions to meet a replicate threshold', () => {
    const input = [observation(), observation({ assay: 'spot' }), observation({ condition: 'batch B' })];
    expect(status(input, 2)).toBe('insufficient');
    expect(hostRangeContexts(input)).toHaveLength(3);
    expect(buildHostRangeMatrix(input, { ...query, phageIds: ['P1'], hostIds: ['H1'] }).excludedObservations).toBe(2);
  });
  test('preserves row-level evidence links', () => {
    const matrix = buildHostRangeMatrix(rows, query);
    expect(matrix.cells[1][1].observationIndices).toEqual([2]);
    expect(rows[matrix.cells[1][1].observationIndices[0]].source).toBe('fixture');
  });
  test('empty selection is unresolved, never all-negative', () => {
    const coverage = evaluateHostRangeCoverage(rows, query, []);
    expect(coverage.supportedHostIds).toEqual([]);
    expect(coverage.negativeHostIds).toEqual([]);
    expect(coverage.unresolvedHostIds).toEqual(['H1', 'H2', 'H3']);
  });
  test('selected unknown cells remain unresolved while recorded negatives remain negative', () => {
    const coverage = evaluateHostRangeCoverage(rows, query, ['P1']);
    expect(coverage.supportedHostIds).toEqual(['H1']);
    expect(coverage.negativeHostIds).toEqual(['H2']);
    expect(coverage.unresolvedHostIds).toEqual(['H3']);
  });
  test('greedy selection uses positive observations, stops without invented gains, and names uncovered hosts', () => {
    const result = selectHostRangeCoverage(rows, query, 3);
    expect(result.selectedPhageIds).toEqual(['P1', 'P2']);
    expect(result.supportedHostIds).toEqual(['H1', 'H2']);
    expect(result.unresolvedHostIds).toEqual(['H3']);
    expect(result.coverageFraction).toBeCloseTo(2 / 3);
    expect(result.optimalityProven).toBe(false);
  });
  test('tie-breaking and selection do not depend on import order', () => {
    const forward = selectHostRangeCoverage(rows, query, 1);
    const reverse = selectHostRangeCoverage([...rows].reverse(), { ...query, phageIds: [...query.phageIds].reverse() }, 1);
    expect(forward).toEqual(reverse);
    expect(forward.selectedPhageIds).toEqual(['P1']);
  });
  test('does not mutate frozen observations or query arrays', () => {
    const frozen = Object.freeze(rows.map(row => Object.freeze({ ...row })));
    const frozenQuery = { ...query, phageIds: [...query.phageIds], hostIds: [...query.hostIds] };
    Object.freeze(frozenQuery.phageIds); Object.freeze(frozenQuery.hostIds); Object.freeze(frozenQuery);
    expect(selectHostRangeCoverage(frozen, frozenQuery, 2).supportedHostIds).toEqual(['H1', 'H2']);
  });
  test('rejects empty targets, unknown IDs, duplicates, missing context, and noninteger thresholds', () => {
    for (const change of [{ hostIds: [] }, { hostIds: ['missing'] }, { phageIds: ['P1', 'P1'] }, { condition: 'missing' }, { minReplicates: 0 }, { minReplicates: NaN }, { minReplicates: 1.5 }]) {
      expect(() => buildHostRangeMatrix(rows, { ...query, ...change })).toThrow();
    }
    expect(() => evaluateHostRangeCoverage(rows, query, ['P1', 'P1'])).toThrow();
    expect(() => evaluateHostRangeCoverage(rows, query, ['missing'])).toThrow();
    for (const size of [0, 11, 1.5, NaN, Infinity]) expect(() => selectHostRangeCoverage(rows, query, size)).toThrow();
  });
  test('spot clearing carries an explicit productive-infection limitation', () => {
    const input = [observation({ assay: 'spot' })];
    expect(buildHostRangeMatrix(input, { ...query, assay: 'spot', phageIds: ['P1'], hostIds: ['H1'] }).warnings.some(warning => warning.includes('not proof of productive infection'))).toBe(true);
  });
  test('opposing observations are not outvoted by a larger positive count', () => {
    const input = Array.from({ length: 10 }, (_, i) => observation({ replicate: `r${i}`, outcome: i === 9 ? 'negative' : 'positive' }));
    expect(status(input, 3)).toBe('mixed');
  });
  test('magic property names cannot corrupt identity maps', () => {
    const input = [observation({ phageId: '__proto__', hostId: 'constructor' })];
    const result = selectHostRangeCoverage(input, { ...query, phageIds: ['__proto__'], hostIds: ['constructor'] }, 1);
    expect(result.supportedHostIds).toEqual(['constructor']);
  });
  test('selection and manual coverage agree across generated sparse matrices', () => {
    for (let seed = 0; seed < 15; seed++) {
      const input: HostRangeObservation[] = [];
      for (let p = 0; p < 5; p++) for (let h = 0; h < 7; h++) {
        if ((p + h + seed) % 4 === 0) continue;
        input.push(observation({ phageId: `P${p}`, hostId: `H${h}`, outcome: (p * 7 + h + seed) % 3 === 0 ? 'positive' : 'negative' }));
      }
      const q = { ...query, phageIds: [...new Set(input.map(row => row.phageId))], hostIds: [...new Set(input.map(row => row.hostId))] };
      const result = selectHostRangeCoverage(input, q, 3);
      const expectedHosts = q.hostIds.filter(host => input.some(row => row.hostId === host && row.outcome === 'positive' && result.selectedPhageIds.includes(row.phageId))).sort();
      expect(result.supportedHostIds).toEqual(expectedHosts);
      expect(evaluateHostRangeCoverage(input, q, result.selectedPhageIds).supportedHostIds).toEqual(expectedHosts);
    }
  });
});

describe('self-contained experiment replay', () => {
  test('round trip is deterministic and ignores forged result fields', () => {
    const saved = serializeHostRangeExperiment(experiment);
    const forged = JSON.parse(saved); forged.result = { coverageFraction: 1 };
    const parsed = parseHostRangeExperiment(JSON.stringify(forged));
    expect(parsed).toEqual(experiment);
    expect(serializeHostRangeExperiment(parsed)).toBe(saved);
    expect(selectHostRangeCoverage(parsed.observations, parsed.query, 3).coverageFraction).toBeCloseTo(2 / 3);
  });
  test('preserves synthetic provenance and exact source identities', () => {
    const parsed = parseHostRangeExperiment(serializeHostRangeExperiment(experiment));
    expect(parsed.provenance).toBe('synthetic'); expect(parsed.observations).toEqual(rows);
  });
  test('replays manual selection and refuses missing or forged selection settings', () => {
    const saved = JSON.parse(serializeHostRangeExperiment(experiment));
    expect(saved.result.supportedHostIds).toEqual(['H1']);
    for (const change of [{ selectedPhageIds: ['absent'] }, { selectedPhageIds: undefined }, { maxSize: 0 }, { maxSize: 11 }]) {
      expect(() => parseHostRangeExperiment(JSON.stringify({ ...experiment, ...change }))).toThrow();
    }
  });
  test('rejects unknown versions, missing provenance and nonfinite options before JSON conversion', () => {
    for (const change of [{ schemaVersion: 2 }, { method: 'future' }, { provenance: undefined }]) {
      expect(() => parseHostRangeExperiment(JSON.stringify({ ...experiment, ...change }))).toThrow();
    }
    expect(() => serializeHostRangeExperiment({ ...experiment, query: { ...query, minReplicates: Infinity } })).toThrow();
  });
});


const eopHeader = 'plate_id,phage_id,batch_id,condition,host_id,plaque_count,dilution_fraction,volume_ml';
const eopComparison = (overrides: Partial<PlaqueEopComparison> = {}): PlaqueEopComparison =>
  ({ phageId: 'P', batchId: 'B', condition: 'C', hostId: 'target', referenceHostId: 'reference', ...overrides });
const eopInput = (lines: string[], comparisons = [eopComparison()], confidenceLevel = 0.95): PlaqueEopInput => ({
  format: 'phage-explorer-plaque-eop-input', version: 1, title: 'Independent arithmetic test',
  provenance: { kind: 'user-supplied', source: 'Explicit unit-test values, not laboratory observations', reference: null, license: 'CC0-1.0' },
  csv: eopHeader + '\n' + lines.join('\n') + '\n', comparisons, options: { confidenceLevel },
});
const eopPair = (x: number, y: number, targetExposure = 1, referenceExposure = 1) => eopInput([
  't,P,B,C,target,' + x + ',1,' + targetExposure,
  'r,P,B,C,reference,' + y + ',1,' + referenceExposure,
]);
async function rehashEop(record: AnalysisRecord): Promise<AnalysisRecord> {
  return createAnalysisRecord({ ...record, inputs: record.inputs.map(({ sha256: _sha, ...input }) => input) });
}
function cloneEopRecord(record: AnalysisRecord): AnalysisRecord {
  return JSON.parse(serializeAnalysisRecord(record)) as AnalysisRecord;
}

describe('strict quantitative plaque EOP input', () => {
  test('retains exact CSV bytes while canonicalizing explicit comparisons and parsed plates', () => {
    const input = createPlaqueEopTemplate();
    input.csv = '\uFEFF' + input.csv.replace(/\n/g, '\r\n');
    const parsed = parsePlaqueEopInput('\uFEFF' + JSON.stringify(input));
    expect(parsed.csv).toBe(input.csv);
    expect(parsePlaqueEopCSV(parsed.csv).map(p => p.plateId)).toEqual(['r1', 't1', 't2', 'z1']);
    expect(parsed.comparisons.map(c => c.hostId)).toEqual(['target', 'unobserved-target', 'zero-target']);
  });

  test('accepts TSV, quoted delimiters and zero exact counts', () => {
    const tsv = eopHeader.replaceAll(',', '\t') + '\n"plate,1"\tP\tB\t"condition with ""quotes"""\ttarget\t0\t1e-4\t0.1\n';
    const rows = parsePlaqueEopCSV(tsv);
    expect(rows).toEqual([{ plateId: 'plate,1', phageId: 'P', batchId: 'B', condition: 'condition with "quotes"',
      hostId: 'target', count: 0, dilution: 0.0001, volumeMl: 0.1 }]);
  });

  test.each(['', 'TNTC', '<10', '>300', '1.2', '-1', 'NaN', 'Infinity', '0x10', '1e-9999', '1.0000000000000001', '1e3'])('rejects missing, censored or invalid count %s', value => {
    expect(() => parsePlaqueEopCSV(eopHeader + '\nt,P,B,C,target,' + value + ',1,0.1')).toThrow();
  });

  test('rejects duplicate physical plates, malformed columns and unsupported bounds', () => {
    const line = 't,P,B,C,target,1,1,0.1';
    expect(() => parsePlaqueEopCSV(eopHeader + '\n' + line + '\n' + line)).toThrow(/Duplicate plate/);
    expect(() => parsePlaqueEopCSV(eopHeader + '\n,,,,,,,')).toThrow();
    expect(() => parsePlaqueEopCSV(eopHeader + '\nt,P,B,C,target,1,1')).toThrow(/eight columns/);
    expect(() => parsePlaqueEopCSV(eopHeader + '\n"t"x,P,B,C,target,1,1,0.1')).toThrow(/quoting/);
    expect(() => parsePlaqueEopCSV(eopHeader + '\nt,P,B,C,target,1,0,0.1')).toThrow(/Dilution/);
    expect(() => parsePlaqueEopCSV(eopHeader + '\nt,P,B,C,target,1,1,0')).toThrow(/volume/);
    expect(() => parsePlaqueEopCSV(eopHeader + '\nt,P,B,C,target,1000001,1,0.1')).toThrow(/Plaque count/);
    expect(() => parsePlaqueEopCSV(eopHeader + '\na,P,B,C,target,1000000,1,0.1\nb,P,B,C,target,1000000,1,0.1\nc,P,B,C,target,1,1,0.1')).toThrow(/total-count/);
  });

  test('requires explicit different hosts, unique comparison identity and canonical bounded confidence', () => {
    const input = eopPair(2, 10);
    expect(() => validatePlaqueEopInput({ ...input, comparisons: [eopComparison({ referenceHostId: 'target' })] })).toThrow(/must differ/);
    expect(() => validatePlaqueEopInput({ ...input, comparisons: [eopComparison(), eopComparison()] })).toThrow(/Duplicate/);
    expect(() => validatePlaqueEopInput({ ...input, comparisons: [] })).toThrow(/explicit/);
    for (const confidenceLevel of [0, 0.4999, 1, NaN, '0.95']) {
      expect(() => validatePlaqueEopInput({ ...input, options: { confidenceLevel } })).toThrow(/Confidence/);
    }
    expect(() => validatePlaqueEopInput({ ...input, options: { confidenceLevel: 0.95, poolBatches: true } })).toThrow(/unsupported/);
    expect(() => validatePlaqueEopInput({ ...input, trusted: true })).toThrow(/unsupported/);
    expect(() => validatePlaqueEopInput({ ...input, provenance: { ...input.provenance, kind: 'verified' } })).toThrow(/provenance/);
  });

  test('allows explicit missing comparisons with a header-only table, never inventing observations', async () => {
    const experiment = await createPlaqueEopExperiment(eopInput([]));
    expect(experiment.result.plates).toEqual([]);
    expect(experiment.result.comparisons[0]).toMatchObject({
      status: 'missing-both', eop: null, interval: null,
      target: { plates: 0, count: null, exposureMl: null, titerPFUPerMl: null },
      reference: { plates: 0, count: null, exposureMl: null, titerPFUPerMl: null },
    });
    expect(experiment.record.fields.eop.coverage).toEqual({ available: 0, total: 1, unit: 'records' });
  });

  test('bounds plate rows and comparisons without truncation', () => {
    const lines = Array.from({ length: PLAQUE_EOP_LIMITS.plates + 1 }, (_, i) => i + ',P,B,C,target,0,1,0.1');
    expect(() => parsePlaqueEopCSV(eopHeader + '\n' + lines.join('\n'))).toThrow(/2048/);
    const input = eopPair(2, 10);
    expect(() => validatePlaqueEopInput({ ...input, comparisons: Array.from({ length: 257 }, (_, i) => eopComparison({ hostId: 'H' + i })) })).toThrow(/256/);
  });
});

describe('exact conditional plaque-count EOP', () => {
  // Independent oracle: SciPy 1.17 beta.ppf CP endpoints, checked against
  // scipy.stats.binomtest(...).proportion_ci(method='exact'), then odds*Er/Et.
  // R poisson.test documents the same conditioning:
  // https://stat.ethz.ch/R-manual/R-devel/library/stats/html/poisson.test.html
  test.each([
    [2, 10, 0.017877, 0.02, 0.22375118867818983, 0.023837382348776665, 1.0499546775959363],
    [30, 100, 0.03, 0.01, 0.1, 0.0641723403172286, 0.151699583598955],
    [1, 1, 1, 1, 1, 0.012739367083666617, 78.49683531626285],
  ])('matches independent literal rate-ratio oracle x=%s y=%s', async (x, y, et, er, estimate, lower, upper) => {
    const row = (await createPlaqueEopExperiment(eopPair(x, y, et, er))).result.comparisons[0];
    expect(row.status).toBe('estimated');
    expect(row.eop).toBeCloseTo(estimate, 13);
    expect(row.interval!.lower).toBeCloseTo(lower, 12);
    expect(row.interval!.upper).toBeCloseTo(upper, 10);
    expect(row.interval!.method).toBe('conditional-exact-poisson-ratio');
    expect(row.target.titerPFUPerMl).toBeCloseTo(x / et, 10);
    expect(row.reference.titerPFUPerMl).toBeCloseTo(y / er, 10);
  });

  test('pools technical counts and dilution-volume exposures, not averages of plate titers or EOP values', async () => {
    const input = eopInput(['t1,P,B,C,target,10,0.1,0.1', 't2,P,B,C,target,20,0.2,0.1', 'r,P,B,C,reference,100,0.1,0.1']);
    const row = (await createPlaqueEopExperiment(input)).result.comparisons[0];
    expect(row.target).toMatchObject({ plateIds: ['t1', 't2'], plates: 2, count: 30 });
    expect(row.target.exposureMl).toBeCloseTo(0.03, 14);
    expect(row.target.titerPFUPerMl).toBeCloseTo(1000, 10);
    expect(row.reference.titerPFUPerMl).toBeCloseTo(10000, 10);
    expect(row.eop).toBeCloseTo(0.1, 14);
    expect(row.interval!.lower).toBeCloseTo(0.0641723403172286, 12);
    expect(row.interval!.upper).toBeCloseTo(0.151699583598955, 12);
  });

  test('observed target zero retains an analytic positive upper bound and differs from no observations', async () => {
    const row = (await createPlaqueEopExperiment(eopPair(0, 10, 0.02, 0.01))).result.comparisons[0];
    expect(row.status).toBe('zero-target');
    expect(row.eop).toBe(0);
    expect(row.target.count).toBe(0);
    expect(row.target.titerPFUPerMl).toBe(0);
    expect(row.interval!.lower).toBe(0);
    // Closed-form oracle: P(no target plaques | total=10)=(1-p)^10=.025.
    expect(row.interval!.upper).toBeCloseTo(0.5 * (40 ** 0.1 - 1), 13);
    expect(row.interval!.upper).toBeGreaterThan(0);
  });

  test('reference zero never fabricates a finite normalization or silently substitutes a pseudocount', async () => {
    for (const x of [0, 4]) {
      const row = (await createPlaqueEopExperiment(eopPair(x, 0))).result.comparisons[0];
      expect(row.status).toBe('zero-reference');
      expect(row.reference.count).toBe(0);
      expect(row.reference.titerPFUPerMl).toBe(0);
      expect(row.eop).toBeNull();
      expect(row.interval).toBeNull();
    }
  });

  test('keeps phage, biological batch, condition and host identity separate; reports unused plates', async () => {
    const input = eopInput([
      't,P,B,C,target,30,1,0.03', 'r,P,B,C,reference,100,1,0.01',
      'other-phage,Q,B,C,reference,900,1,0.01',
      'other-batch,P,B2,C,reference,900,1,0.01',
      'other-condition,P,B,C2,reference,900,1,0.01',
      'other-host,P,B,C,other,900,1,0.01',
    ], [eopComparison(), eopComparison({ batchId: 'B2' }), eopComparison({ condition: 'C2' }), eopComparison({ phageId: 'Q' }),
      eopComparison({ referenceHostId: 'absent' }), eopComparison({ batchId: 'absent' })]);
    const result = (await createPlaqueEopExperiment(input)).result;
    const exact = result.comparisons.find(c => c.batchId === 'B' && c.condition === 'C' && c.phageId === 'P' && c.referenceHostId === 'reference')!;
    expect(exact.eop).toBeCloseTo(0.1, 14);
    expect(exact.reference.count).toBe(100);
    expect(result.comparisons.find(c => c.batchId === 'B2')!.status).toBe('missing-target');
    expect(result.comparisons.find(c => c.condition === 'C2')!.status).toBe('missing-target');
    expect(result.comparisons.find(c => c.phageId === 'Q')!.status).toBe('missing-target');
    expect(result.comparisons.find(c => c.referenceHostId === 'absent')!.status).toBe('missing-reference');
    expect(result.comparisons.find(c => c.batchId === 'absent')!.status).toBe('missing-both');
    expect(result.unusedPlateIds).toEqual(['other-host']);
    expect(new Set(result.usedPlateIds).size).toBe(result.usedPlateIds.length);
  });

  test('separate complete batches remain separate estimates and never gain a pooled biological interval', async () => {
    const input = eopInput([
      't1,P,B,C,target,30,1,0.03', 'r1,P,B,C,reference,100,1,0.01',
      't2,P,B2,C,target,300,1,0.03', 'r2,P,B2,C,reference,100,1,0.01',
    ], [eopComparison(), eopComparison({ batchId: 'B2' })]);
    const result = (await createPlaqueEopExperiment(input)).result;
    expect(result.comparisons).toHaveLength(2);
    expect(result.comparisons[0].eop).toBeCloseTo(0.1, 14);
    expect(result.comparisons[1].eop).toBeCloseTo(1, 14);
    expect(result.assumptions.some(a => a.includes('never pooled'))).toBe(true);
    expect(result.assumptions.some(a => a.includes('not simultaneous'))).toBe(true);
  });

  test('reciprocal contrasts invert the same exact interval and scaling both exposures preserves the ratio', async () => {
    const input = eopPair(30, 100, 0.03, 0.01);
    input.comparisons.push(eopComparison({ hostId: 'reference', referenceHostId: 'target' }));
    const result = (await createPlaqueEopExperiment(input)).result;
    const forward = result.comparisons.find(c => c.hostId === 'target')!, reverse = result.comparisons.find(c => c.hostId === 'reference')!;
    expect(reverse.eop).toBeCloseTo(1 / forward.eop!, 12);
    expect(reverse.interval!.lower).toBeCloseTo(1 / forward.interval!.upper, 11);
    expect(reverse.interval!.upper).toBeCloseTo(1 / forward.interval!.lower, 11);
    const scaled = (await createPlaqueEopExperiment(eopPair(30, 100, 0.3, 0.1))).result.comparisons[0];
    expect(scaled.eop).toBeCloseTo(forward.eop!, 14);
    expect(scaled.interval!.lower).toBeCloseTo(forward.interval!.lower, 12);
    expect(scaled.interval!.upper).toBeCloseTo(forward.interval!.upper, 12);
  });

  test('larger requested confidence widens exact intervals, with finite extreme unequal-exposure zero bounds', async () => {
    const input = eopPair(2, 10), low = (await createPlaqueEopExperiment({ ...input, options: { confidenceLevel: 0.5 } })).result.comparisons[0];
    const high = (await createPlaqueEopExperiment({ ...input, options: { confidenceLevel: 0.999 } })).result.comparisons[0];
    expect(high.interval!.lower).toBeLessThan(low.interval!.lower);
    expect(high.interval!.upper).toBeGreaterThan(low.interval!.upper);
    const edge = eopInput(['t,P,B,C,target,0,1e-12,0.000001', 'r,P,B,C,reference,1000000,1,10'], [eopComparison()], 0.999);
    const row = (await createPlaqueEopExperiment(edge)).result.comparisons[0];
    expect(Number.isFinite(row.interval!.upper)).toBe(true);
    expect(row.interval!.upper).toBeGreaterThan(0);
  });

  test('common hundreds-of-plaques panels reuse exact quantiles while retaining every requested row', async () => {
    const lines = ['r,P,B,C,reference,300,1,0.1'];
    for (let i = 0; i < 128; i++) lines.push('t' + i + ',P,B,C,H' + i + ',150,1,0.1');
    const input = eopInput(lines, Array.from({ length: 128 }, (_, i) => eopComparison({ hostId: 'H' + i })));
    const result = (await createPlaqueEopExperiment(input)).result;
    expect(result.comparisons).toHaveLength(128);
    expect(result.comparisons.every(c => c.eop === 0.5 && c.interval!.lower < 0.5 && c.interval!.upper > 0.5)).toBe(true);
    expect(result.usedPlateIds).toHaveLength(129);
  });
});

describe('portable source-bound plaque EOP evidence', () => {
  test('saves and replays the complete original input, observations, options, interpretations and literal fit', async () => {
    const input = eopPair(2, 10, 0.017877, 0.02);
    const experiment = await createPlaqueEopExperiment(input);
    expect(experiment.record.method).toEqual(PLAQUE_EOP_METHOD);
    expect(experiment.record.inputs).toHaveLength(1);
    expect(experiment.record.inputs[0]).toMatchObject({ id: 'plaqueAssay', accession: null, source: 'local', data: input });
    expect(experiment.record.fields.eop.kind).toBe('fitted-estimate');
    expect(experiment.record.fields.plates.kind).toBe('observation');
    expect(experiment.record.parameters).toEqual({ confidenceLevel: 0.95 });
    expect(experiment.record.seed).toBeNull();
    expect(plaqueEopResultFromRecord(experiment.record)).toEqual(experiment.result);
    expect(await replayPlaqueEopExperiment(serializeAnalysisRecord(experiment.record))).toEqual(experiment);
  });

  test('synthetic template remains demo evidence and observed zero differs from the missing target', async () => {
    const experiment = await createPlaqueEopExperiment(createPlaqueEopTemplate());
    expect(experiment.record.inputs[0].source).toBe('demo');
    expect(experiment.record.fields.eop.kind).toBe('demo');
    expect(experiment.record.fields.plates.kind).toBe('demo');
    expect(experiment.result.comparisons.find(c => c.hostId === 'zero-target')!.eop).toBe(0);
    expect(experiment.result.comparisons.find(c => c.hostId === 'unobserved-target')!.eop).toBeNull();
    expect(experiment.result.comparisons.find(c => c.hostId === 'target')!.eop).toBeCloseTo(0.1, 14);
    expect((await replayPlaqueEopExperiment(serializeAnalysisRecord(experiment.record))).record).toEqual(experiment.record);
  });

  test('snapshots caller-owned source and options before the first asynchronous digest', async () => {
    const input = eopPair(2, 10), originalCsv = input.csv;
    const running = createPlaqueEopExperiment(input);
    input.csv = 'changed'; input.options.confidenceLevel = 0.5; input.comparisons[0].hostId = 'changed';
    const result = await running;
    expect(result.input.csv).toBe(originalCsv);
    expect(result.input.options.confidenceLevel).toBe(0.95);
    expect(result.input.comparisons[0].hostId).toBe('target');
    expect((await replayPlaqueEopExperiment(serializeAnalysisRecord(result.record))).result).toEqual(result.result);
  });

  test('rejects checksum-valid false results and interpretations, not only corrupt checksums', async () => {
    const original = (await createPlaqueEopExperiment(eopPair(2, 10))).record;
    const interval = cloneEopRecord(original);
    const values = interval.fields.eop.value as unknown as { comparisons: Array<{ interval: { upper: number } }> };
    values.comparisons[0].interval.upper *= 2;
    const forgedInterval = await rehashEop(interval);
    await expect(replayPlaqueEopExperiment(serializeAnalysisRecord(forgedInterval))).rejects.toThrow(/Recomputed/);
    expect(() => exportPlaqueEopTsv(forgedInterval)).toThrow(/recomputed/);

    const source = cloneEopRecord(original); source.inputs[0].source = 'external';
    await expect(replayPlaqueEopExperiment(serializeAnalysisRecord(await rehashEop(source)))).rejects.toThrow(/Recomputed/);

    const parameters = cloneEopRecord(original); parameters.parameters.confidenceLevel = 0.9;
    await expect(replayPlaqueEopExperiment(serializeAnalysisRecord(await rehashEop(parameters)))).rejects.toThrow(/Recomputed/);

    const interpretation = cloneEopRecord(original); interpretation.fields.eop.limitations = ['Proves all hosts susceptible.'];
    await expect(replayPlaqueEopExperiment(serializeAnalysisRecord(await rehashEop(interpretation)))).rejects.toThrow(/Recomputed/);

    const changedInput = cloneEopRecord(original);
    (changedInput.inputs[0].data as unknown as PlaqueEopInput).csv = eopPair(20, 10).csv;
    await expect(replayPlaqueEopExperiment(serializeAnalysisRecord(await rehashEop(changedInput)))).rejects.toThrow(/Recomputed/);
  });

  test('rejects wrong methods and honours cancellation before computation or replay', async () => {
    const record = (await createPlaqueEopExperiment(eopPair(2, 10))).record;
    const wrong = cloneEopRecord(record); wrong.method.version = 'future';
    await expect(replayPlaqueEopExperiment(serializeAnalysisRecord(await rehashEop(wrong)))).rejects.toThrow(/incompatible/);
    const controller = new AbortController(); controller.abort();
    await expect(createPlaqueEopExperiment(eopPair(2, 10), controller.signal)).rejects.toThrow(/cancelled/);
    await expect(replayPlaqueEopExperiment(serializeAnalysisRecord(record), controller.signal)).rejects.toThrow(/cancelled/);
  });

  test('exports all comparisons and original plates, unavailable values and source attribution', async () => {
    const experiment = await createPlaqueEopExperiment(createPlaqueEopTemplate());
    const comparisons = exportPlaqueEopTsv(experiment.record), plates = exportPlaqueEopTsv(experiment.record, 'plates');
    const comparisonRows = comparisons.split('\n').filter(line => line && !line.startsWith('#'));
    const plateRows = plates.split('\n').filter(line => line && !line.startsWith('#'));
    expect(comparisonRows).toHaveLength(4);
    expect(plateRows).toHaveLength(5);
    expect(comparisons).toContain('conditional-exact-poisson-ratio');
    expect(comparisons).toContain('zero-target');
    expect(comparisons).toContain('missing-target');
    expect(comparisons).toContain('\tNA\t');
    expect(comparisons).toContain(experiment.record.resultId);
    expect(plates).toContain('dilution_fraction\tvolume_ml\texposure_ml');
    expect(plates).toContain('not laboratory data');
  });

  test('neutralizes spreadsheet formulas in textual IDs without altering the retained observation', async () => {
    const input = eopInput(['=plate,P,B,C,=target,2,1,0.1', 'r,P,B,C,reference,10,1,0.1'], [eopComparison({ hostId: '=target' })]);
    const experiment = await createPlaqueEopExperiment(input);
    expect(experiment.result.plates.some(p => p.plateId === '=plate')).toBe(true);
    expect(exportPlaqueEopTsv(experiment.record)).toContain("\t'=target\t");
    expect(exportPlaqueEopTsv(experiment.record, 'plates')).toContain("\n'=plate\t");
    expect(analysisJson(experiment.input)).toEqual(analysisJson(input));
  });

  test('cheap worker TSV binding checks all output rows and metadata without pretending to certify interval numerics', async () => {
    const experiment = await createPlaqueEopExperiment(createPlaqueEopTemplate());
    const comparisons = exportPlaqueEopTsv(experiment.record), plates = exportPlaqueEopTsv(experiment.record, 'plates');
    expect(() => validatePlaqueEopTsvProjection(experiment.record, 'comparisons', comparisons)).not.toThrow();
    expect(() => validatePlaqueEopTsvProjection(experiment.record, 'plates', plates)).not.toThrow();
    expect(() => validatePlaqueEopTsvProjection(experiment.record, 'comparisons', comparisons + 'forged row')).toThrow(/TSV/);
    expect(() => validatePlaqueEopTsvProjection(experiment.record, 'comparisons', plates)).toThrow(/TSV/);
    const changed = cloneEopRecord(experiment.record);
    const value = changed.fields.eop.value as unknown as { comparisons: Array<{ target: { count: number } }> };
    value.comparisons[0].target.count++;
    expect(() => validatePlaqueEopTsvProjection(changed, 'comparisons', comparisons)).toThrow(/recomputed/);
    const metadata = cloneEopRecord(experiment.record); metadata.inputs[0].accession = 'different-source';
    expect(() => validatePlaqueEopTsvProjection(metadata, 'plates', plates)).toThrow(/recomputed/);
  });
});
