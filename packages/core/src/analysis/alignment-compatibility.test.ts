import { describe, expect, test } from 'bun:test';
import { createAnalysisRecord, serializeAnalysisRecord } from '../analysis-result';
import {
  analyzeAlignmentCompatibility, compatibilityPairWitnesses, createCompatibilityExperiment,
  exportCompatibilityPairsTsv, exportCompatibilitySitesTsv, isIncompatiblePair,
  exportCompatibilityRecombinationTsv, compatibilityMethod, COMPATIBILITY_RECOMBINATION_METHOD,
  replayCompatibilityExperiment, validateCompatibilityInput, validateCompatibilityExperiment, resolveCompatibilityOptions, COMPATIBILITY_LIMITS,
  type CompatibilityInput, type CompatibilityResult,
} from './alignment-compatibility';

function input(rows = ['AA', 'AG', 'GA', 'GG']): CompatibilityInput {
  return { format: 'phage-explorer-alignment-compatibility', version: 1, name: 'Synthetic hand-counted alignment',
    source: { kind: 'demo', reference: 'Four explicitly constructed taxa; not experimental observations', version: 'fixture-1', license: 'CC0' },
    alignment: { fasta: rows.map((row, index) => '>t' + (index + 1) + '\n' + row).join('\n') + '\n', homologous: true,
      method: 'Hand-constructed aligned columns', reference: 'Exact two-column fixture, not independently established homology' } };
}
describe('observed aligned-site compatibility', () => {
  test('retains all four exact haplotypes, taxon witnesses and original columns', () => {
    const result = analyzeAlignmentCompatibility(input());
    expect(result.status).toBe('incompatibility-observed');
    expect(result.coverage).toEqual({ selectedColumns: 2, completeColumns: 2, eligibleColumns: 2, comparedPairs: 1, incompatiblePairs: 1 });
    expect(result.sites).toEqual([
      { column: 0, alleles: ['A', 'G'], counts: [2, 2], assignments: '0011' },
      { column: 1, alleles: ['A', 'G'], counts: [2, 2], assignments: '0101' },
    ]);
    expect(result.pairs).toEqual([[0, 1, 1, 1, 1, 1]]);
    expect(compatibilityPairWitnesses(result, result.pairs[0])).toEqual([
      { haplotype: 'AA', count: 1, taxa: ['t1'] }, { haplotype: 'AG', count: 1, taxa: ['t2'] },
      { haplotype: 'GA', count: 1, taxa: ['t3'] }, { haplotype: 'GG', count: 1, taxa: ['t4'] },
    ]);
  });
  test('three haplotypes are compatible and missing information is a distinct outcome', () => {
    const result = analyzeAlignmentCompatibility(input(['AA', 'AA', 'AG', 'AG', 'GG', 'GG']));
    expect(result.pairs).toEqual([[0, 1, 2, 2, 0, 2]]);
    expect(result.status).toBe('no-incompatibility-observed');
    expect(result.coverage.incompatiblePairs).toBe(0);
    const insufficient = analyzeAlignmentCompatibility(input(['AA', 'AA', 'AA', 'AG']));
    expect(insufficient.status).toBe('insufficient-sites');
    expect(insufficient.pairs).toEqual([]);
    expect(insufficient.excluded).toEqual({ missing: [], monomorphic: [0], multiallelic: [], singleton: [1] });
  });
  test('missing calls, multiallelic and singleton columns are explicit, never collapsed coordinates', () => {
    const fixture = input(['AAAAAA-R?', 'AAACAGAAA', 'AGNGAAGGG', 'AGGTCGGGG']);
    const result = analyzeAlignmentCompatibility(fixture);
    expect(result.sites.map(site => site.column)).toEqual([1, 5]);
    expect(result.excluded).toEqual({ missing: [2, 6, 7, 8], monomorphic: [0], multiallelic: [3], singleton: [4] });
    expect(result.coverage).toEqual({ selectedColumns: 9, completeColumns: 5, eligibleColumns: 2, comparedPairs: 1, incompatiblePairs: 1 });
    const interval = analyzeAlignmentCompatibility(fixture, { start: 1, end: 6 });
    expect(interval.sites.map(site => site.column)).toEqual([1, 5]);
    expect(interval.excluded).toEqual({ missing: [2], monomorphic: [], multiallelic: [3], singleton: [4] });
    expect(interval.coverage.selectedColumns).toBe(5);
  });
  test('every pair agrees with an independent set-of-observed-strings oracle', () => {
    const rows = ['AACATG', 'AGTACG', 'GACGTG', 'GGTGCG', 'AACGCG', 'GGTACT', 'AATGTG', 'GGCACT'];
    const result = analyzeAlignmentCompatibility(input(rows));
    expect(result.sites.length).toBeGreaterThan(2);
    expect(result.pairs.length).toBe(result.sites.length * (result.sites.length - 1) / 2);
    for (const pair of result.pairs) {
      const left = result.sites[pair[0]], right = result.sites[pair[1]];
      const observed = rows.map(row => row[left.column] + row[right.column]);
      expect(isIncompatiblePair(pair)).toBe(new Set(observed).size === 4);
      const labels = [left.alleles[0] + right.alleles[0], left.alleles[0] + right.alleles[1], left.alleles[1] + right.alleles[0], left.alleles[1] + right.alleles[1]];
      expect(pair.slice(2)).toEqual(labels.map(label => observed.filter(value => value === label).length));
      expect(pair.slice(2).reduce((sum, value) => sum + value, 0)).toBe(rows.length);
    }
  });
  test('row order preserves the numerical evidence; reverse complement preserves incompatibility', () => {
    const raw = input(['AACG', 'AGCG', 'GACT', 'GGCT']);
    const baseline = analyzeAlignmentCompatibility(raw);
    const reordered = structuredClone(raw);
    reordered.alignment.fasta = '>t4\nGGCT\n>t2\nAGCG\n>t1\nAACG\n>t3\nGACT\n';
    expect(analyzeAlignmentCompatibility(reordered)).toEqual(baseline);
    const reversed = analyzeAlignmentCompatibility(input(['CGTT', 'CGCT', 'AGTC', 'AGCC']));
    expect(reversed.coverage.incompatiblePairs).toBe(baseline.coverage.incompatiblePairs);
    expect(reversed.sites.map(site => site.column)).toEqual(baseline.sites.map(site => 3 - site.column).reverse());
  });
  test('rejects invalid declarations, strict enums and original-interval bounds', () => {
    for (const update of [
      { ...input(), unexpected: true },
      { ...input(), source: { ...input().source, kind: ['demo'] } },
      { ...input(), alignment: { ...input().alignment, homologous: 'true' } },
      { ...input(), alignment: { ...input().alignment, method: '' } },
    ]) expect(() => validateCompatibilityInput(update)).toThrow();
    for (const options of [{ start: 0, end: 0 }, { start: -1, end: 2 }, { start: 0, end: 3 }, { start: 0.5, end: 2 }, { start: 0, end: 2, policy: 'pairwise' }]) {
      expect(() => analyzeAlignmentCompatibility(input(), options)).toThrow();
    }
    expect(() => analyzeAlignmentCompatibility(input(['AA', 'AG', 'GG']))).toThrow('at least four');
    expect(() => analyzeAlignmentCompatibility(input(['AA', 'AG', 'G', 'GG']))).toThrow();
    expect(() => analyzeAlignmentCompatibility({ ...input(), alignment: { ...input().alignment, fasta: '>a\nAA\n>a\nAG\n>b\nGA\n>c\nGG' } })).toThrow();
    expect(() => analyzeAlignmentCompatibility(input(['AA', 'AG', 'GA', 'GX']))).toThrow();
  });
  test('bounds full pair work and rejects overflow instead of sampling', () => {
    const max = COMPATIBILITY_LIMITS.eligibleSites;
    const result = analyzeAlignmentCompatibility(input(['A'.repeat(max), 'A'.repeat(max), 'G'.repeat(max), 'G'.repeat(max)]));
    expect(result.pairs.length).toBe(32640);
    expect(result.coverage.incompatiblePairs).toBe(0);
    expect(() => analyzeAlignmentCompatibility(input(['A'.repeat(max + 1), 'A'.repeat(max + 1), 'G'.repeat(max + 1), 'G'.repeat(max + 1)]))).toThrow('narrower');
    expect(() => validateCompatibilityInput({ ...input(), alignment: { ...input().alignment, fasta: 'A'.repeat(COMPATIBILITY_LIMITS.inputBytes + 1) } })).toThrow('2 MiB');
  });
  test('complete JSON replays freshly, binds exact source bytes and distinguishes demo evidence', async () => {
    const raw = input(), experiment = await createCompatibilityExperiment(raw);
    const content = serializeAnalysisRecord(experiment.record);
    expect((await replayCompatibilityExperiment(content)).record).toEqual(experiment.record);
    expect(experiment.record.fields.compatibility.kind).toBe('demo');
    const local = structuredClone(raw); local.source.kind = 'local';
    const localExperiment = await createCompatibilityExperiment(local);
    expect(localExperiment.record.fields.compatibility.kind).toBe('sequence-score');
    expect(localExperiment.record.cacheKey).not.toBe(experiment.record.cacheKey);
    const changed = structuredClone(raw); changed.alignment.fasta += '\n';
    const changedExperiment = await createCompatibilityExperiment(changed);
    expect(changedExperiment.result).toEqual(experiment.result);
    expect(changedExperiment.record.cacheKey).not.toBe(experiment.record.cacheKey);
  });
  test('fresh replay rejects rehashed fabricated counts, labels, references and policies', async () => {
    const { record } = await createCompatibilityExperiment(input());
    const mutations = [
      (value: typeof record) => { (value.fields.compatibility.value as unknown as { pairs: number[][] }).pairs[0][2] = 9; },
      (value: typeof record) => { value.fields.compatibility.label = 'Validated recombination events'; },
      (value: typeof record) => { value.references[0].version = 'fabricated'; },
      (value: typeof record) => { value.parameters.policy = 'pairwise deletion'; },
      (value: typeof record) => { value.inputs[0].source = 'external'; },
    ];
    for (const mutate of mutations) {
      const edited = structuredClone(record); mutate(edited);
      const rehashed = await createAnalysisRecord(edited);
      await expect(replayCompatibilityExperiment(serializeAnalysisRecord(rehashed))).rejects.toThrow();
    }
    await expect(replayCompatibilityExperiment(' '.repeat(COMPATIBILITY_LIMITS.recordBytes + 1))).rejects.toThrow('10 MiB');
  });
  test('exports every exact pair and every selected column, including exclusions and zero haplotypes', async () => {
    const experiment = await createCompatibilityExperiment(input(['AA', 'AA', 'AG', 'AG', 'GG', 'GG']));
    expect(exportCompatibilityPairsTsv(experiment).split('\n')[3]).toBe('1\t2\tA\tG\tA\tG\t2\t2\t0\t2\tno');
    const mixed = await createCompatibilityExperiment(input(['AAAAAA-R?', 'AAACAGAAA', 'AGNGAAGGG', 'AGGTCGGGG']));
    const lines = exportCompatibilitySitesTsv(mixed).trim().split('\n');
    expect(lines.length).toBe(12);
    expect(lines[3]).toBe('1\tmonomorphic\t4\t0\t0\t0\t0');
    expect(lines[5]).toBe('3\tmissing\t2\t0\t1\t0\t1');
    expect(lines[6]).toBe('4\tmultiallelic\t1\t1\t1\t1\t0');
    expect(lines[7]).toBe('5\tsingleton\t3\t1\t0\t0\t0');
    expect(exportCompatibilityPairsTsv(mixed)).toContain('2\t6\tA\tG\tA\tG\t1\t1\t1\t1\tyes');
  });
});

