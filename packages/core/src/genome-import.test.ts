import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { decodeGenomeFile, GENOME_IMPORT_LIMITS, readCatalogGenomeTopology, resolveGenomeTopology, exportCatalogGenomeSnapshot, exportLocalGenomeBundle, getGeneMapSegments, importLocalGenomes, parseGenBankFeatures, parseLocalFeatureLocation, type CatalogGenomeSnapshot } from './genome-import';
import { prepareSelectedCds, selectedCdsExport } from './selected-cds';
import type { PhageFull } from './types';

const genbank = `LOCUS       LOCAL1                    24 bp    DNA     circular
DEFINITION  Private α genome.
ACCESSION   LOCAL1
VERSION     LOCAL1.1
FEATURES             Location/Qualifiers
     source          1..24
                     /organism="Private phage"
     CDS             complement(join(1..6,
                     19..24))
                     /gene="reverse_join"
                     /product="tail fiber
                     protein"
                     /translation="MK
                     LP"
                     /pseudo
     CDS             7..18
                     /locus_tag="forward"
                     /product="forward CDS"
     misc_feature    REMOTE.1:1..9
                     /note="Unsupported remote interval"
ORIGIN
        1 atgaaacccgggtttaaaccctag
//
`;

function codingInput(qualifiers: string[], location = '1..9') {
  return { name: 'coding.gb', text: [
    'LOCUS       CODING 9 bp DNA linear', 'ACCESSION   CODING',
    'FEATURES             Location/Qualifiers',
    '     CDS             ' + location.replaceAll('\n', '\n' + ' '.repeat(21)),
    ...qualifiers.flatMap(value => value.split('\n').map(line => ' '.repeat(21) + line)),
    'ORIGIN', '        1 atgaaataa', '//', '',
  ].join('\n') };
}

describe('bounded local gzip genome decoding', () => {
  // Node's zlib creates independent gzip fixtures, including legal optional headers.
  function commentedMember(text: string, commentBytes: number): Buffer {
    const compressed = gzipSync(text), header = Buffer.from(compressed.subarray(0, 10));
    header[3] |= 0x10;
    return Buffer.concat([header, Buffer.alloc(commentBytes, 65), Buffer.from([0]), compressed.subarray(10)]);
  }

  test('preserves exact UTF-8 source, BOM and line endings for plain or gzip FASTA and GenBank', async () => {
    for (const text of ['\uFEFF>local α [topology=circular]\r\nACGTRYSW\r\n', genbank]) {
      const plain = await decodeGenomeFile(new TextEncoder().encode(text), 'source.txt');
      const compressed = await decodeGenomeFile(gzipSync(text), 'source.txt.gz');
      expect(plain.text).toBe(text);
      expect(compressed).toEqual({ name: 'source.txt.gz', text });
      const imported = await importLocalGenomes(compressed);
      const restored = await importLocalGenomes({ name: 'saved.json', text: exportLocalGenomeBundle(imported.genomes) });
      expect(restored.genomes).toEqual(imported.genomes);
      expect(restored.genomes[0].original.text).toBe(text);
    }
    expect((await decodeGenomeFile(gzipSync('>renamed\nACGT\n'), 'extensionless')).text).toBe('>renamed\nACGT\n');
  });

  test('decodes every concatenated member across input boundaries and split UTF-8 characters', async () => {
    const firstText = '>first\nACGT\n';
    const first = commentedMember(firstText, 64 * 1024 - gzipSync(firstText).length - 1);
    expect(first.length).toBe(64 * 1024);
    const input = Buffer.concat([first, gzipSync(Buffer.from('>second ')), gzipSync(Buffer.from([0xce])),
      gzipSync(Buffer.from([0xb1])), gzipSync('\nTGCA\n'), gzipSync('')]);
    const source = await decodeGenomeFile(input, 'concatenated.fa.gz');
    expect(source.text).toBe(firstText + '>second α\nTGCA\n');
    expect((await importLocalGenomes(source)).genomes.map(genome => genome.sequence)).toEqual(['ACGT', 'TGCA']);
  });

  test('rejects every truncation, damaged checksum/size, later invalid member and trailing data', async () => {
    const valid = gzipSync('>local\nACGT\n');
    for (let length = 0; length < valid.length; length++) {
      await expect(decodeGenomeFile(valid.subarray(0, length), 'truncated.fa.gz')).rejects.toThrow(/gzip/);
    }
    for (const position of [2, valid.length - 8, valid.length - 4]) {
      const corrupt = Buffer.from(valid); corrupt[position] ^= 1;
      await expect(decodeGenomeFile(corrupt, 'corrupt.gz')).rejects.toThrow(/gzip/);
      await expect(decodeGenomeFile(Buffer.concat([valid, corrupt]), 'second.gz')).rejects.toThrow(/gzip/);
    }
    for (const tail of [Buffer.from([0]), Buffer.from([0x1f]), Buffer.from([0x1f, 0x8b]),
      Buffer.from('hidden data'), Buffer.concat([Buffer.from([0]), valid])]) {
      await expect(decodeGenomeFile(Buffer.concat([valid, tail]), 'tail.gz')).rejects.toThrow(/gzip/);
    }
    await expect(decodeGenomeFile(Buffer.from('>plain\nACGT'), 'not-gzip.gz')).rejects.toThrow(/gzip/);
  });

  test('rejects invalid UTF-8 and enforces compressed and expanded byte limits', async () => {
    for (const bytes of [Buffer.from([0xff]), Buffer.from([0xce])]) {
      await expect(decodeGenomeFile(bytes, 'invalid.fa')).rejects.toThrow();
      await expect(decodeGenomeFile(gzipSync(bytes), 'invalid.fa.gz')).rejects.toThrow();
    }
    const exact = Buffer.alloc(GENOME_IMPORT_LIMITS.bytes, 65);
    expect((await decodeGenomeFile(gzipSync(exact), 'limit.gz')).text.length).toBe(GENOME_IMPORT_LIMITS.bytes);
    const oversized = Buffer.alloc(GENOME_IMPORT_LIMITS.bytes + 1, 65);
    await expect(decodeGenomeFile(oversized, 'oversized.fa')).rejects.toThrow(/10 MiB/);
    await expect(decodeGenomeFile(gzipSync(oversized), 'expansion.gz')).rejects.toThrow(/Expanded.*10 MiB/);
    await expect(decodeGenomeFile(Buffer.concat([gzipSync(exact), gzipSync('A')]), 'members.gz')).rejects.toThrow(/Expanded.*10 MiB/);
  });

  test('owns input bytes before asynchronous work and services cancellation for expansion and headers', async () => {
    const original = gzipSync('>source\nACGT\n'), working = Buffer.from(original);
    const pending = decodeGenomeFile(working, 'source.gz'); working.fill(0);
    expect((await pending).text).toBe('>source\nACGT\n');
    const preaborted = new AbortController(); preaborted.abort();
    await expect(decodeGenomeFile(original, 'source.gz', preaborted.signal)).rejects.toMatchObject({ name: 'AbortError' });
    for (const bytes of [gzipSync('A'.repeat(2 * 1024 * 1024)), commentedMember('>header\nACGT\n', 1024 * 1024)]) {
      const controller = new AbortController();
      const decode = decodeGenomeFile(bytes, 'cancel.gz', controller.signal);
      const timer = setTimeout(() => controller.abort(), 0);
      try { await expect(decode).rejects.toMatchObject({ name: 'AbortError' }); }
      finally { clearTimeout(timer); }
    }
  });
});

