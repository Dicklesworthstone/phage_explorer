import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { analysisJson, serializeAnalysisRecord, parseAnalysisRecord, createAnalysisRecord } from '@phage-explorer/core';
import { executeResearchRequest, type ResearchPlanEdit } from './research-workflow.worker';
import { importLocalGenomes, exportLocalGenomeBundle } from '../../../core/src/genome-import';
import { serializeCommandPlan, parseCommandTape, COMMAND_LIMITS, type CommandPlan } from '../../../core/src/command-session';
import { parseWorkflowResults, workflowResultIndex } from '../../../core/src/workflow-results';
import { recordResearchPlan, replayResearchTape } from '../../../tui/src/research-replay';
import { replaySpacerRecord, type SpacerGenome, type SpacerLibrary, type ReferenceSpacerHit } from '../../../core/src/analysis/spacer-reference';
import { researchRNAParameters, researchSpacerParameters, researchPangenomeParameters, researchPhylogenyParameters } from '../keyboard/ResearchWorkflow';
import type { RNAStructureAnalysis } from '../../../core/src/analysis/rna-structure';

// Independently located 20-base targets: forward [4,24), reverse [34,54).
// Both have guide-oriented 3-prime AGG; the reverse genomic flank is CCT.
const spacerGenome: SpacerGenome = { name: 'Private workflow query', accession: 'WORKFLOW_SPACERS', source: 'local', topology: 'linear',
  sequence: 'TTTTACGATTCGGTACCTAGTGCAAGGNNNNCCTTGCACTAGGTACCGAATCGTAAAA' };
const spacerLibrary: SpacerLibrary = { format: 'phage-explorer-spacer-library', version: 1, name: 'Private test references',
  source: { kind: 'local', reference: 'Hand-constructed numerical controls, not biological evidence', version: 'test-1', license: 'CC0', scope: 'Three synthetic hosts' },
  hosts: [{ id: 'matched', name: 'Host one', strain: 'one', accession: 'synthetic:one' },
    { id: 'empty', name: 'No records', strain: 'two', accession: 'synthetic:two' },
    { id: 'rna', name: 'RNA only', strain: 'three', accession: 'synthetic:three' }],
  spacers: [{ id: 'guide', hostId: 'matched', arrayAccession: 'synthetic:array', sequence: 'ACGATTCGGTACCTAGTGCA', system: null,
    target: 'DNA', orientation: 'guide-equivalent', pam: { side: '3prime', motif: 'NGG', reference: 'Explicit fixture PAM' },
    seed: { start: 0, end: 4, maxMismatches: 0, reference: 'Explicit fixture seed' } },
  { id: 'excluded-rna', hostId: 'rna', arrayAccession: 'synthetic:rna', sequence: 'ACGATTCGGTACCTAGTGCA', system: 'VI', target: 'RNA', orientation: 'guide-equivalent', pam: null, seed: null }] };

