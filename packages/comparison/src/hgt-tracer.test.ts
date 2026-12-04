/**
 * Tests for HGT (Horizontal Gene Transfer) Tracer Module
 *
 * Tests GC-deviation based genomic island detection, sliding window analysis,
 * exact reference evidence and source-bound composition experiments.
 */

import { describe, test, expect } from 'bun:test';
import { analyzeHGTProvenance, createCompositionIslandExperiment, replayCompositionIslandExperiment,
  parseCompositionIslandInput, serializeCompositionIslandInput, exportCompositionIslandsTsv,
  resolveHGTOptions, type CompositionIslandInput } from './hgt-tracer';
import { analysisJson, createAnalysisRecord, serializeAnalysisRecord, reverseComplement, type GeneInfo } from '@phage-explorer/core';

// Test sequences
const UNIFORM_GC_SEQ = 'ATGCATGCATGCATGCATGCATGCATGCATGC'.repeat(100); // ~50% GC

// Create a sequence with a distinct GC island
function createSequenceWithIsland(
  backgroundGc: string,
  islandGc: string,
  repeatCount: number
): string {
  const background = backgroundGc.repeat(repeatCount);
  return background + islandGc.repeat(50) + background;
}

let geneId = 0;
const makeGene = (
  product: string,
  start: number,
  end: number,
  name: string | null = null
): GeneInfo => ({
  id: ++geneId,
  name,
  locusTag: `gene_${geneId}`,
  startPos: start,
  endPos: end,
  strand: '+',
  product,
  type: 'CDS',
});

