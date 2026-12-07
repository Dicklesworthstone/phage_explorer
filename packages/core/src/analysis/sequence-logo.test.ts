import { describe, expect, it } from 'bun:test';
import { buildGeneStartAlignment, computeSequenceLogo, parseSequenceLogoAlignment, executeSequenceLogoRequest,
  replaySequenceLogoRecord, exportSequenceLogoTsv, type SequenceLogoRequest, type LogoColumn } from './sequence-logo';
import { importLocalGenomes } from '../genome-import';
import type { GeneInfo } from '../types';
import { createAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';

function repeat<T>(value: T, count: number): T[] {
  return Array.from({ length: count }, () => value);
}

describe('Sequence logo', () => {
  it('computeSequenceLogo > returns empty for empty alignment', () => {
    expect(computeSequenceLogo([])).toEqual([]);
  });

  it('computeSequenceLogo (DNA) > identical sequences produce a tall single-letter stack', () => {
    const alignment = repeat('ACGT', 100);
    const logo = computeSequenceLogo(alignment, 'dna');

    expect(logo).toHaveLength(4);
    for (const col of logo) {
      if (col.totalBits === null) throw new Error('A resolved column must provide information.');
      expect(col.totalBits).toBeGreaterThan(1.9);
      expect(col.totalBits).toBeLessThanOrEqual(2);
      expect(col.letters).toHaveLength(1);
      expect(col.letters[0]?.height).toBeCloseTo(col.totalBits, 6);
    }
  });

  it('computeSequenceLogo (DNA) > ignores gaps/ambiguous chars and still computes from valid letters', () => {
    const alignment = ['ACGT', 'ACGT', 'NNNN', '----'];
    const logo = computeSequenceLogo(alignment, 'dna');

    expect(logo).toHaveLength(4);
    // Column 1 has only A from two sequences; N and - should be ignored.
    expect(logo[0]?.letters.map((l) => l.char)).toEqual(['A']);
    // With 2 samples, error correction is large (~1.08 bits). Info = 2 - 0 - 1.08 = 0.92.
    expect(logo[0]?.totalBits).toBeGreaterThan(0.9);
    // Column 4 has only T from two sequences; also ignores N/-.
    expect(logo[3]?.letters.map((l) => l.char)).toEqual(['T']);
  });

  it('computeSequenceLogo (DNA) > sorts letters ascending by height for stacking', () => {
    const alignment = [
      ...repeat('A', 75),
      ...repeat('C', 25),
    ];
    const logo = computeSequenceLogo(alignment, 'dna');

    expect(logo).toHaveLength(1);
    expect(logo[0]?.letters.map((l) => l.char)).toEqual(['C', 'A']);
    expect(logo[0]?.letters[0]?.height).toBeLessThan(logo[0]?.letters[1]?.height ?? 0);
    expect(logo[0]?.letters[0]?.height + (logo[0]?.letters[1]?.height ?? 0)).toBeCloseTo(logo[0]?.totalBits ?? 0, 6);
  });

  it('computeSequenceLogo (protein) > identical sequences approach max information', () => {
    const alignment = repeat('A', 100);
    const logo = computeSequenceLogo(alignment, 'protein');

    expect(logo).toHaveLength(1);
    expect(logo[0]?.totalBits).toBeGreaterThan(4);
    expect(logo[0]?.totalBits).toBeLessThanOrEqual(Math.log2(20));
    expect(logo[0]?.letters).toEqual([{ char: 'A', height: logo[0]?.totalBits ?? 0 }]);
  });

  it('distinguishes missing observations, observed uniform information and small-sample clipping', () => {
    const result = computeSequenceLogo(['AN-A', 'CN--', 'GN--', 'TN--']);
    expect(result[0]).toMatchObject({ resolved: 4, ambiguous: 0, gaps: 0, entropy: 2, totalBits: 0,
      counts: { A: 1, C: 1, G: 1, T: 1 }, letters: [] });
    expect(result[0].errorCorrection).toBeCloseTo(3 / (8 * Math.log(2)), 13);
    expect(result[1]).toMatchObject({ resolved: 0, ambiguous: 4, gaps: 0, totalBits: null, entropy: null, errorCorrection: null, letters: [] });
    expect(result[2]).toMatchObject({ resolved: 0, ambiguous: 0, gaps: 4, totalBits: null });
    expect(result[3]).toMatchObject({ resolved: 1, ambiguous: 0, gaps: 3, entropy: 0, totalBits: 0 });
    for (const column of result) expect(column.resolved + column.ambiguous + column.gaps).toBe(4);
  });

  it('matches independently counted entropy and retains every positive letter height', () => {
    const column = computeSequenceLogo([...repeat('A', 75), ...repeat('C', 25), 'N', '-'])[0];
    const entropy = -0.75 * Math.log2(0.75) - 0.25 * Math.log2(0.25);
    const information = 2 - entropy - 3 / (200 * Math.log(2));
    expect(column.entropy).toBeCloseTo(entropy, 14);
    expect(column.totalBits).toBeCloseTo(information, 14);
    expect(column.letters).toEqual([{ char: 'C', height: information * 0.25 }, { char: 'A', height: information * 0.75 }]);
    const rare = computeSequenceLogo([...repeat('A', 4999), 'C'])[0];
    expect(rare.letters).toHaveLength(2);
    expect(rare.letters[0].height).toBeGreaterThan(0);
    expect(rare.letters[0].height).toBeLessThan(0.001);
    expect(rare.letters.reduce((sum, letter) => sum + letter.height, 0)).toBeCloseTo(rare.totalBits!, 14);
  });

  it('declares RNA/dot handling while keeping protein ambiguity out of the twenty-letter denominator', () => {
    const dna = computeSequenceLogo(['u.', 'T-']);
    expect(dna[0]).toMatchObject({ counts: { A: 0, C: 0, G: 0, T: 2 }, resolved: 2 });
    expect(dna[1]).toMatchObject({ gaps: 2, totalBits: null });
    const protein = computeSequenceLogo(['A', 'x', 'B', 'Z', 'J', 'U', 'O', '*', '-'], 'protein')[0];
    expect(protein).toMatchObject({ resolved: 1, ambiguous: 7, gaps: 1, totalBits: 0 });
    expect(protein.counts.A).toBe(1);
  });

  it('rejects ragged rows, wrong alphabets, unsupported characters and excessive work before calculating', () => {
    for (const rows of [['A', 'AC'], [''], ['A1'], ['A?'], ['A C'], ['ß'], ['A\n'], ['AE']]) {
      expect(() => computeSequenceLogo(rows)).toThrow();
    }
    expect(() => computeSequenceLogo(['A'], 'auto' as never)).toThrow('explicitly');
    expect(() => computeSequenceLogo(['A'.repeat(1001)])).toThrow('1,000');
    expect(() => computeSequenceLogo(repeat('A'.repeat(1000), 2001))).toThrow('2,000,000');
  });
});

describe('Exact aligned motif imports and portable experiments', () => {
  const request = (): SequenceLogoRequest => ({ name: 'Private motif α', alphabet: 'dna',
    source: { kind: 'local', description: 'Aligned observations with missing columns', reference: null },
    content: '\uFEFF>first original description\r\nAN.-\r\n>second another source\r\nAN.-\r\n>third\r\nCN.A\r\n' });
  const rehash = async (record: AnalysisRecord): Promise<string> => serializeAnalysisRecord(await createAnalysisRecord({ ...record,
    inputs: record.inputs.map(({ id, accession, source, description, data }) => ({ id, accession, source, description, data })) }));

  it('preserves FASTA record identities, descriptions, case and dot columns without dropping records', () => {
    const alignment = parseSequenceLogoAlignment(request().content);
    expect(alignment).toEqual({ format: 'fasta', rows: [
      { id: 'first', description: 'original description', sequence: 'AN.-' },
      { id: 'second', description: 'another source', sequence: 'AN.-' },
      { id: 'third', description: '', sequence: 'CN.A' },
    ] });
    expect(parseSequenceLogoAlignment('>a\nac gt\n>b\nACGT').rows[0].sequence).toBe('acgt');
  });

  it('reads complete CLUSTAL blocks, including indented rows and matching residue counters', () => {
    const input = 'CLUSTAL W multiple sequence alignment\n\n  first A-C 2\n  second ATC 3\n        * *\n\nsecond GT 5\nfirst G- 3\n';
    expect(parseSequenceLogoAlignment(input)).toEqual({ format: 'clustal', rows: [
      { id: 'first', description: '', sequence: 'A-CG-' }, { id: 'second', description: '', sequence: 'ATCGT' },
    ] });
    expect(parseSequenceLogoAlignment(input.replace('CLUSTAL W multiple sequence alignment', 'MUSCLE (3.8)')).format).toBe('clustal');
  });

  it('refuses silent sequence edits, duplicate records, empty records and incomplete CLUSTAL blocks', () => {
    for (const input of ['', '>a\nAC1G\n>b\nACG', '>a\n>b\nACG', '>a\nACG\n>b',
      '>a\nAC\n>a\nAC', '>\nAC', '>a\nAC\n>b\nA',
      'CLUSTAL\n\na AC\nb A-\n\na GT\n', 'CLUSTAL\n\na AC\nb A-\n\na GT\nc G-\n',
      'CLUSTAL\n\na AC\na AC\n', 'CLUSTAL\n\na AC 3\nb AC 2\n',
      'CLUSTAL\n\na AC\nb A\n', 'CLUSTAL\n\na AC\nb AC\n\ngarbage']) {
      expect(() => parseSequenceLogoAlignment(input)).toThrow();
    }
    expect(() => parseSequenceLogoAlignment('>a\n' + 'A'.repeat(1001))).toThrow('1,000 columns');
    expect(() => parseSequenceLogoAlignment(Array.from({ length: 1001 }, (_, i) => `>row${i}\nA`).join('\n'))).toThrow('1,000 sequences');
  });

  it('exports and freshly replays exact original input, identities, alphabet and null column information', async () => {
    const submitted = request(), result = await executeSequenceLogoRequest(submitted);
    expect(result.request).toEqual(submitted);
    expect(result.record.inputs[0].data).toEqual(submitted);
    expect(result.record.fields.logo.coverage).toEqual({ available: 4, total: 12, unit: 'records' });
    expect(result.record.parameters).toEqual({ alphabet: 'dna', background: 'uniform', correction: 'schneider-stephens', missingness: 'exclude-per-column' });
    expect(result.columns[1].totalBits).toBeNull();
    const content = serializeAnalysisRecord(result.record), fresh = await replaySequenceLogoRecord(content);
    expect(serializeAnalysisRecord(fresh.record)).toBe(content);
    expect(serializeAnalysisRecord((await replaySequenceLogoRecord('\uFEFF' + content)).record)).toBe(content);
    expect(fresh.alignment.rows.map(row => row.id)).toEqual(['first', 'second', 'third']);
    const tsv = exportSequenceLogoTsv(fresh.record);
    expect(tsv).toContain('position_1based\tresolved\tambiguous\tgaps\ttotal_sequences\tentropy_bits\tcorrection_bits\tinformation_bits');
    expect(tsv).toContain('2\t0\t3\t0\t3\t\t\t\t0\t0\t0\t0\t\t\t\t\n');
    expect(tsv).toContain('first\toriginal description\tAN.-\n');
  });

  it('captures source before hashing and binds selected alphabet, identity and provenance into replay', async () => {
    const input = request(), pending = executeSequenceLogoRequest(input);
    input.content = '>new\nAAA'; input.name = 'replacement'; input.source.description = 'replacement';
    const result = await pending;
    expect(result.request).toEqual(request());
    const protein = await executeSequenceLogoRequest({ ...request(), alphabet: 'protein' });
    expect(protein.record.cacheKey).not.toBe(result.record.cacheKey);
    const renamed = await executeSequenceLogoRequest({ ...request(), content: request().content.replace('>first', '>different') });
    expect(renamed.record.cacheKey).not.toBe(result.record.cacheKey);
    const demo = await executeSequenceLogoRequest({ ...request(), source: { ...request().source, kind: 'demo' } });
    expect(demo.record.fields.logo.kind).toBe('demo');
    expect(demo.record.cacheKey).not.toBe(result.record.cacheKey);
  });

  it('keeps imported textual labels inert in TSV while retaining the exact source in JSON', async () => {
    const submitted: SequenceLogoRequest = { ...request(), name: '=1+1',
      source: { kind: 'local', description: '+source', reference: '@reference' },
      content: '>=row -description\n-N\n>normal\nAN\n' };
    const result = await executeSequenceLogoRequest(submitted);
    const tsv = exportSequenceLogoTsv(result.record);
    expect(tsv).toContain("# source\t'=1+1\tlocal\t'+source\t'@reference\n");
    expect(tsv).toContain("'=row\t'-description\t'-N\n");
    expect(tsv).toContain('1\t1\t0\t1\t2\t0\t');
    expect(tsv).toContain('2\t0\t2\t0\t2\t\t\t\t0\t0\t0\t0\t\t\t\t\n');
    expect(result.record.inputs[0].data).toEqual(submitted);
  });

  it('rejects rehashed result changes and source/method changes by recomputing the whole experiment', async () => {
    const { record } = await executeSequenceLogoRequest(request());
    for (const change of [(value: AnalysisRecord) => { (value.fields.logo.value as unknown as { columns: LogoColumn[] }).columns[0].counts.A = 1; },
      (value: AnalysisRecord) => { value.parameters.alphabet = 'protein'; },
      (value: AnalysisRecord) => { value.inputs[0].description = 'unrelated source'; },
      (value: AnalysisRecord) => { delete value.parameters.correction; },
      (value: AnalysisRecord) => { value.seed = 42; },
      (value: AnalysisRecord) => { value.references[0].version = 'invented'; },
      (value: AnalysisRecord) => { value.fields.logo.label = 'Measured expression'; },
      (value: AnalysisRecord) => { value.fields.logo.coverage.available = 0; },
      (value: AnalysisRecord) => { value.fields.logo.limitations = ['No limitations']; },
      (value: AnalysisRecord) => { Object.assign(value, { claim: 'Experimentally proven' }); }]) {
      const forged = structuredClone(record); change(forged);
      await expect(replaySequenceLogoRecord(await rehash(forged))).rejects.toThrow('Fresh sequence-logo computation');
    }
    const altered = structuredClone(record);
    (altered.fields.logo.value as unknown as { columns: LogoColumn[] }).columns[0].counts.A = 1;
    expect(() => exportSequenceLogoTsv(altered)).toThrow('fresh computation');
  });

  it('refuses wrong selected alphabets and cancels publication after an asynchronous identity read', async () => {
    await expect(executeSequenceLogoRequest({ ...request(), content: '>protein\nAEF' })).rejects.toThrow('Unsupported dna');
    const controller = new AbortController(), pending = executeSequenceLogoRequest(request(), controller.signal);
    controller.abort();
    await expect(pending).rejects.toHaveProperty('name', 'AbortError');
    await expect(replaySequenceLogoRecord('{}', controller.signal)).rejects.toHaveProperty('name', 'AbortError');
  });
});

const cds = (id: number, startPos: number, endPos: number, overrides: Partial<GeneInfo> = {}): GeneInfo => ({
  id, startPos, endPos, strand: '+', name: `gene-${id}`, locusTag: null, product: null, type: 'CDS', ...overrides,
});
const genbank = (sequence: string, locations: string[], topology = 'circular') => ({ name: 'logo.gb',
  text: `LOCUS       LOGO ${sequence.length} bp DNA ${topology}\nFEATURES             Location/Qualifiers\n` +
    locations.map(location => `     CDS             ${location}\n`).join('') +
    `ORIGIN\n        1 ${sequence.toLowerCase()}\n//\n`,
});

describe('Exact annotated gene-start logo windows', () => {
  it('orients forward and reverse genomic flanks at the same explicit initiation codon', () => {
    const forward = buildGeneStartAlignment('A'.repeat(20) + 'ATG' + 'C'.repeat(37), [cds(1, 20, 50)], 'linear');
    expect(forward.windows).toHaveLength(1);
    expect(forward.windows[0]).toEqual({ geneId: 1, name: 'gene-1', anchor: 20, strand: '+', geneticCode: 1,
      startCodon: 'ATG', sequence: 'A'.repeat(20) + 'ATG' + 'C'.repeat(7), wrapped: false });
    // Genome positions 30..59 contain TTTTTTTCATGGGGGGGGGGGGGGGGGGGG:
    // reading leftward from base 39 gives ATG, with twenty complementary C upstream.
    const reverse = buildGeneStartAlignment('A'.repeat(30) + 'T'.repeat(7) + 'CAT' + 'G'.repeat(20),
      [cds(2, 10, 40, { strand: '-' })], 'linear');
    expect(reverse.windows[0]).toEqual({ geneId: 2, name: 'gene-2', anchor: 39, strand: '-', geneticCode: 1,
      startCodon: 'ATG', sequence: 'C'.repeat(20) + 'ATG' + 'A'.repeat(7), wrapped: false });
  });

  it('keeps forward and reverse origin-crossing join order from actual GenBank records', async () => {
    const forwardSequence = 'GGGTT' + 'C'.repeat(30) + 'A'.repeat(20) + 'ATGCC';
    const forward = (await importLocalGenomes(genbank(forwardSequence, ['join(56..60,1..16)']))).genomes[0];
    const first = buildGeneStartAlignment(forward.sequence, forward.phage.genes, forward.phage.localGenome!.topology);
    expect(first.windows[0].anchor).toBe(55);
    expect(first.windows[0].sequence).toBe('A'.repeat(20) + 'ATGCCGGGTT');
    expect(first.windows[0].wrapped).toBe(true);
    expect(first.excluded).toEqual([]);
    for (const topology of ['unknown', 'linear'] as const) {
      const unwrapped = buildGeneStartAlignment(forward.sequence, forward.phage.genes, topology);
      expect(unwrapped.windows).toEqual([]);
      expect(unwrapped.excluded[0].reason).toBe('genome-edge');
    }

    const reverseSequence = 'GGCAT' + 'T'.repeat(20) + 'C'.repeat(30) + 'AACCC';
    const reverse = (await importLocalGenomes(genbank(reverseSequence, ['complement(join(45..60,1..5))']))).genomes[0];
    const second = buildGeneStartAlignment(reverse.sequence, reverse.phage.genes, 'circular');
    expect(second.windows[0].anchor).toBe(4);
    expect(second.windows[0].strand).toBe('-');
    expect(second.windows[0].sequence).toBe('A'.repeat(20) + 'ATGCCGGGTT');
    expect(second.windows[0].wrapped).toBe(true);
  });

  it('handles initiation split across a circular origin but never splices an intron into genomic context', async () => {
    const sequence = 'TG' + 'C'.repeat(37) + 'A'.repeat(20) + 'A';
    const circular = (await importLocalGenomes(genbank(sequence, ['join(60,1..15)']))).genomes[0];
    const window = buildGeneStartAlignment(sequence, circular.phage.genes, 'circular');
    expect(window.windows[0].sequence).toBe('A'.repeat(20) + 'ATG' + 'C'.repeat(7));
    const split = cds(2, 20, 50, { qualifiers: { _segments: [{ start: 20, end: 21, strand: '+' }, { start: 40, end: 50, strand: '+' }] } });
    const spliced = buildGeneStartAlignment('C'.repeat(20) + 'A' + 'C'.repeat(19) + 'TG' + 'C'.repeat(18), [split]);
    expect(spliced.windows).toEqual([]);
    expect(spliced.excluded[0].reason).toBe('split-initiator');
  });

  it('does not collapse distinct starts sharing a locus tag or count a duplicate genomic start twice', () => {
    const sequence = 'C'.repeat(20) + 'ATG' + 'C'.repeat(37) + 'A'.repeat(20) + 'ATG' + 'C'.repeat(37);
    const result = buildGeneStartAlignment(sequence, [
      cds(1, 20, 50, { locusTag: 'same' }), cds(2, 80, 110, { locusTag: 'same' }), cds(3, 20, 55),
      cds(4, 30, 40, { type: 'gene' }),
    ]);
    expect(result.totalCds).toBe(3);
    expect(result.windows.map(row => row.anchor)).toEqual([20, 80]);
    expect(result.windows.map(row => row.sequence.slice(0, 20))).toEqual(['C'.repeat(20), 'A'.repeat(20)]);
    expect(result.excluded).toEqual([{ geneId: 3, name: 'gene-3', reason: 'duplicate-start' }]);
  });

  it('keeps complete initiation separate from partial, ambiguous and unsupported annotations', () => {
    const sequence = 'C'.repeat(20) + 'ATG' + 'C'.repeat(37);
    for (const [qualifiers, reason] of [
      [{ codon_start: 2 }, 'partial-start'], [{ codon_start: 3 }, 'partial-start'], [{ codon_start: 'unknown' }, 'partial-start'],
      [{ pseudo: '' }, 'unsupported-annotation'], [{ exception: 'RNA editing' }, 'unsupported-annotation'],
      [{ partial: true }, 'unsupported-annotation'], [{ transl_table: 2 }, 'unsupported-code'],
      [{ _location: '<21..50' }, 'unsupported-annotation'], [{ _location: '22..50' }, 'invalid-location'],
      [{ _segments: [{ start: 20, end: 50, strand: '+', partial5Prime: true }] }, 'unsupported-annotation'],
      [{ _segments: [{ start: 20, end: 50, strand: '+', partial3Prime: true }] }, 'unsupported-annotation'],
      [{ _segments: null }, 'invalid-location'],
      [{ _segments: [{ start: 20, end: 30, strand: '+' }, { start: 25, end: 50, strand: '+' }] }, 'invalid-location'],
      [{ _segments: [{ start: 20, end: 30, strand: '+' }, { start: 40, end: 50, strand: '-' }] }, 'invalid-location'],
    ] as const) {
      const result = buildGeneStartAlignment(sequence, [cds(1, 20, 50, { qualifiers })]);
      expect(result.windows).toEqual([]);
      expect(result.excluded[0].reason).toBe(reason);
    }
    expect(buildGeneStartAlignment('C'.repeat(20) + 'ANG' + 'C'.repeat(37), [cds(1, 20, 50)]).excluded[0].reason).toBe('unresolved-start');
    expect(buildGeneStartAlignment(sequence, [cds(1, 20, 22)]).excluded[0].reason).toBe('unresolved-start');
    expect(buildGeneStartAlignment(sequence, [cds(1, 20, 61)]).excluded[0].reason).toBe('invalid-location');
    expect(buildGeneStartAlignment('ATG', [cds(1, 0, 3)], 'circular').excluded[0].reason).toBe('genome-edge');
  });

  it('uses the explicitly annotated genetic code without guessing a bacterial default', () => {
    const sequence = 'C'.repeat(20) + 'GTG' + 'C'.repeat(37);
    expect(buildGeneStartAlignment(sequence, [cds(1, 20, 50)]).excluded[0].reason).toBe('unsupported-initiator');
    const bacterial = buildGeneStartAlignment(sequence, [cds(1, 20, 50, { qualifiers: { transl_table: '11' } })]);
    expect(bacterial.windows[0].startCodon).toBe('GTG');
    expect(bacterial.windows[0].geneticCode).toBe(11);
    expect(buildGeneStartAlignment(sequence, [cds(1, 20, 50, { qualifiers: { transl_table: 15 } })]).excluded[0].reason).toBe('unsupported-initiator');
  });

  it('retains unresolved flanking bases at their original coordinates', () => {
    const sequence = 'NNRY' + 'A'.repeat(16) + 'ATG' + 'C'.repeat(37);
    const result = buildGeneStartAlignment(sequence.toLowerCase(), [cds(1, 20, 50)]);
    expect(result.windows[0].sequence).toBe('NNRY' + 'A'.repeat(16) + 'ATG' + 'C'.repeat(7));
    expect(result.totalCds).toBe(result.windows.length + result.excluded.length);
    expect(() => buildGeneStartAlignment('---ATG', [cds(1, 3, 6)])).toThrow('original genomic positions');
    expect(buildGeneStartAlignment('', []).windows).toEqual([]);
  });
});
