import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { importLocalGenomes } from '../../../core/src/genome-import';
import { referenceGenomeFromPhage } from '../../../core/src/analysis/codon-reference';
import { validateResearchSnapshotContent } from '../db/research-storage';
import { executeResearchRequest } from './research-workflow.worker';
import { executeCodonReferenceRequest, runCodonReferenceTask, type CodonReferenceRequest,
  type CodonReferenceResponse, type CodonReferenceWorkerPort } from './codon-reference.worker';

const source = { name: 'reference.gb', text: 'LOCUS       PAIRS 15 bp DNA linear\nACCESSION   PAIRS\nFEATURES             Location/Qualifiers\n'
  + '     CDS             1..15\nORIGIN\n        1 atgaaaaaaaagtaa\n//\n' };
async function request() {
  const corpus = await executeCodonReferenceRequest({ type: 'build-reference', input: source,
    options: { name: 'Observed pairs', organism: 'Synthetic fixture', citation: 'Hand-counted adjacencies', version: '1', geneticCode: 1 } });
  const genome = (await importLocalGenomes(source)).genomes[0];
  return { type: 'analyze-pairs' as const, genome: referenceGenomeFromPhage(genome.phage), sequence: genome.sequence,
    referenceText: serializeAnalysisRecord(corpus.record), options: {} };
}
function port() {
  let stopped = 0;
  const worker: CodonReferenceWorkerPort = { onmessage: null, onerror: null, onmessageerror: null,
    postMessage: (_request: CodonReferenceRequest) => {}, terminate: () => { stopped++; } };
  return { worker, stopped: () => stopped, send: (data: CodonReferenceResponse) => worker.onmessage?.({ data } as MessageEvent<CodonReferenceResponse>) };
}

describe('source-backed codon-pair browser transport', () => {
  it('uses the same full-source evidence for scoring, local snapshots, automatic reopening and workflow replay', async () => {
    const query = await request(), experiment = await executeCodonReferenceRequest(query);
    assert.equal(experiment.analysis.summary.scoredPairs, 3);
    assert.equal(experiment.analysis.referenceCoverage.sensePairs, 3);
    const expected = (Math.log(3 / 2) + Math.log(9 / 8) + Math.log(9 / 4)) / 3;
    assert(Math.abs(experiment.analysis.summary.cpb! - expected) < 1e-12);
    const content = serializeAnalysisRecord(experiment.record);
    assert(validateResearchSnapshotContent('codon-reference', content) > 0);
    assert.deepEqual(await executeCodonReferenceRequest({ type: 'verify-analysis', content }), experiment);
    assert.deepEqual(await executeCodonReferenceRequest({ type: 'verify-pairs', content }), experiment);
    const replay = await executeResearchRequest({ type: 'experiment-replay', content, format: 'tsv' });
    assert.equal(replay.type, 'experiment-replayed');
    if (replay.type !== 'experiment-replayed') throw new Error('Missing replay output');
    assert.equal(replay.record.resultId, experiment.record.resultId);
    assert.deepEqual(replay.formats, ['json', 'tsv']); assert(replay.exportText!.includes('Reference codon pairs'));
  });

  it('distinguishes pair and CAI result types and rejects count-only pair input', async () => {
    const query = await request();
    const cai = await executeCodonReferenceRequest({ ...query, type: 'analyze' });
    const wrong = port(), task = runCodonReferenceTask(() => wrong.worker, query, new AbortController().signal);
    wrong.send({ type: 'result', experiment: cai });
    await assert.rejects(task, /Invalid reference-analysis/); assert.equal(wrong.stopped(), 1);
    const malformed = port(), invalid = runCodonReferenceTask(() => malformed.worker, query, new AbortController().signal);
    malformed.send({ type: 'result', experiment: { record: { format: 'phage-explorer-analysis' }, analysis: { genes: [] } } } as unknown as CodonReferenceResponse);
    await assert.rejects(invalid, /Invalid reference-analysis/); assert.equal(malformed.stopped(), 1);
    const corpus = await executeCodonReferenceRequest({ type: 'verify-reference', content: query.referenceText });
    assert.deepEqual(await executeCodonReferenceRequest({ type: 'verify-reference', content: '\uFEFF' + query.referenceText }), corpus);
    await assert.rejects(executeCodonReferenceRequest({ ...query, referenceText: JSON.stringify(corpus.reference) }), /full source-backed|Count-only/);
    assert.deepEqual(await executeCodonReferenceRequest({ type: 'verify-analysis', content: serializeAnalysisRecord(cai.record) }), cai);
  });

  it('cancels owned work and ignores a late pair result without affecting a subsequent run', async () => {
    const query = await request(), first = port(), second = port(), controller = new AbortController();
    const pending = runCodonReferenceTask(() => first.worker, query, controller.signal), late = first.worker.onmessage!;
    controller.abort(); await assert.rejects(pending, { name: 'AbortError' });
    const next = runCodonReferenceTask(() => second.worker, query, new AbortController().signal);
    const experiment = await executeCodonReferenceRequest(query);
    late({ data: { type: 'result', experiment } } as MessageEvent<CodonReferenceResponse>);
    assert.equal(first.stopped(), 1); assert.equal(second.stopped(), 0);
    second.send({ type: 'result', experiment }); assert.deepEqual(await next, experiment); assert.equal(second.stopped(), 1);
  });

  it('executes the actual module worker for source-backed scores and complete replay', async () => {
    const makeWorker = () => new Worker(new URL('./codon-reference.worker.ts', import.meta.url), { type: 'module' });
    const experiment = await runCodonReferenceTask(makeWorker, await request(), AbortSignal.timeout(15000));
    assert.equal(experiment.record.method.id, 'reference-codon-pair-adaptation');
    assert.equal(experiment.analysis.summary.scoredGenes, 1);
    const replay = await runCodonReferenceTask(makeWorker,
      { type: 'verify-analysis', content: serializeAnalysisRecord(experiment.record) }, AbortSignal.timeout(15000));
    assert.deepEqual(replay, experiment);
  }, 40000);
});
