import { describe, expect, test } from 'bun:test';
import { gzipSync } from 'node:zlib';
import { createGff3GenomeInput, decodeGenomeFile, exportLocalGenomeBundle, GENOME_IMPORT_LIMITS, getGeneMapSegments,
  importLocalGenomes, isAnnotatedGenomeSource, validateLocalGenomeInputLimits, type GenomeInput } from './genome-import';
import { extractCdsReferenceDna, reconstructCdsReference } from './analysis/cds-consequences';
import { createGenomeCdsExperiment, replayGenomeCdsExperiment } from './genome-cds-export';
import { serializeAnalysisRecord } from './analysis-result';

function row(start: number, end: number, phase: string | number, attributes = 'ID=cds',
  strand = '+', type = 'CDS', seqid = 'c'): string {
  return [seqid, 'tool', type, start, end, '.', strand, phase, attributes].join('\t');
}
function source(rows: string[], dna = 'ATGAAATAA', fasta = '>c'): GenomeInput {
  return { name: 'annotations.gff3', text: ['##gff-version 3', ...rows, '##FASTA', fasta, dna, ''].join('\n') };
}
async function imported(input: GenomeInput) { return (await importLocalGenomes(input)).genomes[0]; }
async function cds(input: GenomeInput) {
  const genome = await imported(input), gene = genome.phage.genes.find(item => item.type === 'CDS')!;
  expect(gene).toBeDefined();
  return { genome, gene, dna: extractCdsReferenceDna(gene, genome.sequence), reference: reconstructCdsReference(gene, genome.sequence) };
}

