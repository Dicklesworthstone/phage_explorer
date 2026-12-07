import { describe, it } from 'bun:test';
import { strict as assert } from 'node:assert';
import { createAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';
import { parseAlignedDNA } from './aligned-phylogeny';
import { analyzePopulationDifferentiation, createPopulationDifferentiationExperiment, replayPopulationDifferentiationExperiment,
  validatePopulationDifferentiationInput, resolvePopulationDifferentiationOptions, validatePopulationDifferentiationExperiment,
  exportPopulationDifferentiationTsv, exportPopulationDifferentiationSitesTsv, exportPopulationAssignmentsTsv,
  type PopulationDifferentiationInput, type PopulationDifferentiationInterval } from './population-differentiation';

function input(sequences: string[], sizeA = 2): PopulationDifferentiationInput {
  const names = sequences.map((_, i) => `S${i + 1}`);
  return { format: 'phage-explorer-population-differentiation', version: 1, name: 'Hand-enumerated two-population genomes',
    source: { kind: 'demo', reference: 'Synthetic count oracle; not biological observations', version: '1', license: 'CC0' },
    alignment: { fasta: sequences.map((sequence, i) => `>${names[i]}\n${sequence}\n`).join(''), homologous: true,
      method: 'Hand-constructed equal columns', reference: 'Exact synthetic column states' },
    sampling: { unit: 'haploid-genomes', description: 'Every row is a distinct sampled genome; repeated haplotypes remain samples.' },
    populations: [{ id: 'A', description: 'First explicit synthetic sample group', samples: names.slice(0, sizeA) },
      { id: 'B', description: 'Second explicit synthetic sample group', samples: names.slice(sizeA) }] };
}
const columns = (sites: string[], sizeA = 2): PopulationDifferentiationInput => input([...sites[0]].map((_, i) => sites.map(site => site[i]).join('')), sizeA);
function close(actual: number | null, expected: number, tolerance = 1e-12): void {
  assert.notEqual(actual, null); assert.ok(Math.abs(actual! - expected) < tolerance, `${actual} differs from ${expected}`);
}
function numeric(row: PopulationDifferentiationInterval) {
  return { ...row, withinDifferenceSums: [...row.withinDifferenceSums].sort((a, b) => a - b),
    withinMeanDifferences: [...row.withinMeanDifferences].sort(), nucleotideDiversity: [...row.nucleotideDiversity].sort() };
}

describe('explicit haploid population differentiation', () => {
  it('matches Hudson Eq10 finite-sample extremes without clipping negative estimates', () => {
    // Bhatia et al.2013 Eq10, nA=nB=2: pA=pB=1/2 gives
    // numerator -1/2, denominator1/2, F_ST=-1. Unordered within
    // pairs both differ, while only2 of4 cross pairs differ.
    const shared = analyzePopulationDifferentiation(input(['A', 'C', 'A', 'C'])).result;
    assert.deepEqual(shared.overall.withinDifferenceSums, [1, 1]);
    assert.deepEqual(shared.overall.nucleotideDiversity, [1, 1]);
    assert.equal(shared.overall.betweenDifferenceSum, 2); assert.equal(shared.overall.dxy, .5);
    assert.deepEqual(shared.overall.fst, { value: -1, status: 'available', numerator: -.5, denominator: .5 });
    const fixed = analyzePopulationDifferentiation(input(['A', 'A', 'C', 'C'])).result.overall;
    assert.deepEqual(fixed.nucleotideDiversity, [0, 0]); assert.equal(fixed.dxy, 1); assert.equal(fixed.fst.value, 1);
    const invariant = analyzePopulationDifferentiation(input(['A', 'A', 'A', 'A'])).result.overall;
    assert.equal(invariant.dxy, 0); assert.deepEqual(invariant.fst, { value: null, status: 'zero-between-diversity', numerator: 0, denominator: 0 });
  });

  it('pools exact components for unequal samples rather than averaging site or window FST', () => {
    // Two A genomes / three B genomes, sites AA|CCC, AC|ACC, AA|AAA.
    // Raw within totals are1,2; cross totals6+3+0=9. Pair counts1,3,6.
    // Total means: H_A=1, H_B=2/3, H_between=3/2.
    // Numerator=2/3 and F_ST=4/9, not (1-2/3)/2=1/6.
    const { result } = analyzePopulationDifferentiation(columns(['AACCC', 'ACACC', 'AAAAA']), { windowColumns: 1 });
    assert.deepEqual(result.populations.map(population => population.sampleSize), [2, 3]);
    assert.deepEqual(result.withinComparisonsPerSite, [1, 3]); assert.equal(result.betweenComparisonsPerSite, 6);
    const row = result.overall;
    assert.deepEqual(row.withinDifferenceSums, [1, 2]); assert.equal(row.betweenDifferenceSum, 9);
    close(row.nucleotideDiversity[0], 1 / 3); close(row.nucleotideDiversity[1], 2 / 9); close(row.dxy, .5);
    close(row.fst.numerator, 2 / 3); close(row.fst.denominator, 3 / 2); close(row.fst.value, 4 / 9);
    close(result.windows[0].fst.value, 1); close(result.windows[1].fst.value, -2 / 3);
    assert.equal(result.windows[2].fst.status, 'zero-between-diversity');
    assert.notEqual(row.fst.value, (result.windows[0].fst.value! + result.windows[1].fst.value!) / 2);
    assert.equal(row.monomorphicSites, 1); assert.equal(row.biallelicSites, 2);
  });

  it('uses shared complete-case biallelic ascertainment, preserving missing and multiallelic exclusions', () => {
    const { result } = analyzePopulationDifferentiation(columns(['ACAC', 'AACG', 'AAAN', 'AANC', 'AA--', 'AAAA']));
    assert.equal(result.columnStates, 'RXMMMR');
    const row = result.overall;
    assert.equal(row.selectedColumns, 6); assert.equal(row.completeColumns, 3); assert.equal(row.retainedColumns, 2);
    assert.equal(row.excludedMultiallelicColumns, 1); assert.equal(row.missingColumns, 3);
    assert.deepEqual(row.nucleotideDiversity, [.5, .5]); close(row.dxy, .25); close(row.fst.value, -1);
    const none = analyzePopulationDifferentiation(columns(['AACG', 'NNNN'])).result.overall;
    assert.equal(none.retainedColumns, 0); assert.equal(none.dxy, null); assert.deepEqual(none.nucleotideDiversity, [null, null]);
    assert.deepEqual(none.fst, { value: null, status: 'no-retained-sites', numerator: null, denominator: null });
    assert.throws(() => analyzePopulationDifferentiation(columns(['AACG']), { multiallelic: 'retain-descriptive' }), /exclusion/);
    assert.throws(() => analyzePopulationDifferentiation(columns(['AAAA']), { missing: 'pairwise' }), /complete/);
  });

  it('matches independently enumerated pairs for all 32 five-genome biallelic patterns and overlapping windows', () => {
    const sites = Array.from({ length: 32 }, (_, mask) => Array.from({ length: 5 }, (_, i) => mask & 2 ** i ? 'C' : 'A').join(''));
    sites.splice(5, 0, 'AANAA', 'ACGAA');
    const dataset = columns(sites), taxa = parseAlignedDNA(dataset.alignment.fasta);
    const { result } = analyzePopulationDifferentiation(dataset, { start: 1, end: 33, windowColumns: 8, stepColumns: 5 });
    assert.deepEqual(result.windows.map(row => [row.start, row.end]), [[1, 9], [6, 14], [11, 19], [16, 24], [21, 29], [26, 33]]);
    for (const row of [result.overall, ...result.windows]) {
      let retained = 0, a = 0, b = 0, cross = 0;
      for (let column = row.start; column < row.end; column++) {
        const bases = taxa.map(taxon => taxon.sequence[column]);
        if (bases.some(base => !'ACGT'.includes(base)) || new Set(bases).size > 2) continue;
        retained++;
        for (let i = 0; i < bases.length; i++) for (let j = i + 1; j < bases.length; j++) {
          if (bases[i] === bases[j]) continue;
          if (j < 2) a++; else if (i >= 2) b++; else cross++;
        }
      }
      assert.equal(row.retainedColumns, retained); assert.deepEqual(row.withinDifferenceSums, [a, b]); assert.equal(row.betweenDifferenceSum, cross);
      close(row.nucleotideDiversity[0], a / retained); close(row.nucleotideDiversity[1], b / (3 * retained));
      close(row.dxy, cross / (6 * retained));
      close(row.fst.value, (cross / 6 - (a + b / 3) / 2) / (cross / 6));
    }
    assert.notEqual(result.overall.betweenDifferenceSum, result.windows.reduce((sum, row) => sum + row.betweenDifferenceSum, 0));
  });

  it('preserves exact zero contrasts and sample-count dependence rather than deduplicating haplotypes', () => {
    // Two opposite fixed-population sites each contribute+1; four
    // shared polymorphisms each contribute-1/2. The pooled contrast is0.
    const found = analyzePopulationDifferentiation(columns(['AACC', 'CCAA', 'ACAC', 'CACA', 'ACCA', 'CAAC'])).result.overall;
    assert.equal(found.fst.numerator, 0); assert.equal(found.fst.value, 0); assert.equal(found.fst.status, 'available');
    const repeated = analyzePopulationDifferentiation(input(['A', 'C', 'A', 'A', 'C', 'C'])).result;
    assert.deepEqual(repeated.populations.map(population => population.sampleSize), [2, 4]);
    close(repeated.overall.nucleotideDiversity[1], 2 / 3); close(repeated.overall.fst.value, -2 / 3);
  });

  it('keeps statistics under row order, allele relabeling and swapping declared populations', () => {
    const dataset = columns(['AACCC', 'ACACC', 'AAAAA', 'CCCAA', 'CAGNN']);
    const original = analyzePopulationDifferentiation(dataset).result.overall;
    const reversed = structuredClone(dataset);
    reversed.alignment.fasta = parseAlignedDNA(dataset.alignment.fasta).reverse().map(taxon => `>${taxon.id}\n${taxon.sequence}\n`).join('');
    assert.deepEqual(analyzePopulationDifferentiation(reversed).result.overall, original);
    const swapped = structuredClone(dataset); swapped.populations.reverse();
    assert.deepEqual(numeric(analyzePopulationDifferentiation(swapped).result.overall), numeric(original));
    const relabeled = structuredClone(dataset);
    relabeled.alignment.fasta = parseAlignedDNA(dataset.alignment.fasta).map(taxon => `>${taxon.id}\n${taxon.sequence.replace(/[ACGT]/g, base => ({ A: 'T', C: 'G', G: 'C', T: 'A' })[base]!)}\n`).join('');
    assert.deepEqual(analyzePopulationDifferentiation(relabeled).result.overall, original);
  });

  it('requires two explicit complete population assignments with at least two distinct sample IDs each', () => {
    const dataset = input(['A', 'A', 'C', 'C']);
    for (const change of [
      (value: PopulationDifferentiationInput) => { value.populations[0].samples = ['S1']; },
      (value: PopulationDifferentiationInput) => { value.populations[0].samples = ['S1', 'S1']; },
      (value: PopulationDifferentiationInput) => { value.populations[0].samples = ['S1', 'S3']; },
      (value: PopulationDifferentiationInput) => { value.populations[0].samples = ['S1', 'absent']; },
      (value: PopulationDifferentiationInput) => { value.populations[1].id = 'A'; },
      (value: PopulationDifferentiationInput) => { value.populations[0].description = ''; },
      (value: PopulationDifferentiationInput) => { value.populations[0].id = '=formula'; },
    ]) { const altered = structuredClone(dataset); change(altered); assert.throws(() => validatePopulationDifferentiationInput(altered)); }
    assert.throws(() => validatePopulationDifferentiationInput({ ...dataset, populations: [...dataset.populations, dataset.populations[0]] }), /exactly two/);
    assert.throws(() => validatePopulationDifferentiationInput({ ...dataset, sampling: { unit: 'diploid', description: 'Wrong sampling unit' } }), /haploid/);
    assert.throws(() => validatePopulationDifferentiationInput({ ...dataset, unexpected: true }), /unsupported/);
    assert.throws(() => resolvePopulationDifferentiationOptions({ windowColumns: 1 }, 1025), /1024/);
    assert.throws(() => resolvePopulationDifferentiationOptions({ bootstrap: 100 }, 4), /unsupported/);
    assert.throws(() => resolvePopulationDifferentiationOptions({ start: 3, end: 3 }, 4), /nonempty/);
  });

  it('round-trips original bytes, assignments, windows and numerical evidence through fresh replay', async () => {
    const dataset = columns(['ACAC', 'AACC', 'AAAA', 'AACG', 'AA-N']);
    dataset.alignment.fasta = '\ufeff' + dataset.alignment.fasta.toLowerCase().replace(/\n/g, '\r\n');
    dataset.populations.forEach(population => { population.samples = population.samples.map(id => id.toLowerCase()); });
    const experiment = await createPopulationDifferentiationExperiment(dataset, { windowColumns: 3, stepColumns: 2 });
    const saved = serializeAnalysisRecord(experiment.record), replayed = await replayPopulationDifferentiationExperiment(saved);
    assert.equal(serializeAnalysisRecord(replayed.record), saved); assert.equal(replayed.input.alignment.fasta, dataset.alignment.fasta);
    assert.deepEqual(await validatePopulationDifferentiationExperiment(experiment), experiment);
    assert.equal(replayed.result.uncertainty, 'not-estimated'); assert.equal(replayed.record.fields.differentiation.kind, 'demo');
    const controller = new AbortController(); controller.abort();
    await assert.rejects(createPopulationDifferentiationExperiment(dataset, undefined, controller.signal), { name: 'AbortError' });
  });

  it('rejects rehashed numerical, assignment, ascertainment and source-label changes on replay', async () => {
    const experiment = await createPopulationDifferentiationExperiment(columns(['ACAC', 'AACC', 'AAAA']));
    for (const alter of [
      (record: AnalysisRecord) => { (record.fields.differentiation.value as unknown as { overall: PopulationDifferentiationInterval }).overall.fst.value = .8; },
      (record: AnalysisRecord) => { (record.inputs[0].data as unknown as PopulationDifferentiationInput).populations[0].samples.reverse(); },
      (record: AnalysisRecord) => { record.parameters.start = 1; },
      (record: AnalysisRecord) => { record.fields.differentiation.kind = 'sequence-score'; },
      (record: AnalysisRecord) => { record.method.implementation = 'An unrelated estimator'; },
      (record: AnalysisRecord) => { record.references[0].version = 'invented'; },
    ]) {
      const changed = structuredClone(experiment.record); alter(changed);
      await assert.rejects(replayPopulationDifferentiationExperiment(serializeAnalysisRecord(await createAnalysisRecord(changed))), /differs/);
    }
    const detached = structuredClone(experiment); detached.result.overall.betweenDifferenceSum++;
    await assert.rejects(validatePopulationDifferentiationExperiment(detached), /inconsistent/);
    const labeled = structuredClone(experiment.record); labeled.fields.differentiation.label = 'Established migration';
    await assert.rejects(validatePopulationDifferentiationExperiment({ ...experiment, record: await createAnalysisRecord(labeled) }), /contract/);
  });

  it('exports every original column, exact group assignment and component with missing values blank', async () => {
    const experiment = await createPopulationDifferentiationExperiment(columns(['ACAC', 'AACC', 'AAAA', 'AACG', 'AA-N']), { windowColumns: 2 });
    const table = exportPopulationDifferentiationTsv(experiment), sites = exportPopulationDifferentiationSitesTsv(experiment), assignments = exportPopulationAssignmentsTsv(experiment);
    assert.match(table, /# population_a\tA\n/); assert.match(table, /# sample_size_b\t2\n/);
    assert.match(table, /hudson_numerator\thudson_denominator\thudson_fst\tfst_status/);
    const data = sites.split('\n').filter(line => line && !line.startsWith('#'));
    assert.equal(data.length, 6); assert.match(data[1], /^1\tretained\t/); assert.match(data[4], /^4\texcluded-multiallelic\t/);
    assert.ok(data[4].endsWith('\t\t\t\t\t\t\t\t')); assert.match(data[5], /^5\texcluded-missing\t/);
    assert.equal(assignments.split('\n').filter(line => line && !line.startsWith('#')).join('\n'), 'sample_id\tpopulation_id\nS1\tA\nS2\tA\nS3\tB\nS4\tB');
    assert.ok(!/NaN|Infinity/.test(table + sites));
    const rows = table.split('\n').filter(line => line.startsWith('window\t'));
    assert.equal(rows.length, experiment.result.windows.length);
  });
});
