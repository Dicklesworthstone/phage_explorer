import { describe, expect, it } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';
import { replayAnalysisRecord } from '../analysis-replay';
import { createGenomicSignatureExperiment, replayGenomicSignatureExperiment, resolveGenomicSignatureOptions,
  validateGenomicSignatureSources, exportGenomicSignatureTsv, exportGenomicSignatureMatrixTsv,
  exportGenomicSignatureFasta, GENOMIC_SIGNATURE_METHOD, type GenomicSignatureSource } from './genomic-signature-experiment';

function fixture(): GenomicSignatureSource[] {
  return [
    { id: 2, name: 'C-only', accession: 'shared-accession', source: 'catalog', sequence: 'CCCC', host: 'Host C', family: 'Family C' },
    { id: 1, name: 'A-only', accession: 'shared-accession', source: 'local', sequence: 'AAAA', host: 'Host A', localContentId: 'a'.repeat(64) },
    { id: 3, name: 'Equal A/C', accession: null, source: 'local', sequence: 'AAAACCCC' },
  ];
}
const options = { k: 1, includeReverseComplement: false, numComponents: 3, maxIterations: 100, tolerance: 1e-8 };
const near = (actual: number, expected: number, tolerance = 1e-7): void => assert.ok(Math.abs(actual - expected) <= tolerance, actual + ' differs from ' + expected);
async function rehash(record: AnalysisRecord): Promise<string> {
  return serializeAnalysisRecord(await createAnalysisRecord({ method: record.method,
    inputs: record.inputs.map(({ sha256: _hash, ...input }) => input), parameters: record.parameters,
    seed: record.seed, references: record.references, fields: record.fields }));
}