describe('separate GFF3 and FASTA sources', () => {
  test('maps by sequence ID, preserves both originals and reimports their bundle without invented source text', async () => {
    const annotation = { name: 'private α.gff3.gz', text: '\uFEFF' + ['##gff-version 3', '##sequence-region c 1 12',
      row(8, 12, 2, 'ID=joined;transl_table=11'), row(1, 4, 0, 'ID=joined;transl_table=11'),
      row(1, 9, 0, 'ID=reverse;transl_table=11', '-', 'CDS', 'other'), ''].join('\r\n') };
    const sequence = { name: 'genomic β.fna.gz', text: '\uFEFF>other reverse strand\r\nTTATTTCAT\r\n>c joined source\r\nATGACCCAATAA\r\n>unannotated\r\nACGT\r\n' };
    const originals = structuredClone({ annotation, sequence });
    const input = createGff3GenomeInput(annotation, sequence);
    annotation.text = 'changed after packaging'; sequence.name = 'changed.fna';
    const result = await importLocalGenomes(input);
    expect(result.genomes.map(genome => genome.phage.accession)).toEqual(['other', 'c', 'unannotated']);
    expect(result.genomes.map(genome => genome.phage.localGenome?.format)).toEqual(['gff3', 'gff3', 'gff3']);
    for (const genome of result.genomes) {
      expect(genome.original).toEqual(input);
      expect(JSON.parse(genome.original.text)).toEqual({ format: 'phage-explorer-gff3-source', version: 1, ...originals });
    }
    expect(reconstructCdsReference(result.genomes[0].phage.genes[0], result.genomes[0].sequence).protein).toBe('MK*');
    const joined = result.genomes[1];
    expect(extractCdsReferenceDna(joined.phage.genes[0], joined.sequence).cds).toBe('ATGAAATAA');
    expect(getGeneMapSegments(joined.phage.genes[0])).toEqual([{ start: 0, end: 4, strand: '+' }, { start: 7, end: 12, strand: '+' }]);
    expect(joined.phage.genes[0].qualifiers?._gff3).toMatchObject({ rows: [{ line: 3 }, { line: 4 }] });
    expect(result.genomes[2].warnings.join(' ')).toContain('No GFF3 annotations were supplied');
    const bundle = exportLocalGenomeBundle(result.genomes);
    expect(JSON.parse(bundle).inputs).toEqual([input]);
    expect((await importLocalGenomes({ name: 'portable.json', text: bundle })).genomes).toEqual(result.genomes);
  });

  test('decodes each gzip before pairing and binds both named sources to replayable CDS evidence', async () => {
    const annotation = await decodeGenomeFile(gzipSync('##gff-version 3\r\n' + row(1, 9, 0, 'ID=cds;transl_table=11') + '\r\n'), 'annotation.gff3.gz');
    const sequence = await decodeGenomeFile(gzipSync('\uFEFF>c\r\nATGAAATAA\r\n'), 'genomic.fna.gz');
    const input = createGff3GenomeInput(annotation, sequence), experiment = await createGenomeCdsExperiment(input);
    expect(experiment.result.rows[0].cds).toBe('ATGAAATAA');
    expect(experiment.result.rows[0].protein).toBe('MK*');
    expect(experiment.record.inputs[0].data).toEqual(input);
    expect(await replayGenomeCdsExperiment(serializeAnalysisRecord(experiment.record))).toEqual(experiment);
    const renamed = await createGenomeCdsExperiment(createGff3GenomeInput({ ...annotation, name: 'other.gff3.gz' }, sequence));
    expect(renamed.result.source.contentId).toBe(experiment.result.source.contentId);
    expect(renamed.record.resultId).not.toBe(experiment.record.resultId);
    const changed = await createGenomeCdsExperiment(createGff3GenomeInput(annotation, { ...sequence, text: sequence.text.replace('AAA', 'CCC') }));
    expect(changed.result.rows[0].protein).toBe('MP*');
    expect(changed.result.source.contentId).not.toBe(experiment.result.source.contentId);
    expect(changed.record.resultId).not.toBe(experiment.record.resultId);
  });

  test('refuses ambiguous sequence sources, unmatched identifiers and malformed source envelopes', async () => {
    const annotation = { name: 'a.gff3', text: '##gff-version 3\n' + row(1, 9, 0) + '\n' };
    const sequence = { name: 's.fna', text: '>c\nATGAAATAA\n' };
    const pair = JSON.parse(createGff3GenomeInput(annotation, sequence).text);
    const cases = [
      { ...pair, version: 2 }, { ...pair, extra: true }, { ...pair, annotation: { ...annotation, path: '/private' } },
      { ...pair, sequence: { ...sequence, name: '' } }, { ...pair, sequence: null },
      { ...pair, annotation: { ...annotation, text: annotation.text + '##FASTA\n' + sequence.text } },
      { ...pair, sequence: { ...sequence, text: '>C\nATGAAATAA\n' } },
      { ...pair, sequence: { ...sequence, text: sequence.text + sequence.text } },
      { ...pair, sequence: { ...sequence, text: '>c\nATGAAA\n' }, annotation: { ...annotation, text: '##gff-version 3\n##sequence-region c 1 9\n' } },
      { ...pair, annotation: { ...annotation, text: JSON.stringify(pair) } },
      { ...pair, sequence: { ...sequence, text: JSON.stringify(pair) } },
    ];
    for (const value of cases) await expect(importLocalGenomes({ name: 'invalid.json', text: JSON.stringify(value) })).rejects.toThrow();
    const nested = { name: 'nested.json', text: JSON.stringify({ format: 'phage-explorer-local-genomes', version: 1,
      inputs: [{ name: 'inner.json', text: JSON.stringify({ format: 'phage-explorer-local-genomes', version: 1, inputs: [sequence] }) }] }) };
    await expect(importLocalGenomes(nested)).rejects.toThrow('Nested input bundles');
    await expect(importLocalGenomes(annotation)).rejects.toThrow('explicitly paired FASTA');
  });

  test('retains aggregate source, serialized-envelope, record and base limits', () => {
    const annotation = { name: 'a.gff3', text: '##gff-version 3\n' };
    expect(() => createGff3GenomeInput(annotation, { name: 's.fa', text: 'A'.repeat(GENOME_IMPORT_LIMITS.bytes) })).toThrow('Combined GFF3 and FASTA');
    expect(() => createGff3GenomeInput({ ...annotation, text: '\n'.repeat(GENOME_IMPORT_LIMITS.bytes / 2) }, { name: 's.fa', text: '>c\nA' })).toThrow('Paired GFF3 source exceeds');
    const many = createGff3GenomeInput(annotation, { name: 'many.fa', text: Array.from({ length: 101 }, (_, i) => `>s${i}\nA\n`).join('') });
    expect(() => validateLocalGenomeInputLimits(many)).toThrow('1–100 records');
    const bases = createGff3GenomeInput(annotation, { name: 'long.fa', text: '>first\n' + 'A'.repeat(2_500_001) + '\n>second\n' + 'C'.repeat(2_500_000) });
    expect(() => validateLocalGenomeInputLimits(bases)).toThrow('5,000,000-base total');
  });

  test('preserves the published embedded-FASTA content and complete CDS result identities', async () => {
    // Frozen from ced9e2d before the external-source transport was introduced.
    const input = { name: 'old.gff3', text: '\uFEFF##gff-version 3\r\nc\ttool\tCDS\t1\t9\t.\t+\t0\tID=cds;transl_table=11\r\n##FASTA\r\n>c original description\r\nATGAAATAA\r\n' };
    const genome = await imported(input), experiment = await createGenomeCdsExperiment(input);
    expect(genome.phage.localGenome!.contentId).toBe('c8b5757299e6d59a698a53cb800919ef73a9573fbf6ee32ca5465be27d5ba73e');
    expect(experiment.record.resultId).toBe('32563124a9f9cd7cdcc5b732f87c49427761506361a0accae4c2b247a2319455');
  });
});

