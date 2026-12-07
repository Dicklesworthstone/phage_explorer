import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from './analysis-result';
import { replayAnalysisRecord } from './analysis-replay';
import { createAlignedPhylogenyExperiment } from './analysis/aligned-phylogeny';
import { createRootedAncestralExperiment, rootAlignedPhylogenyExperiment, type RootedPhylogenyResult } from './analysis/phylogeny-rooting';
import { createRootedDatingExperiment, createRootedTemporalExperiment, type RootedTemporalMetadata } from './analysis/phylogeny-temporal';
import { analyzeTemporalSignal, createTemporalRecord, type TemporalDataset, type TemporalRegression } from './analysis/temporal-signal';
import { createDatedTreeRecord, fitDatedTree, type DatedTreeResult, type DatingOptions } from './analysis/strict-clock';
import { createAncestralRecord, reconstructAncestors, type AncestralDataset, type AncestralResult } from './analysis/ancestral-reconstruction';
import { createRegionComparisonExperiment, type RegionComparisonResult } from '../../comparison/src/region-comparison-experiment';
import { createSkylineExperiment, type SkylineResult } from './analysis/coalescent-skyline';
import { DEFAULT_GROWTH_CONDITIONS, resolveGrowthOptions, type GrowthDataset, type GrowthFitResult } from './analysis/growth-inference';
import { profileGrowthDataset, type GrowthProfileResult } from './analysis/growth-profile';
import type { BindingFit } from './analysis/equilibrium-binding';

// These imports stay relative to production modules. No comparison barrel,
// external package or existing test file is needed to exercise this boundary.
const close = (actual: number, expected: number, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, String(actual) + ' differs from ' + String(expected));

function datedFixture(): TemporalDataset {
  // Independently prescribed chronology: r=.01, R=1990, X=1998, Y=2001.
  // Every branch is r * elapsed years; tip dates are 2000, 2002, 2004, 2006.
  return { format: 'phage-explorer-temporal-signal', version: 1, name: 'Analytical chronology',
    source: { kind: 'demo', description: 'Hand-derived synthetic reference', reference: null, license: 'CC0' },
    tree: { newick: '((A:.02,B:.04)X:.08,(C:.03,D:.05)Y:.11)R;', units: 'substitutions/site',
      inferredWithoutDates: true, method: 'Analytical fixture', rooting: 'Fixed synthetic root',
      alignmentProvenance: 'Synthetic branch lengths, not a measured alignment' },
    samples: ['A', 'B', 'C', 'D'].map((id, i) => ({ id, accession: null, collectionDate: 2000 + 2 * i,
      dateSource: 'Exact synthetic year', permutationGroup: null })) };
}

function ancestralFixture(): AncestralDataset {
  // exp(-4t/3)=1/3: diagonal transitions are 1/2, all others 1/6.
  // For observations A,C, root weights are 3,3,1,1 and likelihood is 1/18.
  const length = .75 * Math.log(3);
  return { format: 'phage-explorer-ancestral', version: 1, name: 'Two-tip analytical likelihood',
    source: { kind: 'demo', description: 'Synthetic finite-state reference', reference: 'Exact two-tip enumeration', license: 'CC0' },
    tree: { newick: '(a:' + length + ',b:' + length + ')Root;', units: 'substitutions/site',
      method: 'Prescribed synthetic tree', rooting: 'Known fixture root' },
    alignment: { fasta: '>a\nA\n>b\nC\n', homologous: true, method: 'Explicit single homologous column',
      reference: 'Synthetic observations, not biological data' } };
}

// Disjoint private changes give an independent four-taxon NJ construction.
// The corrected pair distances are known from the literal mutation counts;
// these closed-form limbs do not call the production tree or dating solver.
const jc = (changes: number) => -.75 * Math.log(1 - 4 * changes / 300);
const limbA = (jc(5) + (jc(3) + jc(4) - jc(6) - jc(7)) / 2) / 2;
const limbB = (jc(5) + (jc(3) + jc(6) - jc(4) - jc(7)) / 2) / 2;
const limbC = jc(5) - limbB;
const internal = (jc(3) + jc(6) - jc(5)) / 2 - limbB;
const paths = [limbA / 4, limbA * .75 + internal + limbB,
  limbA * .75 + internal + limbC, limbA * .75 + jc(5) - limbA];
const expectedRate = .005, expectedRootDate = 2000;
const dates = paths.map(path => expectedRootDate + path / expectedRate);
const alignment = '\uFEFF' + ['A', 'B', 'C', 'D'].map((id, i) =>
  '>' + id + ' synthetic private changes\r\n' + 'A'.repeat(i * 5) + 'G'.repeat(i + 1)
  + 'A'.repeat(99 - i * 6) + '\r\n').join('');
const sampleTable = '\uFEFFsampleId,collectionDate,dateSource,accession,permutationGroup\r\n'
  + [3, 1, 0, 2].map(i => 'ABCD'[i] + ',' + dates[i] + ',analytical fixture,synthetic-' + i
    + ',' + (i < 2 ? 'one' : 'two') + '\r\n').join('');

async function linkedFixture(excludedSamples: string[] = [], clock: Partial<DatingOptions> = {}) {
  const unrooted = await createAlignedPhylogenyExperiment({ name: 'Synthetic clock quartet', kind: 'demo',
    reference: 'Independent private-change construction; not biological evidence', fasta: alignment },
  { distance: 'jc69', bootstrap: 0, seed: 0 });
  const rooted = await rootAlignedPhylogenyExperiment(serializeAnalysisRecord(unrooted.record), {
    outgroup: ['A'], fractionFromOutgroup: .25, evidence: 'Fixed synthetic placement independent of fixture dates',
    dateIndependent: true });
  const metadata: RootedTemporalMetadata = { name: 'Analytical dates', kind: 'demo',
    description: 'Independent root-to-tip path lengths divided by 0.005 substitutions/site/year',
    reference: null, license: 'CC0 synthetic fixture', sampleTable, dateIndependent: true };
  const temporal = await createRootedTemporalExperiment(serializeAnalysisRecord(rooted.record), metadata,
    { permutations: 24, seed: 0, excludedSamples });
  const dating = await createRootedDatingExperiment(serializeAnalysisRecord(temporal.record), clock);
  const ancestral = await createRootedAncestralExperiment(serializeAnalysisRecord(rooted.record), 'CC0 synthetic fixture',
    { startColumn: 1, endColumn: 4, minPosterior: .5 });
  return { unrooted, rooted, temporal, dating, ancestral };
}

