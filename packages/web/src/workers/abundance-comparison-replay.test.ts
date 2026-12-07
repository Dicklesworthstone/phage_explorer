import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { analyzeAbundanceComparison, createAbundanceComparisonRecord, exportAbundanceComparisonTsv } from '../../../core/src/analysis/abundance-comparison';
import { serializeAnalysisRecord } from '../../../core/src/analysis-result';
import type { AbundanceDataset } from '../../../core/src/analysis/abundance';
import { validateResearchSnapshotContent } from '../db/research-storage';
import { executeResearchRequest } from './research-workflow.worker';

async function fixture() {
  const dataset: AbundanceDataset = { format: 'phage-explorer-abundance', version: 2,
    name: 'Portable community numerical control', units: 'counts',
    source: { kind: 'local', description: 'Synthetic arithmetic, not measured ecology', reference: null, study: 'Numerical control', license: 'CC0-1.0' },
    table: { taxa: ['a', 'b'], samples: ['A1', 'A2', 'B1', 'B2'], counts: [[4, 3, 1, 0], [0, 1, 3, 4]] },
    metadata: ['A1', 'A2', 'B1', 'B2'].map(sampleId => ({ sampleId, habitat: sampleId[0] })) };
  const result = analyzeAbundanceComparison(dataset, { groupField: 'habitat', seed: 9, permutations: 19 });
  return createAbundanceComparisonRecord(dataset, result);
}

describe('portable community experiments across research workflows', () => {
  it('routes saved abundance experiments and recomputes complete JSON and TSV in generic replay', async () => {
    const record = await fixture(), content = serializeAnalysisRecord(record);
    assert(validateResearchSnapshotContent('abundance', content) > 0);
    assert.throws(() => validateResearchSnapshotContent('environmental', content), /match/);
    for (const format of ['json', 'tsv'] as const) {
      const replay = await executeResearchRequest({ type: 'experiment-replay', content: '\uFEFF' + content, format });
      assert.equal(replay.type, 'experiment-replayed');
      if (replay.type !== 'experiment-replayed') throw new Error('Missing replay result');
      assert.equal(replay.record.resultId, record.resultId); assert.deepEqual(replay.formats, ['json', 'tsv']);
      assert.equal(replay.exportText, format === 'json' ? content : exportAbundanceComparisonTsv(record));
    }
  });

  it('rejects an unsupported saved scientific claim through the generic dispatcher', async () => {
    const record = await fixture();
    await assert.rejects(executeResearchRequest({ type: 'experiment-replay',
      content: JSON.stringify({ ...record, causalConfidence: 0.99 }), format: 'tsv' }), /differ|match|recompute/i);
  });
});
