import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { analysisJson, createAnalysisRecord, serializeAnalysisRecord } from '../analysis-result';
import { DEFAULT_GROWTH_CONDITIONS, GROWTH_LIMITS, JOINT_GROWTH_LIMITS, createGrowthRecord, fitGrowthDataset,
  growthInputObservations, growthResiduals, parseGrowthInput, replayGrowthRecord, resolveGrowthOptions,
  validateGrowthExperimentSet, validateGrowthInput, type GrowthExperimentSet, type GrowthFitOptions } from './growth-inference';
import { GROWTH_PROFILE_CUTOFF, profileGrowthDataset, replayGrowthProfile } from './growth-profile';

// Independent closed form: no susceptible hosts or decay, a supplied freshly
// infected cohort, and m sequential exponential stages. Release fraction is
// 1-exp(-m*t/L)*sum_{j=0}^{m-1}(m*t/L)^j/j!; PFU=b*I0*release.
// These controls do not call the production simulator to generate observations.
function release(time: number, latent: number, stages: number): number {
  const x = stages * time / latent;
  let term = 1, total = 1;
  for (let j = 1; j < stages; j++) { term *= x / j; total += term; }
  return 1 - Math.exp(-x) * total;
}
const truth = { adsorptionRate: 1e-9, latentPeriod: 10, burstSize: 50 };
const source = { kind: 'demo' as const, description: 'Independent analytic release control; not experimental validation', reference: null };
function dataset(): GrowthExperimentSet {
  return validateGrowthExperimentSet({ format: 'phage-explorer-growth', version: 2, name: 'Independent joint release control', source,
    sharedParameters: { assumption: 'Same synthetic infection parameters; independent known-SD observations in separately initialized cultures.', reference: null },
    errorModel: 'independent-observations', experiments: [1000, 2000].map((initialInfected, index) => ({
      id: `culture-${index + 1}`, name: `Independent culture ${index + 1}`, source,
      conditions: { ...DEFAULT_GROWTH_CONDITIONS, initialBacteria: 0, initialPhage: 0, initialInfected, stages: 1 },
      observations: [10, 20, 30].map(timeMin => ({ timeMin, type: 'PFU',
        value: truth.burstSize * initialInfected * release(timeMin, truth.latentPeriod, 1), sigma: .1 })),
    })) });
}
function options(): GrowthFitOptions {
  return resolveGrowthOptions({ initial: { ...truth, burstSize: 30 }, freeParameters: ['burstSize'], starts: 1, seed: 19 });
}
const near = (a: number, b: number, tolerance: number) => assert.ok(Math.abs(a - b) <= tolerance, `${a} vs ${b}, tolerance ${tolerance}`);
function weightedControl(data: GrowthExperimentSet): { burst: number; information: number; objective: number } {
  const values = data.experiments.flatMap(experiment => experiment.observations.map(row => ({
    value: Math.log10(row.value / (experiment.conditions.initialInfected! * release(row.timeMin, truth.latentPeriod, experiment.conditions.stages))),
    weight: 1 / row.sigma ** 2,
  })));
  const information = values.reduce((sum, row) => sum + row.weight, 0);
  const mean = values.reduce((sum, row) => sum + row.weight * row.value, 0) / information;
  return { burst: 10 ** mean, information, objective: values.reduce((sum, row) => sum + row.weight * (row.value - mean) ** 2, 0) };
}