describe('analyzeHGTProvenance', () => {
  describe('basic structure', () => {
    test('returns complete result structure', () => {
      const result = analyzeHGTProvenance(UNIFORM_GC_SEQ, []);

      expect(result).toHaveProperty('genomeGC');
      expect(result).toHaveProperty('islands');
      expect(result).toHaveProperty('windows');
      expect(typeof result.genomeGC).toBe('number');
      expect(Array.isArray(result.islands)).toBe(true);
      expect(Array.isArray(result.windows)).toBe(true);
    });

    test('calculates genome GC content', () => {
      const result = analyzeHGTProvenance(UNIFORM_GC_SEQ, []);

      // ATGCATGC repeating has 50% GC
      expect(result.genomeGC).toBeGreaterThan(40);
      expect(result.genomeGC).toBeLessThan(60);
    });

    test('handles empty sequence', () => {
      const result = analyzeHGTProvenance('', []);

      expect(result.genomeGC).toBeNull();
      expect(result.islands).toEqual([]);
      expect(result.windows).toEqual([]);
    });

    test('handles short sequences', () => {
      const result = analyzeHGTProvenance('ATGC', []);

      expect(result.genomeGC).toBeGreaterThan(0);
      // Short sequences may not produce windows/islands
      expect(Array.isArray(result.islands)).toBe(true);
    });
  });

  describe('island detection', () => {
    test('detects islands in uniform sequence', () => {
      // A uniform sequence should have few or no islands
      const result = analyzeHGTProvenance(UNIFORM_GC_SEQ, []);

      // With uniform GC, z-scores should be low, resulting in few islands
      // The exact count depends on window parameters
      expect(Array.isArray(result.islands)).toBe(true);
    });

    test('island has required properties', () => {
      // Create sequence with clear GC deviation
      const seqWithIsland = createSequenceWithIsland('ATGC', 'GCGC', 200);
      const result = analyzeHGTProvenance(seqWithIsland, []);

      for (const island of result.islands) {
        expect(island).toHaveProperty('start');
        expect(island).toHaveProperty('end');
        expect(island).toHaveProperty('gc');
        expect(island).toHaveProperty('maxAbsZ');
        expect(island).toHaveProperty('features');
        expect(island).toHaveProperty('annotationHints');
        expect(island).toHaveProperty('referenceMatches');
        expect(island).toHaveProperty('referenceStatus');

        expect(typeof island.start).toBe('number');
        expect(typeof island.end).toBe('number');
        expect(typeof island.gc).toBe('number');
        expect(typeof island.maxAbsZ).toBe('number');
        expect(Array.isArray(island.features)).toBe(true);
        expect(Array.isArray(island.annotationHints)).toBe(true);
        expect(Array.isArray(island.referenceMatches)).toBe(true);
      }
    });

    test('each region identifies its actual contributing windows', () => {
      const seqWithIsland = createSequenceWithIsland('ATGC', 'GCGC', 200);
      const result = analyzeHGTProvenance(seqWithIsland, []);

      for (const region of result.islands) for (const index of region.supportingWindows) {
        expect(result.windows[index].aboveThreshold).toBe(true);
        expect(result.windows[index].start).toBeGreaterThanOrEqual(region.start);
        expect(result.windows[index].end).toBeLessThanOrEqual(region.end);
      }
    });
  });

  describe('reference evidence properties', () => {
    test('region exposes measured counts without donor or timing fields', () => {
      const seqWithIsland = createSequenceWithIsland('ATGC', 'GCGC', 200);
      const result = analyzeHGTProvenance(seqWithIsland, []);

      for (const region of result.islands) {
        expect(region).toHaveProperty('gcBases');
        expect(region).toHaveProperty('resolvedBases');
        expect(region).toHaveProperty('referenceMatches');
        expect(region).not.toHaveProperty('donor');
        expect(region).not.toHaveProperty('amelioration');
        expect(region).not.toHaveProperty('transferMechanism');
        expect(typeof region.gcDelta).toBe('number');
      }
    });

    test('missing references are explicitly unavailable evidence', () => {
      const seqWithIsland = createSequenceWithIsland('ATGC', 'GCGC', 200);
      const result = analyzeHGTProvenance(seqWithIsland, []);

      for (const region of result.islands) {
        expect(region.referenceStatus).toBe('no-evidence');
        expect(region.closestReference).toBeNull();
      }
    });
  });

  describe('gene attachment', () => {
    test('attaches genes that overlap with islands', () => {
      // Create a longer sequence with known island position
      const background = 'ATGCATGC'.repeat(500); // ~4000bp of 50% GC
      const island = 'GCGCGCGC'.repeat(250); // ~2000bp of 100% GC
      const sequence = background + island + background;

      // Place a gene in the high-GC region (roughly position 4000-6000)
      const genes = [
        makeGene('integrase', 4500, 5500), // Should be in island
        makeGene('capsid protein', 100, 1000), // Should not be in island
      ];

      const result = analyzeHGTProvenance(sequence, genes, {}, { window: 1000, step: 500 });

      // Check that islands have genes attached
      for (const island of result.islands) {
        expect(Array.isArray(island.features)).toBe(true);
      }
    });

    test('identifies hallmark genes', () => {
      const background = 'ATGCATGC'.repeat(500);
      const island = 'GCGCGCGC'.repeat(250);
      const sequence = background + island + background;

      // Hallmark keywords: integrase, transposase, recombinase, lysogeny, etc.
      const genes = [
        makeGene('site-specific integrase', 4500, 5000),
        makeGene('phage transposase', 5000, 5500),
      ];

      const result = analyzeHGTProvenance(sequence, genes, {}, { window: 1000, step: 500 });

      // Islands should have hallmarks identified
      const allHallmarks = result.islands.flatMap((i) => i.annotationHints);
      // May or may not find hallmarks depending on island detection
      expect(Array.isArray(allHallmarks)).toBe(true);
    });
  });

  describe('options', () => {
    test('respects window size option', () => {
      const result1 = analyzeHGTProvenance(UNIFORM_GC_SEQ, [], {}, { window: 1000 });
      const result2 = analyzeHGTProvenance(UNIFORM_GC_SEQ, [], {}, { window: 500 });

      // Both should complete without error
      expect(Array.isArray(result1.islands)).toBe(true);
      expect(Array.isArray(result2.islands)).toBe(true);
    });

    test('respects step size option', () => {
      const result1 = analyzeHGTProvenance(UNIFORM_GC_SEQ, [], {}, { step: 500 });
      const result2 = analyzeHGTProvenance(UNIFORM_GC_SEQ, [], {}, { step: 250 });

      // Both should complete without error
      expect(Array.isArray(result1.islands)).toBe(true);
      expect(Array.isArray(result2.islands)).toBe(true);
    });

    test('respects z-threshold option', () => {
      const seqWithIsland = createSequenceWithIsland('ATGC', 'GCGC', 200);

      const strictResult = analyzeHGTProvenance(seqWithIsland, [], {}, { zThreshold: 3 });
      const lenientResult = analyzeHGTProvenance(seqWithIsland, [], {}, { zThreshold: 1 });

      // More stringent window selection is a subset, even if union counts differ.
      expect(strictResult.windows.filter(window => window.aboveThreshold).every(window =>
        lenientResult.windows.some(other => other.start === window.start && other.end === window.end && other.aboveThreshold))).toBe(true);
    });
  });

  describe('reference similarity', () => {
    test('returns exact set evidence when references are provided', () => {
      const seqWithIsland = createSequenceWithIsland('ATGC', 'GCGC', 200);
      const references = {
        'Escherichia phage': 'GCGCGCGCGCGCGCGCGCGCGCGCGCGCGCGC'.repeat(10),
        'Bacillus phage': 'ATATATATATATATATATATATATATATATAT'.repeat(10),
      };

      const result = analyzeHGTProvenance(seqWithIsland, [], references);

      for (const region of result.islands) {
        expect(Array.isArray(region.referenceMatches)).toBe(true);
        for (const reference of region.referenceMatches) {
          expect(reference).toHaveProperty('label');
          expect(reference).toHaveProperty('jaccard');
          expect(reference).toHaveProperty('sharedKmers');
          expect(reference).not.toHaveProperty('confidence');
          expect(typeof reference.jaccard).toBe('number');
        }
      }
    });

    test('handles empty reference set', () => {
      const result = analyzeHGTProvenance(UNIFORM_GC_SEQ, [], {});

      // Should complete without error
      expect(result.referencePanel).toEqual({ supplied: 0, usable: 0, excluded: [] });
    });

    test('reference similarity is between 0 and 1', () => {
      const seqWithIsland = createSequenceWithIsland('ATGC', 'GCGC', 200);
      const references = {
        'Test phage': 'GCGCGCGCGCGCGCGC'.repeat(20),
      };

      const result = analyzeHGTProvenance(seqWithIsland, [], references);

      for (const region of result.islands) {
        for (const reference of region.referenceMatches) {
          expect(reference.jaccard).toBeGreaterThanOrEqual(0);
          expect(reference.jaccard).toBeLessThanOrEqual(1);
        }
      }
    });
  });

  describe('GC calculation', () => {
    test('handles lowercase sequences', () => {
      const lowerSeq = UNIFORM_GC_SEQ.toLowerCase();
      const result = analyzeHGTProvenance(lowerSeq, []);

      // Should still calculate GC correctly
      expect(result.genomeGC).toBeGreaterThan(40);
      expect(result.genomeGC).toBeLessThan(60);
    });

    test('handles sequences with N characters', () => {
      const seqWithNs = 'ATGCATGCNNNNNNNNNATGCATGC'.repeat(100);
      const result = analyzeHGTProvenance(seqWithNs, []);

      // Should handle Ns gracefully
      expect(typeof result.genomeGC).toBe('number');
      expect(result.genomeGC).toBeGreaterThanOrEqual(0);
    });
  });
});

