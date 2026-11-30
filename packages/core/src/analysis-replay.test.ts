import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from './analysis-result';
import { replayAnalysisRecord } from './analysis-replay';
import { createAlignedPhylogenyExperiment } from './analysis/aligned-phylogeny';
import { createRootedAncestralExperiment, rootAlignedPhylogenyExperiment, type RootedPhylogenyResult } from './analysis/phylogeny-rooting';
import { createRootedDatingExperiment, createRootedTemporalExperiment, type RootedTemporalMetadata } from './analysis/phylogeny-temporal';
import { analyzeTemporalSignal, createTemporalRecord, type TemporalDataset, type TemporalRegression } from './analysis/temporal-signal';
import { createDatedTreeRecord, fitDatedTree, type DatedTreeResult, type DatingOptions } from './analysis/strict-clock';
import { createAncestralRecord, reconstructAncestors, type AncestralDataset, type AncestralResult } from './analysis/ancestral-reconstruction';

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