async function directFixtures() {
  const dated = datedFixture(), ancestral = ancestralFixture();
  return {
    temporal: await createTemporalRecord(dated, analyzeTemporalSignal(dated, { permutations: 24, seed: 0 })),
    dating: await createDatedTreeRecord(dated, fitDatedTree(dated)),
    jc69: await createAncestralRecord(ancestral, reconstructAncestors(ancestral)),
    // HKY85 with uniform frequencies and kappa=1 has the same independent
    // JC69 oracle, while exercising the separately recorded reversible method.
    reversible: await createAncestralRecord(ancestral, reconstructAncestors(ancestral, {
      substitution: { model: 'HKY85', frequencies: [.25, .25, .25, .25], kappa: 1,
        siteRates: [{ rate: 1, weight: 1 }], source: 'Explicit JC69-equivalent HKY85 fixture' },
    })),
  };
}

async function rehash(record: AnalysisRecord): Promise<AnalysisRecord> {
  return createAnalysisRecord({ method: record.method, inputs: record.inputs.map(({ sha256: _sha, ...input }) => input),
    parameters: record.parameters, seed: record.seed, references: record.references, fields: record.fields });
}
async function verify(record: AnalysisRecord): Promise<AnalysisRecord> {
  const replay = await replayAnalysisRecord(serializeAnalysisRecord(record));
  assert.deepEqual(replay.record, record);
  assert.deepEqual(replay.formats, ['json']);
  assert.equal(replay.exportText, serializeAnalysisRecord(record));
  return replay.record;
}

