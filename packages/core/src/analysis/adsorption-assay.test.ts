import { describe, expect, it } from 'bun:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analysisJson, createAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';
import { ADSORPTION_LIMITS, adsorptionMethod, adsorptionMeasurements, createAdsorptionRecord, createAdsorptionTemplate, exportAdsorptionTsv,
  fitAdsorption, parseAdsorptionCSV, parseAdsorptionInput, replayAdsorptionRecord, type AdsorptionInput } from './adsorption-assay';

const header = 'time_min,plaque_count,dilution_fraction,volume_ml\n';
const csv = (counts: number[], times = [0, 10, 20]) => header + counts.map((n, i) => [times[i], n, .001, .1].join(',')).join('\n') + '\n';
const near = (actual: number | null, expected: number, tolerance: number) => {
  expect(actual).not.toBeNull(); expect(Math.abs(actual! - expected)).toBeLessThan(tolerance);
};
function noisy(): AdsorptionInput {
  const input = createAdsorptionTemplate();
  [[251, 133, 61], [240, 72, 19], [269, 29, 6]].forEach((counts, i) => { input.runs[i].csv = csv(counts); });
  return input;
}
function widelySpaced(large = true): AdsorptionInput {
  const input = createAdsorptionTemplate();
  input.runs.forEach(run => { run.csv = csv(large ? [256, 128, 0] : [2, 1, 0], [0, 1e-6, 1e6]); });
  return input;
}
async function rehash(record: AnalysisRecord): Promise<AnalysisRecord> {
  return createAnalysisRecord({ method: record.method, inputs: record.inputs.map(({ sha256: _hash, ...input }) => input),
    parameters: record.parameters, seed: record.seed, references: record.references, fields: record.fields });
}

