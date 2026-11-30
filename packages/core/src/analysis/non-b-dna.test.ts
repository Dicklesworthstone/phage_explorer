import { describe, expect, it } from 'bun:test';
import { analyzeNonBDNA, analyzeNonBDNASequence, detectG4, detectZDNA, resolveNonBDNAOptions,
  validateNonBDNARequest, executeNonBDNARequest, parseNonBDNARecord, replayNonBDNARecord,
  exportNonBDNATsv, NON_B_DNA_LIMITS, type NonBStructure, type NonBDNARequest } from './non-b-dna';
import { createAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';

describe('Non-B DNA detection', () => {
  it('detectG4 > returns empty for sequences shorter than window size', () => {
    expect(detectG4('GGGGGG', 25, 1.5)).toEqual([]);
  });

  it('detectG4 > detects strong G-run region on + strand', () => {
    const seq = 'G'.repeat(30);
    const hits = detectG4(seq, 25, 1.5);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      type: 'G4',
      start: 0,
      end: 29,
      strand: '+',
      sequence: seq,
    });
    expect(hits[0]!.score).toBeGreaterThanOrEqual(1.5);
  });

  it('detectG4 > detects strong C-run region as - strand (G-rich on complement)', () => {
    const seq = 'C'.repeat(30);
    const hits = detectG4(seq, 25, 1.5);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      type: 'G4',
      start: 0,
      end: 29,
      strand: '-',
      sequence: seq,
    });
  });

  it('detectZDNA > detects alternating CG/GC high-propensity region', () => {
    const seq = 'CGCGCGCGCGCG'; // length 12, default windowSize 12 should produce a single window
    const hits = detectZDNA(seq, 12, 0.5);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      type: 'Z-DNA',
      start: 0,
      end: seq.length - 1,
      strand: 'both',
      sequence: seq,
    });
    // Six CG pairs and five GC pairs: (6 * 1 + 5 * 0.4) / 11.
    expect(hits[0]!.score).toBeCloseTo(8 / 11, 7);
  });

  it('analyzeNonBDNA > combines and sorts by start position', () => {
    const seq = `${'G'.repeat(30)}${'A'.repeat(10)}CGCGCGCGCGCG`;
    const hits = analyzeNonBDNA(seq);
    expect(hits.length).toBeGreaterThanOrEqual(2);
    expect(hits[0]!.start).toBeLessThanOrEqual(hits[1]!.start);
  });

  it('detectZDNA > scores only pairs inside each reported window', () => {
    // CG is exactly 1.0. Neither an adjoining GC=0.4 nor GA=-0.5
    // belongs to its two-base interval; a terminal CG is equally valid.
    for (const [sequence, start] of [['CG', 0], ['CGC', 0], ['CGA', 0], ['ACG', 1]] as const) {
      expect(detectZDNA(sequence, 2, 0.8)).toEqual([
        { type: 'Z-DNA', start, end: start + 1, strand: 'both', score: 1, sequence: 'CG' },
      ]);
    }
  });

  it('detectZDNA > retains separated qualifying windows and exact inclusive boundaries', () => {
    // The three internal pairs are CG=1, GC=0.4, CG=1.
    expect(detectZDNA('CGCG', 2, 0.8)).toEqual([
      { type: 'Z-DNA', start: 0, end: 1, strand: 'both', score: 1, sequence: 'CG' },
      { type: 'Z-DNA', start: 2, end: 3, strand: 'both', score: 1, sequence: 'CG' },
    ]);
  });

  it('detectZDNA > cannot assign dinucleotide evidence to one base', () => {
    for (const window of [0, 1, 1.5, NaN, Infinity]) {
      expect(detectZDNA('CG', window, 0.5)).toEqual([]);
    }
    expect(detectZDNA('', 2, 0.5)).toEqual([]);
    expect(detectZDNA('C', 2, 0.5)).toEqual([]);
  });


  it('detectZDNA > merges consecutive windows without consuming a failing neighbor', () => {
    // CGC and GCG each average (1 + 0.4) / 2; TTC, TCG and CGA do not qualify.
    // Exercise both closing at a failing window and closing at the sequence end.
    for (const [sequence, start] of [['CGCGAA', 0], ['TTCGCGAA', 2], ['TTCGCG', 2]] as const) {
      const hits = detectZDNA(sequence, 3, 0.7);
      expect(hits).toHaveLength(1);
      expect(hits[0]).toMatchObject({
        type: 'Z-DNA', start, end: start + 3, strand: 'both', sequence: 'CGCG',
      });
      expect(hits[0]!.score).toBeCloseTo(0.7, 7);
    }
  });

});