describe('complete region, skyline and mechanistic growth replay', () => {
  it('reimports both complete sources and preserves reverse-strand edit coordinates in JSON and TSV', async () => {
    const left = { name: 'left.fa', text: '\uFEFF>LEFT private source\r\nCCCTTACGTAAA\r\n' };
    const right = { name: 'right.fa', text: '>RIGHT\nGGGTTAGCGTTT\n' };
    const original = await createRegionComparisonExperiment(left, right, {
      regionA: { start: 3, end: 9, strand: '-' }, regionB: { start: 3, end: 10, strand: '-' },
    });
    const submitted = '\uFEFF\n' + serializeAnalysisRecord(original.record) + '\r\n';
    const replay = await replayAnalysisRecord(submitted, 'tsv');
    assert.deepEqual(replay.record, original.record);
    assert.deepEqual(replay.record.inputs.map(input => input.data), [left, right]);
    assert.deepEqual(replay.formats, ['json', 'tsv']);
    assert.equal(replay.inputSha256, createHash('sha256').update(submitted).digest('hex'));
    const result = replay.record.fields.comparison.value as unknown as RegionComparisonResult;
    // Reverse-complemented selected intervals are ACGTAA and ACGCTAA: one
    // insertion at source-A interbase 6, spanning source-B positions [6,7).
    assert.equal(result.alignedA, 'ACG-TAA'); assert.equal(result.alignedB, 'ACGCTAA');
    assert.equal(result.stats.distance, 1);
    assert.deepEqual(result.runs.map(run => [run.sourceStartA, run.sourceEndA, run.sourceStartB, run.sourceEndB]),
      [[6, 9, 7, 10], [6, 6, 6, 7], [3, 6, 3, 6]]);
    assert.ok(replay.exportText!.includes('insertion\t3\t3\t3\t4\t6\t6\t-\t6\t7\t-\t1\n'));
    assert.ok(replay.exportText!.includes(original.record.resultId));
    const forged = structuredClone(original.record);
    (forged.fields.comparison.value as unknown as RegionComparisonResult).runs[1].sourceStartA = 5;
    const content = serializeAnalysisRecord(await rehash(forged));
    await parseAnalysisRecord(content);
    await assert.rejects(replayAnalysisRecord(content), /Recomputed region/);
  });

  it('replays skyline chronology before exporting conditional lineage exposure and retains its exact parent', async () => {
    const data = datedFixture();
    const parent = await createDatedTreeRecord(data, fitDatedTree(data));
    const original = await createSkylineExperiment(serializeAnalysisRecord(parent));
    const replay = await replayAnalysisRecord(serializeAnalysisRecord(original.record), 'tsv');
    assert.deepEqual(replay.record, original.record);
    assert.deepEqual(replay.formats, ['json', 'tsv']);
    assert.deepEqual(replay.record.inputs[0].data, analysisJson(parent));
    const result = replay.record.fields.skyline.value as unknown as SkylineResult;
    // Serial quartet chronology gives lineage-pair exposures 5, 7 and 8
    // years, each with one coalescence; the fitted quantity is Ne*g, not Ne.
    assert.deepEqual(result.groups.map(group => group.populationScaleYears), [5, 7, 8]);
    assert.equal(result.units, 'years'); assert.equal(result.scale, 'Ne-times-generation-time');
    assert.equal(result.uncertainty, 'not-estimated'); assert.equal(result.coalescentModelValidated, false);
    const rows = replay.exportText!.trim().split('\n').map(row => row.split('\t'));
    assert.equal(rows.length, 4);
    assert.equal(rows[0][7], 'Ne_times_generation_time_years');
    assert.deepEqual(rows.slice(1).map(row => Number(row[7])), [5, 7, 8]);
    assert.ok(rows.slice(1).every(row => row[10] === parent.resultId && row[11] === original.record.resultId));
    const forged = structuredClone(original.record);
    (forged.fields.skyline.value as unknown as SkylineResult).groups[0].populationScaleYears = 500;
    const content = serializeAnalysisRecord(await rehash(forged));
    await parseAnalysisRecord(content);
    await assert.rejects(replayAnalysisRecord(content), /Recomputed dated-tree skyline/);
  });

  for (const initialCohort of [false, true]) for (const censored of [false, true]) {
    it(`recomputes ${initialCohort ? 'infected-cohort' : 'uninfected'} growth and its ${censored ? 'censored' : 'quantified'} likelihood profile as distinct complete records`, async () => {
      const dataset: GrowthDataset = {
        format: 'phage-explorer-growth', version: 1, name: 'Independent analytical growth control',
        source: { kind: 'demo', description: 'Closed-form stage-one cohort control; not experimental observations', reference: null },
        conditions: { ...DEFAULT_GROWTH_CONDITIONS, initialBacteria: 0, initialPhage: 1000,
          ...(initialCohort ? { initialInfected: 100 } : {}), stages: 1 },
        // With no susceptible cells, I(t)=100 exp(-t/20) and P(t)=1000+
        // 3500(1-exp(-t/20)). Without a cohort, P(t)=1000 independently
        // of every infection parameter, so an identifiable fit is impossible.
        observations: [0, 5, 10, 20, 40, 80].map(timeMin => ({ timeMin, type: 'PFU',
          value: censored && timeMin === 0 ? 1001 : 1000 + (initialCohort ? 3500 * (1 - Math.exp(-timeMin / 20)) : 0),
          sigma: .03, ...(censored && timeMin === 0 ? { censoring: 'left' as const } : {}) })),
      };
      const fit = await profileGrowthDataset(dataset, resolveGrowthOptions({
        initial: { adsorptionRate: 2e-9, latentPeriod: 20, burstSize: 30 },
        freeParameters: ['burstSize'], starts: 1, seed: 0,
      }), 'burstSize');
      const version = String(1 + Number(censored) + 2 * Number(initialCohort));
      assert.equal(fit.record.method.version, version); assert.equal(fit.profileRecord.method.version, version);
      const replayedFit = await verify(fit.record);
      const replayedProfile = await verify(fit.profileRecord);
      assert.notEqual(replayedFit.resultId, replayedProfile.resultId);
      assert.equal(replayedProfile.method.id, 'mechanistic-growth-profile');
      assert.equal(replayedProfile.parameters.baselineResultId, replayedFit.resultId);
      assert.deepEqual(replayedFit.inputs[0].data, dataset);
      const result = replayedFit.fields.fit.value as unknown as GrowthFitResult;
      const profile = replayedProfile.fields.profile.value as unknown as GrowthProfileResult;
      assert.equal(profile.baselineResultId, replayedFit.resultId);
      if (initialCohort) {
        close(result.parameters.burstSize, 35, 1e-4);
        assert.equal(result.sensitivityRank, 1);
        assert.ok(profile.interval95 && profile.interval95[0] < 35 && profile.interval95[1] > 35);
      } else {
        assert.equal(result.sensitivityRank, 0);
        assert.equal(result.estimates.burstSize.interval95, null);
        assert.equal(profile.interval95, null);
        assert.equal(profile.lower.status, 'range-limit'); assert.equal(profile.upper.status, 'range-limit');
      }
      if (censored) {
        assert.equal(result.censoring!.censoredObservations, 1);
        assert.equal(result.estimates.burstSize.interval95, null);
        assert.equal(result.residuals[0].standardizedResidual, null);
      }
      const changedFit = structuredClone(replayedFit);
      (changedFit.fields.fit.value as unknown as GrowthFitResult).parameters.burstSize += 1;
      const forgedFit = serializeAnalysisRecord(await rehash(changedFit));
      await parseAnalysisRecord(forgedFit);
      await assert.rejects(replayAnalysisRecord(forgedFit), /Fresh growth fit differs/);
      const changedProfile = structuredClone(replayedProfile);
      (changedProfile.fields.profile.value as unknown as GrowthProfileResult).baselineObjective += 1;
      const forgedProfile = serializeAnalysisRecord(await rehash(changedProfile));
      await parseAnalysisRecord(forgedProfile);
      await assert.rejects(replayAnalysisRecord(forgedProfile), /Fresh growth profile differs/);
      await assert.rejects(replayAnalysisRecord(serializeAnalysisRecord(fit.profileRecord), 'tsv'), /TSV export is not defined/);
    }, 30000);
  }
});