describe('private genome import', () => {
  test('multiple FASTA records preserve bases, ambiguity, metadata, exact input and independent SHA', async () => {
    const input = { name: 'private.fa', text: '>same α [topology=circular]\r\nacgtRYSWKMBDHVN\r\n>second\r\nGGCC\r\n' };
    const { genomes } = await importLocalGenomes(input);
    expect(genomes).toHaveLength(2);
    expect(genomes[0].sequence).toBe('ACGTRYSWKMBDHVN');
    expect(genomes[0].phage.gcContent).toBe(50);
    expect(genomes[0].phage.localGenome?.topology).toBe('circular');
    expect(genomes[0].original).toEqual(input);
    expect(genomes[0].phage.localGenome?.sequenceSha256).toBe(createHash('sha256').update('ACGTRYSWKMBDHVN').digest('hex'));
    expect(genomes[0].warnings.join(' ')).toContain('11 ambiguous');
    expect(genomes[1].phage.gcContent).toBe(100);
    expect(genomes[1].phage.localGenome?.topology).toBe('unknown');
    expect(genomes.every(genome => genome.phage.id < 0)).toBe(true);
  });

  test('INSDC reverse-join examples agree and preserve transcript order', () => {
    const expected = [{ start: 4917, end: 5163, strand: '-' as const }, { start: 2690, end: 4571, strand: '-' as const }];
    expect(parseLocalFeatureLocation('complement(join(2691..4571,4918..5163))', 6000)).toEqual(expected);
    expect(parseLocalFeatureLocation('join(complement(4918..5163),complement(2691..4571))', 6000)).toEqual(expected);
    expect(parseLocalFeatureLocation('join(19..24,1..6)', 24)).toEqual([{ start: 18, end: 24, strand: '+' }, { start: 0, end: 6, strand: '+' }]);
  });

  test('INSDC partial spans preserve biological end flags through complements and joins', () => {
    // INSDC 3.4.3: <345..500 states known covered bases, never an invented upstream endpoint.
    expect(parseLocalFeatureLocation('<345..500', 1000)).toEqual([
      { start: 344, end: 500, strand: '+', partial5Prime: true },
    ]);
    expect(parseLocalFeatureLocation('1..>888', 1000)).toEqual([
      { start: 0, end: 888, strand: '+', partial3Prime: true },
    ]);
    expect(parseLocalFeatureLocation('complement(<1..9)', 24)).toEqual([
      { start: 0, end: 9, strand: '-', partial3Prime: true },
    ]);
    expect(parseLocalFeatureLocation('complement(1..>9)', 24)).toEqual([
      { start: 0, end: 9, strand: '-', partial5Prime: true },
    ]);
    const expected: ReturnType<typeof parseLocalFeatureLocation> = [
      { start: 18, end: 24, strand: '-', partial5Prime: true },
      { start: 0, end: 6, strand: '-', partial3Prime: true },
    ];
    expect(parseLocalFeatureLocation('complement(join(<1..6,19..>24))', 24)).toEqual(expected);
    expect(parseLocalFeatureLocation('join(complement(19..>24),complement(<1..6))', 24)).toEqual(expected);
    expect(parseLocalFeatureLocation('complement(complement(<1..9))', 24)).toEqual([
      { start: 0, end: 9, strand: '+', partial5Prime: true },
    ]);
  });

  test('imports partial features with their exact source, completeness and portable segment metadata', async () => {
    const input = { name: 'partial.gb', text: genbank.replace('complement(join(1..6,', 'complement(join(<1..6,')
      .replace('     CDS             7..18', '     CDS             7..>18') };
    const first = await importLocalGenomes(input);
    const [reverse, forward] = first.genomes[0].phage.genes;
    expect(getGeneMapSegments(reverse)).toEqual([
      { start: 18, end: 24, strand: '-' }, { start: 0, end: 6, strand: '-', partial3Prime: true },
    ]);
    expect(getGeneMapSegments(forward)).toEqual([
      { start: 6, end: 18, strand: '+', partial3Prime: true },
    ]);
    expect(reverse.qualifiers?._location).toBe('complement(join(<1..6,19..24))');
    expect(first.genomes[0].original).toEqual(input);
    expect(first.genomes[0].warnings.join(' ')).toContain('partial feature boundaries');
    expect(await importLocalGenomes({ name: 'portable.json', text: exportLocalGenomeBundle(first.genomes) })).toEqual(first);
    // Only literal true is valid: hostile saved flags cannot be treated as truthy completeness metadata.
    const invalid = { ...forward, qualifiers: { _segments: [{ start: 6, end: 18, strand: '+', partial3Prime: 'false' }] } };
    expect(getGeneMapSegments(invalid)).toEqual([]);
  });

  test('GenBank retains complement/join coordinates, multiline qualifiers and unsupported original annotations', async () => {
    const { genomes } = await importLocalGenomes({ name: 'record.gb', text: genbank });
    const genome = genomes[0];
    expect(genome.sequence).toBe('ATGAAACCCGGGTTTAAACCCTAG');
    expect(genome.phage.genes).toHaveLength(2);
    const [reverse, forward] = genome.phage.genes;
    expect(reverse).toMatchObject({ startPos: 0, endPos: 24, strand: '-', product: 'tail fiber protein' });
    expect(reverse.qualifiers?._segments).toEqual([{ start: 18, end: 24, strand: '-' }, { start: 0, end: 6, strand: '-' }]);
    expect(reverse.qualifiers?.translation).toBe('MKLP');
    expect(reverse.qualifiers?.pseudo).toBe('');
    expect(forward).toMatchObject({ startPos: 6, endPos: 18, strand: '+', locusTag: 'forward' });
    expect(genome.warnings.join(' ')).toContain('REMOTE.1:1..9');
    expect(genome.original.text).toBe(genbank);
  });

  test('shared feature parsing retains repeated values, flags, sequence continuations and exact quoted text', () => {
    const parsed = parseGenBankFeatures([
      '     CDS             join(1..3,',
      '                     4..9) /transl_table=11',
      '                     /db_xref="GeneID:1"',
      '                     /db_xref="RefSeq:2"',
      '                     /translation="M',
      '                     K"',
      '                     /rpt_unit_seq="AC',
      '                     GT"',
      '                     /note="The ""tail""',
      '                     /pseudo is literal text"',
      '                     /pseudo',
      'BASE COUNT 3 a 0 c 1 g 5 t',
    ], 'CODING');
    expect(parsed).toEqual([{ type: 'CDS', location: 'join(1..3,4..9)', qualifiers: {
      transl_table: '11', db_xref: ['GeneID:1', 'RefSeq:2'], translation: 'MK', rpt_unit_seq: 'ACGT',
      note: 'The "tail" /pseudo is literal text', pseudo: '',
    } }]);
  });

  test('private CDS inspection uses shared wrapped-location and escaped-quote semantics', async () => {
    const input = codingInput([
      '/gene="first label"', '/gene="alternative label"',
      '/product="assembly\nprotein"', '/product="alternative product"',
      '/db_xref="GeneID:1"', '/db_xref="RefSeq:2"', '/translation="M\nK"',
      '/note="The ""tail""\n/pseudo is literal text"',
    ], 'join(1..3,\n4..9) /transl_table=11');
    const parsed = await importLocalGenomes(input);
    const genome = parsed.genomes[0], gene = genome.phage.genes[0];
    expect(gene.name).toBe('first label');
    expect(gene.product).toBe('assembly protein');
    expect(gene.qualifiers).toMatchObject({
      gene: ['first label', 'alternative label'], product: ['assembly protein', 'alternative product'],
      db_xref: ['GeneID:1', 'RefSeq:2'], note: 'The "tail" /pseudo is literal text',
      translation: 'MK', transl_table: '11', _location: 'join(1..3,4..9)',
    });
    expect(gene.qualifiers).not.toHaveProperty('pseudo');
    const selected = await prepareSelectedCds({ owner: {}, phage: genome.phage, sequence: genome.sequence }, gene);
    expect(selected).toMatchObject({ cds: 'ATGAAATAA', protein: 'MK*', geneticCode: 11, translationReasons: [] });
    expect(selectedCdsExport(selected, 'protein')?.content).toContain('\nMK*\n');
    expect(genome.original).toEqual(input);
    expect(await importLocalGenomes({ name: 'restored.json', text: exportLocalGenomeBundle(parsed.genomes) })).toEqual(parsed);
  });

  for (const [key, values] of [
    ['translation', ['MK', 'M']], ['transl_table', ['11', '4']], ['codon_start', ['1', '2']],
  ] as const) {
    test('conflicting repeated /' + key + ' stays unavailable through selected-CDS export and restore', async () => {
      const input = codingInput(values.map(value => '/' + key + '="' + value + '"'));
      const parsed = await importLocalGenomes(input);
      const genome = parsed.genomes[0], gene = genome.phage.genes[0];
      expect(gene.qualifiers?.[key]).toEqual([...values]);
      const selected = await prepareSelectedCds({ owner: {}, phage: genome.phage, sequence: genome.sequence }, gene);
      expect(selected.protein).toBeNull();
      expect(selected.proteinSha256).toBeNull();
      expect(selected.translationReasons.length).toBeGreaterThan(0);
      expect(selectedCdsExport(selected, 'protein')).toBeNull();
      expect(JSON.parse(selectedCdsExport(selected, 'json')!.content).gene.qualifiers[key]).toEqual([...values]);
      const restored = await importLocalGenomes({ name: 'restored.json', text: exportLocalGenomeBundle(parsed.genomes) });
      expect(restored).toEqual(parsed);
      const changed = await importLocalGenomes(codingInput(['/' + key + '="' + values[0] + '"', '/' + key + '="changed"']));
      expect(changed.genomes[0].phage.localGenome!.contentId).not.toBe(genome.phage.localGenome!.contentId);
    });
  }

  for (const qualifier of ['pseudo', 'ribosomal_slippage', 'trans_splicing', 'artificial_location']) {
    test('final /' + qualifier + ' flag survives private parsing and prevents an unsupported protein', async () => {
      const { genomes: [genome] } = await importLocalGenomes(codingInput(['/translation="MK"', '/' + qualifier]));
      const gene = genome.phage.genes[0];
      expect(gene.qualifiers?.[qualifier]).toBe('');
      const selected = await prepareSelectedCds({ owner: {}, phage: genome.phage, sequence: genome.sequence }, gene);
      expect(selected.protein).toBeNull();
      expect(selected.translationReasons).toContain('Unsupported /' + qualifier + ' qualifier.');
    });
  }

  for (const qualifiers of [
    ['/note="unfinished'], ['/note="finished"trailing'], ['/note="finished"', 'unexpected continuation'],
    ['/pseudo', 'unexpected continuation'],
  ]) test('malformed qualifier syntax cannot produce a partially accepted private genome: ' + qualifiers.join(' / '), async () => {
    await expect(importLocalGenomes(codingInput(qualifiers))).rejects.toThrow();
  });

  test('stable IDs survive whitespace transport and round-trip original files with selected view', async () => {
    const input = { name: 'record.gb', text: genbank };
    const first = await importLocalGenomes(input);
    const windows = await importLocalGenomes({ ...input, text: genbank.replace(/\n/g, '\r\n') });
    expect(windows.genomes[0].phage.id).toBe(first.genomes[0].phage.id);
    const contentId = first.genomes[0].phage.localGenome!.contentId;
    const view = { contentId, viewMode: 'dual' as const, readingFrame: -2 as const, scrollPosition: 9 };
    const reimported = await importLocalGenomes({ name: 'bundle.json', text: exportLocalGenomeBundle(first.genomes, view) });
    expect(reimported).toEqual({ ...first, view });
    const changed = await importLocalGenomes({ ...input, text: genbank.replace('atgaaaccc', 'ctgaaaccc') });
    expect(changed.genomes[0].phage.id).not.toBe(first.genomes[0].phage.id);
  });

  test('multiple GenBank records and identical duplicates keep deterministic record identities', async () => {
    const second = genbank.replaceAll('LOCAL1', 'LOCAL2');
    const result = await importLocalGenomes({ name: 'multi.gb', text: genbank + second + genbank });
    expect(result.genomes).toHaveLength(2);
    const restored = await importLocalGenomes({ name: 'bundle.json', text: exportLocalGenomeBundle(result.genomes) });
    expect(restored).toEqual(result);
  });

  for (const [name, input] of [
    ['empty', ''], ['no header', 'ACTG'], ['empty record', '>x\n'], ['RNA', '>x\nACGU'],
    ['gaps', '>x\nACT-G'], ['digits', '>x\nACT123G'], ['protein', '>x\nMELF'],
    ['missing terminator', genbank.replace('//\n', '')], ['length mismatch', genbank.replace('24 bp', '25 bp')],
    ['RNA GenBank molecule', genbank.replace('DNA     circular', 'RNA     circular')],
    ['too many records', Array.from({ length: 101 }, (_, i) => `>r${i}\nACGT`).join('\n')],
    ['too many bases', `>large\n${'A'.repeat(5_000_001)}`],
    ['nested bundle', JSON.stringify({ format: 'phage-explorer-local-genomes', version: 1, inputs: [{ name: 'nested', text: '{}' }] })],
  ]) test(`rejects ${name} without returning partial records`, async () => {
    await expect(importLocalGenomes({ name, text: input })).rejects.toThrow();
  });

  test('unknown-only DNA never invents a GC measurement; display metadata stays literal', async () => {
    const result = await importLocalGenomes({ name: '<img onerror=alert(1)>.fa', text: '><script>alert(1)</script>\nNNN' });
    expect(result.genomes[0].phage.name).toBe('<script>alert(1)</script>');
    expect(result.genomes[0].phage.gcContent).toBeNull();
    expect(result.genomes[0].phage.genes).toEqual([]);
  });

  test('uncertain, remote, reversed, out-of-bounds and between-base locations never become CDS intervals', () => {
    for (const location of ['<1', '>1..10', '1..<10', '(1.3)..10', 'R1.1:1..10', '10..1', '0..10', '1..25', '1..>25', '10^11', 'order(1..3,5..9)', 'join(1..2)', 'join(1..2,3..4))']) {
      expect(() => parseLocalFeatureLocation(location, 24)).toThrow();
    }
  });

  test('bounds deeply nested and excessively segmented annotations before creating intervals', () => {
    expect(() => parseLocalFeatureLocation(`join(${Array(1001).fill('1..3').join(',')})`, 24)).toThrow('1,000');
    expect(() => parseLocalFeatureLocation(`${'complement('.repeat(18)}1..3${')'.repeat(18)}`, 24)).toThrow('16');
  });

  test('rejects a bundle view that points outside its original input on export and import', async () => {
    const { genomes } = await importLocalGenomes({ name: 'x.fa', text: '>x\nACGT' });
    const view = { contentId: genomes[0].phage.localGenome!.contentId, viewMode: 'dna' as const, readingFrame: 0 as const, scrollPosition: 4 };
    expect(() => exportLocalGenomeBundle(genomes, view)).toThrow('position');
    const source = JSON.parse(exportLocalGenomeBundle(genomes));
    await expect(importLocalGenomes({ name: 'bad.json', text: JSON.stringify({ ...source, view }) })).rejects.toThrow('position');
  });

  test('binds saved residue coordinates and selected annotations to the exact source genome', async () => {
    const annotated = (await importLocalGenomes({ name: 'private.gb', text: genbank })).genomes[0];
    const other = (await importLocalGenomes({ name: 'same-accession.fa', text: '>LOCAL1\nACGTACG' })).genomes[0];
    const genomes = [annotated, other];
    const view = { contentId: annotated.phage.localGenome!.contentId, viewMode: 'aa' as const,
      readingFrame: -2 as const, scrollPosition: 7, geneId: annotated.phage.genes[0].id };
    const bundle = exportLocalGenomeBundle(genomes, view);
    expect((await importLocalGenomes({ name: 'saved.json', text: bundle })).view).toEqual(view);
    const loadView = (saved: unknown) => importLocalGenomes({ name: 'bad.json', text: JSON.stringify({ ...JSON.parse(bundle), view: saved }) });
    await expect(loadView({ ...view, scrollPosition: 8 })).rejects.toThrow('position');
    await expect(loadView({ ...view, contentId: other.phage.localGenome!.contentId, scrollPosition: 0 })).rejects.toThrow('feature');
    await expect(loadView({ ...view, geneId: 9999 })).rejects.toThrow('feature');
    await expect(loadView({ ...view, geneId: '1' })).rejects.toThrow();
  });
});


