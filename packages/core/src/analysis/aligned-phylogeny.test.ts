import { describe, test } from 'bun:test';
import { strict as assert } from 'node:assert';
import { analysisJson, createAnalysisRecord, serializeAnalysisRecord, type AnalysisField } from '../analysis-result';
import { parseAlignedDNA, neighborJoining, inferAlignedPhylogeny, resolvePhylogenyOptions,
  createAlignedPhylogenyExperiment, replayAlignedPhylogenyExperiment, parsePhylogenyExcludedRegions, PHYLOGENY_LIMITS,
  type AlignedPhylogenyResult, type NeighborJoiningTree, type PhylogenyOptions, type PhylogenySource } from './aligned-phylogeny';
const fasta = (records: Record<string, string>): string => Object.entries(records).map(([id, sequence]) => `>${id}\n${sequence}`).join('\n');
const alignment = fasta({ A: 'A'.repeat(80), B: 'A'.repeat(80), C: 'C'.repeat(40) + 'A'.repeat(40), D: 'C'.repeat(40) + 'A'.repeat(40) });
const source: PhylogenySource = { name: 'Synthetic quartet', fasta: alignment, kind: 'demo', reference: 'Hand-constructed independent quartet fixture, not collected phage sequences.' };
const near = (a: number, b: number, tolerance = 1e-12) => assert.ok(Math.abs(a - b) < tolerance, `${a} != ${b}`);
function pathDistance(tree: NeighborJoiningTree, a: string, b: string): number {
  const start = tree.nodes.find(node => node.label === a)!.id, target = tree.nodes.find(node => node.label === b)!.id;
  const stack = [{ id: start, parent: -1, length: 0 }];
  while (stack.length) {
    const current = stack.pop()!;
    if (current.id === target) return current.length;
    for (const edge of tree.edges) {
      const next = edge.a === current.id ? edge.b : edge.b === current.id ? edge.a : -1;
      if (next >= 0 && next !== current.parent) stack.push({ id: next, parent: current.id, length: current.length + edge.length });
    }
  }
  throw new Error('Disconnected tree');
}

describe('aligned DNA import and independent counts', () => {
  test('normalizes wrapped DNA and sorts identifiers, preserving gaps and missing values', () => {
    assert.deepEqual(parseAlignedDNA('\ufeff>C note\r\nAC\r\ngt\r\n>A\r\nAC-N\r\n>B\r\nAC?t'),
      [{ id: 'A', sequence: 'AC-N' }, { id: 'B', sequence: 'AC?T' }, { id: 'C', sequence: 'ACGT' }]);
  });
  for (const [label, value] of Object.entries({ duplicate: '>A\nAC\n>A\nAC\n>C\nAC', unequal: '>A\nAC\n>B\nACT\n>C\nAC', empty: '>A\n>B\n>C', unheaded: 'ACGT\n>A\nACGT', tooFew: '>A\nAC\n>B\nAC', identifier: '>A;injected\nAC\n>B\nAC\n>C\nAC', alphabet: '>A\nAU\n>B\nAC\n>C\nAC' })) {
    test(`rejects ${label} input`, () => assert.throws(() => parseAlignedDNA(value)));
  }
  test('keeps one complete-deletion mask, never pairwise opportunistic denominators', () => {
    const result = inferAlignedPhylogeny(fasta({ A: 'ACGTN-', B: 'ATGTAA', C: 'ACNTAA' }));
    assert.equal(result.usedSites, 3); assert.equal(result.variableSites, 1);
    assert.deepEqual(result.excludedColumns, [2, 4, 5]);
    assert.deepEqual(result.distances, [[0, 1 / 3, 0], [1 / 3, 0, 1 / 3], [0, 1 / 3, 0]]);
  });
  test('rejects all-missing columns rather than returning zero distances', () => assert.throws(() => inferAlignedPhylogeny(fasta({ A: 'NN', B: 'AC', C: 'GT' })), /No complete/));
  test('JC69 agrees with the analytical transform of one difference in ten sites', () => {
    const result = inferAlignedPhylogeny(fasta({ A: 'AAAAAAAAAA', B: 'CAAAAAAAAA', C: 'GAAAAAAAAA' }), { distance: 'jc69' });
    near(result.distances[0][1], -0.75 * Math.log(1 - 4 * 0.1 / 3));
  });
  test('saturated JC69 fails while p-distance remains an observed fraction', () => {
    const saturated = fasta({ A: 'AAAA', B: 'CCCA', C: 'TTTA' });
    assert.throws(() => inferAlignedPhylogeny(saturated, { distance: 'jc69' }), /undefined/);
    assert.equal(inferAlignedPhylogeny(saturated).distances[0][1], 0.75);
  });
  test('bounds UTF-8 input, taxon count, sites and total bootstrap work', () => {
    assert.throws(() => parseAlignedDNA('x'.repeat(PHYLOGENY_LIMITS.bytes + 1)), /limit/);
    assert.throws(() => parseAlignedDNA(Array.from({ length: 65 }, (_, i) => `>t${i}\nA`).join('\n')), /taxa/);
    assert.throws(() => parseAlignedDNA(`>A\n${'A'.repeat(PHYLOGENY_LIMITS.sites + 1)}`), /sites/);
    // Each column has a distinct binary taxon pattern, so exact compression
    // cannot remove any pairwise work. Constant columns are no longer costly.
    const costly = fasta(Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`t${i}`,
      Array.from({ length: 20000 }, (_, column) => (column >>> (i % 15)) & 1 ? 'G' : 'A').join('')])));
    assert.throws(() => inferAlignedPhylogeny(costly, { bootstrap: 200 }), /budget/);
  });
});

/** Scalar reference: scan actual original/resampled columns, without grouping
 * them or maintaining pattern weights. NJ itself has independent tree oracles
 * above; edge removal below finds unrooted splits without a serialization root.
 */
function originalColumnOracle(records: Record<string, string>, options: PhylogenyOptions) {
  const ids = Object.keys(records).sort(), length = records[ids[0]].length;
  const retained = Array.from({ length }, (_, column) => column)
    .filter(column => !options.excludedRegions?.some(region => column >= region.start && column < region.end)
      && ids.every(id => /^[ACGT]$/.test(records[id][column])));
  const changes = new Set(['AG', 'GA', 'CT', 'TC']);
  const distancesFor = (columns: number[]): number[][] | null => {
    const matrix = ids.map(() => ids.map(() => 0));
    for (let a = 0; a < ids.length; a++) for (let b = a + 1; b < ids.length; b++) {
      let transition = 0, transversion = 0;
      for (const column of columns) {
        const left = records[ids[a]][column], right = records[ids[b]][column];
        if (left === right) continue;
        if (changes.has(left + right)) transition++; else transversion++;
      }
      const p = (transition + transversion) / columns.length;
      if (options.distance === 'jc69' && p >= 0.75 || options.distance === 'k80'
        && (2 * transition + transversion >= columns.length || 2 * transversion >= columns.length)) return null;
      const distance = options.distance === 'p-distance' ? p : options.distance === 'jc69' ? -0.75 * Math.log1p(-4 * p / 3)
        : -0.5 * Math.log1p(-(2 * transition + transversion) / columns.length) - 0.25 * Math.log1p(-2 * transversion / columns.length);
      matrix[a][b] = matrix[b][a] = distance;
    }
    return matrix;
  };
  const splitKeys = (tree: NeighborJoiningTree, matrix: number[][]): Set<string> => {
    const keys = new Set<string>(), epsilon = Number.EPSILON * 256 * Math.max(...matrix.flat());
    for (const cut of tree.edges) {
      if (cut.length <= epsilon) continue;
      const seen = new Set<number>([cut.a]), todo = [cut.a];
      while (todo.length) {
        const node = todo.pop()!;
        for (const edge of tree.edges) {
          if (edge === cut) continue;
          const next = edge.a === node ? edge.b : edge.b === node ? edge.a : -1;
          if (next >= 0 && !seen.has(next)) { seen.add(next); todo.push(next); }
        }
      }
      const side = tree.nodes.filter(node => seen.has(node.id) && node.label !== null).map(node => node.label!).sort();
      const other = ids.filter(id => !side.includes(id));
      if (side.length < 2 || other.length < 2) continue;
      keys.add(JSON.stringify(side.length < other.length || side.length === other.length
        && JSON.stringify(side) < JSON.stringify(other) ? side : other));
    }
    return keys;
  };
  const distances = distancesFor(retained)!;
  const tree = neighborJoining(ids, distances), counts = new Map([...splitKeys(tree, distances)].map(key => [key, 0]));
  const runs: number[][] = [];
  for (const column of retained) {
    const previous = runs.at(-1);
    if (previous?.at(-1) === column - 1) previous.push(column); else runs.push([column]);
  }
  const drawsPerReplicate = options.bootstrapBlockSize
    ? runs.reduce((sum, run) => sum + Math.ceil(run.length / options.bootstrapBlockSize!), 0) : retained.length;
  let saturated = 0;
  for (let replicate = 0; replicate < options.bootstrap; replicate++) {
    // Address Mulberry32 by absolute draw number, independently of the
    // production stateful PRNG and without a pattern-based sampling population.
    let draw = replicate * drawsPerReplicate;
    const choose = (size: number) => {
      const state = (options.seed + Math.imul(++draw, 0x6d2b79f5)) >>> 0;
      const mixed = Math.imul(state ^ state >>> 15, 1 | state);
      const value = mixed ^ mixed + Math.imul(mixed ^ mixed >>> 7, 61 | mixed);
      const uniform = ((value ^ value >>> 14) >>> 0) / 4294967296;
      return Math.floor(uniform * size);
    };
    // Literal rotated source-column lists, rather than production pattern
    // weights or compressed indices. Run ends and incomplete final blocks are
    // resolved by array lengths, independently of the sampler's modulo loop.
    const columns = options.bootstrapBlockSize ? runs.flatMap(run => {
      const selected = Array.from({ length: Math.ceil(run.length / options.bootstrapBlockSize!) }, () => {
        const start = choose(run.length);
        return [...run.slice(start), ...run.slice(0, start)].slice(0, options.bootstrapBlockSize);
      }).flat();
      return selected.slice(0, run.length);
    }) : retained.map(() => retained[choose(retained.length)]);
    const matrix = distancesFor(columns);
    if (matrix === null) { saturated++; continue; }
    for (const key of splitKeys(neighborJoining(ids, matrix), matrix)) {
      if (counts.has(key)) counts.set(key, counts.get(key)! + 1);
    }
  }
  return { distances, tree, counts, saturated, usedSites: retained.length };
}

