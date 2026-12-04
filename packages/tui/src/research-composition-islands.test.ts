import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord,
} from '../../core/src/analysis-result';
import { replayAnalysisRecord } from '../../core/src/analysis-replay';
import { parseCommandTape, serializeCommandPlan } from '../../core/src/command-session';
import type { MosaicSequenceInput } from '../../core/src/analysis/recombination-radar';
import { parseWorkflowResults, workflowResultIndex } from '../../core/src/workflow-results';
import {
  COMPOSITION_ISLAND_METHOD, createCompositionIslandExperiment, resolveHGTOptions,
  serializeCompositionIslandInput, type CompositionIslandInput,
} from '../../comparison/src/hgt-tracer';
import type { HGTAnalysis } from '../../comparison/src/types';
import { ActionIds } from '../../web/src/keyboard/actionRegistry';
import {
  terminalHGTRequestSha256, type TerminalResearchRequest, type TerminalResearchResult,
} from './research-replay.worker';
import { runTerminalResearchWorker, type TerminalWorker } from '../../../scripts/research-workflow';

const source = (id: string, sequence: string): MosaicSequenceInput => ({
  id, label: id, accession: id.toUpperCase() + '.1', sequence, source: 'demo',
  sourceDescription: 'Literal synthetic sequence, not measured biological evidence.',
  sourceReference: 'urn:phage-explorer:composition-control', sourceLicense: 'CC0-1.0',
  sourceStart: 0, sourceLength: sequence.length,
});
function fixture(): CompositionIslandInput {
  return {
    format: 'phage-explorer-composition-islands', version: 1,
    dataset: {
      format: 'phage-explorer-mosaic-dataset', version: 1, name: 'Independent native composition control',
      query: source('query', 'AAAAAAAAGGGGAAAAAAAA'),
      references: [
        { ...source('matching', 'CcCc'), sourceStart: 5, sourceLength: 12,
          sourceDescription: 'Synthetic "reverse strand" reference slice.' },
        source('unrelated', 'AAAA'),
      ],
      excludedReferences: [{ id: 'missing', label: 'Missing reference', accession: null,
        reason: 'No source bases were supplied; this is not a biological nonmatch.' }],
    },
    genes: [
      { id: 1, name: 'joined-overlap', locusTag: 'joined-1', startPos: 8, endPos: 12,
        strand: '+', product: 'integrase annotation text control', type: 'misc_feature',
        qualifiers: { _segments: [{ start: 8, end: 9, strand: '+' }, { start: 11, end: 12, strand: '+' }] } },
      { id: 2, name: 'gap-only', locusTag: 'gap-2', startPos: 5, endPos: 15,
        strand: '+', product: null, type: 'misc_feature',
        qualifiers: { _segments: [{ start: 5, end: 7, strand: '+' }, { start: 13, end: 15, strand: '+' }] } },
    ],
  };
}
const options = resolveHGTOptions({ window: 4, step: 4, zThreshold: 1.5, minValidRatio: 1,
  k: 2, minSimilarity: .5, topN: 1 });
type CompositionRequest = Extract<TerminalResearchRequest, { type: 'analyze-hgt' }>;
const request = (): CompositionRequest => ({ type: 'analyze-hgt',
  content: '\uFEFF' + serializeCompositionIslandInput(fixture()).replaceAll('\n', '\r\n') + '\r\n', options });
const signal = () => new AbortController().signal;
const run = (job: TerminalResearchRequest) => runTerminalResearchWorker(job, signal());

/** Only transport failures are injected; numerical/replay cases use real workers. */
class ReplyWorker extends EventEmitter {
  terminations = 0;
  constructor(private readonly reply: TerminalResearchResult) { super(); }
  postMessage() { queueMicrotask(() => this.emit('message', this.reply)); }
  terminate() { this.terminations++; return Promise.resolve(0); }
}
async function resign(record: AnalysisRecord): Promise<string> {
  return serializeAnalysisRecord(await createAnalysisRecord({ method: record.method,
    parameters: record.parameters, seed: record.seed, references: record.references, fields: record.fields,
    inputs: record.inputs.map(({ sha256: _hash, ...input }) => input) }));
}

