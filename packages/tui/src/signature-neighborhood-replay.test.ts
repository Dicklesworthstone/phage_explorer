import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createAnalysisRecord, serializeAnalysisRecord } from '../../core/src/analysis-result';
import { computeKmerVectorsBatch } from '../../core/src/analysis/kmer-frequencies';
import { createSignatureNeighborhoodRecord, exportSignatureNeighborhoodTsv, type SignatureNeighbor } from '../../core/src/analysis/pca';
import { ResearchExperimentSession, type ResearchExperimentWorker } from '../../web/src/workers/ResearchExperimentSession';
import { runTerminalResearchWorker } from '../../../scripts/research-workflow';

async function fixture() {
  const genomes = [
    { id: -2, name: 'Private genome', sequence: 'AAAACCCGTT' },
    { id: 4, name: 'Reverse complement', sequence: 'AACGGGTTTT' },
    { id: 9, name: 'Unresolved bases', sequence: 'NNNNNNNNNN' },
  ];
  const options = { k: 2, normalize: true, includeReverseComplement: true };
  const vectors = computeKmerVectorsBatch(genomes, options);
  // These are captured display coordinates. The v1 record does not claim to
  // reproduce the PCA fit or independently validate its source sequence hashes.
  const projections = vectors.map((row, index) => ({ ...row, pc1: index * 2, pc2: 0 }));
  return createSignatureNeighborhoodRecord(vectors, -2, projections, options, genomes.map(genome => ({
    phageId: genome.id, accession: null, source: 'local' as const,
    sequenceSha256: createHash('sha256').update(genome.sequence).digest('hex'),
  })));
}
function browserWorker(): ResearchExperimentWorker {
  return new Worker(new URL('../../web/src/workers/research-workflow.worker.ts', import.meta.url), { type: 'module' }) as unknown as ResearchExperimentWorker;
}

describe('portable signature neighborhoods in isolated workers', () => {
  it('reopens an existing export, verifies exact vectors and exports complete TSV in browser and native workers', async () => {
    const record = await fixture();
    const neighbors = record.fields.neighbors.value as unknown as SignatureNeighbor[];
    assert.equal(neighbors.length, 1);
    assert.equal(neighbors[0].featureDistance, 0);
    assert.equal(neighbors[0].projectedDistance, 2);
    const original = '\uFEFF\r\n' + JSON.stringify(record, null, 1) + '\n';
    const table = exportSignatureNeighborhoodTsv(record);
    const session = new ResearchExperimentSession(browserWorker);
    session.activate();
    try {
      assert.equal(await session.openText(original, 'Saved local signature neighbors'), true);
      assert.equal(await session.export('original'), original);
      assert.equal(await session.verify(), true);
      assert.deepEqual(session.getSnapshot().document?.verified?.record, record);
      assert.deepEqual(session.getSnapshot().document?.verified?.formats, ['json', 'tsv']);
      assert.equal(await session.export('json'), serializeAnalysisRecord(record));
      assert.equal(await session.export('tsv'), table);
      assert.match(table, /excluded\t\t9\tUnresolved bases/);
      const native = await runTerminalResearchWorker({ type: 'replay-experiment', content: original, outputFormat: 'tsv' }, new AbortController().signal);
      assert.equal(native.type, 'experiment-replayed');
      if (native.type !== 'experiment-replayed') throw new Error('Expected native signature replay.');
      assert.equal(native.exportText, table);

      const changed = structuredClone(record);
      (changed.fields.neighbors.value as unknown as SignatureNeighbor[])[0].featureDistance = .5;
      const forged = serializeAnalysisRecord(await createAnalysisRecord(changed));
      assert.equal(await session.openText(forged), true);
      assert.equal(await session.verify(), false);
      assert.match(session.getSnapshot().error ?? '', /complete evidence differ/);
      assert.equal(session.getSnapshot().document?.verified, null);
      await assert.rejects(runTerminalResearchWorker({ type: 'replay-experiment', content: forged, outputFormat: 'json' }, new AbortController().signal), /complete evidence differ/);
    } finally { session.deactivate(); }
  }, 30000);

  it('cancels an actual owned worker without accepting an interrupted replay', async () => {
    const original = serializeAnalysisRecord(await fixture());
    let onStart: (() => void) | undefined;
    const session = new ResearchExperimentSession(() => {
      const worker = browserWorker(); onStart?.(); onStart = undefined; return worker;
    });
    session.activate();
    try {
      assert.equal(await session.openText(original), true);
      const started = new Promise<void>(resolve => { onStart = resolve; });
      const pending = session.verify();
      await started;
      session.cancel();
      assert.equal(await pending, false);
      assert.equal(session.getSnapshot().busy, false);
      assert.equal(session.getSnapshot().document?.content, original);
      assert.equal(session.getSnapshot().document?.verified, null);
    } finally { session.deactivate(); }
  }, 30000);
});