describe('Shared non-B DNA motif methods', () => {
  it('keeps opposite-sign G4 windows separate even when their intervals overlap', () => {
    expect(detectG4('GGCC', 3, 0.5)).toEqual([
      { type: 'G4', start: 0, end: 2, strand: '+', score: 2 / 3, sequence: 'GGC' },
      { type: 'G4', start: 1, end: 3, strand: '-', score: 2 / 3, sequence: 'GCC' },
    ]);
  });

  it('excludes ambiguous windows without shifting neighboring coordinates', () => {
    expect(detectG4('GGNGG', 3, 1)).toEqual([]);
    expect(detectG4('ggNgg', 2, 1)).toEqual([
      { type: 'G4', start: 0, end: 1, strand: '+', score: 2, sequence: 'GG' },
      { type: 'G4', start: 3, end: 4, strand: '+', score: 2, sequence: 'GG' },
    ]);
    expect(detectZDNA('CGN', 3, 0.4)).toEqual([]);
    expect(detectZDNA('CGNCG', 2, 0.8).map(hit => [hit.start, hit.end])).toEqual([[0, 1], [3, 4]]);
    const result = analyzeNonBDNASequence('acgNcg', { g4Window: 3, zdnaWindow: 2 });
    expect(result.resolvedBases).toBe(5);
    expect(result.windows).toEqual({ g4: { total: 4, valid: 1 }, zdna: { total: 5, valid: 3 } });
    expect(result.coordinateSystem).toBe('zero-based-inclusive');
  });

  it('finds exact terminal inverted repeats and reports their literal arm/loop evidence', () => {
    expect(analyzeNonBDNA('GCGCGC', {
      cruciformMinStem: 3, cruciformMaxStem: 3, cruciformMaxLoop: 0, cruciformMaxMismatches: 0, cruciformThreshold: 0,
    })).toEqual([
      { type: 'Cruciform', start: 0, end: 5, strand: 'both', score: 42,
        sequence: 'GCGCGC', stemLength: 3, loopLength: 0, mismatches: 0 },
    ]);
    const looped = analyzeNonBDNA('GCGAAACGC', {
      cruciformMinStem: 3, cruciformMaxStem: 3, cruciformMaxLoop: 3, cruciformMaxMismatches: 0, cruciformThreshold: 0,
    });
    expect(looped.find(hit => hit.start === 0 && hit.end === 8)).toMatchObject({
      type: 'Cruciform', score: 36, stemLength: 3, loopLength: 3, mismatches: 0,
    });
    expect(analyzeNonBDNA('GCGNAACGC', {
      cruciformMinStem: 3, cruciformMaxStem: 3, cruciformMaxLoop: 3, cruciformMaxMismatches: 0, cruciformThreshold: 0,
    }).some(hit => hit.start === 0 && hit.end === 8)).toBe(false);
  });

  it('uses GC from both arms for mismatched candidates and retains the strongest nested stem', () => {
    const options = { cruciformMinStem: 3, cruciformMaxStem: 3, cruciformMaxLoop: 0,
      cruciformMaxMismatches: 1, cruciformThreshold: 0 };
    for (const sequence of ['GCGAGC', 'GCTCGC']) {
      const hit = analyzeNonBDNA(sequence, options).find(hit => hit.type === 'Cruciform');
      expect(hit).toMatchObject({ start: 0, end: 5, stemLength: 3, mismatches: 1 });
      expect(hit!.score).toBeCloseTo(33, 10);
    }
    expect(analyzeNonBDNA('AGCGCT', {
      cruciformMinStem: 2, cruciformMaxStem: 3, cruciformMaxLoop: 0, cruciformMaxMismatches: 0, cruciformThreshold: 0,
    })).toEqual([
      { type: 'Cruciform', start: 1, end: 4, strand: 'both', score: 38,
        sequence: 'GCGC', stemLength: 2, loopLength: 0, mismatches: 0 },
    ]);
  });

  it('agrees with independent interval enumeration for every short ambiguous sequence', () => {
    // The oracle enumerates start/stem/loop intervals and directly compares complete arms.
    // It does not use center expansion, rolling state, or the implementation's candidate helpers.
    const bases = 'ACGTN', complement: Record<string, string> = { A: 'T', C: 'G', G: 'C', T: 'A' };
    let checked = 0;
    for (let length = 0; length <= 6; length++) for (let encoded = 0; encoded < 5 ** length; encoded++) {
      let value = encoded, sequence = '';
      for (let i = 0; i < length; i++) { sequence += bases[value % 5]; value = Math.floor(value / 5); }
      for (const allowedMismatches of [0, 1]) {
        const expected = new Map<string, NonBStructure>();
        for (let start = 0; start < length; start++) for (let stem = 2; stem <= 3; stem++) for (let loop = 0; loop <= 2; loop++) {
          const end = start + 2 * stem + loop - 1;
          if (end >= length) continue;
          const interval = sequence.slice(start, end + 1);
          if (/[^ACGT]/.test(interval)) continue;
          const left = interval.slice(0, stem), right = interval.slice(stem + loop).split('').reverse().join('');
          let mismatches = 0;
          for (let j = 0; j < stem; j++) if (complement[left[j]] !== right[j]) mismatches++;
          if (mismatches > allowedMismatches) continue;
          const arms = left + right, gc = [...arms].filter(base => base === 'G' || base === 'C').length;
          const score = Math.min(100, 4 * (stem - mismatches) + 30 * gc / (2 * stem) - 2 * loop);
          if (score < 0) continue;
          const key = (start + stem - 1) + ':' + loop, previous = expected.get(key);
          if (!previous || score > previous.score || score === previous.score && stem > previous.stemLength!) {
            expected.set(key, { type: 'Cruciform', start, end, strand: 'both', score,
              sequence: interval, stemLength: stem, loopLength: loop, mismatches });
          }
        }
        const actual = analyzeNonBDNA(sequence, { cruciformMinStem: 2, cruciformMaxStem: 3,
          cruciformMaxLoop: 2, cruciformMaxMismatches: allowedMismatches, cruciformThreshold: 0 });
        const oracle = [...expected.values()].sort((a, b) => a.start - b.start || a.end - b.end);
        expect(actual.map(({ score: _score, ...rest }) => rest)).toEqual(oracle.map(({ score: _score, ...rest }) => rest));
        for (let i = 0; i < actual.length; i++) expect(actual[i].score).toBeCloseTo(oracle[i].score, 10);
        checked++;
      }
    }
    expect(checked).toBe(39062);
  });

  it('maps all three families consistently under reverse complement without changing score or ambiguity semantics', () => {
    const sequence = 'GGGGCGCATATGCGCNGCGAGCTTTTCCCCCGCGCGATAT';
    const complement: Record<string, string> = { A: 'T', C: 'G', G: 'C', T: 'A', N: 'N' };
    const reverse = [...sequence].reverse().map(base => complement[base]).join('');
    const options = { g4Window: 3, g4Threshold: 0.5, zdnaWindow: 3, zdnaThreshold: 0.45,
      cruciformMinStem: 2, cruciformMaxStem: 5, cruciformMaxLoop: 3, cruciformMaxMismatches: 1, cruciformThreshold: 10 };
    const forward = analyzeNonBDNA(sequence, options), backward = analyzeNonBDNA(reverse, options);
    const expected = forward.map<NonBStructure>(hit => ({ ...hit, start: sequence.length - 1 - hit.end, end: sequence.length - 1 - hit.start,
      strand: hit.strand === '+' ? '-' : hit.strand === '-' ? '+' : 'both',
      sequence: [...hit.sequence].reverse().map(base => complement[base]).join('') }));
    const order = (hit: { type: string; strand: string; start: number; end: number }) => [hit.type, hit.strand, hit.start, hit.end].join(':');
    expected.sort((a, b) => order(a).localeCompare(order(b)));
    backward.sort((a, b) => order(a).localeCompare(order(b)));
    expect(backward).toEqual(expected);
    expect(new Set(forward.map(hit => hit.type)).size).toBe(3);
  });

  it('rejects malformed settings, overlong input, and excessive candidate sets without partial evidence', () => {
    for (const options of [{ g4Threshold: 0 }, { zdnaWindow: 1 }, { cruciformMaxStem: 33 },
      { cruciformMaxLoop: 21 }, { cruciformMinStem: 2, cruciformMaxMismatches: 2 }, { invented: true }]) {
      expect(() => resolveNonBDNAOptions(options)).toThrow();
    }
    expect(() => analyzeNonBDNA('A'.repeat(NON_B_DNA_LIMITS.sequenceBases + 1))).toThrow('No sequence was truncated');
    expect(() => analyzeNonBDNA('AC GT')).toThrow();
    expect(() => analyzeNonBDNA('GC'.repeat(10_002), { cruciformMinStem: 2, cruciformMaxStem: 2,
      cruciformMaxLoop: 0, cruciformMaxMismatches: 0, cruciformThreshold: 0 })).toThrow('candidate limit');
  });
});

