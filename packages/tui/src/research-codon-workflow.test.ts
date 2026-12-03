import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { serializeAnalysisRecord } from '../../core/src/analysis-result';
import { replayAnalysisRecord } from '../../core/src/analysis-replay';
import { executeAnnotatedCodonBiasRequest, type AnnotatedCodonBiasRequest } from '../../core/src/analysis/codon-bias';
import { projectProteinCodonAlignment, analyzeCodonSelection, createCodonSelectionRecord } from '../../core/src/analysis/codon-selection';
import { parseCommandTape, serializeCommandPlan, type CommandPlan } from '../../core/src/command-session';
import { parseWorkflowResults, workflowResultIndex } from '../../core/src/workflow-results';
import { ActionIds } from '../../web/src/keyboard/actionRegistry';
import { recordResearchPlan, replayResearchTape } from './research-replay';

describe('captured codon evidence across research workflows', () => {
  it('recomputes CDS counts and protein-guided comparisons in one experiment-only workflow', async () => {
    const request: AnnotatedCodonBiasRequest = {
      sequence: 'ATGTTTTTCTAA' + 'CC' + 'TTAGAAAAACAT',
      genes: [
        { id: 1, name: 'Forward copy', locusTag: null, startPos: 0, endPos: 12, strand: '+',
          product: null, type: 'CDS', qualifiers: { transl_table: 11 } },
        { id: 2, name: 'Reverse copy', locusTag: null, startPos: 14, endPos: 26, strand: '-',
          product: null, type: 'CDS', qualifiers: { transl_table: 11 } },
      ],
      source: { name: 'Independent two-CDS fixture', accession: null, source: 'local' },
    };
    const bias = await executeAnnotatedCodonBiasRequest(request);
    // Each separate locus contributes TTT/TTC once after start/stop exclusion.
    assert.equal(bias.analysis.includedCds, 2);
    const group = bias.analysis.groups[0];
    assert.equal(group.senseCodons, 4);
    assert.equal(group.codonCounts.TTT, 2);
    assert.equal(group.codonCounts.TTC, 2);
    assert.equal(group.rscu.find(row => row.codon === 'TTT')!.rscu, 1);
    assert.equal(group.rscu.find(row => row.codon === 'TTC')!.rscu, 1);
    assert.equal(group.gc3Content, 0.5);
    assert.equal(group.nc.value, null);

    const alignment = projectProteinCodonAlignment({
      name: 'Independent protein-guided fixture',
      source: { kind: 'demo', description: 'Synthetic coding comparison', reference: 'Hand-derived alignment', license: 'CC0-1.0' },
      alignment: { geneticCode: 11, method: 'Explicit protein columns', reference: 'Synthetic homologous residues' },
      projection: { method: 'protein-cds-projection', version: 1, initiation: 'complete-cds', terminalStop: 'require-match',
        proteinFasta: '>a\nM-FF*\n>b\nMAFF*\n',
        codingFasta: '>b\nATGGCTTTCTTTTAG\n>a\nGTGTTTTTCTAA\n' },
    });
    assert.equal(alignment.alignment.fasta, '>a\nGTG---TTTTTCTAA\n>b\nATGGCTTTCTTTTAG\n');
    const selection = analyzeCodonSelection(alignment, { windowCodons: 2 });
    assert.equal(selection.pairs[0].overall.nonsynonymousDifferences, 0);
    assert.equal(selection.pairs[0].overall.synonymousDifferences, 2);
    assert.equal(selection.pairs[0].overall.excluded.initiation, 1);
    const comparison = await createCodonSelectionRecord(alignment, selection);

    const records = [bias.record, comparison];
    const originals = records.map(record => '\uFEFF\n' + serializeAnalysisRecord(record) + '\n');
    const table = await replayAnalysisRecord(originals[0], 'tsv');
    assert.deepEqual(table.record, bias.record);
    assert(table.formats.includes('tsv'));
    assert(table.exportText!.split('\n').some(line => {
      const row = line.split('\t');
      return row[0] === 'codon' && row[5] === 'TTT' && row[7] === '2' && row[8] === '1';
    }));
    assert.deepEqual((await replayAnalysisRecord(originals[1])).record, comparison);

    const plan: CommandPlan = { format: 'phage-explorer-command-plan', version: 1,
      name: 'Two independent codon methods', context: { bundle: null },
      commands: originals.map(recordJson => ({ actionId: ActionIds.ResearchReplayExperiment, parameters: { recordJson } })) };
    const recording = await recordResearchPlan(serializeCommandPlan(plan), { captureResults: true });
    assert.deepEqual(parseCommandTape(recording.tapeJson).context, { bundle: null });
    const replay = await replayResearchTape(recording.tapeJson, { captureResults: true, repetitions: 2 });
    const archive = await parseWorkflowResults(replay.allResultsJson!);
    assert.deepEqual(archive.records, records);
    assert.deepEqual(workflowResultIndex(archive.tapeJson, 2).map(row => row.analysis!.resultId),
      [bias.record.resultId, comparison.resultId, bias.record.resultId, comparison.resultId]);
    assert.equal(replay.report.completed, 4);
    assert.equal(replay.report.finalView, null);
    assert.deepEqual(parseCommandTape(recording.tapeJson).commands.map(command => command.parameters),
      originals.map(recordJson => ({ recordJson })));
  });
});