describe('joint measured growth input', () => {
  it('keeps separately supplied conditions, sources and short experiments instead of pooling clocks', () => {
    const data = dataset();
    data.experiments[0].observations.reverse();
    const validated = validateGrowthInput(data);
    assert.equal(validated.version, 2);
    assert.deepEqual(parseGrowthInput(JSON.stringify(data), 'ignored', DEFAULT_GROWTH_CONDITIONS), validated);
    assert.equal(growthInputObservations(validated).length, 6);
    assert.equal(data.experiments[0].observations[0].timeMin, 30, 'validation must not mutate the input');
    assert.notEqual(data.experiments[0].conditions.initialInfected, data.experiments[1].conditions.initialInfected);
    assert.equal(data.experiments[0].observations.length, 3, 'single experiments in a joint design need not each have six rows');
  });
  it('requires explicit sharing and independence, and rejects unsupported parameters or condition inference', () => {
    const mutations = [
      (data: Record<string, unknown>) => { delete data.sharedParameters; },
      (data: Record<string, unknown>) => { data.sharedParameters = { assumption: '', reference: null }; },
      (data: Record<string, unknown>) => { data.errorModel = 'correlated-replicates'; },
      (data: Record<string, unknown>) => { data.randomEffects = true; },
    ];
    for (const mutate of mutations) {
      const data = structuredClone(dataset()) as unknown as Record<string, unknown>; mutate(data);
      assert.throws(() => validateGrowthInput(data));
    }
    const data = dataset();
    Object.assign(data.experiments[0].conditions, { moi: .5 });
    assert.throws(() => validateGrowthInput(data), /Conditions/);
  });
  it('requires unique explicit experiment identifiers and homogeneous real/demo evidence', () => {
    for (const id of ['culture-2', '../culture', 'x'.repeat(65), '']) {
      const data = dataset(); data.experiments[0].id = id;
      assert.throws(() => validateGrowthInput(data));
    }
    const data = dataset(); data.experiments[0].source.kind = 'local';
    assert.throws(() => validateGrowthInput(data), /provenance/);
    data.source.kind = 'local'; data.experiments[1].source.kind = 'local';
    assert.equal(validateGrowthInput(data).source.kind, 'local');
  });
  it('bounds experiment count, combined rows, observations, bytes and the shared compute budget', () => {
    const one = dataset(); one.experiments.pop(); assert.throws(() => validateGrowthInput(one), /2–12/);
    const many = dataset(); many.experiments = Array.from({ length: JOINT_GROWTH_LIMITS.experiments + 1 }, (_, i) => ({ ...many.experiments[0], id: `e${i}` }));
    assert.throws(() => validateGrowthInput(many), /2–12/);
    const rows = dataset(); rows.experiments.forEach(experiment => { experiment.observations = Array.from({ length: 130 }, (_, i) => ({ ...experiment.observations[i % 3] })); });
    assert.throws(() => validateGrowthInput(rows), /in total/);
    const empty = dataset(); empty.experiments[1].observations = []; assert.throws(() => validateGrowthInput(empty), /1–256/);
    const invalid = dataset(); invalid.experiments[1].observations[0].sigma = 0; assert.throws(() => validateGrowthInput(invalid), /SD/);
    assert.throws(() => parseGrowthInput(' '.repeat(GROWTH_LIMITS.bytes + 1), 'huge', DEFAULT_GROWTH_CONDITIONS), /2 MiB/);
    assert.throws(() => fitGrowthDataset(dataset(), options(), () => {}, { steps: GROWTH_LIMITS.fitSteps }), /budget/);
  });
});