describe('recordable sourced spacer worker', () => {
  it('carries both-strand matches and supplied constraints through the real producer and standalone replay', async () => {
    const before = structuredClone(spacerLibrary);
    const output = await executeResearchRequest({ type: 'spacers', genome: spacerGenome, library: spacerLibrary, options: { hostId: null, maxMismatches: 0 } });
    if (output.type !== 'analysis') throw new Error('Expected spacer analysis');
    const record = await parseAnalysisRecord(serializeAnalysisRecord(output.record));
    const hits = record.fields.matches.value as unknown as ReferenceSpacerHit[];
    assert.deepEqual(hits.map(hit => [hit.start, hit.end, hit.strand, hit.pam.sequence, hit.pam.status, hit.seed.status]),
      [[4, 24, '+', 'AGG', 'matched', 'matched'], [34, 54, '-', 'AGG', 'matched', 'matched']]);
    assert.equal(record.fields.matches.kind, 'sequence-score');
    assert.deepEqual(record.parameters, { hostId: null, maxMismatches: 0 });
    assert.deepEqual(record.inputs.map(input => input.data), [spacerGenome, spacerLibrary]);
    assert.deepEqual(record.fields.matches.coverage, { available: 1, total: 2, unit: 'records' });
    const coverage = record.fields.coverage.value as { excluded: Array<{ spacerId: string }> };
    assert.equal(coverage.excluded[0].spacerId, 'excluded-rna');
    assert.equal((await replaySpacerRecord(serializeAnalysisRecord(record), spacerGenome)).record.resultId, record.resultId);
    assert.deepEqual(spacerLibrary, before, 'Worker calculations must not mutate the supplied library');
  });

  it('keeps missing, excluded, unsearchable and no-match states separate and preserves demo evidence', async () => {
    for (const [hostId, sequence, expected] of [
      ['empty', spacerGenome.sequence, 'no-spacer-data'],
      ['rna', spacerGenome.sequence, 'unsupported-references'],
      ['matched', 'N'.repeat(60), 'no-usable-windows'],
      ['matched', 'A'.repeat(60), 'no-sequence-match'],
    ]) {
      const output = await executeResearchRequest({ type: 'spacers', genome: { ...spacerGenome, sequence }, library: spacerLibrary,
        options: { hostId, maxMismatches: 0 } });
      if (output.type !== 'analysis') throw new Error('Expected spacer analysis');
      assert.equal((output.record.fields.coverage.value as { status: string }).status, expected);
      assert.deepEqual(output.record.fields.matches.value, []);
    }
    const demo = await executeResearchRequest({ type: 'spacers', genome: spacerGenome,
      library: { ...spacerLibrary, source: { ...spacerLibrary.source, kind: 'demo' } }, options: { hostId: 'matched', maxMismatches: 0 } });
    if (demo.type !== 'analysis') throw new Error('Expected spacer analysis');
    assert.equal(demo.record.fields.matches.kind, 'demo'); assert.equal(demo.record.fields.coverage.kind, 'demo');
    assert.equal(demo.record.inputs[1].source, 'demo');
  });

  it('refuses an unknown host or invalid mismatch policy instead of substituting a supported scope', async () => {
    for (const options of [{ hostId: 'missing', maxMismatches: 0 }, { hostId: null, maxMismatches: 6 }, { hostId: null, maxMismatches: 0.5 }]) {
      await assert.rejects(executeResearchRequest({ type: 'spacers', genome: spacerGenome, library: spacerLibrary, options }));
    }
  });
});

// Hand-checked transcript: reverse-complement(CCATGA) + reverse-complement(ACGTTT)
// = TCATGGAAACGT; codon_start=2 -> CAT GGA AAC GT -> three complete sense codons.
export const WORKFLOW_GENBANK = `LOCUS       WORKFLOW                  18 bp    DNA     linear
ACCESSION   WORKFLOW
FEATURES             Location/Qualifiers
     CDS             complement(join(1..6,13..18))
                     /locus_tag="joined"
                     /codon_start=2
     CDS             1..6
                     /locus_tag="other"
ORIGIN
        1 acgtttggggggccatga
//
`;

