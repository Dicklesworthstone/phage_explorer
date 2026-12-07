import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import type { GeneInfo } from '../types';
import { createAnalysisRecord, serializeAnalysisRecord } from '../analysis-result';
import { importLocalGenomes, type GenomeInput } from '../genome-import';
import { createCodonReferenceCorpus, createCodonReferencePairCensus, exportCodonCorpusReference, type CodonCorpusOptions } from './codon-reference-corpus';
import { referenceGenomeFromPhage, type ReferenceCodonGenome } from './codon-reference';
import { CODON_PAIR_REFERENCE_LIMITS, createReferenceCodonPairExperiment, exportReferenceCodonPairTable,
  replayReferenceCodonPairExperiment, type ReferenceCodonPairExperiment, type ReferenceCodonPairOptions } from './codon-pair-reference';

const metadata: CodonCorpusOptions = { name: 'Hand-counted pair corpus', organism: 'Synthetic controls', geneticCode: 11,
  citation: 'Literal adjacent triplets; no expression or host-range claim', version: 'fixture-1' };
function gb(sequence: string, accession = 'REF', location = `1..${sequence.length}`, qualifiers = '', code = 11, topology = 'linear'): string {
  return `LOCUS       ${accession} ${sequence.length} bp DNA ${topology}\nACCESSION   ${accession}\nFEATURES             Location/Qualifiers\n` +
    `     CDS             ${location}\n                     /locus_tag="coding"\n                     /transl_table=${code}\n${qualifiers}` +
    `ORIGIN\n        1 ${sequence}\n//\n`;
}
const input = (text: string): GenomeInput => ({ name: 'reference.gb', text });
const rc = (value: string) => value.split('').reverse().map(base => ({ A: 'T', T: 'A', G: 'C', C: 'G' })[base]).join('');
const nonzero = (counts: Record<string, number>) => Object.fromEntries(Object.entries(counts).filter(([, count]) => count));
function close(actual: number | null, expected: number): void {
  assert.notEqual(actual, null); assert(Math.abs(actual! - expected) < 1e-12, `${actual} differs from ${expected}`);
}
function gene(id: number, startPos: number, endPos: number, qualifiers: Record<string, unknown> = {}): GeneInfo {
  return { id, startPos, endPos, strand: '+', type: 'CDS', name: `gene ${id}`, locusTag: null, product: null,
    qualifiers: { transl_table: 11, ...qualifiers } };
}
function query(sequences: string[]): { genome: ReferenceCodonGenome; sequence: string } {
  let offset = 0;
  return { genome: { id: -1, name: 'Synthetic query', accession: 'QUERY', source: 'local', genes: sequences.map((sequence, index) => {
    const row = gene(index + 1, offset, offset + sequence.length); offset += sequence.length; return row;
  }) }, sequence: sequences.join('') };
}
const lysineSource = () => input(gb('AAAAAAAAGTAA', 'L1') + gb('AAGAAATAA', 'L2') + gb('GCTTAA', 'ALANINE'));
async function lysineReference(): Promise<string> { return serializeAnalysisRecord((await createCodonReferenceCorpus(lysineSource(), metadata)).record); }
async function experiment(sequence = 'AAAAAAAAGTAA'): Promise<ReferenceCodonPairExperiment> {
  const q = query([sequence]); return createReferenceCodonPairExperiment(q.genome, q.sequence, await lysineReference());
}