describe('standalone phylogenetic experiment replay', () => {
  it('recomputes the complete captured alignment, root, dates, clock and ancestral handoff', async () => {
    const chain = await linkedFixture();
    const rooted = await verify(chain.rooted.record);
    const temporal = await verify(chain.temporal.record);
    const dating = await verify(chain.dating.datingRecord);
    const ancestral = await verify(chain.ancestral.record);

    const root = rooted.fields.rooting.value as unknown as RootedPhylogenyResult;
    assert.equal(root.sourceResultId, chain.unrooted.record.resultId);
    assert.equal(root.distancePreservation.pairs, 6);
    close(root.distancePreservation.maxAbsoluteDifference, 0, 1e-12);
    assert.deepEqual(root.rooting.outgroup, ['A']);
    assert.equal((rooted.inputs[0].data as { fasta: string }).fasta, alignment);
    assert.equal((temporal.inputs[2].data as unknown as RootedTemporalMetadata).sampleTable, sampleTable);
    const regression = temporal.fields.regression.value as unknown as TemporalRegression;
    close(regression.slope, expectedRate, 1e-12);
    close(regression.xIntercept!, expectedRootDate, 1e-7);
    close(regression.r2, 1, 1e-12);

    // .record on the linked dating API is the parent temporal diagnostic.
    // The generic result must remain the requested clock record.
    assert.equal(dating.method.id, 'rooted-nj-strict-clock-dating');
    assert.equal(dating.resultId, chain.dating.datingRecord.resultId);
    assert.notEqual(dating.resultId, chain.temporal.record.resultId);
    assert.deepEqual(dating.inputs[1].data, analysisJson(chain.temporal.record));
    const clock = dating.fields.dating.value as unknown as DatedTreeResult;
    assert.equal(clock.status, 'fitted');
    close(clock.rate, expectedRate, 1e-12);
    close(clock.rootDate!, expectedRootDate, 1e-7);
    assert.equal(clock.certificate.converged, true);
    assert.equal(clock.clockValidated, false);
    assert.equal(clock.uncertainty, 'not-estimated');
    assert.equal(clock.nodes.filter(node => node.isTip).length, 4);
    for (const tip of clock.nodes.filter(node => node.isTip)) close(tip.date, dates['ABCD'.indexOf(tip.label!)], 1e-7);

    const reconstructed = ancestral.fields.reconstruction.value as unknown as AncestralResult;
    assert.equal(reconstructed.alignmentColumns, 100);
    assert.equal(reconstructed.analyzedColumns, 4);
    assert.deepEqual(reconstructed.sites.map(site => site.column), [1, 2, 3, 4]);
    assert.deepEqual(ancestral.fields.lineage.value, {
      rootedResultId: rooted.resultId, unrootedResultId: chain.unrooted.record.resultId,
    });
    assert.deepEqual(ancestral.inputs[1].data, analysisJson(rooted));
  });

  it('preserves direct fixed-root diagnostics with independent path sums and the exact permutation tail', async () => {
    const record = (await directFixtures()).temporal, replayed = await verify(record);
    const regression = replayed.fields.regression.value as unknown as TemporalRegression;
    close(regression.slope, .01, 1e-12);
    close(regression.xIntercept!, 1990);
    close(regression.r2, 1, 1e-12);
    assert.deepEqual(replayed.fields.randomization.value,
      { mode: 'exact', draws: 24, extreme: 1, tailFraction: 1 / 24, groups: 1 });
    const text = '\uFEFF\n' + serializeAnalysisRecord(record) + '\n';
    const inspected = await replayAnalysisRecord(text, 'none');
    assert.equal(inspected.exportText, null);
    assert.deepEqual(inspected.record, record);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    assert.equal(inspected.inputSha256,
      Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join(''));
  });

  it('returns direct clock dating with the independently prescribed internal chronology', async () => {
    const record = (await directFixtures()).dating, replayed = await verify(record);
    assert.equal(replayed.method.id, 'fixed-root-strict-clock-dating');
    const clock = replayed.fields.dating.value as unknown as DatedTreeResult;
    assert.equal(clock.status, 'fitted');
    close(clock.rate, .01, 1e-12);
    close(clock.rootDate!, 1990);
    const expected: Record<string, number> = { R: 1990, X: 1998, Y: 2001, A: 2000, B: 2002, C: 2004, D: 2006 };
    assert.equal(clock.nodes.length, 7);
    for (const node of clock.nodes) close(node.date, expected[node.label!]);
    assert.ok(clock.sumSquaredResiduals < 1e-24);
  });

  it('retains legacy JC69 and reversible ancestral contracts against a closed-form posterior', async () => {
    const records = await directFixtures();
    assert.equal(records.jc69.method.id, 'ancestral-jc69');
    assert.equal(records.reversible.method.id, 'ancestral-reversible-dna');
    for (const record of [records.jc69, records.reversible]) {
      const replayed = await verify(record);
      const reconstruction = replayed.fields.reconstruction.value as unknown as AncestralResult;
      assert.equal(reconstruction.analyzedColumns, 1);
      close(reconstruction.logLikelihood!, Math.log(1 / 18), 1e-12);
      const root = reconstruction.patterns[0].nodes![0];
      [3 / 8, 3 / 8, 1 / 8, 1 / 8].forEach((expected, index) => close(root[index], expected, 1e-12));
    }
    assert.equal((records.reversible.parameters.substitution as { model: string }).model, 'HKY85');
    assert.equal(records.jc69.parameters.substitution, undefined);
  });

  it('keeps unavailable diagnostics and boundary clock results unavailable through both routes', async () => {
    const sameDate = datedFixture();
    sameDate.samples.forEach(sample => { sample.collectionDate = 2000; });
    const diagnostic = await createTemporalRecord(sameDate, analyzeTemporalSignal(sameDate, { permutations: 24, seed: 0 }));
    const direct = await verify(diagnostic);
    assert.equal(direct.fields.regression.kind, 'unavailable');
    assert.equal(direct.fields.regression.value, null);
    assert.equal(direct.fields.randomization.kind, 'unavailable');

    const linked = await linkedFixture(['A'], { maximumRate: expectedRate / 2 });
    const temporal = await verify(linked.temporal.record);
    assert.equal(temporal.fields.regression.kind, 'unavailable');
    assert.equal(temporal.fields.regression.coverage.available, 3);
    const fixture = datedFixture();
    const standalone = await createDatedTreeRecord(fixture, fitDatedTree(fixture, { maximumRate: .005 }));
    for (const record of [standalone, linked.dating.datingRecord]) {
      const clock = (await verify(record)).fields.dating.value as unknown as DatedTreeResult;
      assert.equal(clock.status, 'rate-boundary');
      assert.equal(clock.rootDate, null);
      assert.deepEqual(clock.nodes, []);
      assert.equal(clock.clockValidated, false);
      assert.equal(clock.certificate.converged, true);
    }
  });

  it('rejects hash-valid fabricated outputs for all eight newly supported method IDs', async () => {
    const chain = await linkedFixture(), direct = await directFixtures();
    const records = [chain.rooted.record, chain.temporal.record, chain.dating.datingRecord, chain.ancestral.record,
      direct.temporal, direct.dating, direct.jc69, direct.reversible];
    assert.equal(new Set(records.map(record => record.method.id)).size, 8);
    for (const record of records) {
      const changed = structuredClone(record);
      // Every record's result-bearing field is replaced by a finite, structurally
      // valid false output, then ALL enclosing record checksums are regenerated.
      const field = changed.fields.rooting ?? changed.fields.dating ?? changed.fields.reconstruction ?? changed.fields.regression;
      assert.notEqual(field.kind, 'unavailable');
      field.value = { fabricated: true };
      const content = serializeAnalysisRecord(await rehash(changed));
      await parseAnalysisRecord(content);
      await assert.rejects(replayAnalysisRecord(content), /differs|different/);
    }
  });

  it('recomputes the nested temporal parent even when both parent and clock checksums are regenerated', async () => {
    const chain = await linkedFixture();
    const changed = structuredClone(chain.dating.datingRecord);
    const parent = changed.inputs[1].data as unknown as AnalysisRecord;
    (parent.fields.regression.value as { slope: number }).slope = 12;
    changed.inputs[1].data = analysisJson(await rehash(parent));
    const content = serializeAnalysisRecord(await rehash(changed));
    await parseAnalysisRecord(content);
    await assert.rejects(replayAnalysisRecord(content), /temporal experiment differs/);
    const lineage = structuredClone(chain.dating.datingRecord);
    (lineage.fields.lineage.value as { temporalResultId: string }).temporalResultId = '0'.repeat(64);
    await assert.rejects(replayAnalysisRecord(serializeAnalysisRecord(await rehash(lineage))), /dating experiment differs/);
  });

  it('does not certify additional unbound fields beside valid linked evidence', async () => {
    const chain = await linkedFixture();
    for (const record of [chain.rooted.record, chain.temporal.record, chain.dating.datingRecord, chain.ancestral.record]) {
      const content = JSON.stringify({ ...record, unsupportedClaim: 'This root and clock are experimentally validated' });
      await parseAnalysisRecord(content); // Integrity accepts this extra property.
      await assert.rejects(replayAnalysisRecord(content), /complete record differs/);
    }
  });

  it('rejects unsupported method versions and projections without returning incomplete exports', async () => {
    const chain = await linkedFixture(), direct = await directFixtures();
    for (const record of [chain.rooted.record, chain.temporal.record, chain.dating.datingRecord, chain.ancestral.record,
      direct.temporal, direct.dating, direct.jc69, direct.reversible]) {
      const content = serializeAnalysisRecord(record);
      await assert.rejects(replayAnalysisRecord(content, 'tsv'), /TSV export is not defined/);
      await assert.rejects(replayAnalysisRecord(content, 'fasta'), /FASTA output is defined only/);
      const changed = structuredClone(record);
      changed.method.version = 'unsupported-version';
      await assert.rejects(replayAnalysisRecord(serializeAnalysisRecord(await rehash(changed))), /method\/version is incompatible/);
    }
  });
});