describe('explicit source-column block bootstrap', () => {
  const patterns = ['AAAA', 'AAGG', 'AAGG', 'AAAA', 'AGAG', 'AAAA', 'AAGG', 'AAAA', 'CCCC', 'AAAA', 'AGAG', 'AAAA',
    'NAAA', 'AGAG', 'AAAA', 'AAGG', 'AAAA', 'AAGG', 'TTTT', 'AAAA', 'AGAG', 'AAAA'];
  const records = Object.fromEntries(['A', 'B', 'C', 'D'].map((id, row) => [id, patterns.map(pattern => pattern[row]).join('')]));
  for (const distance of ['p-distance', 'jc69', 'k80'] as const) for (const seed of [0, 42, 0xffffffff]) {
    test(`${distance}, seed ${seed}: matches literal stratified circular-block sequences`, () => {
      const options = resolvePhylogenyOptions({ distance, seed, bootstrap: 40, bootstrapBlockSize: 4, excludedRegions: [{ start: 3, end: 5 }] });
      const expected = originalColumnOracle(records, options), result = inferAlignedPhylogeny(fasta(records), options);
      assert.deepEqual(result.distances, expected.distances); assert.deepEqual(result.tree, expected.tree);
      assert.equal(result.usedSites, 19); assert.equal(expected.usedSites, 19);
      assert.deepEqual(result.blockResampling, { method: 'stratified-circular-block', coordinates: 'source-alignment', requestedBlockSize: 4,
        runs: [{ start: 0, end: 3, blockSize: 3 }, { start: 5, end: 12, blockSize: 4 }, { start: 13, end: 22, blockSize: 4 }],
        blocksPerReplicate: 6, truncatedBlocksPerReplicate: 2, fixedRuns: 1, fixedSites: 3 });
      assert.equal(result.bootstrap.saturated, expected.saturated);
      assert.equal(result.bootstrap.completed, options.bootstrap - expected.saturated);
      assert.equal(result.bootstrap.supportAvailable, expected.saturated === 0);
      for (const split of result.splits) {
        assert.equal(split.bootstrapCount, expected.saturated ? null : expected.counts.get(JSON.stringify(split.side)));
        assert.equal(split.support, expected.saturated ? null : expected.counts.get(JSON.stringify(split.side))! / options.bootstrap);
      }
      assert.ok(result.warnings.some(warning => warning.includes('1 short runs (3 sites)')));
      assert.deepEqual(inferAlignedPhylogeny(fasta(Object.fromEntries(Object.entries(records).reverse())), options), result);
    });
  }
  test('the chosen blocks change resampling without changing observed pair distances', () => {
    const options = { bootstrap: 200, seed: 42 };
    const block = inferAlignedPhylogeny(fasta(records), { ...options, bootstrapBlockSize: 4 });
    const iid = inferAlignedPhylogeny(fasta(records), options);
    assert.deepEqual(block.distances, iid.distances);
    assert.notDeepEqual(block.splits.map(split => split.bootstrapCount), iid.splits.map(split => split.bootstrapCount));
  });
  test('rejects invalid block sizes, disabled bootstrap and wholly fixed-run designs', () => {
    for (const value of [0, -1, 1.5, NaN, Infinity, PHYLOGENY_LIMITS.sites + 1, '2', null]) {
      assert.throws(() => resolvePhylogenyOptions({ bootstrap: 20, bootstrapBlockSize: value as number }), /block size/);
    }
    assert.throws(() => resolvePhylogenyOptions({ bootstrapBlockSize: 2 }), /20–200/);
    assert.throws(() => inferAlignedPhylogeny(fasta({ A: 'AA-AA', B: 'AG-AA', C: 'AG-AA' }),
      { bootstrap: 20, bootstrapBlockSize: 2 }), /cannot vary site counts/);
    assert.throws(() => inferAlignedPhylogeny(alignment, { bootstrap: 20, bootstrapBlockSize: 80 }), /cannot vary site counts/);
  });
  test('block size one preserves exact legacy IID records, including region exclusions', async () => {
    for (const excludedRegions of [undefined, [{ start: 1, end: 3 }]]) {
      const options = { bootstrap: 20, seed: 17, excludedRegions };
      const old = await createAlignedPhylogenyExperiment(source, options);
      const one = await createAlignedPhylogenyExperiment(source, { ...options, bootstrapBlockSize: 1 });
      assert.deepEqual(one, old);
      assert.equal(serializeAnalysisRecord(one.record), serializeAnalysisRecord(old.record));
      assert.equal(one.options.bootstrapBlockSize, undefined); assert.equal(one.result.blockResampling, undefined);
    }
  });
  test('replays the chosen block policy and rejects rehashed policy, version and run forgeries', async () => {
    const experiment = await createAlignedPhylogenyExperiment({ ...source, fasta: fasta(records) },
      { bootstrap: 40, seed: 0, bootstrapBlockSize: 4, excludedRegions: [{ start: 3, end: 5 }] });
    assert.equal(experiment.record.method.version, '5.0.0');
    assert.deepEqual(await replayAlignedPhylogenyExperiment(serializeAnalysisRecord(experiment.record)), experiment);
    const changes: Array<(record: typeof experiment.record) => void> = [
      record => { record.parameters.bootstrapBlockSize = 3; },
      record => { record.parameters.bootstrapBlockSize = 1; },
      record => { delete record.parameters.bootstrapBlockSize; },
      record => { record.method.version = '3.0.0'; },
      record => { (record.fields.phylogeny.value as unknown as AlignedPhylogenyResult).blockResampling!.runs[1].start = 4; },
      record => { (record.fields.phylogeny.value as unknown as AlignedPhylogenyResult).blockResampling!.fixedSites = 0; },
    ];
    for (const change of changes) {
      const record = structuredClone(experiment.record); change(record);
      const forged = await createAnalysisRecord({ ...record, inputs: record.inputs.map(({ sha256: _sha, ...input }) => input) });
      await assert.rejects(replayAlignedPhylogenyExperiment(serializeAnalysisRecord(forged)));
    }
  });
});