describe('shared mechanistic fit across independent experiments', () => {
  it('recovers the analytic joint MLE, stacked known-SD information and per-experiment paths', () => {
    const data = dataset(), before = structuredClone(data), result = fitGrowthDataset(data, options());
    near(result.parameters.burstSize, 50, .0001);
    assert.equal(result.converged, true); assert.equal(result.degreesOfFreedom, 5); assert.equal(result.sensitivityRank, 1);
    assert.ok(result.objective < 1e-9); assert.deepEqual(result.trajectory, []);
    assert.equal(result.experimentResults?.length, 2);
    assert.equal(result.residuals.length, 6);
    assert.deepEqual(result.residuals.map(row => row.experimentId), ['culture-1', 'culture-1', 'culture-1', 'culture-2', 'culture-2', 'culture-2']);
    for (const experiment of result.experimentResults!) {
      assert.equal(experiment.trajectory.length, 161);
      assert.equal(experiment.trajectory[0].infected, experiment.conditions.initialInfected);
      assert.equal(experiment.fitAdequacy, 'acceptable');
      for (const row of experiment.residuals) near(row.predicted, 50 * experiment.conditions.initialInfected! * release(row.timeMin, 10, 1), .02);
    }
    near(result.experimentResults!.reduce((sum, experiment) => sum + experiment.objective, 0), result.objective, 1e-14);
    const radius = 1.959963984540054 * .1 / Math.sqrt(6), interval = result.estimates.burstSize.interval95!;
    near(interval[0], 50 * 10 ** -radius, .0001); near(interval[1], 50 * 10 ** radius, .0001);
    assert.equal(result.estimates.latentPeriod.status, 'fixed');
    assert.deepEqual(data, before);
  });
  it('weights every supplied SD and observation count rather than averaging experiment estimates', () => {
    const data = dataset();
    data.experiments[0].observations = [5, 10, 20, 30].map((timeMin, i) => ({ timeMin, type: 'PFU',
      value: 50 * 1000 * release(timeMin, 10, 1) * 10 ** ([.05, -.1, .12, -.02][i]), sigma: .1 }));
    data.experiments[1].conditions.stages = 3;
    data.experiments[1].observations = [4, 8, 16, 35, 60].map((timeMin, i) => ({ timeMin, type: 'PFU',
      value: 50 * 2000 * release(timeMin, 10, 3) * 10 ** ([-.1, .2, .3, -.2, .1][i]), sigma: .2 }));
    const expected = weightedControl(data), result = fitGrowthDataset(data, options());
    near(result.parameters.burstSize, expected.burst, .0002); near(result.objective, expected.objective, .00002);
    near(result.estimates.burstSize.interval95![0], expected.burst * 10 ** (-1.959963984540054 / Math.sqrt(expected.information)), .0002);
    assert.equal(result.degreesOfFreedom, 8);
  });
  it('adds independent information without manufacturing identification of absent adsorption dynamics', () => {
    const data = dataset(), fitted = fitGrowthDataset(data, resolveGrowthOptions({ ...options(), freeParameters: ['adsorptionRate', 'burstSize'] }));
    assert.equal(fitted.sensitivityRank, 1); assert.equal(fitted.sensitivityCondition, null);
    assert.equal(fitted.estimates.adsorptionRate.interval95, null); assert.equal(fitted.estimates.burstSize.interval95, null);
    assert.match(fitted.estimates.adsorptionRate.reason, /rank deficient/);
  });
  it('recovers shared latency and burst with different fixed infection-stage distributions', () => {
    const data = dataset();
    data.experiments.forEach((experiment, index) => {
      experiment.conditions.stages = index === 0 ? 1 : 4;
      experiment.observations = [3, 6, 10, 16, 25, 40].map(timeMin => ({ timeMin, type: 'PFU',
        value: 50 * experiment.conditions.initialInfected! * release(timeMin, 10, experiment.conditions.stages), sigma: .03 }));
    });
    const result = fitGrowthDataset(data, resolveGrowthOptions({ ...options(), initial: { ...truth, latentPeriod: 15, burstSize: 35 }, freeParameters: ['latentPeriod', 'burstSize'], starts: 2 }));
    assert.equal(result.converged, true); assert.equal(result.sensitivityRank, 2);
    near(result.parameters.latentPeriod, 10, .0001); near(result.parameters.burstSize, 50, .0003);
    assert.ok(result.estimates.latentPeriod.interval95); assert.ok(result.estimates.burstSize.interval95);
  });
  it('adds exact Gaussian and censoring probabilities without imputing concentrations', () => {
    const data = dataset();
    data.experiments[1].observations = data.experiments[1].observations.map((row, index) => ({ ...row,
      value: row.value * 10 ** (.1 * [0, 1, -1][index]), censoring: 'left' }));
    const residuals = growthResiduals(data, truth, 1e-8);
    // Phi(0), Phi(1), Phi(-1), independent standard-normal values.
    const expected = [.5, .8413447460685429, .15865525393145707];
    expected.forEach((probability, i) => near(residuals[i + 3] ** 2, -2 * Math.log(probability), .000001));
    const result = fitGrowthDataset(data, options());
    assert.equal(result.censoring?.censoredObservations, 3);
    assert.equal(result.estimates.burstSize.interval95, null);
    assert.equal(result.experimentResults![1].fitAdequacy, 'no-quantified-observations');
    assert.equal(result.experimentResults![1].quantifiedResidualRms, null);
    assert.ok(result.residuals.slice(3).every(row => row.standardizedResidual === null && row.likelihoodDeviance! >= 0));
    near(result.objective, result.experimentResults!.reduce((sum, experiment) => sum + experiment.objective, 0), 1e-10);
  });
  it('exposes a small incompatible experiment even when pooled residual checks appear acceptable', async () => {
    const data = dataset();
    data.experiments[0].observations = Array.from({ length: 30 }, () => data.experiments[0].observations).flat();
    data.experiments[1].observations.forEach(row => { row.value *= 10 ** .3; });
    const { result, profile } = await profileGrowthDataset(data, options(), 'burstSize');
    assert.ok(result.objective / result.degreesOfFreedom < 4);
    assert.equal(result.experimentResults![1].fitAdequacy, 'poor');
    assert.ok(result.experimentResults![1].quantifiedResidualRms! > 2);
    assert.equal(result.estimates.burstSize.interval95, null);
    assert.equal(profile.lower.status, 'crossed'); assert.equal(profile.upper.status, 'crossed');
    assert.equal(profile.interval95, null); assert.ok(profile.warnings.some(warning => warning.includes('small incompatible experiment')));
  });
});