describe('native embedded-FASTA GFF3 import', () => {
  test('binds each seqid to its own FASTA record and preserves exact source through gzip and bundle export', async () => {
    const plain = source([row(1, 9, 0, 'ID=a;Name=first;product=capsid'),
      row(1, 9, 0, 'ID=b', '-', 'CDS', 'second%2Fcontig')], 'ATGAAATAA\n>second%2Fcontig\nTTATTTCAT\n>unannotated\nACGT');
    const text = '\uFEFF' + plain.text.replaceAll('\n', '\r\n');
    const input = await decodeGenomeFile(gzipSync(text), 'private.gff3.gz');
    const { genomes } = await importLocalGenomes(input);
    expect(genomes.map(genome => genome.phage.accession)).toEqual(['c', 'second/contig', 'unannotated']);
    expect(genomes.map(genome => genome.phage.localGenome?.format)).toEqual(['gff3', 'gff3', 'gff3']);
    expect(genomes.every(genome => genome.original.text === text && isAnnotatedGenomeSource(genome.phage))).toBe(true);
    expect(genomes[0].phage.genes[0]).toMatchObject({ name: 'first', product: 'capsid', startPos: 0, endPos: 9, strand: '+' });
    expect(genomes[1].phage.genes[0]).toMatchObject({ name: 'b', startPos: 0, endPos: 9, strand: '-' });
    expect(reconstructCdsReference(genomes[1].phage.genes[0], genomes[1].sequence).protein).toBe('MK*');
    expect(genomes[2].warnings.join(' ')).toContain('No GFF3 annotations');
    const restored = await importLocalGenomes({ name: 'portable.json', text: exportLocalGenomeBundle(genomes) });
    expect(restored.genomes).toEqual(genomes);
    expect(isAnnotatedGenomeSource((await imported({ name: 'bare.fa', text: '>c\nATGAAATAA' })).phage)).toBe(false);
    expect(isAnnotatedGenomeSource(undefined)).toBe(false);
  });

  test('decodes attributes after splitting lists, preserves repeated keys and keeps native metadata separate', async () => {
    const input = source([row(1, 9, 0, 'ID=cds%2C1;Name=coat%20protein;Note=first%3Bvalue,second%2Cvalue;Note=third;Alias=a+b,%CE%B1;Dbxref=DB:1%2C2;pseudo=false;partial=false;translation=MK')
      .replace('\ttool\t', '\ttool%20name\t').replace('\t.\t+\t', '\t1e-3\t+\t')]);
    const { gene, reference } = await cds(input);
    expect(gene.name).toBe('coat protein');
    expect(gene.qualifiers).toMatchObject({ ID: 'cds,1', Note: ['first;value', 'second,value', 'third'],
      Alias: ['a+b', 'α'], Dbxref: 'DB:1,2', codon_start: '1',
      _location: 'GFF3 line 2', _segments: [{ start: 0, end: 9, strand: '+' }],
      _gff3: { version: 1, id: 'cds,1', grouping: 'ID', parents: [], inherited: [],
        rows: [{ line: 2, seqid: 'c', source: 'tool name', type: 'CDS', start: 1, end: 9, score: '1e-3', strand: '+', phase: 0,
          attributes: { pseudo: 'false', partial: 'false', Note: ['first;value', 'second,value', 'third'] } }] } });
    expect(Object.hasOwn(gene.qualifiers!, 'pseudo')).toBe(false);
    expect(Object.hasOwn(gene.qualifiers!, 'partial')).toBe(false);
    expect(reference.protein).toBe('MK*');
  });

  test('same-ID plus and minus joins retain internal phase bases and reconstruct independently specified proteins', async () => {
    const fixtures = [
      { dna: 'ATGACCCAATAA', rows: [row(8, 12, 2), row(1, 4, 0)], segments: [
        { start: 0, end: 4, strand: '+' }, { start: 7, end: 12, strand: '+' }] },
      { dna: 'TTATTCCCTCAT', rows: [row(1, 5, 2, 'ID=cds', '-'), row(9, 12, 0, 'ID=cds', '-')], segments: [
        { start: 8, end: 12, strand: '-' }, { start: 0, end: 5, strand: '-' }] },
    ];
    for (const fixture of fixtures) {
      const result = await cds(source(fixture.rows, fixture.dna));
      expect(result.genome.phage.genes).toHaveLength(1);
      expect(getGeneMapSegments(result.gene)).toEqual(fixture.segments);
      expect(result.dna.cds).toBe('ATGAAATAA');
      expect(result.reference.protein).toBe('MK*');
      expect(result.reference.reasons).toEqual([]);
    }
  });

  test('initial phases 1 and 2 are removed once in transcript order on either strand, including a shorter first part', async () => {
    const fixtures = [
      { dna: 'CATCCGAAATAA', rows: [row(1, 3, 1), row(6, 12, 1)], offset: 2 },
      { dna: 'CCACCTGAAATAA', rows: [row(1, 3, 2), row(6, 13, 2)], offset: 3 },
      { dna: 'TTATTTCCCATG', rows: [row(1, 7, 1, 'ID=cds', '-'), row(10, 12, 1, 'ID=cds', '-')], offset: 2 },
      { dna: 'TTATTTCACCTGG', rows: [row(1, 8, 2, 'ID=cds', '-'), row(11, 13, 2, 'ID=cds', '-')], offset: 3 },
      { dna: 'CAACATGAAATAA', rows: [row(1, 1, 2), row(4, 13, 1)], offset: 3 },
    ];
    for (const fixture of fixtures) {
      const result = await cds(source(fixture.rows, fixture.dna));
      expect(result.gene.qualifiers?.codon_start).toBe(String(fixture.offset));
      expect(result.dna.cds).toBe('ATGAAATAA');
      expect(result.reference.protein).toBe('MK*');
      expect(result.reference.reasons).toEqual([]);
    }
  });

  test('a declared circular landmark permits one-wrap plus and minus CDS and parent-ordered joins', async () => {
    const landmark = row(1, 12, '.', 'ID=landmark;Is_circular=true', '.', 'region');
    const fixtures = [
      { dna: 'AAATAACCCATG', rows: [row(10, 18, 0)], segments: [{ start: 9, end: 12, strand: '+' }, { start: 0, end: 6, strand: '+' }] },
      { dna: 'TTTCATCCCTTA', rows: [row(10, 18, 0, 'ID=cds', '-')], segments: [{ start: 0, end: 6, strand: '-' }, { start: 9, end: 12, strand: '-' }] },
      { dna: 'AAATAACCCATG', rows: [row(10, 18, '.', 'ID=parent', '+', 'gene'),
        row(1, 6, 0, 'ID=cds;Parent=parent'), row(10, 12, 0, 'ID=cds;Parent=parent')],
        segments: [{ start: 9, end: 12, strand: '+' }, { start: 0, end: 6, strand: '+' }] },
      { dna: 'TTTCATCCCTTA', rows: [row(10, 18, '.', 'ID=parent', '-', 'gene'),
        row(10, 12, 0, 'ID=cds;Parent=parent', '-'), row(1, 6, 0, 'ID=cds;Parent=parent', '-')],
        segments: [{ start: 0, end: 6, strand: '-' }, { start: 9, end: 12, strand: '-' }] },
    ];
    for (const fixture of fixtures) {
      const result = await cds(source([landmark, ...fixture.rows], fixture.dna));
      expect(result.genome.phage.localGenome?.topology).toBe('circular');
      expect(result.genome.phage.genes.some(gene => gene.type === 'region')).toBe(false);
      expect(getGeneMapSegments(result.gene)).toEqual(fixture.segments);
      expect(result.dna.cds).toBe('ATGAAATAA');
      expect(result.reference.protein).toBe('MK*');
    }
  });

  test('explicit part ordering supports an otherwise ambiguous origin-spanning multipart CDS', async () => {
    const result = await cds(source([row(1, 12, '.', 'Is_circular=true', '.', 'region'),
      row(1, 6, 0, 'ID=cds;part=2/2'), row(10, 12, 0, 'ID=cds;part=1/2')], 'AAATAACCCATG'));
    expect(result.dna.cds).toBe('ATGAAATAA');
    expect(result.reference.protein).toBe('MK*');
  });

  test('distinct CDS IDs sharing a Parent remain alternative features, and forward Parent references resolve', async () => {
    const genome = await imported(source([row(1, 9, 0, 'ID=whole;Parent=gene'), row(4, 9, 0, 'ID=short;Parent=gene'),
      row(1, 9, '.', 'ID=gene', '+', 'gene')]));
    const coding = genome.phage.genes.filter(gene => gene.type === 'CDS');
    expect(coding).toHaveLength(2);
    expect(coding.map(gene => extractCdsReferenceDna(gene, genome.sequence).cds)).toEqual(['ATGAAATAA', 'AAATAA']);
    expect(coding.map(gene => gene.name)).toEqual(['whole', 'short']);
  });

  test('inherits only explicit genetic-code and exception evidence while preserving native flags', async () => {
    const recoded = await cds(source([row(1, 9, '.', 'ID=landmark;transl_table=11', '.', 'region'),
      row(1, 9, 0, 'ID=cds;transl_table=11')], 'GTGAAATAA'));
    expect(recoded.reference.protein).toBe('MK*');
    const inherited = await cds(source([row(1, 9, '.', 'ID=landmark;transl_table=11', '.', 'region'), row(1, 9, 0)], 'GTGAAATAA'));
    expect(inherited.reference).toMatchObject({ geneticCode: 11, protein: 'MK*' });
    expect(inherited.gene.qualifiers?._gff3).toMatchObject({ inherited: ['transl_table'] });
    for (const attrs of ['pseudo=true', 'pseudogene=unitary', 'exception=ribosomal%20slippage']) {
      const guarded = await cds(source([row(1, 9, '.', 'ID=gene;' + attrs, '+', 'gene'), row(1, 9, 0, 'ID=cds;Parent=gene;pseudo=false')]));
      expect(guarded.reference.protein).toBeNull();
      expect(guarded.reference.reasons.join(' ')).toMatch(/pseudo|exception/);
      expect(guarded.dna.cds).toBe('ATGAAATAA');
    }
  });

  test('explicit partial bounds follow biological strand and never become complete proteins', async () => {
    for (const strand of ['+', '-']) {
      for (const attribute of ['start_range=.,1', 'end_range=9,.']) {
        const result = await cds(source([row(1, 9, 0, 'ID=cds;' + attribute, strand)], strand === '+' ? 'ATGAAATAA' : 'TTATTTCAT'));
        const fivePrime = strand === '+' ? attribute.startsWith('start') : attribute.startsWith('end');
        expect(getGeneMapSegments(result.gene)[0]).toMatchObject(fivePrime ? { partial5Prime: true } : { partial3Prime: true });
        expect(result.dna.cds).toBe('ATGAAATAA');
        expect(result.reference.protein).toBeNull();
        expect(result.reference.reasons.join(' ')).toContain('incomplete');
      }
    }
    const unspecified = await cds(source([row(1, 9, 0, 'ID=cds;partial=true')]));
    expect(unspecified.reference.protein).toBeNull();
    expect(unspecified.reference.reasons.join(' ')).toContain('completeness is unspecified');
    const parentPartial = await cds(source([row(1, 9, '.', 'ID=gene;partial=true', '+', 'gene'), row(1, 9, 0, 'ID=cds;Parent=gene')]));
    expect(parentPartial.reference.protein).toBe('MK*');
  });

  test('retains unsupported CDS in exact source with explicit exclusion warnings', async () => {
    const cases = [
      { rows: [row(1, 4, 0), row(8, 12, 1)], dna: 'ATGACCCAATAA', reason: /Inconsistent CDS phase/ },
      { rows: [row(1, 9, 0, 'ID=cds;codon_start=2')], reason: /codon_start conflicts/ },
      { rows: [row(1, 9, 0, 'ID=cds;codon_start=1;codon_start=3')], reason: /codon_start conflicts/ },
      { rows: [row(1, 6, 0), row(4, 9, 0)], reason: /Overlapping/ },
      { rows: [row(1, 9, 0, 'ID=cds', '?')], reason: /Unknown or unstranded/ },
      { rows: [row(1, 9, 0, 'ID=cds;start_range=.,2')], reason: /Unsupported start_range/ },
      { rows: [row(1, 3, 0, 'ID=cds;part=1/2'), row(4, 9, 0, 'ID=cds')], reason: /part=X\/Y/ },
      { rows: [row(7, 15, 0)], reason: /explicit whole-sequence Is_circular/ },
      { rows: [row(10, 18, '.', 'ID=gene', '+', 'gene'), row(1, 6, 0, 'ID=cds;Parent=gene'),
        row(10, 12, 0, 'ID=cds;Parent=gene')], dna: 'AAATAACCCATG', reason: /explicit whole-sequence Is_circular/ },
      { rows: [row(1, 9, '.', 'Is_circular=true', '.', 'region'), row(7, 18, 0)], reason: /one complete sequence span/ },
      { rows: ['##sequence-region c 2 9', row(1, 9, 0)], reason: /sequence-region/ },
    ];
    for (const item of cases) {
      const input = source(item.rows, item.dna);
      const genome = await imported(input);
      expect(genome.phage.genes.filter(gene => gene.type === 'CDS')).toEqual([]);
      expect(genome.original).toEqual(input);
      expect(genome.warnings.join(' ')).toMatch(item.reason);
      expect(genome.warnings.some(warning => /^CDS .+excluded from the gene map/.test(warning))).toBe(true);
    }
    const ambiguous = await imported(source([row(1, 9, '.', 'ID=gene', '+', 'gene'),
      row(1, 3, 0, 'Parent=gene'), row(4, 9, 0, 'Parent=gene')]));
    expect(ambiguous.phage.genes.filter(gene => gene.type === 'CDS')).toEqual([]);
    expect(ambiguous.warnings.filter(warning => warning.includes('Multiple anonymous CDS'))).toHaveLength(2);
  });

  test('structural and annotation identity errors reject input before admitting genomes', async () => {
    const cases = [
      { input: { name: 'missing.gff3', text: '##gff-version 3\n' + row(1, 9, 0) }, reason: /##FASTA/ },
      { input: source([row(1, 9, 0, 'ID=cds', '+', 'CDS', 'absent')]), reason: /no embedded FASTA/ },
      { input: source([], 'ATGAAATAA\n>c\nATGAAATAA'), reason: /duplicate sequence/ },
      { input: source([row(1, 9, 0, 'ID=a;ID=b')]), reason: /ID must occur exactly once/ },
      { input: source([row(1, 3, 0), row(4, 9, 0, 'ID=cds', '-')]), reason: /consistent seqid, type, strand/ },
      { input: source([row(1, 9, 0, 'ID=cds;Parent=missing')]), reason: /Parent missing is not defined/ },
      { input: source([row(1, 9, 0, 'ID=cds;Parent=gene'), row(1, 9, '.', 'ID=gene;Parent=cds', '+', 'gene')]), reason: /cycle/ },
      { input: source([row(1, 9, 0, 'ID=cds;pseudo')]), reason: /tag=value/ },
      { input: source([row(1, 9, 0, 'ID=cds;Note=%QQ')]), reason: /percent escape/ },
      { input: source([row(1, 9, 0, 'ID=cds;Note=%FF')]), reason: /UTF-8/ },
      { input: source([row(1, 9, 0, 'ID=cds;pseudo=true;pseudo=false')]), reason: /consistently be true or false/ },
      { input: source([row(1, 9, 0, 'ID=cds;pseudo=possibly')]), reason: /true or false/ },
      { input: source([row(1, 9, 0, 'ID=cds;transl_table=1;transl_table=11')]), reason: /one consistent positive NCBI table number/ },
      { input: source([row(1, 9, '.', 'ID=cds')]), reason: /CDS requires phase/ },
      { input: source([row(1, 9, 0, 'ID=gene', '+', 'gene')]), reason: /other feature types require a dot/ },
      { input: source([row(9, 1, 0)]), reason: /coordinates/ },
      { input: source([row(1, 9, 0).replaceAll('\t', ' ')]), reason: /nine tab-separated/ },
      { input: source([row(1, 9, 0, 'ID=cds;Is_circular=true')]), reason: /sequence landmark/ },
      { input: source([row(1, 9, '.', 'Is_circular=true', '.', 'region')], undefined, '>c [topology=linear]'), reason: /topology declarations disagree/ },
      { input: source(['##sequence-region c 1 10', row(1, 9, 0)]), reason: /sequence-region/ },
      { input: source([row(1, 9, 0, 'ID=cds;Parent=gene'), row(1, 9, '.', 'ID=gene', '+', 'gene', 'other')], 'ATGAAATAA\n>other\nATGAAATAA'), reason: /different sequence IDs/ },
    ];
    for (const item of cases) await expect(importLocalGenomes(item.input)).rejects.toThrow(item.reason);
  });

  test('raw annotation rows and multipart geometry consume admission bounds before grouping or deduplication', () => {
    const tooManyParts = source(Array.from({ length: GENOME_IMPORT_LIMITS.segments + 1 }, () => row(1, 3, 0)));
    expect(() => validateLocalGenomeInputLimits(tooManyParts)).toThrow(/1,000 location segments/);
    const tooManyRows = source(Array.from({ length: GENOME_IMPORT_LIMITS.features + 1 }, () => row(1, 3, 0)));
    expect(() => validateLocalGenomeInputLimits(tooManyRows)).toThrow(/50,000-feature row/);
    const grouped = source(Array.from({ length: 26_000 }, (_, i) => row(1, 3, 0, 'ID=cds' + Math.floor(i / 1000))));
    const bundle = { name: 'too-many-rows.json', text: JSON.stringify({ format: 'phage-explorer-local-genomes', version: 1, inputs: [grouped, grouped] }) };
    expect(() => validateLocalGenomeInputLimits(bundle)).toThrow(/50,000-feature total/);
  });
});