describe('exact pattern compression and whole-genome bootstrap capacity', () => {
  // Unequal multiplicities and conflicting rare site patterns make bootstrap
  // support sensitive to drawing columns instead of uniformly drawing patterns.
  const columns = ['AAAAAA', 'CCCCCC', 'GGGGGG', 'TTTTTT', 'AAGGGG', 'AGAGAG', 'AACCAA', 'CCTTTC', 'ANAAAA', 'CC-CCC', 'GGGG?G'];
  const copies = [19, 7, 11, 23, 2, 1, 3, 2, 4, 2, 3];
  const records = Object.fromEntries(['A', 'B', 'C', 'D', 'E', 'F'].map((id, row) =>
    [id, columns.map((pattern, i) => pattern[row].repeat(copies[i])).join('')]));
  for (const distance of ['p-distance', 'jc69', 'k80'] as const) for (const seed of [0, 1, 0xffffffff]) {
    test(`${distance}, seed ${seed}: agrees with literal original-column resampling`, () => {
      const options: PhylogenyOptions = { distance, deletion: 'complete', bootstrap: 40, seed };
      const oracle = originalColumnOracle(records, options), result = inferAlignedPhylogeny(fasta(records), options);
      assert.deepEqual(result.distances, oracle.distances); assert.deepEqual(result.tree, oracle.tree);
      assert.equal(result.usedSites, 68); assert.equal(result.variableSites, 8);
      assert.deepEqual(result.excludedColumns, Array.from({ length: 9 }, (_, i) => 68 + i));
      assert.equal(result.bootstrap.saturated, oracle.saturated); assert.equal(oracle.saturated, 0);
      assert.equal(result.splits.length, oracle.counts.size);
      for (const split of result.splits) {
        const count = oracle.counts.get(JSON.stringify(split.side))!;
        assert.equal(split.bootstrapCount, count); assert.equal(split.support, count / options.bootstrap);
      }
      assert.ok(result.splits.some(split => split.support! > 0 && split.support! < 1));
      assert.deepEqual(inferAlignedPhylogeny(fasta(Object.fromEntries(Object.entries(records).reverse())), options), result);
    });
  }
  for (const distance of ['jc69', 'k80'] as const) {
    test(`${distance}: preserves the exact saturated replicate count`, () => {
      const input = { A: 'AAAA', B: 'AAAA', C: 'GAAA', D: 'GAAA' };
      const options: PhylogenyOptions = { distance, deletion: 'complete', bootstrap: 200, seed: 0 };
      const expected = originalColumnOracle(input, options), result = inferAlignedPhylogeny(fasta(input), options);
      assert.equal(result.bootstrap.saturated, expected.saturated); assert.ok(expected.saturated > 0);
      assert.equal(result.bootstrap.completed, 200 - expected.saturated);
      assert.equal(result.bootstrap.supportAvailable, false);
      assert.ok(result.splits.every(split => split.support === null && split.bootstrapCount === null));
    });
  }
  test('admits the previously rejected constant panel without fabricating support', () => {
    const input = fasta(Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`t${i}`, 'A'.repeat(20000)])));
    const result = inferAlignedPhylogeny(input, { bootstrap: 200, seed: 0 });
    assert.equal(result.usedSites, 20000); assert.equal(result.variableSites, 0);
    assert.equal(result.bootstrap.completed, 200); assert.deepEqual(result.splits, []);
    assert.ok(result.distances.every(row => row.every(value => value === 0)));
  });
  test('runs 100 site bootstraps over a full 24-taxon, 80000-column cohort', () => {
    // Synthetic dimension/correctness fixture, not a biological validation set.
    // Four six-taxon groups have disjoint 120-base shared changes and each tip
    // has 30 disjoint private changes. Pair counts follow directly from this.
    const background = 'ACGT'.repeat(20000);
    const sequences = Object.fromEntries(Array.from({ length: 24 }, (_, taxon) => {
      const sequence = background.split(''), groupStart = Math.floor(taxon / 6) * 120;
      for (let p = groupStart; p < groupStart + 120; p++) sequence[p] = sequence[p] === 'A' ? 'G' : sequence[p] === 'G' ? 'A' : sequence[p] === 'C' ? 'T' : 'C';
      for (let p = 1000 + taxon * 30; p < 1000 + (taxon + 1) * 30; p++) sequence[p] = sequence[p] === 'A' ? 'G' : sequence[p] === 'G' ? 'A' : sequence[p] === 'C' ? 'T' : 'C';
      return [`t${taxon.toString().padStart(2, '0')}`, sequence.join('')];
    }));
    const result = inferAlignedPhylogeny(fasta(sequences), { bootstrap: 100, seed: 0 });
    assert.equal(result.usedSites, 80000); assert.equal(result.variableSites, 1200);
    assert.equal(result.taxa.length, 24); assert.deepEqual(result.excludedColumns, []);
    assert.deepEqual(result.bootstrap, { requested: 100, completed: 100, saturated: 0, supportAvailable: true });
    for (let a = 0; a < 24; a++) for (let b = a + 1; b < 24; b++) {
      assert.equal(result.distances[a][b], (Math.floor(a / 6) === Math.floor(b / 6) ? 60 : 300) / 80000);
    }
    for (let group = 0; group < 4; group++) {
      const members = Array.from({ length: 6 }, (_, i) => `t${(group * 6 + i).toString().padStart(2, '0')}`);
      const split = result.splits.find(item => JSON.stringify(item.side) === JSON.stringify(members));
      assert.ok(split); assert.equal(split.bootstrapCount, 100);
    }
  });
});

describe('long full-genome alignments', () => {
  test('infers and replays a complete phiKZ-length quartet with source-coordinate block support', async () => {
    // Synthetic sequences at the catalog phiKZ genome's length, not phage data.
    const columns = 280334, background = 'ACGT'.repeat(Math.ceil(columns / 4)).slice(0, columns);
    const changed = 'GCGT'.repeat(5000) + background.slice(20000);
    const input = { ...source, fasta: fasta({ A: background, B: background, C: changed, D: changed }) };
    const experiment = await createAlignedPhylogenyExperiment(input, { bootstrap: 20, seed: 17, bootstrapBlockSize: 512 });
    const { result } = experiment;
    assert.equal(result.alignmentSites, columns); assert.equal(result.usedSites, columns); assert.equal(result.variableSites, 5000);
    assert.equal(result.distances[0][1], 0); assert.equal(result.distances[0][2], 5000 / columns);
    assert.equal(result.distances[2][3], 0); assert.deepEqual(result.splits[0].side, ['A', 'B']);
    assert.deepEqual(result.blockResampling!.runs, [{ start: 0, end: columns, blockSize: 512 }]);
    assert.equal(result.bootstrap.completed, 20); assert.equal(result.bootstrap.saturated, 0);
    assert.equal(result.splits[0].bootstrapCount, 20);
    assert.equal(experiment.source.fasta, input.fasta);
    assert.deepEqual(await replayAlignedPhylogenyExperiment(serializeAnalysisRecord(experiment.record)), experiment);
  });
  test('accepts 500000 columns and late exclusions while preserving aggregate byte and work limits', () => {
    const columns = 500000, background = 'A'.repeat(columns), changed = background.slice(0, -1) + 'C';
    const input = fasta({ A: background, B: background, C: changed, D: changed });
    assert.equal(parseAlignedDNA(input)[0].sequence.length, columns);
    const result = inferAlignedPhylogeny(input);
    assert.equal(result.usedSites, columns); assert.equal(result.variableSites, 1);
    assert.equal(result.distances[0][2], 1 / columns);
    const masked = inferAlignedPhylogeny(input, { excludedRegions: [{ start: columns - 1, end: columns }] });
    assert.equal(masked.usedSites, columns - 1); assert.equal(masked.variableSites, 0);
    assert.deepEqual(masked.excludedColumns, [columns - 1]); assert.equal(masked.columnSelection!.retainedColumns.at(-1), columns - 2);
    assert.equal(PHYLOGENY_LIMITS.bytes, 2 * 1024 * 1024); assert.equal(PHYLOGENY_LIMITS.work, 100000000);
    assert.throws(() => parseAlignedDNA(fasta({ A: background, B: background, C: background, D: background, E: background })), /UTF-8 limit/);
    assert.throws(() => inferAlignedPhylogeny(input, { bootstrap: 200 }), /computation budget/);
  });
  describe('preserves the previously accepted 100000-column records', () => {
    // Captured from published eea939e before the capacity/numerical change.
    const background = 'ACGT'.repeat(25000), changed = 'GCGT'.repeat(5000) + background.slice(20000);
    const input: PhylogenySource = { name: 'Legacy complete-alignment control', kind: 'demo',
      reference: 'Synthetic 100000-column quartet; capacity extension compatibility fixture.',
      fasta: [background, background, changed, changed].map((sequence, i) => `>${'ABCD'[i]}\n${sequence}\n`).join('') };
    const fixtures = [
      ['p-distance', false, false, 'c7faf056cc4a5b30be84a2aae1042ad2d9c9553f0ad125f5a0b48552dd7ca760', '4b1ace558a993d18135584c82cd45186446e89a0070f00a01136c313f440baff'],
      ['p-distance', false, true, '6bc1b434f38cdce125bbdd9505cc4f4867b8b916afccd29878ef557de703478e', 'f015126ba44b6712f8ab9d380e7a4adb765978e4e2fe61ba3ee479282fdc4249'],
      ['p-distance', true, false, '183fc3f4d85ce17b3449bbf2d9e00f0215f7faaf67f75d976c1462d30bc08926', 'a69e23f70b80d54f942d312da0f7de3454b78b2b2797c4da379f44660d7a817d'],
      ['p-distance', true, true, '0733d82413afbb71babe622d23d3b9c5a6808f81e658dad0df9df7b368bb329e', '7a19058f02742d398ff59dc9521adc00f82e861f0e0fe8fa94e55ef9bae0f530'],
      ['jc69', false, false, 'd061b3bb7340db73c12c6fdb024ec2487018c4e04325cd04d3a66ebcef803090', '9c9ca032434069e3513af55d1f6db6a610065b833c91d02a0ef829ba5b30252b'],
      ['jc69', false, true, '8cafb8193870f2232103b7f1d04115f53fbd4570f39e9cb4ee0adc8334e97435', '04a737851af5bab52c3fba733c7a624594a60a20bea9bb995227d3cdfdb449ac'],
      ['jc69', true, false, '0a72801b2dbacef8866dcdc44e7c3e7757fa232c23db69e4121051d3b66e6ea9', '13a0edad4ad30d37bfdc76a5f36de5881f10af559b572746ab4730b36292cf01'],
      ['jc69', true, true, 'e582e89618077256118735c199ca1f30fc182737f67752bb56324fed59b804f7', '74cc0eda96d973ea8c876d14a71316e58ce152c1b5d1e6850a845bc2f63c8547'],
      ['k80', false, false, '9168a82f869bb6a8db4afad5cfedaf8e824a4429224de6a6be2972eb5535c51e', 'b82a01d516241b409296918e33e0a18ad35478270c434ece9e01fd7aff2ad861'],
      ['k80', false, true, 'f46973b9f0ab7d7381e6cc7e477f324298da0da59d07fe2e5b9af5488e17e0cc', 'adb24d80562ef86c039cbdff0ce19863b9fe11f6f228bab1cb5a6c1cb4f5a8f6'],
      ['k80', true, false, 'ced2179b1ce9dc9345fdf45cf691f8079bb86eed627f6fc53a7ce8d5aef2788d', 'c76a9706d9f3b93c9662adcae5204d288c0eadbfd06e20322a2776acad2d9ddd'],
      ['k80', true, true, '4f419b207597bafa403687e5999c1eecbe685e5aebd0ffb8fe8a81f538d3e908', 'f2593fd6503e2c46bb4f16556930577c9ac1f0ca2cac5aa00fed4310c736e5a7'],
      ['tn93', false, false, '4315106a059c3a8d25f39bf852cfb656ff0c627d4d54f5a44dc0bc88f84680f2', '074969b97952f2a8158b807784e338b9ef02b5adb9416ca5a98b85b56f6f3602'],
      ['tn93', false, true, '4c9f38ffeb3d2c78be5a7e8e2b35d96d38876c2b9f23c8c8158f2642066f2086', '795e566bc2dcd7ad9dcb794115ad489581f1e2fc15caf84746d0cfc569b94a66'],
      ['tn93', true, false, 'facdc9570e3d847d7a2cbff2441d1f88f20f991e592945e851dc5c4a300be63d', '0db2aab7fdc3abe67ede4c903d995c239a8a23703d97ac1515d380913019fe01'],
      ['tn93', true, true, '9a94696661e44ee47fb0a066642de231c27e9d6bfd859db1ffa4452ee50162e1', 'e1e02ef9fa80461d7cd4d2ea3b76e70c9c0304e8f68784870211106040be1a7e'],
    ] as const;
    for (const [distance, masked, blocked, cacheKey, resultId] of fixtures) {
      test(`${distance}, ${masked ? 'masked' : 'unmasked'}, ${blocked ? 'blocks' : 'individual sites'}`, async () => {
        const experiment = await createAlignedPhylogenyExperiment(input, { distance, bootstrap: 20, seed: 17,
          ...(masked ? { excludedRegions: [{ start: 4, end: 12 }] } : {}), ...(blocked ? { bootstrapBlockSize: 4 } : {}) });
        assert.equal(experiment.record.cacheKey, cacheKey); assert.equal(experiment.record.resultId, resultId);
      });
    }
  });
});

