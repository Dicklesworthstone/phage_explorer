import { describe, it } from 'bun:test';
import { strict as assert } from 'node:assert';
import { reverseComplement } from '../codons';
import { analysisJson, createAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';
import { parseAlignedDNA } from './aligned-phylogeny';
import { ALIGNMENT_DIVERSITY_LIMITS, analyzeAlignmentDiversity, createAlignmentDiversityExperiment,
  replayAlignmentDiversityExperiment, resolveAlignmentDiversityOptions, validateAlignmentDiversityInput,
  validateAlignmentDiversityExperiment, exportAlignmentDiversityTsv, exportAlignmentDiversitySpectrumTsv,
  exportAlignmentDiversitySitesTsv, type AlignmentDiversityInput, type DiversityInterval } from './alignment-diversity';

const source = { kind: 'demo' as const, reference: 'Hand-enumerated haploid sampling fixture', version: 'synthetic-1', license: 'CC0 synthetic data' };
function input(sequences: string[], names = sequences.map((_, i) => `S${i + 1}`)): AlignmentDiversityInput {
  return { format: 'phage-explorer-alignment-diversity', version: 1, name: 'Synthetic aligned cohort', source,
    alignment: { fasta: sequences.map((sequence, i) => `>${names[i]}\n${sequence}\n`).join(''), homologous: true,
      method: 'Hand-constructed columns', reference: 'Exact column patterns; not biological observations' },
    sampling: { unit: 'haploid-genomes', description: 'Each row represents one sampled genome, including repeated haplotypes.' } };
}
const columns = (sites: string[]): AlignmentDiversityInput => input([...sites[0]].map((_, i) => sites.map(site => site[i]).join('')));
const close = (actual: number | null, expected: number, tolerance = 1e-12): void => {
  assert.notEqual(actual, null); assert.ok(Math.abs(actual! - expected) <= tolerance, `${actual} differs from ${expected}`);
};
const rationalD = (1 / 33) / Math.sqrt(1008 / 30855);

describe('sampled aligned-genome diversity', () => {
  it('binds rehashed worker method, source and evidence classifications to the producer contract', async () => {
    const experiment = await createAlignmentDiversityExperiment(columns(['AAAA', 'AAAC', 'AACC', 'ACCC']));
    await validateAlignmentDiversityExperiment(experiment);
    for (const alter of [
      (record: AnalysisRecord) => { record.method.implementation = 'A different scientific procedure'; },
      (record: AnalysisRecord) => { record.inputs[0].source = 'local'; },
      (record: AnalysisRecord) => { record.inputs[0].accession = 'invented-accession'; },
      (record: AnalysisRecord) => { record.fields.diversity = { ...record.fields.diversity, kind: 'sequence-score', units: 'records' }; },
      (record: AnalysisRecord) => { record.fields.diversity.limitations = ['A fabricated replacement limitation']; },
      (record: AnalysisRecord) => { record.fields.diversity.label = 'Established positive selection'; },
    ]) {
      const changed = structuredClone(experiment.record); alter(changed);
      const record = await createAnalysisRecord(changed);
      await assert.rejects(validateAlignmentDiversityExperiment({ ...experiment, record }), /contract|inconsistent/);
    }
  });
  it('matches hand-enumerated pairs, site frequencies and exact n=4 Tajima coefficients', () => {
    const { result } = analyzeAlignmentDiversity(columns(['AAAA', 'AAAC', 'AACC', 'ACCC', 'CCCC', 'GGGG']));
    const row = result.overall;
    // Six unordered pairs differ at 0+3+4+3+0+0=10 site/pair cells.
    assert.equal(result.sampleSize, 4); assert.equal(result.comparisonsPerSite, 6);
    assert.equal(row.pairwiseDifferenceSum, 10); assert.equal(row.retainedColumns, 6);
    assert.equal(row.segregatingSites, 3); assert.equal(row.monomorphicSites, 3);
    assert.deepEqual(row.foldedSpectrum, [2, 1]); close(row.meanPairwiseDifferences, 5 / 3);
    close(row.nucleotideDiversity, 5 / 18); close(row.wattersonTheta, 18 / 11); close(row.wattersonThetaPerSite, 3 / 11);
    // Independent rational reduction of Tajima 1989 eqs 3,4,8,9,31–38:
    // a1=11/6, a2=49/36, e1=2/363, e2=83/30855, numerator=1/33.
    close(result.coefficients.a1, 11 / 6); close(result.coefficients.a2, 49 / 36);
    close(result.coefficients.e1, 2 / 363); close(result.coefficients.e2, 83 / 30855);
    assert.equal(row.tajimaD.status, 'available'); close(row.tajimaD.variance, 1008 / 30855); close(row.tajimaD.value, rationalD);
    assert.equal(result.columnStates, 'RRRRRR');
  });

  it('agrees with the published complete-site scikit-allel example while preserving multiallelic evidence', () => {
    // Primary implementation documentation, scikit-allel 1.3.3:
    // https://scikit-allel.readthedocs.io/en/stable/stats/diversity.html
    // mean_pairwise_difference's first seven complete rows have values
    // [0, 1/2, 2/3, 1/2, 0, 5/6, 5/6]; its eighth row has missing calls
    // and is intentionally not the same complete-column policy as this method.
    const dataset = columns(['AAAA', 'AAAC', 'AACC', 'ACCC', 'CCCC', 'AACG', 'ACCG']);
    const { result } = analyzeAlignmentDiversity(dataset), row = result.overall;
    close(row.meanPairwiseDifferences, 10 / 3); close(row.nucleotideDiversity, 10 / 21);
    assert.equal(row.segregatingSites, 5); assert.equal(row.biallelicSites, 3); assert.equal(row.multiallelicColumns, 2);
    assert.equal(row.excludedMultiallelicColumns, 0); assert.deepEqual(row.foldedSpectrum, [2, 1]);
    close(row.wattersonTheta, 30 / 11); assert.equal(row.tajimaD.status, 'multiallelic-sites'); assert.equal(row.tajimaD.value, null);
    assert.equal(result.columnStates, 'RRRRRVV');
  });

  it('explicitly excludes whole multiallelic columns from every denominator and retains the exact mask', () => {
    const { result } = analyzeAlignmentDiversity(columns(['AAAA', 'AAAC', 'AACC', 'ACCC', 'CCCC', 'AACG', 'ACCG']), { multiallelic: 'exclude' });
    const row = result.overall;
    assert.equal(row.selectedColumns, 7); assert.equal(row.completeColumns, 7); assert.equal(row.retainedColumns, 5);
    assert.equal(row.multiallelicColumns, 2); assert.equal(row.excludedMultiallelicColumns, 2);
    assert.equal(row.segregatingSites, 3); close(row.meanPairwiseDifferences, 5 / 3); close(row.nucleotideDiversity, 1 / 3);
    close(row.wattersonThetaPerSite, 18 / 55); close(row.tajimaD.value, rationalD);
    assert.equal(result.columnStates, 'RRRRRXX'); assert.match(result.warnings.join(' '), /ascertained subset/);
  });

  it('deletes incomplete columns once for all statistics without treating them as invariant', () => {
    const { result } = analyzeAlignmentDiversity(columns(['AAAN', 'AAAA', 'AA-C', '????', 'AACC', 'ACGN']));
    const row = result.overall;
    assert.equal(result.columnStates, 'MRMMRM'); assert.equal(row.retainedColumns, 2); assert.equal(row.missingColumns, 4);
    assert.equal(row.multiallelicColumns, 0); assert.equal(row.segregatingSites, 1); assert.deepEqual(row.foldedSpectrum, [0, 1]);
    close(row.meanPairwiseDifferences, 2 / 3); close(row.nucleotideDiversity, 1 / 3); close(row.wattersonThetaPerSite, 3 / 11);
  });

  it('uses sampled genomes rather than unique haplotypes and keeps n=2/3 degeneracies unavailable', () => {
    const { result } = analyzeAlignmentDiversity(input(['AAA', 'CAA', 'CAA', 'CAA']));
    assert.equal(result.sampleSize, 4); assert.equal(result.overall.pairwiseDifferenceSum, 3);
    close(result.overall.nucleotideDiversity, 1 / 6); assert.deepEqual(result.overall.foldedSpectrum, [1, 0]);
    assert.equal(result.overall.tajimaD.status, 'available');
    for (const sequences of [['A', 'C'], ['A', 'A', 'C']]) {
      const found = analyzeAlignmentDiversity(input(sequences)).result;
      assert.equal(found.sampleSize, sequences.length); assert.equal(found.overall.tajimaD.status, 'too-few-samples');
      assert.equal(found.overall.tajimaD.value, null); assert.equal(found.coefficients.e1, 0); assert.equal(found.coefficients.e2, 0);
      close(found.overall.meanPairwiseDifferences, sequences.length === 2 ? 1 : 2 / 3);
    }
    assert.throws(() => parseAlignedDNA(input(['A', 'C']).alignment.fasta), /three/);
    assert.equal(parseAlignedDNA(input(['A', 'C']).alignment.fasta, 2).length, 2);
  });

  it('separates no variation from no retained evidence without inventing a neutral D', () => {
    const invariant = analyzeAlignmentDiversity(input(['AC', 'AC', 'AC', 'AC'])).result.overall;
    assert.equal(invariant.nucleotideDiversity, 0); assert.equal(invariant.wattersonTheta, 0);
    assert.equal(invariant.tajimaD.status, 'no-segregating-sites'); assert.equal(invariant.tajimaD.value, null);
    const missing = analyzeAlignmentDiversity(input(['NN', 'AC', 'AC', 'AC'])).result.overall;
    assert.equal(missing.retainedColumns, 0); assert.equal(missing.nucleotideDiversity, null); assert.equal(missing.meanPairwiseDifferences, null);
    assert.equal(missing.wattersonTheta, null); assert.equal(missing.tajimaD.status, 'no-retained-sites');
    const excluded = analyzeAlignmentDiversity(input(['A', 'C', 'G', 'T']), { multiallelic: 'exclude' }).result.overall;
    assert.equal(excluded.tajimaD.status, 'no-retained-sites'); assert.equal(excluded.nucleotideDiversity, null);
  });

  it('matches Tajima’s independently published seven-sample coefficients', () => {
    // Tajima 1989 p591 numerical example reports n=7, a1=2.4500,
    // e1=0.01481, e2=0.004784. These published rounded values are an
    // independent coefficient oracle; no inferred original FASTA is invented.
    const { coefficients: factors } = analyzeAlignmentDiversity(input(Array(7).fill('A'))).result;
    close(factors.a1, 2.45); close(factors.e1, .01481, .000005); close(factors.e2, .004784, .0000005);
  });

  it('pools original-coordinate windows and preserves missingness, including overlapping and truncated windows', () => {
    const dataset = columns(['AAAA', 'AAAC', 'AACC', 'ACCC', 'AACG', 'AAAN', 'CCCC', 'GGGG', 'ACCC', 'AACC', 'AAAA', 'CCCG']);
    const sequences = parseAlignedDNA(dataset.alignment.fasta).map(taxon => taxon.sequence);
    for (const multiallelic of ['retain-descriptive', 'exclude'] as const) {
      const { result } = analyzeAlignmentDiversity(dataset, { start: 1, end: 11, windowColumns: 5, stepColumns: 3, multiallelic });
      assert.deepEqual(result.windows.map(row => [row.start, row.end]), [[1, 6], [4, 9], [7, 11]]);
      for (const row of [result.overall, ...result.windows]) {
        // Independent direct comparison oracle: enumerate unequal pairs
        // instead of using the production allele-count identity/prefix sums.
        let retained = 0, unequalPairs = 0, segregating = 0;
        for (let site = row.start; site < row.end; site++) {
          const bases = sequences.map(sequence => sequence[site]);
          if (bases.some(base => !'ACGT'.includes(base)) || multiallelic === 'exclude' && new Set(bases).size > 2) continue;
          retained++; if (new Set(bases).size > 1) segregating++;
          for (let i = 0; i < bases.length; i++) for (let j = i + 1; j < bases.length; j++) if (bases[i] !== bases[j]) unequalPairs++;
        }
        assert.equal(row.retainedColumns, retained); assert.equal(row.pairwiseDifferenceSum, unequalPairs); assert.equal(row.segregatingSites, segregating);
        close(row.nucleotideDiversity, unequalPairs / (6 * retained));
      }
      assert.equal(result.columnStates.length, 10);
      assert.notEqual(result.overall.pairwiseDifferenceSum, result.windows.reduce((sum, row) => sum + row.pairwiseDifferenceSum, 0));
    }
  });

  it('retains scalar results under sample permutation, allele relabeling and reverse complement', () => {
    const sequences = ['ACGTAAAC', 'ACGTCAAC', 'ACGTCCAC', 'GCGTCCAC'];
    const original = analyzeAlignmentDiversity(input(sequences)).result.overall;
    for (const changed of [[...sequences].reverse(), sequences.map(reverseComplement), sequences.map(sequence => sequence.replace(/[ACGT]/g, base => ({ A: 'C', C: 'G', G: 'T', T: 'A' })[base]!))]) {
      assert.deepEqual(analyzeAlignmentDiversity(input(changed)).result.overall, original);
    }
  });

  it('supports a complete 500 kb conserved alignment and 1001 overlapping windows without per-window rescans or site objects', async () => {
    const length = 500000, dataset = input(Array(4).fill('A'.repeat(length)));
    const experiment = await createAlignmentDiversityExperiment(dataset, { windowColumns: 250000, stepColumns: 250 });
    assert.equal(experiment.result.overall.retainedColumns, length); assert.equal(experiment.result.windows.length, 1001);
    assert.equal(experiment.result.columnStates.length, length); assert.ok(experiment.result.windows.every(row => row.nucleotideDiversity === 0));
    const saved = serializeAnalysisRecord(experiment.record);
    assert.ok(Buffer.byteLength(saved) < ALIGNMENT_DIVERSITY_LIMITS.recordBytes);
    assert.equal(experiment.input.alignment.fasta, dataset.alignment.fasta);
  });

  it('requires exact source, sampling and bounded original-coordinate policies', () => {
    const dataset = input(['AAA', 'AAA', 'AAA', 'AAA']);
    assert.throws(() => validateAlignmentDiversityInput({ ...dataset, sampling: { unit: 'diploid-individuals', description: 'No' } }), /haploid/);
    assert.throws(() => validateAlignmentDiversityInput({ ...dataset, sampling: { unit: 'haploid-genomes', description: '' } }), /sampling|haploid/);
    assert.throws(() => validateAlignmentDiversityInput({ ...dataset, additionalEvidence: true }), /unsupported/);
    assert.throws(() => analyzeAlignmentDiversity({ ...dataset, alignment: { ...dataset.alignment, homologous: false } }), /homologous/);
    assert.throws(() => analyzeAlignmentDiversity(input(['AA', 'A', 'AA'])), /same nonzero/);
    assert.throws(() => analyzeAlignmentDiversity(input(['A', 'C'], ['same', 'same'])), /Duplicate/);
    for (const options of [{ missing: 'pairwise' }, { multiallelic: 'collapse-minor-alleles' }, { start: -1 }, { end: 4 },
      { start: 2, end: 2 }, { windowColumns: 0 }, { windowColumns: 2, stepColumns: 3 }, { stepColumns: 1.5 }, { pvalue: true }]) {
      assert.throws(() => analyzeAlignmentDiversity(dataset, options));
    }
    assert.throws(() => resolveAlignmentDiversityOptions({ windowColumns: 1 }, 1025), /1024/);
    assert.throws(() => analyzeAlignmentDiversity(input(Array(65).fill('A'))), /64/);
    assert.throws(() => analyzeAlignmentDiversity(input(Array(4).fill('A'.repeat(500001)))), /aligned sites/);
  });

  it('replays the full original source and records unavailable values instead of JSON NaN or p-values', async () => {
    const dataset = columns(['AAAA', 'AAAC', 'AACC', 'ACCC', 'AACG', 'AAAN']);
    dataset.alignment.fasta = '\ufeff' + dataset.alignment.fasta.replace(/\n/g, '\r\n');
    const experiment = await createAlignmentDiversityExperiment(dataset, { windowColumns: 3, stepColumns: 2 });
    const saved = serializeAnalysisRecord(experiment.record), replayed = await replayAlignmentDiversityExperiment(saved);
    assert.equal(serializeAnalysisRecord(replayed.record), saved); assert.equal(replayed.input.alignment.fasta, dataset.alignment.fasta);
    assert.equal(replayed.result.overall.tajimaD.status, 'multiallelic-sites'); assert.equal(replayed.result.overall.tajimaD.value, null);
    assert.ok(!Object.hasOwn(replayed.result.overall.tajimaD, 'pvalue'));
    assert.deepEqual(await validateAlignmentDiversityExperiment(experiment), experiment);
    const controller = new AbortController(); controller.abort();
    await assert.rejects(createAlignmentDiversityExperiment(dataset, undefined, controller.signal), { name: 'AbortError' });
  });

  it('rejects independently rehashed false scientific output and unknown canonical-record claims', async () => {
    const experiment = await createAlignmentDiversityExperiment(columns(['AAAC', 'AACC', 'ACCC', 'AAAA']));
    async function changed(change: (record: AnalysisRecord) => void): Promise<string> {
      const record = structuredClone(experiment.record); change(record);
      return serializeAnalysisRecord(await createAnalysisRecord(record));
    }
    for (const change of [
      (record: AnalysisRecord) => { (record.fields.diversity.value as unknown as { overall: DiversityInterval }).overall.nucleotideDiversity = 0; },
      (record: AnalysisRecord) => { (record.fields.diversity.value as unknown as { columnStates: string }).columnStates = 'MMMM'; },
      (record: AnalysisRecord) => { record.parameters.multiallelic = 'exclude'; },
      (record: AnalysisRecord) => { record.references[0].version = 'fabricated'; },
      (record: AnalysisRecord) => { record.fields.diversity.kind = 'sequence-score'; },
    ]) await assert.rejects(replayAlignmentDiversityExperiment(await changed(change)), /differs/);
    const unknown = { ...experiment.record, biologicalConclusion: 'Validated selection' };
    await assert.rejects(replayAlignmentDiversityExperiment(JSON.stringify(unknown)), /differs/);
    const detached = structuredClone(experiment); detached.result.overall.pairwiseDifferenceSum++;
    await assert.rejects(validateAlignmentDiversityExperiment(detached), /inconsistent/);
  });

  it('exports every window, spectrum bin and original site with exact masks and no missing-value substitution', async () => {
    const experiment = await createAlignmentDiversityExperiment(columns(['AAAA', 'AAAC', 'AACG', 'AA-N', 'AACC']),
      { start: 1, end: 5, windowColumns: 2, multiallelic: 'exclude' });
    const table = exportAlignmentDiversityTsv(experiment), sfs = exportAlignmentDiversitySpectrumTsv(experiment), sites = exportAlignmentDiversitySitesTsv(experiment);
    assert.ok(table.includes(`# result_id\t${experiment.record.resultId}\n`));
    const rows = table.split('\n').filter(line => line && !line.startsWith('#')).map(line => line.split('\t'));
    assert.equal(rows.length, 4); assert.equal(rows[1][0], 'whole'); assert.equal(rows[1][2], '2'); assert.equal(rows[1][3], '5');
    assert.equal(sfs.split('\n').filter(line => line.startsWith('whole\t')).length, 2);
    assert.match(sites, /3\texcluded-multiallelic\t2\t1\t1\t0\t0/);
    assert.match(sites, /4\texcluded-missing\t2\t0\t0\t0\t2/);
    assert.match(sites, /5\tretained\t2\t2\t0\t0\t0/);
    assert.ok(!table.includes('NaN') && !table.includes('Infinity'));
    assert.deepEqual(analysisJson(experiment.record.parameters), analysisJson(experiment.options));
  });
});
