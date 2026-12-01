import { describe, expect, it } from 'bun:test';
import { gzipSync } from 'node:zlib';
import { exportLocalGenomeBundle, GENOME_IMPORT_LIMITS, importLocalGenomes } from '../../../core/src/genome-import';
import { extractGeneSequence } from '../../../core/src/analysis/codon-pair-adaptation';
import { readLocalFileBytes } from '../utils/fileSystem';
import { executeGenomeImportRequest } from './genome-import.worker';

const GENBANK = `LOCUS       PRIVATE_GZIP             18 bp    DNA     circular
DEFINITION  Private α gzip fixture.
ACCESSION   PRIVATE_GZIP
FEATURES             Location/Qualifiers
     CDS             complement(join(1..6,13..18))
                     /locus_tag="reverse_join"
                     /codon_start=2
ORIGIN
        1 acgtttggggggccatga
//
`;

async function decode(file: File) {
  const bytes = await readLocalFileBytes(file, GENOME_IMPORT_LIMITS.bytes, new AbortController().signal);
  return executeGenomeImportRequest({ type: 'decode', name: file.name, bytes });
}

describe('local genome file worker', () => {
  it('decodes gzip GenBank for review and preserves exact source and joined CDS through export/reimport', async () => {
    const original = '\ufeff' + GENBANK.replaceAll('\n', '\r\n');
    const file = new File([gzipSync(original)], 'private.gb.gz');
    const decoded = await decode(file);
    expect(decoded).toEqual({ type: 'decoded', input: { name: 'private.gb.gz', text: original } });
    if (decoded.type !== 'decoded') throw new Error('Expected preview only');
    const progress: number[][] = [];
    const parsed = await executeGenomeImportRequest({ type: 'parse', input: decoded.input }, (completed, total) => progress.push([completed, total]));
    if (parsed.type !== 'result') throw new Error('Expected parsed records');
    const genome = parsed.result.genomes[0];
    expect(genome.sequence).toBe('ACGTTTGGGGGGCCATGA');
    expect(genome.phage.localGenome?.topology).toBe('circular');
    expect(genome.phage.genes).toHaveLength(1);
    // RC(CCATGA) + RC(ACGTTT), then codon_start=2, independently gives this transcript.
    expect(extractGeneSequence(genome.phage.genes[0], genome.sequence)).toBe('CATGGAAACGT');
    expect(genome.original).toEqual(decoded.input);
    expect(progress).toEqual([[1, 1]]);
    const bundle = exportLocalGenomeBundle(parsed.result.genomes);
    expect(JSON.parse(bundle).inputs).toEqual([{ name: 'private.gb.gz', text: original }]);
    const reopened = await importLocalGenomes({ name: 'portable.json', text: bundle });
    expect(reopened.genomes).toEqual(parsed.result.genomes);
  });

  it('accepts gzip multi-record FASTA and ordinary text through the same explicit preview/parse boundary', async () => {
    const text = '>FIRST [topology=linear]\nACGTRYN\n>SECOND β\nTTNNAA\n';
    for (const file of [new File([text], 'two.fa'), new File([gzipSync(text)], 'two.fa.gz')]) {
      const decoded = await decode(file);
      if (decoded.type !== 'decoded') throw new Error('Expected decoded source');
      expect(decoded.input).toEqual({ name: file.name, text });
      const parsed = await executeGenomeImportRequest({ type: 'parse', input: decoded.input });
      if (parsed.type !== 'result') throw new Error('Expected parsed records');
      expect(parsed.result.genomes.map(genome => genome.sequence)).toEqual(['ACGTRYN', 'TTNNAA']);
      expect(parsed.result.genomes.map(genome => genome.phage.localGenome?.topology)).toEqual(['linear', 'unknown']);
    }
    const invalid = await decode(new File([gzipSync('not a genome')], 'review-before-parsing.fa.gz'));
    expect(invalid.type).toBe('decoded');
    if (invalid.type !== 'decoded') throw new Error('Expected decoded source');
    await expect(executeGenomeImportRequest({ type: 'parse', input: invalid.input })).rejects.toThrow();
  });

  it('decodes and reparses GFF3 CDS with their complete source through the browser import boundary', async () => {
    const text = '\ufeff##gff-version 3\r\n'
      + 'REF\tsynthetic\tCDS\t1\t4\t.\t+\t0\tID=joined;transl_table=11\r\n'
      + 'REF\tsynthetic\tCDS\t9\t13\t.\t+\t2\tID=joined;transl_table=11\r\n'
      + '##FASTA\r\n>REF\r\nATGAGGGGAATAA\r\n';
    const decoded = await decode(new File([gzipSync(text)], 'private.gff3.gz'));
    expect(decoded).toEqual({ type: 'decoded', input: { name: 'private.gff3.gz', text } });
    if (decoded.type !== 'decoded') throw new Error('Expected decoded source');
    const parsed = await executeGenomeImportRequest({ type: 'parse', input: decoded.input });
    if (parsed.type !== 'result') throw new Error('Expected parsed records');
    const genome = parsed.result.genomes[0];
    expect(genome.phage.localGenome?.format).toBe('gff3');
    expect(genome.original).toEqual(decoded.input);
    expect(extractGeneSequence(genome.phage.genes[0], genome.sequence)).toBe('ATGAAATAA');
    const reopened = await importLocalGenomes({ name: 'portable.json', text: exportLocalGenomeBundle(parsed.result.genomes) });
    expect(reopened.genomes).toEqual(parsed.result.genomes);
  });

  it('binds separate gzip GFF3 and FASTA only on explicit paired parse and preserves both original files', async () => {
    const annotation = '\ufeff##gff-version 3\r\n'
      + 'REF\ttool\tCDS\t1\t4\t.\t+\t0\tID=joined;transl_table=11\r\n'
      + 'REF\ttool\tCDS\t9\t13\t.\t+\t2\tID=joined;transl_table=11\r\n';
    const sequence = '\ufeff>REF complete source\r\nATGAGGGGAATAA\r\n';
    const gff = await decode(new File([gzipSync(annotation)], 'annotations α.gff3.gz'));
    const fasta = await decode(new File([gzipSync(sequence)], 'genomic β.fna.gz'));
    if (gff.type !== 'decoded' || fasta.type !== 'decoded') throw new Error('Expected separate decoded inputs');
    expect(gff.input.text).toBe(annotation); expect(fasta.input.text).toBe(sequence);
    await expect(executeGenomeImportRequest({ type: 'parse', input: gff.input })).rejects.toThrow(/explicitly paired FASTA/);
    const progress: number[][] = [];
    const paired = await executeGenomeImportRequest({ type: 'parse-pair', annotation: gff.input, sequence: fasta.input },
      (completed, total) => progress.push([completed, total]));
    if (paired.type !== 'result') throw new Error('Expected parsed pair');
    const genome = paired.result.genomes[0];
    expect(genome.phage.localGenome?.format).toBe('gff3');
    expect(genome.phage.genes).toHaveLength(1);
    expect(extractGeneSequence(genome.phage.genes[0], genome.sequence)).toBe('ATGAAATAA');
    expect(JSON.parse(genome.original.text)).toEqual({ format: 'phage-explorer-gff3-source', version: 1,
      annotation: { name: 'annotations α.gff3.gz', text: annotation }, sequence: { name: 'genomic β.fna.gz', text: sequence } });
    expect(progress).toEqual([[1, 1]]);
    const reopened = await executeGenomeImportRequest({ type: 'parse', input: {
      name: 'portable.json', text: exportLocalGenomeBundle(paired.result.genomes),
    } });
    expect(reopened).toEqual(paired);
    await expect(executeGenomeImportRequest({ type: 'parse-pair', annotation: gff.input,
      sequence: { name: 'wrong.fna', text: '>different\nATGAGGGGAATAA\n' } })).rejects.toThrow(/no paired FASTA/);
    await expect(executeGenomeImportRequest({ type: 'parse-pair', annotation: {
      name: 'already-complete.gff3', text: annotation + '##FASTA\r\n' + sequence.slice(1),
    }, sequence: fasta.input })).rejects.toThrow(/must not also contain/);
    const recovered = await executeGenomeImportRequest({ type: 'parse-pair', annotation: gff.input, sequence: fasta.input });
    expect(recovered).toEqual(paired);
  });

  it('refuses damaged, oversized and malformed-UTF-8 gzip sources and can recover with a valid file', async () => {
    const valid = gzipSync('>PRIVATE_GZIP\nACGT\n');
    const corrupt = new Uint8Array(valid);
    corrupt[corrupt.length - 8] ^= 0xff; // Bad CRC must not yield accepted source text.
    for (const bytes of [valid.subarray(0, valid.length - 5), corrupt,
      gzipSync(new Uint8Array([0x3e, 0xff, 0x0a, 0x41])),
      gzipSync('A'.repeat(GENOME_IMPORT_LIMITS.bytes + 1))]) {
      await expect(decode(new File([bytes], 'rejected.fa.gz'))).rejects.toThrow();
    }
    const recovered = await decode(new File([valid], 'retry.fa.gz'));
    expect(recovered).toEqual({ type: 'decoded', input: { name: 'retry.fa.gz', text: '>PRIVATE_GZIP\nACGT\n' } });
  });
});