const request = (sequence = 'G'.repeat(30)): NonBDNARequest => ({
  sequence, source: { name: 'Private genome', accession: null, source: 'local' }, options: resolveNonBDNAOptions(),
});
async function rehash(record: AnalysisRecord): Promise<AnalysisRecord> {
  const { format: _format, version: _version, cacheKey: _cacheKey, resultId: _resultId, inputs, ...options } = record;
  return createAnalysisRecord({ ...options, inputs: inputs.map(({ sha256: _sha256, ...input }) => input) });
}

describe('Portable non-B DNA experiments', () => {
  it('snapshots source/parameters, round-trips exact evidence, and exports explicit inclusive coordinates', async () => {
    const input = request(), pending = executeNonBDNARequest(input);
    input.source.name = 'A different genome'; input.sequence = 'T'.repeat(30); input.options.g4Window = 2;
    const result = await pending;
    expect(result.request.source.name).toBe('Private genome');
    expect(result.request.options.g4Window).toBe(25);
    expect(result.request.sequence).toBe('G'.repeat(30));
    expect(result.record.fields.analysis.kind).toBe('sequence-score');
    const text = serializeAnalysisRecord(result.record);
    expect((await parseNonBDNARecord(text)).request).toEqual(result.request);
    expect(await replayNonBDNARecord(text)).toEqual(result);
    const tsv = exportNonBDNATsv(result.record);
    expect(tsv).toContain('start_0based_inclusive\tend_0based_inclusive');
    expect(tsv).toContain('G4\t0\t29\t+\t4\t');
    expect(tsv).toContain(result.record.resultId);
  });

  it('escapes source spreadsheet formulas while preserving interoperable strand enums', async () => {
    const input = request('C'.repeat(30));
    input.source.name = '=GENOME\tname';
    const result = await executeNonBDNARequest(input), rows = exportNonBDNATsv(result.record).trimEnd().split('\n');
    const cells = rows[1].split('\t');
    expect(cells[0]).toBe("'=GENOME name");
    expect(cells[5]).toBe('-');
  });

  it('distinguishes integrity from recomputation and rejects forged but correctly rehashed scores', async () => {
    const result = await executeNonBDNARequest(request());
    const forged = JSON.parse(serializeAnalysisRecord(result.record)) as AnalysisRecord;
    (forged.fields.analysis.value as unknown as { structures: NonBStructure[] }).structures[0].score = 3.75;
    const content = serializeAnalysisRecord(await rehash(forged));
    expect((await parseNonBDNARecord(content)).request).toEqual(result.request);
    await expect(replayNonBDNARecord(content)).rejects.toThrow('differs from fresh computation');
  });

  it('rejects relabeled sources, incomplete options, invalid coordinates and modified evidence semantics', async () => {
    const original = (await executeNonBDNARequest(request())).record;
    for (const mutate of [
      (record: AnalysisRecord) => { record.inputs[0].description = 'Unrelated source'; },
      (record: AnalysisRecord) => { delete record.parameters.g4Window; },
      (record: AnalysisRecord) => { (record.fields.analysis.value as unknown as { structures: NonBStructure[] }).structures[0].end = 30; },
      (record: AnalysisRecord) => { record.fields.analysis.limitations = ['No limitations']; },
    ]) {
      const forged = JSON.parse(serializeAnalysisRecord(original)) as AnalysisRecord;
      mutate(forged);
      await expect(parseNonBDNARecord(serializeAnalysisRecord(await rehash(forged)))).rejects.toThrow();
    }
  });

  it('preserves source identity and rejects cancellation before producing evidence', async () => {
    const input = request('acgNcg');
    const normalized = validateNonBDNARequest(input);
    expect(normalized.sequence).toBe('ACGNCG');
    expect(input.sequence).toBe('acgNcg');
    expect(() => validateNonBDNARequest({ ...input, sequence: '' })).toThrow('nonempty');
    const controller = new AbortController(); controller.abort();
    await expect(executeNonBDNARequest(input, controller.signal)).rejects.toThrow('cancelled');
    await expect(replayNonBDNARecord('{}', controller.signal)).rejects.toThrow('cancelled');
  });
});
