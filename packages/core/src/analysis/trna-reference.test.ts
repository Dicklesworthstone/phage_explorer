import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import type { GeneInfo } from '../types';
import { createAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';
import { importLocalGenomes, type GenomeInput } from '../genome-import';
import { referenceGenomeFromPhage, type ReferenceCodonGenome } from './codon-reference';
import { createReferenceTrnaExperiment, exportReferenceTrnaTable, parseTrnaReference,
  replayReferenceTrnaExperiment, TRNA_REFERENCE_LIMITS, type TrnaReference } from './trna-reference';

// Literal standard-code census, independent of the production codon table.
// The three stops and Met/ATG are absent; Trp/TGG remains eligible.
const CODONS = (`TTT TTC TTA TTG TCT TCC TCA TCG TAT TAC TGT TGC TGG
CTT CTC CTA CTG CCT CCC CCA CCG CAT CAC CAA CAG CGT CGC CGA CGG
ATT ATC ATA ACT ACC ACA ACG AAT AAC AAA AAG AGT AGC AGA AGG
GTT GTC GTA GTG GCT GCC GCA GCG GAT GAC GAA GAG GGT GGC GGA GGG`).split(/\s+/);
function reference(policy: TrnaReference['zeroWeightPolicy'] = 'unavailable'): TrnaReference {
  const codons: TrnaReference['decoding']['codons'] = Object.fromEntries(CODONS.map(codon => [codon, []]));
  codons.AAA = [{ trnaId: 'lys-UUU', efficiency: 1 }];
  codons.AAG = [{ trnaId: 'lys-UUU', efficiency: 0.25 }, { trnaId: 'lys-CUU', efficiency: 0.5 }];
  return { format: 'phage-explorer-trna-reference', version: 1, name: 'Hand-derived tAI reference', organism: 'Synthetic numerical control',
    geneticCode: 11, source: { citation: 'Invented integer counts for an independent arithmetic oracle; no host or expression claim',
      version: 'fixture-1', units: 'gene-copies', copyNumberDefinition: 'Explicit counts per synthetic isoacceptor; null denotes unavailable counts' },
    isoacceptors: [{ id: 'lys-UUU', anticodon: 'UUU', aminoAcid: 'K', geneCopies: 4 },
      { id: 'lys-CUU', anticodon: 'CUU', aminoAcid: 'K', geneCopies: 2 }],
    decoding: { citation: 'Explicit synthetic efficiencies for the arithmetic control, not inferred wobble biology', version: 'fixture-1', codons },
    zeroWeightPolicy: policy };
}
function gene(id: number, startPos: number, endPos: number, qualifiers: Record<string, unknown> = {}): GeneInfo {
  return { id, startPos, endPos, strand: '+', type: 'CDS', name: `gene ${id}`, locusTag: null, product: null,
    qualifiers: { transl_table: 11, ...qualifiers } };
}
function query(sequences = ['ATGAAAAAGTAA']): { genome: ReferenceCodonGenome; sequence: string } {
  let offset = 0;
  const genes = sequences.map((sequence, index) => {
    const row = gene(index + 1, offset, offset + sequence.length); offset += sequence.length; return row;
  });
  return { genome: { id: -1, name: 'Private synthetic query', accession: 'QUERY', source: 'local', genes }, sequence: sequences.join('') };
}
const gb = (sequence: string, location = `1..${sequence.length}`, qualifiers = '', topology = 'linear') =>
  `LOCUS       QUERY ${sequence.length} bp DNA ${topology}\nACCESSION   QUERY\nFEATURES             Location/Qualifiers\n` +
  `     CDS             ${location}\n                     /locus_tag="query"\n                     /transl_table=11\n${qualifiers}` +
  `ORIGIN\n        1 ${sequence}\n//\n`;
const rc = (dna: string) => dna.split('').reverse().map(base => ({ A: 'T', T: 'A', G: 'C', C: 'G' })[base]).join('');
function close(actual: number | null, expected: number): void {
  assert.notEqual(actual, null); assert(Math.abs(actual! - expected) < 1e-12, `${actual} differs from ${expected}`);
}
async function experiment(sequences = ['ATGAAAAAGTAA'], ref = reference()) {
  const q = query(sequences); return createReferenceTrnaExperiment(q.genome, q.sequence, JSON.stringify(ref));
}
async function rehash(record: AnalysisRecord): Promise<AnalysisRecord> {
  return createAnalysisRecord({ method: record.method, inputs: record.inputs.map(({ sha256: _sha256, ...input }) => input),
    parameters: record.parameters, seed: record.seed, references: record.references, fields: record.fields });
}

describe('supplied tRNA copy and decoding reference', () => {
  it('requires explicit units, definitions, citations and bounded valid recognition data', () => {
    assert.equal(CODONS.length, 60); assert.equal(new Set(CODONS).size, 60);
    assert.equal(parseTrnaReference(JSON.stringify(reference())).source.units, 'gene-copies');
    const changes: Array<(value: any) => void> = [
      value => { value.format = 'phage-explorer-codon-reference'; },
      value => { value.geneticCode = 4; }, value => { value.geneticCode = '11'; },
      value => { value.source.units = 'counts-per-million'; }, value => { delete value.source.copyNumberDefinition; },
      value => { value.source.citation = ''; }, value => { value.decoding.version = ''; },
      value => { delete value.zeroWeightPolicy; }, value => { value.zeroWeightPolicy = 'pseudocount'; },
      value => { value.isoacceptors[0].geneCopies = -1; }, value => { value.isoacceptors[0].geneCopies = 1.5; },
      value => { value.isoacceptors[0].geneCopies = '4'; }, value => { value.isoacceptors[0].anticodon = 'TTT'; },
      value => { value.isoacceptors[0].aminoAcid = 'Lys'; }, value => { value.isoacceptors[1].id = value.isoacceptors[0].id; },
      value => { value.isoacceptors[0].geneCopies = Number.MAX_SAFE_INTEGER; value.isoacceptors[1].geneCopies = 1; },
      value => { value.decoding.codons.AAA[0].trnaId = 'unlisted'; },
      value => { value.decoding.codons.AAA.push({ ...value.decoding.codons.AAA[0] }); },
      value => { value.decoding.codons.AAA[0].efficiency = 1.1; }, value => { value.decoding.codons.AAA[0].efficiency = -0.1; },
      value => { delete value.decoding.codons.AAA[0].efficiency; }, value => { value.decoding.codons.AAA[0].efficiency = null; },
      value => { value.decoding.codons.AAA[0].efficiency = '0.5'; },
      value => { value.decoding.codons.TTT = [{ trnaId: 'lys-UUU', efficiency: 1 }]; },
      value => { value.decoding.codons.ATG = []; }, value => { value.decoding.codons.TGA = []; },
      value => { value.decoding.codons.aaa = []; }, value => { value.decoding.codons.AAN = []; },
      value => { value.decoding.codons.AAA = null; }, value => { value.invented = true; },
    ];
    for (const change of changes) { const value = reference(); change(value); assert.throws(() => parseTrnaReference(JSON.stringify(value))); }
    assert.throws(() => parseTrnaReference(' '.repeat(TRNA_REFERENCE_LIMITS.bytes + 1)), /512 KiB/);
    const oversized = reference(); oversized.isoacceptors = Array.from({ length: 1025 }, (_, i) => ({ ...oversized.isoacceptors[0], id: `t${i}` }));
    assert.throws(() => parseTrnaReference(JSON.stringify(oversized)), /1,024/);
  });

  it('retains asserted anticodon orientation without guessing a wobble matrix', async () => {
    const ref = reference(); ref.isoacceptors[0].anticodon = 'AAA';
    const result = await experiment(undefined, ref);
    // An explicit same-amino-acid supplied mapping remains the authority;
    // the sequence label does not silently synthesize or change recognition.
    close(result.analysis.summary.tai, Math.SQRT1_2);
    assert.equal(result.analysis.reference.isoacceptors.find(row => row.id === 'lys-UUU')!.anticodon, 'AAA');
    assert(result.record.fields.geneScores.limitations.some(value => value.includes('No host identity, anticodon recognition')));
  });
});

describe('independently derived tAI weights and complete-reference coverage', () => {
  it('sums explicit isoacceptor contributions and matches the hand-calculated geometric mean', async () => {
    const ref = reference();
    // Unused Met copies never enter the 60-codon maximum, regardless of size.
    ref.isoacceptors.push({ id: 'met-CAU', anticodon: 'CAU', aminoAcid: 'M', geneCopies: 10000 });
    const result = await experiment(['ATGAAAATGAAGTAA'], ref), { analysis, record } = result;
    const aaa = analysis.weights.find(row => row.codon === 'AAA')!, aag = analysis.weights.find(row => row.codon === 'AAG')!;
    assert.deepEqual([aaa.absoluteWeight, aaa.relativeWeight, aaa.status], [4, 1, 'weighted']);
    assert.deepEqual([aag.absoluteWeight, aag.relativeWeight, aag.status], [2, 0.5, 'weighted']);
    assert.deepEqual(aag.contributions.map(row => row.weight), [1, 1]);
    close(analysis.genes[0].tai, Math.SQRT1_2); close(analysis.summary.tai, Math.SQRT1_2);
    assert.deepEqual(analysis.genes[0].codonCounts, { AAA: 1, AAG: 1 });
    assert.equal(analysis.genes[0].initiatorCodons, 1); assert.equal(analysis.genes[0].methionineCodons, 1); assert.equal(analysis.genes[0].stopCodons, 1);
    assert.equal(analysis.referenceCoverage.totalCodons, 60); assert.equal(analysis.referenceCoverage.knownCodons, 60);
    assert.equal(analysis.referenceCoverage.scoredCodons, 2); assert.equal(analysis.referenceCoverage.maxAbsoluteWeight, 4);
    assert.equal(record.fields.pooledTai.kind, 'sequence-score'); assert.equal(record.fields.pooledTai.units, 'dimensionless');
    assert.equal(record.references.find(row => row.id === 'supplied-trna-copy-census')!.version, 'fixture-1');
  });

  it('distinguishes explicit zero recognition, reported zero copies and optional geometric-mean imputation', async () => {
    const noImputation = await experiment(['ATGTTTTAA']);
    assert.equal(noImputation.analysis.genes[0].tai, null); assert.equal(noImputation.analysis.genes[0].unavailableCodons, 1);
    assert.equal(noImputation.analysis.weights.find(row => row.codon === 'TTT')!.status, 'zero-unavailable');
    assert.match(noImputation.analysis.genes[0].reasons.join(' '), /explicit zero/);
    const ref = reference('geometric-mean');
    ref.isoacceptors.push({ id: 'phe-GAA', anticodon: 'GAA', aminoAcid: 'F', geneCopies: 0 });
    ref.decoding.codons.TTC = [{ trnaId: 'phe-GAA', efficiency: 1 }];
    const imputed = await experiment(['ATGTTTTTCTAA'], ref);
    close(imputed.analysis.referenceCoverage.zeroReplacement, Math.SQRT1_2);
    close(imputed.analysis.summary.tai, Math.SQRT1_2);
    assert.equal(imputed.analysis.genes[0].zeroReplacedCodons, 2); assert.equal(imputed.analysis.summary.zeroReplacedCodons, 2);
    for (const codon of ['TTT', 'TTC']) {
      const weight = imputed.analysis.weights.find(row => row.codon === codon)!;
      assert.equal(weight.absoluteWeight, 0); assert.equal(weight.status, 'zero-replaced'); close(weight.relativeWeight, Math.SQRT1_2);
    }
    assert.equal(imputed.analysis.referenceCoverage.scoredCodons, 60);
  });

  it('withholds all normalized scores if any of the 60 decoding rows is missing, including unconsumed codons', async () => {
    const ref = reference('geometric-mean'); delete ref.decoding.codons.TGC;
    const result = await experiment(undefined, ref), coverage = result.analysis.referenceCoverage;
    assert.equal(coverage.mappedCodons, 59); assert.equal(coverage.knownCodons, 59); assert.equal(coverage.scoredCodons, 0);
    assert.deepEqual(coverage.missingCodons, ['TGC']); assert.equal(coverage.maxAbsoluteWeight, null); assert.equal(coverage.zeroReplacement, null);
    assert.equal(result.analysis.weights.find(row => row.codon === 'TGC')!.status, 'missing-decoding');
    assert.equal(result.analysis.weights.find(row => row.codon === 'AAA')!.absoluteWeight, 4);
    assert.equal(result.analysis.weights.find(row => row.codon === 'AAA')!.relativeWeight, null);
    assert.equal(result.analysis.summary.tai, null); assert.equal(result.analysis.summary.scoredCodons, 0);
    assert.match(result.analysis.genes[0].reasons.join(' '), /even when the missing codon is absent/);
    assert.match(coverage.reasons.join(' '), /complete 60-codon/);
  });

  it('keeps null consumed counts unknown and does not confuse an unconsumed unknown isoacceptor with missing normalization', async () => {
    const ref = reference('geometric-mean');
    ref.isoacceptors.push({ id: 'unused', anticodon: 'GAA', aminoAcid: 'F', geneCopies: null });
    close((await experiment(undefined, ref)).analysis.summary.tai, Math.SQRT1_2);
    ref.decoding.codons.TTT = [{ trnaId: 'unused', efficiency: 0 }];
    const result = await experiment(undefined, ref);
    assert.deepEqual(result.analysis.referenceCoverage.missingCopyNumberIds, ['unused']);
    assert.deepEqual(result.analysis.referenceCoverage.missingCodons, ['TTT']);
    assert.equal(result.analysis.weights.find(row => row.codon === 'TTT')!.status, 'missing-copy-number');
    assert.equal(result.analysis.summary.tai, null);
  });

  it('does not turn an all-zero reference into perfect adaptation under either policy', async () => {
    for (const policy of ['geometric-mean', 'unavailable'] as const) {
      const ref = reference(policy); ref.isoacceptors.forEach(row => { row.geneCopies = 0; });
      const result = await experiment(undefined, ref);
      assert.equal(result.analysis.referenceCoverage.knownCodons, 60); assert.equal(result.analysis.referenceCoverage.maxAbsoluteWeight, 0);
      assert.equal(result.analysis.referenceCoverage.normalized, false); assert.equal(result.analysis.referenceCoverage.zeroReplacement, null);
      assert.equal(result.analysis.summary.tai, null); assert.equal(result.record.fields.pooledTai.kind, 'unavailable');
      assert.match(result.analysis.genes[0].reasons.join(' '), /All absolute tRNA weights are zero/);
    }
  });

  it('pools fully supported genes by eligible codon exposure and retains incomplete-gene coverage', async () => {
    const result = await experiment(['ATGAAAAAAAAGTAA', 'ATGAAGTAA', 'ATGAAATTTTAA']);
    const { genes, summary } = result.analysis;
    close(genes[0].tai, Math.pow(0.5, 1 / 3)); close(genes[1].tai, 0.5); assert.equal(genes[2].tai, null);
    assert.equal(genes[2].scoredCodons, 1); assert.equal(genes[2].unavailableCodons, 1);
    close(summary.tai, Math.SQRT1_2);
    assert.deepEqual({ ...summary, tai: null }, { tai: null, totalGenes: 3, validatedGenes: 3, scoredGenes: 2,
      eligibleCodons: 6, coveredCodons: 5, scoredCodons: 4, zeroReplacedCodons: 0, unavailableCodons: 1 });
  });

  it('keeps numeric underflow distinct from an explicit zero and never emits a false tAI of zero', async () => {
    const ref = reference('geometric-mean');
    ref.isoacceptors = [{ id: 'lys-UUU', anticodon: 'UUU', aminoAcid: 'K', geneCopies: 4 },
      { id: 'lys-CUU', anticodon: 'CUU', aminoAcid: 'K', geneCopies: 1 }];
    ref.decoding.codons.AAG = [{ trnaId: 'lys-CUU', efficiency: Number.MIN_VALUE }];
    const result = await experiment(undefined, ref), weight = result.analysis.weights.find(row => row.codon === 'AAG')!;
    assert.equal(weight.absoluteWeight, Number.MIN_VALUE); assert.equal(weight.relativeWeight, null);
    assert.equal(weight.status, 'weight-unrepresentable'); assert.equal(result.analysis.genes[0].tai, null);
    assert.match(result.analysis.genes[0].reasons.join(' '), /numeric range/);
    assert.match(result.analysis.referenceCoverage.reasons.join(' '), /smaller than the supported numeric range/);
    assert(result.analysis.referenceCoverage.zeroReplacement! > 0);
    assert(!serializeAnalysisRecord(result.record).includes('Infinity'));
  });

  it('also withholds a known-zero codon when the geometric-mean replacement is numerically unrepresentable', async () => {
    const ref = reference('geometric-mean');
    const meanings = 'FFLLSSSSYYCCW' + 'LLLLPPPPHHQQRRRR' + 'IIITTTTNNKKSSRR' + 'VVVVAAAADDEEGGGG';
    assert.equal(meanings.length, 60);
    ref.isoacceptors = [];
    for (const [index, codon] of CODONS.entries()) {
      if (codon === 'TTT') { ref.decoding.codons[codon] = []; continue; }
      const id = 't-' + codon;
      ref.isoacceptors.push({ id, anticodon: 'AAA', aminoAcid: meanings[index], geneCopies: codon === 'AAA' ? Number.MAX_SAFE_INTEGER - 60 : 1 });
      ref.decoding.codons[codon] = [{ trnaId: id, efficiency: codon === 'AAA' ? 1 : Number.MIN_VALUE }];
    }
    const result = await experiment(['ATGTTTTAA'], ref), weight = result.analysis.weights.find(row => row.codon === 'TTT')!;
    assert.equal(result.analysis.referenceCoverage.zeroReplacement, null); assert.equal(weight.absoluteWeight, 0);
    assert.equal(weight.status, 'weight-unrepresentable'); assert.equal(weight.relativeWeight, null);
    assert.equal(result.analysis.summary.tai, null);
  });
});

describe('exact annotated query transcripts', () => {
  it('preserves forward, reverse, joined and circular transcript counts and excludes alternative initiation codons', async () => {
    const declared = '                     /translation="mkk"\n';
    for (const text of [gb('GTGAAAAAGTAA', undefined, declared), gb(rc('GTGAAAAAGTAA'), 'complement(1..12)', declared),
      gb('GTGCCCAAAAAGTAA', 'join(1..3,7..15)', declared),
      gb('AAAAAGTAACCCGTG', 'join(13..15,1..9)', declared, 'circular')]) {
      const imported = (await importLocalGenomes({ name: 'query.gb', text })).genomes[0];
      const result = await createReferenceTrnaExperiment(referenceGenomeFromPhage(imported.phage), imported.sequence, JSON.stringify(reference()));
      assert.deepEqual(result.analysis.genes[0].codonCounts, { AAA: 1, AAG: 1 });
      assert.equal(result.analysis.genes[0].initiatorCodons, 1); close(result.analysis.summary.tai, Math.SQRT1_2);
      assert.equal(result.analysis.genes[0].status, 'scored');
      assert(result.analysis.genes[0].segments.length > 0);
    }
  });

  it('retains codon_start and GFF3 phase without inventing an initiator for a phased transcript', async () => {
    const annotation: GenomeInput = { name: 'query.gb', text: gb('AGTGAAATAA', undefined,
      '                     /codon_start=2\n                     /translation="VK"\n') };
    const imported = (await importLocalGenomes(annotation)).genomes[0];
    const result = await createReferenceTrnaExperiment(referenceGenomeFromPhage(imported.phage), imported.sequence, JSON.stringify(reference('geometric-mean')));
    assert.deepEqual(result.analysis.genes[0].codonCounts, { GTG: 1, AAA: 1 });
    assert.equal(result.analysis.genes[0].initiatorCodons, 0); assert.equal(result.analysis.genes[0].codonStart, 2);
    close(result.analysis.summary.tai, Math.pow(0.5, 1 / 4));
    const gff: GenomeInput = { name: 'joined.gff3', text: [
      '##gff-version 3', 'QUERY\tsynthetic\tCDS\t1\t4\t.\t+\t0\tID=joined;transl_table=11',
      'QUERY\tsynthetic\tCDS\t9\t16\t.\t+\t2\tID=joined;transl_table=11',
      '##FASTA', '>QUERY', 'ATGACCCCAAAAGTAA', '',
    ].join('\n') };
    const gffImported = (await importLocalGenomes(gff)).genomes[0];
    const gffResult = await createReferenceTrnaExperiment(referenceGenomeFromPhage(gffImported.phage), gffImported.sequence, JSON.stringify(reference()));
    assert.deepEqual(gffResult.analysis.genes[0].codonCounts, { AAA: 1, AAG: 1 });
    close(gffResult.analysis.summary.tai, Math.SQRT1_2);
    assert.equal((await replayReferenceTrnaExperiment(serializeAnalysisRecord(gffResult.record))).record.resultId, gffResult.record.resultId);
  });

  it('excludes invalid annotations as whole genes, ignores non-CDS, and deduplicates identical coding geometry', async () => {
    const q = query(['ATGAAAAAGTAA', 'ATGNNNTAA', 'ATGAAATAA', 'ATGAAATAA', 'ATGAAATAA', 'ATGAAATAA', 'ATGTAATTCTAA', 'ATGAAA']);
    q.genome.genes[2].qualifiers!.pseudo = '';
    q.genome.genes[3].qualifiers!._partial = true;
    q.genome.genes[4].qualifiers!.translation = 'MP';
    q.genome.genes[5].qualifiers!.transl_except = '(pos:4..6,aa:Sec)';
    q.genome.genes[7].endPos--;
    q.genome.genes.push({ ...q.genome.genes[0], id: 20, name: 'Duplicate' }, { ...q.genome.genes[0], id: 21, type: 'gene' });
    const result = await createReferenceTrnaExperiment(q.genome, q.sequence, JSON.stringify(reference()));
    assert.equal(result.analysis.genes.length, 9); assert.equal(result.analysis.summary.scoredGenes, 1);
    assert.equal(result.analysis.summary.validatedGenes, 1);
    for (const row of result.analysis.genes.slice(1)) { assert.equal(row.eligibleCodons, 0); assert.equal(row.tai, null); assert(row.reasons.length); }
    assert.match(result.analysis.genes.find(row => row.geneId === 20)!.reasons.join(' '), /Duplicate transcript/);
    close(result.analysis.summary.tai, Math.SQRT1_2);
  });

  it('supports equivalent table 1/11 elongation meanings while rejecting recodings and invalid CDS selection', async () => {
    const q = query(); q.genome.genes[0].qualifiers = {};
    const standard = await createReferenceTrnaExperiment(q.genome, q.sequence, JSON.stringify(reference()));
    close(standard.analysis.summary.tai, Math.SQRT1_2); assert.equal(standard.analysis.genes[0].geneticCode, 1);
    const table1 = reference(); table1.geneticCode = 1; q.genome.genes[0].qualifiers.transl_table = 11;
    close((await createReferenceTrnaExperiment(q.genome, q.sequence, JSON.stringify(table1))).analysis.summary.tai, Math.SQRT1_2);
    q.genome.genes[0].qualifiers.transl_table = 4;
    const recoded = await createReferenceTrnaExperiment(q.genome, q.sequence, JSON.stringify(table1));
    assert.equal(recoded.analysis.genes[0].tai, null); assert.match(recoded.analysis.genes[0].reasons.join(' '), /Unsupported translation table/);
    for (const value of [{ geneIds: [] }, { geneIds: [1, 1] }, { geneIds: [2] }, { geneIds: [0] }, { fabricated: true }]) {
      await assert.rejects(createReferenceTrnaExperiment(q.genome, q.sequence, JSON.stringify(table1), value as any));
    }
    q.genome.genes[0].type = 'tRNA';
    await assert.rejects(createReferenceTrnaExperiment(q.genome, q.sequence, JSON.stringify(table1)), /No explicit CDS/);
  });

  it('returns unavailable for initiator/Met-only CDS and preserves lower-case base coordinates', async () => {
    const empty = await experiment(['ATGATGTAA']);
    assert.equal(empty.analysis.genes[0].eligibleCodons, 0); assert.equal(empty.analysis.genes[0].tai, null);
    assert.match(empty.analysis.genes[0].reasons.join(' '), /No eligible codons/);
    const q = query(); q.sequence = q.sequence.toLowerCase();
    close((await createReferenceTrnaExperiment(q.genome, q.sequence, JSON.stringify(reference()))).analysis.summary.tai, Math.SQRT1_2);
    await assert.rejects(createReferenceTrnaExperiment(q.genome, 'ATGßAAAAAGTAA', JSON.stringify(reference())), /IUPAC/);
  });
});

describe('portable tRNA reference evidence', () => {
  it('captures exact original reference text and freezes caller mutations before asynchronous hashing', async () => {
    const q = query(), referenceText = JSON.stringify(reference(), null, 2) + '\n', options = { geneIds: [1] };
    const pending = createReferenceTrnaExperiment(q.genome, q.sequence, referenceText, options);
    q.genome.name = 'Mutated'; q.genome.genes[0].endPos = 3; options.geneIds[0] = 99;
    const result = await pending;
    assert.equal(result.record.inputs.find(input => input.id === 'reference')!.data, referenceText);
    assert.equal((result.record.inputs.find(input => input.id === 'annotations')!.data as any).name, 'Private synthetic query');
    assert.deepEqual(result.record.parameters, { geneIds: [1] }); close(result.analysis.summary.tai, Math.SQRT1_2);
    const saved = serializeAnalysisRecord(result.record), replayed = await replayReferenceTrnaExperiment(saved);
    assert.equal(serializeAnalysisRecord(replayed.record), saved);
    assert.deepEqual(replayed.analysis, result.analysis);
  });

  it('rejects validly rehashed false scores, weights, provenance and method descriptions', async () => {
    const result = await experiment();
    const changes: Array<(value: AnalysisRecord) => void> = [
      value => { value.fields.pooledTai.value = 0.99; },
      value => { (value.fields.geneScores.value as any)[0].tai = 0.99; },
      value => { (value.fields.referenceWeights.value as any)[0].relativeWeight = 0.99; },
      value => { value.references[0].description = 'Unsupported evidence claim'; },
      value => { value.inputs[0].description = 'An altered input provenance description'; },
      value => { value.method.implementation = 'A different implementation'; },
    ];
    for (const change of changes) {
      const forged = structuredClone(result.record); change(forged);
      await assert.rejects(replayReferenceTrnaExperiment(serializeAnalysisRecord(await rehash(forged))), /Recomputed tRNA/);
    }
  });

  it('changes result identity when copies, decoding, policy, selection or exact source text changes', async () => {
    const base = await experiment(), ids = new Set<string>([base.record.resultId]);
    for (const change of [
      (ref: TrnaReference) => { ref.isoacceptors[0].geneCopies = 8; },
      (ref: TrnaReference) => { ref.decoding.codons.AAG[0].efficiency = 0.5; },
      (ref: TrnaReference) => { ref.zeroWeightPolicy = 'geometric-mean'; },
      (ref: TrnaReference) => { ref.source.version = 'fixture-2'; },
    ]) { const ref = reference(); change(ref); ids.add((await experiment(undefined, ref)).record.resultId); }
    const q = query();
    ids.add((await createReferenceTrnaExperiment(q.genome, q.sequence, JSON.stringify(reference(), null, 2))).record.resultId);
    ids.add((await createReferenceTrnaExperiment(q.genome, q.sequence, JSON.stringify(reference()), { geneIds: [1] })).record.resultId);
    assert.equal(ids.size, 7);
  });

  it('exports transcript counts, all weights, source definitions and explicit missingness without spreadsheet formulas', async () => {
    const q = query(), ref = reference('geometric-mean');
    q.genome.genes[0].name = '=HYPERLINK("x")'; ref.name = '@unsafe';
    const result = await createReferenceTrnaExperiment(q.genome, q.sequence, JSON.stringify(ref)), tsv = exportReferenceTrnaTable(result);
    assert(tsv.includes("'@unsafe")); assert(tsv.includes("'=HYPERLINK"));
    assert(tsv.includes('anticodon_rna_5to3')); assert(tsv.includes('gene-copies')); assert(tsv.includes('segments_json'));
    assert(tsv.includes('AAA\tK\t4\t1\tweighted')); assert(tsv.includes('AAG\tK\t2\t0.5\tweighted'));
    assert(tsv.includes('TTT\tF\t0\t')); assert(tsv.includes('zero-replaced'));
    assert(tsv.includes('# Explicit decoding contributions')); assert(tsv.includes('AAG\tlys-CUU\t2\t0.5\t1'));
    assert(tsv.includes(result.record.resultId)); assert(tsv.endsWith('\n'));
    const unknown = reference(); delete unknown.decoding.codons.TTT;
    assert(exportReferenceTrnaTable(await experiment(undefined, unknown)).includes('TTT\tF\tNA\tNA\tmissing-decoding'));
  });
});