describe('sequence-backed genomic signature experiments', () => {
  it('reconstructs independently known frequencies, covariance, complete axes and full-space neighbors from exact DNA', async () => {
    const experiment = await createGenomicSignatureExperiment(fixture(), options);
    expect(experiment.sources.map(source => source.id)).toEqual([1, 2, 3]);
    expect(experiment.sources[0]).toMatchObject({ host: 'Host A', family: null, localContentId: 'a'.repeat(64) });
    expect(experiment.options).toEqual(options);
    expect(experiment.vectors.map(vector => Array.from(vector.frequencies))).toEqual([
      [1, 0, 0, 0], [0, 1, 0, 0], [.5, .5, 0, 0],
    ]);
    const result = experiment.result!;
    // Mean=(1/2,1/2,0,0), centered sample covariance has the A/C block
    // [[1/4,-1/4],[-1/4,1/4]], trace=1/2, and one nonzero eigenvalue 1/2.
    expect(Array.from(result.mean)).toEqual([.5, .5, 0, 0]);
    near(result.totalVariance, .5, 1e-12);
    near(result.eigenvalues[0], .5, 1e-12);
    expect(result.eigenvalues.slice(1)).toEqual([0, 0]);
    near(Math.abs(result.loadings[0][0]), Math.SQRT1_2);
    near(result.loadings[0][0], -result.loadings[0][1]);
    expect(Array.from(result.loadings[0].slice(2))).toEqual([0, 0]);
    expect(result.loadings.slice(1).map(axis => Array.from(axis))).toEqual([[0, 0, 0, 0], [0, 0, 0, 0]]);
    near(result.varianceExplained[0], 1, 1e-12);
    expect(result.varianceExplained.slice(1)).toEqual([0, 0]);
    result.cumulativeVariance.forEach(value => near(value, 1, 1e-12));
    near(Math.abs(result.projections[0].pc1), Math.SQRT1_2);
    near(result.projections[0].pc1, -result.projections[1].pc1);
    expect(result.projections[2].pc1).toBe(0);
    expect(result.projections.map(row => [row.pc2, row.pc3])).toEqual([[0, 0], [0, 0], [0, 0]]);
    const neighbors = experiment.neighborhoods[0].neighbors;
    expect(neighbors.map(row => row.phageId)).toEqual([3, 2]);
    near(neighbors[0].featureDistance, Math.SQRT1_2, 1e-12);
    near(neighbors[1].featureDistance, Math.SQRT2, 1e-12);
    expect(experiment.neighborhoods[2].neighbors.map(row => row.phageId)).toEqual([1, 2]);
    expect(experiment.sourceIdentities[0].sequenceSha256).toBe(createHash('sha256').update('AAAA').digest('hex'));
    expect(experiment.record.parameters.backend).toBe('typescript-jacobi-f64');
    expect(experiment.record.method).toEqual(GENOMIC_SIGNATURE_METHOD);
    expect(experiment.record.fields.pca.kind).toBe('sequence-score');
  });

  it('replays standalone from the complete embedded sources and canonicalizes input order', async () => {
    const original = await createGenomicSignatureExperiment(fixture(), options);
    const content = serializeAnalysisRecord(original.record);
    const replayed = await replayGenomicSignatureExperiment('\uFEFF' + content);
    expect(replayed).toEqual(original);
    expect((await createGenomicSignatureExperiment(fixture().reverse(), options)).record.resultId).toBe(original.record.resultId);
    expect((await parseAnalysisRecord(content)).inputs[0].data).toEqual(original.sources[0]);
    expect(original.sources.filter(source => source.accession === 'shared-accession')).toHaveLength(2);
  });

  it('counts both strands, skips windows crossing ambiguity and retains exact submitted letter case', async () => {
    const sources = fixture();
    sources[0].sequence = 'CCNNAA'; sources[1].sequence = 'aaGT'; sources[2].sequence = 'TTTT';
    const experiment = await createGenomicSignatureExperiment(sources, { k: 2 });
    // aaGT -> AA,AG,GT; reverse complement ACTT -> AC,CT,TT.
    const first = experiment.vectors[0].frequencies;
    const expected = new Float32Array(16);
    for (const index of [0, 2, 11, 1, 7, 15]) expected[index] = 1 / 6;
    expect(first).toEqual(expected);
    // CCNNAA and TTNNGG supply precisely CC,AA,TT,GG.
    const second = new Float32Array(16);
    for (const index of [5, 0, 15, 10]) second[index] = .25;
    expect(experiment.vectors[1].frequencies).toEqual(second);
    expect(experiment.sources[0].sequence).toBe('aaGT');
    expect(experiment.sourceIdentities[0].sequenceSha256).toBe(createHash('sha256').update('aaGT').digest('hex'));
    expect((await replayGenomicSignatureExperiment(serializeAnalysisRecord(experiment.record))).record.resultId).toBe(experiment.record.resultId);
  });

  it('does not manufacture PCA points or neighbors from missing k-mer observations', async () => {
    const sources = fixture();
    const baseline = await createGenomicSignatureExperiment(sources, { k: 2, includeReverseComplement: false });
    sources.push({ id: -1, name: 'Ambiguous', accession: null, source: 'local', sequence: 'NNNNNN' },
      { id: 8, name: 'Too short', accession: null, source: 'local', sequence: 'A' });
    const complete = await createGenomicSignatureExperiment(sources, { k: 2, includeReverseComplement: false });
    expect(complete.result).toEqual(baseline.result);
    expect(complete.excludedPhageIds).toEqual([-1, 8]);
    expect(complete.vectors).toHaveLength(5);
    expect(complete.neighborhoods[0]).toMatchObject({ selectedPhageId: -1, neighbors: [],
      unavailableReason: 'The selected genome has no counted k-mers for these settings.' });
    expect(complete.neighborhoods.find(row => row.selectedPhageId === 1)!.neighbors.map(row => row.phageId)).not.toContain(8);
    expect(complete.record.fields.pca.coverage).toEqual({ available: 3, total: 5, unit: 'records' });
    expect(exportGenomicSignatureTsv(complete)).toContain('No counted k-mers; excluded from PCA and neighbor rankings.');
    sources[0].sequence = 'NNNN';
    const insufficient = await createGenomicSignatureExperiment(sources, { k: 2 });
    expect(insufficient.result).toBeNull();
    expect(insufficient.unavailableReason).toContain('2 of 5');
    expect(insufficient.record.fields.pca.kind).toBe('unavailable');
    expect(insufficient.neighborhoods.find(row => row.selectedPhageId === 1)!.neighbors[0].projectedDistance).toBeNull();
    expect(await replayGenomicSignatureExperiment(serializeAnalysisRecord(insufficient.record))).toEqual(insufficient);
  });

  it('returns a true zero-variance fit for identical genomes and preserves duplicate observations', async () => {
    const sources = fixture().map(source => ({ ...source, sequence: 'ACGTACGT' }));
    const experiment = await createGenomicSignatureExperiment(sources);
    expect(experiment.result?.totalVariance).toBe(0);
    expect(experiment.result?.eigenvalues).toEqual([0, 0, 0]);
    expect(experiment.result?.projections.map(row => [row.pc1, row.pc2, row.pc3])).toEqual([[0, 0, 0], [0, 0, 0], [0, 0, 0]]);
    expect(experiment.neighborhoods[0].neighbors.map(row => row.featureDistance)).toEqual([0, 0]);
    expect(experiment.excludedPhageIds).toEqual([]);
  });

  it('snapshots sequences, source metadata and options before asynchronous hashing', async () => {
    const sources = fixture(), settings = { ...options };
    const pending = createGenomicSignatureExperiment(sources, settings);
    sources[1].sequence = 'GGGG'; sources[1].name = 'Changed after submit'; settings.k = 3;
    const experiment = await pending;
    expect(experiment.sources[0].sequence).toBe('AAAA');
    expect(experiment.sources[0].name).toBe('A-only');
    expect(experiment.options.k).toBe(1);
    expect(experiment.vectors[0].frequencies).toEqual(new Float32Array([1, 0, 0, 0]));
  });

  it('refuses altered sources, frequencies, axes, variances, coordinates and neighbors even with recomputed outer checksums', async () => {
    const experiment = await createGenomicSignatureExperiment(fixture(), options);
    const alterations: Array<(record: any) => void> = [
      record => { record.inputs[0].data.sequence = 'AAAC'; },
      record => { record.fields.frequencies.value[0].frequencies[0] = .9; },
      record => { record.fields.pca.value.mean[0] = .25; },
      record => { record.fields.pca.value.loadings[0][0] = .25; },
      record => { record.fields.pca.value.eigenvalues[0] = .8; },
      record => { record.fields.pca.value.totalVariance = .8; },
      record => { record.fields.pca.value.varianceExplained[0] = .8; },
      record => { record.fields.pca.value.cumulativeVariance[0] = .8; },
      record => { record.fields.pca.value.projections[0].pc1 = 0; },
      record => { record.fields.neighborhoods.value[0].neighbors[0].featureDistance = 0; },
      record => { record.fields.sourceIdentities.value[0].sequenceSha256 = 'f'.repeat(64); },
      record => { record.parameters.backend = 'wasm'; },
      record => { record.parameters.normalize = false; },
      record => { record.inputs[0].accession = 'Different outer identity'; },
      record => { record.method.implementation = 'Unrecorded substitute implementation'; },
    ];
    for (const mutate of alterations) {
      const changed = structuredClone(experiment.record); mutate(changed);
      const content = await rehash(changed);
      await parseAnalysisRecord(content); // Checksums alone are valid.
      await expect(replayGenomicSignatureExperiment(content)).rejects.toThrow('Recomputed genomic signature');
    }
    const future = structuredClone(experiment.record); future.method.version = '999';
    await expect(replayGenomicSignatureExperiment(await rehash(future))).rejects.toThrow('method/version');
  });

  it('rejects changed unavailable evidence, omitted sources and unsupported parameter fields', async () => {
    const experiment = await createGenomicSignatureExperiment(fixture().map(source => ({ ...source, sequence: 'NNNN' })), options);
    const changed: any = structuredClone(experiment.record);
    changed.fields.pca.missingInputs = ['Manufactured unavailability reason'];
    await expect(replayGenomicSignatureExperiment(await rehash(changed))).rejects.toThrow('Recomputed genomic signature');
    const omitted = structuredClone(experiment.record); omitted.inputs.pop();
    await expect(replayGenomicSignatureExperiment(await rehash(omitted))).rejects.toThrow('3–256');
    const unsupported: any = structuredClone(experiment.record); unsupported.parameters.options.sampling = 10;
    await expect(replayGenomicSignatureExperiment(await rehash(unsupported))).rejects.toThrow('unsupported fields');
  });

  it('enforces alphabet, metadata, identity, input size and computational budgets before accepting a result', async () => {
    for (const sequence of ['ACGU', 'ACGT-', 'AC G', 'AC\nG', 'ACΩG', '']) {
      const sources = fixture(); sources[0].sequence = sequence;
      expect(() => validateGenomicSignatureSources(sources)).toThrow();
    }
    expect(() => validateGenomicSignatureSources([...fixture(), fixture()[0]])).toThrow('unique safe integer');
    expect(() => validateGenomicSignatureSources(fixture().map(source => ({ ...source, sequence: 'A'.repeat(1_500_000) })))).toThrow('4 MiB');
    expect(() => validateGenomicSignatureSources(fixture().map(source => ({ ...source, localContentId: 'bad' })))).toThrow('local content ID');
    expect(() => resolveGenomicSignatureOptions({ k: 7 })).toThrow('1 through 6');
    for (const settings of [{ k: 0 }, { k: 1.5 }, { numComponents: 4 }, { maxIterations: 0 }, { maxIterations: 1001 },
      { tolerance: 0 }, { tolerance: NaN }, { tolerance: 1 }, { includeReverseComplement: 'yes' }, { unexpected: true }]) {
      expect(() => resolveGenomicSignatureOptions(settings)).toThrow();
    }
    const tooMany = Array.from({ length: 257 }, (_, id) => ({ ...fixture()[0], id }));
    expect(() => validateGenomicSignatureSources(tooMany)).toThrow('3–256');
    await expect(createGenomicSignatureExperiment(tooMany.slice(0, 256), { k: 6 })).rejects.toThrow('work limit');
    await expect(replayGenomicSignatureExperiment(' '.repeat(10 * 1024 * 1024 + 1))).rejects.toThrow('byte limit');
  });

  it('honors cancellation before work and while source hashing is pending', async () => {
    const already = new AbortController(); already.abort();
    await expect(createGenomicSignatureExperiment(fixture(), options, already.signal)).rejects.toMatchObject({ name: 'AbortError' });
    const controller = new AbortController();
    const pending = createGenomicSignatureExperiment(fixture(), options, controller.signal); controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    const accepted = await createGenomicSignatureExperiment(fixture(), options);
    await expect(replayGenomicSignatureExperiment(serializeAnalysisRecord(accepted.record), already.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('rejects an oversized computed record even when original inputs and numerical work fit their limits', async () => {
    // Less than 0.5 MiB of original metadata expands past 10 MiB in the full
    // neighbor table. The accepted producer must not emit an unreplayable record.
    const sources = Array.from({ length: 40 }, (_, id) => ({ id, name: 'N'.repeat(10000),
      accession: null, source: 'local' as const, sequence: 'ACGT' }));
    expect(validateGenomicSignatureSources(sources)).toHaveLength(40);
    await expect(createGenomicSignatureExperiment(sources, { k: 1 })).rejects.toThrow('10 MiB');
  });

  it('exports every source, coordinate, directed neighbor and matrix value with escaped labels', async () => {
    const sources = fixture(); sources[1].name = '=SUM(1,2)\tΩ\nrow';
    const experiment = await createGenomicSignatureExperiment(sources, options);
    const table = exportGenomicSignatureTsv(experiment);
    expect(table).toContain("'=SUM(1,2)\\tΩ\\nrow");
    expect(table).toContain('# eigenvalues=');
    expect(table).toContain('totalVariance=0.5');
    expect(table.split('\n').filter(line => line.startsWith('genome\t'))).toHaveLength(3);
    expect(table.split('\n').filter(line => line.startsWith('neighbor\t'))).toHaveLength(6);
    const matrix = exportGenomicSignatureMatrixTsv(experiment);
    expect(matrix).toContain("'=SUM(1,2)\\tΩ\\nrow");
    expect(matrix).toContain('kmer\tmean\tloading_pc1\tloading_pc2\tloading_pc3\tfrequency_1\tfrequency_2\tfrequency_3');
    expect(matrix.split('\n').find(line => line.startsWith('A\t'))!.split('\t').slice(-3)).toEqual(['1', '0', '0.5']);
    expect(matrix.split('\n').filter(line => /^[ACGT]\t/.test(line))).toHaveLength(4);
    const fasta = exportGenomicSignatureFasta(experiment);
    expect(fasta).toContain('name=%3DSUM(1%2C2)%09%CE%A9%0Arow');
    expect(fasta).toContain('\nAAAA\n');
    expect(fasta.match(/^>/gm)).toHaveLength(3);
    // The original Unicode and controls remain exact in portable JSON.
    expect((await replayGenomicSignatureExperiment(serializeAnalysisRecord(experiment.record))).sources[0].name).toBe(sources[1].name);
  });

  it('makes a standalone matrix interpretable by source name, exact DNA identity and exclusion status', async () => {
    const experiment = await createGenomicSignatureExperiment([...fixture(), {
      id: 4, name: 'Unresolved', accession: 'shared-accession', source: 'local', sequence: 'NNNN',
    }], options);
    const lines = exportGenomicSignatureMatrixTsv(experiment).trimEnd().split('\n');
    const metadata = lines.filter(line => line.startsWith('# genome\t')).map(line => line.split('\t'));
    expect(metadata.map(row => row.slice(1, 6))).toEqual([
      ['frequency_1', '1', 'A-only', 'shared-accession', 'local'],
      ['frequency_2', '2', 'C-only', 'shared-accession', 'catalog'],
      ['frequency_3', '3', 'Equal A/C', '', 'local'],
      ['frequency_4', '4', 'Unresolved', 'shared-accession', 'local'],
    ]);
    expect(metadata[0][6]).toBe(createHash('sha256').update('AAAA').digest('hex'));
    expect(metadata[0][7]).toBe('a'.repeat(64));
    expect(metadata.map(row => row[10])).toEqual(['included', 'included', 'included', 'no-counted-kmers']);
    const names = new Map(metadata.map(row => [row[1], row[3]]));
    const headings = lines.find(line => line.startsWith('kmer\t'))!.split('\t');
    const a = lines.find(line => line.startsWith('A\t'))!.split('\t');
    const frequencies = Object.fromEntries(headings.flatMap((column, index) => names.has(column)
      ? [[names.get(column)!, Number(a[index])]] : []));
    expect(frequencies).toEqual({ 'A-only': 1, 'C-only': 0, 'Equal A/C': 0.5, Unresolved: 0 });
  });

  it('integrates complete recomputation and JSON/TSV/FASTA export through the shared analysis dispatcher', async () => {
    const experiment = await createGenomicSignatureExperiment(fixture(), options);
    const content = serializeAnalysisRecord(experiment.record);
    const json = await replayAnalysisRecord(content, 'json');
    expect(json.record.resultId).toBe(experiment.record.resultId);
    expect(json.formats).toEqual(['json', 'tsv', 'fasta']);
    expect(json.exportText).toBe(content);
    expect((await replayAnalysisRecord(content, 'tsv')).exportText).toBe(exportGenomicSignatureTsv(experiment));
    expect((await replayAnalysisRecord(content, 'fasta')).exportText).toBe(exportGenomicSignatureFasta(experiment));
    expect(json.inputSha256).toBe(createHash('sha256').update(content).digest('hex'));
  });
});
