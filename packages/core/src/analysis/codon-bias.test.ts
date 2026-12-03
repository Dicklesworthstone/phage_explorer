import { describe, expect, it } from 'bun:test';
import {
  CODON_FAMILIES,
  analyzeCodonBias,
  computeEffectiveNumberOfCodons,
  computeGC3,
  computeRSCU,
  analyzeAnnotatedCodonBias, computeObservedEffectiveCodonNumber, executeAnnotatedCodonBiasRequest,
  replayAnnotatedCodonBiasRecord, exportAnnotatedCodonBiasTsv, validateAnnotatedCodonBiasRequest,
  type AnnotatedCodonBiasRequest,
} from './codon-bias';
import { reverseComplement } from '../codons';
import { createAnalysisRecord, serializeAnalysisRecord } from '../analysis-result';
import type { GeneInfo } from '../types';

describe('Codon bias', () => {
  it('computeGC3 > computes GC fraction at third codon position', () => {
    // AAA (A), GGG (G), CCC (C) => 2/3 are G/C at third base.
    expect(computeGC3('AAAGGGCCC')).toBeCloseTo(2 / 3, 6);
    expect(computeGC3('')).toBe(0);
    // AAA | NCC | GGT: known third positions A,C,T; removing N shifts them.
    expect(computeGC3('AAANCCGGT')).toBeCloseTo(1 / 3, 12);
    expect(computeGC3('aaAnccggt')).toBeCloseTo(1 / 3, 12);
    expect(computeGC3('AANCCN')).toBe(0);
  });

  it('computeRSCU > computes expected values for a simple 2-codon family (F: TTT/TTC)', () => {
    const rscu = computeRSCU({ TTT: 10, TTC: 0 });
    const ttt = rscu.find((r) => r.codon === 'TTT');
    const ttc = rscu.find((r) => r.codon === 'TTC');

    expect(ttt).toBeDefined();
    expect(ttc).toBeDefined();
    expect(ttt?.rscu).toBeCloseTo(2, 6);
    expect(ttt?.frequency).toBe(1);
    expect(ttt?.isPreferred).toBe(true);
    expect(ttc?.rscu).toBe(0);
    expect(ttc?.frequency).toBe(0);
    expect(ttc?.isPreferred).toBe(false);
  });

  it('computeEffectiveNumberOfCodons > decreases for more biased synonymous usage', () => {
    const uniformCounts: Record<string, number> = {};
    const biasedCounts: Record<string, number> = {};

    for (const codons of Object.values(CODON_FAMILIES)) {
      for (const codon of codons) {
        uniformCounts[codon] = 10;
      }
      const first = codons[0];
      if (first) biasedCounts[first] = 10;
    }

    const ncUniform = computeEffectiveNumberOfCodons(computeRSCU(uniformCounts));
    const ncBiased = computeEffectiveNumberOfCodons(computeRSCU(biasedCounts));
    expect(ncUniform).toBeGreaterThan(ncBiased);
    expect(ncUniform).toBeLessThanOrEqual(61);
    expect(ncBiased).toBeGreaterThanOrEqual(20);
  });

  it('analyzeCodonBias > flags preferred codons for strong single-codon usage', () => {
    const seq = 'TTT'.repeat(5);
    const bias = analyzeCodonBias(seq);

    expect(bias.totalCodons).toBe(5);
    expect(bias.gcContent).toBe(0);
    expect(bias.gc3Content).toBe(0);
    expect(bias.preferredCodons).toContain('TTT');
    expect(bias.avoidedCodons).toContain('TTC');
    expect(bias.biasScore).toBeGreaterThanOrEqual(0);
    expect(bias.biasScore).toBeLessThanOrEqual(1);
  });
});

const cds = (id: number, startPos: number, endPos: number, strand = '+', qualifiers: GeneInfo['qualifiers'] = {}): GeneInfo => ({
  id, name: 'gene-' + id, locusTag: null, startPos, endPos, strand, product: null, type: 'CDS', qualifiers,
});
const source = { name: 'Hand-counted private annotation', accession: null, source: 'local' as const };
const annotated = (sequence: string, genes: GeneInfo[]): AnnotatedCodonBiasRequest => ({ sequence, genes, source });

