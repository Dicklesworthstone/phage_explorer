import { describe, expect, test } from 'bun:test';
import { analyzeStructuralConstraints, predictMutationEffect } from './structure-constraints';
import type { GeneInfo } from './types';

const makeGene = (start: number, end: number, strand: '+' | '-'): GeneInfo => ({
  id: 1,
  name: 'Major capsid',
  locusTag: 'gp23',
  startPos: start,
  endPos: end,
  strand,
  product: 'capsid protein',
  type: 'CDS',
});

describe('analyzeStructuralConstraints', () => {
  test('does not infer a full structural protein from a partial coding fragment', () => {
    const sequence = 'ATGGCTGCTGGTTAA';
    for (const qualifiers of [
      { _location: '<1..15' },
      { _location: 'complement(1..>15)' },
      { _segments: [{ start: 0, end: 15, strand: '+', partial3Prime: true }] },
      { partial: '' },
    ]) {
      const gene = { ...makeGene(0, sequence.length, '+'), qualifiers };
      expect(analyzeStructuralConstraints(sequence, [gene]).proteins).toEqual([]);
    }
  });

  test('scores structural genes on forward strand', () => {
    // Simple capsid-like ORF: ATG GCT GCT GGT TAA -> MAAG*
    const seq = 'ATGGCTGCTGGTTAA';
    const genes = [makeGene(0, seq.length, '+')];

    const report = analyzeStructuralConstraints(seq, genes);
    expect(report.proteins.length).toBe(1);
    const protein = report.proteins[0];
    expect(protein.role).toBe('capsid');
    expect(protein.residues.length).toBeGreaterThan(0);
    expect(protein.avgFragility).toBeGreaterThanOrEqual(0);
    expect(protein.avgFragility).toBeLessThanOrEqual(1);
    expect(protein.hotspots.length).toBeGreaterThan(0);
  });

  test('handles reverse strand translation', () => {
    // Reverse complement of above seq still yields valid AA sequence
    const seq = 'TTAAC CAGCAGCCAT'.replace(/\s+/g, ''); // reverse complement
    const genes = [makeGene(0, seq.length, '-')];
    const report = analyzeStructuralConstraints(seq, genes);
    expect(report.proteins.length).toBe(1);
    const protein = report.proteins[0];
    expect(protein.residues.length).toBeGreaterThan(0);
  });

  test('scores exact joined, reverse and offset CDS residues without a terminal stop', () => {
    const expected = analyzeStructuralConstraints('ATGAAAGCTTAA', [makeGene(0, 12, '+')]).proteins[0];
    expect(expected.residues.map(residue => residue.aa).join('')).toBe('MKA');
    const fixtures: Array<[string, GeneInfo]> = [
      ['atGAaaGcttAa', makeGene(0, 12, '+')],
      ['ttAaGcTTtcAT', makeGene(0, 12, '-')],
      ['ATGAAACCGCTTAA', { ...makeGene(0, 14, '+'), qualifiers: { _segments: [
        { start: 0, end: 6, strand: '+' }, { start: 8, end: 14, strand: '+' },
      ] } }],
      ['TTAAGCGGTTTCAT', { ...makeGene(0, 14, '-'), qualifiers: { _segments: [
        { start: 8, end: 14, strand: '-' }, { start: 0, end: 6, strand: '-' },
      ] } }],
      ['AATGAAAGCTTAA', { ...makeGene(0, 13, '+'), qualifiers: { codon_start: 2 } }],
      ['AAAGCTTAACCATG', { ...makeGene(0, 14, '+'), qualifiers: { _segments: [
        { start: 11, end: 14, strand: '+' }, { start: 0, end: 9, strand: '+' },
      ] } }],
    ];
    for (const [sequence, gene] of fixtures) {
      expect(analyzeStructuralConstraints(sequence, [gene]).proteins[0]).toEqual(expected);
    }
  });

  test('honors explicit recoding tables and does not score unresolved or unsupported proteins', () => {
    const gene = makeGene(0, 12, '+');
    const recoded = analyzeStructuralConstraints('GTGTGAGCTTAA', [{ ...gene, qualifiers: { transl_table: 25 } }]);
    expect(recoded.proteins[0].residues.map(residue => residue.aa).join('')).toBe('MGA');
    for (const annotation of [
      { ...gene, type: 'gene' },
      { ...gene, strand: null },
      { ...gene, startPos: -1 },
      { ...gene, endPos: 15 },
      { ...gene, qualifiers: { transl_table: 2 } },
      { ...gene, qualifiers: { pseudo: '' } },
      { ...gene, qualifiers: { transl_except: '(pos:1..3,aa:Sec)' } },
      { ...gene, qualifiers: { translation: 'WRONG' } },
    ]) {
      expect(analyzeStructuralConstraints('ATGAAAGCTTAA', [annotation]).proteins).toEqual([]);
    }
    for (const sequence of ['ATGNNNGCTTAA', 'ATGTAGGCTTAA', 'ATGAAAGCTTA']) {
      expect(analyzeStructuralConstraints(sequence, [makeGene(0, sequence.length, '+')]).proteins).toEqual([]);
    }
  });

});

describe('predictMutationEffect', () => {
  test('returns stable vs unstable changes', () => {
    const mild = predictMutationEffect('A', 'G', 0.1);
    const harsh = predictMutationEffect('A', 'W', 0.9);

    expect(mild.allowed).toBe(true);
    expect(harsh.allowed).toBe(false);
    expect(harsh.deltaStability).toBeGreaterThan(mild.deltaStability);
  });
});