describe('standalone plaque-count host-range replay', () => {
  const input = () => ({
    format: 'phage-explorer-plaque-eop-input' as const, version: 1 as const,
    title: 'Complete matched plate panel',
    provenance: { kind: 'synthetic' as const, source: 'Literal count and exposure controls', reference: null, license: 'CC0' },
    csv: [
      'plate_id,phage_id,batch_id,condition,host_id,plaque_count,dilution_fraction,volume_ml',
      'control,p,prep,condition,reference,40,0.000001,0.1',
      ...Array.from({ length: 65 }, (_, i) => 'plate-' + i + ',p,prep,condition,test-' + i + ',' + i + ',0.000001,0.1'),
    ].join('\n') + '\n',
    comparisons: Array.from({ length: 65 }, (_, i) => ({
      phageId: 'p', batchId: 'prep', condition: 'condition', hostId: 'test-' + i, referenceHostId: 'reference',
    })),
    options: { confidenceLevel: .95 },
  });

  it('recomputes every comparison and retains original submitted bytes through shared export', async () => {
    const { createPlaqueEopExperiment } = await import('./analysis/host-range-evidence');
    const produced = await createPlaqueEopExperiment(input());
    const saved = serializeAnalysisRecord(produced.record);
    const submitted = '\uFEFF \n' + saved + '\n ';
    const replay = await replayAnalysisRecord(submitted, 'json');
    assert.deepEqual(replay.record, produced.record);
    assert.equal(replay.record.method.id, 'plaque-count-eop');
    assert.equal(replay.record.method.version, '1');
    assert.equal(replay.exportText, saved);
    assert.equal(replay.inputSha256, createHash('sha256').update(submitted, 'utf8').digest('hex'));
    assert.deepEqual(replay.formats, ['json', 'tsv']);
    assert.ok(replay.exportText!.includes('test-64'));
    const table = (await replayAnalysisRecord(saved, 'tsv')).exportText!;
    const rows = table.split('\n').filter(line => line && !line.startsWith('#'));
    assert.equal(rows.length, 66, 'All 65 comparisons, including rows after a UI preview, must be exported.');
    assert.ok(rows[0].includes('phage_id'));
    assert.ok(rows.some(row => row.split('\t').includes('test-64')));
    await assert.rejects(replayAnalysisRecord(saved, 'fasta'), /FASTA/);
  }, 30000);

  it('rejects rehashed count, provenance and confidence substitutions at the shared boundary', async () => {
    const { createPlaqueEopExperiment } = await import('./analysis/host-range-evidence');
    const produced = await createPlaqueEopExperiment(input());
    const mutations: Array<(record: AnalysisRecord) => void> = [
      record => {
        const source = record.inputs[0].data as unknown as { csv: string };
        source.csv = source.csv.replace('test-0,0,0.000001,0.1', 'test-0,20,0.000001,0.1');
      },
      record => { record.inputs[0].description = 'Unsupported source description'; },
      record => { record.parameters = { ...record.parameters, confidenceLevel: .9 }; },
    ];
    for (const mutate of mutations) {
      const changed = structuredClone(produced.record); mutate(changed);
      const forged = await rehash(changed);
      await assert.rejects(replayAnalysisRecord(serializeAnalysisRecord(forged)));
    }
  }, 30000);
});