describe('Exact annotated CDS codon composition', () => {
  it('counts both strands without intergenic/cross-gene triplets and excludes initiators/stops', () => {
    // +: ATG TTT TTC TTT TAA; -: GTG TTC TTC TTT TAG.
    // Six elongation codons, TTT=3/TTC=3; GC=3/18, GC3=3/6.
    const sequence = 'CC' + 'ATGTTTTTCTTTTAA' + 'CCC' + reverseComplement('GTGTTCTTCTTTTAG') + 'CC';
    const result = analyzeAnnotatedCodonBias(annotated(sequence, [cds(1, 2, 17, '+', { transl_table: 11 }), cds(2, 20, 35, '-', { transl_table: 11 })]));
    expect(result.annotatedCds).toBe(2); expect(result.includedCds).toBe(2); expect(result.excludedCds).toEqual([]);
    const group = result.groups[0];
    expect(group.geneticCode).toBe(11); expect(group.senseCodons).toBe(6);
    expect(group.codonCounts.TTT).toBe(3); expect(group.codonCounts.TTC).toBe(3);
    for (const codon of ['ATG', 'GTG', 'TAA', 'TAG']) expect(group.codonCounts[codon]).toBe(0);
    expect(group.rscu.find(row => row.codon === 'TTT')!.rscu).toBe(1);
    expect(group.gcContent).toBeCloseTo(1 / 6, 12); expect(group.gc3Content).toBe(0.5);
    expect(group.nc.value).toBe(null); expect(group.nc.reason).toContain('3, 4, 6');
    expect(group.avoidedCodons).toEqual([]); expect(group.missingFamilies).toContain('L');
    expect(group.genes.map(gene => [gene.initiatorExcluded, gene.terminalStopExcluded])).toEqual([[true, true], [true, true]]);
  });

  it('respects reverse-strand joined transcript order and codon_start', () => {
    // complement(join(1..6,10..15)) = ATG TTT TTC TAA.
    const sequence = reverseComplement('TTCTAA') + 'GGG' + reverseComplement('ATGTTT');
    const joined = cds(1, 0, 15, '-', { transl_table: 11, _location: 'complement(join(1..6,10..15))',
      _segments: [{ start: 9, end: 15, strand: '-' }, { start: 0, end: 6, strand: '-' }] });
    const group = analyzeAnnotatedCodonBias(annotated(sequence, [joined])).groups[0];
    expect(group.senseCodons).toBe(2); expect(group.codonCounts.TTT).toBe(1); expect(group.codonCounts.TTC).toBe(1);
    expect(group.codonCounts.GGG).toBe(0); expect(group.genes[0].segments.map(part => part.start)).toEqual([9, 0]);
    const offset = analyzeAnnotatedCodonBias(annotated('CTTTTTCTAA', [cds(1, 0, 10, '+', { codon_start: 2, transl_table: 11 })])).groups[0];
    expect(offset.senseCodons).toBe(2); expect(offset.codonCounts.TTT).toBe(1); expect(offset.codonCounts.TTC).toBe(1);
    expect(offset.genes[0].segments).toEqual([{ start: 1, end: 10, strand: '+' }]);
    expect(offset.genes[0].initiatorExcluded).toBe(false);
  });

  it('keeps alternate-code groups separate without reusing standard Nc coefficients', () => {
    const parts = ['ATGTGATGGTAA', 'ATGTAGCAACAGTAA', 'ATGTGAGGTGGCGGAGGGTAA'];
    let start = 0;
    const genes = parts.map((part, index) => { const gene = cds(index + 1, start, start + part.length, '+', { transl_table: [4, 15, 25][index] }); start += part.length; return gene; });
    const groups = analyzeAnnotatedCodonBias(annotated(parts.join(''), genes)).groups;
    expect(groups.map(group => group.geneticCode)).toEqual([4, 15, 25]);
    for (const [index, codon, aa, size] of [[0, 'TGA', 'W', 2], [1, 'TAG', 'Q', 3], [2, 'TGA', 'G', 5]] as const) {
      const row = groups[index].rscu.find(row => row.codon === codon)!;
      expect(row.aminoAcid).toBe(aa); expect(row.familySize).toBe(size); expect(row.rscu).toBe(1);
      expect(groups[index].senseCodons).toBe(size); expect(groups[index].nc.value).toBe(null);
      expect(groups[index].nc.reason).toContain('alternative genetic code');
    }
  });

  it('accounts for duplicate, unresolved, partial, pseudogene, invalid-code, stop and inconsistent annotations', () => {
    const sequence = 'ATGTTTTAAATGNNNTAAATGTGATAA';
    const result = analyzeAnnotatedCodonBias(annotated(sequence, [
      cds(1, 0, 9), cds(2, 0, 9), cds(3, 9, 18), cds(4, 0, 9, '+', { pseudo: true }),
      cds(5, 0, 9, '+', { transl_table: 99 }), cds(6, 18, 27),
      cds(7, 0, 9, '+', { _location: '<1..9' }), cds(8, 0, 9, '+', { _location: '10..18' }),
      cds(9, 0, 9, '+', { transl_table: true }), cds(10, 0, 9, '+', { translation: 'WRONG' }),
    ]));
    expect(result.annotatedCds).toBe(10); expect(result.includedCds).toBe(1); expect(result.excludedCds).toHaveLength(9);
    const reason = (id: number) => result.excludedCds.find(gene => gene.geneId === id)!.reasons.join(' ');
    expect(reason(2)).toContain('Duplicate'); expect(reason(3)).toContain('unresolved'); expect(reason(4)).toContain('pseudo');
    expect(reason(5)).toContain('translation table'); expect(reason(6)).toContain('internal stop'); expect(reason(7)).toContain('incomplete');
    expect(reason(8)).toContain('disagrees'); expect(reason(9)).toContain('Invalid /transl_table'); expect(reason(10)).toContain('translation differs');
    expect(result.groups[0].senseCodons).toBe(1);
  });

  it('counts distinct copies/overlapping CDS independently but suppresses an identical annotation', () => {
    const copies = analyzeAnnotatedCodonBias(annotated('ATGTTTTAACCATGTTTTAA', [cds(1, 0, 9), cds(2, 11, 20), cds(3, 0, 9)]));
    expect(copies.includedCds).toBe(2); expect(copies.groups[0].senseCodons).toBe(2);
    expect(copies.excludedCds[0].geneId).toBe(3);
    const overlap = analyzeAnnotatedCodonBias(annotated('ATGTTTTTTTAAATGTAA', [cds(1, 0, 12), cds(2, 3, 12), cds(3, 12, 18)]));
    expect(overlap.includedCds).toBe(2); expect(overlap.groups[0].senseCodons).toBe(4);
    expect(overlap.excludedCds[0].reasons[0]).toContain('No elongation');
  });

  it('recognizes adjacent-segment representations of the same transcript on both strands', () => {
    const sequence = 'ATGTTTTTCTAA' + reverseComplement('ATGTTTTTCTAA');
    const result = analyzeAnnotatedCodonBias(annotated(sequence, [
      cds(1, 0, 12, '+', { _location: 'join(1..6,7..12)',
        _segments: [{ start: 0, end: 6, strand: '+' }, { start: 6, end: 12, strand: '+' }] }),
      cds(2, 0, 12),
      cds(3, 12, 24, '-', { _location: 'complement(join(13..18,19..24))',
        _segments: [{ start: 18, end: 24, strand: '-' }, { start: 12, end: 18, strand: '-' }] }),
      cds(4, 12, 24, '-'),
    ]));
    expect(result.includedCds).toBe(2);
    expect(result.excludedCds.map(gene => gene.geneId)).toEqual([2, 4]);
    expect(result.excludedCds.every(gene => gene.reasons[0].includes('Duplicate'))).toBe(true);
    const group = result.groups[0];
    expect(group.codonCounts.TTT).toBe(2); expect(group.codonCounts.TTC).toBe(2);
    expect(group.senseCodons).toBe(4);
    // Deduplication must retain the originals' supplied transcript segmentation.
    expect(group.genes.map(gene => gene.segments)).toEqual([
      [{ start: 0, end: 6, strand: '+' }, { start: 6, end: 12, strand: '+' }],
      [{ start: 18, end: 24, strand: '-' }, { start: 12, end: 18, strand: '-' }],
    ]);
  });

  it('does not manufacture annotations for FASTA, accepts no unsupported DNA, and bounds work', () => {
    const empty = analyzeAnnotatedCodonBias(annotated('ATGTTTTAA', []));
    expect(empty.groups).toEqual([]); expect(empty.annotatedCds).toBe(0);
    expect(() => validateAnnotatedCodonBiasRequest(annotated('ATGTTTTAA', [cds(1, 0, 9), cds(1, 0, 9)]))).toThrow('unique');
    expect(() => validateAnnotatedCodonBiasRequest(annotated('AUGTTTTAA', []))).toThrow('IUPAC DNA');
    expect(() => analyzeAnnotatedCodonBias(annotated('A'.repeat(1000), [cds(1, 0, 20_000_001)]))).toThrow('projected bases');
    const controller = new AbortController(); controller.abort();
    expect(() => analyzeAnnotatedCodonBias(annotated('ATGTTTTAA', []), controller.signal)).toThrow('cancelled');
  });
});

