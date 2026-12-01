import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { createAnalysisRecord, serializeAnalysisRecord } from '../analysis-result';
import { replayAnalysisRecord } from '../analysis-replay';
import { createGff3GenomeInput, exportLocalGenomeBundle, importLocalGenomes, isAnnotatedGenomeSource } from '../genome-import';
import { createGenomeCdsExperiment } from '../genome-cds-export';
import { createCdsConsequenceExperiment, replayCdsConsequenceExperiment } from './cds-consequences';
import { createAnnotatedAlignmentPangenome, replayAlignmentPangenome } from './alignment-pangenome';
import { createCodonReferenceCorpus, replayCodonReferenceCorpus } from './codon-reference-corpus';
import { createReferenceCodonExperiment, inspectCodonReferenceInput, referenceCodonMethod,
  referenceGenomeFromPhage, replayReferenceCodonExperiment } from './codon-reference';

const source = (sequence: string, code = 11, id = 'REF') => ({ name: id + '.gff3', text:
  `##gff-version 3\n${id}\tsynthetic\tCDS\t1\t${sequence.length}\t.\t+\t0\tID=coding;transl_table=${code}\n##FASTA\n>${id}\n${sequence}\n` });
const metadata = { name: 'Synthetic corpus', organism: 'Synthetic', citation: 'Independent sequence control', version: '1' };
const alignment = (reference: string, query: string) => ({ name: 'Synthetic aligned pair', source: 'local' as const,
  sequences: [{ id: 'ref', description: '', sequence: reference }, { id: 'query', description: '', sequence: query }] });
const graphInput = (reference: string, query: string) => ({ ...alignment(reference, query),
  format: 'phage-explorer-pangenome' as const, version: 1 as const });