describe('research worker real CDS pipeline', () => {
  it('counts private GC windows and verifies a portable experiment using freshly recomputed evidence', async () => {
    const parsed = await executeResearchRequest({ type: 'parse', input: { name: 'private.fa', text: '>GC_FIXTURE\nNNNNGGCCGGGG' } });
    if (parsed.type !== 'parsed') throw new Error('Expected genomes');
    const output = await executeResearchRequest({ type: 'gc-skew', genome: parsed.result.genomes[0], options: { windowSize: 4, stepSize: 4 } });
    if (output.type !== 'analysis') throw new Error('Expected GC evidence');
    assert.deepEqual((output.record.fields.windows.value as unknown as Array<{ skew: number | null }>).map(row => row.skew), [null, 0, 1]);
    const replay = await executeResearchRequest({ type: 'gc-skew-replay', content: serializeAnalysisRecord(output.record) });
    assert.deepEqual(replay, output);
    const forged = structuredClone(output.record); forged.fields.originPosition.value = 7;
    await assert.rejects(executeResearchRequest({ type: 'gc-skew-replay', content: serializeAnalysisRecord(await createAnalysisRecord(forged)) }), /differ/);
  });
  it('parses original GenBank and computes only the selected joined/complement transcript', async () => {
    const parsed = await executeResearchRequest({ type: 'parse', input: { name: 'private.gb', text: WORKFLOW_GENBANK } });
    assert.equal(parsed.type, 'parsed'); if (parsed.type !== 'parsed') throw new Error('Expected parse');
    const genome = parsed.result.genomes[0];
    assert.equal(genome.sequence, 'ACGTTTGGGGGGCCATGA');
    const response = await executeResearchRequest({ type: 'codons', genome, geneId: 1 });
    assert.equal(response.type, 'analysis'); if (response.type !== 'analysis') throw new Error('Expected analysis');
    const record = await parseAnalysisRecord(serializeAnalysisRecord(response.record));
    assert.deepEqual(record.fields.codingSequences.value, [{ geneId: 1, codonCount: 3, sequence: 'CATGGAAACGT' }]);
    assert.equal(record.fields.codingSequences.kind, 'sequence-score');
    assert.equal(record.fields.hostRankings.kind, 'demo', 'replay cannot upgrade illustrative host weights to observations');
    const annotations = record.inputs.find(i => i.id === 'annotations')!.data as { genes: Array<{ id: number }> };
    assert.deepEqual(annotations.genes.map(g => g.id), [1]);
    assert.equal(genome.phage.genes.length, 2, 'analysis must not mutate the imported annotations');
  });
  it('all-CDS and single-CDS commands bind different records while repeated commands are identical', async () => {
    const parsed = await executeResearchRequest({ type: 'parse', input: { name: 'private.gb', text: WORKFLOW_GENBANK } });
    if (parsed.type !== 'parsed') throw new Error('Expected parse');
    const one = await executeResearchRequest({ type: 'codons', genome: parsed.result.genomes[0], geneId: 1 });
    const same = await executeResearchRequest({ type: 'codons', genome: parsed.result.genomes[0], geneId: 1 });
    const all = await executeResearchRequest({ type: 'codons', genome: parsed.result.genomes[0], geneId: null });
    if (one.type !== 'analysis' || same.type !== 'analysis' || all.type !== 'analysis') throw new Error('Expected analyses');
    assert.equal(one.record.resultId, same.record.resultId);
    assert.notEqual(one.record.cacheKey, all.record.cacheKey);
    assert.equal((all.record.fields.codingSequences.value as unknown[]).length, 2);
  });
  it('rejects unsupported CDS and malformed input rather than creating a successful placeholder', async () => {
    const parsed = await executeResearchRequest({ type: 'parse', input: { name: 'private.fa', text: '>private\nACGTACGT' } });
    if (parsed.type !== 'parsed') throw new Error('Expected parse');
    await assert.rejects(executeResearchRequest({ type: 'codons', genome: parsed.result.genomes[0], geneId: null }), /No supported CDS/);
    await assert.rejects(executeResearchRequest({ type: 'parse', input: { name: 'bad.gb', text: 'not a genome' } }));
  });
});