/** Independent exhaustive oracle: enumerate every subset of cuts BETWEEN the
 * original columns and find the smallest subset hitting every four-gamete pair.
 * Eligibility and haplotypes are reconstructed from raw rows, without using the
 * production pair counts, interval sorting, greedy rule or witness list.
 */
function minimumCutOracle(rows: string[]): number | null {
  const columns = rows[0].length, eligible: number[] = [];
  for (let column = 0; column < columns; column++) {
    const calls = rows.map(row => row[column]), labels = [...new Set(calls)];
    if (labels.length === 2 && labels.every(base => /^[ACGT]$/.test(base) && calls.filter(value => value === base).length >= 2)) eligible.push(column);
  }
  if (eligible.length < 2) return null;
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < eligible.length; i++) for (let j = i + 1; j < eligible.length; j++) {
    if (new Set(rows.map(row => row[eligible[i]] + row[eligible[j]])).size === 4) pairs.push([eligible[i], eligible[j]]);
  }
  let minimum = columns - 1;
  for (let subset = 0; subset < 2 ** (columns - 1); subset++) {
    const cuts = Array.from({ length: columns - 1 }, (_, index) => index).filter(index => (subset & (1 << index)) !== 0);
    if (cuts.length < minimum && pairs.every(([left, right]) => cuts.some(cut => cut >= left && cut < right))) minimum = cuts.length;
  }
  return minimum;
}

