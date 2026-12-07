import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { getGeneticCode } from '../../../core/src/codons';
import { importLocalGenomes } from '../../../core/src/genome-import';
import { referenceGenomeFromPhage } from '../../../core/src/analysis/codon-reference';
import { serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { validateResearchSnapshotContent } from '../db/research-storage';
import { executeResearchRequest } from './research-workflow.worker';
import { executeCodonReferenceRequest, runCodonReferenceTask, type CodonReferenceWorkerPort,
  type CodonReferenceRequest, type CodonReferenceResponse, type CodonReferenceResult, type TrnaScoreRequest } from './codon-reference.worker';

async function request(): Promise<Extract<TrnaScoreRequest, { type: 'analyze-trna' }>> {
  const { genomes } = await importLocalGenomes({ name: 'trna.gb', text: 'LOCUS       TRNA 12 bp DNA linear\nACCESSION   TRNA\nFEATURES             Location/Qualifiers\n'
    + '     CDS             1..12\n                     /transl_table=11\nORIGIN\n        1 atgaaaaagtaa\n//\n' });
  const codons = Object.fromEntries(Object.entries(getGeneticCode(11).codons).filter(([, aa]) => aa !== '*' && aa !== 'M')
    .map(([codon]) => [codon, [] as Array<{ trnaId: string; efficiency: number }>]));
  codons.AAA = [{ trnaId: 'lys-UUU', efficiency: 1 }]; codons.AAG = [{ trnaId: 'lys-UUU', efficiency: 0.5 }];
  const referenceText = JSON.stringify({ format: 'phage-explorer-trna-reference', version: 1, name: 'Worker control', organism: 'Synthetic', geneticCode: 11,
    source: { citation: 'Numerical control only', version: '1', units: 'gene-copies', copyNumberDefinition: 'Literal synthetic gene copies' },
    isoacceptors: [{ id: 'lys-UUU', anticodon: 'UUU', aminoAcid: 'K', geneCopies: 4 }],
    decoding: { citation: 'Explicit synthetic coefficients', version: '1', codons }, zeroWeightPolicy: 'unavailable' });
  return { type: 'analyze-trna', genome: referenceGenomeFromPhage(genomes[0].phage), sequence: genomes[0].sequence, referenceText, options: {} };
}
class Port implements CodonReferenceWorkerPort {
  onmessage: ((event: MessageEvent<CodonReferenceResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  sent: CodonReferenceRequest | null = null; terminated = 0;
  postMessage(value: CodonReferenceRequest) { this.sent = value; }
  terminate() { this.terminated++; }
  result(experiment: CodonReferenceResult) { this.onmessage?.({ data: { type: 'result', experiment } } as MessageEvent<CodonReferenceResponse>); }
}

describe('supplied tRNA worker transport', () => {
  it('computes and replays exact evidence, including BOM and private-library routing', async () => {
    const input = await request(), experiment = await executeCodonReferenceRequest(input);
    assert(Math.abs(experiment.analysis.summary.tai! - Math.SQRT1_2) < 1e-14);
    assert.equal(experiment.record.inputs.find(row => row.id === 'reference')!.data, input.referenceText);
    const content = serializeAnalysisRecord(experiment.record);
    assert.deepEqual(await executeCodonReferenceRequest({ type: 'verify-trna', content: '\uFEFF' + content }), experiment);
    assert(validateResearchSnapshotContent('trna-reference', content) > 0);
    assert.throws(() => validateResearchSnapshotContent('codon-reference', content), /match/);
    await assert.rejects(executeCodonReferenceRequest({ type: 'verify-analysis', content }), /Choose/);
    const replay = await executeResearchRequest({ type: 'experiment-replay', content, format: 'tsv' });
    assert.equal(replay.type, 'experiment-replayed');
    if (replay.type !== 'experiment-replayed') throw new Error('Missing replay output');
    assert.equal(replay.record.resultId, experiment.record.resultId);
    assert.deepEqual(replay.formats, ['json', 'tsv']); assert(replay.exportText!.includes('lys-UUU'));
  });

  it('transports actual tRNA computation and destroys its completed worker owner', async () => {
    const input = await request(), port = new Port();
    const task = runCodonReferenceTask(() => port, input, new AbortController().signal);
    assert.deepEqual(port.sent, input);
    const experiment = await executeCodonReferenceRequest(input); port.result(experiment);
    assert.deepEqual(await task, experiment); assert.equal(port.terminated, 1); assert.equal(port.onmessage, null);
  });

  it('rejects cross-method replies instead of treating CAI as tRNA evidence', async () => {
    const input = await request(), port = new Port();
    const task = runCodonReferenceTask(() => port, input, new AbortController().signal);
    const wrong = await executeCodonReferenceRequest(input);
    wrong.record.method = { ...wrong.record.method, id: 'reference-codon-adaptation' };
    port.result(wrong);
    await assert.rejects(task, /Invalid reference-analysis worker response/); assert.equal(port.terminated, 1);
  });

  it('cancels promptly and prevents a late result from replacing a newer run', async () => {
    const input = await request(), old = new Port(), next = new Port(), controller = new AbortController();
    const stale = runCodonReferenceTask(() => old, input, controller.signal), callback = old.onmessage!;
    controller.abort(); await assert.rejects(stale, { name: 'AbortError' });
    const current = runCodonReferenceTask(() => next, input, new AbortController().signal);
    const experiment = await executeCodonReferenceRequest(input);
    callback({ data: { type: 'result', experiment } } as MessageEvent<CodonReferenceResponse>);
    assert.equal(next.terminated, 0); next.result(experiment);
    assert.equal((await current).record.resultId, experiment.record.resultId); assert.equal(old.terminated, 1);
  });

  it('executes the actual module worker and verifies its portable result', async () => {
    const createWorker = () => new Worker(new URL('./codon-reference.worker.ts', import.meta.url), { type: 'module' });
    const experiment = await runCodonReferenceTask(createWorker, await request(), AbortSignal.timeout(15000));
    assert(Math.abs(experiment.analysis.summary.tai! - Math.SQRT1_2) < 1e-14);
    const replay = await runCodonReferenceTask(createWorker, { type: 'verify-trna', content: serializeAnalysisRecord(experiment.record) }, AbortSignal.timeout(15000));
    assert.deepEqual(replay, experiment);
  }, 40000);
});
