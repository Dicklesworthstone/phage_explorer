import { it } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { replayAnalysisRecord } from './analysis-replay';
import { serializeAnalysisRecord } from './analysis-result';
import { createAdsorptionRecord, createAdsorptionTemplate, exportAdsorptionTsv } from './analysis/adsorption-assay';

it('shared experiment replay verifies controlled adsorption and exports every accepted plate and profile ordinate', async () => {
  const inputText = '\uFEFF' + JSON.stringify(createAdsorptionTemplate(), null, 2) + '\r\n';
  const record = await createAdsorptionRecord(inputText), content = '\uFEFF' + serializeAnalysisRecord(record) + '\n';
  const replay = await replayAnalysisRecord(content, 'tsv');
  assert.equal(replay.inputSha256, createHash('sha256').update(content).digest('hex'));
  assert.deepEqual(replay.formats, ['json', 'tsv']); assert.deepEqual(replay.record, record);
  assert.equal(replay.record.inputs[0].data, inputText); assert.equal(replay.exportText, exportAdsorptionTsv(record));
  const restored = await replayAnalysisRecord(content, 'json'); assert.equal(restored.exportText, serializeAnalysisRecord(record));
  await assert.rejects(replayAnalysisRecord(content, 'fasta'), /format|FASTA|supported/i);
});
