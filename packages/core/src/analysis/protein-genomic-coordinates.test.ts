import { describe, expect, it } from 'bun:test';
import { prepareProteinGenomicCds, resolveProteinGenomicCds, prepareProteinCoordinateInput,
  validateProteinCoordinateInput, PROTEIN_COORDINATE_LIMITS } from '../protein-reference';
import { createAnalysisRecord, serializeAnalysisRecord } from '../analysis-result';
import { replayAnalysisRecord } from '../analysis-replay';
import { createProteinCoordinateExperiment, replayProteinCoordinateExperiment, exportProteinCoordinateTsv,
  GENOMIC_PROTEIN_COORDINATE_METHOD } from './tail-fiber-structure';
import { mapCdsResidueRange } from '../phase-portraits';

function genbank(dna = 'AATCCCCGTAGTAA', location = 'join(1..3,8..14)',
  qualifiers = ['/codon_start=2', '/transl_table=15', '/translation="MQ"']) {
  return { name: 'original-private.gb', text: '\uFEFF' + [
    `LOCUS       PRIVATE ${dna.length} bp DNA circular`, 'ACCESSION   PRIVATE', 'VERSION     PRIVATE.1',
    'FEATURES             Location/Qualifiers', '     CDS             ' + location,
    '                     /gene="joined"', ...qualifiers.map(value => '                     ' + value),
    'ORIGIN', '        1 ' + dna.toLowerCase(), '//', '',
  ].join('\r\n') };
}
const selection = { accession: 'PRIVATE.1', geneId: 1 };
const cif = '\uFEFFdata_literal\r\nloop_\r\n' + ['group_PDB', 'type_symbol', 'label_atom_id', 'label_alt_id',
  'label_comp_id', 'label_asym_id', 'label_seq_id', 'auth_asym_id', 'auth_seq_id', 'pdbx_PDB_ins_code',
  'Cartn_x', 'Cartn_y', 'Cartn_z', 'occupancy', 'pdbx_PDB_model_num'].map(name => '_atom_site.' + name).join('\r\n') + '\r\n' +
  'ATOM C CA . MET A 1 Z 73 ? 0 0 0 1 1\r\nATOM C CA . GLN A 2 Z 74 A 3 4 0 1 1\r\n#\r\n';
async function coordinateInput(source = genbank()) {
  const linked = await prepareProteinGenomicCds(source, selection);
  const input = prepareProteinCoordinateInput(cif, `>${linked.protein.id}\n${linked.protein.sequence}`, 'literal.cif',
    { labelAsymId: 'A', proteinStart: 1 }, { kind: 'local', description: 'Literal coordinates; not a biological reference', reference: null });
  return validateProteinCoordinateInput({ ...input, genomicCds: linked.source });
}

describe('exact genomic CDS sources for local protein coordinates', () => {
  it('retains complete original source text and reconstructs joined, phased and recoded forward/reverse CDSs', async () => {
    for (const [source, expected] of [
      [genbank(), [{ start: 1, end: 3, strand: '+' }, { start: 7, end: 8, strand: '+' }]],
      [genbank('TTACTACGGGGATT', 'complement(join(1..7,12..14))'),
        [{ start: 11, end: 13, strand: '-' }, { start: 6, end: 7, strand: '-' }]],
    ] as const) {
      const selected = { ...selection }, pending = prepareProteinGenomicCds(source, selected);
      selected.geneId = 2; // The submitted selector, like source text, is captured before yielding.
      const resolved = await pending;
      expect(resolved.source.input).toEqual(source);
      expect(resolved.reference.cds).toBe('ATGTAGTAA'); expect(resolved.reference.protein).toBe('MQ*');
      expect(resolved.protein.sequence).toBe('MQ'); expect(resolved.reference.geneticCode).toBe(15);
      expect(mapCdsResidueRange(resolved.reference, 0, 1)).toEqual([...expected]);
      expect((await resolveProteinGenomicCds(resolved.source)).source).toEqual(resolved.source);
      expect(resolved.genome.sequence.length).toBe(14);
    }
  });

  it('uses native GFF3 phase semantics and preserves original GFF3 rows', async () => {
    const input = { name: 'private.gff3', text: '\uFEFF##gff-version 3\r\n' +
      'c\ttool\tCDS\t1\t3\t.\t+\t1\tID=cds;transl_table=11\r\n' +
      'c\ttool\tCDS\t6\t12\t.\t+\t1\tID=cds;transl_table=11\r\n##FASTA\r\n>c\r\nCATCCGAAATAA\r\n' };
    const resolved = await prepareProteinGenomicCds(input, { accession: 'c', geneId: 1 });
    expect(resolved.source.input.text).toBe(input.text); expect(resolved.protein.sequence).toBe('MK');
    expect(resolved.reference.codonStart).toBe(2);
    expect(mapCdsResidueRange(resolved.reference, 0, 1)).toEqual([
      { start: 1, end: 3, strand: '+' }, { start: 5, end: 6, strand: '+' },
    ]);
    expect(resolved.gene.qualifiers?._gff3).toBeDefined();
  });

  it('preserves circular-origin transcript order and excludes the terminal stop from protein positions', async () => {
    const resolved = await prepareProteinGenomicCds(genbank('TAGTAACCCATG', 'join(10..12,1..6)',
      ['/transl_table=15', '/translation="MQ"']), selection);
    expect(resolved.protein.sequence).toBe('MQ');
    expect(mapCdsResidueRange(resolved.reference, 0, 2)).toEqual([
      { start: 9, end: 12, strand: '+' }, { start: 0, end: 3, strand: '+' },
    ]);
    expect(mapCdsResidueRange(resolved.reference, 2, 3)).toEqual([]);
  });

  it('refuses partial, ambiguous, mismatched and unsupported translation sources', async () => {
    for (const source of [
      genbank('AATCCCCGTAGTAA', 'join(<1..3,8..14)'), genbank('AATCCCCGNAGTAA'),
      genbank('AATCCCCGTAGTAA', 'join(1..3,8..14)', ['/codon_start=2', '/transl_table=15', '/translation="MK"']),
      genbank('AATCCCCGTAGTAA', 'join(1..3,8..14)', ['/codon_start=2', '/transl_table=2']),
      genbank('AATCCCCGTAGTAA', 'join(1..3,8..14)', ['/codon_start=2', '/transl_table=15', '/transl_except="(pos:1..3,aa:Sec)"']),
    ]) await expect(prepareProteinGenomicCds(source, selection)).rejects.toThrow();
    await expect(prepareProteinGenomicCds(genbank(), { ...selection, geneId: 2 })).rejects.toThrow(/absent/);
    await expect(prepareProteinGenomicCds(genbank(), { ...selection, accession: 'OTHER.1' })).rejects.toThrow(/exactly/);
  });

  it('checks source content identity, complete protein equality, byte bounds and cancellation', async () => {
    const input = await coordinateInput();
    const changed = structuredClone(input.genomicCds!); changed.input.text = changed.input.text.replace('aatccccgtagtaa', 'aatacccgtagtaa');
    await expect(resolveProteinGenomicCds(changed)).rejects.toThrow(/identity/);
    await expect(createProteinCoordinateExperiment({ ...input, protein: { ...input.protein, sequence: 'MK' } })).rejects.toThrow(/complete reconstructed/);
    expect(() => validateProteinCoordinateInput({ ...input, genomicCds: { ...input.genomicCds,
      input: { name: 'large.gb', text: 'A'.repeat(PROTEIN_COORDINATE_LIMITS.bytes + 1) } } })).toThrow(/4 MiB/);
    await expect(resolveProteinGenomicCds(input.genomicCds, AbortSignal.abort())).rejects.toThrow();
    await expect(createProteinCoordinateExperiment(input, {}, AbortSignal.abort())).rejects.toThrow();
  });
});