describe('observed adjacent-codon census', () => {
  it('retains the exact existing source-corpus identity while counting within-CDS pairs only', async () => {
    const source = lysineSource(), original = await createCodonReferenceCorpus(source, metadata);
    const paired = await createCodonReferencePairCensus(source, metadata);
    assert.deepEqual(paired.corpus, original);
    assert.equal(serializeAnalysisRecord(paired.corpus.record), serializeAnalysisRecord(original.record));
    assert.deepEqual(nonzero(paired.pairCounts), { AAAAAA: 1, AAAAAG: 1, AAGAAA: 1 });
    assert.equal(Object.keys(paired.pairCounts).length, 61 * 61);
    assert.equal(paired.senseCodons, 6); assert.equal(paired.sensePairs, 3);
    assert.deepEqual(paired.genes.map(row => row.pairs).sort(), [0, 1, 2]);
    assert(!Object.keys(paired.pairCounts).some(pair => ['TAA', 'TAG', 'TGA'].includes(pair.slice(0, 3))
      || ['TAA', 'TAG', 'TGA'].includes(pair.slice(3))));
    assert.equal(paired.pairCounts.AAGGCT, 0, 'separate CDS must not create adjacency');
  });

  it('excludes whole unsupported or duplicate source transcripts with visible per-gene pair counts', async () => {
    const source = input(gb('AAAAAATAA', 'GOOD') + gb('ATGNNNTAA', 'AMBIGUOUS')
      + gb('ATGAAATAA', 'PSEUDO', undefined, '                     /pseudo\n')
      + gb('ATGAAATAA', 'PARTIAL', '<1..9')
      + gb('ATGAAATAA', 'MISMATCH', undefined, '                     /translation="MP"\n'));
    await assert.rejects(createCodonReferencePairCensus(source, metadata), /cannot be counted/);
    const paired = await createCodonReferencePairCensus(source, { ...metadata, unavailable: 'exclude' });
    assert.deepEqual(nonzero(paired.pairCounts), { AAAAAA: 1 });
    assert.equal(paired.corpus.summary.countedCds, 1); assert.equal(paired.corpus.summary.excludedMappedCds, 4);
    for (let index = 0; index < paired.genes.length; index++) {
      if (paired.corpus.genes[index].status === 'excluded') assert.deepEqual([paired.genes[index].senseCodons, paired.genes[index].pairs], [0, 0]);
    }
    const q = query(['AAAAAATAA']);
    const scored = await createReferenceCodonPairExperiment(q.genome, q.sequence, serializeAnalysisRecord(paired.corpus.record));
    assert.equal(scored.analysis.referenceCorpus.summary.excludedMappedCds, 4);
    assert.equal(scored.analysis.referenceCorpus.genes.filter(row => row.status === 'excluded' && row.pairs === 0).length, 4);
    assert(scored.analysis.referenceCorpus.sources.every(source => source.contentId.length > 0));
  });
});