describe('neighbor joining independent topology and branch oracles', () => {
  test('reconstructs a known nonclock additive quartet, not a UPGMA tree', () => {
    // A--1--u--2--v--4--C; B--3--u; D--6--v. Unequal tip depths.
    const ids = ['A', 'B', 'C', 'D'], matrix = [[0, 4, 7, 9], [4, 0, 9, 11], [7, 9, 0, 10], [9, 11, 10, 0]];
    const tree = neighborJoining(ids, matrix);
    assert.equal(tree.edges.length, 5); assert.equal(tree.nodes.length, 6);
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) near(pathDistance(tree, ids[i], ids[j]), matrix[i][j]);
    const internal = tree.edges.filter(edge => tree.nodes[edge.a].label === null && tree.nodes[edge.b].label === null);
    assert.equal(internal.length, 1); near(internal[0].length, 2);
  });
  test('is stable under input permutations and does not mutate the original matrix', () => {
    const ids = ['A', 'B', 'C', 'D', 'E'];
    const matrix = [[0, 5, 9, 9, 8], [5, 0, 10, 10, 9], [9, 10, 0, 8, 7], [9, 10, 8, 0, 3], [8, 9, 7, 3, 0]];
    const original = JSON.stringify(matrix), order = [4, 1, 3, 0, 2];
    const tree = neighborJoining(ids, matrix);
    assert.deepEqual(tree, neighborJoining(order.map(i => ids[i]), order.map(i => order.map(j => matrix[i][j]))));
    for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) near(pathDistance(tree, ids[i], ids[j]), matrix[i][j]);
    assert.equal(JSON.stringify(matrix), original);
  });
  test('preserves a negative limb in a nonmetric dissimilarity matrix', () => {
    const tree = neighborJoining(['A', 'B', 'C'], [[0, 1, 1], [1, 0, 4], [1, 4, 0]]);
    near(tree.edges.find(edge => tree.nodes[edge.b].label === 'A')!.length, -1);
    near(pathDistance(tree, 'B', 'C'), 4);
  });
  test('rejects asymmetric, sparse, infinite, negative and nonzero-diagonal inputs', () => {
    for (const matrix of [[[0, 1, 2], [0, 0, 2], [2, 2, 0]], [[1, 1, 1], [1, 0, 1], [1, 1, 0]], [[0, -1, 1], [-1, 0, 1], [1, 1, 0]], [[0, Infinity, 1], [Infinity, 0, 1], [1, 1, 0]], Array(3)]) {
      assert.throws(() => neighborJoining(['A', 'B', 'C'], matrix));
    }
  });
});