describe('native composition-island experiments', () => {
  it('computes literal GC/reference evidence in a real worker and replays complete JSON and TSV', async () => {
    const submitted = request(), reply = await run(submitted);
    assert(reply.type === 'hgt-analyzed');
    assert.equal(reply.inputFileSha256, createHash('sha256').update(submitted.content).digest('hex'));
    assert.equal(reply.requestSha256, terminalHGTRequestSha256(submitted));
    const record = await parseAnalysisRecord(reply.recordJson), result = record.fields.analysis.value as unknown as HGTAnalysis;
    assert.deepEqual(record.method, COMPOSITION_ISLAND_METHOD);
    assert.deepEqual(record.inputs[0].data, fixture());
    assert.deepEqual(record.parameters, options);
    assert.equal(record.fields.analysis.kind, 'demo');
    // Five disjoint windows have GC percentages [0,0,100,0,0]: mean=20, population SD=40.
    assert.equal(result.genomeGC, 20); assert.equal(result.genomeGCBases, 4); assert.equal(result.resolvedBases, 20);
    assert.equal(result.diagnostics.meanWindowGC, 20); assert.equal(result.diagnostics.windowGCStandardDeviation, 40);
    assert.deepEqual(result.windows.map(window => [window.start, window.end, window.zScore, window.aboveThreshold]),
      [[0, 4, -.5, false], [4, 8, -.5, false], [8, 12, 2, true], [12, 16, -.5, false], [16, 20, -.5, false]]);
    assert.equal(result.islands.length, 1);
    const region = result.islands[0];
    assert.deepEqual([region.start, region.end, region.gcBases, region.resolvedBases, region.gcDelta], [8, 12, 4, 4, 80]);
    assert.deepEqual(region.supportingWindows, [2]);
    // GGGG and reverse-strand CcCc each contain one distinct canonical 2-mer, CC.
    assert.equal(region.validKmerCount, 3); assert.equal(region.distinctKmers, 1);
    assert.equal(region.referenceStatus, 'matched'); assert.equal(region.closestReference, 'matching');
    assert.deepEqual(region.referenceMatches, [
      { label: 'matching', sharedKmers: 1, queryDistinctKmers: 1, referenceDistinctKmers: 1,
        jaccard: 1, queryContainment: 1, referenceContainment: 1 },
      { label: 'unrelated', sharedKmers: 0, queryDistinctKmers: 1, referenceDistinctKmers: 1,
        jaccard: 0, queryContainment: 0, referenceContainment: 0 },
    ]);
    assert.deepEqual(region.features.map(feature => [feature.geneId, feature.segments]),
      [[1, [{ start: 8, end: 9 }, { start: 11, end: 12 }]]]);
    assert.deepEqual(region.annotationHints, ['integrase annotation text control']);

    const shared = await replayAnalysisRecord(reply.recordJson, 'json');
    assert.deepEqual(shared.record, record); assert.deepEqual(shared.formats, ['json', 'tsv']);
    const restored = await run({ type: 'replay-experiment', content: reply.recordJson, outputFormat: 'json' });
    assert(restored.type === 'experiment-replayed'); assert.equal(restored.report.verified, true);
    assert.equal(restored.report.resultId, record.resultId);
    assert.deepEqual(await parseAnalysisRecord(restored.exportText!), record);
    const exported = await run({ type: 'replay-experiment', content: reply.recordJson, outputFormat: 'tsv' });
    assert(exported.type === 'experiment-replayed'); assert.equal(exported.report.resultId, record.resultId);
    const table = exported.exportText!;
    assert(table.includes('\n4\t20\t20\t5\t5\t20\t40\t2\t2\t2\n'));
    assert(table.includes('\n0\t8\t12\t4\t4\t100\t80\t2\t[2]\t3\t1\tmatched\tmatching\t[]\n'));
    assert(table.includes('\n0\tmatching\t1\t1\t1\t1\t1\t1\n'));
    assert(table.includes('\n0\tunrelated\t0\t1\t1\t0\t0\t0\n'));
    assert(table.includes('matching\tmatching\tMATCHING.1\tdemo\t5\t9\t12\t8'));
    assert(table.includes('"Synthetic ""reverse strand"" reference slice."'));
    assert(table.includes('urn:phage-explorer:composition-control\tCC0-1.0'));
    assert(table.includes('Missing reference')); assert(table.includes('integrase annotation text control'));
    assert(table.includes(record.inputs[0].sha256));
  });

  it('rejects validly hashed replies for another source, settings, or malformed result shape', async () => {
    const submitted = request(), baseline = await createCompositionIslandExperiment(fixture(), options);
    const changed = fixture(); changed.dataset.references[0].sequence = 'AAAA';
    const foreign = await createCompositionIslandExperiment(changed, options);
    const differentlyConfigured = await createCompositionIslandExperiment(fixture(), { ...options, zThreshold: 3 });
    const malformed = structuredClone(baseline.record);
    (malformed.fields.analysis.value as Record<string, unknown>).diagnostics = {};
    const replies = [
      { recordJson: serializeAnalysisRecord(foreign.record), error: /differs from the captured/ },
      { recordJson: serializeAnalysisRecord(differentlyConfigured.record), error: /differs from the captured/ },
      { recordJson: await resign(malformed), error: /malformed numerical evidence/ },
    ];
    for (const invalid of replies) {
      await parseAnalysisRecord(invalid.recordJson); // Each envelope is internally hash-valid.
      const worker = new ReplyWorker({ type: 'hgt-analyzed', recordJson: invalid.recordJson,
        inputFileSha256: createHash('sha256').update(submitted.content).digest('hex'),
        requestSha256: terminalHGTRequestSha256(submitted) });
      await assert.rejects(runTerminalResearchWorker(submitted, signal(), undefined,
        () => worker as unknown as TerminalWorker), invalid.error);
      assert.equal(worker.terminations, 1);
    }
  });

  it('recomputes saved evidence rather than accepting correctly rehashed numerical claims', async () => {
    const experiment = await createCompositionIslandExperiment(fixture(), options), forged = structuredClone(experiment.record);
    (forged.fields.analysis.value as unknown as HGTAnalysis).islands[0].referenceMatches[0].jaccard = .5;
    const content = await resign(forged);
    await parseAnalysisRecord(content);
    await assert.rejects(replayAnalysisRecord(content, 'json'), /differs/);
    await assert.rejects(run({ type: 'replay-experiment', content, outputFormat: 'tsv' }), /differs/);
  });

  it('carries exact original experiment text through a genome-free captured plan and repeated archive replay', async () => {
    const experiment = await createCompositionIslandExperiment(fixture(), options);
    const original = '\uFEFF\r\n' + JSON.stringify(experiment.record, null, 1).replaceAll('\n', '\r\n') + '\r\n';
    const plan = serializeCommandPlan({ format: 'phage-explorer-command-plan', version: 1,
      name: 'Captured complete composition evidence', context: { bundle: null },
      commands: [{ actionId: ActionIds.ResearchReplayExperiment, parameters: { recordJson: original } }] });
    const recorded = await run({ type: 'record', content: plan, captureResults: true });
    assert(recorded.type === 'recorded');
    const tape = parseCommandTape(recorded.tapeJson);
    assert.deepEqual(tape.context, { bundle: null });
    assert.deepEqual(tape.commands.map(command => command.parameters), [{ recordJson: original }]);
    assert.deepEqual((await parseWorkflowResults(recorded.allResultsJson!)).records, [experiment.record]);
    const replayed = await run({ type: 'replay', content: recorded.tapeJson, repetitions: 2,
      exportAnalysis: false, captureResults: true });
    assert(replayed.type === 'replayed');
    assert.equal(replayed.report.completed, 2); assert.equal(replayed.report.finalView, null);
    assert.equal(replayed.report.lastAnalysisExecution, 2);
    const archive = await parseWorkflowResults(replayed.allResultsJson!);
    assert.equal(archive.tapeJson, recorded.tapeJson); assert.equal(archive.repetitions, 2);
    assert.deepEqual(archive.records, [experiment.record]);
    assert.deepEqual(workflowResultIndex(archive.tapeJson, 2).map(row => row.analysis!.resultId),
      [experiment.record.resultId, experiment.record.resultId]);
    assert.deepEqual(archive.records[0].inputs[0].data, fixture());
    const checked = await run({ type: 'replay-results', content: replayed.allResultsJson! });
    assert(checked.type === 'results-replayed'); assert.equal(checked.archiveJson, replayed.allResultsJson);
  });
});