describe('genomic codons → observed coordinates → portable experiment', () => {
  it('replays original source and literal 3-4-5 geometry, genomic codons and opt-in sampled surface area', async () => {
    const input = await coordinateInput();
    const experiment = await createProteinCoordinateExperiment(input, { contactCutoffAngstrom: 5, minSequenceSeparation: 1,
      surface: { probeRadiusAngstrom: 1.4, pointsPerAtom: 9600 } });
    expect(experiment.record.method).toEqual(GENOMIC_PROTEIN_COORDINATE_METHOD);
    expect(experiment.input.structure.content).toBe(cif); expect(experiment.input.genomicCds!.input).toEqual(genbank());
    expect(experiment.result.contacts.map(row => row.distanceAngstrom)).toEqual([5]);
    expect(experiment.result.residues.map(row => row.genomic)).toEqual([
      { codon: 'ATG', segments: [{ start: 1, end: 3, strand: '+' }, { start: 7, end: 8, strand: '+' }] },
      { codon: 'TAG', segments: [{ start: 8, end: 11, strand: '+' }] },
    ]);
    expect(experiment.result.genomicCds).toMatchObject({ accession: 'PRIVATE.1', geneId: 1, geneticCode: 15, codonStart: 2, format: 'genbank' });
    // Two equal expanded carbon spheres at distance 5: subtract both buried
    // spherical caps from 8πr². This checks a literal geometric oracle, not a
    // biological surface or complete-atom claim. Finite quadrature tolerance.
    const radius = 1.7 + 1.4, analytic = 8 * Math.PI * radius * radius - 2 * Math.PI * radius * (2 * radius - 5);
    expect(Math.abs(experiment.result.surface!.complexSasaAngstrom2 - analytic)).toBeLessThan(.3);
    expect(experiment.result.surface!.coverage.incompleteResidues).toBe(2);
    const tsv = exportProteinCoordinateTsv(experiment.record);
    expect(tsv).toContain('genomic_segments_0based_half_open_transcript_order'); expect(tsv).toContain('\tATG\t');
    expect(tsv).toContain('original-private.gb');
    const replay = await replayProteinCoordinateExperiment(serializeAnalysisRecord(experiment.record));
    expect(replay.record.resultId).toBe(experiment.record.resultId); expect(replay.result).toEqual(experiment.result);
    const standalone = await replayAnalysisRecord(serializeAnalysisRecord(experiment.record), 'tsv');
    expect(standalone.record.resultId).toBe(experiment.record.resultId); expect(standalone.exportText).toBe(tsv);
  });

  it('rejects a rehashed wrong genomic codon mapping on fresh replay', async () => {
    const experiment = await createProteinCoordinateExperiment(await coordinateInput());
    const altered = structuredClone(experiment.record);
    const geometry = altered.fields.geometry.value as unknown as typeof experiment.result;
    geometry.residues[0].genomic!.segments[0].start = 0;
    const resigned = await createAnalysisRecord(altered);
    await expect(replayProteinCoordinateExperiment(serializeAnalysisRecord(resigned))).rejects.toThrow(/differs/);
  });
});