describe('embedded-FASTA GFF3 scientific workflows', () => {
  it('replays paired named annotation and sequence sources through CDS, pangenome and reference-codon consumers', async () => {
    const annotation = { name: 'separate.gff3', text: '\uFEFF##gff-version 3\r\n'
      + 'REF\ttool\tCDS\t1\t4\t.\t+\t0\tID=coding;transl_table=11\r\n'
      + 'REF\ttool\tCDS\t9\t13\t.\t+\t2\tID=coding;transl_table=11\r\n' };
    const sequence = { name: 'separate.fna', text: '\uFEFF>REF original description\r\nATGAGGGGAATAA\r\n' };
    const input = createGff3GenomeInput(annotation, sequence), genome = (await importLocalGenomes(input)).genomes[0];
    const exported = await createGenomeCdsExperiment(input);
    assert.equal(exported.result.rows[0].cds, 'ATGAAATAA'); assert.equal(exported.result.rows[0].protein, 'MK*');
    const graph = await createAnnotatedAlignmentPangenome(graphInput(genome.sequence, 'ATGAGGGGAGTAA'),
      { referenceId: 'ref', alignment: 'provided' }, input);
    assert.deepEqual(graph.cds.consequences.map(row => [row.queryCds, row.queryProtein, row.effects]), [['ATGAAGTAA', 'MK*', ['synonymous']]]);
    assert.deepEqual(graph.record.inputs.find(value => value.id === 'annotation')?.data, input);
    const corpus = await createCodonReferenceCorpus(input, { ...metadata, geneticCode: 11 });
    assert.equal(corpus.reference.counts.AAA, 1); assert.equal(corpus.reference.counts.ATG, 1); assert.equal(corpus.reference.counts.TAA, 1);
    assert.deepEqual(JSON.parse((corpus.record.inputs[0].data as { text: string }).text), { format: 'phage-explorer-gff3-source', version: 1, annotation, sequence });
    const cai = await createReferenceCodonExperiment(referenceGenomeFromPhage(genome.phage), genome.sequence, serializeAnalysisRecord(corpus.record));
    assert.equal(cai.analysis.summary.cai, 1);
    for (const experiment of [exported, graph, graph.cds, corpus, cai]) {
      assert.deepEqual((await replayAnalysisRecord(serializeAnalysisRecord(experiment.record))).record, experiment.record);
    }
  });

  it('carries a phase-spanning joined CDS through DNA/protein exports, consequences, pangenome and replay', async () => {
    // The first row contributes ATGA, the second AATAA. Its phase 2 finishes
    // the interrupted AAA codon; those two bases must not be trimmed away.
    const annotation = { name: 'joined.gff3', text: '\ufeff' + [
      '##gff-version 3',
      'REF\tsynthetic\tCDS\t1\t4\t.\t+\t0\tID=coding;transl_table=11',
      'REF\tsynthetic\tCDS\t9\t13\t.\t+\t2\tID=coding;transl_table=11',
      '##FASTA', '>REF', 'ATGAGGGGAATAA', '',
    ].join('\r\n') };
    const imported = await importLocalGenomes(annotation), genome = imported.genomes[0];
    assert(isAnnotatedGenomeSource(genome.phage));
    const bundle = exportLocalGenomeBundle(imported.genomes);
    const restored = (await importLocalGenomes({ name: 'portable.json', text: bundle })).genomes[0];
    assert.deepEqual(restored, genome);
    assert.deepEqual(restored.original, annotation);
    const exported = await createGenomeCdsExperiment(restored.original);
    assert.equal(exported.result.source.format, 'gff3');
    assert.equal(exported.result.rows[0].cds, 'ATGAAATAA');
    assert.equal(exported.result.rows[0].protein, 'MK*');
    assert.equal(exported.result.summary.proteinsAvailable, 1);
    assert.deepEqual((await replayAnalysisRecord(serializeAnalysisRecord(exported.record))).record, exported.record);

    const input = graphInput(genome.sequence, 'ATGAGGGGAGTAA');
    const pangenome = await createAnnotatedAlignmentPangenome(input, { referenceId: 'ref', alignment: 'provided' }, annotation);
    assert.equal(pangenome.record.method.version, '8');
    assert.equal(pangenome.cds.record.method.version, '3');
    assert.deepEqual(pangenome.cds.genes.map(gene => [gene.cds, gene.protein]), [['ATGAAATAA', 'MK*']]);
    assert.deepEqual(pangenome.cds.consequences.map(row => [row.queryCds, row.queryProtein, row.effects]),
      [['ATGAAGTAA', 'MK*', ['synonymous']]]);
    assert.deepEqual(pangenome.record.inputs.find(input => input.id === 'annotation')?.data, annotation);
    assert.deepEqual(await replayAlignmentPangenome(serializeAnalysisRecord(pangenome.record)), pangenome);
    assert.deepEqual((await replayAnalysisRecord(serializeAnalysisRecord(pangenome.cds.record))).record, pangenome.cds.record);
    assert.deepEqual((await replayAnalysisRecord(serializeAnalysisRecord(pangenome.record))).record, pangenome.record);

    await assert.rejects(createCdsConsequenceExperiment(alignment('ATGAGGGGAGTAA', genome.sequence), annotation,
      { referenceId: 'ref', terminalGaps: 'missing' }), /exactly match/);
    const forged = structuredClone(pangenome.cds.record);
    (forged.fields.consequences.value as unknown as typeof pangenome.cds.consequences)[0].queryProtein = 'MP*';
    await assert.rejects(replayCdsConsequenceExperiment(serializeAnalysisRecord(await createAnalysisRecord(forged))), /differ/);
  });

  for (const code of [11, 15] as const) {
    it(`recounts original GFF3 CDS before reference-relative CAI under table ${code}`, async () => {
      // Four copies of the major synonymous codon and one minor give weights
      // 1 and 1/4. A query containing each once therefore has CAI sqrt(1/4).
      const major = code === 11 ? 'AAA' : 'CAG', minor = code === 11 ? 'AAG' : 'TAG';
      const corpusSource = source('ATG' + major.repeat(4) + minor + 'TAA', code, 'CORPUS');
      const corpus = await createCodonReferenceCorpus(corpusSource, { ...metadata, geneticCode: code });
      assert.equal(corpus.record.method.version, '3');
      assert.equal(corpus.reference.counts[major], 4); assert.equal(corpus.reference.counts[minor], 1);
      assert.equal(corpus.reference.counts.ATG, 1); assert.equal(corpus.reference.counts.TAA, 1);
      assert.equal(corpus.summary.codons, 7); assert.equal(corpus.summary.terminalStops, 1);
      assert.deepEqual(await replayCodonReferenceCorpus(serializeAnalysisRecord(corpus.record)), corpus);
      const referenceText = serializeAnalysisRecord(corpus.record);
      const replay = await replayAnalysisRecord(referenceText);
      assert.deepEqual(replay.record, corpus.record); assert.deepEqual(replay.formats, ['json']);
      const inspected = inspectCodonReferenceInput(referenceText);
      assert.deepEqual(inspected, { geneticCode: code, sourceBacked: true, gff3: true });
      const query = (await importLocalGenomes(source('ATG' + major + minor + 'TAA', code, 'QUERY'))).genomes[0];
      const result = await createReferenceCodonExperiment(referenceGenomeFromPhage(query.phage), query.sequence, referenceText);
      assert.equal(result.analysis.summary.cai, .5);
      assert.equal(result.record.method.version, code === 11 ? '5' : '6');
      assert.deepEqual(result.record.method, referenceCodonMethod(code, true, true));
      assert.deepEqual(await replayReferenceCodonExperiment(serializeAnalysisRecord(result.record)), result);
      assert.deepEqual((await replayAnalysisRecord(serializeAnalysisRecord(result.record))).record, result.record);
      assert(result.record.fields.geneScores.limitations[0].includes('GFF3'));

      const recoded = await createCdsConsequenceExperiment(alignment(query.sequence, 'ATG' + major + major + 'TAA'), query.original,
        { referenceId: 'ref', terminalGaps: 'missing' });
      assert.equal(recoded.record.method.version, '3');
      assert.deepEqual(recoded.consequences[0].effects, ['synonymous']);
      assert.equal(recoded.consequences[0].queryProtein, code === 11 ? 'MKK*' : 'MQQ*');
      assert.deepEqual(await replayCdsConsequenceExperiment(serializeAnalysisRecord(recoded.record)), recoded);
      const forged = structuredClone(corpus.record);
      (forged.fields.reference.value as unknown as typeof corpus.reference).counts[major] = 5;
      await assert.rejects(replayCodonReferenceCorpus(serializeAnalysisRecord(await createAnalysisRecord(forged))), /differ/);
      await assert.rejects(replayAnalysisRecord(serializeAnalysisRecord(await createAnalysisRecord(forged))), /differ/);
    });
  }

  it('retains previously published GenBank record identities across all extended pipelines', async () => {
    // Captured before adding GFF3. These bind the complete method, original
    // source, parameters, references and numerical results, not just a label.
    const identities = {
      11: ['ca517b7394a153f778a4bfa2162a1d6f9d15f297b366b46acc2a281dfc7c68f2',
        '6f3911f47218a854cace19afef41e297d7dca34225080efba351cb603e2694bc',
        'e057992cc20021673c91e0917d63c002996771c9a46a329d9523d9c25b770981',
        '9994dcd71b610b01456c1d9d7f222e9177765dde606c63d07b7027d700b599d2'],
      15: ['e8199b1be5350cf3c66f11344f21fb838516aec746323981e99d96bf76f44636',
        '587fb4323932aa1a6c3980bf906d184c0bbacfa6228a945cdb12cedec50180c1',
        '6acbd6432714c287cd443bd344f0fc6c422408166df452ec2faeffc69d309caf',
        '8abf49aa673296ca0d6677b1d1b3f4c5af605297a371157e32037f500a10fe0b'],
    };
    for (const code of [11, 15] as const) {
      const sequence = code === 11 ? 'ATGAAAAAGTAA' : 'ATGTAGTAA';
      const input = { name: 'reference.gb', text: `LOCUS       REF ${sequence.length} bp DNA linear\nACCESSION   REF\nFEATURES             Location/Qualifiers\n     CDS             1..${sequence.length}\n                     /transl_table=${code}\nORIGIN\n        1 ${sequence}\n//\n` };
      const corpus = await createCodonReferenceCorpus(input, { ...metadata, geneticCode: code });
      const pair = alignment(sequence, code === 11 ? 'ATGAAAAAATAA' : 'ATGCAATAA');
      const cds = await createCdsConsequenceExperiment(pair, input, { referenceId: 'ref', terminalGaps: 'missing' });
      const graph = await createAnnotatedAlignmentPangenome({ ...pair, format: 'phage-explorer-pangenome', version: 1 },
        { referenceId: 'ref', alignment: 'provided' }, input);
      const genome = (await importLocalGenomes(input)).genomes[0];
      const cai = await createReferenceCodonExperiment(referenceGenomeFromPhage(genome.phage), genome.sequence,
        serializeAnalysisRecord(corpus.record));
      assert.deepEqual([corpus, cds, graph, cai].map(result => result.record.resultId), identities[code]);
      assert.deepEqual((await replayAnalysisRecord(serializeAnalysisRecord(corpus.record))).record, corpus.record);
    }
  });
});