describe('source-derived reference CPS and query CPB', () => {
  it('matches independent codon, amino-acid and adjacent-pair expectations', async () => {
    // Source Lys codons are AAA=3, AAG=2 and KK pairs total 3.
    // E(AAA-AAA)=3*(3/5)^2=27/25; E(AAA-AAG)=E(AAG-AAA)=18/25.
    const result = await experiment(), byPair = new Map(result.analysis.pairs.map(row => [row.pair, row]));
    assert.equal(result.analysis.reference.counts.AAA, 3); assert.equal(result.analysis.reference.counts.AAG, 2);
    close(byPair.get('AAAAAA')!.expected, 27 / 25); close(byPair.get('AAAAAA')!.cps, Math.log(25 / 27));
    close(byPair.get('AAAAAG')!.expected, 18 / 25); close(byPair.get('AAAAAG')!.cps, Math.log(25 / 18));
    close(byPair.get('AAGAAA')!.expected, 18 / 25); close(byPair.get('AAGAAA')!.cps, Math.log(25 / 18));
    assert.equal(byPair.get('AAAAAA')!.observed, 1);
    const expected = (Math.log(25 / 27) + Math.log(25 / 18)) / 2;
    close(result.analysis.genes[0].cpb, expected); close(result.analysis.summary.cpb, expected);
    assert.deepEqual(result.analysis.genes[0].pairCounts, { AAAAAA: 1, AAAAAG: 1 });
    assert.deepEqual(result.analysis.referenceCoverage, { senseCodons: 6, sensePairs: 3, observedPairTypes: 3,
      supportedPairTypes: 3, totalPairTypes: 3721 });
    assert.equal(result.record.fields.geneScores.kind, 'sequence-score');
    assert.deepEqual(result.record.fields.referencePairs.coverage, { available: 3, total: 3721, unit: 'records' });
    assert.deepEqual(result.record.fields.referenceCorpus.coverage, { available: 3, total: 3, unit: 'genes' });
  });

  it('distinguishes a finite zero score, observed-zero pairs, absent marginals and absent amino-acid pairs', async () => {
    const scored = await experiment(), find = (pair: string) => scored.analysis.pairs.find(row => row.pair === pair)!;
    assert.deepEqual({ ...find('AAGAAG'), expected: 12 / 25 }, { pair: 'AAGAAG', aminoAcids: 'KK', observed: 0, expected: 12 / 25,
      cps: null, status: 'unobserved-pair' });
    close(find('AAGAAG').expected, 12 / 25);
    assert.deepEqual(find('ATGAAA'), { pair: 'ATGAAA', aminoAcids: 'MK', observed: 0, expected: null,
      cps: null, status: 'missing-marginal' });
    assert.deepEqual(find('GCTAAA'), { pair: 'GCTAAA', aminoAcids: 'AK', observed: 0, expected: 0,
      cps: null, status: 'missing-amino-acid-pair' });
    const source = await createCodonReferenceCorpus(input(gb('ATGAAATAA')), metadata), q = query(['ATGAAATAA']);
    const zero = await createReferenceCodonPairExperiment(q.genome, q.sequence, serializeAnalysisRecord(source.record));
    assert.equal(zero.analysis.genes[0].cpb, 0); assert.equal(zero.analysis.genes[0].status, 'scored');
    assert.equal(zero.analysis.pairs.find(row => row.pair === 'ATGAAA')!.cps, 0);
    assert.equal(zero.record.fields.pooledCpb.kind, 'sequence-score');
  });

  it('never reports a partial-coverage gene mean and pools only fully supported genes by their pair counts', async () => {
    const q = query(['AAAAAAAAGTAA', 'AAGAAATAA', 'AAAAAGAAGTAA', 'ATGAAATAA', 'GCTAAATAA', 'AAATAA']);
    const result = await createReferenceCodonPairExperiment(q.genome, q.sequence, await lysineReference());
    const { genes, summary } = result.analysis;
    assert.deepEqual(genes.map(row => row.status), ['scored', 'scored', 'unavailable', 'unavailable', 'unavailable', 'unavailable']);
    assert.equal(genes[2].cpb, null); assert.equal(genes[2].scoredPairs, 1); assert.equal(genes[2].unavailablePairs, 1);
    assert.deepEqual(genes[2].missingPairs, { AAGAAG: 1 });
    assert.equal(genes[3].scoredPairs, 0); assert.match(genes[3].reasons.join(' '), /codon marginal/);
    assert.match(genes[4].reasons.join(' '), /amino-acid pair/);
    assert.equal(genes[5].eligiblePairs, 0); assert.match(genes[5].reasons.join(' '), /two adjacent sense codons/);
    assert.deepEqual({ ...summary, cpb: null }, { cpb: null, totalGenes: 6, validatedGenes: 6, scoredGenes: 2,
      eligiblePairs: 7, coveredPairs: 4, scoredPairs: 3, unavailablePairs: 3 });
    close(summary.cpb, (Math.log(25 / 27) + 2 * Math.log(25 / 18)) / 3);
  });

  it('supports zero pair exposure without converting an empty corpus distribution into perfect adaptation', async () => {
    const source = await createCodonReferenceCorpus(input(gb('AAATAA')), metadata), q = query(['AAAAAATAA']);
    const result = await createReferenceCodonPairExperiment(q.genome, q.sequence, serializeAnalysisRecord(source.record));
    assert.equal(result.analysis.referenceCoverage.sensePairs, 0); assert.equal(result.analysis.referenceCoverage.supportedPairTypes, 0);
    assert.equal(result.analysis.summary.cpb, null); assert.equal(result.analysis.summary.scoredPairs, 0);
    assert.equal(result.record.fields.pooledCpb.kind, 'unavailable');
    assert.equal(result.analysis.pairs.find(row => row.pair === 'AAAAAA')!.status, 'missing-amino-acid-pair');
  });

  it('uses literal codon meanings for alternative initiators across joined, reverse, circular and phased CDS', async () => {
    const declaration = '                     /translation="MK"\n';
    const source = await createCodonReferenceCorpus(input(gb('GTGAAGTAA', 'SOURCE', undefined, declaration)), metadata);
    for (const text of [
      gb('GTGAAGTAA', 'FORWARD', undefined, declaration),
      gb(rc('GTGAAGTAA'), 'REVERSE', 'complement(1..9)', declaration),
      gb('GTGCCCAAGTAA', 'JOINED', 'join(1..3,7..12)', declaration),
      gb('AAGTAAGGGGTG', 'CIRCLE', 'join(10..12,1..6)', declaration, 11, 'circular'),
      gb('AGTGAAGTAA', 'PHASED', undefined, '                     /codon_start=2\n                     /translation="VK"\n'),
    ]) {
      const imported = (await importLocalGenomes(input(text))).genomes[0];
      const result = await createReferenceCodonPairExperiment(referenceGenomeFromPhage(imported.phage), imported.sequence, serializeAnalysisRecord(source.record));
      assert.deepEqual(result.analysis.genes[0].pairCounts, { GTGAAG: 1 });
      assert.equal(result.analysis.genes[0].cpb, 0);
      assert.deepEqual(result.analysis.pairs.find(row => row.pair === 'GTGAAG'),
        { pair: 'GTGAAG', aminoAcids: 'VK', observed: 1, expected: 1, cps: 0, status: 'scored' });
      assert(result.record.fields.geneScores.limitations.some(limit => limit.includes('initiation-specific Met')));
    }
  });

  it('reconstructs code-specific sense reassignments under all supported NCBI tables', async () => {
    for (const [code, codon, aminoAcid] of [[1, 'TGG', 'W'], [11, 'TGG', 'W'], [4, 'TGA', 'W'], [15, 'TAG', 'Q'], [25, 'TGA', 'G']] as const) {
      const sequence = `ATG${codon}TAA`, text = gb(sequence, `CODE${code}`, undefined, `                     /translation="M${aminoAcid}"\n`, code);
      const source = await createCodonReferenceCorpus(input(text), { ...metadata, geneticCode: code });
      const imported = (await importLocalGenomes(input(text))).genomes[0];
      const result = await createReferenceCodonPairExperiment(referenceGenomeFromPhage(imported.phage), imported.sequence, serializeAnalysisRecord(source.record));
      assert.deepEqual(result.analysis.genes[0].pairCounts, { ['ATG' + codon]: 1 });
      assert.equal(result.analysis.genes[0].cpb, 0); assert.equal(result.analysis.referenceCoverage.sensePairs, 1);
      assert.equal(result.analysis.pairs.find(row => row.pair === 'ATG' + codon)!.aminoAcids, 'M' + aminoAcid);
      if (code !== 11) {
        const mismatched = referenceGenomeFromPhage(imported.phage); mismatched.genes[0].qualifiers = { transl_table: 11 };
        const unavailable = await createReferenceCodonPairExperiment(mismatched, imported.sequence, serializeAnalysisRecord(source.record));
        assert.equal(unavailable.analysis.genes[0].status, 'unavailable'); assert.equal(unavailable.analysis.genes[0].eligiblePairs, 0);
        assert.match(unavailable.analysis.genes[0].reasons.join(' '), /differs from the declared corpus table/);
      }
    }
  });

  it('counts through a GFF3 phase-spanning join and replays its exact embedded source', async () => {
    const annotation: GenomeInput = { name: 'joined.gff3', text: [
      '##gff-version 3', 'REF\tsynthetic\tCDS\t1\t4\t.\t+\t0\tID=coding;transl_table=11',
      'REF\tsynthetic\tCDS\t9\t13\t.\t+\t2\tID=coding;transl_table=11', '##FASTA', '>REF', 'ATGAGGGGAATAA', '',
    ].join('\n') };
    const source = await createCodonReferenceCorpus(annotation, metadata), imported = (await importLocalGenomes(annotation)).genomes[0];
    assert.equal(source.record.method.version, '3');
    const result = await createReferenceCodonPairExperiment(referenceGenomeFromPhage(imported.phage), imported.sequence, serializeAnalysisRecord(source.record));
    assert.deepEqual(result.analysis.genes[0].pairCounts, { ATGAAA: 1 }); assert.equal(result.analysis.genes[0].cpb, 0);
    assert.equal(result.analysis.genes[0].segments.length, 2);
    assert.deepEqual(await replayReferenceCodonPairExperiment(serializeAnalysisRecord(result.record)), result);
  });
});