describe('catalog genome session snapshots', () => {
  const sequence = 'ATGAAACCCGGGTTTTAA';
  const source = (): PhageFull => ({
    id: 17, slug: 'catalog-alpha', name: 'Catalog α', accession: 'CAT.1', family: 'Example family',
    host: 'Example host', genomeLength: sequence.length, gcContent: 50, morphology: 'tailed', lifecycle: 'lytic',
    description: 'Catalog description', baltimoreGroup: 'I', genomeType: 'dsDNA',
    pdbIds: ['1ABC'], hasModel: true, codonUsage: { aaCounts: { M: 1 }, codonCounts: { ATG: 1 } },
    genes: [
      { id: 92, name: 'joined', locusTag: 'CAT_92', startPos: 0, endPos: 18, strand: '-', product: 'Joined product',
        type: 'CDS', domains: ['example-domain'], qualifiers: {
          codon_start: '2', transl_table: '11', _location: 'complement(join(1..6,13..18))',
          _segments: [{ start: 12, end: 18, strand: '-' }, { start: 0, end: 6, strand: '-' }],
        } },
      { id: 41, name: null, locusTag: null, startPos: 6, endPos: 12, strand: '+', product: null,
        type: 'misc_feature', qualifiers: { note: 'literal source annotation' } },
    ],
  });

  test('preserves bases, ordered transcript segments, catalog metadata and independently hashed identity', async () => {
    const catalog = source();
    const before = structuredClone(catalog);
    const version = 'a'.repeat(64);
    const input = await exportCatalogGenomeSnapshot(catalog, sequence, { contentVersion: version });
    const result = await importLocalGenomes(input);
    const genome = result.genomes[0];
    expect(genome.sequence).toBe(sequence);
    expect(genome.original).toEqual(input);
    expect(genome.phage.genes).toEqual([...catalog.genes].sort((a, b) => a.id - b.id));
    expect(getGeneMapSegments(genome.phage.genes[1])).toEqual([
      { start: 12, end: 18, strand: '-' }, { start: 0, end: 6, strand: '-' },
    ]);
    expect(catalog).toEqual(before);
    expect(genome.phage).toMatchObject({
      family: catalog.family, host: catalog.host, description: catalog.description,
      pdbIds: [], hasModel: false, codonUsage: null,
      localGenome: {
        format: 'catalog-snapshot', topology: 'unknown',
        sequenceSha256: createHash('sha256').update(sequence).digest('hex'),
      },
    });
    expect(JSON.parse(input.text).version).toBe(1);
    expect(JSON.parse(input.text).genome).not.toHaveProperty('topology');
    expect(JSON.parse(input.text).provenance).toEqual({ phageId: 17, slug: 'catalog-alpha', contentVersion: version });
    expect(genome.warnings.join(' ')).toContain('not the original GenBank');
    const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
      : value !== null && typeof value === 'object'
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => [key, canonical(item)]))
        : value;
    // The source snapshot is already canonical; no production hashing helper is reused.
    const ordered = canonical(JSON.parse(input.text));
    expect(genome.phage.localGenome!.contentId).toBe(createHash('sha256').update(JSON.stringify(ordered)).digest('hex'));
  });

  test('known source topology survives capture and changes the portable input identity', async () => {
    const catalog = source();
    const identities: string[] = [];
    for (const topology of ['linear', 'circular'] as const) {
      catalog.topology = topology;
      const input = await exportCatalogGenomeSnapshot(catalog, sequence);
      const snapshot = JSON.parse(input.text);
      expect(snapshot.version).toBe(2);
      expect(snapshot.genome.topology).toBe(topology);
      const imported = await importLocalGenomes(input);
      const genome = imported.genomes[0];
      expect(genome.sequence).toBe(sequence);
      expect(genome.phage.localGenome?.topology).toBe(topology);
      expect(genome.phage.genes).toEqual([...catalog.genes].sort((a, b) => a.id - b.id));
      expect(genome.warnings.join(' ')).toContain('supplied catalog declaration');
      identities.push(genome.phage.localGenome!.contentId);
      expect(await importLocalGenomes({ name: 'portable.json', text: exportLocalGenomeBundle(imported.genomes) })).toEqual(imported);
      const legacy = { ...snapshot, version: 1 };
      await expect(importLocalGenomes({ name: 'injected-v1.json', text: JSON.stringify(legacy) })).rejects.toThrow('field');
      for (const invalid of [undefined, null, '', 'CIRCULAR', ['circular'], true]) {
        const changed = { ...snapshot, genome: { ...snapshot.genome, topology: invalid } };
        await expect(importLocalGenomes({ name: 'bad-v2.json', text: JSON.stringify(changed) })).rejects.toThrow('topology');
      }
    }
    expect(identities[0]).not.toBe(identities[1]);
    catalog.topology = 'unknown';
    const legacy = await exportCatalogGenomeSnapshot(catalog, sequence);
    expect(legacy).toEqual(await exportCatalogGenomeSnapshot(source(), sequence));
    expect((await importLocalGenomes(legacy)).genomes[0].phage.localGenome?.topology).toBe('unknown');
  });

  test('catalog snapshots retain partial-end segment metadata and exclude malformed flags', async () => {
    const catalog = source();
    catalog.genes = [catalog.genes[0]];
    catalog.genes[0].qualifiers!._location = 'complement(join(1..6,13..>18))';
    catalog.genes[0].qualifiers!._segments = [
      { start: 12, end: 18, strand: '-', partial5Prime: true },
      { start: 0, end: 6, strand: '-' },
    ];
    const input = await exportCatalogGenomeSnapshot(catalog, sequence);
    const imported = await importLocalGenomes(input);
    expect(imported.genomes[0].phage.genes).toEqual(catalog.genes);
    expect(getGeneMapSegments(imported.genomes[0].phage.genes[0])[0].partial5Prime).toBe(true);
    expect(await importLocalGenomes({ name: 'saved.json', text: exportLocalGenomeBundle(imported.genomes) })).toEqual(imported);
    const malformed = JSON.parse(input.text) as CatalogGenomeSnapshot;
    malformed.genome.genes[0].qualifiers!._segments = [
      { start: 12, end: 18, strand: '-', partial5Prime: 'true' },
      { start: 0, end: 6, strand: '-' },
    ];
    const rejected = await importLocalGenomes({ name: 'malformed.json', text: JSON.stringify(malformed) });
    expect(rejected.genomes[0].phage.genes).toEqual([]);
    expect(rejected.genomes[0].warnings.join(' ')).toContain('unsupported or split segment annotation');
  });

  test('mixed bundles restore exact source snapshots and selection without catalog access', async () => {
    const catalog = await importLocalGenomes(await exportCatalogGenomeSnapshot(source(), sequence));
    const privateInput = await importLocalGenomes({ name: 'private.fa', text: '>private\nGCGC\n' });
    const genomes = [...catalog.genomes, ...privateInput.genomes];
    const view = { contentId: genomes[0].phage.localGenome!.contentId, viewMode: 'dual' as const,
      readingFrame: -2 as const, scrollPosition: 8 };
    const restored = await importLocalGenomes({ name: 'mixed.json', text: exportLocalGenomeBundle(genomes, view) });
    expect(restored).toEqual({ genomes, view });
  });

  test('identity ignores transport order and filename but binds bases, annotation and dataset version', async () => {
    const input = await exportCatalogGenomeSnapshot(source(), sequence, { contentVersion: 'a'.repeat(64) });
    const initial = (await importLocalGenomes(input)).genomes[0].phage.localGenome!.contentId;
    const reordered = JSON.parse(input.text) as CatalogGenomeSnapshot;
    reordered.genome.genes.reverse();
    const rootOrder = { genome: reordered.genome, provenance: reordered.provenance, version: reordered.version, format: reordered.format };
    expect((await importLocalGenomes({ name: 'renamed.json', text: JSON.stringify(rootOrder) })).genomes[0].phage.localGenome!.contentId).toBe(initial);
    for (const mutate of [
      (value: CatalogGenomeSnapshot) => { value.genome.sequence = 'CTGAAACCCGGGTTTTAA'; },
      (value: CatalogGenomeSnapshot) => { value.genome.genes[0].product = 'changed product'; },
      (value: CatalogGenomeSnapshot) => { value.provenance.contentVersion = 'b'.repeat(64); },
    ]) {
      const changed = JSON.parse(input.text) as CatalogGenomeSnapshot;
      mutate(changed);
      expect((await importLocalGenomes({ name: input.name, text: JSON.stringify(changed) })).genomes[0].phage.localGenome!.contentId).not.toBe(initial);
    }
  });

  test('legacy split annotations remain exact in the source and are never presented as a complete CDS', async () => {
    const catalog = source();
    catalog.genes = [catalog.genes[0]];
    catalog.genes[0].endPos = 6;
    catalog.genes[0].qualifiers!._segments = JSON.stringify([{ start: 0, end: 6 }, { start: 12, end: 18 }]);
    const input = await exportCatalogGenomeSnapshot(catalog, sequence);
    const { genomes } = await importLocalGenomes(input);
    expect(genomes[0].phage.genes).toEqual([]);
    expect(JSON.parse(genomes[0].original.text).genome.genes).toEqual(catalog.genes);
    expect(genomes[0].warnings.join(' ')).toContain('Catalog gene 92');
    expect((await importLocalGenomes({ name: 'copy.json', text: exportLocalGenomeBundle(genomes) })).genomes).toEqual(genomes);
  });

  test('rejects inconsistent snapshots atomically and cannot recapture a local genome', async () => {
    await expect(exportCatalogGenomeSnapshot(source(), sequence.slice(1))).rejects.toThrow('complete');
    const input = await exportCatalogGenomeSnapshot(source(), sequence);
    for (const mutate of [
      (value: CatalogGenomeSnapshot) => { value.genome.genes.push(value.genome.genes[0]); },
      (value: CatalogGenomeSnapshot) => { value.genome.genes[0].endPos = 100; },
      (value: CatalogGenomeSnapshot) => { value.provenance.phageId = -1; },
      (value: CatalogGenomeSnapshot) => { value.provenance.contentVersion = 'not-a-hash'; },
      (value: CatalogGenomeSnapshot) => { value.genome.sequence = sequence.toLowerCase(); },
      (value: CatalogGenomeSnapshot) => { value.genome.sequence = sequence.replace('T', 'U'); },
    ]) {
      const changed = JSON.parse(input.text) as CatalogGenomeSnapshot;
      mutate(changed);
      await expect(importLocalGenomes({ name: 'invalid.json', text: JSON.stringify(changed) })).rejects.toThrow();
    }
    const version = { ...JSON.parse(input.text), version: 3 };
    await expect(importLocalGenomes({ name: 'version.json', text: JSON.stringify(version) })).rejects.toThrow();
    const unknown = { ...JSON.parse(input.text), references: ['never accepted'] };
    await expect(importLocalGenomes({ name: 'unknown.json', text: JSON.stringify(unknown) })).rejects.toThrow();
    const { genomes } = await importLocalGenomes(input);
    await expect(exportCatalogGenomeSnapshot(genomes[0].phage, sequence)).rejects.toThrow('catalog genome');
  });
});