describe('unrooted split support, identifiability and replay', () => {
  test('finds the independently defined AB|CD quartet split and resamples with seed zero', () => {
    const result = inferAlignedPhylogeny(alignment, { bootstrap: 100, seed: 0 });
    assert.equal(result.splits.length, 1); assert.deepEqual(result.splits[0].side, ['A', 'B']); assert.deepEqual(result.splits[0].other, ['C', 'D']);
    near(result.splits[0].length, 0.5); near(result.distanceResidualRMSE, 0);
    assert.equal(result.splits[0].bootstrapCount, 100); assert.equal(result.splits[0].support, 1);
    assert.deepEqual(result, inferAlignedPhylogeny(alignment, { bootstrap: 100, seed: 0 }));
    assert.ok(result.newick.endsWith(';')); for (const id of result.taxa) assert.ok(result.newick.includes(`'${id}'`));
  });
  test('zero-length tie resolutions receive no supported splits', () => {
    const result = inferAlignedPhylogeny(fasta({ A: 'ACGT', B: 'ACGT', C: 'ACGT', D: 'ACGT' }), { bootstrap: 20 });
    assert.deepEqual(result.splits, []); assert.equal(result.variableSites, 0);
    assert.ok(result.warnings.some(warning => warning.includes('unresolved')));
  });
  test('withholds support when ANY requested JC69 bootstrap distance is saturated', () => {
    const result = inferAlignedPhylogeny(fasta({ A: 'AAAA', B: 'AAAA', C: 'CCAA', D: 'CCAA' }), { distance: 'jc69', bootstrap: 200, seed: 0 });
    assert.ok(result.bootstrap.saturated > 0); assert.equal(result.bootstrap.completed + result.bootstrap.saturated, 200);
    assert.equal(result.bootstrap.supportAvailable, false);
    for (const split of result.splits) { assert.equal(split.support, null); assert.equal(split.bootstrapCount, null); }
  });
  test('exports and replays exact sources and independently recomputed results', async () => {
    const experiment = await createAlignedPhylogenyExperiment(source, { bootstrap: 20, seed: 0 });
    const saved = serializeAnalysisRecord(experiment.record), loaded = await replayAlignedPhylogenyExperiment(saved);
    assert.deepEqual(loaded, experiment); assert.equal(loaded.source.kind, 'demo'); assert.equal(loaded.options.seed, 0);
  });
  test('rejects changed source bytes and unsupported method versions', async () => {
    const experiment = await createAlignedPhylogenyExperiment(source);
    const changed = structuredClone(experiment.record);
    changed.inputs[0].data = analysisJson({ ...source, fasta: alignment.replace('A\nA', 'A\nC') });
    await assert.rejects(replayAlignedPhylogenyExperiment(JSON.stringify(changed)), /checksum/);
    changed.method.version = '999'; await assert.rejects(replayAlignedPhylogenyExperiment(JSON.stringify(changed)), /incompatible/);
  });
  test('rejects forged results even after all content checksums have been recalculated', async () => {
    const experiment = await createAlignedPhylogenyExperiment(source);
    const forged = await createAnalysisRecord({ ...experiment.record, fields: { ...experiment.record.fields,
      // Deliberately forged: the spread over the field union is not a valid AnalysisField.
      phylogeny: { ...experiment.record.fields.phylogeny, value: { fabricated: true } } as unknown as AnalysisField } });
    await assert.rejects(replayAlignedPhylogenyExperiment(serializeAnalysisRecord(forged)), /Recomputed/);
  });
  test('does not let changed defaults reinterpret an incomplete saved parameter set', async () => {
    const experiment = await createAlignedPhylogenyExperiment(source);
    const forged = await createAnalysisRecord({ ...experiment.record, parameters: { distance: 'p-distance' } });
    await assert.rejects(replayAlignedPhylogenyExperiment(serializeAnalysisRecord(forged)), /explicit/);
  });
  test('aborted calculations and replays never return accepted evidence', async () => {
    const controller = new AbortController(); controller.abort();
    assert.throws(() => inferAlignedPhylogeny(alignment, {}, controller.signal), /cancelled/);
    await assert.rejects(createAlignedPhylogenyExperiment(source, {}, controller.signal), /cancelled/);
    await assert.rejects(replayAlignedPhylogenyExperiment('{}', controller.signal), /cancelled/);
  });
  test('rejects unsupported options and malformed provenance', async () => {
    for (const input of [{ seed: -1 }, { seed: 2 ** 32 }, { bootstrap: 1 }, { bootstrap: 201 }, { bootstrap: NaN }]) assert.throws(() => resolvePhylogenyOptions(input));
    await assert.rejects(createAlignedPhylogenyExperiment({ ...source, reference: '' }), /provenance/);
  });
});

describe('Kimura two-parameter aligned distances', () => {
  test('classifies all twelve directed base changes against separate analytical oracles', () => {
    const transitions = new Set(['AG', 'GA', 'CT', 'TC']);
    for (const left of 'ACGT') for (const right of 'ACGT') {
      if (left === right) continue;
      const result = inferAlignedPhylogeny(fasta({ A: left.repeat(10), B: right + left.repeat(9), C: left.repeat(10) }), { distance: 'k80' });
      const transition = transitions.has(left + right);
      near(result.distances[0][1], transition ? 0.11157177565710488 : 0.10846614565746557);
      assert.equal(result.distances[1][0], result.distances[0][1]); assert.equal(result.distances[0][2], 0);
      assert.deepEqual(result.k80Comparisons?.[0], { taxonA: 'A', taxonB: 'B', comparedSites: 10,
        transitions: transition ? 1 : 0, transversions: transition ? 0 : 1 });
    }
  });
  test('recovers known evolutionary distance from Kimura forward transition probabilities', () => {
    // Independent forward-model oracle: Kimura (1980), Eqs. 5–6 and 9.
    // alpha*t=.1, beta*t=.025 imply K=2*alpha*t+4*beta*t=.3.
    const n = 100000, alphaT = .1, betaT = .025;
    const p = .25 - .5 * Math.exp(-4 * (alphaT + betaT)) + .25 * Math.exp(-8 * betaT);
    const q = .5 - .5 * Math.exp(-8 * betaT);
    const transitions = Math.round(n * p), transversions = Math.round(n * q);
    const result = inferAlignedPhylogeny(fasta({ A: 'A'.repeat(n),
      B: 'G'.repeat(transitions) + 'C'.repeat(transversions) + 'A'.repeat(n - transitions - transversions),
      C: 'A'.repeat(n) }), { distance: 'k80' });
    near(result.distances[0][1], 2 * alphaT + 4 * betaT, 1e-5);
    assert.equal(result.k80Comparisons?.[0].transitions, 15142);
    assert.equal(result.k80Comparisons?.[0].transversions, 9063);
  });
  test('matches the published 438-site example with 58 transitions and 63 transversions', () => {
    const changed = 'G'.repeat(58) + 'C'.repeat(63) + 'A'.repeat(317);
    const result = inferAlignedPhylogeny(fasta({ A: 'A'.repeat(438), B: changed, C: changed }), { distance: 'k80' });
    near(result.distances[0][1], 0.3474993549801952);
    assert.deepEqual(result.k80Comparisons?.[0],
      { taxonA: 'A', taxonB: 'B', comparedSites: 438, transitions: 58, transversions: 63 });
  });
  test('reduces to JC69 when the observed transition fraction is half the transversion fraction', () => {
    const input = fasta({ A: 'A'.repeat(100), B: 'G'.repeat(10) + 'C'.repeat(20) + 'A'.repeat(70), C: 'A'.repeat(100) });
    near(inferAlignedPhylogeny(input, { distance: 'k80' }).distances[0][1],
      inferAlignedPhylogeny(input, { distance: 'jc69' }).distances[0][1]);
  });
  test('counts substitutions only on the common complete-deletion mask', () => {
    const result = inferAlignedPhylogeny(fasta({ A: 'A'.repeat(10) + 'ACA', B: 'G' + 'A'.repeat(9) + 'GTC',
      C: 'A'.repeat(10) + 'N-?' }), { distance: 'k80' });
    assert.equal(result.usedSites, 10); assert.deepEqual(result.excludedColumns, [10, 11, 12]);
    near(result.distances[0][1], 0.11157177565710488);
    assert.deepEqual(result.k80Comparisons?.[0], { taxonA: 'A', taxonB: 'B', comparedSites: 10, transitions: 1, transversions: 0 });
  });
  test('rejects both exact saturation boundaries, including mixed transition and transversion counts', () => {
    for (const [n, transitions, transversions] of [[8, 4, 0], [8, 0, 4], [13, 6, 1]]) {
      const input = fasta({ A: 'A'.repeat(n), B: 'G'.repeat(transitions) + 'C'.repeat(transversions) + 'A'.repeat(n - transitions - transversions), C: 'A'.repeat(n) });
      assert.throws(() => inferAlignedPhylogeny(input, { distance: 'k80' }), /K80 is undefined/);
      assert.equal(inferAlignedPhylogeny(input).distances[0][1], (transitions + transversions) / n);
    }
    const nearBoundary = fasta({ A: 'A'.repeat(101), B: 'G'.repeat(50) + 'A'.repeat(51), C: 'A'.repeat(101) });
    assert.ok(Number.isFinite(inferAlignedPhylogeny(nearBoundary, { distance: 'k80' }).distances[0][1]));
  });
  test('uses weighted transition counts and withholds all support if any replicate is saturated', () => {
    const input = fasta({ A: 'AAAA', B: 'AAAA', C: 'GAAA', D: 'GAAA' });
    const k80 = inferAlignedPhylogeny(input, { distance: 'k80', bootstrap: 200, seed: 0 });
    const jc69 = inferAlignedPhylogeny(input, { distance: 'jc69', bootstrap: 200, seed: 0 });
    assert.ok(k80.bootstrap.saturated > jc69.bootstrap.saturated);
    assert.equal(k80.bootstrap.completed + k80.bootstrap.saturated, 200);
    assert.equal(k80.bootstrap.supportAvailable, false);
    for (const split of k80.splits) { assert.equal(split.support, null); assert.equal(split.bootstrapCount, null); }
    assert.ok(k80.warnings.some(warning => warning.includes('K80') && warning.includes('saturated')));
    assert.deepEqual(k80, inferAlignedPhylogeny(input, { distance: 'k80', bootstrap: 200, seed: 0 }));
    assert.deepEqual(k80.k80Comparisons?.find(pair => pair.taxonA === 'A' && pair.taxonB === 'C'),
      { taxonA: 'A', taxonB: 'C', comparedSites: 4, transitions: 1, transversions: 0 });
  });
  test('replays K80 evidence and rejects rehashed false counts or a substituted model', async () => {
    const input = { ...source, fasta: fasta({ A: 'A'.repeat(80), B: 'A'.repeat(80),
      C: 'G'.repeat(10) + 'A'.repeat(70), D: 'G'.repeat(10) + 'A'.repeat(70) }) };
    const experiment = await createAlignedPhylogenyExperiment(input, { distance: 'k80', bootstrap: 20, seed: 0 });
    assert.deepEqual(experiment.result.bootstrap, { requested: 20, completed: 20, saturated: 0, supportAvailable: true });
    assert.equal(experiment.result.splits[0].support, 1);
    assert.ok(experiment.record.references.some(reference => reference.id === '10.1007/BF01731581'));
    assert.deepEqual(await replayAlignedPhylogenyExperiment(serializeAnalysisRecord(experiment.record)), experiment);
    const counts = experiment.result.k80Comparisons!.map((pair, i) => i ? pair : { ...pair, transitions: pair.transitions + 1 });
    const forged = await createAnalysisRecord({ ...experiment.record, fields: { ...experiment.record.fields,
      phylogeny: { ...experiment.record.fields.phylogeny, value: analysisJson({ ...experiment.result, k80Comparisons: counts }) } as AnalysisField } });
    await assert.rejects(replayAlignedPhylogenyExperiment(serializeAnalysisRecord(forged)), /Recomputed/);
    const changedModel = await createAnalysisRecord({ ...experiment.record, parameters: { ...experiment.record.parameters, distance: 'jc69' } });
    await assert.rejects(replayAlignedPhylogenyExperiment(serializeAnalysisRecord(changedModel)), /Recomputed/);
  });
  test('preserves pre-K80 portable p-distance and JC69 identities byte for byte', async () => {
    // Captured from unchanged main f065740 with the original quartet and explicit seed zero.
    const fixtures = [
      ['p-distance', '58646638e0fbe9f6e775001f8cfa2652dfb4118b5a138321a046284624556ac1', 'c23eacea034087b890a20da2680794ea103c67838e08f41d94c5c6040e5e776c'],
      ['jc69', '5289eec35702c1b0200713eb943b916504aaae53483cfea0f8e34850d225dd0c', 'a5a25d01435c2d51f37e43864b91e39c2b52d2dce2599041eaa6f23cc3d3348b'],
    ] as const;
    for (const [distance, cacheKey, resultId] of fixtures) {
      const experiment = await createAlignedPhylogenyExperiment(source, { distance, bootstrap: 20, seed: 0 });
      assert.equal(experiment.record.cacheKey, cacheKey); assert.equal(experiment.record.resultId, resultId);
      assert.ok(!('k80Comparisons' in experiment.result));
      assert.deepEqual(await replayAlignedPhylogenyExperiment(serializeAnalysisRecord(experiment.record)), experiment);
    }
  });
});