describe('browser command plan authoring', () => {
  async function fixture() {
    const parsed = await importLocalGenomes({ name: 'private-plan.fa', text: '>PLAN_CONTROL\nNNNNGGCCGGGG\n' });
    const contentId = parsed.genomes[0].phage.localGenome!.contentId;
    const plan: CommandPlan = { format: 'phage-explorer-command-plan', version: 1, name: 'Private composition plan',
      context: { bundle: exportLocalGenomeBundle(parsed.genomes) }, commands: [
        { actionId: 'overlay.gcSkew', parameters: { contentId, windowSize: 4, stepSize: 4 } },
        { actionId: 'overlay.gcSkew', parameters: { contentId, windowSize: 6, stepSize: 6 } },
        { actionId: 'nav.goto', parameters: { contentId, geneId: null, viewMode: 'dna', readingFrame: 0, scrollPosition: 4 } },
      ] };
    return { plan, content: serializeCommandPlan(plan), parsed };
  }

  it('reviews the complete plan and exact embedded sources without executing analyses', async () => {
    const { content, plan, parsed } = await fixture();
    const review = await executeResearchRequest({ type: 'plan-review', content });
    assert.equal(review.type, 'plan-reviewed');
    if (review.type !== 'plan-reviewed') throw new Error('Expected plan review');
    assert.deepEqual(review.plan, plan);
    assert.deepEqual(review.genomes, [{ contentId: parsed.genomes[0].phage.localGenome!.contentId,
      accession: 'PLAN_CONTROL', bases: 12, mappedFeatures: 0 }]);
    assert.equal('result' in review, false);
    assert.equal('record' in review, false);
    assert(review.plan.commands.every(command => !('expected' in command)));
  });

  it('records all numerical outputs, preserves a navigation tail, and produces native-replayable archives', async () => {
    const { content, plan } = await fixture();
    const output = await executeResearchRequest({ type: 'plan-record', content });
    if (output.type !== 'plan-recorded') throw new Error('Expected completed plan');
    const { report, tapeJson, allResultsJson } = output.result;
    assert.equal(report.completed, 3);
    assert.equal(report.lastAnalysisExecution, 2);
    assert.equal(report.steps[2].analysis, null);
    assert.deepEqual(report.finalView, plan.commands[2].parameters);
    assert.equal('verified' in report, false, 'Fresh authoring must not claim replay verification');
    const archive = await parseWorkflowResults(allResultsJson);
    assert.equal(archive.records.length, 2);
    assert.deepEqual(archive.records.map(record => record.parameters), [
      { stepSize: 4, windowSize: 4 }, { stepSize: 6, windowSize: 6 },
    ]);
    assert.deepEqual(archive.records[0].fields.windows.value, [
      { start: 0, end: 4, g: 0, c: 0, resolvedBases: 0, skew: null, cumulative: 0 },
      { start: 4, end: 8, g: 2, c: 2, resolvedBases: 4, skew: 0, cumulative: 1 },
      { start: 8, end: 12, g: 4, c: 0, resolvedBases: 4, skew: 1, cumulative: 1 },
    ]);
    assert.deepEqual(archive.records[1].fields.windows.value, [
      { start: 0, end: 6, g: 2, c: 0, resolvedBases: 2, skew: 1, cumulative: 0 },
      { start: 6, end: 12, g: 4, c: 2, resolvedBases: 6, skew: 1 / 3, cumulative: 1 },
    ]);
    assert(archive.records.every(record => record.inputs[0].data === 'NNNNGGCCGGGG'));
    assert.deepEqual(workflowResultIndex(tapeJson, 1).map(entry => entry.analysis?.resultId ?? null),
      [archive.records[0].resultId, archive.records[1].resultId, null]);
    const native = await recordResearchPlan(content, { captureResults: true });
    assert.equal(native.tapeJson, tapeJson);
    assert.equal(native.allResultsJson, allResultsJson);
    const replay = await replayResearchTape(tapeJson, { captureResults: true });
    assert.equal(replay.allResultsJson, allResultsJson);
    assert.equal(replay.report.verified, true);
  });

  it('rejects recorded expectations, unsupported later commands and malformed sources during review', async () => {
    const { plan } = await fixture();
    const unsupported = structuredClone(plan); unsupported.commands[2].actionId = 'run.arbitraryCode';
    const expectations = structuredClone(plan) as unknown as { commands: Array<{ expected?: unknown }> };
    expectations.commands[0].expected = { resultId: 'forged' };
    const malformed = { ...plan, context: { bundle: '{"format":"not-a-genome"}' } };
    for (const invalid of [unsupported, expectations, malformed, { ...plan, format: 'phage-explorer-commands' }]) {
      await assert.rejects(executeResearchRequest({ type: 'plan-review', content: JSON.stringify(invalid) }));
    }
    await assert.rejects(executeResearchRequest({ type: 'plan-record', content: serializeCommandPlan(unsupported) }), /Step 3.*unsupported|Step 3.*adapter/i);
    await assert.rejects(executeResearchRequest({ type: 'plan-record',
      content: serializeCommandPlan({ ...plan, commands: [] }) }), /no planned commands/i);
  });

  it('fails the exact step for a missing input and returns no partially recorded plan', async () => {
    const { plan } = await fixture();
    plan.commands[1].parameters = { contentId: 'f'.repeat(64), windowSize: 6, stepSize: 6 };
    await assert.rejects(executeResearchRequest({ type: 'plan-record', content: serializeCommandPlan(plan) }),
      /Step 2.*outside the recorded input bundle/);
  });

  it('forks exact inputs and parameters without overwriting or claiming verification of recorded expectations', async () => {
    const { content, plan } = await fixture();
    const original = await recordResearchPlan(content, { captureResults: true });
    const forked = await executeResearchRequest({ type: 'plan-fork', content: original.tapeJson, name: 'Independent alternate plan' });
    if (forked.type !== 'plan-reviewed') throw new Error('Expected forked plan');
    assert.equal(forked.plan.format, 'phage-explorer-command-plan');
    assert.equal(forked.plan.name, 'Independent alternate plan');
    assert.deepEqual(forked.plan.context, plan.context);
    assert.deepEqual(forked.plan.commands, plan.commands);
    assert(forked.plan.commands.every(command => !Object.hasOwn(command, 'expected')));
    assert.equal('result' in forked, false);
    assert.equal((await replayResearchTape(original.tapeJson, { captureResults: true })).allResultsJson, original.allResultsJson);
    await assert.rejects(executeResearchRequest({ type: 'plan-review', content: original.tapeJson }), /format\/version/,
      'The ordinary plan importer must still refuse a recording; only explicit fork omits expectations');
  });

  it('edits, adds, duplicates and reorders real commands while preserving source bytes and computing the changed parameters', async () => {
    const { content, plan } = await fixture();
    let current = content;
    const edit = async (operation: ResearchPlanEdit) => {
      const changed = await executeResearchRequest({ type: 'plan-edit', content: current, edit: operation });
      if (changed.type !== 'plan-reviewed') throw new Error('Expected edited plan');
      current = serializeCommandPlan(changed.plan);
      assert.deepEqual(changed.plan.context, plan.context);
      return changed.plan;
    };
    await edit({ kind: 'rename', name: 'Alternate sampling' });
    await edit({ kind: 'remove-step', index: 2 });
    await edit({ kind: 'duplicate-step', index: 0 });
    await edit({ kind: 'set-step', index: 1, actionId: 'overlay.gcSkew', parametersText: JSON.stringify({
      contentId: (plan.commands[0].parameters as { contentId: string }).contentId, windowSize: 3, stepSize: 3,
    }) });
    await edit({ kind: 'move-step', index: 1, direction: -1 });
    const final = await edit({ kind: 'set-step', index: null, actionId: 'nav.goto', parametersText: JSON.stringify(plan.commands[2].parameters) });
    assert.equal(final.name, 'Alternate sampling');
    assert.deepEqual(final.commands.map(step => (step.parameters as { windowSize?: number }).windowSize ?? null), [3, 4, 6, null]);
    const computed = await executeResearchRequest({ type: 'plan-record', content: current });
    if (computed.type !== 'plan-recorded') throw new Error('Expected computed plan');
    const archive = await parseWorkflowResults(computed.result.allResultsJson);
    assert.equal(computed.result.report.completed, 4);
    assert.equal(computed.result.report.lastAnalysisExecution, 3);
    assert.equal(archive.records.length, 3);
    assert.deepEqual(archive.records[0].fields.windows.value, [
      { start: 0, end: 3, g: 0, c: 0, resolvedBases: 0, skew: null, cumulative: 0 },
      { start: 3, end: 6, g: 2, c: 0, resolvedBases: 2, skew: 1, cumulative: 0 },
      { start: 6, end: 9, g: 1, c: 2, resolvedBases: 3, skew: -1 / 3, cumulative: 1 },
      { start: 9, end: 12, g: 3, c: 0, resolvedBases: 3, skew: 1, cumulative: 2 },
    ]);
    assert.deepEqual(parseCommandTape(computed.result.tapeJson).commands.map(({ actionId, parameters }) => ({ actionId, parameters })), final.commands);
    assert.equal((await replayResearchTape(computed.result.tapeJson, { captureResults: true })).allResultsJson, computed.result.allResultsJson);
    assert.equal(serializeCommandPlan(plan), content, 'Editing did not mutate the previous draft');
  });

  it('rejects invalid edits, uncaptured sources and command limits before publishing a replacement draft', async () => {
    const { content, plan } = await fixture();
    const invalid: ResearchPlanEdit[] = [
      { kind: 'rename', name: '' },
      { kind: 'remove-step', index: -1 }, { kind: 'duplicate-step', index: 3 },
      { kind: 'move-step', index: 0, direction: -1 }, { kind: 'move-step', index: 2, direction: 1 },
      { kind: 'set-step', index: 0, actionId: 'overlay.gcSkew', parametersText: '{' },
      { kind: 'set-step', index: 0, actionId: 'run.arbitraryCode', parametersText: '{}' },
      { kind: 'set-step', index: 0, actionId: 'overlay.gcSkew', parametersText: JSON.stringify({ contentId: 'a'.repeat(64), windowSize: 4, stepSize: 4 }) },
      { kind: 'set-step', index: 0, actionId: 'overlay.gcSkew', parametersText: JSON.stringify({ ...plan.commands[0].parameters as object, windowSize: 0 }) },
      { kind: 'set-step', index: 0, actionId: 'overlay.gcSkew', parametersText: JSON.stringify({ ...plan.commands[0].parameters as object, expected: { resultId: 'forged' } }) },
    ];
    for (const edit of invalid) {
      await assert.rejects(executeResearchRequest({ type: 'plan-edit', content, edit }));
      assert.equal(serializeCommandPlan(plan), content);
    }
    const missing = structuredClone(plan);
    missing.commands[1].parameters = { ...plan.commands[1].parameters as object, contentId: 'f'.repeat(64) };
    await assert.rejects(executeResearchRequest({ type: 'plan-review', content: serializeCommandPlan(missing) }), /Step 2.*captured input bundle/);
    const full = serializeCommandPlan({ ...plan, commands: Array.from({ length: COMMAND_LIMITS.commands }, () => plan.commands[0]) });
    await assert.rejects(executeResearchRequest({ type: 'plan-edit', content: full, edit: { kind: 'duplicate-step', index: 0 } }), /128-command/);
    const empty = await executeResearchRequest({ type: 'plan-edit', content: serializeCommandPlan({ ...plan, commands: [plan.commands[0]] }), edit: { kind: 'remove-step', index: 0 } });
    if (empty.type !== 'plan-reviewed') throw new Error('Expected empty draft');
    assert.deepEqual(empty.plan.commands, []);
    await assert.rejects(executeResearchRequest({ type: 'plan-record', content: serializeCommandPlan(empty.plan) }), /no planned commands/i);
  });


  it('appends source-bound form commands without execution and retains exact references through whole-plan replay', async () => {
    const parsed = await importLocalGenomes({ name: 'form-plan.fa',
      text: '>row [topology=circular]\nGAATTCAA\n>spacer [topology=linear]\n' + spacerGenome.sequence + '\n' });
    const [row, spacer] = parsed.genomes.map(genome => genome.phage.localGenome!.contentId);
    const libraryText = JSON.stringify(spacerLibrary, null, 2);
    const plan: CommandPlan = { format: 'phage-explorer-command-plan', version: 1, name: 'Form-built experiment',
      context: { bundle: exportLocalGenomeBundle(parsed.genomes) }, commands: [] };
    const steps: CommandPlan['commands'] = [
      { actionId: 'overlay.gcSkew', parameters: { contentId: row, windowSize: 4, stepSize: 4 } },
      { actionId: 'overlay.rnaStructure', parameters: analysisJson(researchRNAParameters(row,
        { geneId: null, start: 0, end: 6, strand: '+' },
        { windowSize: 6, stepSize: 6, minLoopSize: 0, allowWobble: false, frame: 0, includeSynonymousStress: false })) },
      { actionId: 'overlay.crispr', parameters: analysisJson(researchSpacerParameters(spacer,
        libraryText, 'linear', { hostId: 'matched', maxMismatches: 0 })) },
    ];
    let content = serializeCommandPlan(plan);
    for (const [index, step] of steps.entries()) {
      const output = await executeResearchRequest({ type: 'plan-edit', content,
        edit: { kind: 'set-step', index: null, actionId: step.actionId, parametersText: JSON.stringify(step.parameters) } });
      if (output.type !== 'plan-reviewed') throw new Error('Appending a form must review without computing results.');
      assert.equal('record' in output || 'result' in output, false);
      assert.deepEqual(output.plan.context, plan.context);
      assert.deepEqual(output.plan.commands, steps.slice(0, index + 1));
      assert(output.plan.commands.every(step => !Object.hasOwn(step, 'expected')));
      content = serializeCommandPlan(output.plan);
    }
    assert.deepEqual(plan.commands, [], 'Accepted edits never mutate the original draft.');
    const completed = await executeResearchRequest({ type: 'plan-record', content });
    if (completed.type !== 'plan-recorded') throw new Error('Expected computed plan');
    const archive = await parseWorkflowResults(completed.result.allResultsJson);
    assert.equal(archive.records.length, 3);
    assert.deepEqual(archive.records[0].fields.windows.value, [
      { start: 0, end: 4, g: 1, c: 0, resolvedBases: 4, skew: 1, cumulative: 1 },
      { start: 4, end: 8, g: 0, c: 1, resolvedBases: 4, skew: -1, cumulative: 1 },
    ]);
    const rna = archive.records[1].fields.analysis.value as unknown as RNAStructureAnalysis;
    assert.equal(rna.windows[0].sequence, 'GAAUUC');
    assert.equal(rna.windows[0].structure, '((()))');
    assert.deepEqual(rna.windows[0].pairs, [[0, 5], [1, 4], [2, 3]]);
    assert.deepEqual((archive.records[2].fields.matches.value as unknown as ReferenceSpacerHit[])
      .map(hit => [hit.start, hit.end, hit.strand, hit.pam.status]),
      [[4, 24, '+', 'matched'], [34, 54, '-', 'matched']]);
    assert.deepEqual(archive.records[2].inputs[1].data, spacerLibrary);
    assert.equal((parseCommandTape(completed.result.tapeJson).commands[2].parameters as { libraryText: string }).libraryText, libraryText);
    assert.equal((await replayResearchTape(completed.result.tapeJson, { captureResults: true })).allResultsJson,
      completed.result.allResultsJson);
  });

  it('refuses uncaptured live sources in form appends, including same-accession and nested graph references', async () => {
    const parsed = await importLocalGenomes({ name: 'captured.fa',
      text: '>same\nGAATTCAA\n>second\nCCAATTAA\n>third\nGCAATTAA\n' });
    const substituted = await importLocalGenomes({ name: 'replacement.fa', text: '>same\nGGAATTCC\n' });
    const ids = parsed.genomes.map(genome => genome.phage.localGenome!.contentId);
    const foreign = substituted.genomes[0].phage.localGenome!.contentId;
    assert.equal(substituted.genomes[0].phage.accession, parsed.genomes[0].phage.accession);
    assert.notEqual(foreign, ids[0]);
    const plan: CommandPlan = { format: 'phage-explorer-command-plan', version: 1, name: 'Captured originals',
      context: { bundle: exportLocalGenomeBundle(parsed.genomes) },
      commands: [{ actionId: 'overlay.gcSkew', parameters: { contentId: ids[0], windowSize: 4, stepSize: 4 } }] };
    const content = serializeCommandPlan(plan);
    const graph = researchPangenomeParameters(ids,
      { referenceId: 'local-' + ids[0], alignment: 'provided', terminalGaps: 'alleles' });
    const foreignGraph = researchPangenomeParameters([ids[0], ids[1], foreign],
      { referenceId: 'local-' + ids[0], alignment: 'provided', terminalGaps: 'alleles' });
    const steps: CommandPlan['commands'] = [
      { actionId: 'overlay.gcSkew', parameters: { contentId: foreign, windowSize: 4, stepSize: 4 } },
      { actionId: 'overlay.dotPlot', parameters: { contentId: ids[0], comparisonContentId: foreign, bins: 2, window: 2 } },
      { actionId: 'overlay.pangenomeGraph', parameters: analysisJson({ ...graph, annotation: { contentId: foreign, geneIds: null } }) },
      { actionId: 'overlay.phylodynamics', parameters: analysisJson(researchPhylogenyParameters(foreignGraph,
        'Declared example alignment', 'Synthetic columns, no biological homology claim')) },
    ];
    for (const step of steps) {
      await assert.rejects(executeResearchRequest({ type: 'plan-edit', content,
        edit: { kind: 'set-step', index: null, actionId: step.actionId, parametersText: JSON.stringify(step.parameters) } }),
      /Step 2.*captured input bundle/);
      assert.equal(serializeCommandPlan(plan), content);
    }
  });

  it('terminates cancelled whole-plan work and ignores its late result before allowing a fresh worker', async () => {
    const { runResearchWorker } = await import('../components/overlays/ResearchWorkflowPanel');
    const { content } = await fixture();
    const output = await executeResearchRequest({ type: 'plan-record', content });
    const original = globalThis.Worker;
    const workers: ControlledWorker[] = [];
    class ControlledWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      onmessageerror: ((event: MessageEvent) => void) | null = null;
      terminated = false;
      request: unknown = null;
      constructor() { workers.push(this); }
      postMessage(request: unknown) { this.request = structuredClone(request); }
      terminate() { this.terminated = true; }
    }
    globalThis.Worker = ControlledWorker as unknown as typeof Worker;
    try {
      const cancelled = new AbortController();
      const first = runResearchWorker({ type: 'plan-record', content }, cancelled.signal);
      const rejection = assert.rejects(first, { name: 'AbortError' });
      const late = workers[0].onmessage!;
      cancelled.abort();
      await rejection;
      assert.equal(workers[0].terminated, true);
      assert.equal(workers[0].onmessage, null);
      const second = runResearchWorker({ type: 'plan-record', content }, new AbortController().signal);
      late({ data: { type: 'result', result: output } } as MessageEvent);
      assert.equal(workers[1].terminated, false);
      workers[1].onmessage!({ data: { type: 'result', result: output } } as MessageEvent);
      assert.deepEqual(await second, output);
      assert.equal(workers[1].terminated, true);
      assert.deepEqual(workers[1].request, { type: 'plan-record', content });
    } finally { globalThis.Worker = original; }
  });
});