describe('query transcript validation and immutable evidence', () => {
  it('does not invent query pairs from pseudo, partial, recoded, ambiguous or conflicting CDS', async () => {
    const q = query(Array(11).fill('ATGAAATAA'));
    q.genome.genes[1].qualifiers = { transl_table: 11, pseudo: '' };
    q.genome.genes[2].qualifiers = { transl_table: 11, _partial: true };
    q.genome.genes[3].qualifiers = { transl_table: 11, ribosomal_slippage: '' };
    q.genome.genes[4].qualifiers = { transl_table: 11, translation: 'MP' };
    q.genome.genes[5].qualifiers = { transl_table: 11, _location: 'join(46..48,49..54)' };
    q.genome.genes[6].qualifiers = { transl_table: 11, _segments: [{ start: 54, end: 60, strand: '+' }, { start: 57, end: 63, strand: '+' }] };
    q.genome.genes[7].qualifiers = { transl_table: 11, _segments: [{ start: 63, end: 66, strand: '+' }, { start: 66, end: 72, strand: '-' }] };
    q.genome.genes[8].qualifiers = { transl_table: 11, codon_start: 2 };
    q.sequence = q.sequence.slice(0, 84) + 'NNN' + q.sequence.slice(87);
    q.genome.genes[10].type = 'tRNA';
    const source = await createCodonReferenceCorpus(input(gb('ATGAAATAA')), metadata);
    const result = await createReferenceCodonPairExperiment(q.genome, q.sequence, serializeAnalysisRecord(source.record));
    assert.equal(result.analysis.summary.totalGenes, 10); assert.equal(result.analysis.summary.validatedGenes, 1);
    assert.equal(result.analysis.summary.scoredGenes, 1);
    assert(result.analysis.genes.slice(1).every(row => row.cpb === null && row.eligiblePairs === 0
      && Object.keys(row.pairCounts).length === 0 && row.reasons.length > 0));
    await assert.rejects(createReferenceCodonPairExperiment(q.genome, q.sequence, serializeAnalysisRecord(source.record), { geneIds: [11] }), /explicit coding annotation/);
  });

  it('does not count untyped or duplicate annotations, and an excluded predecessor cannot own a valid locus', async () => {
    const q = query(['ATGAAATAA']);
    q.genome.genes[0].id = 2;
    q.genome.genes.unshift({ ...q.genome.genes[0], id: 1, qualifiers: { transl_table: 11, pseudo: '' } });
    q.genome.genes.push({ ...q.genome.genes[1], id: 3 }, { ...q.genome.genes[1], id: 4, type: null });
    const source = await createCodonReferenceCorpus(input(gb('ATGAAATAA')), metadata);
    const result = await createReferenceCodonPairExperiment(q.genome, q.sequence, serializeAnalysisRecord(source.record));
    assert.equal(result.analysis.summary.totalGenes, 3); assert.equal(result.analysis.summary.scoredGenes, 1);
    assert.equal(result.analysis.genes.find(row => row.geneId === 3)!.eligiblePairs, 0);
    assert.match(result.analysis.genes.find(row => row.geneId === 3)!.reasons.join(' '), /Duplicate transcript/);
  });

  it('captures query annotations and options before hashing, including case-normalized deposited translation', async () => {
    const q = query(['atgaaataa']); q.genome.genes[0].qualifiers!.translation = 'mK';
    const options = { geneIds: [1] }, original = structuredClone(q.genome);
    const source = await createCodonReferenceCorpus(input(gb('ATGAAATAA')), metadata);
    const pending = createReferenceCodonPairExperiment(q.genome, q.sequence, serializeAnalysisRecord(source.record), options);
    q.genome.genes[0].qualifiers!.pseudo = ''; options.geneIds.push(999);
    const result = await pending;
    assert.equal(result.analysis.genes[0].cpb, 0);
    assert.deepEqual(result.record.parameters.geneIds, [1]);
    assert.deepEqual(result.record.inputs.find(row => row.id === 'annotations')!.data, original);
    assert.equal(result.record.inputs.find(row => row.id === 'genome')!.data, 'atgaaataa');
  });

  it('rejects count-only references and rehashed source inventions instead of inferring adjacency', async () => {
    const source = await createCodonReferenceCorpus(lysineSource(), metadata), q = query(['AAAAAATAA']);
    await assert.rejects(createReferenceCodonPairExperiment(q.genome, q.sequence, exportCodonCorpusReference(source)), /Count-only references do not retain adjacent codons/);
    const forged = structuredClone(source.record);
    (forged.fields.reference.value as unknown as { counts: Record<string, number> }).counts.AAA = 999;
    await assert.rejects(createReferenceCodonPairExperiment(q.genome, q.sequence, serializeAnalysisRecord(await createAnalysisRecord(forged))), /Recomputed source corpus/);
    const unchecked = { ...source.record, hidden: 'not bound by old envelope checksums' };
    await assert.rejects(createReferenceCodonPairExperiment(q.genome, q.sequence, JSON.stringify(unchecked)), /Recomputed source corpus/);
  });

  it('fresh replay binds source counts, output coverage, method evidence and every canonical field', async () => {
    const result = await experiment();
    assert.deepEqual(await replayReferenceCodonPairExperiment(serializeAnalysisRecord(result.record)), result);
    for (const mutation of ['counts', 'cpb', 'coverage', 'label', 'parameter', 'source']) {
      const forged = structuredClone(result.record);
      if (mutation === 'counts') (forged.fields.referencePairs.value as unknown as Array<{ observed: number }>)[0].observed = 999;
      if (mutation === 'cpb') forged.fields.pooledCpb.value = 123;
      if (mutation === 'coverage') (forged.fields.summary.value as { scoredGenes: number }).scoredGenes = 999;
      if (mutation === 'label') forged.fields.geneScores.label = 'A fabricated observation';
      if (mutation === 'parameter') forged.parameters.ignored = true;
      if (mutation === 'source') forged.inputs.find(row => row.id === 'annotations')!.description = 'Another alleged source';
      await assert.rejects(replayReferenceCodonPairExperiment(serializeAnalysisRecord(await createAnalysisRecord(forged))), /Recomputed|Unexpected/);
    }
    const wrongVersion = structuredClone(result.record); wrongVersion.method.version = '2';
    await assert.rejects(replayReferenceCodonPairExperiment(serializeAnalysisRecord(await createAnalysisRecord(wrongVersion))), /incompatible/);
    await assert.rejects(replayReferenceCodonPairExperiment(JSON.stringify({ ...result.record, ignored: true })), /Recomputed/);
  });

  it('rejects unsupported options and preflights sequence, annotation and joined expansion budgets', async () => {
    const reference = await lysineReference(), q = query(['AAAAAATAA']);
    for (const options of [{ geneIds: [] }, { geneIds: [1, 1] }, { geneIds: [NaN] }, { geneIds: [-1] }, { ignored: true }]) {
      await assert.rejects(createReferenceCodonPairExperiment(q.genome, q.sequence, reference, options as ReferenceCodonPairOptions));
    }
    await assert.rejects(createReferenceCodonPairExperiment(q.genome, q.sequence, reference, { geneIds: [999] }), /selected CDS/);
    await assert.rejects(createReferenceCodonPairExperiment(q.genome, 'A'.repeat(CODON_PAIR_REFERENCE_LIMITS.bases + 1), reference), /5,000,000/);
    const tooMany = structuredClone(q.genome);
    tooMany.genes = Array.from({ length: CODON_PAIR_REFERENCE_LIMITS.genes + 1 }, (_, i) => gene(i + 1, 0, 9));
    await assert.rejects(createReferenceCodonPairExperiment(tooMany, q.sequence, reference), /20,000/);
    const segments = structuredClone(q.genome);
    segments.genes[0].qualifiers!._segments = Array.from({ length: 1001 }, () => ({ start: 0, end: 9, strand: '+' }));
    await assert.rejects(createReferenceCodonPairExperiment(segments, q.sequence, reference), /1,000-segment/);
    const repeated = query(['ATG'.repeat(20000)]);
    repeated.genome.genes = Array.from({ length: 417 }, (_, i) => gene(i + 1, 0, 60000));
    await assert.rejects(createReferenceCodonPairExperiment(repeated.genome, repeated.sequence, reference), /25,000,000/);
  });

  it('exports observed zeros and unavailable scores distinctly alongside all count tables', async () => {
    const result = await experiment('AAAAAGAAGTAA'), tsv = exportReferenceCodonPairTable(result);
    const zeroPair = tsv.split('\n').find(line => line.startsWith('AAGAAG\tKK\t'))!.split('\t');
    assert.deepEqual(zeroPair.slice(0, 3), ['AAGAAG', 'KK', '0']); close(Number(zeroPair[3]), 0.48);
    assert.deepEqual(zeroPair.slice(4), ['NA', 'unobserved-pair']);
    assert(tsv.includes('GCTAAA\tAK\t0\t0\tNA\tmissing-amino-acid-pair'));
    assert(tsv.includes('ATGAAA\tMK\t0\tNA\tNA\tmissing-marginal'));
    assert(tsv.includes('1\tgene 1\tunavailable\tNA'));
    assert(tsv.includes('# Query pair counts\n')); assert(tsv.includes('# Reference CDS\n')); assert(tsv.includes('# Reference sources\n'));
    assert(tsv.includes('start_0_based\tend_exclusive\tstrand\tgenetic_code\tcodon_start\ttranscript_segments_json'));
    assert(tsv.includes(result.analysis.referenceCorpus.resultId));
  });

  it('shields textual spreadsheet formulas while preserving a negative numeric score', async () => {
    const q = query(['AAAAAATAA']); q.genome.genes[0].name = '=HYPERLINK("example")';
    const source = await createCodonReferenceCorpus(lysineSource(), { ...metadata, citation: '+1+1' });
    const result = await createReferenceCodonPairExperiment(q.genome, q.sequence, serializeAnalysisRecord(source.record));
    const tsv = exportReferenceCodonPairTable(result);
    assert(tsv.includes("\t'=HYPERLINK(\"example\")\tscored\t-"));
    assert(tsv.includes("\t'+1+1\t"));
    const pair = tsv.split('\n').find(line => line.startsWith('AAAAAA\tKK\t'))!.split('\t');
    assert(Number(pair[4]) < 0); assert(!pair[4].startsWith("'"));
  });
});