const controlOptions = { window: 80, step: 80, zThreshold: 1, k: 16, minSimilarity: .05, topN: 5 };
const controlSequence = 'A'.repeat(80) + 'G'.repeat(80) + 'A'.repeat(80);
function controlInput(): CompositionIslandInput {
  const sequence = (label: string, bases: string) => ({ id: label.replaceAll(' ', '-'), label, accession: null, sequence: bases, source: 'demo' as const,
    sourceDescription: 'Hand-constructed arithmetic control; not observed biological data.', sourceReference: null, sourceLicense: 'CC0', sourceLength: bases.length, sourceStart: 0 });
  return { format: 'phage-explorer-composition-islands', version: 1, genes: [], dataset: {
    format: 'phage-explorer-mosaic-dataset', version: 1, name: 'Literal GC and canonical k-mer control',
    query: sequence('query', controlSequence), references: [sequence('matching reverse strand', 'C'.repeat(80)), sequence('no shared words', 'A'.repeat(80))],
    excludedReferences: [{ id: 'unavailable', label: 'Unobserved reference', accession: null, reason: 'Not supplied in this control.' }],
  } };
}

describe('composition-island independent arithmetic and portable experiments', () => {
  test('derives the literal GC region and reverse-strand reference counts; zero overlap never becomes a match', () => {
    const result = analyzeHGTProvenance(controlSequence, [], { matching: 'C'.repeat(80), unrelated: 'A'.repeat(80) }, controlOptions);
    expect(result.windows.map(window => [window.start, window.end, window.gc])).toEqual([[0, 80, 0], [80, 160, 100], [160, 240, 0]]);
    expect(result.windows[1].zScore!).toBeCloseTo(Math.SQRT2, 12);
    expect(result.windows[0].zScore!).toBeCloseTo(-1 / Math.SQRT2, 12);
    expect(result.islands).toHaveLength(1);
    const region = result.islands[0];
    expect([region.start, region.end, region.gcBases, region.resolvedBases, region.gc]).toEqual([80, 160, 80, 80, 100]);
    expect(region.gcDelta).toBeCloseTo(200 / 3, 12);
    expect(region.referenceMatches).toEqual([
      { label: 'matching', sharedKmers: 1, queryDistinctKmers: 1, referenceDistinctKmers: 1, jaccard: 1, queryContainment: 1, referenceContainment: 1 },
      { label: 'unrelated', sharedKmers: 0, queryDistinctKmers: 1, referenceDistinctKmers: 1, jaccard: 0, queryContainment: 0, referenceContainment: 0 },
    ]);
    expect(region.validKmerCount).toBe(65); expect(region.referenceStatus).toBe('matched'); expect(region.closestReference).toBe('matching');
    const negative = analyzeHGTProvenance(controlSequence, [], { matching: 'A'.repeat(80) }, { ...controlOptions, minSimilarity: 0 }).islands[0];
    expect(negative.closestReference).toBeNull(); expect(negative.referenceStatus).toBe('below-threshold'); expect(negative.referenceMatches[0].jaccard).toBe(0);
    const mirrored = analyzeHGTProvenance(reverseComplement(controlSequence), [], { matching: 'G'.repeat(80) }, controlOptions).islands[0];
    expect([mirrored.start, mirrored.end, mirrored.gc]).toEqual([80, 160, 100]); expect(mirrored.referenceMatches[0].jaccard).toBe(1);
  });

  test('counts actual bases in overlapping unions, anchors the final full window and preserves unresolved windows', () => {
    const result = analyzeHGTProvenance('AAAGGGGGAAAA', [], { exact: reverseComplement('GGGGGAAAA') }, { window: 6, step: 3, zThreshold: .5, k: 3 });
    expect(result.islands).toHaveLength(1);
    const region = result.islands[0];
    expect([region.start, region.end, region.gcBases, region.resolvedBases]).toEqual([3, 12, 5, 9]);
    expect(region.gc).toBeCloseTo(500 / 9, 12);
    expect(region.gc).not.toBeCloseTo((500 / 6 + 200 / 6) / 2, 6);
    expect(region.supportingWindows).toEqual([1, 2]); expect(region.referenceMatches[0].jaccard).toBe(1);
    const end = analyzeHGTProvenance('A'.repeat(25), [], {}, { window: 10, step: 8 });
    expect(end.windows.map(window => [window.start, window.end])).toEqual([[0, 10], [8, 18], [15, 25]]);
    expect(end.islands).toEqual([]);
    const missing = analyzeHGTProvenance('N'.repeat(240), [], { missing: 'N'.repeat(80) }, controlOptions);
    expect(missing.genomeGC).toBeNull(); expect(missing.diagnostics.validWindows).toBe(0);
    expect(missing.windows.every(window => window.gc === null && window.zScore === null && !window.aboveThreshold)).toBe(true);
    expect(missing.referencePanel.usable).toBe(0); expect(missing.islands).toEqual([]);
  });

  test('uses strict half-open intersections of joined parts and records invalid annotation exclusions', () => {
    const before = makeGene('integrase', 0, 80), after = makeGene('integrase', 160, 240), inside = makeGene('integrase', 90, 100);
    const gap = makeGene('gene surrounding gap', 0, 240), joined = makeGene('recombinase', 79, 161), invalid = makeGene('invalid', 250, 300);
    gap.qualifiers = { _segments: [{ start: 0, end: 80, strand: '+' }, { start: 160, end: 240, strand: '+' }] };
    joined.qualifiers = { _segments: [{ start: 79, end: 81, strand: '+' }, { start: 159, end: 161, strand: '+' }] };
    const result = analyzeHGTProvenance(controlSequence, [before, after, inside, gap, joined, invalid], {}, controlOptions);
    expect(result.islands[0].features.map(feature => feature.geneId)).toEqual([inside.id, joined.id]);
    expect(result.islands[0].features[1].segments).toEqual([{ start: 80, end: 81 }, { start: 159, end: 160 }]);
    expect(result.diagnostics.excludedFeatures.map(feature => feature.geneId)).toEqual([invalid.id]);
  });

  test('uniform fractional GC windows have exact zero variance at every supported threshold', () => {
    for (const zThreshold of [0, .5, 1, 2]) {
      const result = analyzeHGTProvenance('ATG'.repeat(3000), [], {}, { window: 3, step: 3, zThreshold });
      expect(result.diagnostics.windowGCStandardDeviation).toBe(0);
      expect(result.windows.every(window => window.zScore === 0 && !window.aboveThreshold)).toBe(true);
      expect(result.islands).toEqual([]);
    }
  });

  test('reports all exact ties even when topN is smaller and same-label replacement uses fresh bases', () => {
    const tied = analyzeHGTProvenance(controlSequence, [], { second: 'G'.repeat(80), first: 'C'.repeat(80) }, { ...controlOptions, topN: 1 }).islands[0];
    expect(tied.referenceStatus).toBe('ambiguous'); expect(tied.closestReference).toBeNull();
    expect(tied.tiedReferences).toEqual(['first', 'second']); expect(tied.referenceMatches).toHaveLength(2);
    const changed = analyzeHGTProvenance(controlSequence, [], { first: 'N'.repeat(80), second: 'A'.repeat(80) }, controlOptions);
    expect(changed.referencePanel.excluded.map(reference => reference.label)).toEqual(['first']);
    expect(changed.islands[0].referenceStatus).toBe('below-threshold');
    expect(changed.islands[0].referenceMatches[0].sharedKmers).toBe(0);
  });

  test('creates, exports and replays complete source-bound evidence, rejecting rehashed numerical or metadata forgeries', async () => {
    const input = controlInput(), experiment = await createCompositionIslandExperiment(input, controlOptions);
    expect(experiment.record.fields.analysis.kind).toBe('demo');
    expect(experiment.record.inputs[0].source).toBe('demo');
    const content = serializeAnalysisRecord(experiment.record);
    expect((await replayCompositionIslandExperiment('\uFEFF' + content)).record.resultId).toBe(experiment.record.resultId);
    expect(parseCompositionIslandInput('\uFEFF' + serializeCompositionIslandInput(input))).toEqual(input);
    const tsv = exportCompositionIslandsTsv(experiment);
    expect(tsv).toContain('80\t160\t80\t80\t100'); expect(tsv).toContain('matching reverse strand\t1\t1\t1\t1\t1\t1');
    expect(tsv).toContain('Unobserved reference'); expect(tsv).toContain(experiment.record.inputs[0].sha256);
    expect(tsv).toContain('genome_gc_bases\tgenome_resolved_bases\tgenome_gc_percent');
    expect(tsv).toContain('80\t240\t' + String(experiment.result.genomeGC));
    expect(tsv).toContain('source_description\tsource_reference\tsource_license');
    expect(tsv).toContain('Hand-constructed arithmetic control; not observed biological data.\t\tCC0');
    const record = experiment.record;
    for (const fields of [
      { ...record.fields, analysis: { ...record.fields.analysis, value: analysisJson({ ...experiment.result, genomeGC: 99 }) } },
      { ...record.fields, coverage: { ...record.fields.coverage, label: 'False whole-reference coverage' } },
    ]) {
      const forged = await createAnalysisRecord({ method: record.method, inputs: record.inputs, parameters: record.parameters,
        seed: record.seed, references: record.references, fields });
      await expect(replayCompositionIslandExperiment(serializeAnalysisRecord(forged))).rejects.toThrow('differs');
    }
  });

  test('rejects self-reference IDs, incomplete queries, unsafe settings and excessive work; snapshots before hashing', async () => {
    const input = controlInput(), self = structuredClone(input);
    self.dataset.references[0].id = self.dataset.query.id;
    await expect(createCompositionIslandExperiment(self, controlOptions)).rejects.toThrow('unique source IDs');
    const partial = structuredClone(input); partial.dataset.query.sourceLength++;
    await expect(createCompositionIslandExperiment(partial, controlOptions)).rejects.toThrow('complete query');
    for (const options of [{ step: 0 }, { window: 3, step: 4 }, { k: 17 }, { zThreshold: NaN }, { minValidRatio: 2 }, { minSimilarity: -1 }]) {
      expect(() => resolveHGTOptions(options)).toThrow();
    }
    expect(() => analyzeHGTProvenance('A'.repeat(6000), [], {}, { window: 1, step: 1 })).toThrow('budget');
    expect(() => analyzeHGTProvenance('ATG U', [])).toThrow('IUPAC');
    const controller = new AbortController(); controller.abort();
    await expect(createCompositionIslandExperiment(input, controlOptions, controller.signal)).rejects.toThrow('cancelled');
    const pending = createCompositionIslandExperiment(input, controlOptions);
    input.dataset.query.label = 'mutated after submit'; input.dataset.references[0].sequence = 'N'.repeat(80);
    const captured = await pending;
    expect(captured.input.dataset.query.label).toBe('query'); expect(captured.result.islands[0].referenceStatus).toBe('matched');
  });
});
