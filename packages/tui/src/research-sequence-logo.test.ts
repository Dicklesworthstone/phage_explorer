import { it } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serializeAnalysisRecord } from '../../core/src/analysis-result';
import { replayAnalysisRecord } from '../../core/src/analysis-replay';
import { executeSequenceLogoRequest } from '../../core/src/analysis/sequence-logo';
import { parseCommandTape, serializeCommandPlan } from '../../core/src/command-session';
import { parseWorkflowResults, workflowResultIndex } from '../../core/src/workflow-results';
import { ActionIds } from '../../web/src/keyboard/actionRegistry';
import { researchWorkflowMain, runTerminalResearchWorker } from '../../../scripts/research-workflow';

it('replays logo JSON/TSV through the CLI and a captured workflow', async () => {
  const request = { name: 'Literal motif control', alphabet: 'dna' as const,
    content: '\uFEFF>first original source\r\nAN-A\r\n>second\r\nCN--\r\n>third\r\nGN--\r\n>fourth\r\nTN--\r\n',
    source: { kind: 'demo' as const, description: 'Synthetic independent column counts.', reference: null } };
  const { record } = await executeSequenceLogoRequest(request);
  const original = '\uFEFF\r\n' + JSON.stringify(record, null, 1).replaceAll('\n', '\r\n') + '\r\n';
  const json = await replayAnalysisRecord(original, 'json');
  const table = await replayAnalysisRecord(original, 'tsv');
  assert.equal(json.exportText, serializeAnalysisRecord(record));
  assert.deepEqual(table.record.inputs[0].data, request);
  assert(table.exportText !== null);
  const lines = table.exportText.split('\n');
  const start = lines.findIndex(line => line.startsWith('position_1based\t'));
  assert(start >= 0);
  const rows = lines.slice(start + 1, start + 5).map(line => line.split('\t'));
  assert.deepEqual(rows.map(row => row.slice(0, 5)), [
    ['1', '4', '0', '0', '4'], ['2', '0', '4', '0', '4'],
    ['3', '0', '0', '4', '4'], ['4', '1', '0', '3', '4'],
  ]);
  assert.equal(rows[0][7], '0');
  assert.deepEqual(rows[1].slice(5, 8), ['', '', '']);
  assert.deepEqual(rows[2].slice(5, 8), ['', '', '']);
  const directory = await mkdtemp(join(tmpdir(), 'phage-logo-research-')), input = join(directory, 'input.json');
  await writeFile(input, original);
  for (const [format, expected] of [['json', serializeAnalysisRecord(record)], ['tsv', table.exportText]] as const) {
    const output = join(directory, 'verified.' + format);
    let stdout = '', stderr = '';
    const code = await researchWorkflowMain(['replay-experiment', '--input', input, '--output', output, '--format', format],
      text => { stdout += text; }, text => { stderr += text; });
    assert.equal(code, 0, stderr); assert.equal(JSON.parse(stdout).verified, true);
    assert.equal(await readFile(output, 'utf8'), expected);
  }

  const plan = serializeCommandPlan({ format: 'phage-explorer-command-plan', version: 1,
    name: 'Captured motif', context: { bundle: null },
    commands: [{ actionId: ActionIds.ResearchReplayExperiment, parameters: { recordJson: original } }] });
  const signal = () => new AbortController().signal;
  const recorded = await runTerminalResearchWorker({ type: 'record', content: plan }, signal());
  assert(recorded.type === 'recorded');
  assert.deepEqual(parseCommandTape(recorded.tapeJson).commands[0].parameters, { recordJson: original });
  const replayed = await runTerminalResearchWorker({ type: 'replay', content: recorded.tapeJson,
    repetitions: 2, exportAnalysis: false, captureResults: true }, signal());
  assert(replayed.type === 'replayed'); assert(typeof replayed.allResultsJson === 'string');
  assert.equal(replayed.report.completed, 2);
  const archive = await parseWorkflowResults(replayed.allResultsJson);
  assert.deepEqual(archive.records, [record]);
  assert.deepEqual(workflowResultIndex(archive.tapeJson, archive.repetitions).map(entry => entry.analysis?.resultId),
    [record.resultId, record.resultId]);
  const verified = await runTerminalResearchWorker({ type: 'replay-results', content: replayed.allResultsJson }, signal());
  assert(verified.type === 'results-replayed'); assert.equal(verified.archiveJson, replayed.allResultsJson);
});