describe('source-owned genome topology', () => {
  test('requires consistent deposited accession and version without coercing metadata', () => {
    const phage = { accession: 'NC_001422.1' };
    const source = { accession: 'NC_001422', metadata: { version: 'NC_001422.1', topology: 'circular' } };
    expect(readCatalogGenomeTopology(phage, source)).toBe('circular');
    expect(readCatalogGenomeTopology({ accession: 'NC_001422' }, source)).toBe('circular');
    expect(readCatalogGenomeTopology(phage, { ...source, accession: 'NC_001422.1' })).toBe('circular');
    expect(readCatalogGenomeTopology(phage, { ...source, metadata: { ...source.metadata, topology: 'linear' } })).toBe('linear');
    for (const invalid of [
      null, [], true, 'circular', {}, { ...source, metadata: [] }, { ...source, metadata: null },
      { ...source, accession: 'NC_001423' }, { ...source, accession: 'NC_001422.2' },
      { ...source, metadata: { ...source.metadata, version: 'NC_001422.2' } },
      { ...source, metadata: { ...source.metadata, version: 'NC_001423.1' } },
      { ...source, metadata: { topology: 'circular' } },
      ...[null, '', 'NC_001422', 'NC_001422.0', ['NC_001422.1']].map(version =>
        ({ ...source, metadata: { ...source.metadata, version } })),
      ...[null, true, 1, 'CIRCULAR', ' circular ', ['circular'], {}].map(topology =>
        ({ ...source, metadata: { ...source.metadata, topology } })),
    ]) expect(readCatalogGenomeTopology(phage, invalid)).toBe('unknown');
    expect(resolveGenomeTopology(null)).toBe('unknown');
    expect(resolveGenomeTopology({})).toBe('unknown');
    expect(resolveGenomeTopology({ topology: 'circular' })).toBe('circular');
  });

  test('a local declaration never inherits contradictory catalog topology', async () => {
    for (const topology of ['unknown', 'linear', 'circular'] as const) {
      const tag = topology === 'unknown' ? '' : ' [topology=' + topology + ']';
      const { genomes } = await importLocalGenomes({ name: 'private.fa', text: '>private' + tag + '\nACGT\n' });
      const phage = { ...genomes[0].phage, topology: topology === 'circular' ? 'linear' as const : 'circular' as const };
      expect(resolveGenomeTopology(phage)).toBe(topology);
      expect(readCatalogGenomeTopology(phage, { accession: 'private', metadata: { version: 'private.1', topology: 'circular' } })).toBe(topology);
    }
  });
});
