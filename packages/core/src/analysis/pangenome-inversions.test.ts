import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { analysisJson, createAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';
import { buildAlignmentPangenome, createAlignmentPangenomeRecord, parsePangenomeInput, type AlignmentGraphOptions } from './alignment-pangenome';
import { analyzeAlignedInversions, createPangenomeInversionExperiment, exportPangenomeInversionsTsv,
  PANGENOME_INVERSION_LIMITS, replayPangenomeInversionExperiment, resolvePangenomeInversionOptions,
  type PangenomeInversionCandidate, type PangenomeInversionOptions } from './pangenome-inversions';

const settings = { minimumLength: 4, flankLength: 2, minimumChangedBases: 2 };
const reference = '--GGGAAGCAAA', query = 'CCGGGGCTTAAA';
const rc = (sequence: string): string => Array.from(sequence).reverse().map(character => ({ A: 'T', C: 'G', G: 'C', T: 'A' })[character]).join('');
const input = (ref = reference, alt = query) => parsePangenomeInput(`>ref\n${ref}\n>query\n${alt}`, 'Private supplied alignment');
function geometry(candidate: PangenomeInversionCandidate): Omit<PangenomeInversionCandidate, 'id' | 'sequenceId'> {
  const { id: _id, sequenceId: _sequenceId, ...positions } = candidate; return positions;
}

/** Exhaustive interval oracle: enumerate every substring, reverse-complement
 * it literally, test its flanks, and retain the longest supported core at each
 * center. This has no radius reuse, paired alphabet, prefix counters or jumps.
 */
function bruteForce(ref: string, alt: string, options: PangenomeInversionOptions) {
  const candidates = new Map<number, Omit<PangenomeInversionCandidate, 'id' | 'sequenceId'>>();
  for (let tractStart = 0; tractStart < ref.length; tractStart++) {
    for (let tractEnd = tractStart + 1; tractEnd <= ref.length; tractEnd++) {
      const a = ref.slice(tractStart, tractEnd), b = alt.slice(tractStart, tractEnd);
      if (/[^ACGT]/.test(a + b) || rc(a) !== b) continue;
      let start = tractStart, end = tractEnd;
      while (start < end && ref[start] === alt[start] && ref[end - 1] === alt[end - 1]) { start++; end--; }
      const changes = Array.from(ref.slice(start, end)).filter((base, i) => base !== alt[start + i]).length;
      const flank = options.flankLength;
      if (end - start < options.minimumLength || changes < options.minimumChangedBases || start < flank || end + flank > ref.length) continue;
      const leftRightRef = ref.slice(start - flank, start) + ref.slice(end, end + flank);
      const leftRightQuery = alt.slice(start - flank, start) + alt.slice(end, end + flank);
      if (/[^ACGT]/.test(leftRightRef + leftRightQuery) || leftRightRef !== leftRightQuery) continue;
      const previous = candidates.get(start + end);
      if (previous && (previous.length > end - start || previous.length === end - start
        && previous.maximalTractEnd - previous.maximalTractStart >= tractEnd - tractStart)) continue;
      const offset = (sequence: string, column: number) => sequence.slice(0, column).replaceAll('-', '').length;
      candidates.set(start + end, { alignmentStart: start, alignmentEnd: end, referenceStart: offset(ref, start), referenceEnd: offset(ref, end),
        queryStart: offset(alt, start), queryEnd: offset(alt, end), length: end - start, changedBases: changes,
        maximalTractStart: tractStart, maximalTractEnd: tractEnd });
    }
  }
  return [...candidates.values()].sort((a, b) => a.alignmentStart - b.alignmentStart || a.alignmentEnd - b.alignmentEnd);
}

async function parent(options: Partial<AlignmentGraphOptions> = {}, demo = false) {
  const data = input(); if (demo) data.source = 'demo';
  const graph = buildAlignmentPangenome(data, { referenceId: 'ref', terminalGaps: 'missing', ...options });
  const record = await createAlignmentPangenomeRecord(data, graph);
  return { record, content: '\ufeff' + serializeAnalysisRecord(record).replace(/\n/g, '\r\n') };
}
async function rehash(record: AnalysisRecord): Promise<string> {
  return serializeAnalysisRecord(await createAnalysisRecord({ ...record,
    inputs: record.inputs.map(({ sha256: _sha, ...source }) => source) }));
}

describe('exact inversion-compatible aligned signatures', () => {
  it('recovers a literal AAGC to GCTT inversion with independent alignment and source coordinates', () => {
    const result = analyzeAlignedInversions(input(), 'ref', settings);
    assert.equal(result.candidates.length, 1);
    const candidate = result.candidates[0];
    assert.deepEqual(geometry(candidate), { alignmentStart: 5, alignmentEnd: 9, referenceStart: 3, referenceEnd: 7,
      queryStart: 5, queryEnd: 9, length: 4, changedBases: 4, maximalTractStart: 5, maximalTractEnd: 9 });
    assert.equal(reference.slice(candidate.alignmentStart, candidate.alignmentEnd), 'AAGC');
    assert.equal(query.slice(candidate.alignmentStart, candidate.alignmentEnd), 'GCTT');
    const originalRef = reference.replaceAll('-', ''), originalQuery = query.replaceAll('-', '');
    assert.equal(rc(originalRef.slice(candidate.referenceStart, candidate.referenceEnd)),
      originalQuery.slice(candidate.queryStart, candidate.queryEnd));
    // Only the observed inverted block is reconstructed; prefix insertion is
    // separate evidence and never silently described as part of an inversion.
    assert.equal(candidate.referenceEnd - candidate.referenceStart, candidate.queryEnd - candidate.queryStart);
    assert.deepEqual(result.comparisons.map(({ baseComparisons: _work, ...coverage }) => coverage), [
      { sequenceId: 'query', sequenceLength: 12, resolvedColumns: 10, gapColumns: 2,
        ambiguousColumns: 0, changedColumns: 4, candidateCount: 1 },
    ]);
  });

  it('supports odd and even cores and reconstructs exact observed source blocks', () => {
    for (const core of ['AAGC', 'AAGCC', 'TACAGT', 'AACGATA']) {
      const ref = 'GGG' + core + 'AAA', alt = 'GGG' + rc(core) + 'AAA';
      const result = analyzeAlignedInversions(input(ref, alt), 'ref', { ...settings, minimumLength: 2 });
      assert.deepEqual(result.candidates.map(geometry), bruteForce(ref, alt, { ...settings, minimumLength: 2 }));
      assert(result.candidates.length > 0);
      for (const candidate of result.candidates) {
        const reversed = rc(ref.slice(candidate.alignmentStart, candidate.alignmentEnd));
        assert.equal(reversed, alt.slice(candidate.alignmentStart, candidate.alignmentEnd));
        assert(candidate.changedBases > 0);
      }
    }
  });

  it('retains equivalent unchanged-end extensions without calling them historical breakpoints', () => {
    const ref = 'TTGAAGCCAA', alt = 'TTGGCTTCAA';
    const result = analyzeAlignedInversions(input(ref, alt), 'ref', settings);
    assert.equal(result.candidates.length, 1);
    assert.deepEqual(geometry(result.candidates[0]), { alignmentStart: 3, alignmentEnd: 7, referenceStart: 3,
      referenceEnd: 7, queryStart: 3, queryEnd: 7, length: 4, changedBases: 4, maximalTractStart: 0, maximalTractEnd: 10 });
    assert(result.warnings.some(warning => /not identify historical breakpoints/.test(warning)));
    assert(result.warnings.some(warning => /not required to be unique/.test(warning)));
  });

  it('recovers a supported nested core when the largest same-center tract has unsupported ends', () => {
    // Independent review counterexample: the entire alignment is RC-compatible,
    // but only AAGC/GCTT has the required two unchanged bases on each side.
    const ref = 'AGGAAGCCCA', alt = 'TGGGCTTCCT';
    const result = analyzeAlignedInversions(input(ref, alt), 'ref', settings);
    assert.deepEqual(result.candidates.map(geometry), [{ alignmentStart: 3, alignmentEnd: 7,
      referenceStart: 3, referenceEnd: 7, queryStart: 3, queryEnd: 7, length: 4, changedBases: 4,
      maximalTractStart: 1, maximalTractEnd: 9 }]);
    assert.deepEqual(result.candidates.map(geometry), bruteForce(ref, alt, settings));
    const supportedOuter = analyzeAlignedInversions(input('CC' + ref + 'GG', 'CC' + alt + 'GG'), 'ref', settings);
    assert(supportedOuter.candidates.some(candidate => candidate.alignmentStart === 2 && candidate.alignmentEnd === 12));
    assert(!supportedOuter.candidates.some(candidate => candidate.alignmentStart === 5 && candidate.alignmentEnd === 9));
    assert(supportedOuter.warnings.some(warning => /shorter supported nested cores/.test(warning)));
  });

  it('requires observed unchanged flanks and changed resolved bases, not palindromes alone', () => {
    for (const [ref, alt] of [
      ['GGGAAGCAAA', 'GGGAAGCAAA'], // Identical sequence, even if it contains palindromes.
      ['AAGC', 'GCTT'], // Full reverse complement has no flanking support.
      ['GGGAAGCAAA', 'GAGGCTTAAA'], // Left flank contains another difference.
      ['GGGAAGCAAA', 'GGGGCTTATA'], // Right flank contains another difference.
      ['GGGAAGCAAA', 'GGGTTTTAAA'], // Ordinary substitution is not this RC signature.
    ]) assert.deepEqual(analyzeAlignedInversions(input(ref, alt), 'ref', settings).candidates, []);
    assert.deepEqual(analyzeAlignedInversions(input(), 'ref', { ...settings, minimumChangedBases: 5 }).candidates, []);
    assert.deepEqual(analyzeAlignedInversions(input(), 'ref', { ...settings, minimumLength: 5 }).candidates, []);
  });

  it('never bridges ambiguous or gap columns in either an arm or supporting flank', () => {
    for (const [ref, alt] of [
      ['GGGAANCAAA', 'GGGGCTTAAA'], ['GGGAAGCAAA', 'GGGGCNTAAA'],
      ['GGGA-GCAAA', 'GGGGCTTAAA'], ['GGGAAGCAAA', 'GGGGC-TAAA'],
      ['GGNAAGCAAA', 'GGNGCTTAAA'], ['GGGAAGCNAA', 'GGGGCTTNAA'],
    ]) {
      const result = analyzeAlignedInversions(input(ref, alt), 'ref', settings);
      assert.deepEqual(result.candidates, []);
      assert(result.comparisons[0].ambiguousColumns + result.comparisons[0].gapColumns > 0);
    }
  });

  it('agrees with all-interval brute force on independently generated mixed and planted alignments', () => {
    let state = 0x4a52bd17;
    const draw = () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return state >>> 0; };
    for (let trial = 0; trial < 240; trial++) {
      const length = 8 + draw() % 23;
      let ref = 'A' + Array.from({ length: length - 2 }, () => 'ACGTN-'[draw() % 6]).join('') + 'T';
      let alt = 'A' + Array.from({ length: length - 2 }, () => 'ACGTN-'[draw() % 6]).join('') + 'T';
      if (trial % 2 === 0) {
        ref = Array.from({ length }, () => 'ACGT'[draw() % 4]).join('');
        const start = 2 + draw() % (length - 5), end = start + 2 + draw() % (length - start - 3);
        alt = ref.slice(0, start) + rc(ref.slice(start, end)) + ref.slice(end);
      }
      const options = { minimumLength: 2 + draw() % 5, flankLength: 1 + draw() % 3, minimumChangedBases: 1 + draw() % 3 };
      const result = analyzeAlignedInversions(input(ref, alt), 'ref', options);
      assert.deepEqual(result.candidates.map(geometry), bruteForce(ref, alt, options), `trial ${trial}: ${ref} / ${alt}`);
      const coverage = result.comparisons[0];
      assert.equal(coverage.resolvedColumns + coverage.ambiguousColumns + coverage.gapColumns, length);
      assert(coverage.baseComparisons <= 6 * length, 'bounded paired comparisons, not a timing benchmark');
    }
  });

  it('preserves signatures when sources are renamed or reordered and inverts source-coordinate roles', () => {
    const data = input(), expected = analyzeAlignedInversions(data, 'ref', settings);
    data.sequences.reverse();
    assert.deepEqual(analyzeAlignedInversions(data, 'ref', settings), expected);
    data.sequences.forEach(row => { row.id = row.id === 'ref' ? 'renamed-reference' : 'renamed-query'; });
    assert.deepEqual(analyzeAlignedInversions(data, 'renamed-reference', settings).candidates.map(geometry), expected.candidates.map(geometry));
    const reverse = analyzeAlignedInversions(input(), 'query', settings).candidates[0];
    assert.equal(reverse.referenceStart, expected.candidates[0].queryStart);
    assert.equal(reverse.queryStart, expected.candidates[0].referenceStart);
    assert.equal(reverse.changedBases, expected.candidates[0].changedBases);
  });

  it('searches each comparison independently and retains more than one supported block', () => {
    const ref = 'GGGAAGCAAAAACCCATGCCGGG';
    const alt = ref.slice(0, 3) + rc(ref.slice(3, 7)) + ref.slice(7, 15) + rc(ref.slice(15, 19)) + ref.slice(19);
    const data = parsePangenomeInput(`>ref\n${ref}\n>changed\n${alt}\n>identical\n${ref}`);
    const result = analyzeAlignedInversions(data, 'ref', settings);
    assert.deepEqual(result.candidates.map(geometry), bruteForce(ref, alt, settings));
    assert(result.candidates.length >= 2);
    assert(result.candidates.every(candidate => candidate.sequenceId === 'changed'));
    assert.equal(result.comparisons.find(comparison => comparison.sequenceId === 'identical')!.candidateCount, 0);
  });

  it('keeps low-complexity all-complement inputs linear instead of enumerating quadratic substrings', () => {
    const length = 100000;
    const result = analyzeAlignedInversions(input('A'.repeat(length), 'T'.repeat(length)), 'ref', settings);
    assert.deepEqual(result.candidates, []); // No unchanged flanks anywhere.
    assert(result.comparisons[0].baseComparisons <= 6 * length);
    assert.equal(result.comparisons[0].changedColumns, length);
  });

  it('refuses candidate overflow, malformed parameters, missing references and unaligned sequences', () => {
    const repeats = PANGENOME_INVERSION_LIMITS.candidates + 1;
    assert.throws(() => analyzeAlignedInversions(input('GGGAAGCAAA'.repeat(repeats), 'GGGGCTTAAA'.repeat(repeats)), 'ref', settings), /5,000 candidates/);
    for (const bad of [null, { minimumLength: 1 }, { minimumLength: NaN }, { minimumLength: 2.5 },
      { flankLength: 0 }, { flankLength: 257 }, { minimumChangedBases: 0 }, { minimumChangedBases: 250001 }, { unknown: 1 }]) {
      assert.throws(() => resolvePangenomeInversionOptions(bad as never));
    }
    assert.throws(() => analyzeAlignedInversions(input(), 'absent', settings), /reference/);
    assert.throws(() => analyzeAlignedInversions(input('AAGC', 'GCTTA'), 'ref', settings), /equal-length/);
    const signal = AbortSignal.abort();
    assert.throws(() => analyzeAlignedInversions(input(), 'ref', settings, signal), { name: 'AbortError' });
  });
});