describe('joint growth likelihood profiles and replay', () => {
  it('matches exact individual likelihood-ratio crossings for the summed known-SD likelihood', async () => {
    const result = await profileGrowthDataset(dataset(), options(), 'burstSize');
    const radius = Math.sqrt(GROWTH_PROFILE_CUTOFF) * .1 / Math.sqrt(6);
    assert.equal(result.record.method.id, 'joint-mechanistic-growth-fit');
    assert.equal(result.profileRecord.method.id, 'joint-mechanistic-growth-profile');
    assert.equal(result.profileRecord.method.version, '1');
    assert.ok(result.profile.interval95);
    near(result.profile.interval95[0], 50 * 10 ** -radius, .005);
    near(result.profile.interval95[1], 50 * 10 ** radius, .005);
    for (const point of result.profile.points) {
      near(point.objective!, 6 * (Math.log10(point.value / 50) / .1) ** 2, .00001);
      near(point.delta!, point.objective! - result.result.objective, 1e-12);
    }
  });
  it('reoptimizes shared nuisance parameters across every experiment using an independent analytic oracle', async () => {
    const data = dataset();
    data.experiments[1].conditions.stages = 3;
    data.experiments[1].observations.forEach(row => { row.value = 50 * 2000 * release(row.timeMin, 10, 3); });
    const config = resolveGrowthOptions({ ...options(), initial: truth, freeParameters: ['latentPeriod', 'burstSize'] });
    const { profile } = await profileGrowthDataset(data, config, 'burstSize');
    const candidate = profile.points.find(point => point.converged && point.value > 55)!;
    assert.ok(candidate, 'a genuine nuisance-refitted candidate is required');
    // Independent scalar golden-section minimization of the closed-form
    // physical model, not the production ODE/least-squares/profile machinery.
    const analytic = (logLatency: number) => data.experiments.reduce((sum, experiment) => sum + experiment.observations.reduce((subtotal, row) => {
      const predicted = candidate.value * experiment.conditions.initialInfected! * release(row.timeMin, Math.exp(logLatency), experiment.conditions.stages);
      return subtotal + ((Math.log10(predicted) - Math.log10(row.value)) / row.sigma) ** 2;
    }, 0), 0);
    let a = Math.log(1), b = Math.log(180);
    for (let i = 0; i < 100; i++) {
      const x = a + (b - a) * .3819660112501051, y = a + (b - a) * .6180339887498949;
      if (analytic(x) < analytic(y)) b = y; else a = x;
    }
    near(candidate.objective!, analytic((a + b) / 2), .00001);
    near(candidate.parameters!.latentPeriod, Math.exp((a + b) / 2), .001);
    assert.ok(candidate.objective! < candidate.conditionalObjective!);
  });
  it('retains only descriptive support for all-censored, parameter-insensitive experiments', async () => {
    const data = dataset();
    data.experiments.forEach(experiment => {
      delete experiment.conditions.initialInfected;
      experiment.observations = experiment.observations.map(row => ({ ...row, value: 100, censoring: 'left' }));
    });
    const { result, profile } = await profileGrowthDataset(data, options(), 'burstSize');
    assert.equal(result.sensitivityRank, 0); assert.equal(result.censoring?.quantifiedSensitivityRank, 0);
    assert.equal(profile.interval95, null); assert.equal(profile.lower.status, 'range-limit'); assert.equal(profile.upper.status, 'range-limit');
    assert.ok(profile.points.every(point => point.delta === 0));
  });
  it('binds complete inputs, sources, conditions, fit outputs and profile outputs to canonical fresh replay', async () => {
    const original = await profileGrowthDataset(dataset(), options(), 'burstSize');
    const fit = await replayGrowthRecord(serializeAnalysisRecord(original.record));
    const profile = await replayGrowthProfile(serializeAnalysisRecord(original.profileRecord));
    assert.deepEqual(fit.result, original.result); assert.equal(profile.profileRecord.resultId, original.profileRecord.resultId);
    assert.equal(fit.dataset.version, 2);
    for (const record of [original.record, original.profileRecord]) {
      const replay = record.method.id === 'joint-mechanistic-growth-fit' ? replayGrowthRecord : replayGrowthProfile;
      await assert.rejects(replay(JSON.stringify({ ...record, confidence: .999 })), /Fresh growth/);
      const changed = structuredClone(record);
      changed.method.id = record.method.id.replace('joint-', '');
      const signed = await createAnalysisRecord({ ...changed, inputs: changed.inputs.map(({ sha256: _sha, ...input }) => input) });
      await assert.rejects(replay(serializeAnalysisRecord(signed)), /contract/);
    }
    const changedResult = structuredClone(original.result); changedResult.experimentResults![1].objective += 1;
    const fabricated = await createGrowthRecord(original.dataset, original.options, changedResult);
    await assert.rejects(replayGrowthRecord(serializeAnalysisRecord(fabricated)), /Fresh growth fit/);
    const profileField = original.profileRecord.fields.profile;
    assert(profileField.kind !== 'unavailable');
    const changedProfile = await createAnalysisRecord({ ...original.profileRecord,
      inputs: original.profileRecord.inputs.map(({ sha256: _sha, ...input }) => input), fields: { profile: {
        ...profileField, value: analysisJson({ ...original.profile, interval95: [1, 999] }) } } });
    await assert.rejects(replayGrowthProfile(serializeAnalysisRecord(changedProfile)), /Fresh growth profile/);
    const changedInput = dataset(); changedInput.experiments[1].conditions.initialInfected = 4000;
    const changed = await createGrowthRecord(changedInput, original.options, original.result);
    assert.notEqual(changed.cacheKey, original.record.cacheKey);
    await assert.rejects(replayGrowthRecord(serializeAnalysisRecord(changed)), /Fresh growth fit/);
  });
  it('preserves supplied local evidence instead of relabeling it as synthetic', async () => {
    const data = dataset(); data.source.kind = 'local'; data.experiments.forEach(experiment => { experiment.source.kind = 'local'; });
    data.source.reference = 'laboratory-notebook:measurements-2026';
    const record = await createGrowthRecord(data, options(), fitGrowthDataset(data, options()));
    assert.equal(record.fields.fit.kind, 'fitted-estimate'); assert.equal(record.inputs[0].source, 'local');
    assert.equal((await replayGrowthRecord(serializeAnalysisRecord(record))).record.resultId, record.resultId);
  });
});
