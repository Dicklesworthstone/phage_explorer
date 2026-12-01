import { describe, test } from 'bun:test';
import assert from 'node:assert/strict';
import { createAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';
import { buildAlignmentPangenome, createAlignmentPangenomeRecord, type AlignmentGraphOptions, type PangenomeInput } from './alignment-pangenome';
import { createAlignedPhylogenyExperiment, createPangenomePhylogenyExperiment, replayAlignedPhylogenyExperiment, type PangenomePhylogenySource } from './aligned-phylogeny';
import { exportPhylogeny } from './phylogeny-export';
import { rootAlignedPhylogenyExperiment, replayRootedPhylogenyExperiment, createRootedAncestralExperiment,
  replayRootedAncestralExperiment, type OutgroupRooting } from './phylogeny-rooting';
import { createRootedTemporalExperiment, replayRootedTemporalExperiment } from './phylogeny-temporal';

// Independent 16-site additive quartet: one private change in B/D, four changes
// on AB|CD. The two insertion columns have no shared homology declaration.
const backbone = ['AAAACCCCGGGGTTTT', 'TAAACCCCGGGGTTTT', 'AAAATTTTGGGGTTTT', 'AAAATTTTGGGGTTTA'];
const inserted = backbone.map((row, i) => row.slice(0, 4) + ['--', 'TT', 'GG', 'TT'][i] + row.slice(4));
const ids = ['A', 'B', 'C', 'D'];
const expectedDistances = [[0, 1, 4, 5], [1, 0, 5, 6], [4, 5, 0, 1], [5, 6, 1, 0]].map(row => row.map(value => value / 16));
const provenance = 'Synthetic independent quartet with four shared substitutions and two private substitutions; insertion homology is intentionally unspecified.';
const rooting: OutgroupRooting = { outgroup: ['A', 'B'], fractionFromOutgroup: 0.5, evidence: 'Synthetic date-independent AB outgroup hypothesis.', dateIndependent: true };

async function parent(rows = inserted, settings: Partial<AlignmentGraphOptions> = { alignment: 'provided' }, kind: PangenomeInput['source'] = 'demo') {
  const input: PangenomeInput = { format: 'phage-explorer-pangenome', version: 1, name: 'Independent pangenome fixture', source: kind,
    sequences: rows.map((sequence, i) => ({ id: ids[i], description: `Original description ${ids[i]}`, sequence })) };
  const graph = buildAlignmentPangenome(input, { referenceId: 'A', terminalGaps: 'missing', ...settings });
  const record = await createAlignmentPangenomeRecord(input, graph);
  // Noncanonical whitespace/BOM are part of the original input, not discarded on export.
  const content = '\ufeff' + serializeAnalysisRecord(record).replace(/\n/g, '\r\n');
  const source: PangenomePhylogenySource = { name: 'Backbone quartet', reference: provenance, experiment: content };
  return { input, graph, record, content, source };
}
async function rehash(record: AnalysisRecord): Promise<string> {
  return serializeAnalysisRecord(await createAnalysisRecord({ ...record, inputs: record.inputs.map(({ sha256: _sha, ...input }) => input) }));
}

describe('pangenome reference-backbone phylogeny', () => {
  test('infers and replays a T4-length backbone without discarding columns beyond 100000', async () => {
    const columns = 168903, background = 'ACGT'.repeat(Math.ceil(columns / 4)).slice(0, columns);
    const changed = 'GTAC'.repeat(250) + background.slice(1000);
    const rows = [background, background, changed, changed].map((row, i) =>
      row.slice(0, 120000) + ['--', 'TT', 'GG', 'TT'][i] + row.slice(120000));
    const original = await parent(rows);
    const options = { bootstrap: 20, seed: 0, bootstrapBlockSize: 1000 };
    const experiment = await createPangenomePhylogenyExperiment(original.source, options);
    const direct = await createAlignedPhylogenyExperiment({ name: 'Full original-column control', kind: 'demo', reference: provenance,
      fasta: rows.map((sequence, i) => `>${ids[i]}\n${sequence}\n`).join('') }, options);
    assert.equal(experiment.result.usedSites, columns); assert.equal(experiment.result.variableSites, 1000);
    assert.equal(experiment.result.distances[0][2], 1000 / columns);
    assert.deepEqual(experiment.result.distances, direct.result.distances); assert.deepEqual(experiment.result.splits, direct.result.splits);
    assert.deepEqual(experiment.pangenome!.excludedReferenceGapColumns, [120000, 120001]);
    assert.deepEqual(experiment.result.blockResampling!.runs,
      [{ start: 0, end: 120000, blockSize: 1000 }, { start: 120002, end: columns + 2, blockSize: 1000 }]);
    assert.equal(exportPhylogeny(experiment, 'pangenome-experiment'), original.content);
    assert.deepEqual(await replayAlignedPhylogenyExperiment(serializeAnalysisRecord(experiment.record)), experiment);
  });
  test('TN93 pools only the projected, explicitly retained backbone and replays its parent evidence', async () => {
    const sequences = ids.map((_, i) => i < 2 ? 'ACGT'.repeat(20) : 'GCGT'.repeat(4) + 'ACGT'.repeat(16));
    const rows = sequences.map((sequence, i) => sequence.slice(0, 20) + ['--', 'TT', 'GG', 'CC'][i] + sequence.slice(20));
    const original = await parent(rows);
    const experiment = await createPangenomePhylogenyExperiment(original.source,
      { distance: 'tn93', bootstrap: 20, seed: 0, excludedRegions: [{ start: 22, end: 26 }] });
    const direct = await createAlignedPhylogenyExperiment({ name: 'Projected synthetic control', kind: 'demo', reference: provenance,
      fasta: sequences.map((sequence, i) => `>${ids[i]}\n${sequence}`).join('\n') },
    { distance: 'tn93', bootstrap: 20, seed: 0, excludedRegions: [{ start: 20, end: 24 }] });
    assert.deepEqual(experiment.result.distances, direct.result.distances);
    assert.deepEqual(experiment.result.tn93Comparisons, direct.result.tn93Comparisons);
    assert.equal(experiment.result.usedSites, 76); assert.equal(experiment.record.method.version, '4.0.0');
    assert.deepEqual(experiment.pangenome?.excludedReferenceGapColumns, [20, 21]);
    assert.match(exportPhylogeny(experiment, 'distances-tsv'), /# tn93_frequency_policy\tpairwise pooled/);
    assert.match(exportPhylogeny(experiment, 'splits-tsv'), /# bootstrap_missing_composition\t0/);
    assert.equal(exportPhylogeny(experiment, 'pangenome-experiment'), original.content);
    assert.deepEqual(await replayAlignedPhylogenyExperiment(serializeAnalysisRecord(experiment.record)), experiment);
  });
  test('excludes independent insertion columns and recovers hand-derived distances and AB|CD topology', async () => {
    const original = await parent();
    const experiment = await createPangenomePhylogenyExperiment(original.source, { bootstrap: 20, seed: 0 });
    const { result, pangenome } = experiment;
    assert.equal(experiment.record.method.version, '2.0.0');
    assert.equal(experiment.source.kind, 'demo');
    assert.equal(result.usedSites, 16); assert.equal(result.variableSites, 6);
    assert.deepEqual(result.distances, expectedDistances);
    assert.equal(result.splits.length, 1);
    assert.deepEqual(result.splits[0].side, ['A', 'B']); assert.deepEqual(result.splits[0].other, ['C', 'D']);
    assert.equal(result.splits[0].length, 0.25);
    assert.deepEqual(pangenome?.excludedReferenceGapColumns, [4, 5]);
    assert.deepEqual(pangenome?.backboneColumns, [0, 1, 2, 3, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
    assert.deepEqual(pangenome?.retainedAlignmentColumns, pangenome?.backboneColumns);
    assert.equal(pangenome?.parentResultId, original.record.resultId);
    assert.deepEqual(experiment.record.fields.pangenome.coverage, { available: 16, total: 18, unit: 'bases' });
    assert.equal(exportPhylogeny(experiment, 'pangenome-experiment'), original.content);
    assert.equal(exportPhylogeny(experiment, 'alignment-fasta'), ids.map((id, i) => `>${id}\n${backbone[i]}`).join('\n') + '\n');
    assert.match(exportPhylogeny(experiment, 'distances-tsv'), /# excluded_reference_gap_sites\t2/);
    assert.deepEqual(await replayAlignedPhylogenyExperiment(serializeAnalysisRecord(experiment.record)), experiment);
  });

  test('reports complete deletion in both projected and original coordinates with a shared denominator', async () => {
    const rows = [...inserted]; rows[2] = rows[2].slice(0, 14) + 'N' + rows[2].slice(15);
    const experiment = await createPangenomePhylogenyExperiment((await parent(rows)).source);
    assert.equal(experiment.result.usedSites, 15);
    assert.deepEqual(experiment.result.excludedColumns, [12]);
    assert.deepEqual(experiment.pangenome?.retainedAlignmentColumns, [0, 1, 2, 3, 6, 7, 8, 9, 10, 11, 12, 13, 15, 16, 17]);
    assert.deepEqual(experiment.result.distances, [[0, 1, 4, 5], [1, 0, 5, 6], [4, 5, 0, 1], [5, 6, 1, 0]].map(row => row.map(value => value / 15)));
  });

  for (const alignment of ['global', 'wavefront', 'affine'] as const) {
    test(`reconstructs a real ${alignment} alignment from unaligned parent sequences`, async () => {
      // A/B share one backbone; C/D share the same independently known terminal
      // substitution. TT is inserted only in B/D after the four-base anchor.
      const rows = ['ACGTACGATCGT', 'ACGTTTACGATCGT', 'ACGTACGATCGC', 'ACGTTTACGATCGC'];
      const original = await parent(rows, { alignment }, 'local');
      const experiment = await createPangenomePhylogenyExperiment(original.source);
      assert.equal(experiment.source.kind, 'local');
      assert.equal(experiment.result.alignmentSites, 12); assert.equal(experiment.result.usedSites, 12);
      assert.deepEqual(experiment.result.distances, [[0, 0, 1 / 12, 1 / 12], [0, 0, 1 / 12, 1 / 12], [1 / 12, 1 / 12, 0, 0], [1 / 12, 1 / 12, 0, 0]]);
      assert.equal(experiment.pangenome?.excludedReferenceGapColumns.length, 2);
      assert.deepEqual(experiment.result.splits[0].side, ['A', 'B']);
      assert.deepEqual(await replayAlignedPhylogenyExperiment(serializeAnalysisRecord(experiment.record)), experiment);
    });
  }

  test('captures caller inputs and settings before yielding, and never relabels a demo parent as local', async () => {
    const original = await parent(); const options = { bootstrap: 0, seed: 17 };
    const pending = createPangenomePhylogenyExperiment(original.source, options);
    original.source.experiment = '{}'; original.source.name = 'Changed after submission'; options.seed = 99;
    const experiment = await pending;
    assert.equal(experiment.pangenome?.source.experiment, original.content);
    assert.equal(experiment.source.name, 'Backbone quartet'); assert.equal(experiment.options.seed, 17);
    assert.equal(experiment.source.kind, 'demo');
    await assert.rejects(createPangenomePhylogenyExperiment({ ...original.source, kind: 'local' } as PangenomePhylogenySource), /Supply a pangenome/);
  });

  test('rejects self-consistently rehashed parent graphs, parameters and child projection/results', async () => {
    const original = await parent();
    const graphForgery = structuredClone(original.record); graphForgery.fields.graph.value = { fabricated: true };
    await assert.rejects(createPangenomePhylogenyExperiment({ ...original.source, experiment: await rehash(graphForgery) }), /Recomputed pangenome/);
    const parameterForgery = structuredClone(original.record); parameterForgery.parameters.referenceId = 'B';
    await assert.rejects(createPangenomePhylogenyExperiment({ ...original.source, experiment: await rehash(parameterForgery) }), /Recomputed pangenome/);
    const experiment = await createPangenomePhylogenyExperiment(original.source);
    const maskForgery = structuredClone(experiment.record); (maskForgery.fields.pangenome.value as { retainedAlignmentColumns: number[] }).retainedAlignmentColumns.push(4);
    await assert.rejects(replayAlignedPhylogenyExperiment(await rehash(maskForgery)), /Recomputed pangenome/);
    const resultForgery = structuredClone(experiment.record); (resultForgery.fields.phylogeny.value as { distances: number[][] }).distances[0][1] = 0;
    await assert.rejects(replayAlignedPhylogenyExperiment(await rehash(resultForgery)), /Recomputed pangenome/);
    const policyForgery = structuredClone(experiment.record); policyForgery.parameters.columnPolicy = 'all-columns';
    await assert.rejects(replayAlignedPhylogenyExperiment(await rehash(policyForgery)), /reference-backbone/);
  });

  test('retains original parent bytes through explicit rooting, replay and conditional ancestral reconstruction', async () => {
    // This paired fixture has an exactly zero within-pair distance, so corrected
    // NJ limbs are nonnegative and rooting is well-defined without clipping.
    const rows = [inserted[0], inserted[0], inserted[2], inserted[2]];
    const original = await parent(rows);
    const experiment = await createPangenomePhylogenyExperiment(original.source, { distance: 'jc69' });
    const rooted = await rootAlignedPhylogenyExperiment(serializeAnalysisRecord(experiment.record), rooting);
    assert.equal(rooted.record.method.version, '2.0.0');
    assert.equal(rooted.record.inputs[0].id, 'unrootedPhylogeny');
    assert.deepEqual(await replayRootedPhylogenyExperiment(serializeAnalysisRecord(rooted.record)), rooted);
    assert.equal(rooted.unrooted.pangenome?.source.experiment, original.content);
    const ancestral = await createRootedAncestralExperiment(serializeAnalysisRecord(rooted.record), 'Synthetic test fixture', { endColumn: 16 });
    const replayed = await replayRootedAncestralExperiment(serializeAnalysisRecord(ancestral.record));
    const restoredRoot = await replayRootedPhylogenyExperiment(replayed.rootedSource.content);
    assert.equal(exportPhylogeny(restoredRoot.unrooted, 'pangenome-experiment'), original.content);
    assert.equal(replayed.input.alignment.fasta, experiment.source.fasta);
    const altered = structuredClone(rooted.record); (altered.parameters.phylogeny as { seed: number }).seed = 7;
    await assert.rejects(replayRootedPhylogenyExperiment(await rehash(altered)), /original phylogeny options/);
  });

  test('rejects too few taxa, empty complete-site sets, oversized parent alignments and aborted reconstruction', async () => {
    await assert.rejects(createPangenomePhylogenyExperiment((await parent(inserted.slice(0, 2))).source), /taxa/);
    await assert.rejects(createPangenomePhylogenyExperiment((await parent(['NN', 'AA', 'TT'])).source), /No complete/);
    await assert.rejects(parent(['A'.repeat(250001), 'A'.repeat(250001), 'A'.repeat(250001)]), /250,000/);
    const original = await parent(), before = new AbortController(); before.abort();
    await assert.rejects(createPangenomePhylogenyExperiment(original.source, {}, before.signal), { name: 'AbortError' });
    const during = new AbortController(); const pending = createPangenomePhylogenyExperiment(original.source, {}, during.signal); during.abort();
    await assert.rejects(pending, { name: 'AbortError' });
  });
});

describe('pangenome source-coordinate block bootstrap', () => {
  test('resamples original contiguous columns without joining across reference gaps, missing sites or masks', async () => {
    const rows = [...inserted]; rows[2] = rows[2].slice(0, 14) + 'N' + rows[2].slice(15);
    const original = await parent(rows);
    for (const excludedRegions of [undefined, [{ start: 1, end: 2 }]]) {
      const options = { bootstrap: 40, seed: 0, bootstrapBlockSize: 3, excludedRegions };
      const experiment = await createPangenomePhylogenyExperiment(original.source, options);
      // A full-alignment control independently removes reference gaps by complete
      // deletion. It must sample the same original columns as the projected tree.
      const direct = await createAlignedPhylogenyExperiment({ name: 'Full source-column control', kind: 'demo', reference: provenance,
        fasta: rows.map((sequence, i) => `>${ids[i]}\n${sequence}\n`).join('') }, options);
      assert.equal(experiment.record.method.version, '6.0.0');
      assert.deepEqual(experiment.result.blockResampling, direct.result.blockResampling);
      assert.deepEqual(experiment.result.distances, direct.result.distances);
      assert.deepEqual(experiment.result.tree, direct.result.tree);
      assert.deepEqual(experiment.result.splits, direct.result.splits);
      assert.equal(experiment.result.usedSites, excludedRegions ? 14 : 15);
      assert.deepEqual(experiment.result.blockResampling!.runs, excludedRegions
        ? [{ start: 0, end: 1, blockSize: 1 }, { start: 2, end: 4, blockSize: 2 },
          { start: 6, end: 14, blockSize: 3 }, { start: 15, end: 18, blockSize: 3 }]
        : [{ start: 0, end: 4, blockSize: 3 }, { start: 6, end: 14, blockSize: 3 }, { start: 15, end: 18, blockSize: 3 }]);
      assert.equal(experiment.result.blockResampling!.fixedSites, excludedRegions ? 6 : 3);
      const tsv = exportPhylogeny(experiment, 'splits-tsv');
      assert.ok(tsv.includes('# bootstrap_runs_json\t' + JSON.stringify(experiment.result.blockResampling!.runs)));
      assert.equal(exportPhylogeny(experiment, 'pangenome-experiment'), original.content);
      assert.deepEqual(await replayAlignedPhylogenyExperiment(serializeAnalysisRecord(experiment.record)), experiment);
      const forged = structuredClone(experiment.record);
      (forged.fields.phylogeny.value as { blockResampling: { runs: Array<{ start: number }> } }).blockResampling.runs[0].start++;
      await assert.rejects(replayAlignedPhylogenyExperiment(await rehash(forged)), /Recomputed pangenome/);
    }
  });

  test('one-site resampling preserves exact existing pangenome records with and without a mask', async () => {
    const original = await parent();
    for (const excludedRegions of [undefined, [{ start: 1, end: 2 }]]) {
      const options = { bootstrap: 20, seed: 0, excludedRegions };
      const legacy = await createPangenomePhylogenyExperiment(original.source, options);
      const oneSite = await createPangenomePhylogenyExperiment(original.source, { ...options, bootstrapBlockSize: 1 });
      assert.equal(legacy.record.method.version, excludedRegions ? '4.0.0' : '2.0.0');
      assert.equal(serializeAnalysisRecord(oneSite.record), serializeAnalysisRecord(legacy.record));
    }
  });

  test('block records retain replayable rooted, ancestral and dated lineage for both source kinds', async () => {
    const original = await parent([inserted[0], inserted[0], inserted[2], inserted[2]]);
    for (const linked of [false, true]) for (const excludedRegions of [undefined, [{ start: 3, end: 8 }]]) {
      const options = { distance: 'jc69' as const, bootstrap: 20, seed: 0, bootstrapBlockSize: 2, excludedRegions };
      const experiment = linked
        ? await createPangenomePhylogenyExperiment(original.source, options)
        : await createAlignedPhylogenyExperiment({ name: 'Aligned block rooting control', kind: 'demo', reference: provenance,
          fasta: [inserted[0], inserted[0], inserted[2], inserted[2]].map((sequence, i) => `>${ids[i]}\n${sequence}\n`).join('') }, options);
      const rooted = await rootAlignedPhylogenyExperiment(serializeAnalysisRecord(experiment.record), rooting);
      assert.equal(rooted.record.method.version, linked ? '6.0.0' : '5.0.0');
      assert.equal(rooted.unrooted.options.bootstrapBlockSize, 2);
      assert.deepEqual(await replayRootedPhylogenyExperiment(serializeAnalysisRecord(rooted.record)), rooted);
      const ancestral = await createRootedAncestralExperiment(serializeAnalysisRecord(rooted.record), 'Synthetic block fixture permission',
        { endColumn: linked ? 16 : 18 });
      assert.deepEqual(await replayRootedAncestralExperiment(serializeAnalysisRecord(ancestral.record)), ancestral);
      const temporal = await createRootedTemporalExperiment(serializeAnalysisRecord(rooted.record), {
        name: 'Synthetic dates on a block-supported tree', kind: 'demo', description: 'Independent fixture dates',
        reference: null, license: 'Synthetic test permission', dateIndependent: true,
        sampleTable: 'sampleId,collectionDate,dateSource\nA,2000.0,synthetic\nB,2001.0,synthetic\nC,2002.0,synthetic\nD,2003.0,synthetic\n',
      }, { permutations: 24, seed: 0 });
      assert.deepEqual(await replayRootedTemporalExperiment(serializeAnalysisRecord(temporal.record)), temporal);
      const forged = structuredClone(rooted.record);
      (forged.parameters.phylogeny as { bootstrapBlockSize: number }).bootstrapBlockSize = 3;
      await assert.rejects(replayRootedPhylogenyExperiment(await rehash(forged)),
        linked ? /original phylogeny options/ : /Recomputed rooted phylogeny/);
    }
  });
});

describe('parent-coordinate phylogeny region exclusions', () => {
  test('projects supplied parent intervals past reference gaps and exports exact retained source positions', async () => {
    const rows = [...inserted]; rows[2] = rows[2].slice(0, 14) + 'N' + rows[2].slice(15);
    const original = await parent(rows);
    // Parent [3,8) covers backbone positions 3,4,5 AND independent insertion
    // columns 4,5. Missing parent column14 is separately removed by complete deletion.
    const experiment = await createPangenomePhylogenyExperiment(original.source,
      { excludedRegions: [{ start: 3, end: 8 }], bootstrap: 20, seed: 0 });
    assert.equal(experiment.record.method.version, '4.0.0');
    assert.equal(experiment.result.usedSites, 12); assert.equal(experiment.result.variableSites, 4);
    assert.deepEqual(experiment.result.distances, [[0, 1, 2, 3], [1, 0, 3, 4], [2, 3, 0, 1], [3, 4, 1, 0]].map(row => row.map(value => value / 12)));
    assert.deepEqual(experiment.options.excludedRegions, [{ start: 3, end: 8 }]);
    assert.deepEqual(experiment.pangenome?.regionExclusions, { excludedRegions: [{ start: 3, end: 8 }],
      parentColumns: [3, 4, 5, 6, 7], backboneColumns: [3, 4, 5] });
    assert.deepEqual(experiment.result.columnSelection?.excludedRegions, [{ start: 3, end: 6 }]);
    assert.deepEqual(experiment.result.excludedColumns, [3, 4, 5, 12]);
    assert.deepEqual(experiment.pangenome?.retainedAlignmentColumns, [0, 1, 2, 8, 9, 10, 11, 12, 13, 15, 16, 17]);
    assert.match(exportPhylogeny(experiment, 'distances-tsv'), /# excluded_region_coordinates\tpangenome-parent-alignment; zero-based; end-exclusive/);
    assert.ok(exportPhylogeny(experiment, 'splits-tsv').includes('# retained_source_columns_json\t[0,1,2,8,9,10,11,12,13,15,16,17]'));
    assert.equal(exportPhylogeny(experiment, 'pangenome-experiment'), original.content);
    assert.equal(exportPhylogeny(experiment, 'alignment-fasta'), experiment.source.fasta);
    assert.deepEqual(await replayAlignedPhylogenyExperiment(serializeAnalysisRecord(experiment.record)), experiment);
    const forged = structuredClone(experiment.record);
    forged.parameters.excludedRegions = [{ start: 3, end: 6 }];
    await assert.rejects(replayAlignedPhylogenyExperiment(await rehash(forged)), /Recomputed pangenome/);
  });
  test('retains an insertion-only mask without changing distances, and rejects loss of every backbone site', async () => {
    const original = await parent();
    const plain = await createPangenomePhylogenyExperiment(original.source);
    assert.deepEqual(await createPangenomePhylogenyExperiment(original.source, { excludedRegions: [] }), plain);
    const insertionOnly = await createPangenomePhylogenyExperiment(original.source, { excludedRegions: [{ start: 4, end: 6 }] });
    assert.equal(insertionOnly.record.method.version, '4.0.0');
    assert.deepEqual(insertionOnly.result.distances, expectedDistances);
    assert.deepEqual(insertionOnly.pangenome?.regionExclusions?.backboneColumns, []);
    assert.equal(insertionOnly.result.columnSelection, undefined);
    assert.deepEqual(await replayAlignedPhylogenyExperiment(serializeAnalysisRecord(insertionOnly.record)), insertionOnly);
    await assert.rejects(createPangenomePhylogenyExperiment(original.source, { excludedRegions: [{ start: 0, end: 4 }, { start: 6, end: 18 }] }), /every source alignment column/);
    await assert.rejects(createPangenomePhylogenyExperiment(original.source, { excludedRegions: [{ start: 18, end: 19 }] }), /beyond/);
  });
  test('carries the full parent mask and backbone-to-parent mapping through rooting and ancestral replay', async () => {
    const original = await parent([inserted[0], inserted[0], inserted[2], inserted[2]]);
    const experiment = await createPangenomePhylogenyExperiment(original.source,
      { distance: 'jc69', excludedRegions: [{ start: 3, end: 8 }] });
    const rooted = await rootAlignedPhylogenyExperiment(serializeAnalysisRecord(experiment.record), rooting);
    assert.equal(rooted.record.method.version, '4.0.0');
    assert.deepEqual(await replayRootedPhylogenyExperiment(serializeAnalysisRecord(rooted.record)), rooted);
    const ancestral = await createRootedAncestralExperiment(serializeAnalysisRecord(rooted.record), 'Synthetic fixture permission', { endColumn: 16 });
    assert.deepEqual(ancestral.phylogenyColumns, { source: 'pangenome-parent-alignment', excludedRegions: [{ start: 3, end: 8 }],
      ancestralColumnToSourceColumn: [0, 1, 2, 3, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17],
      retainedTreeSourceColumns: [0, 1, 2, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17] });
    assert.equal(ancestral.input.alignment.fasta, experiment.source.fasta);
    assert.equal(ancestral.phylogenyColumns!.ancestralColumnToSourceColumn[4], 6);
    assert.deepEqual(await replayRootedAncestralExperiment(serializeAnalysisRecord(ancestral.record)), ancestral);
    const temporal = await createRootedTemporalExperiment(serializeAnalysisRecord(rooted.record), {
      name: 'Synthetic dates with a masked parent tree', kind: 'demo', description: 'Independent fixture dates',
      reference: null, license: 'Synthetic test permission', dateIndependent: true,
      sampleTable: 'sampleId,collectionDate,dateSource\nA,2000.0,synthetic\nB,2001.0,synthetic\nC,2002.0,synthetic\nD,2003.0,synthetic\n',
    }, { permutations: 24, seed: 0 });
    assert.deepEqual(temporal.record.inputs[1].data, JSON.parse(serializeAnalysisRecord(rooted.record)));
    assert.deepEqual(await replayRootedTemporalExperiment(serializeAnalysisRecord(temporal.record)), temporal);
    const lineage = structuredClone(ancestral.record);
    (lineage.fields.lineage.value as { phylogenyColumns: { retainedTreeSourceColumns: number[] } }).phylogenyColumns.retainedTreeSourceColumns.push(6);
    await assert.rejects(replayRootedAncestralExperiment(await rehash(lineage)), /Fresh linked ancestral/);
  });
});