describe('conditional Hudson–Kaplan minimum-recombination bound', () => {
  test('keeps every captured legacy record identity and absent optional fields unchanged', async () => {
    const local = input(); local.source.kind = 'local';
    const controls = [
      [input(), undefined, '66642d6687286225a3512c1dad6041be2215c229f8f4cc7e07488299a08fa28e'],
      [local, undefined, 'f1164547371d5865be6f1a08503519bbcc586c8de56cbbde047093247cffcafe'],
      [input(['AAAAAA-R?', 'AAACAGAAA', 'AGNGAAGGG', 'AGGTCGGGG']), { start: 1, end: 6 }, '88e08bf83c9ace6a828f39b76c4efaf3d977a79e70857dc17865968864b7d804'],
      [input(['AA', 'AA', 'AA', 'AG']), undefined, 'd310b5c995654f6ad0c71b7041256f43b6cdcf106b0878bd5466956bad38970d'],
    ] as const;
    for (const [raw, options, resultId] of controls) {
      const experiment = await createCompatibilityExperiment(raw, options);
      expect(experiment.record.method.version).toBe('1'); expect(experiment.record.resultId).toBe(resultId);
      expect(Object.hasOwn(experiment.options, 'minimumRecombination')).toBe(false);
      expect(Object.hasOwn(experiment.result, 'minimumRecombination')).toBe(false);
      expect(validateCompatibilityExperiment(experiment)).toBe(experiment);
      expect((await replayCompatibilityExperiment(serializeAnalysisRecord(experiment.record))).record).toEqual(experiment.record);
      expect(() => exportCompatibilityRecombinationTsv(experiment)).toThrow(/opt-in/);
    }
  });

  test('distinguishes an available zero from an uninformative missing bound', () => {
    const compatible = analyzeAlignmentCompatibility(input(['AA', 'AA', 'AG', 'AG', 'GG', 'GG']), { minimumRecombination: true });
    expect(compatible.minimumRecombination).toMatchObject({ method: 'hudson-kaplan-rm', status: 'available', lowerBound: 0, witnesses: [] });
    for (const rows of [['AA', 'AA', 'AA', 'AA'], ['AA', 'AA', 'AG', 'AG'], ['AA', 'AA', 'AA', 'AG']]) {
      const result = analyzeAlignmentCompatibility(input(rows), { minimumRecombination: true });
      expect(result.minimumRecombination).toMatchObject({ status: 'insufficient-sites', lowerBound: null, witnesses: [] });
    }
    expect(compatible.minimumRecombination!.assumptions.join(' ')).toMatch(/Infinite-sites.*mutates at most once/);
    expect(compatible.minimumRecombination!.limitations.join(' ')).toMatch(/zero lower bound does not establish absence/);
  });

  test('separates dependent overlapping evidence from disjoint and endpoint-touching intervals', () => {
    const cases = [
      { rows: ['AAAA', 'AAGG', 'GGAA', 'GGGG'], pairs: 4, bound: 1, witnesses: [[0, 2]] },
      { rows: ['GAAA', 'GGAA', 'AGAA', 'AAGA', 'AAGG', 'AAAG'], pairs: 2, bound: 2, witnesses: [[0, 1], [2, 3]] },
      { rows: ['AAA', 'AGA', 'GAG', 'GGG'], pairs: 2, bound: 2, witnesses: [[0, 1], [1, 2]] },
      { rows: ['AAAA', 'AGAG', 'GAGA', 'GGGG'], pairs: 4, bound: 3, witnesses: [[0, 1], [1, 2], [2, 3]] },
    ];
    for (const control of cases) {
      const result = analyzeAlignmentCompatibility(input(control.rows), { minimumRecombination: true });
      expect(result.coverage.incompatiblePairs).toBe(control.pairs);
      expect(result.minimumRecombination!.lowerBound).toBe(control.bound);
      expect(result.minimumRecombination!.witnesses.map(witness => [witness.leftColumn, witness.rightColumn])).toEqual(control.witnesses);
      expect(minimumCutOracle(control.rows)).toBe(control.bound);
    }
  });

  test('agrees with an independent exhaustive minimum-cut oracle across binary haplotypes and missing-call controls', () => {
    const patterns = ['0011', '0101', '0110'];
    // Every ordered length-six combination of the three four-taxon splits.
    for (let combination = 0; combination < 3 ** 6; combination++) {
      let value = combination;
      const columns = Array.from({ length: 6 }, () => { const pattern = patterns[value % 3]; value = Math.floor(value / 3); return pattern; });
      const rows = Array.from({ length: 4 }, (_, taxon) => columns.map(column => column[taxon] === '0' ? 'A' : 'G').join(''));
      const actual = analyzeAlignmentCompatibility(input(rows), { minimumRecombination: true }).minimumRecombination!.lowerBound;
      expect(actual).toBe(minimumCutOracle(rows));
    }
    let seed = 1729;
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
    for (let trial = 0; trial < 180; trial++) {
      const rows = Array.from({ length: 6 }, () => Array.from({ length: 8 }, () => 'AG'[random() >>> 30 & 1]).join(''));
      if (trial % 3 === 0) rows[0] = rows[0].slice(0, 3) + 'N' + rows[0].slice(4);
      if (trial % 5 === 0) rows[1] = rows[1].slice(0, 5) + 'C' + rows[1].slice(6);
      const actual = analyzeAlignmentCompatibility(input(rows), { minimumRecombination: true }).minimumRecombination!.lowerBound;
      expect(actual).toBe(minimumCutOracle(rows));
    }
  });

  test('retains excluded-column gaps, interval boundaries and exact witness haplotypes in exports', async () => {
    const raw = input(['AAAAAA-R?', 'AAACAGAAA', 'AGNGAAGGG', 'AGGTCGGGG']);
    const experiment = await createCompatibilityExperiment(raw, { start: 1, end: 6, minimumRecombination: true });
    expect(experiment.result.minimumRecombination!.witnesses).toEqual([{ leftSite: 0, rightSite: 1, leftColumn: 1, rightColumn: 5 }]);
    const result = experiment.result, witness = result.minimumRecombination!.witnesses[0];
    const pair = result.pairs.find(pair => pair[0] === witness.leftSite && pair[1] === witness.rightSite)!;
    expect(compatibilityPairWitnesses(result, pair).map(row => row.count)).toEqual([1, 1, 1, 1]);
    const table = exportCompatibilityRecombinationTsv(experiment);
    expect(table).toContain('v2; result_id='); expect(table).toContain('status=available; lower_bound=1');
    expect(table).toContain('1\t2\t6\tA\tG\tA\tG\t1\t1\t1\t1\n');
    expect(table).toContain('not inferred breakpoint positions');
    expect(exportCompatibilityPairsTsv(experiment)).toContain('v2;');
    expect(exportCompatibilitySitesTsv(experiment)).toContain('v2;');
    const insufficient = await createCompatibilityExperiment(raw, { start: 2, end: 6, minimumRecombination: true });
    expect(exportCompatibilityRecombinationTsv(insufficient)).toContain('status=insufficient-sites; lower_bound=unavailable');
    expect(exportCompatibilityRecombinationTsv(insufficient).split('\n').filter(line => /^\d/.test(line))).toEqual([]);
  });

  test('resolves only explicit opt-in, preserves reversal bounds and respects the complete-pair budget', () => {
    expect(resolveCompatibilityOptions({ minimumRecombination: true }, 6)).toEqual({ start: 0, end: 6, minimumRecombination: true });
    for (const options of [{ minimumRecombination: false }, { minimumRecombination: undefined }, { minimumRecombination: 'true' },
      { minimumRecombination: true, start: 1 }, { minimumRecombination: true, end: 2 }, { start: 0, end: 2, minimumRecombination: null }]) {
      expect(() => resolveCompatibilityOptions(options, 6)).toThrow();
    }
    const rows = ['GAAA', 'GGAA', 'AGAA', 'AAGA', 'AAGG', 'AAAG'];
    const reversed = rows.map(row => [...row].reverse().map(base => base === 'A' ? 'T' : 'C').join(''));
    expect(analyzeAlignmentCompatibility(input(reversed), { minimumRecombination: true }).minimumRecombination!.lowerBound).toBe(2);
    const max = COMPATIBILITY_LIMITS.eligibleSites;
    const bounded = analyzeAlignmentCompatibility(input(['A'.repeat(max), 'A'.repeat(max), 'G'.repeat(max), 'G'.repeat(max)]), { minimumRecombination: true });
    expect(bounded.pairs.length).toBe(32640); expect(bounded.minimumRecombination!.lowerBound).toBe(0);
    expect(() => analyzeAlignmentCompatibility(input(['A'.repeat(max + 1), 'A'.repeat(max + 1), 'G'.repeat(max + 1), 'G'.repeat(max + 1)]), { minimumRecombination: true })).toThrow(/256 eligible/);
  });

  test('replays the source-bound v2 calculation and rejects rehashed bounds, intervals, assumptions and method substitutions', async () => {
    const experiment = await createCompatibilityExperiment(input(['AAAA', 'AGAG', 'GAGA', 'GGGG']), { minimumRecombination: true });
    expect(experiment.record.method).toEqual(COMPATIBILITY_RECOMBINATION_METHOD);
    expect(compatibilityMethod(experiment.options)).toEqual(experiment.record.method);
    expect(validateCompatibilityExperiment(experiment)).toBe(experiment);
    expect((await replayCompatibilityExperiment(serializeAnalysisRecord(experiment.record))).record).toEqual(experiment.record);
    const mutations: Array<(value: typeof experiment.record) => void> = [
      value => { (value.fields.compatibility.value as unknown as CompatibilityResult).minimumRecombination!.lowerBound = 4; },
      value => { (value.fields.compatibility.value as unknown as CompatibilityResult).minimumRecombination!.witnesses[0].rightColumn = 2; },
      value => { (value.fields.compatibility.value as unknown as CompatibilityResult).minimumRecombination!.witnesses.reverse(); },
      value => { (value.fields.compatibility.value as unknown as CompatibilityResult).minimumRecombination!.assumptions = ['Model verified']; },
      value => { (value.fields.compatibility.value as unknown as CompatibilityResult).minimumRecombination!.status = 'insufficient-sites'; },
      value => { delete value.parameters.minimumRecombination; },
      value => { value.method.version = '1'; },
      value => { value.method.version = '999'; },
    ];
    for (const mutate of mutations) {
      const edited = structuredClone(experiment.record); mutate(edited);
      const record = await createAnalysisRecord(edited);
      await expect(replayCompatibilityExperiment(serializeAnalysisRecord(record))).rejects.toThrow();
    }
    const tampered = structuredClone(experiment);
    tampered.result.minimumRecombination!.witnesses[1].leftColumn = 0;
    expect(() => validateCompatibilityExperiment(tampered)).toThrow(/minimum-recombination/);
  });
});
