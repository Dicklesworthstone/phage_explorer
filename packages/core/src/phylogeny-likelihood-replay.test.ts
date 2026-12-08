import { it } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { replayAnalysisRecord } from './analysis-replay';
import { serializeAnalysisRecord } from './analysis-result';
import { ancestralFasta, type AncestralDataset } from './analysis/ancestral-reconstruction';
import { createJc69BranchFitExperiment, createFittedAncestralExperiment, exportJc69BranchFitTsv } from './analysis/phylogeny-likelihood-fit';

it('shared replay preserves a fitted tree and the complete fitted-ancestral parent with method-specific exports', async () => {
  const input: AncestralDataset = {
    format: 'phage-explorer-ancestral', version: 1, name: 'Literal fitted-ancestor replay',
    source: { kind: 'demo', description: 'Synthetic ten differences among one hundred columns', reference: 'Independent two-tip JC69 likelihood', license: 'CC0' },
    tree: { newick: '(a:.1,b:.3)Root;', units: 'substitutions/site', method: 'Prescribed nonoptimal branches', rooting: 'Fixed one-quarter root fraction' },
    alignment: { fasta: '>a\n' + 'A'.repeat(100) + '\n>b\n' + 'G'.repeat(10) + 'A'.repeat(90) + '\n',
      homologous: true, method: 'Literal column correspondence', reference: 'Complete synthetic columns including matches' },
  };
  const branch = await createJc69BranchFitExperiment({ kind: 'ancestral', input });
  const content = '\uFEFF' + serializeAnalysisRecord(branch.record) + '\n';
  const verified = await replayAnalysisRecord(content, 'tsv');
  assert.deepEqual(verified.record, branch.record); assert.deepEqual(verified.formats, ['json', 'tsv']);
  assert.equal(verified.exportText, exportJc69BranchFitTsv(branch));
  assert.equal(verified.inputSha256, createHash('sha256').update(content).digest('hex'));
  assert.ok(Math.abs(branch.result.edges[0].fittedLength + .75 * Math.log(1 - 4 * .1 / 3)) < 1e-9);
  await assert.rejects(replayAnalysisRecord(content, 'fasta'), /FASTA|format|supported/i);
  const ancestors = await createFittedAncestralExperiment(serializeAnalysisRecord(branch.record), { minPosterior: .5 });
  const replayed = await replayAnalysisRecord(serializeAnalysisRecord(ancestors.record), 'fasta');
  assert.deepEqual(replayed.record, ancestors.record); assert.deepEqual(replayed.formats, ['json', 'fasta']);
  assert.deepEqual(replayed.record.inputs[0].data, branch.record);
  assert.equal(replayed.exportText, ancestralFasta(ancestors.result));
  assert.equal(replayed.exportText!.trim().split('\n').filter(line => !line.startsWith('>')).join(''), 'A'.repeat(100));
  await assert.rejects(replayAnalysisRecord(serializeAnalysisRecord(ancestors.record), 'tsv'), /TSV|format|supported/i);
});