describe('Observed Wright Nc', () => {
  it('matches a hand-derived finite-sample homozygosity example', () => {
    const counts: Record<string, number> = {};
    for (const [aa, codons] of Object.entries(CODON_FAMILIES)) {
      if (aa === '*' || codons.length === 1) continue;
      counts[codons[0]] = 8; counts[codons[1]] = 2;
    }
    // Each F=(8*7+2*1)/(10*9)=29/45; Nc=2+(9+1+5+3)/(29/45).
    const nc = computeObservedEffectiveCodonNumber(computeRSCU(counts), 11);
    expect(nc.value).toBeCloseTo(2 + 810 / 29, 12); expect(nc.rawValue).toBe(nc.value); expect(nc.clipped).toBe(false);
    expect(nc.classes.map(group => group.observedFamilies)).toEqual([9, 1, 5, 3]);
    for (const group of nc.classes) expect(group.meanHomozygosity).toBeCloseTo(29 / 45, 14);
  });

  it('retains a sampling-corrected overshoot and does not replace zero homozygosity', () => {
    const uniform = Object.fromEntries(Object.values(CODON_FAMILIES).flat().map(codon => [codon, 10]));
    const nc = computeObservedEffectiveCodonNumber(computeRSCU(uniform), 1);
    expect(nc.value).toBe(61); expect(nc.clipped).toBe(true);
    expect(nc.rawValue).toBeCloseTo(2 + (9 * 19 + 29 + 5 * 39 + 3 * 59) / 9, 12);
    const once = Object.fromEntries(Object.values(CODON_FAMILIES).flat().map(codon => [codon, 1]));
    expect(computeObservedEffectiveCodonNumber(computeRSCU(once), 1).value).toBe(null);
    const biased = Object.fromEntries(Object.values(CODON_FAMILIES).map(codons => [codons[0], 10]));
    expect(computeObservedEffectiveCodonNumber(computeRSCU(biased), 1).value).toBe(20);
  });
});