describe('Tamura–Nei unequal-composition aligned distances', () => {
  // A fixed joint table is independent of the production inverse-distance
  // formula. Each entry is the number of sites with row/column base A,C,G,T.
  const jointAlignment = (joint: number[][]) => {
    let first = '', second = '';
    for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) {
      first += 'ACGT'[a].repeat(joint[a][b]); second += 'ACGT'[b].repeat(joint[a][b]);
    }
    return fasta({ A: first, B: first, C: second, D: second });
  };
  const balanced = [[22, 1, 2, 0], [1, 22, 0, 2], [2, 0, 22, 1], [0, 2, 1, 22]];
  test('recovers known elapsed substitutions from independently exponentiated TN93 generators', () => {
    // Q_ij = exchangeability_ij * pi_j, with pi=[.15,.35,.4,.1],
    // AG=4, CT=2, all transversions=1, normalized by -sum(pi_i Q_ii).
    // Independent scaled Taylor exp(Q*t) + squaring generated these tables.
    // Symmetric off-diagonals were rounded at N=100000; diagonals restore
    // exact pi marginals. Error tolerances cover this integer rounding only.
    const fixtures = [
      { time: .25, tolerance: 3e-5, joint: [[9744, 1054, 3901, 301], [1054, 29834, 2812, 1300],
        [3901, 2812, 32484, 803], [301, 1300, 803, 7596]] },
      { time: .75, tolerance: 5e-5, joint: [[5025, 2571, 6670, 734], [2571, 22824, 6855, 2750],
        [6670, 6855, 24516, 1959], [734, 2750, 1959, 4557]] },
    ];
    for (const fixture of fixtures) {
      const result = inferAlignedPhylogeny(jointAlignment(fixture.joint), { distance: 'tn93' });
      near(result.distances[0][2], fixture.time, fixture.tolerance);
      assert.equal(result.distances[2][0], result.distances[0][2]); assert.equal(result.distances[0][1], 0);
      const evidence = result.tn93Comparisons!.find(pair => pair.taxonA === 'A' && pair.taxonB === 'C')!;
      assert.deepEqual(evidence.pooledBaseCounts, { A: 30000, C: 70000, G: 80000, T: 20000 });
      assert.deepEqual(evidence.pooledBaseFrequencies, { A: .15, C: .35, G: .4, T: .1 });
      assert.equal(evidence.comparedSites, 100000);
    }
  });
  test('reduces to K80 only when composition and the two transition proportions agree', () => {
    const input = jointAlignment(balanced);
    near(inferAlignedPhylogeny(input, { distance: 'tn93' }).distances[0][2],
      inferAlignedPhylogeny(input, { distance: 'k80' }).distances[0][2]);
    // Keep each marginal at .25, but use eight A/G versus two C/T changes.
    const unequalTransitions = jointAlignment([[20, 1, 4, 0], [1, 23, 0, 1], [4, 0, 20, 1], [0, 1, 1, 23]]);
    assert.ok(Math.abs(inferAlignedPhylogeny(unequalTransitions, { distance: 'tn93' }).distances[0][2]
      - inferAlignedPhylogeny(unequalTransitions, { distance: 'k80' }).distances[0][2]) > 1e-4);
  });
  test('classifies all directed changes and pools each pair independently of other taxon frequencies', () => {
    const background = 'ACGT'.repeat(8), transitionsR = new Set(['AG', 'GA']), transitionsY = new Set(['CT', 'TC']);
    for (const left of 'ACGT') for (const right of 'ACGT') {
      if (left === right) continue;
      const column = background.indexOf(left), changed = background.slice(0, column) + right + background.slice(column + 1);
      // The third taxon has different composition; it must not alter A/B's
      // pooled frequencies while every pair remains estimable.
      const records = { A: background, B: changed, C: 'C' + background.slice(1) };
      const result = inferAlignedPhylogeny(fasta(records), { distance: 'tn93' });
      const evidence = result.tn93Comparisons![0];
      assert.equal(evidence.purineTransitions, transitionsR.has(left + right) ? 1 : 0);
      assert.equal(evidence.pyrimidineTransitions, transitionsY.has(left + right) ? 1 : 0);
      assert.equal(evidence.transversions, !transitionsR.has(left + right) && !transitionsY.has(left + right) ? 1 : 0);
      for (const base of ['A', 'C', 'G', 'T'] as const) {
        assert.equal(evidence.pooledBaseCounts[base], 16 - Number(base === left) + Number(base === right));
      }
      const independent = inferAlignedPhylogeny(fasta({ ...records, C: background }), { distance: 'tn93' });
      assert.deepEqual(evidence, independent.tn93Comparisons![0]);
    }
  });
  test('uses exactly the same mask for composition and differences, including explicit exclusions', () => {
    const plain = jointAlignment(balanced), records = parseAlignedDNA(plain);
    const extended = fasta(Object.fromEntries(records.map((row, i) => [row.id, row.sequence + (i === 3 ? 'N-?AC' : 'GTCGA')])));
    const selected = inferAlignedPhylogeny(extended, { distance: 'tn93', excludedRegions: [{ start: 103, end: 105 }] });
    const expected = inferAlignedPhylogeny(plain, { distance: 'tn93' });
    assert.deepEqual(selected.distances, expected.distances); assert.deepEqual(selected.tn93Comparisons, expected.tn93Comparisons);
    assert.deepEqual(selected.excludedColumns, [100, 101, 102, 103, 104]);
    assert.equal(selected.usedSites, 100);
  });
  test('refuses all three exact saturation boundaries without clipping', () => {
    const boundaries = [
      [[1, 0, 1, 0], [0, 2, 0, 0], [1, 0, 1, 0], [0, 0, 0, 2]], // A/G logarithm = 0
      [[2, 0, 0, 0], [0, 1, 0, 1], [0, 0, 2, 0], [0, 1, 0, 1]], // C/T logarithm = 0
      [[1, 1, 0, 0], [1, 1, 0, 0], [0, 0, 1, 1], [0, 0, 1, 1]], // transversion logarithm = 0
    ];
    for (const joint of boundaries) assert.throws(() => inferAlignedPhylogeny(jointAlignment(joint), { distance: 'tn93' }), /TN93 is undefined/);
    const nearBoundary = [[12501, 0, 12499, 0], [0, 25000, 0, 0], [12499, 0, 12501, 0], [0, 0, 0, 25000]];
    assert.ok(Number.isFinite(inferAlignedPhylogeny(jointAlignment(nearBoundary), { distance: 'tn93' }).distances[0][2]));
  });
  test('uses exact large-integer saturation remainders for both transition classes', () => {
    // Independent 500,000-site joint tables. Their A/G remaining numerators
    // are +63, 0 and -28, while all denominators exceed 2^53. Subtracting the
    // first pair as doubles gives 64, measurably changing a finite distance.
    const fixtures = [
      { joint: [[0, 74263, 38297, 0], [0, 25273, 0, 0], [0, 159096, 61118, 0], [0, 0, 0, 141953]], remaining: 63n },
      { joint: [[62500, 0, 62500, 0], [0, 125000, 0, 0], [62500, 0, 62500, 0], [0, 0, 0, 125000]], remaining: 0n },
      { joint: [[0, 80699, 52183, 0], [0, 61376, 0, 0], [0, 91357, 66982, 0], [0, 0, 0, 147403]], remaining: -28n },
    ];
    for (const fixture of fixtures) {
      const counts = [0n, 0n, 0n, 0n];
      let transitions = 0n, transversions = 0n, sites = 0n;
      for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) {
        const count = BigInt(fixture.joint[a][b]); sites += count; counts[a] += count; counts[b] += count;
        if (a !== b && a % 2 === 0 && b % 2 === 0) transitions += count;
        if (a % 2 !== b % 2) transversions += count;
      }
      const purines = counts[0] + counts[2], product = counts[0] * counts[2];
      const denominator = product * purines;
      const remaining = product * (purines - transversions) - transitions * purines ** 2n;
      assert.equal(sites, 500000n); assert.equal(remaining, fixture.remaining);
      assert.ok(denominator > BigInt(Number.MAX_SAFE_INTEGER));
      if (remaining === 63n) assert.equal(Number(denominator) - Number(denominator - remaining), 64);
      // Exchanging purines with pyrimidines moves the same exact boundary to
      // C/T without changing the analytical distance or other log signs.
      for (const order of [[0, 1, 2, 3], [1, 0, 3, 2]]) {
        const input = jointAlignment(order.map(a => order.map(b => fixture.joint[a][b])));
        if (remaining <= 0n) assert.throws(() => inferAlignedPhylogeny(input, { distance: 'tn93' }), /TN93 is undefined/);
        else {
          const result = inferAlignedPhylogeny(input, { distance: 'tn93' });
          // Independently evaluated from the rational joint table using Python
          // decimal at 80-digit precision, including ln of the exact remainders.
          near(result.distances[0][2], 6.49232273140913132945410467899687814367, 2e-14);
          assert.equal(result.usedSites, 500000);
        }
      }
    }
  });
  test('retains the transversion boundary at 500000 sites without clipping', () => {
    for (const offset of [-1, 0, 1]) {
      const joint = [[62500 - offset, 62500 + offset, 0, 0], [62500 + offset, 62500 - offset, 0, 0],
        [0, 0, 62500, 62500], [0, 0, 62500, 62500]];
      const input = jointAlignment(joint), q = 250000 + 2 * offset;
      if (offset >= 0) assert.throws(() => inferAlignedPhylogeny(input, { distance: 'tn93' }), /TN93 is undefined/);
      else {
        // Equal base composition, no transitions: the two transition terms
        // each contribute -1/4 ln(1-Q), the third contributes -1/4 ln(1-2Q).
        const expected = -0.5 * Math.log((500000 - q) / 500000) - 0.25 * Math.log((500000 - 2 * q) / 500000);
        near(inferAlignedPhylogeny(input, { distance: 'tn93' }).distances[0][2], expected);
      }
    }
  });
  test('refuses incomplete composition for nonidentity but returns zero for identical degenerate sequences', () => {
    for (const [first, second] of [['AAAA', 'GAAA'], ['ACAC', 'CCAC'], ['ACGT', 'ACGA']]) {
      // The last case has all four pooled bases and must remain estimable.
      const input = fasta({ A: first, B: second, C: first });
      if (first === 'ACGT') assert.ok(inferAlignedPhylogeny(input, { distance: 'tn93' }).distances[0][1] > 0);
      else assert.throws(() => inferAlignedPhylogeny(input, { distance: 'tn93' }), /all four pooled base frequencies/);
    }
    const identity = inferAlignedPhylogeny(fasta({ A: 'AAAA', B: 'AAAA', C: 'AAAA' }), { distance: 'tn93', bootstrap: 20 });
    assert.ok(identity.distances.every(row => row.every(distance => distance === 0)));
    assert.deepEqual(identity.tn93Comparisons![0].pooledBaseFrequencies, { A: 1, C: 0, G: 0, T: 0 });
    assert.equal(identity.bootstrap.completed, 20); assert.equal(identity.bootstrap.missingComposition, 0);
    assert.deepEqual(identity.splits, []);
  });
  test('re-estimates bootstrap composition and matches literal original-column resampling', () => {
    const records = { A: 'AAAACCGT', B: 'AAAACCGT', C: 'GAAACCGT', D: 'GAAACCGT' };
    const bootstrap = 200, seed = 0, result = inferAlignedPhylogeny(fasta(records), { distance: 'tn93', bootstrap, seed });
    let missingComposition = 0, saturated = 0, completed = 0;
    for (let replicate = 0; replicate < bootstrap; replicate++) {
      const columns = Array.from({ length: 8 }, (_, draw) => {
        const state = (seed + Math.imul(replicate * 8 + draw + 1, 0x6d2b79f5)) >>> 0;
        const mixed = Math.imul(state ^ state >>> 15, 1 | state);
        const value = mixed ^ mixed + Math.imul(mixed ^ mixed >>> 7, 61 | mixed);
        return Math.floor(((value ^ value >>> 14) >>> 0) / 4294967296 * 8);
      });
      try {
        inferAlignedPhylogeny(fasta(Object.fromEntries(Object.entries(records).map(([id, sequence]) =>
          [id, columns.map(column => sequence[column]).join('')]))), { distance: 'tn93' });
        completed++;
      } catch (error) {
        if ((error as Error).message.includes('all four pooled')) missingComposition++;
        else if ((error as Error).message.includes('TN93 is undefined')) saturated++;
        else throw error;
      }
    }
    assert.ok(missingComposition > 0); assert.ok(saturated > 0); assert.ok(completed > 0);
    assert.deepEqual(result.bootstrap, { requested: bootstrap, completed, saturated, missingComposition, supportAvailable: false });
    for (const split of result.splits) { assert.equal(split.support, null); assert.equal(split.bootstrapCount, null); }
    assert.deepEqual(result, inferAlignedPhylogeny(fasta(records), { distance: 'tn93', bootstrap, seed }));
  });
  test('block resampling re-estimates TN93 composition on independently drawn literal sequences', () => {
    const records = { A: 'AAAACCGT', B: 'AAAACCGT', C: 'GAAACCGT', D: 'GAAACCGT' };
    const bootstrap = 200, seed = 0;
    const result = inferAlignedPhylogeny(fasta(records), { distance: 'tn93', bootstrap, seed, bootstrapBlockSize: 3 });
    let missingComposition = 0, saturated = 0, completed = 0;
    for (let replicate = 0; replicate < bootstrap; replicate++) {
      const columns = Array.from({ length: 3 }, (_, draw) => {
        const state = (seed + Math.imul(replicate * 3 + draw + 1, 0x6d2b79f5)) >>> 0;
        const mixed = Math.imul(state ^ state >>> 15, 1 | state);
        const value = mixed ^ mixed + Math.imul(mixed ^ mixed >>> 7, 61 | mixed);
        const start = Math.floor(((value ^ value >>> 14) >>> 0) / 4294967296 * 8);
        const original = [0, 1, 2, 3, 4, 5, 6, 7];
        return [...original.slice(start), ...original.slice(0, start)].slice(0, 3);
      }).flat().slice(0, 8);
      try {
        inferAlignedPhylogeny(fasta(Object.fromEntries(Object.entries(records).map(([id, sequence]) =>
          [id, columns.map(column => sequence[column]).join('')]))), { distance: 'tn93' });
        completed++;
      } catch (error) {
        if ((error as Error).message.includes('all four pooled')) missingComposition++;
        else if ((error as Error).message.includes('TN93 is undefined')) saturated++;
        else throw error;
      }
    }
    assert.ok(missingComposition > 0); assert.ok(completed > 0);
    assert.deepEqual(result.bootstrap, { requested: bootstrap, completed, saturated, missingComposition, supportAvailable: false });
    for (const split of result.splits) { assert.equal(split.support, null); assert.equal(split.bootstrapCount, null); }
    assert.deepEqual(result.tn93Comparisons, inferAlignedPhylogeny(fasta(records), { distance: 'tn93' }).tn93Comparisons);
  });
  test('replays exact composition evidence and rejects rehashed counts or a model substitution', async () => {
    const experiment = await createAlignedPhylogenyExperiment({ ...source, fasta: jointAlignment(balanced) }, { distance: 'tn93', bootstrap: 20, seed: 0 });
    assert.ok(experiment.record.references.some(reference => reference.id === '10.1093/oxfordjournals.molbev.a040023'));
    assert.deepEqual(await replayAlignedPhylogenyExperiment(serializeAnalysisRecord(experiment.record)), experiment);
    assert.equal(experiment.result.bootstrap.supportAvailable, true);
    const changed = structuredClone(experiment.result); changed.tn93Comparisons![0].pooledBaseCounts.A++;
    const forged = await createAnalysisRecord({ ...experiment.record, fields: { ...experiment.record.fields,
      phylogeny: { ...experiment.record.fields.phylogeny, value: analysisJson(changed) } as AnalysisField } });
    await assert.rejects(replayAlignedPhylogenyExperiment(serializeAnalysisRecord(forged)), /Recomputed/);
    const changedModel = await createAnalysisRecord({ ...experiment.record, parameters: { ...experiment.record.parameters, distance: 'k80' } });
    await assert.rejects(replayAlignedPhylogenyExperiment(serializeAnalysisRecord(changedModel)), /Recomputed/);
  });
});