describe('controlled free-phage adsorption', () => {
  it('recovers two rates from independent integer halving traces and host-free controls', () => {
    const fit = fitAdsorption(createAdsorptionTemplate());
    expect(fit.status).toBe('estimated'); expect(fit.identifiability.rank).toBe(2);
    near(fit.backgroundLossPerMin, Math.LN2 / 10, 2e-12); near(fit.adsorptionRateMlPerCellMin, Math.LN2 / 1e9, 2e-20);
    expect(fit.deviance!).toBeLessThan(1e-15); expect(fit.totalPlaques).toBe(1076); expect(fit.observations).toBe(9);
    for (const row of fit.fitted) near(row.expectedCount, row.count, 1e-8);
    for (const run of fit.runs) near(run.referencePFUPerMl, 2_560_000, 1e-5);
    expect(fit.identifiability.projectedGradientMax!).toBeLessThan(1e-7);
    expect(fit.search.evaluations).toBeLessThan(ADSORPTION_LIMITS.evaluations);
  });

  it('matches independent 60-digit full-likelihood support roots', () => {
    // Python mpmath at 60 digits: direct physical rates d and a=k*1e8,
    // C_j=sum(n)/sum(e*exp(-(d+a*B_j)*t)); differentiate the full Poisson
    // deviance and jointly solve its two scores with findroot. At each fixed
    // parameter solve the nuisance score again, then solve D-D_best=3.841458820694124.
    // This oracle does not use the production normalized solver or its arithmetic.
    const fit = fitAdsorption(createAdsorptionTemplate());
    near(fit.support.backgroundLoss.lower, .0571470057406042, 1e-10);
    near(fit.support.backgroundLoss.upper, .08178054782686166, 1e-10);
    near(fit.support.adsorptionRate.lower, 5.500428008920659e-10, 1e-18);
    near(fit.support.adsorptionRate.upper, 8.423406303971112e-10, 1e-18);
    expect(fit.support.backgroundLoss.lowerStatus).toBe('crossed'); expect(fit.support.adsorptionRate.upperStatus).toBe('crossed');
  });

  it('matches independently optimized noisy counts and nuisance-profiled intervals', () => {
    const fit = fitAdsorption(noisy());
    near(fit.backgroundLossPerMin, .06698418442146806, 2e-11);
    near(fit.adsorptionRateMlPerCellMin, 6.597839835636182e-10, 2e-19);
    near(fit.deviance, 3.328080279877539, 1e-10);
    near(fit.support.backgroundLoss.lower, .05488430030932059, 1e-10);
    near(fit.support.backgroundLoss.upper, .07937038268752633, 1e-10);
    near(fit.support.adsorptionRate.lower, 5.222737924864439e-10, 1e-18);
    near(fit.support.adsorptionRate.upper, 8.027426258480519e-10, 1e-18);
  });

  it('uses Newton-step convergence when distant zero-count samples make absolute scores tiny', () => {
    // The far tail contributes exp(-6.9e11); the analytical two-time optimum is
    // d=ln(2)/1e-6, k=0. The former absolute-score rule returned d=549755.8
    // and a spurious k=.000687 despite deviance2.264. A small score was only
    // a coordinate effect. Independent mpmath60 direct conditional-binomial
    // profiles with both physical nonnegative boundaries give the roots below.
    const fit = fitAdsorption(widelySpaced());
    near(fit.backgroundLossPerMin, Math.LN2 / 1e-6, 2e-6);
    expect(fit.adsorptionRateMlPerCellMin!).toBeLessThan(1e-12); expect(fit.deviance!).toBeLessThan(1e-15);
    near(fit.support.backgroundLoss.lower, 501165.32238059616, 2e-5);
    near(fit.support.backgroundLoss.upper, 816518.6056158211, 2e-5);
    near(fit.support.adsorptionRate.upper, .0015010666592885756, 1e-12);
    expect(fit.support.adsorptionRate.lower).toBe(0);
  });

  it('reports unresolved support at the numerical ceiling instead of extending its declared range', () => {
    const fit = fitAdsorption(widelySpaced(false));
    expect(fit.status).toBe('numerical-limit'); near(fit.backgroundLossPerMin, Math.LN2 / 1e-6, 2e-6);
    for (const support of [fit.support.backgroundLoss, fit.support.adsorptionRate]) {
      expect(support.upper).toBeNull(); expect(support.upperStatus).toBe('numerical-limit');
    }
    for (const point of fit.profile) {
      const scale = fit.search.timeScaleMin * (point.parameter === 'backgroundLossPerMin' ? 1 : fit.search.hostDensityScale);
      expect(point.value * scale).toBeLessThanOrEqual(fit.search.maxScaledRate * (1 + 1e-14));
    }
  });

  it('preserves a genuine published v1 identity and gives explicit corrected refits a v2 identity', async () => {
    const original = await Bun.file(new URL('./fixtures/controlled-adsorption-v1.json', import.meta.url)).text();
    const saved = JSON.parse(original) as AnalysisRecord;
    expect(saved.resultId).toBe('bc27a39a395bff5be9cae7c883059edd07ca443bbdaf37e524cdc9d71cc3f265');
    expect(saved.method.version).toBe('1');
    expect(serializeAnalysisRecord(await replayAdsorptionRecord(original))).toBe(serializeAnalysisRecord(saved));
    const updated = await createAdsorptionRecord(saved.inputs[0].data as string);
    expect(updated.method.version).toBe('2'); expect(updated.inputs).toEqual(saved.inputs); expect(updated.resultId).not.toBe(saved.resultId);
    const legacy = fitAdsorption(widelySpaced(), '1');
    expect(legacy.backgroundLossPerMin).toBe(549755.813888); expect(legacy.deviance!).toBeGreaterThan(2);
    expect(() => adsorptionMethod('3')).toThrow('Unsupported');
  });

  it('profiles a distinct initial concentration for each run and uses reference sampling times', () => {
    const input = createAdsorptionTemplate();
    input.runs[1].csv = csv([512, 128, 32], [3, 13, 23]);
    input.runs[2].csv = csv([768, 96, 12], [7, 17, 27]);
    const fit = fitAdsorption(input);
    near(fit.backgroundLossPerMin, Math.LN2 / 10, 1e-11); near(fit.adsorptionRateMlPerCellMin, Math.LN2 / 1e9, 1e-19);
    near(fit.runs[1].referencePFUPerMl, 5_120_000, 1e-4); near(fit.runs[2].referencePFUPerMl, 7_680_000, 1e-4);
    expect(fit.runs.map(run => run.referenceTimeMin)).toEqual([0, 3, 7]);
  });

  it('models different plate exposures without fitting corrected PFU/mL as equal-weight counts', () => {
    const input = createAdsorptionTemplate();
    input.runs[0].csv = header + '0,256,.001,.1\n10,256,.002,.1\n20,256,.004,.1\n';
    const fit = fitAdsorption(input);
    near(fit.backgroundLossPerMin, Math.LN2 / 10, 1e-11); near(fit.adsorptionRateMlPerCellMin, Math.LN2 / 1e9, 1e-19);
    expect(fit.deviance!).toBeLessThan(1e-14);
    input.runs[0].csv = csv([256, 256, 256]);
    const changed = fitAdsorption(input);
    expect(changed.backgroundLossPerMin!).toBeLessThan(.04);
  });

  it('does not turn all-zero or single-time control data into an identified joint fit', () => {
    const input = createAdsorptionTemplate();
    input.runs[0].csv = csv([0, 0, 0]);
    let fit = fitAdsorption(input);
    expect(fit.status).toBe('unidentifiable'); expect(fit.backgroundLossPerMin).toBeNull(); expect(fit.adsorptionRateMlPerCellMin).toBeNull();
    expect(fit.support.adsorptionRate.upper).toBeNull(); expect(fit.fitted.every(row => row.expectedCount === null)).toBe(true);
    input.runs[0].csv = csv([5, 9, 7], [10, 10, 10]); fit = fitAdsorption(input); expect(fit.status).toBe('unidentifiable');
    input.runs.forEach(run => { run.csv = csv([0, 0, 0]); }); fit = fitAdsorption(input);
    expect(fit.identifiability.rank).toBe(0); expect(fit.totalPlaques).toBe(0); expect(fit.deviance).toBeNull();
  });

  it('does not let an uninformative zero-count run set the optimizer scale', () => {
    const input = createAdsorptionTemplate(), original = fitAdsorption(input);
    input.runs.push({ id: 'empty-preparation', hostCellsPerMl: 1e12, csv: csv([0, 0, 0], [0, 100_000, 1_000_000]) });
    const fit = fitAdsorption(input);
    expect(fit.status).toBe('estimated'); expect(fit.backgroundLossPerMin).toBe(original.backgroundLossPerMin);
    expect(fit.adsorptionRateMlPerCellMin).toBe(original.adsorptionRateMlPerCellMin);
    expect(fit.runs.find(run => run.id === 'empty-preparation')?.referencePFUPerMl).toBe(0);
  });

  it('keeps physical estimates and full records finite at the declared small time/density limits', async () => {
    const input = createAdsorptionTemplate();
    input.runs.forEach((run, i) => { run.hostCellsPerMl = i * 1e-12;
      run.csv = csv(i === 0 ? [256, 128, 64] : i === 1 ? [256, 64, 16] : [256, 32, 4], [0, 1e-9, 2e-9]); });
    input.runs.push({ id: 'empty-extreme', hostCellsPerMl: 1e12, csv: csv([0, 0, 0], [0, 100_000, 1_000_000]) });
    const fit = fitAdsorption(input);
    expect(fit.status).toBe('estimated');
    expect(Math.abs(fit.backgroundLossPerMin! / (Math.LN2 / 1e-9) - 1)).toBeLessThan(1e-9);
    expect(Math.abs(fit.adsorptionRateMlPerCellMin! / (Math.LN2 / 1e-21) - 1)).toBeLessThan(1e-9);
    const record = await createAdsorptionRecord(JSON.stringify(input));
    expect(serializeAnalysisRecord(await replayAdsorptionRecord(serializeAnalysisRecord(record)))).toBe(serializeAnalysisRecord(record));
    input.runs[1].hostCellsPerMl = Number.MIN_VALUE;
    expect(() => parseAdsorptionInput(JSON.stringify(input))).toThrow('at least');
  });

  it('withholds finite rates for an earliest-positive-only adsorption profile', () => {
    const input = createAdsorptionTemplate(); input.runs[1].csv = csv([256, 0, 0]); input.runs[2].csv = csv([256, 0, 0]);
    const fit = fitAdsorption(input);
    expect(fit.status).toBe('unbounded-rate'); expect(fit.adsorptionRateMlPerCellMin).toBeNull();
    expect(fit.backgroundLossPerMin).toBeNull(); expect(fit.deviance).toBeNull();
    expect(fit.reason).toContain('No finite joint rate');
  });

  it('reports a nonnegative boundary for increasing free-phage counts', () => {
    const input = createAdsorptionTemplate(); input.runs.forEach(run => { run.csv = csv([50, 100, 200]); });
    const fit = fitAdsorption(input);
    expect(fit.status).toBe('boundary'); expect(fit.backgroundLossPerMin).toBe(0); expect(fit.adsorptionRateMlPerCellMin).toBe(0);
    expect(fit.support.backgroundLoss.lowerStatus).toBe('zero-boundary'); expect(fit.support.adsorptionRate.lower).toBe(0);
    expect(fit.support.backgroundLoss.upper!).toBeGreaterThan(0);
  });

  it('is invariant to run and plate order while retaining the exact source in evidence', async () => {
    const input = noisy(), before = fitAdsorption(input), reordered = structuredClone(input);
    reordered.runs.reverse(); reordered.runs.forEach(run => { run.csv = header + run.csv.trim().split('\n').slice(1).reverse().join('\n') + '\n'; });
    expect(fitAdsorption(reordered)).toEqual(before);
    const a = await createAdsorptionRecord(JSON.stringify(input)), b = await createAdsorptionRecord(JSON.stringify(reordered));
    expect(a.resultId).not.toBe(b.resultId); expect(a.fields.fit.value).toEqual(b.fields.fit.value);
  });

  it('strictly validates controls, endpoints, units, declarations and bounded input', () => {
    for (const change of [
      (input: AdsorptionInput) => { input.runs[0].hostCellsPerMl = 1e8; },
      (input: AdsorptionInput) => { input.runs[1].id = input.runs[0].id; },
      (input: AdsorptionInput) => { input.runs[1].csv = header + '0,5.5,.001,.1\n'; },
      (input: AdsorptionInput) => { input.runs[1].csv = header + '0,5,1000,.1\n'; },
      (input: AdsorptionInput) => { input.runs[1].csv = header + '0,TNTC,.001,.1\n'; },
      (input: AdsorptionInput) => { input.runs[1].hostCellsPerMl = 1e-30; },
      (input: AdsorptionInput) => { input.runs[1].csv = csv([5, 4, 3], [0, 1e-30, 1]); },
      (input: AdsorptionInput) => { (input as unknown as { preReplicationDeclared: boolean }).preReplicationDeclared = false; },
      (input: AdsorptionInput) => { input.conditions.densityMethod = ''; },
    ]) { const input = createAdsorptionTemplate(); change(input); expect(() => parseAdsorptionInput(JSON.stringify(input))).toThrow(); }
    expect(() => parseAdsorptionInput(' ' .repeat(ADSORPTION_LIMITS.bytes + 1))).toThrow();
    expect(() => parseAdsorptionInput(JSON.stringify({ ...createAdsorptionTemplate(), ignored: true }))).toThrow();
    expect(parseAdsorptionCSV('\uFEFF' + header.replaceAll(',', '\t') + '0\t5\t.001\t.1\n')[0].count).toBe(5);
  });

  it('retains complete evidence, round-trips exactly and rejects rehashed numeric/semantic forgeries', async () => {
    const input = noisy(), source = '\uFEFF' + JSON.stringify(input, null, 2) + '\r\n', record = await createAdsorptionRecord(source);
    expect(record.inputs[0].data).toBe(source); expect(record.fields.fit.kind).toBe('demo');
    expect(record.fields.measurements.value).toEqual(analysisJson(adsorptionMeasurements(input)));
    const serialized = serializeAnalysisRecord(record);
    expect(serializeAnalysisRecord(await replayAdsorptionRecord(serialized))).toBe(serialized);
    const tsv = exportAdsorptionTsv(record); expect(tsv).toContain('host_cells_per_mL'); expect(tsv).toContain('nuisance_rate'); expect(tsv).toContain('support=');
    for (const mutate of [
      (copy: AnalysisRecord) => { (copy.fields.fit.value as { adsorptionRateMlPerCellMin: number }).adsorptionRateMlPerCellMin *= 2; },
      (copy: AnalysisRecord) => { copy.fields.fit.label = 'Guaranteed therapeutic adsorption'; },
      (copy: AnalysisRecord) => { copy.fields.fit.limitations = ['Unsupported replacement']; },
      (copy: AnalysisRecord) => { copy.references[0].description = 'Unrelated source'; },
      (copy: AnalysisRecord) => { copy.method.version = '999'; },
    ]) {
      const copy = structuredClone(record); mutate(copy);
      await expect(replayAdsorptionRecord(serializeAnalysisRecord(await rehash(copy)))).rejects.toThrow();
    }
    input.provenance.kind = 'user-supplied'; const supplied = await createAdsorptionRecord(JSON.stringify(input));
    expect(supplied.fields.fit.kind).toBe('fitted-estimate'); expect(supplied.fields.measurements.kind).toBe('observation');
  });
});