describe('Portable annotated-codon evidence', () => {
  it('round-trips exact source, coordinates, exclusions and per-code results', async () => {
    const result = await executeAnnotatedCodonBiasRequest(annotated('ATGTTTTTCTAA', [cds(1, 0, 12, '+', { transl_table: 11 })]));
    const replayed = await replayAnnotatedCodonBiasRecord(serializeAnalysisRecord(result.record));
    expect(replayed).toEqual(result); expect(result.record.inputs[0].data).toEqual(result.request);
    expect(exportAnnotatedCodonBiasTsv(result.record)).toContain('TTT\tF\t1\t1\t2');
    expect(exportAnnotatedCodonBiasTsv(result.record)).toContain('included_cds');
  });

  it('rejects freshly rehashed false counts, changed source, and misleading evidence labels', async () => {
    const result = await executeAnnotatedCodonBiasRequest(annotated('ATGTTTTTCTAA', [cds(1, 0, 12)]));
    for (const change of ['counts', 'source', 'label']) {
      const mutated = structuredClone(result.record);
      if (change === 'counts') (mutated.fields.analysis.value as unknown as { groups: Array<{ codonCounts: Record<string, number> }> }).groups[0].codonCounts.TTT = 2;
      else if (change === 'source') (mutated.inputs[0].data as unknown as AnnotatedCodonBiasRequest).sequence = 'ATGTTCTTCTAA';
      else mutated.fields.analysis.label = 'Measured translational fitness';
      const rehashed = await createAnalysisRecord(mutated);
      await expect(replayAnnotatedCodonBiasRecord(serializeAnalysisRecord(rehashed))).rejects.toThrow();
    }
  });

  it('snapshots mutable caller source before hashing and protects spreadsheet-leading labels', async () => {
    const request = annotated('ATGTTTTTCTAA', [cds(1, 0, 12)]); request.source = { ...source, name: '=IMPORTDATA(private)' };
    const pending = executeAnnotatedCodonBiasRequest(request);
    request.genes[0].name = 'Changed'; request.sequence = 'ATGTTCTTCTAA'; request.source.name = 'Relabeled';
    const result = await pending;
    expect(result.request.genes[0].name).toBe('gene-1'); expect(result.request.sequence).toBe('ATGTTTTTCTAA');
    expect(exportAnnotatedCodonBiasTsv(result.record)).toContain("\t'=IMPORTDATA(private)\t");
  });
});