describe('explicit source-alignment exclusions', () => {
  test('changes a competing quartet split using independently counted retained columns', () => {
    // Six AB|CD columns and four AC|BD columns. Removing the first six must
    // leave the AC|BD split with distances 0 within each side and 1 across it.
    const input = fasta({ A: 'AAAAAAAAAA', B: 'AAAAAACCCC', C: 'CCCCCCAAAA', D: 'CCCCCCCCCC' });
    assert.deepEqual(inferAlignedPhylogeny(input).splits[0].side, ['A', 'B']);
    const result = inferAlignedPhylogeny(input, { excludedRegions: [{ start: 0, end: 6 }], bootstrap: 20, seed: 0 });
    assert.equal(result.usedSites, 4); assert.equal(result.variableSites, 4);
    assert.deepEqual(result.distances, [[0, 1, 0, 1], [1, 0, 1, 0], [0, 1, 0, 1], [1, 0, 1, 0]]);
    assert.deepEqual(result.splits[0].side, ['A', 'C']); near(result.splits[0].length, 1);
    assert.equal(result.splits[0].bootstrapCount, 20);
    assert.deepEqual(result.columnSelection, { excludedRegions: [{ start: 0, end: 6 }],
      userExcludedColumns: [0, 1, 2, 3, 4, 5], retainedColumns: [6, 7, 8, 9] });
  });
  test('unites explicit and missing-column exclusions without changing the original coordinate frame', () => {
    const result = inferAlignedPhylogeny(fasta({ A: 'ACGTN-', B: 'ATGTAA', C: 'ACNTAA' }),
      { excludedRegions: [{ start: 1, end: 2 }] });
    assert.equal(result.alignmentSites, 6); assert.equal(result.usedSites, 2); assert.equal(result.variableSites, 0);
    assert.deepEqual(result.excludedColumns, [1, 2, 4, 5]);
    assert.deepEqual(result.columnSelection, { excludedRegions: [{ start: 1, end: 2 }], userExcludedColumns: [1], retainedColumns: [0, 3] });
    assert.ok(result.distances.every(row => row.every(value => value === 0)));
  });
  test('resamples literal retained source positions with the independently addressed seed stream', () => {
    const records = { A: 'AAAAAAAAAAAA', B: 'ACAAACAAACAA', C: 'AAAAGGGGAAAA', D: 'CAAAGGGGAAAN' };
    const options: PhylogenyOptions = { distance: 'p-distance', deletion: 'complete', bootstrap: 40, seed: 0,
      excludedRegions: [{ start: 1, end: 3 }, { start: 6, end: 8 }] };
    const expected = originalColumnOracle(records, options), result = inferAlignedPhylogeny(fasta(records), options);
    assert.deepEqual(result.columnSelection?.retainedColumns, [0, 3, 4, 5, 8, 9, 10]);
    assert.deepEqual(result.distances, expected.distances); assert.deepEqual(result.tree, expected.tree);
    assert.equal(result.bootstrap.saturated, expected.saturated);
    for (const split of result.splits) assert.equal(split.bootstrapCount, expected.counts.get(JSON.stringify(split.side)));
    const cut = fasta(Object.fromEntries(Object.entries(records).map(([id, sequence]) => [id,
      [0, 3, 4, 5, 8, 9, 10].map(column => sequence[column]).join('')])));
    const independentlyCut = inferAlignedPhylogeny(cut, { bootstrap: 40, seed: 0 });
    assert.deepEqual(result.distances, independentlyCut.distances); assert.deepEqual(result.splits, independentlyCut.splits);
  });
  test('canonicalizes the supplied union without mutation and preserves empty-mask identities', async () => {
    const regions = [{ start: 4, end: 6 }, { start: 1, end: 3 }, { start: 2, end: 4 }], original = structuredClone(regions);
    assert.deepEqual(resolvePhylogenyOptions({ excludedRegions: regions }).excludedRegions, [{ start: 1, end: 6 }]);
    assert.deepEqual(regions, original);
    assert.deepEqual(parsePhylogenyExcludedRegions('4:6, 1:3 2:4'), [{ start: 1, end: 6 }]);
    assert.deepEqual(parsePhylogenyExcludedRegions('  '), []);
    const ordinary = await createAlignedPhylogenyExperiment(source, { bootstrap: 20, seed: 0 });
    assert.deepEqual(await createAlignedPhylogenyExperiment(source, { bootstrap: 20, seed: 0, excludedRegions: [] }), ordinary);
    assert.equal(ordinary.record.method.version, '1.0.0');
    const supplied = { excludedRegions: [{ start: 1, end: 3 }] };
    const pending = createAlignedPhylogenyExperiment(source, supplied); supplied.excludedRegions[0].end = 40;
    const captured = await pending; assert.deepEqual(captured.options.excludedRegions, [{ start: 1, end: 3 }]);
    assert.equal(captured.record.method.version, '3.0.0');
    assert.deepEqual(await replayAlignedPhylogenyExperiment(serializeAnalysisRecord(captured.record)), captured);
  });
  test('rejects malformed, sparse, out-of-range and wholly excluded masks without clipping', () => {
    for (const regions of [null, {}, [null], Array(1), [{ start: 0 }], [{ start: 0, end: 1, extra: true }],
      [{ start: -1, end: 1 }], [{ start: 0.5, end: 2 }], [{ start: 2, end: 2 }], [{ start: 2, end: 1 }],
      [{ start: 0, end: Infinity }], Array.from({ length: 257 }, () => ({ start: 0, end: 1 }))]) {
      assert.throws(() => resolvePhylogenyOptions({ excludedRegions: regions } as unknown as PhylogenyOptions));
    }
    for (const notation of ['1-3', '-1:3', '1:1', '0:9007199254740992', '0:2,']) assert.throws(() => parsePhylogenyExcludedRegions(notation));
    for (const regions of [[{ start: 79, end: 81 }], [{ start: 0, end: 80 }], [{ start: 0, end: 40 }, { start: 40, end: 80 }]]) {
      assert.throws(() => inferAlignedPhylogeny(alignment, { excludedRegions: regions }), /source alignment/);
    }
    assert.throws(() => inferAlignedPhylogeny(fasta({ A: 'AN', B: 'AA', C: 'AA' }),
      { excludedRegions: [{ start: 0, end: 1 }] }), /No complete/);
  });
  test('rejects missing, changed or empty saved masks even with freshly forged content checksums', async () => {
    const experiment = await createAlignedPhylogenyExperiment(source, { excludedRegions: [{ start: 0, end: 5 }] });
    const { excludedRegions: _mask, ...missing } = experiment.record.parameters;
    for (const parameters of [missing, { ...experiment.record.parameters, excludedRegions: [] },
      { ...experiment.record.parameters, excludedRegions: [{ start: 10, end: 20 }] }]) {
      const forged = await createAnalysisRecord({ ...experiment.record, parameters });
      await assert.rejects(replayAlignedPhylogenyExperiment(serializeAnalysisRecord(forged)), /explicit|Recomputed/);
    }
    const field = experiment.record.fields.phylogeny;
    const forged = await createAnalysisRecord({ ...experiment.record, fields: { ...experiment.record.fields,
      phylogeny: { ...field, value: analysisJson({ ...experiment.result, columnSelection: {
        ...experiment.result.columnSelection, retainedColumns: [0, 1, 2] } }) } as AnalysisField } });
    await assert.rejects(replayAlignedPhylogenyExperiment(serializeAnalysisRecord(forged)), /Recomputed/);
  });
});