const node = Bun.which('node');
(node ? it : it.skip)('V8 and JavaScriptCore reproduce complete adsorption evidence and replay both directions', async () => {
  const cases = [createAdsorptionTemplate(), noisy(), createAdsorptionTemplate(), createAdsorptionTemplate(), widelySpaced(), widelySpaced(false)];
  cases[2].runs.forEach(run => { run.csv = csv([50, 100, 200]); }); cases[3].runs[0].csv = csv([0, 0, 0]);
  const sources = cases.map(input => '\uFEFF' + JSON.stringify(input, null, 2) + '\r\n');
  const records = await Promise.all(sources.map(source => createAdsorptionRecord(source)));
  const folder = await mkdtemp(join(tmpdir(), 'phage-adsorption-portability-'));
  const entry = join(folder, 'entry.ts'), output = join(folder, 'oracle.mjs');
  await Bun.write(entry, `import {createAdsorptionRecord,replayAdsorptionRecord} from ${JSON.stringify(new URL('./adsorption-assay.ts', import.meta.url).pathname)};
import {serializeAnalysisRecord} from ${JSON.stringify(new URL('../analysis-result.ts', import.meta.url).pathname)};
const chunks=[]; for await(const chunk of process.stdin) chunks.push(chunk); const input=JSON.parse(Buffer.concat(chunks).toString());await replayAdsorptionRecord(input.legacy);
const results=[]; for(let i=0;i<input.sources.length;i++){await replayAdsorptionRecord(input.saved[i]);results.push(serializeAnalysisRecord(await createAdsorptionRecord(input.sources[i])));}process.stdout.write(JSON.stringify(results));`);
  const built = await Bun.build({ entrypoints: [entry], target: 'node', format: 'esm' });
  expect(built.success).toBe(true);
  await Bun.write(output, built.outputs[0]);
  const child = Bun.spawn([node!, output], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
  const legacy = await Bun.file(new URL('./fixtures/controlled-adsorption-v1.json', import.meta.url)).text();
  child.stdin.write(JSON.stringify({ sources, saved: records.map(serializeAnalysisRecord), legacy })); child.stdin.end();
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect(stderr).toBe(''); expect(code).toBe(0);
  const fresh = JSON.parse(stdout) as string[];
  expect(fresh).toEqual(records.map(serializeAnalysisRecord));
  for (const content of fresh) expect(serializeAnalysisRecord(await replayAdsorptionRecord(content))).toBe(content);
}, 60_000);