describe('standalone annotated-genome, host and environmental replay', () => {
  interface Fixture {
    record: AnalysisRecord;
    table?: string;
    check: (record: AnalysisRecord) => void;
    alter: (record: AnalysisRecord) => void;
  }
  const genbank = (sequence = 'ATGAAATAA', code = 11, genes = 1) => ({ name: 'exact-private-source.gb',
    text: '\uFEFF' + ['LOCUS       PRIVATE ' + sequence.length + ' bp DNA linear', 'VERSION     PRIVATE.1',
      'FEATURES             Location/Qualifiers', ...Array.from({ length: genes }, (_, index) => [
        '     CDS             1..' + sequence.length, '                     /locus_tag="cds-' + (index + 1) + '"',
        '                     /transl_table=' + code, '                     /EC_number="1.1.1.1"',
      ].join('\r\n')), 'ORIGIN', '        1 ' + sequence.toLowerCase(), '//', ''].join('\r\n') });

  async function makeFixtures(): Promise<Record<string, Fixture>> {
    const fixtures: Record<string, Fixture> = {};
    const { createGenomeCdsExperiment, exportGenomeCdsTable } = await import('./genome-cds-export');
    const cds = await createGenomeCdsExperiment(genbank('ATGAAATAA', 11, 65));
    fixtures['annotated CDS exports'] = { record: cds.record, table: exportGenomeCdsTable(cds),
      check: record => {
        const value = record.fields.cds.value as unknown as typeof cds.result;
        assert.equal(value.rows.length, 65);
        assert(value.rows.every(row => row.cds === 'ATGAAATAA' && row.protein === 'MK*'));
        assert.equal(value.rows.at(-1)!.locusTag, 'cds-65');
        assert.deepEqual(record.inputs[0].data, genbank('ATGAAATAA', 11, 65));
      }, alter: record => { (record.fields.cds.value as unknown as typeof cds.result).rows[0].protein = 'MP*'; } };

    const { createCdsConsequenceExperiment, exportCdsConsequenceTable } = await import('./analysis/cds-consequences');
    for (const [code, reference, query, protein, effect, version] of [
      [11, 'ATGAAATAA', 'ATGGAATAA', 'ME*', 'amino-acid-change', '1'],
      [15, 'ATGTAGTAA', 'ATGCAATAA', 'MQ*', 'synonymous', '2'],
    ] as const) {
      const experiment = await createCdsConsequenceExperiment({ name: 'Literal coding substitution', source: 'local',
        sequences: [{ id: 'reference', description: 'Exact annotated reference', sequence: reference },
          { id: 'query', description: 'Hand-constructed codon change', sequence: query }] },
      genbank(reference, code), { referenceId: 'reference', terminalGaps: 'missing' });
      fixtures['coding consequences v' + version] = { record: experiment.record, table: exportCdsConsequenceTable(experiment),
        check: record => {
          assert.equal(record.method.version, version);
          const consequences = record.fields.consequences.value as unknown as typeof experiment.consequences;
          assert.equal(consequences[0].queryProtein, protein);
          assert.deepEqual(consequences[0].effects, [effect]);
        }, alter: record => { (record.fields.consequences.value as unknown as typeof experiment.consequences)[0].queryProtein = 'MP*'; } };
    }

    const { validateHostModelInput, analyzeHostMetabolism, createHostFluxRecord } = await import('./analysis/host-metabolism');
    // Conservation requires UP = R = BIO. R <= 2 fixes the optimum at 2;
    // deleting either required subunit makes it zero; raising R to 5 gives 5.
    const model = validateHostModelInput({ format: 'phage-explorer-host-model', version: 1,
      source: { kind: 'demo', name: 'Hand-derived single route', version: '1', organism: 'Synthetic', strain: 'None',
        accession: 'synthetic-route', reference: 'UP = R = BIO', license: 'CC0', fluxUnits: 'arbitrary', objectiveUnits: 'arbitrary' },
      medium: { name: 'Ten units', reference: 'Explicit uptake cap', bounds: [] },
      cobra: { id: 'single-route', genes: [{ id: 'a' }, { id: 'b' }],
        metabolites: [{ id: 'S', compartment: 'c' }, { id: 'P', compartment: 'c' }], reactions: [
          { id: 'UP', metabolites: { S: 1 }, lower_bound: 0, upper_bound: 10 },
          { id: 'R', metabolites: { S: -1, P: 1 }, lower_bound: 0, upper_bound: 2,
            gene_reaction_rule: 'a and b', annotation: { 'ec-code': ['1.1.1.1'] } },
          { id: 'BIO', metabolites: { P: -1 }, lower_bound: 0, upper_bound: 100, objective_coefficient: 1 },
        ] } });
    for (const parsimonious of [false, true]) {
      const result = analyzeHostMetabolism(model, { parsimonious });
      const version = parsimonious ? '2' : '1';
      fixtures['host flux v' + version] = { record: await createHostFluxRecord(model, result),
        check: record => {
          assert.equal(record.method.version, version);
          const baseline = record.fields.baseline.value as unknown as typeof result.baseline;
          close(baseline.objective!, 2);
          if (parsimonious) close(baseline.parsimonious!.totalAbsoluteFlux!, 6, 1e-6);
          assert.equal(record.fields.baseline.kind, 'demo');
        }, alter: record => { (record.fields.baseline.value as unknown as typeof result.baseline).objective = 3; } };
    }

    const { analyzeHostGeneKnockouts, createHostGeneRecord, analyzeHostGeneInteractions,
      createHostGeneInteractionRecord, exportHostGeneInteractionsTsv } = await import('./analysis/host-gene-knockout');
    const knockout = analyzeHostGeneKnockouts(model, { genes: ['a'], reference: 'Synthetic deletion of one required subunit' });
    fixtures['host gene knockout'] = { record: await createHostGeneRecord(model, knockout),
      check: record => {
        const value = record.fields.experiment.value as unknown as typeof knockout;
        close(value.baseline.objective!, 2); close(value.runs[0].scenario.objective!, 0);
        assert.deepEqual(value.runs[0].disabled.map(row => row.reactionId), ['R']);
        close(value.runs[0].objectiveDelta!, -2);
      }, alter: record => { (record.fields.experiment.value as unknown as typeof knockout).runs[0].scenario.objective = 1; } };

    const interactions = analyzeHostGeneInteractions(model, { genes: ['a', 'b'], reference: 'Both required subunits of the explicit synthetic route', lossThreshold: .01 });
    const interactionRecord = await createHostGeneInteractionRecord(model, interactions);
    fixtures['host gene interactions'] = { record: interactionRecord, table: exportHostGeneInteractionsTsv(interactionRecord),
      check: record => {
        const value = record.fields.experiment.value as unknown as typeof interactions;
        close(value.scenarios[0].scenario.objective!, 2); close(value.pairs[0].relativeObjective!, 0);
        close(value.pairs[0].interaction!, 0); assert.equal(value.pairs[0].syntheticLoss, false);
        assert.equal(value.work.uniqueScenarios, 2);
      }, alter: record => { (record.fields.experiment.value as unknown as typeof interactions).pairs[0].interaction = -1; } };

    const { createPopulationDifferentiationExperiment, exportPopulationDifferentiationTsv } = await import('./analysis/population-differentiation');
    const population = await createPopulationDifferentiationExperiment({
      format: 'phage-explorer-population-differentiation', version: 1, name: 'Two explicit synthetic populations',
      source: { kind: 'demo', reference: 'Direct allele-pair counts', version: '1', license: 'CC0' },
      alignment: { fasta: '>a1\nAAA\n>a2\nCAA\n>b1\nACA\n>b2\nCCA\n', homologous: true,
        method: 'Literal shared synthetic columns', reference: 'Direct arithmetic' },
      sampling: { unit: 'haploid-genomes', description: 'Two separately named observations per population' },
      populations: [{ id: 'a', description: 'Synthetic group A', samples: ['a1', 'a2'] },
        { id: 'b', description: 'Synthetic group B', samples: ['b1', 'b2'] }],
    }, { windowColumns: 1 });
    fixtures['population differentiation'] = { record: population.record, table: exportPopulationDifferentiationTsv(population),
      check: record => {
        const value = record.fields.differentiation.value as unknown as typeof population.result;
        close(value.overall.fst.value!, 1 / 3); close(value.overall.dxy!, .5);
        assert.deepEqual(value.windows.map(window => window.fst.value), [-1, 1, null]);
      }, alter: record => { (record.fields.differentiation.value as unknown as typeof population.result).overall.fst.value = .99; } };

    const { createBindingRecord, createBindingTemplate, exportBindingTsv } = await import('./analysis/equilibrium-binding');
    const binding = await createBindingRecord(JSON.stringify(createBindingTemplate()));
    fixtures['measured equilibrium binding'] = { record: binding, table: exportBindingTsv(binding),
      check: record => {
        const value = record.fields.fit.value as unknown as BindingFit;
        assert.equal(value.status, 'estimated'); close(value.kdNm!, 5, 1e-7);
        close(value.bestWithinBounds.background, 3, 1e-8); close(value.bestWithinBounds.amplitude, 7, 1e-8);
        assert.equal(value.support.intervals[0].lowerStatus, 'crossed'); assert.equal(value.support.intervals[0].upperStatus, 'crossed');
      }, alter: record => { (record.fields.fit.value as unknown as BindingFit).kdNm = 50; } };

    const { validateHostAnnotationInput, mapHostAnnotations, analyzeHostAnnotationScenario,
      createHostAnnotationRecord } = await import('./analysis/host-annotation-mapping');
    const annotations = validateHostAnnotationInput({ format: 'phage-explorer-host-annotations', version: 1,
      source: { reference: 'Explicit synthetic EC annotation', license: 'CC0' }, genbank: genbank() });
    const mapping = await mapHostAnnotations(model, annotations);
    const annotated = await analyzeHostAnnotationScenario(model, annotations, { choices: [{
      mappingId: mapping.rows[0].id, reactionId: 'R', lowerBound: 0, upperBound: 5,
      assumption: 'Explicit hypothetical cap of five; the annotation supplies no kinetics.',
    }] });
    fixtures['annotation-linked host flux'] = { record: await createHostAnnotationRecord(model, annotations, annotated),
      check: record => {
        const value = record.fields.experiment.value as unknown as typeof annotated;
        close(value.flux.baseline.objective!, 2); close(value.flux.perturbed!.objective!, 5);
        close(value.flux.objectiveDelta!, 3); assert.equal(value.report.rows[0].status, 'candidate');
        assert.deepEqual(record.inputs[1].data, annotations);
      }, alter: record => { (record.fields.experiment.value as unknown as typeof annotated).flux.perturbed!.objective = 6; } };

    const { validateEnvironmentalDataset, analyzeEnvironmentalDataset, createEnvironmentalAnalysisRecord,
      environmentalEvidenceTsv } = await import('./analysis/environmental-evidence');
    const environment = validateEnvironmentalDataset({ format: 'phage-explorer-environmental', version: 1,
      name: 'Independent missingness control', query: { id: 'private-query', label: 'Synthetic query', accession: null },
      source: { kind: 'local', study: 'Hand-counted fixture, not empirical research', reference: null, version: '1', license: 'CC0' },
      measurement: { type: 'counts', method: 'Supplied synthetic counts', normalization: 'Equal sample volume' },
      samples: [['detected', 6], ['not-detected', 0], ['not-assayed', null]].map(([occurrence, abundance], index) => ({
        id: 'sample-' + index, accession: null, biome: 'freshwater', country: null, location: null,
        collectionDate: index === 0 ? '2024' : null, occurrence, abundance,
      })) });
    const observed = analyzeEnvironmentalDataset(environment);
    fixtures['environmental observations'] = { record: await createEnvironmentalAnalysisRecord(environment, observed),
      table: environmentalEvidenceTsv(environment, observed), check: record => {
        const value = record.fields.environment.value as unknown as typeof observed;
        assert.deepEqual(value.totals, { samples: 3, assayed: 2, detected: 1, notDetected: 1, notAssayed: 1, located: 0, dated: 1 });
        close(value.biomes[0].detectionFraction!, .5); close(value.biomes[0].meanAbundance!, 3);
        assert.equal(record.fields.environment.kind, 'observation');
      }, alter: record => { (record.fields.environment.value as unknown as typeof observed).totals.detected = 2; } };

    const { default: reference } = await import('../../../data/protein-references/lambda-lamb-v1.json');
    const { createDepositedHostInteractionRecord, exportDepositedHostInteractionTsv } = await import('./analysis/host-interaction-evidence');
    const deposited = await createDepositedHostInteractionRecord(reference);
    fixtures['deposited protein interaction'] = { record: deposited.record, table: exportDepositedHostInteractionTsv(deposited.record),
      check: record => {
        const value = record.fields.interaction.value as unknown as typeof deposited.evidence;
        assert.equal(value.evidence.experimentalHost, 'Shigella sonnei 3070');
        assert.equal(value.phageProtein.accession, 'P03749'); assert.equal(value.hostProtein.accession, 'Q3YUU9');
        assert.equal(record.fields.bindingAffinity.kind, 'unavailable');
        assert.equal(record.fields.bindingFreeEnergy.kind, 'unavailable');
      }, alter: record => { (record.fields.interaction.value as unknown as typeof deposited.evidence).evidence.experimentalHost = 'Substituted host'; } };

    const { createResistanceExperimentRecord, exportResistanceExperimentTsv } = await import('./analysis/resistance-evolution');
    const simulation = await createResistanceExperimentRecord({ cocktailSize: 1, initialBacteria: 1000, initialPhage: 1000,
      carryingCap: 10000, growthRate: 0, infectionRate: 0, mutationRate: 0, multiResRate: 0, phageDecay: 0, seed: 17 });
    fixtures['seeded resistance simulation'] = { record: simulation.record, table: exportResistanceExperimentTsv(simulation.record),
      check: record => {
        const value = record.fields.trajectory.value as unknown as typeof simulation.result;
        assert.equal(record.seed, 17); assert.equal(record.fields.trajectory.kind, 'simulation');
        assert.equal(value.durationHours, 48); assert.equal(value.steps, 4800);
        assert.deepEqual(value.final, { sensitive: 1000, partialResistant: [0], fullyResistant: 0, infectedByPhage: [0], phage: [1000] });
        assert(value.trajectory.every(row => row.sensitive === 1000 && row.totalPhage === 1000 && row.infected === 0));
      }, alter: record => { (record.fields.trajectory.value as unknown as typeof simulation.result).final.sensitive = 999; } };
    return fixtures;
  }

  let prepared: Promise<Record<string, Fixture>> | undefined;
  const fixtures = () => prepared ??= makeFixtures();
  for (const name of ['annotated CDS exports', 'coding consequences v1', 'coding consequences v2', 'host flux v1', 'host flux v2',
    'host gene knockout', 'host gene interactions', 'population differentiation', 'measured equilibrium binding',
    'annotation-linked host flux', 'environmental observations', 'deposited protein interaction', 'seeded resistance simulation']) {
    it('recomputes ' + name + ' and exports only its supported complete projections', async () => {
      const fixture = (await fixtures())[name], canonical = serializeAnalysisRecord(fixture.record);
      const submitted = '\uFEFF \r\n' + canonical + '\r\n ';
      const replay = await replayAnalysisRecord(submitted);
      assert.deepEqual(replay.record, fixture.record); fixture.check(replay.record);
      assert.equal(replay.exportText, canonical);
      assert.equal(replay.inputSha256, createHash('sha256').update(submitted, 'utf8').digest('hex'));
      assert.deepEqual(replay.formats, fixture.table === undefined ? ['json'] : ['json', 'tsv']);
      assert.equal((await replayAnalysisRecord(submitted, 'none')).exportText, null);
      if (fixture.table !== undefined) {
        assert.equal((await replayAnalysisRecord(submitted, 'tsv')).exportText, fixture.table);
        if (name === 'annotated CDS exports') assert.equal(fixture.table.split('\n').filter(row => row && !row.startsWith('#')).length, 66);
      } else await assert.rejects(replayAnalysisRecord(submitted, 'tsv'), /TSV export is not defined/);
      await assert.rejects(replayAnalysisRecord(submitted, 'fasta'), /FASTA output/);

      const changed = structuredClone(fixture.record); fixture.alter(changed);
      const forged = serializeAnalysisRecord(await rehash(changed));
      await parseAnalysisRecord(forged); // The altered output has valid hashes; replay must still recompute it.
      await assert.rejects(replayAnalysisRecord(forged));
      changed.method.version = 'unsupported-version';
      await assert.rejects(replayAnalysisRecord(serializeAnalysisRecord(await rehash(changed))));
      await assert.rejects(replayAnalysisRecord(JSON.stringify({ ...fixture.record, unverifiedClaim: 'Extra uncomputed result' })), /complete record|differ/);
    }, 30000);
  }
});
