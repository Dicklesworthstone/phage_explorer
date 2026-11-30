import { describe, test } from 'bun:test';
import { strict as assert } from 'node:assert';
import type { GeneInfo } from '@phage-explorer/core';
import { computeEmbeddingsForPhage as terminalFallback } from './App';
import React from 'react';
import { renderToString } from 'ink';
import { stripVTControlCharacters } from 'node:util';
import { usePhageStore } from '@phage-explorer/state';
import { FoldQuickview } from './FoldQuickview';
import { importLocalGenomes } from '@phage-explorer/core';

const gene = (length: number, overrides: Partial<GeneInfo> = {}): GeneInfo => ({
  id: 1, name: 'fixture', locusTag: 'cds_1', startPos: 0, endPos: length,
  strand: '+', product: 'synthetic test protein', type: 'CDS', ...overrides,
});

for (const [name, prepare] of [['terminal', terminalFallback]] as const) {
  const compute = (sequence: string, annotation: GeneInfo) => prepare({
    phageId: 7, model: 'test-k3',
    repository: {
      getFullGenomeLength: async () => sequence.length,
      getSequenceWindow: async () => sequence,
      getGenes: async () => [annotation],
    } as unknown as Parameters<typeof prepare>[0]['repository'],
  });

  describe(name + ' fallback embeddings from exact CDS', () => {
    test('equivalent contiguous, joined, reverse and offset transcripts retain one protein vector and residue length', async () => {
      const expected = await compute('ATGAAAGCTTAA', gene(12));
      assert.equal(expected.length, 1);
      assert.equal(expected[0].length, 3); // MKA; terminal stop is not a residue.
      assert.equal(expected[0].vector.filter(value => value !== 0).length, 1);
      assert.equal(expected[0].vector.reduce((sum, value) => sum + value * value, 0), 1);
      const fixtures: Array<[string, GeneInfo]> = [
        ['ATGAAACCGCTTAA', gene(14, { qualifiers: { _segments: [
          { start: 0, end: 6, strand: '+' }, { start: 8, end: 14, strand: '+' },
        ] } })],
        ['TTAAGCGGTTTCAT', gene(14, { strand: '-', qualifiers: { _segments: [
          { start: 8, end: 14, strand: '-' }, { start: 0, end: 6, strand: '-' },
        ] } })],
        ['AATGAAAGCTTAA', gene(13, { qualifiers: { codon_start: 2 } })],
        ['AAAGCTTAACCATG', gene(14, { qualifiers: { _segments: [
          { start: 11, end: 14, strand: '+' }, { start: 0, end: 9, strand: '+' },
        ] } })],
      ];
      for (const [sequence, annotation] of fixtures) {
        const actual = await compute(sequence, annotation);
        assert.deepEqual(actual, expected);
      }
    });

    test('recoded translation tables and their initiation rules produce the correct protein embedding', async () => {
      // Compare each recoded transcript with independently specified standard-code
      // codons for the same protein, rather than using translation as the oracle.
      for (const [table, source, equivalent] of [
        [4, 'TTATGAGCTTAA', 'ATGTGGGCTTAA'], // MWA; table 4 TTA initiator and TGA = W.
        [15, 'ATGTAGGCTTAA', 'ATGCAAGCTTAA'], // MQA; table 15 TAG = Q.
        [25, 'GTGTGAGCTTAA', 'ATGGGTGCTTAA'], // MGA; table 25 GTG initiator and TGA = G.
      ] as const) {
        const actual = await compute(source, gene(12, { qualifiers: { transl_table: table } }));
        assert.deepEqual(actual, await compute(equivalent, gene(12)));
        assert.equal(actual[0].length, 3);
      }
    });

    test('rejects unsupported and inconsistent CDS inputs and proteins with no complete 3-mer', async () => {
      const fixtures: Array<[string, GeneInfo]> = [
        ['ATGAAAGCTTAA', gene(12, { type: 'gene' })],
        ['ATGAAAGCTTAA', gene(12, { qualifiers: { transl_table: 2 } })],
        ['ATGAAAGCTTAA', gene(12, { qualifiers: { pseudo: '' } })],
        ['ATGAAAGCTTAA', gene(12, { qualifiers: { transl_except: '(pos:1..3,aa:Sec)' } })],
        ['ATGAAAGCTTAA', gene(12, { qualifiers: { translation: 'WRONG' } })],
        ['ATGNNNGCTTAA', gene(12)],
        ['ATGTAGGCTTAA', gene(12)],
        ['ATGAAAGCTTA', gene(11)],
        ['ATGAAATAA', gene(9)], // MK; a stop must not fabricate a third residue.
      ];
      for (const [sequence, annotation] of fixtures) assert.deepEqual(await compute(sequence, annotation), []);
    });
  });
}


describe('terminal protein comparison availability', () => {
  test('renders missing, zero-distance and invalid-vector outcomes distinctly', async () => {
    const prior = usePhageStore.getState();
    const imported = await importLocalGenomes({ name: 'protein.gb', text: [
      'LOCUS       protein                   12 bp    DNA     linear',
      'ACCESSION   PROTEIN.1',
      'FEATURES             Location/Qualifiers',
      '     CDS             1..12',
      '                     /product="test protein"',
      'ORIGIN',
      '        1 atgaaagcttaa',
      '//', '',
    ].join('\n') });
    const phage = { ...imported.genomes[0].phage, localGenome: undefined };
    const target = { geneId: phage.genes[0].id, vector: [1, 0], length: 3, name: 'test protein', product: null };
    const neighbor = { ...target, geneId: target.geneId + 1, name: 'comparison protein' };
    const render = (embeddings: Parameters<typeof FoldQuickview>[0]['embeddings']) =>
      stripVTControlCharacters(renderToString(React.createElement(FoldQuickview, { embeddings }), { columns: 100 }));
    try {
      usePhageStore.setState({ currentPhage: phage });
      const unavailable = render([target]);
      assert.match(unavailable, /Novelty: Unavailable/);
      assert.match(unavailable, /No comparable neighbors/);
      assert.doesNotMatch(unavailable, /100\.0%|Nearest neighbors/);

      const identical = render([target, neighbor]);
      assert.match(identical, /Novelty: 0\.0%/);
      assert.match(identical, /1\.00 sim/);

      for (const vector of [[0, 0], [1], [NaN, 0]]) {
        const invalid = render([target, { ...neighbor, vector }]);
        assert.match(invalid, /Novelty: Unavailable/);
        assert.doesNotMatch(invalid, /NaN%|Nearest neighbors|100\.0%/);
      }
    } finally { usePhageStore.setState(prior); }
  });
});