describe('source-bound pangenome inversion experiments', () => {
  it('recomputes and retains exact original parent text, options, source kind and both result identities', async () => {
    const original = await parent();
    const experiment = await createPangenomeInversionExperiment(original.content, settings);
    assert.equal(experiment.parentContent, original.content);
    assert.equal(experiment.record.inputs[0].data, original.content);
    assert.equal(experiment.parent.record.resultId, original.record.resultId);
    assert.equal(experiment.record.references[0].version, original.record.resultId);
    assert.equal(experiment.record.fields.inversions.kind, 'sequence-score');
    assert.deepEqual(experiment.record.fields.inversions.value, analysisJson(experiment.result));
    assert.deepEqual(experiment.record.parameters, settings);
    const saved = serializeAnalysisRecord(experiment.record);
    assert.deepEqual(await replayPangenomeInversionExperiment(saved), experiment);
    assert.deepEqual(await replayPangenomeInversionExperiment('\ufeff' + saved.replace(/\n/g, '\r\n')), experiment);
    const demo = await createPangenomeInversionExperiment((await parent({}, true)).content, settings);
    assert.equal(demo.record.fields.inversions.kind, 'demo');
    assert.equal(demo.record.inputs[0].source, 'demo');
  });

  it('exports every signature with exact coordinates, parent identity, thresholds and interpretation', async () => {
    const experiment = await createPangenomeInversionExperiment((await parent()).content, settings);
    const tsv = exportPangenomeInversionsTsv(experiment);
    assert.match(tsv, /inv1\tquery\t5\t9\t3\t7\t5\t9\t4\t4\t5\t9\n/);
    assert(tsv.includes(experiment.record.resultId)); assert(tsv.includes(experiment.parent.record.resultId));
    assert.match(tsv, /# flank_length\t2/); assert.match(tsv, /not proof of an inversion event/);
    assert.equal(tsv.split('\n').filter(line => line.startsWith('inv')).length, experiment.result.candidates.length);
  });

  it('refuses freshly rehashed forged output, parameters and nested parent evidence', async () => {
    const experiment = await createPangenomeInversionExperiment((await parent()).content, settings);
    const output = structuredClone(experiment.record);
    const fabricated = structuredClone(experiment.result); fabricated.candidates[0].queryStart++;
    if (output.fields.inversions.kind === 'unavailable') throw new Error('Expected signatures');
    output.fields.inversions.value = analysisJson(fabricated);
    await assert.rejects(replayPangenomeInversionExperiment(await rehash(output)), /Recomputed parent alignment or inversion evidence/);
    const missing = structuredClone(experiment.record); delete missing.parameters.flankLength;
    await assert.rejects(replayPangenomeInversionExperiment(await rehash(missing)), /every explicit search option/);
    const parentRecord = structuredClone(experiment.parent.record);
    if (parentRecord.fields.variants.kind === 'unavailable') throw new Error('Expected variant evidence');
    parentRecord.fields.variants.value = [];
    const forgedParent = await rehash(parentRecord);
    const child = structuredClone(experiment.record); child.inputs[0].data = forgedParent;
    await assert.rejects(replayPangenomeInversionExperiment(await rehash(child)), /Recomputed pangenome/);
  });

  it('does not silently reinterpret computed global, wavefront or affine alignments', async () => {
    for (const alignment of ['global', 'wavefront', 'affine'] as const) {
      const data = input(reference.replaceAll('-', ''), query);
      const graph = buildAlignmentPangenome(data, { referenceId: 'ref', alignment });
      const record = await createAlignmentPangenomeRecord(data, graph);
      await assert.rejects(createPangenomeInversionExperiment(serializeAnalysisRecord(record), settings), /provided coordinate alignment/);
    }
  });

  it('snapshots options before parent replay and observes cancellation around asynchronous work', async () => {
    const content = (await parent()).content, draft = { ...settings };
    const pending = createPangenomeInversionExperiment(content, draft); draft.flankLength = 200;
    const result = await pending; assert.equal(result.result.options.flankLength, 2);
    await assert.rejects(createPangenomeInversionExperiment(content, settings, AbortSignal.abort()), { name: 'AbortError' });
    const controller = new AbortController();
    const cancelled = createPangenomeInversionExperiment(content, settings, controller.signal); controller.abort();
    await assert.rejects(cancelled, { name: 'AbortError' });
  });
});
