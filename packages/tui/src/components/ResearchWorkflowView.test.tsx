import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import React from 'react';
import { render } from 'ink';
import { PassThrough, Writable } from 'node:stream';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { usePhageStore } from '@phage-explorer/state';
import { importLocalGenomes, exportLocalGenomeBundle, type GenomeImportResult } from '../../../core/src/genome-import';
import { analysisJson, parseAnalysisRecord, serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { parseCommandPlan, parseCommandTape, serializeCommandPlan } from '../../../core/src/command-session';
import { parseWorkflowResults } from '../../../core/src/workflow-results';
import type { GCSkewWindow } from '../../../core/src/analysis/gc-skew';
import { createRestrictionDigestRecord } from '../../../core/src/analysis/restriction-digest';
import { replayAlignmentPangenome } from '../../../core/src/analysis/alignment-pangenome';
import { replayAlignedPhylogenyExperiment } from '../../../core/src/analysis/aligned-phylogeny';
import { replayRNAStructureRecord } from '../../../core/src/analysis/rna-structure-experiment';
import { replayNonBDNARecord, exportNonBDNATsv } from '../../../core/src/analysis/non-b-dna';
import { replayGenomeComparisonExperiment } from '../../../comparison/src/comparison-experiment';
import { replaySyntenyExperiment, SYNTENY_EXPERIMENT_PARAMETERS } from '../../../comparison/src/synteny-experiment';
import { mosaicResultFromRecord } from '../../../core/src/analysis/recombination-radar';
import type { ReferenceSpacerHit } from '../../../core/src/analysis/spacer-reference';
import { ActionIds } from '../../../web/src/keyboard/actionRegistry';
import { researchReferenceCodonParameters, researchNonBParameters, researchPangenomeParameters, researchPhylogenyParameters,
  type ResearchView, type ResearchPangenomeParameters, type ResearchRNAParameters, type ResearchMosaicParameters,
  type ResearchReferenceCodonParameters, type ResearchSpacerParameters, type ResearchPhylogenyParameters, type ResearchComparisonParameters } from '../../../web/src/keyboard/ResearchWorkflow';
import { recordResearchPlan, inspectResearchTape } from '../research-replay';
import { runTerminalResearchWorker } from '../../../../scripts/research-workflow';
import { TerminalGenomeSession, loadTerminalGenomeBundle } from '../local-genome-session';
import { TerminalResearchSession } from '../terminal-research-session';
import { installTerminalGenomes } from './LocalGenomeApp';
import { ResearchWorkflowView } from './ResearchWorkflowView';

async function waitFor(predicate: () => boolean) {
  const end = Date.now() + 10000;
  while (!predicate()) {
    if (Date.now() > end) throw new Error('Terminal research view did not reach its expected state.');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
async function fixture() {
  const imported = await importLocalGenomes({ name: 'private.gb',
    text: 'LOCUS       joined                    18 bp    DNA     linear\nACCESSION   joined\n'
      + 'FEATURES             Location/Qualifiers\n     CDS             complement(join(1..6,13..18))\n'
      + '                     /gene="joined"\nORIGIN\n        1 atgaaacccgggtttcat\n//\n' });
  const genome = imported.genomes[0], id = genome.phage.localGenome!.contentId;
  const view = { contentId: id, geneId: genome.phage.genes[0].id, viewMode: 'aa' as const, readingFrame: -2 as const, scrollPosition: 3 };
  const recorded = await recordResearchPlan(JSON.stringify({
    format: 'phage-explorer-command-plan', version: 1, name: 'Terminal replay fixture',
    context: { bundle: exportLocalGenomeBundle(imported.genomes) },
    commands: [
      { actionId: ActionIds.OverlayGCSkew, parameters: { contentId: id, windowSize: 4, stepSize: 4 } },
      { actionId: ActionIds.NavGoto, parameters: view },
    ],
  }));
  const directory = await mkdtemp(join(tmpdir(), 'phage-ink-workflow-'));
  const file = join(directory, 'quite private replay.json'), output = join(directory, 'selected.json');
  await writeFile(file, recorded.tapeJson, { flag: 'wx', mode: 0o600 });
  return { file, output, tape: recorded.tapeJson, view, imported, directory };
}
function terminal(session: TerminalResearchSession, genomes: TerminalGenomeSession, onReturn: () => void, onReviewGenomes: () => void,
  captureView?: () => ResearchView | null) {
  let output = '', ready = false;
  const stdout = Object.assign(new Writable({ write(chunk, _encoding, callback) { output += chunk.toString(); callback(); } }), { columns: 100, rows: 30 });
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode: (_raw: boolean) => { ready = true; }, ref() {}, unref() {} });
  const ui = render(<ResearchWorkflowView session={session} genomes={genomes} onReturn={onReturn} onReviewGenomes={onReviewGenomes} captureView={captureView} />, {
    stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream,
    stderr: stdout as unknown as NodeJS.WriteStream, debug: true, patchConsole: false, exitOnCtrlC: false,
  });
  return { ui, input: (value: string) => stdin.write(value), output: () => output, ready: () => ready,
    resize: (rows: number) => { stdout.rows = rows; stdout.emit('resize'); } };
}
describe('Ink research workflow workspace', () => {
  it('extends a reopened workflow through its visible input controls and explicitly resolves an accession collision', async () => {
    const f = await fixture(), session = new TerminalResearchSession();
    assert(await session.load(f.file)); assert(await session.replay());
    assert(await session.forkDraft('Continue existing private work'));
    const original = session.getSnapshot();
    const extra = await importLocalGenomes({ name: 'additional sample.fa',
      text: '>' + f.imported.genomes[0].phage.accession + '\nGGGGAAAACCCC\n' });
    const genomes = new TerminalGenomeSession(null, [...f.imported.genomes, ...extra.genomes]);
    const test = terminal(session, genomes, () => assert.fail('The input extension owns these controls'),
      () => assert.fail('Extending a plan must not restore or change the explorer'));
    const press = async (key: string, expected: string) => {
      const start = test.output().length; test.input(key);
      try { await waitFor(() => test.output().slice(start).includes(expected)); }
      catch (cause) { throw new Error('Expected plan-input stage: ' + expected + '. Last rendering: ' + test.output().slice(-1800), { cause }); }
    };
    try {
      await waitFor(test.ready);
      await press('d', '[L] Add imported genomes to editable plan');
      await press('l', 'Add imported genomes to editable plan');
      await press('\r', 'already belongs to a different captured genome.');
      await waitFor(() => session.getSnapshot().busy === null);
      assert.match(session.getSnapshot().error ?? '', /Explicitly allow keeping distinct records/);
      assert.strictEqual(session.getSnapshot().draft, original.draft);
      await press('a', 'matching accessions: yes');
      await press('\r', 'Added 1 captured genomes');
      await waitFor(() => session.getSnapshot().busy === null);
      assert.equal(session.getSnapshot().draft!.sources.length, 2);
      assert.deepEqual(session.getSnapshot().draft!.plan.commands, original.draft!.plan.commands);
      assert.strictEqual(session.getSnapshot().document, original.document);
      assert.strictEqual(session.getSnapshot().completedRun, original.completedRun);
      assert.equal(genomes.getSnapshot().review, null);
      assert.equal(genomes.getSnapshot().localCount, 2);
    } finally { test.ui.unmount(); session.cancel(); await genomes.close(); }
  }, 30000);

  it('authors and verifies an experiment-only workflow using the real keyboard workspace with no imported genomes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'phage-ink-captured-workflow-'));
    const record = await createRestrictionDigestRecord('GAATTCAA', { enzymes: ['EcoRI'], topology: 'circular' },
      { accession: 'PRIVATE.WORKFLOW.CIRCLE', source: 'local' });
    const original = '\uFEFF\n' + JSON.stringify(record, null, 1) + '\n';
    const file = join(directory, 'captured private.json'), output = join(directory, 'captured-workflow.json');
    await writeFile(file, original, { flag: 'wx', mode: 0o600 });
    const requests: string[] = [];
    const session = new TerminalResearchSession({ run: (...args) => {
      requests.push(args[0].type); return runTerminalResearchWorker(...args);
    } });
    const genomes = new TerminalGenomeSession(null, []);
    const test = terminal(session, genomes, () => assert.fail('the workspace owns this interaction'),
      () => assert.fail('captured experiments do not install source genomes'),
      () => { throw new Error('An unrelated catalog genome is loading; experiment-only drafts must not capture its view.'); });
    const press = async (key: string, expected: string) => {
      const start = test.output().length; test.input(key);
      try { await waitFor(() => test.output().slice(start).includes(expected)); }
      catch (cause) { throw new Error('Expected captured-workflow stage: ' + expected + '. Last rendering: ' + test.output().slice(-1800), { cause }); }
    };
    try {
      await waitFor(test.ready);
      await press('n', 'New workflow draft name:');
      test.input('Native captured workflow'); await new Promise(resolve => setTimeout(resolve, 30));
      await press('\r', '0 captured genomes');
      assert.deepEqual(session.getSnapshot().draft!.plan.context, { bundle: null });
      await press('i', 'This draft has no captured genomes');
      await press('o', 'Saved plan, workflow or complete archive path:');
      test.input(file); await new Promise(resolve => setTimeout(resolve, 30));
      await press('\r', 'Experiment integrity checked; numerical replay not run');
      await press('a', 'Replay captured experiment');
      assert.deepEqual(requests, [], 'Opening and appending must not run an analysis');
      assert.deepEqual(session.getSnapshot().draft!.plan.commands, [{
        actionId: ActionIds.ResearchReplayExperiment, parameters: { recordJson: original },
      }]);
      await press('e', 'Captured experiments retain their original file');
      await press('\r', 'Captured input:');
      assert(!test.output().includes('GAATTCAA'), 'The parameter review must keep embedded sequence bytes out of the terminal');
      await press('\u001b', 'embedded exact inputs and results');
      await press('c', 'Computed and recorded 1 steps');
      await waitFor(() => session.getSnapshot().busy === null);
      assert.equal(session.availableResults()!.provenance, 'recorded');
      assert.deepEqual(session.analysis(1), record);
      await press('r', 'Fresh numerical replay verified');
      await waitFor(() => session.getSnapshot().busy === null);
      assert.equal(session.availableResults()!.provenance, 'verified');
      assert.deepEqual(requests, ['record', 'inspect', 'replay-results']);
      await press('t', 'New command recording destination:');
      test.input(output); await new Promise(resolve => setTimeout(resolve, 30));
      await press('\r', 'Saved the accepted command recording');
      assert.equal((parseCommandTape(await readFile(output, 'utf8')).commands[0].parameters as { recordJson: string }).recordJson, original);
      assert.equal(await readFile(file, 'utf8'), original);
      assert.equal(genomes.getSnapshot().localCount, 0);
      assert.equal(genomes.getSnapshot().review, null);
      assert.equal(session.getSnapshot().experiment!.verified, null);
    } finally { test.ui.unmount(); session.cancel(); await genomes.close(); }
  });

  it('opens a selected workflow result directly as standalone evidence from results and field views', async () => {
    const f = await fixture(), requests: string[] = [];
    const session = new TerminalResearchSession({ run: (...args) => {
      requests.push(args[0].type); return runTerminalResearchWorker(...args);
    } });
    const genomes = new TerminalGenomeSession(null, f.imported.genomes);
    assert(await session.load(f.file)); assert(await session.replay());
    const before = session.getSnapshot(), archive = session.availableResults()!.json;
    const test = terminal(session, genomes, () => assert.fail('the workspace owns these keys'),
      () => assert.fail('opening evidence does not install source genomes'));
    const press = async (key: string, expected: string) => {
      const start = test.output().length; test.input(key);
      try { await waitFor(() => test.output().slice(start).includes(expected)); }
      catch (cause) { throw new Error('Expected selected-result stage: ' + expected + '. Last rendering: ' + test.output().slice(-1800), { cause }); }
    };
    try {
      await waitFor(test.ready); await press('v', 'Ordered results');
      const beforeRequests = [...requests];
      await press('\u001b[B', 'Selected 2/2');
      await press('b', 'Select an analysis execution');
      assert.equal(session.getSnapshot().experiment, null);
      assert.deepEqual(requests, beforeRequests);
      await press('\u001b[A', 'Selected 1/2');
      await press('b', 'Experiment integrity checked; numerical replay not run');
      assert.equal(session.getSnapshot().experiment!.record.resultId, session.analysis(1).resultId);
      assert.equal(session.getSnapshot().experiment!.verified, null);
      assert.deepEqual(requests, beforeRequests);
      await press('r', 'Standalone numerical replay verified');
      const verified = session.getSnapshot().experiment!.verified!;
      assert.equal(verified.record.resultId, session.analysis(1).resultId);
      await press('v', 'Ordered results');
      await press('\r', 'result fields');
      await press('b', 'Experiment integrity checked; numerical replay not run');
      assert.equal(session.getSnapshot().experiment!.record.resultId, verified.record.resultId);
      assert.equal(session.getSnapshot().experiment!.verified, null);
      assert.deepEqual(requests, [...beforeRequests, 'replay-experiment']);
      assert.strictEqual(session.getSnapshot().document, before.document);
      assert.strictEqual(session.getSnapshot().completedRun, before.completedRun);
      assert.equal(session.availableResults()!.json, archive);
      assert.equal(genomes.getSnapshot().review, null);
      assert(!test.output().includes('ATGAAACCCGGGTTTCAT'));
    } finally { test.ui.unmount(); session.cancel(); await genomes.close(); }
  });

  it('opens and verifies a standalone experiment through keyboard controls and exports original, verified and tabular evidence', async () => {
    const f = await fixture(), requests: string[] = [];
    const session = new TerminalResearchSession({ run: (...args) => {
      requests.push(args[0].type); return runTerminalResearchWorker(...args);
    } });
    const genomes = new TerminalGenomeSession(null, f.imported.genomes);
    assert(await session.load(f.file)); assert(await session.replay());
    assert(await session.createDraft('Unfinished workflow stays available', genomes.exportBundle(), f.view));
    const before = session.getSnapshot(), previousArchive = session.availableResults()!.json;
    const record = await createRestrictionDigestRecord('GAATTCAA', { enzymes: ['EcoRI'], topology: 'circular' },
      { accession: 'CIRCLE.PRIVATE', source: 'local' });
    const original = JSON.stringify(record) + '\n', file = join(f.directory, 'r q private experiment.json');
    await writeFile(file, original, { flag: 'wx', mode: 0o600 });
    let returns = 0;
    const test = terminal(session, genomes, () => { returns++; }, () => assert.fail('standalone experiments do not install sources'));
    const press = async (key: string, expected: string) => {
      const start = test.output().length; test.input(key);
      try { await waitFor(() => test.output().slice(start).includes(expected)); }
      catch (cause) { throw new Error('Expected standalone stage: ' + expected + '. Last rendering: ' + test.output().slice(-1800), { cause }); }
    };
    const exportFile = async (key: string, prompt: string, name: string) => {
      const destination = join(f.directory, name);
      await press(key, prompt);
      test.input(destination); await new Promise(resolve => setTimeout(resolve, 30));
      await press('\r', 'Saved ');
      await waitFor(() => session.getSnapshot().busy === null);
      return { destination, content: await readFile(destination, 'utf8') };
    };
    try {
      await waitFor(test.ready);
      const requestsBefore = [...requests];
      await press('o', 'Saved plan, workflow or complete archive path:');
      test.input(file); await new Promise(resolve => setTimeout(resolve, 30));
      assert.equal(returns, 0, 'printable filename letters cannot trigger workspace shortcuts');
      assert.strictEqual(session.getSnapshot().document, before.document);
      await press('\r', 'Experiment integrity checked; numerical replay not run');
      assert.deepEqual(requests, requestsBefore);
      assert.equal(session.getSnapshot().experiment!.verified, null);
      await press('w', 'Replay and verify this experiment first');
      assert.deepEqual(requests, requestsBefore);
      await press('\r', 'Captured source identities');
      assert(!test.output().includes('GAATTCAA'), 'source identity review must not print embedded genome bases');
      test.resize(18); await new Promise(resolve => setTimeout(resolve, 30));
      await press('\u001b[C', 'Lines 2');
      test.resize(30); await new Promise(resolve => setTimeout(resolve, 30));
      await press('\u001b', 'Standalone evidence');
      await press('\u001b[B', 'Selected 2/4');
      await press('\r', 'Definite forward-strand cut boundaries');
      await press('\u001b', 'Standalone evidence');

      const copied = await exportFile('e', 'New original experiment JSON destination:', 'original-experiment.json');
      assert.equal(copied.content, original);
      assert.deepEqual(requests, requestsBefore);
      await press('r', 'Standalone numerical replay verified');
      const verified = session.getSnapshot().experiment!.verified!;
      assert.deepEqual(verified.record.fields.cutSites.value, [1]);
      assert.deepEqual(verified.record.fields.fragments.value, [{ start: 1, end: 1, length: 8, wrapsOrigin: true }]);
      const complete = await exportFile('j', 'New verified experiment JSON destination:', 'verified-experiment.json');
      assert.equal(complete.content, serializeAnalysisRecord(record));
      const table = await exportFile('w', 'New verified experiment TSV destination:', 'verified-experiment.tsv');
      assert.deepEqual(table.content.trimEnd().split('\n').filter(line => !line.startsWith('#')),
        ['start_0based\tend_boundary\tlength_bp\twraps_origin', '1\t1\t8\ttrue']);
      assert.equal(session.getSnapshot().experiment!.json, original);
      assert.equal(await readFile(file, 'utf8'), original);
      await press('s', 'Recorded steps');
      assert.strictEqual(session.getSnapshot().document, before.document);
      assert.strictEqual(session.getSnapshot().completedRun, before.completedRun);
      assert.strictEqual(session.getSnapshot().draft, before.draft);
      assert.equal(session.availableResults()!.json, previousArchive);
      await press('u', 'Standalone evidence');
      assert.strictEqual(session.getSnapshot().experiment!.verified, verified);
      assert.equal(genomes.getSnapshot().localCount, 1);
      assert.equal(genomes.getSnapshot().review, null);
      assert.equal(returns, 0);
    } finally { test.ui.unmount(); session.cancel(); await genomes.close(); }
  });

  it('cancels standalone verification with Escape and ignores a late response after returning to the explorer', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'phage-ink-standalone-owner-'));
    const record = await createRestrictionDigestRecord('GAATTCAA', { enzymes: ['EcoRI'], topology: 'circular' });
    const file = join(directory, 'digest.json'); await writeFile(file, serializeAnalysisRecord(record), { flag: 'wx' });
    let hold = false, ready = false, deliver!: () => void, returns = 0;
    const session = new TerminalResearchSession({ run: async (...args) => {
      const response = await runTerminalResearchWorker(...args);
      if (hold && args[0].type === 'replay-experiment') {
        ready = true; return new Promise(resolve => { deliver = () => resolve(response); });
      }
      return response;
    } });
    const genomes = new TerminalGenomeSession(null, []);
    assert(await session.load(file)); assert(await session.replayExperiment());
    const accepted = session.getSnapshot().experiment;
    const test = terminal(session, genomes, () => { returns++; }, () => assert.fail('standalone verification cannot import genomes'));
    try {
      await waitFor(test.ready);
      test.input('u'); await waitFor(() => test.output().includes('Standalone evidence'));
      hold = true; test.input('r'); await waitFor(() => ready && session.getSnapshot().busy === 'replaying');
      test.input('\u001b'); await waitFor(() => session.getSnapshot().busy === null);
      assert.equal(returns, 0);
      assert.strictEqual(session.getSnapshot().experiment, accepted);
      test.input('\u001b'); await waitFor(() => returns === 1);
      deliver(); await new Promise(resolve => setTimeout(resolve, 30));
      assert.strictEqual(session.getSnapshot().experiment, accepted);
      assert.equal(session.getSnapshot().error, null);
      assert.equal(genomes.getSnapshot().localCount, 0);
      assert.equal(session.getSnapshot().document, null);
    } finally { test.ui.unmount(); session.cancel(); await genomes.close(); }
  });

  it('authors and edits a non-B DNA scan from captured sequence, then records and verifies its complete evidence', async () => {
    const imported = await importLocalGenomes({ name: 'non-b.fa', text: '>private-motif\n' + 'G'.repeat(25) + '\n' });
    const genomes = new TerminalGenomeSession(null, imported.genomes), session = new TerminalResearchSession();
    assert(await session.createDraft('Non-B DNA keyboard journey', genomes.exportBundle()));
    const test = terminal(session, genomes, () => assert.fail('the editor owns its keys'), () => assert.fail('drafting cannot install inputs'));
    const press = async (key: string, expected: string) => {
      const start = test.output().length; test.input(key);
      try { await waitFor(() => test.output().slice(start).includes(expected)); }
      catch (cause) { throw new Error('Expected non-B terminal stage: ' + expected + '. Last rendering: ' + test.output().slice(-1600), { cause }); }
    };
    const acceptSettings = async () => {
      for (const next of ['G4 minimum score', 'Z-DNA window', 'Z-DNA minimum score',
        'Inverted-repeat minimum stem', 'Inverted-repeat maximum stem', 'Inverted-repeat maximum loop',
        'Inverted-repeat maximum mismatches', 'Inverted-repeat minimum score', '[I] Add']) await press('\r', next);
    };
    try {
      await waitFor(test.ready); await press('i', 'Choose a workflow action');
      // The new action is appended, preserving existing keyboard menu indices.
      for (let position = 0; position < 14; position++) { test.input('\u001b[B'); await new Promise(resolve => setTimeout(resolve, 20)); }
      await press('\r', 'Choose a captured source genome'); await press('\r', 'G4 window (');
      await acceptSettings();
      const contentId = imported.genomes[0].phage.localGenome!.contentId;
      assert.deepEqual(session.getSnapshot().draft!.plan.commands, [{
        actionId: ActionIds.OverlayNonBDNA, parameters: analysisJson(researchNonBParameters(contentId)),
      }]);
      assert.equal(session.getSnapshot().document, null); assert.equal(session.availableResults(), null);
      await press('e', 'Choose a workflow action'); await press('\r', 'Choose a captured source genome'); await press('\r', 'G4 window (');
      test.input('\u007f'); await new Promise(resolve => setTimeout(resolve, 10));
      test.input('\u007f'); await new Promise(resolve => setTimeout(resolve, 10));
      test.input('5'); await new Promise(resolve => setTimeout(resolve, 20));
      await acceptSettings();
      assert.deepEqual(session.getSnapshot().draft!.plan.commands[0].parameters,
        analysisJson(researchNonBParameters(contentId, { g4Window: 5 })));
      test.input('c'); await waitFor(() => !session.getSnapshot().busy && !!(session.getSnapshot().document || session.getSnapshot().error));
      assert.equal(session.getSnapshot().error, null);
      const fresh = await replayNonBDNARecord(JSON.stringify(session.analysis(1)));
      assert.equal(fresh.request.options.g4Window, 5);
      assert.equal(fresh.request.sequence, 'G'.repeat(25));
      assert.deepEqual(fresh.analysis.structures.map(row => ({ type: row.type, start: row.start, end: row.end, score: row.score })),
        [{ type: 'G4', start: 0, end: 24, score: 4 }]);
      const archive = session.availableResults()!.json;
      assert.equal(session.availableResults()?.provenance, 'recorded');
      test.input('r'); await waitFor(() => !session.getSnapshot().busy && !!(session.getSnapshot().completedRun || session.getSnapshot().error));
      assert.equal(session.getSnapshot().error, null); assert.equal(session.availableResults()?.provenance, 'verified');
      assert.equal(session.availableResults()!.json, archive);
      assert.equal(genomes.getSnapshot().localCount, 1); assert.equal(genomes.getSnapshot().review, null);

      // A plan's own exported result must also work in the standalone workspace.
      const directory = await mkdtemp(join(tmpdir(), 'phage-ink-non-b-replay-'));
      const source = join(directory, 'non-b-experiment.json'), destination = join(directory, 'non-b-motifs.tsv');
      const original = JSON.stringify(session.analysis(1)) + '\n';
      await writeFile(source, original, { flag: 'wx', mode: 0o600 });
      const before = session.getSnapshot();
      await press('o', 'Saved plan, workflow or complete archive path:');
      test.input(source); await new Promise(resolve => setTimeout(resolve, 30));
      await press('\r', 'Experiment integrity checked; numerical replay not run');
      assert.equal(session.getSnapshot().experiment!.verified, null);
      await press('r', 'Standalone numerical replay verified');
      assert.equal(session.getSnapshot().experiment!.verified!.record.resultId, fresh.record.resultId);
      await press('w', 'New verified experiment TSV destination:');
      test.input(destination); await new Promise(resolve => setTimeout(resolve, 30));
      await press('\r', 'Saved '); await waitFor(() => session.getSnapshot().busy === null);
      assert.equal(await readFile(destination, 'utf8'), exportNonBDNATsv(fresh.record));
      assert.equal(await readFile(source, 'utf8'), original);
      assert.equal(session.getSnapshot().experiment!.json, original);
      assert.strictEqual(session.getSnapshot().document, before.document);
      assert.strictEqual(session.getSnapshot().draft, before.draft);
      assert.strictEqual(session.getSnapshot().completedRun, before.completedRun);
      assert.equal(session.availableResults()!.json, archive);
      assert(!test.output().includes('G'.repeat(25)), 'standalone controls must not print the embedded private sequence');
    } finally { test.ui.unmount(); session.cancel(); await genomes.close(); }
  });

  it('authors and reopens ordered annotation synteny, then records and verifies the same evidence', async () => {
    const source = (name: string, labels: string[]) => `LOCUS       ${name} 60 bp DNA linear\nACCESSION   ${name}\nFEATURES             Location/Qualifiers\n`
      + labels.map((label, index) => `     CDS             ${index * 20 + 1}..${index * 20 + 10}\n                     /product="${label}"\n`).join('')
      + `ORIGIN\n        1 ${'acgt'.repeat(15)}\n//\n`;
    const imported = await importLocalGenomes({ name: 'ordered-annotations.gb',
      text: source('query', ['capsid', 'terminase', 'lysin']) + source('reference', ['lysin', 'terminase', 'capsid']) });
    const genomes = new TerminalGenomeSession(null, imported.genomes), session = new TerminalResearchSession();
    assert(await session.createDraft('Annotation synteny keyboard journey', genomes.exportBundle()));
    const test = terminal(session, genomes, () => assert.fail('the editor owns its keys'), () => assert.fail('drafting cannot install sources'));
    const press = async (key: string, expected: string) => {
      const start = test.output().length; test.input(key);
      try { await waitFor(() => test.output().slice(start).includes(expected)); }
      catch (cause) { throw new Error(`Expected terminal stage: ${expected}. Last rendering: ${test.output().slice(-1600)}`, { cause }); }
    };
    const down = async () => { test.input('\u001b[B'); await new Promise(resolve => setTimeout(resolve, 20)); };
    try {
      await waitFor(test.ready); await press('i', 'Choose a workflow action');
      for (let position = 0; position < 13; position++) await down();
      await press('\r', 'Choose a captured source genome');
      await press('\r', 'Choose the ordered comparison genome');
      assert(test.output().includes('Use query annotations again (explicit two-input control)'));
      await down(); await down(); await press('\r', '[I] Add');
      const step = structuredClone(session.getSnapshot().draft!.plan.commands[0]);
      assert.equal(step.actionId, ActionIds.OverlaySynteny);
      assert.deepEqual(step.parameters, analysisJson({ contentId: imported.genomes[0].phage.localGenome!.contentId,
        comparisonContentId: imported.genomes[1].phage.localGenome!.contentId, settings: SYNTENY_EXPERIMENT_PARAMETERS }));
      assert.equal(session.getSnapshot().document, null); assert.equal(session.availableResults(), null);
      await press('e', 'Choose a workflow action'); await press('\r', 'Choose a captured source genome');
      await press('\r', 'Choose the ordered comparison genome'); await press('\r', '[I] Add');
      assert.deepEqual(session.getSnapshot().draft!.plan.commands, [step]);
      test.input('c'); await waitFor(() => !session.getSnapshot().busy && !!(session.getSnapshot().document || session.getSnapshot().error));
      assert.equal(session.getSnapshot().error, null);
      const experiment = await replaySyntenyExperiment(JSON.stringify(session.analysis(1)));
      assert.deepEqual(experiment.result.heatmap.values, [0, 0, 1, 0, 1, 0, 1, 0, 0]);
      assert.equal(experiment.result.blocksBp[0].orientation, 'reverse');
      assert.deepEqual(experiment.input.genesReference.map(row => row.product), ['lysin', 'terminase', 'capsid']);
      const archive = session.availableResults()!.json;
      assert.equal(session.availableResults()?.provenance, 'recorded');
      test.input('r'); await waitFor(() => !session.getSnapshot().busy && !!(session.getSnapshot().completedRun || session.getSnapshot().error));
      assert.equal(session.getSnapshot().error, null); assert.equal(session.availableResults()?.provenance, 'verified');
      assert.equal(session.availableResults()!.json, archive);
      assert.equal(genomes.getSnapshot().localCount, 2); assert.equal(genomes.getSnapshot().review, null);
      assert(!test.output().includes(imported.genomes[0].sequence));
    } finally { test.ui.unmount(); session.cancel(); await genomes.close(); }
  });

  it('authors and edits a complete ordered genome comparison, then records and verifies the same evidence', async () => {
    const imported = await importLocalGenomes({ name: 'ordered.fa', text: '>A\nAAAACCCC\n>B\nAAAATCCCC\n' });
    const genomes = new TerminalGenomeSession(null, imported.genomes), session = new TerminalResearchSession();
    assert(await session.createDraft('Ordered comparison keyboard journey', genomes.exportBundle()));
    const test = terminal(session, genomes, () => assert.fail('owned editors cannot leave the workspace'), () => assert.fail('drafting does not install inputs'));
    const press = async (key: string, expected: string) => {
      const start = test.output().length; test.input(key);
      try { await waitFor(() => test.output().slice(start).includes(expected)); }
      catch (cause) { throw new Error(`Expected terminal stage: ${expected}. Last rendering: ${test.output().slice(-1600)}`, { cause }); }
    };
    const down = async () => { test.input('\u001b[B'); await new Promise(resolve => setTimeout(resolve, 20)); };
    const replace = async (before: string, after: string) => {
      for (const _character of before) { test.input('\u007f'); await new Promise(resolve => setTimeout(resolve, 10)); }
      test.input(after); await new Promise(resolve => setTimeout(resolve, 20));
    };
    try {
      await waitFor(test.ready); await press('i', 'Choose a workflow action');
      for (let position = 0; position < 12; position++) await down();
      await press('\r', 'Choose a captured source genome');
      await press('\r', 'Choose the ordered comparison genome');
      assert(test.output().includes('explicit two-input control'));
      await down(); await down(); await press('\r', 'Distinct k-mer sizes');
      await replace('3,5,7,11', '1,2'); await press('\r', 'Exact edit-distance limit');
      await replace('10000', '100'); await press('\r', 'Sampled edit window (');
      await replace('1000', '8'); await press('\r', 'Sampled edit window count');
      await replace('20', '1'); await press('\r', '[I] Add');
      const step = structuredClone(session.getSnapshot().draft!.plan.commands[0]);
      assert.equal(step.actionId, ActionIds.OverlayComparison);
      assert.deepEqual(step.parameters as unknown as ResearchComparisonParameters, {
        contentId: imported.genomes[0].phage.localGenome!.contentId,
        comparisonContentId: imported.genomes[1].phage.localGenome!.contentId,
        options: { kmerSizes: [1, 2], maxEditDistanceLength: 100, editDistanceWindowSize: 8, editDistanceWindowCount: 1 },
      });
      assert.equal(session.getSnapshot().document, null); assert.equal(session.availableResults(), null);
      // Reopening a saved step preserves both ordered sources and all settings.
      await press('e', 'Choose a workflow action'); await press('\r', 'Choose a captured source genome');
      await press('\r', 'Choose the ordered comparison genome'); await press('\r', 'Distinct k-mer sizes');
      await press('\r', 'Exact edit-distance limit'); await press('\r', 'Sampled edit window (');
      await press('\r', 'Sampled edit window count'); await press('\r', '[I] Add');
      assert.deepEqual(session.getSnapshot().draft!.plan.commands, [step]);
      test.input('c'); await waitFor(() => !session.getSnapshot().busy && !!(session.getSnapshot().document || session.getSnapshot().error));
      assert.equal(session.getSnapshot().error, null);
      const experiment = await replayGenomeComparisonExperiment(JSON.stringify(session.analysis(1)));
      assert.equal(experiment.genomeA.sequence, 'AAAACCCC'); assert.equal(experiment.genomeB.sequence, 'AAAATCCCC');
      assert.equal(experiment.result.editDistance.levenshteinDistance, 1);
      assert.deepEqual([experiment.result.editDistance.insertions, experiment.result.editDistance.deletions, experiment.result.editDistance.substitutions], [1, 0, 0]);
      assert.equal(session.availableResults()?.provenance, 'recorded');
      const archive = session.availableResults()!.json;
      test.input('r'); await waitFor(() => !session.getSnapshot().busy && !!(session.getSnapshot().completedRun || session.getSnapshot().error));
      assert.equal(session.getSnapshot().error, null); assert.equal(session.availableResults()?.provenance, 'verified');
      assert.equal(session.availableResults()!.json, archive);
      assert.equal(genomes.getSnapshot().localCount, 2); assert.equal(genomes.getSnapshot().review, null);
      assert(!test.output().includes(imported.genomes[1].sequence), 'forms and accepted-run summaries do not print private genomes');
    } finally { test.ui.unmount(); session.cancel(); await genomes.close(); }
  });

  it('saves unfinished work, reopens and edits it without installing inputs, then records, verifies and explicitly forks a recording', async () => {
    const f = await fixture(), author = new TerminalResearchSession();
    const originalGenomes = new TerminalGenomeSession(null, f.imported.genomes);
    assert(await author.createDraft('Saved keyboard experiment', originalGenomes.exportBundle()));
    author.setStep({ actionId: ActionIds.OverlayGCSkew, parameters: { contentId: f.view.contentId, windowSize: 4, stepSize: 4 } });
    const planFile = join(f.directory, 'unfinished keyboard plan.json');
    const first = terminal(author, originalGenomes, () => assert.fail('the export form owns shortcut letters'), () => assert.fail('saving cannot install inputs'));
    try {
      await waitFor(first.ready);
      first.input('p'); await waitFor(() => first.output().includes('New declarative plan destination:'));
      first.input(planFile); await new Promise(resolve => setTimeout(resolve, 20)); first.input('\r');
      await waitFor(() => author.getSnapshot().notice?.startsWith('Saved the declarative') ?? false);
      assert.equal(author.getSnapshot().document, null, 'saving an unfinished draft must not compute it');
    } finally { first.ui.unmount(); author.cancel(); await originalGenomes.close(); }
    const original = await readFile(planFile, 'utf8'), saved = parseCommandPlan(original), calls: string[] = [];
    const session = new TerminalResearchSession({ run: (...args) => { calls.push(args[0].type); return runTerminalResearchWorker(...args); } });
    const genomes = new TerminalGenomeSession(null, []);
    let returned = 0;
    const test = terminal(session, genomes, () => { returned++; }, () => assert.fail('opening or forking cannot stage inputs'));
    const press = async (key: string, expected: string) => {
      const start = test.output().length; test.input(key);
      try { await waitFor(() => test.output().slice(start).includes(expected)); }
      catch (cause) { throw new Error(`Expected terminal stage: ${expected}. Last rendering: ${test.output().slice(-1600)}`, { cause }); }
    };
    const enterText = async (value: string) => { test.input(value); await new Promise(resolve => setTimeout(resolve, 20)); test.input('\r'); };
    const open = async (file: string) => { await press('o', 'Saved plan, workflow or complete archive path:'); await enterText(file); };
    try {
      await waitFor(test.ready);
      await open(planFile);
      await waitFor(() => !!session.getSnapshot().draft && !session.getSnapshot().busy);
      await waitFor(() => test.output().includes('Draft: Saved keyboard experiment'));
      assert.deepEqual(session.getSnapshot().draft!.plan, saved); assert.deepEqual(calls, []);
      assert.equal(session.getSnapshot().document, null); assert.equal(session.availableResults(), null);
      await press('e', 'Choose a workflow action'); await press('\r', 'Choose a captured source genome');
      await press('\r', 'Window size (bases)');
      test.input('\u007f'); await new Promise(resolve => setTimeout(resolve, 10));
      test.input('6'); await new Promise(resolve => setTimeout(resolve, 20)); await press('\r', 'Step size (bases)');
      test.input('\u007f'); await new Promise(resolve => setTimeout(resolve, 10));
      test.input('6'); await new Promise(resolve => setTimeout(resolve, 20)); await press('\r', '[I] Add');
      const revised = session.getSnapshot().draft!;
      assert.deepEqual(revised.plan.commands[0].parameters, { contentId: f.view.contentId, windowSize: 6, stepSize: 6 });
      assert.deepEqual(revised.plan.context, saved.context); assert.deepEqual(calls, []);
      const revisedFile = join(f.directory, 'revised keyboard plan.json');
      await press('p', 'New declarative plan destination:'); await enterText(revisedFile);
      await waitFor(() => session.getSnapshot().notice?.startsWith('Saved the declarative') ?? false);
      assert.deepEqual(parseCommandPlan(await readFile(revisedFile, 'utf8')), revised.plan);
      assert.equal(await readFile(planFile, 'utf8'), original);
      test.input('c'); await waitFor(() => !!session.getSnapshot().document && !session.getSnapshot().busy);
      const windows = session.analysis(1).fields.windows.value as unknown as GCSkewWindow[];
      assert.deepEqual(windows.map(row => [row.g, row.c, row.skew]), [[1, 0, 1], [3, 3, 0], [0, 1, -1]]);
      assert.equal(session.availableResults()?.provenance, 'recorded');
      const baseline = session.availableResults()!.json;
      test.input('r'); await waitFor(() => !!session.getSnapshot().completedRun && !session.getSnapshot().busy);
      assert.equal(session.availableResults()?.provenance, 'verified'); assert.equal(session.availableResults()!.json, baseline);

      await open(f.file);
      await waitFor(() => session.getSnapshot().document?.tapeJson === f.tape && !session.getSnapshot().busy);
      const inspected = session.getSnapshot().document, beforeFork = calls.length;
      assert.strictEqual(session.getSnapshot().draft, revised);
      await press('f', 'New draft name for the inspected recording:'); await enterText('A discarded copy');
      await waitFor(() => !!session.getSnapshot().pendingDraft && !session.getSnapshot().busy);
      await waitFor(() => test.output().includes('Replace the current editable draft?'));
      test.input('q'); test.input('c'); await new Promise(resolve => setTimeout(resolve, 30));
      assert.equal(returned, 0); assert.equal(calls.length, beforeFork);
      await press('n', 'Draft: Saved keyboard experiment');
      assert.strictEqual(session.getSnapshot().draft, revised); assert.equal(session.getSnapshot().pendingDraft, null);
      await press('f', 'New draft name for the inspected recording:'); await enterText('Accepted alternate experiment');
      await waitFor(() => !!session.getSnapshot().pendingDraft && !session.getSnapshot().busy);
      await press('y', 'Draft: Accepted alternate experiment');
      const fork = session.getSnapshot().draft!, tape = parseCommandTape(f.tape);
      assert.equal(calls.length, beforeFork, 'forking and confirming only copy validated input values');
      assert.deepEqual(fork.plan.context, tape.context);
      assert.deepEqual(fork.plan.commands, tape.commands.map(({ actionId, parameters }) => ({ actionId, parameters })));
      assert.strictEqual(session.getSnapshot().document, inspected); assert.equal(session.getSnapshot().completedRun, null);
      assert.equal(session.availableResults(), null, 'an unexecuted fork is not a completed result');

      const invalid = join(f.directory, 'invalid keyboard plan.json');
      await writeFile(invalid, JSON.stringify({ ...fork.plan, commands: [{ ...fork.plan.commands[0], expected: {} }] }), { flag: 'wx', mode: 0o600 });
      await open(invalid); await waitFor(() => !!session.getSnapshot().error && !session.getSnapshot().busy);
      assert.strictEqual(session.getSnapshot().draft, fork); assert.strictEqual(session.getSnapshot().document, inspected);
      assert.equal(session.getSnapshot().pendingDraft, null);
      await press('\u001b', '[I] Add');
      assert.equal(returned, 0); assert.equal(genomes.getSnapshot().localCount, 0); assert.equal(genomes.getSnapshot().review, null);
      assert(!test.output().includes(f.imported.genomes[0].sequence), 'reopening shows metadata, never private source bases');
    } finally { test.ui.unmount(); session.cancel(); await genomes.close(); }
  });

  it('cancels an outstanding saved-plan read through Escape without allowing late parsing to replace new keyboard edits', async () => {
    const f = await fixture(), genomes = new TerminalGenomeSession(null, []);
    let held = false, parsing = false, release!: (value: GenomeImportResult) => void;
    const gate = new Promise<GenomeImportResult>(resolve => { release = resolve; });
    const session = new TerminalResearchSession({ parseBundle: (content, signal) => {
      if (held) { parsing = true; return gate; }
      return loadTerminalGenomeBundle(content, signal);
    }, run: async () => { throw new Error('Opening or cancelling cannot compute a draft.'); } });
    assert(await session.createDraft('Keep editing after cancellation', exportLocalGenomeBundle(f.imported.genomes)));
    session.setStep({ actionId: ActionIds.OverlayGCSkew, parameters: { contentId: f.view.contentId, windowSize: 4, stepSize: 4 } });
    const file = join(f.directory, 'delayed draft.json');
    assert(await session.save(file, 'plan'));
    let returned = 0;
    const test = terminal(session, genomes, () => { returned++; }, () => assert.fail('cancelled reads never stage inputs'));
    const press = async (key: string, expected: string) => {
      const start = test.output().length; test.input(key); await waitFor(() => test.output().slice(start).includes(expected));
    };
    try {
      await waitFor(test.ready); await press('o', 'Saved plan, workflow or complete archive path:');
      test.input(file); await new Promise(resolve => setTimeout(resolve, 20)); held = true; test.input('\r');
      await waitFor(() => parsing && session.getSnapshot().busy === 'reading');
      test.input('\u001b'); await waitFor(() => !session.getSnapshot().busy);
      assert.equal(returned, 0);
      await press('\u001b', 'Recorded steps'); await press('d', 'Draft: Keep editing after cancellation');
      test.input('x'); await waitFor(() => session.getSnapshot().draft!.plan.commands.length === 0);
      const edited = session.getSnapshot().draft;
      release(f.imported); await new Promise(resolve => setTimeout(resolve, 30));
      assert.strictEqual(session.getSnapshot().draft, edited); assert.equal(session.getSnapshot().pendingDraft, null);
      assert.equal(session.getSnapshot().document, null); assert.equal(session.getSnapshot().busy, null);
      assert.equal(returned, 0); assert.equal(genomes.getSnapshot().review, null); assert.equal(genomes.getSnapshot().localCount, 0);
    } finally { release(f.imported); test.ui.unmount(); session.cancel(); await genomes.close(); }
  });

  it('reopens the reference-backed editor for imported commands without exposing private inputs or changing their method', async () => {
    const f = await fixture(), genomes = new TerminalGenomeSession(null, []);
    const referenceText = JSON.stringify({ format: 'phage-explorer-codon-reference', version: 1,
      name: 'Count fixture', organism: 'Synthetic fixture', geneticCode: 1,
      source: { citation: 'PRIVATE_REFERENCE_INPUT_TEXT', version: 'fixture-1' }, counts: { AAA: 3, AAG: 1 } });
    const step = { actionId: ActionIds.OverlayCodonAdaptation,
      parameters: analysisJson(researchReferenceCodonParameters(f.view.contentId, referenceText, [f.view.geneId], 0.5)) };
    const file = join(f.directory, 'captured reference plan.json');
    await writeFile(file, serializeCommandPlan({ format: 'phage-explorer-command-plan', version: 1, name: 'Preserved reference method',
      context: { bundle: exportLocalGenomeBundle(f.imported.genomes) }, commands: [step] }), { flag: 'wx', mode: 0o600 });
    const session = new TerminalResearchSession({ run: async () => { throw new Error('Reviewing a saved plan cannot run analyses.'); } });
    const test = terminal(session, genomes, () => assert.fail('owned forms cannot leave'), () => assert.fail('opening never stages inputs'));
    const press = async (key: string, expected: string) => {
      const start = test.output().length; test.input(key); await waitFor(() => test.output().slice(start).includes(expected));
    };
    try {
      await waitFor(test.ready); await press('o', 'Saved plan, workflow or complete archive path:');
      test.input(file); await new Promise(resolve => setTimeout(resolve, 20)); test.input('\r');
      await waitFor(() => !!session.getSnapshot().draft && !session.getSnapshot().busy);
      await waitFor(() => test.output().includes('CDS statistics + captured reference CAI'));
      await press('\r', 'Captured reference:');
      assert(!test.output().includes('PRIVATE_REFERENCE_INPUT_TEXT'));
      await press('\u001b', '[I] Add');
      await press('e', 'Choose a workflow action');
      await press('\r', 'Choose a captured reference-analysis query');
      await press('\r', 'Enter keeps the embedded reference');
      await press('\r', 'Choose CDS for reference-relative CAI');
      assert(test.output().includes('[x] joined'));
      await press('\r', 'Choose the explicit zero-count policy');
      await press('\r', '[I] Add');
      assert.deepEqual(session.getSnapshot().draft!.plan.commands, [step]);
      const saved = join(f.directory, 'preserved reference export.json');
      assert(await session.save(saved, 'plan'));
      assert.deepEqual(parseCommandPlan(await readFile(saved, 'utf8')).commands, [step]);
      assert.equal(session.getSnapshot().document, null); assert.equal(session.availableResults(), null);
      assert.equal(genomes.getSnapshot().localCount, 0); assert(!test.output().includes('PRIVATE_REFERENCE_INPUT_TEXT'));
    } finally { test.ui.unmount(); session.cancel(); await genomes.close(); }
  });

  it('authors both reference methods from the action menu and reopens, forks and edits their embedded inputs without changing accepted evidence', async () => {
    const coding = (await importLocalGenomes({ name: 'coding.gb', text:
      'LOCUS       CODING 12 bp DNA linear\nACCESSION   CODING\nFEATURES             Location/Qualifiers\n'
      + '     CDS             1..12\n                     /gene="alpha"\n                     /transl_table=11\n'
      + 'ORIGIN\n        1 ATGGCTGCCTAA\n//\n' })).genomes[0];
    const spacer = 'ACGTACGATCGTTAACCGTA', query = 'GG' + spacer + 'AGGTT';
    const target = (await importLocalGenomes({ name: 'target.fa', text: '>TARGET\n' + query })).genomes[0];
    const referenceText = JSON.stringify({ format: 'phage-explorer-codon-reference', version: 1,
      name: 'Alanine counts', organism: 'Synthetic control', geneticCode: 11,
      source: { citation: 'PRIVATE_CODON_REFERENCE_MARKER', version: '1' }, counts: { GCT: 4, GCC: 1, GCA: 0, GCG: 0 } });
    const libraryText = JSON.stringify({ format: 'phage-explorer-spacer-library', version: 1, name: 'Explicit sequence controls',
      source: { kind: 'local', reference: 'PRIVATE_SPACER_REFERENCE_MARKER', version: '1', license: 'CC0', scope: 'Two control hosts' },
      hosts: [{ id: 'positive', name: 'Supplied spacer', strain: 'fixture', accession: 'HOST1' },
        { id: 'empty', name: 'No supplied spacers', strain: 'fixture', accession: 'HOST2' }],
      spacers: [{ id: 'guide1', hostId: 'positive', arrayAccession: 'ARRAY1', sequence: spacer, system: null,
        target: 'DNA', orientation: 'guide-equivalent', pam: { side: '3prime', motif: 'NGG', reference: 'Explicit motif' },
        seed: { start: 0, end: 8, maxMismatches: 0, reference: 'Explicit interval' } }] });
    const directory = await mkdtemp(join(tmpdir(), 'phage-parent-reference-'));
    const referenceFile = join(directory, 'quite explicit codon reference.json'), libraryFile = join(directory, 'quite explicit spacer library.json');
    const planFile = join(directory, 'mixed reference plan.json'), archiveFile = join(directory, 'mixed reference archive.json');
    await writeFile(referenceFile, referenceText, { flag: 'wx', mode: 0o600 });
    await writeFile(libraryFile, libraryText, { flag: 'wx', mode: 0o600 });
    const calls: string[] = [], session = new TerminalResearchSession({ run: (...args) => {
      calls.push(args[0].type); return runTerminalResearchWorker(...args);
    } });
    const genomes = new TerminalGenomeSession(null, [coding, target]);
    assert(await session.createDraft('Mixed reference keyboard experiment', genomes.exportBundle()));
    // The two codon methods deliberately share an action ID. Both must retain
    // their own editors and command shapes through saved-plan and archive flows.
    const illustrative = { actionId: ActionIds.OverlayCodonAdaptation,
      parameters: { contentId: coding.phage.localGenome!.contentId, geneId: coding.phage.genes[0].id } };
    session.setStep(illustrative);
    let returned = 0;
    const test = terminal(session, genomes, () => { returned++; }, () => assert.fail('reference authoring never installs inputs'));
    const press = async (key: string, expected: string) => {
      const start = test.output().length; test.input(key);
      try { await waitFor(() => test.output().slice(start).includes(expected)); }
      catch (cause) { throw new Error(`Expected reference workflow stage: ${expected}. Last rendering: ${test.output().slice(-1600)}`, { cause }); }
    };
    const down = async () => { test.input('\u001b[B'); await new Promise(resolve => setTimeout(resolve, 20)); };
    const enterText = async (value: string) => { test.input(value); await new Promise(resolve => setTimeout(resolve, 20)); test.input('\r'); };
    const method = async (index: number) => {
      await press('i', 'Choose a workflow action');
      for (let position = 0; position < index; position++) await down();
      await press('\r', 'Choose a captured reference-analysis query');
    };
    const editReference = async (changePolicy: boolean) => {
      await press('e', 'Choose a workflow action'); await press('\r', 'Choose a captured reference-analysis query');
      await press('\r', 'Enter keeps the embedded reference'); await press('\r', 'Choose CDS for reference-relative CAI');
      await press('\r', 'Choose the explicit zero-count policy');
      if (changePolicy) { test.input('\u001b[A'); await new Promise(resolve => setTimeout(resolve, 20)); }
      await press('\r', '[I] Add');
    };
    const editSpacer = async (emptyHost: boolean) => {
      await press('e', 'Choose a workflow action'); await press('\r', 'Choose a captured reference-analysis query');
      await press('\r', 'Enter keeps the embedded reference'); await press('\r', 'Choose reference-library hosts');
      if (emptyHost) await down();
      await press('\r', 'Choose spacer-search topology'); await press('\r', 'Maximum spacer mismatches');
      await press('\r', '[I] Add');
    };
    try {
      await waitFor(test.ready);
      await method(9); test.input('q'); await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(returned, 0, 'the reference source editor owns parent shortcut letters');
      await press('\r', 'Load a codon reference or source corpus'); await enterText(referenceFile);
      await waitFor(() => test.output().includes('Choose CDS for reference-relative CAI'));
      await down(); await press(' ', '[x] alpha'); await press('\r', 'Choose the explicit zero-count policy');
      await down(); await press('\r', '[I] Add');
      const codons = session.getSnapshot().draft!.plan.commands[1].parameters as unknown as ResearchReferenceCodonParameters;
      assert.equal(codons.referenceText, referenceText); assert.equal(codons.zeroCountReplacement, 0.5);
      assert.deepEqual(codons.geneIds, [coding.phage.genes[0].id]);
      await method(10); await down(); await press('\r', 'Load a sourced spacer library'); await enterText(libraryFile);
      await waitFor(() => test.output().includes('Choose reference-library hosts'));
      await down(); await press('\r', 'Choose spacer-search topology');
      await down(); await press('\r', 'Maximum spacer mismatches'); await press('\r', '[I] Add');
      const spacers = session.getSnapshot().draft!.plan.commands[2].parameters as unknown as ResearchSpacerParameters;
      assert.equal(spacers.contentId, target.phage.localGenome!.contentId); assert.equal(spacers.libraryText, libraryText);
      assert.equal(spacers.hostId, 'positive'); assert.equal(spacers.topology, 'linear'); assert.equal(spacers.maxMismatches, 0);
      assert.deepEqual(calls, []); assert.equal(session.availableResults(), null);
      await press('\r', 'Captured reference:'); await press('\u001b', '[I] Add');
      await press('p', 'New declarative plan destination:'); await enterText(planFile);
      await waitFor(() => session.getSnapshot().notice?.startsWith('Saved the declarative') ?? false);
      const savedPlan = parseCommandPlan(await readFile(planFile, 'utf8'));
      await writeFile(referenceFile, '{}'); await writeFile(libraryFile, '{}');
      test.input('c'); await waitFor(() => !!session.getSnapshot().document && !session.getSnapshot().busy);
      assert.equal(session.analysis(2).fields.pooledCai.value, 0.5);
      const hits = session.analysis(3).fields.matches.value as unknown as ReferenceSpacerHit[];
      assert(hits.some(hit => hit.start === 2 && hit.end === 22 && hit.strand === '+' && hit.protospacer === spacer
        && hit.pam.status === 'matched' && hit.seed.status === 'matched'));
      const recorded = session.getSnapshot().document, acceptedResults = session.availableResults()!.json;
      await press('a', 'New complete archive destination:'); await enterText(archiveFile);
      await waitFor(() => session.getSnapshot().notice?.startsWith('Saved the complete') ?? false);

      const beforeOpen = calls.length;
      await press('o', 'Saved plan, workflow or complete archive path:'); await enterText(planFile);
      await waitFor(() => !!session.getSnapshot().pendingDraft && !session.getSnapshot().busy);
      await press('y', 'Draft: Mixed reference keyboard experiment');
      assert.equal(calls.length, beforeOpen); assert.deepEqual(session.getSnapshot().draft!.plan, savedPlan);
      assert.strictEqual(session.getSnapshot().document, recorded); assert.equal(session.availableResults()?.provenance, 'recorded');
      await press('e', 'Choose a workflow action'); await press('\r', 'Choose a captured source genome');
      await press('\r', 'Choose a captured feature'); await press('\r', '[I] Add');
      assert.deepEqual(session.getSnapshot().draft!.plan.commands[0], illustrative);
      await down(); await editReference(true);
      assert.equal((session.getSnapshot().draft!.plan.commands[1].parameters as unknown as ResearchReferenceCodonParameters).zeroCountReplacement, 0);
      await down(); await editSpacer(true);
      assert.equal((session.getSnapshot().draft!.plan.commands[2].parameters as unknown as ResearchSpacerParameters).hostId, 'empty');
      assert.equal(session.availableResults()!.json, acceptedResults); assert.equal(calls.length, beforeOpen);

      await press('o', 'Saved plan, workflow or complete archive path:'); await enterText(archiveFile);
      await waitFor(() => session.availableResults()?.provenance === 'loaded' && !session.getSnapshot().busy);
      const inspected = session.getSnapshot().document, beforeFork = calls.length;
      await press('f', 'New draft name for the inspected recording:'); await enterText('Forked reference experiment');
      await waitFor(() => !!session.getSnapshot().pendingDraft && !session.getSnapshot().busy);
      await press('y', 'Draft: Forked reference experiment');
      assert.equal(calls.length, beforeFork); assert.strictEqual(session.getSnapshot().document, inspected);
      assert.deepEqual(session.getSnapshot().draft!.plan.commands, savedPlan.commands);
      assert.equal(session.availableResults()?.provenance, 'loaded'); assert.equal(session.availableResults()!.json, acceptedResults);
      await down(); await press('\r', 'Captured reference:'); await press('\u001b', '[I] Add');
      await editReference(false); await down(); await editSpacer(true);
      assert.equal(session.availableResults()?.provenance, 'loaded'); assert.equal(calls.length, beforeFork);
      test.input('c'); await waitFor(() => session.availableResults()?.provenance === 'recorded' && !session.getSnapshot().busy);
      assert.deepEqual(session.analysis(3).fields.matches.value, []);
      assert.equal((session.analysis(3).fields.coverage.value as Record<string, unknown>).status, 'no-spacer-data');
      const baseline = session.availableResults()!.json;
      test.input('r'); await waitFor(() => session.availableResults()?.provenance === 'verified' && !session.getSnapshot().busy);
      assert.equal(session.availableResults()!.json, baseline);
      const exported = join(directory, 'edited embedded references.json');
      assert(await session.save(exported, 'plan'));
      const editedPlan = parseCommandPlan(await readFile(exported, 'utf8'));
      assert.equal((editedPlan.commands[1].parameters as unknown as ResearchReferenceCodonParameters).referenceText, referenceText);
      assert.equal((editedPlan.commands[2].parameters as unknown as ResearchSpacerParameters).libraryText, libraryText);
      for (const privateText of [coding.sequence, query, spacer, 'PRIVATE_CODON_REFERENCE_MARKER', 'PRIVATE_SPACER_REFERENCE_MARKER']) {
        assert(!test.output().includes(privateText), 'workflow forms and parameter previews must not print private reference inputs');
      }
      assert.equal(returned, 0); assert.equal(genomes.getSnapshot().review, null); assert.equal(genomes.getSnapshot().localCount, 2);
    } finally { test.ui.unmount(); session.cancel(); await genomes.close(); }
  });

  it('authors and edits RNA transcript intervals and mosaic panels through the keyboard, then records and verifies both results', async () => {
    const f = await fixture();
    const references = (await importLocalGenomes({ name: 'reference-panel.fa', text: '>query\nAAAC\n>reference\nAAGT\n' })).genomes;
    const genomes = new TerminalGenomeSession(null, [...f.imported.genomes, ...references]), session = new TerminalResearchSession();
    assert(await session.createDraft('RNA and reference panel keyboard journey', genomes.exportBundle()));
    const test = terminal(session, genomes, () => assert.fail('owned editors cannot leave the workspace'), () => assert.fail('drafts do not install inputs'));
    const press = async (key: string, expected: string) => {
      const start = test.output().length; test.input(key);
      try { await waitFor(() => test.output().slice(start).includes(expected)); }
      catch (cause) { throw new Error(`Expected terminal stage: ${expected}. Last rendering: ${test.output().slice(-1600)}`, { cause }); }
    };
    const down = async () => { test.input('\u001b[B'); await new Promise(resolve => setTimeout(resolve, 20)); };
    const replace = async (before: string, after: string) => {
      for (const _character of before) { test.input('\u007f'); await new Promise(resolve => setTimeout(resolve, 10)); }
      test.input(after); await new Promise(resolve => setTimeout(resolve, 20));
    };
    const method = async (index: number, title: string) => {
      await press('i', 'Choose a workflow action');
      for (let position = 0; position < index; position++) await down();
      await press('\r', title);
    };
    try {
      await waitFor(test.ready);
      await method(7, 'Choose a captured source genome');
      await press('\r', 'Choose a captured feature');
      await down(); await press('\r', 'RNA start (1-based, inclusive)');
      assert(test.output().includes('RNA source: 12 bases'));
      assert(test.output().includes('extracted CDS transcript coordinates'));
      await press('\r', 'RNA end (inclusive'); await press('\r', 'RNA window (1–240 bases)');
      await press('\r', 'RNA step (1–6000 bases)'); await press('\r', 'Minimum intervening loop');
      await replace('3', '0'); await press('\r', 'Allow GU wobble pairs');
      await replace('yes', 'no'); await press('\r', 'Include descriptive synonymous');
      await press('\r', '[I] Add');
      assert.equal(session.getSnapshot().draft!.plan.commands.length, 1);
      const rnaStep = structuredClone(session.getSnapshot().draft!.plan.commands[0]);
      const rna = rnaStep.parameters as unknown as ResearchRNAParameters;
      assert.equal(rnaStep.actionId, ActionIds.OverlayRNAStructure);
      assert.deepEqual(rna, { contentId: f.view.contentId, geneId: f.view.geneId, start: 0, end: 12, strand: '+',
        options: { windowSize: 12, stepSize: 12, minLoopSize: 0, allowWobble: false, frame: 0, includeSynonymousStress: false } });
      assert.equal(session.getSnapshot().document, null);
      // Editing retains the exact selected transcript, coordinates and every setting.
      await press('e', 'Choose a workflow action'); await press('\r', 'Choose a captured source genome');
      await press('\r', 'Choose a captured feature'); await press('\r', 'RNA start (1-based, inclusive)');
      await press('\r', 'RNA end (inclusive'); await press('\r', 'RNA window (1–240 bases)');
      await press('\r', 'RNA step (1–6000 bases)'); await press('\r', 'Minimum intervening loop');
      await press('\r', 'Allow GU wobble pairs'); await press('\r', 'Include descriptive synonymous'); await press('\r', '[I] Add');
      assert.deepEqual(session.getSnapshot().draft!.plan.commands, [rnaStep]);

      await method(8, 'Choose the captured mosaic query');
      await down(); await press('\r', 'Choose captured references');
      assert(test.output().includes('explicit no-reference control'));
      await down(); await press(' ', '1 references');
      await press('\r', 'Canonical k-mer length'); await replace('5', '2');
      await press('\r', 'Mosaic window'); await replace('2000', '199');
      await press('\r', 'Mosaic step'); await replace('1000', '100');
      await press('\r', 'Minimum Jaccard similarity'); await replace('0.05', '0');
      await press('\r', 'Maximum references to compare'); await press('\r', 'Retained candidates per window');
      await press('\r', 'values are not silently enlarged');
      assert.equal(session.getSnapshot().draft!.plan.commands.length, 1, 'an undersized window cannot be silently normalized into a saved command');
      for (const title of ['Maximum references to compare', 'Minimum Jaccard similarity', 'Mosaic step', 'Mosaic window']) await press('\u001b[Z', title);
      await replace('199', '200'); await press('\r', 'Mosaic step'); await press('\r', 'Minimum Jaccard similarity');
      await press('\r', 'Maximum references to compare'); await press('\r', 'Retained candidates per window'); await press('\r', '[I] Add');
      assert.equal(session.getSnapshot().draft!.plan.commands.length, 2);
      const mosaicStep = structuredClone(session.getSnapshot().draft!.plan.commands[1]);
      const mosaic = mosaicStep.parameters as unknown as ResearchMosaicParameters;
      assert.equal(mosaicStep.actionId, ActionIds.OverlayMosaicRadar);
      assert.equal(mosaic.queryContentId, references[0].phage.localGenome!.contentId);
      assert.deepEqual(mosaic.referenceContentIds, [references[1].phage.localGenome!.contentId]);
      assert.deepEqual(mosaic.options, { k: 2, window: 200, step: 100, minSimilarity: 0, maxReferences: 30, topN: 3 });
      await press('e', 'Choose a workflow action'); await press('\r', 'Choose the captured mosaic query');
      await press('\r', 'Choose captured references'); await press('\r', 'Canonical k-mer length');
      for (const title of ['Mosaic window', 'Mosaic step', 'Minimum Jaccard similarity', 'Maximum references to compare', 'Retained candidates per window', '[I] Add']) await press('\r', title);
      assert.deepEqual(session.getSnapshot().draft!.plan.commands, [rnaStep, mosaicStep]);
      assert.equal(session.getSnapshot().document, null); assert.equal(session.availableResults(), null);
      test.input('c');
      try { await waitFor(() => !!session.getSnapshot().document && !session.getSnapshot().busy); }
      catch (cause) {
        const { busy, error, progress } = session.getSnapshot();
        throw new Error(`Recording did not complete: ${JSON.stringify({ busy, error, progress })}. Last rendering: ${test.output().slice(-1600)}`, { cause });
      }
      const rnaResult = await replayRNAStructureRecord(JSON.stringify(session.analysis(1)));
      assert.equal(rnaResult.request.sequence, 'ATGAAATTTCAT'); assert.equal(rnaResult.analysis.windows[0].pairCount, 6);
      assert.equal(mosaicResultFromRecord(session.analysis(2)).windows[0].score, 2 / 3);
      assert.equal(session.availableResults()?.provenance, 'recorded');
      const baseline = session.availableResults()!.json;
      test.input('r'); await waitFor(() => !!session.getSnapshot().completedRun && !session.getSnapshot().busy);
      assert.equal(session.availableResults()?.provenance, 'verified'); assert.equal(session.availableResults()!.json, baseline);
      assert.equal(genomes.getSnapshot().localCount, 3); assert.equal(genomes.getSnapshot().review, null);
      assert(!test.output().includes(f.imported.genomes[0].sequence), 'forms and completed-run summaries do not print private genomes');
    } finally { test.ui.unmount(); session.cancel(); await genomes.close(); }
  });

  it('authors and edits captured inputs, records a baseline, exports every format, and independently verifies it', async () => {
    const f = await fixture();
    const second = await importLocalGenomes({ name: 'comparison.fa', text: '>comparison\nACGTACGTACGTACGTACGTACGT' });
    const genomes = new TerminalGenomeSession(null, [...f.imported.genomes, ...second.genomes]);
    const session = new TerminalResearchSession();
    let returned = 0;
    const currentView: ResearchView = { ...f.view };
    const test = terminal(session, genomes, () => { returned++; }, () => assert.fail('authoring cannot install genomes'), () => currentView);
    const press = async (key: string, expected: string) => {
      const start = test.output().length; test.input(key);
      await waitFor(() => test.output().slice(start).includes(expected));
    };
    const replace = async (before: string, value: string) => {
      for (const _character of before) { test.input('\u007f'); await new Promise(resolve => setTimeout(resolve, 10)); }
      test.input(value); await new Promise(resolve => setTimeout(resolve, 20));
    };
    try {
      await waitFor(test.ready);
      await press('n', 'New workflow draft name:');
      test.input('quite explicit research'); await new Promise(resolve => setTimeout(resolve, 30)); test.input('\r');
      await waitFor(() => !!session.getSnapshot().draft && !session.getSnapshot().busy);
      await waitFor(() => test.output().includes('Draft: quite explicit research'));
      assert.equal(returned, 0, 'draft names own shortcut letters');
      assert.equal(session.getSnapshot().document, null);
      assert.deepEqual(session.getSnapshot().draft!.initialView, f.view);
      currentView.scrollPosition = 0;

      await press('i', 'Choose a workflow action');
      test.input('\u001b[B'); await new Promise(resolve => setTimeout(resolve, 20));
      await press('\r', 'Choose a captured source genome');
      await press('\r', 'Window size (bases)');
      await replace('18', '4'); await press('\r', 'Step size (bases)');
      await replace('18', '4'); test.input('\r');
      await waitFor(() => session.getSnapshot().draft!.plan.commands.length === 2);
      await press('\r', 'Proposed command parameters');
      assert(test.output().includes('"windowSize": 4'));
      await press('\u001b', '[I] Add');
      test.input('['); await waitFor(() => session.getSnapshot().draft!.plan.commands[0].actionId === ActionIds.OverlayGCSkew);
      test.input(']'); await waitFor(() => session.getSnapshot().draft!.plan.commands[1].actionId === ActionIds.OverlayGCSkew);

      await press('e', 'Choose a workflow action');
      await press('\r', 'Choose a captured source genome');
      await press('\r', 'Window size (bases)');
      await replace('4', '6'); await press('\r', 'Step size (bases)');
      await replace('4', '3'); test.input('\r');
      await waitFor(() => (session.getSnapshot().draft!.plan.commands[1].parameters as Record<string, unknown>).windowSize === 6);
      assert.equal(session.getSnapshot().draft!.plan.commands.length, 2, 'editing replaces one selected command');

      await press('i', 'Choose a workflow action');
      for (let index = 0; index < 5; index++) { test.input('\u001b[B'); await new Promise(resolve => setTimeout(resolve, 10)); }
      await press('\r', 'Choose a captured source genome');
      await press('\r', 'Choose the ordered comparison genome');
      test.input('\u001b[B'); await new Promise(resolve => setTimeout(resolve, 10));
      test.input('\u001b[B'); await new Promise(resolve => setTimeout(resolve, 10));
      await press('\r', 'Display bins (1–256)');
      await replace('64', '8'); await press('\r', 'Comparison window');
      await replace('18', '4'); test.input('\r');
      await waitFor(() => session.getSnapshot().draft!.plan.commands.length === 3);
      assert.deepEqual(session.getSnapshot().draft!.plan.commands[2].parameters, {
        contentId: f.view.contentId, comparisonContentId: second.genomes[0].phage.localGenome!.contentId, bins: 8, window: 4,
      });
      await press('i', 'Choose a workflow action');
      test.input('q'); await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(returned, 0, 'an owned editor cannot trigger explorer shortcuts');
      await press('\u001b', '[I] Add');
      assert.equal(session.getSnapshot().draft!.plan.commands.length, 3);
      // Remove the captured navigation step through the keyboard. The original
      // view stays in the source snapshot; no accepted explorer state changes.
      test.input('\u001b[A'); await new Promise(resolve => setTimeout(resolve, 10));
      test.input('\u001b[A'); await new Promise(resolve => setTimeout(resolve, 10));
      test.input('x'); await waitFor(() => session.getSnapshot().draft!.plan.commands.length === 2);
      assert.equal(session.getSnapshot().draft!.plan.commands[0].actionId, ActionIds.OverlayGCSkew);
      assert.deepEqual(session.getSnapshot().draft!.initialView, f.view);

      const planFile = join(f.directory, 'new plan.json'), tapeFile = join(f.directory, 'new tape.json'), archiveFile = join(f.directory, 'new archive.json');
      await press('p', 'New declarative plan destination:');
      test.input(planFile); await new Promise(resolve => setTimeout(resolve, 20)); test.input('\r');
      await waitFor(() => session.getSnapshot().notice?.startsWith('Saved the declarative') ?? false);
      const plan = parseCommandPlan(await readFile(planFile, 'utf8'));
      assert.equal(plan.name, 'quite explicit research'); assert.equal(plan.commands.length, 2);
      assert(plan.commands.every(command => !Object.hasOwn(command, 'expected')));
      test.input('c'); await waitFor(() => !!session.getSnapshot().document && !session.getSnapshot().busy);
      assert.equal(session.availableResults()?.provenance, 'recorded');
      assert.equal(session.getSnapshot().completedRun, null);
      assert.equal(genomes.getSnapshot().review, null);
      await waitFor(() => test.output().includes('New computed baseline; independent replay not run'));
      assert.equal(session.analysis(1).method.id, 'sequence-gc-skew');
      assert.deepEqual(session.analysis(1).parameters, { windowSize: 6, stepSize: 3 });
      assert.equal(session.availableResults()!.archive.records.length, 2);
      await press('t', 'New command recording destination:');
      test.input(tapeFile); await new Promise(resolve => setTimeout(resolve, 20)); test.input('\r');
      await waitFor(() => session.getSnapshot().notice?.startsWith('Saved the accepted command') ?? false);
      assert.equal(parseCommandTape(await readFile(tapeFile, 'utf8')).commands.length, 2);
      await press('a', 'New complete archive destination:');
      test.input(archiveFile); await new Promise(resolve => setTimeout(resolve, 20)); test.input('\r');
      await waitFor(() => session.getSnapshot().notice?.startsWith('Saved the complete') ?? false);
      assert.equal((await parseWorkflowResults(await readFile(archiveFile, 'utf8'))).records.length, 2);
      test.input('r'); await waitFor(() => !!session.getSnapshot().completedRun && !session.getSnapshot().busy);
      assert.equal(session.availableResults()?.provenance, 'verified');
      assert.equal(session.getSnapshot().completedRun!.report.completed, 2);
      assert.equal(returned, 0); assert.equal(genomes.getSnapshot().localCount, 2);
    } finally { test.ui.unmount(); session.cancel(); await genomes.close(); }
  });

  it('offers captured CDS, exact-repeat and digest settings without running them while editing', async () => {
    const f = await fixture(), genomes = new TerminalGenomeSession(null, f.imported.genomes), session = new TerminalResearchSession();
    assert(await session.createDraft('Explicit methods', genomes.exportBundle(), f.view));
    const test = terminal(session, genomes, () => assert.fail('editing cannot leave the workspace'), () => assert.fail('editing cannot restore'));
    const press = async (key: string, expected: string) => {
      const start = test.output().length; test.input(key); await waitFor(() => test.output().slice(start).includes(expected));
    };
    const method = async (index: number) => {
      await press('i', 'Choose a workflow action');
      for (let position = 0; position < index; position++) { test.input('\u001b[B'); await new Promise(resolve => setTimeout(resolve, 10)); }
      await press('\r', 'Choose a captured source genome');
    };
    try {
      await waitFor(test.ready);
      await method(3); await press('\r', 'Choose a captured feature');
      assert(test.output().includes('Host-model scores remain illustrative'));
      test.input('\r'); await waitFor(() => session.getSnapshot().draft!.plan.commands.length === 2);
      assert.deepEqual(session.getSnapshot().draft!.plan.commands[1].parameters, { contentId: f.view.contentId, geneId: f.view.geneId });
      await method(2); await press('\r', 'Exact arm length');
      await press('\r', 'Maximum gap'); await press('\r', 'Maximum reported pairs'); await press('\r', 'Search topology');
      test.input('\r'); await waitFor(() => session.getSnapshot().draft!.plan.commands.length === 3);
      const repeat = session.getSnapshot().draft!.plan.commands[2].parameters as Record<string, unknown>;
      assert.equal(repeat.method, 'exact-pairs'); assert.equal(repeat.armLength, 18);
      assert.equal(repeat.topology, undefined, 'canonical v1 commands omit topology for the explicitly selected linear search');
      await method(4); await press('\r', 'Enzymes (exact names'); await press('\r', 'Molecule topology');
      test.input('\r'); await waitFor(() => session.getSnapshot().draft!.plan.commands.length === 4);
      const digest = session.getSnapshot().draft!.plan.commands[3].parameters as Record<string, unknown>;
      assert.deepEqual(digest.enzymes, ['BamHI', 'EcoRI']); assert.equal(digest.topology, 'linear');
      assert.equal(session.getSnapshot().document, null); assert.equal(session.availableResults(), null);
      assert.equal(genomes.getSnapshot().review, null);
    } finally { test.ui.unmount(); session.cancel(); await genomes.close(); }
  });

  it('authors and edits an annotated multi-genome comparison through keyboard controls, then records and verifies real variants', async () => {
    const reference = (await importLocalGenomes({ name: 'reference.gb',
      text: 'LOCUS       reference 18 bp DNA linear\nACCESSION   SAME\nFEATURES             Location/Qualifiers\n'
        + '     CDS             1..9\n                     /gene="first"\n'
        + '     CDS             10..18\n                     /gene="second"\n'
        + 'ORIGIN\n        1 ATGAAATAAATGAAATAA\n//\n' })).genomes[0];
    const query = (await importLocalGenomes({ name: 'query.fa', text: '>SAME\nATGAAGTAAATGAAGTAA\n' })).genomes[0];
    const wrong = (await importLocalGenomes({ name: 'unrelated.gb', text: reference.original.text.replace('reference', 'unrelated').replace('ATGAAATAAATGAAATAA', 'CCCCCCCCCCCCCCCCCC') })).genomes[0];
    const genomes = new TerminalGenomeSession(null, [reference, query, wrong]), session = new TerminalResearchSession();
    const ids = [reference, query].map(genome => genome.phage.localGenome!.contentId);
    assert(await session.createDraft('Graph keyboard experiment', genomes.exportBundle()));
    const test = terminal(session, genomes, () => assert.fail('the graph editor owns its shortcuts'), () => assert.fail('drafts never install genomes'));
    const press = async (key: string, expected: string) => {
      const start = test.output().length; test.input(key); await waitFor(() => test.output().slice(start).includes(expected));
    };
    const down = async () => { test.input('\u001b[B'); await new Promise(resolve => setTimeout(resolve, 20)); };
    const replace = async (before: string, after: string) => {
      for (const _character of before) { test.input('\u007f'); await new Promise(resolve => setTimeout(resolve, 10)); }
      test.input(after); await new Promise(resolve => setTimeout(resolve, 30));
    };
    try {
      await waitFor(test.ready);
      await press('i', 'Choose a workflow action');
      for (let index = 0; index < 6; index++) await down();
      await press('\r', 'Choose the captured reference genome');
      test.input('q'); await new Promise(resolve => setTimeout(resolve, 20));
      await press('\r', 'Choose comparison genomes');
      await press(' ', 'The selected reference stays');
      await press('\r', 'Select 2–24 distinct captured genomes');
      await down(); await press(' ', '2 selected genomes');
      const annotationStart = test.output().length;
      await press('\r', 'Choose exact-reference GenBank or GFF3 annotations');
      assert(!test.output().slice(annotationStart).includes('unrelated'), 'different annotation bases are never offered as a reference');
      await down(); await press('\r', 'Choose reference CDS');
      await down(); await press(' ', '[x] first');
      await down(); await press(' ', '[x] second');
      await press('\r', 'Choose the alignment method');
      await down(); await press('\r', 'Terminal gaps (missing or alleles)');
      await replace('missing', 'alleles'); await press('\r', 'Input normalization');
      await press('\r', 'Mismatch penalty'); await replace('4', '3');
      await press('\r', 'Gap-opening penalty'); await replace('6', '5');
      await press('\r', 'Gap-extension penalty'); test.input('\r');
      await waitFor(() => session.getSnapshot().draft!.plan.commands.length === 1);
      const step = structuredClone(session.getSnapshot().draft!.plan.commands[0]);
      const parameters = step.parameters as unknown as ResearchPangenomeParameters;
      assert.equal(step.actionId, ActionIds.OverlayPangenomeGraph);
      assert.deepEqual(parameters.contentIds, [...ids].sort());
      assert.deepEqual(parameters.annotation, { contentId: ids[0], geneIds: [1, 2] });
      assert.deepEqual(parameters.options, { referenceId: `local-${ids[0]}`, alignment: 'affine', terminalGaps: 'alleles',
        affinePenalties: { mismatch: 3, gapOpen: 5, gapExtend: 1 } });
      assert.equal(session.getSnapshot().document, null); assert.equal(session.availableResults(), null);
      await waitFor(() => test.output().includes('2 genomes; reference'));

      // Reopening the form preserves every selected source, CDS and penalty.
      await press('e', 'Choose a workflow action'); await press('\r', 'Choose the captured reference genome');
      await press('\r', 'Choose comparison genomes'); await press('\r', 'Choose exact-reference GenBank or GFF3 annotations');
      await press('\r', 'Choose reference CDS'); await press('\r', 'Choose the alignment method');
      await press('\r', 'Terminal gaps (missing or alleles)'); await press('\r', 'Input normalization');
      await press('\r', 'Mismatch penalty'); await press('\r', 'Gap-opening penalty');
      await press('\r', 'Gap-extension penalty'); await press('\r', '[I] Add');
      assert.deepEqual(session.getSnapshot().draft!.plan.commands, [step]);
      await press('i', 'Choose a workflow action');
      for (let index = 0; index < 6; index++) await down();
      await press('\r', 'Choose the captured reference genome'); await press('\u001b', '[I] Add');
      assert.deepEqual(session.getSnapshot().draft!.plan.commands, [step], 'discarding another editor does not change the saved draft');

      test.input('c'); await waitFor(() => !!session.getSnapshot().document && !session.getSnapshot().busy);
      const record = session.analysis(1), graph = await replayAlignmentPangenome(JSON.stringify(record));
      assert.deepEqual(graph.graph.variants.map(row => [row.referenceStart, row.reference, row.alternate]), [[5, 'A', 'G'], [14, 'A', 'G']]);
      assert.equal(graph.graph.diagnostics.affine!.pairs[0].score, 6);
      assert.equal(graph.cds!.consequences.length, 2);
      for (const consequence of graph.cds!.consequences) {
        assert.deepEqual(consequence.effects, ['synonymous']); assert.equal(consequence.queryProtein, 'MK*');
      }
      assert.equal(session.availableResults()?.provenance, 'recorded');
      const baseline = session.availableResults()!.json;
      test.input('r'); await waitFor(() => !!session.getSnapshot().completedRun && !session.getSnapshot().busy);
      assert.equal(session.availableResults()?.provenance, 'verified'); assert.equal(session.availableResults()!.json, baseline);
      assert(!test.output().includes(reference.sequence) && !test.output().includes(query.sequence), 'the interactive editor never prints private sequences');
      assert.equal(genomes.getSnapshot().review, null); assert.equal(genomes.getSnapshot().localCount, 3);
    } finally { test.ui.unmount(); session.cancel(); await genomes.close(); }
  });

  it('authors and edits a linked phylogeny with explicit homology and seed, then records and freshly replays its complete parent', async () => {
    const imported = await importLocalGenomes({ name: 'tree-taxa.fa', text: '>REF\nATGAAATAA\n>QUERY\nATGAAGTAA\n>THIRD\nATGAAATAG\n' });
    const genomes = new TerminalGenomeSession(null, imported.genomes), session = new TerminalResearchSession();
    const ids = imported.genomes.map(genome => genome.phage.localGenome!.contentId);
    assert(await session.createDraft('Keyboard linked phylogeny', genomes.exportBundle()));
    const test = terminal(session, genomes, () => assert.fail('the phylogeny editor owns shortcut letters'), () => assert.fail('drafting cannot install inputs'));
    const press = async (key: string, expected: string) => {
      const start = test.output().length; test.input(key); await waitFor(() => test.output().slice(start).includes(expected));
    };
    const down = async () => { test.input('\u001b[B'); await new Promise(resolve => setTimeout(resolve, 20)); };
    const replace = async (before: string, after: string) => {
      for (const _character of before) { test.input('\u007f'); await new Promise(resolve => setTimeout(resolve, 10)); }
      test.input(after); await new Promise(resolve => setTimeout(resolve, 30));
    };
    const homology = 'Synthetic CDS homology assessment; query and reference columns explicitly supplied';
    try {
      await waitFor(test.ready);
      await press('i', 'Choose a workflow action');
      for (let index = 0; index < 11; index++) await down();
      await press('\r', 'Pangenome-backed unrooted neighbor-joining phylogeny');
      await press('\r', 'Choose comparison genomes');
      await down(); await press(' ', '2 selected genomes');
      await press('\r', 'Select 3–24 distinct captured genomes');
      await down(); await press(' ', '3 selected genomes');
      await press('\r', 'Choose exact-reference GenBank or GFF3 annotations');
      await press('\r', 'Choose the alignment method');
      for (let index = 0; index < 3; index++) await down();
      await press('\r', 'Terminal gaps (missing or alleles)');
      await press('\r', 'Phylogeny name');
      await replace('Captured reference-backbone phylogeny', 'Terminal typed phylogeny');
      await press('\r', 'Why are these backbone columns homologous?');
      test.input(homology); await new Promise(resolve => setTimeout(resolve, 30));
      await press('\r', 'Distance model');
      await press('\r', 'Bootstrap replicates'); await replace('0', '20');
      await press('\r', 'Bootstrap block size');
      await press('\r', 'Deterministic bootstrap seed'); await replace('1', '42');
      await press('\r', 'Excluded alignment regions');
      await press('\r', '[I] Add');
      const step = structuredClone(session.getSnapshot().draft!.plan.commands[0]);
      assert.equal(step.actionId, ActionIds.OverlayPhylodynamics);
      const parameters = step.parameters as unknown as ResearchPhylogenyParameters;
      assert.equal(parameters.name, 'Terminal typed phylogeny');
      assert.equal(parameters.reference, homology);
      assert.deepEqual(parameters.options, { distance: 'p-distance', deletion: 'complete', bootstrap: 20, seed: 42 });
      assert.deepEqual(parameters.pangenome.contentIds, [...ids].sort());
      assert.deepEqual(parameters.pangenome.options, { referenceId: `local-${ids[0]}`, alignment: 'provided', terminalGaps: 'missing' });
      assert.equal(parameters.pangenome.annotation, null);
      assert.equal(session.getSnapshot().document, null);
      assert.equal(session.availableResults(), null);
      assert(test.output().includes('3 genomes; reference'));

      await press('e', 'Choose a workflow action'); await press('\r', 'Choose the captured reference genome');
      await press('\r', 'Choose comparison genomes'); await press('\r', 'Choose exact-reference GenBank or GFF3 annotations');
      await press('\r', 'Choose the alignment method'); await press('\r', 'Terminal gaps (missing or alleles)');
      await press('\r', 'Phylogeny name'); await press('\r', 'Why are these backbone columns homologous?');
      await press('\r', 'Distance model'); await press('\r', 'Bootstrap replicates');
      await press('\r', 'Bootstrap block size'); await press('\r', 'Deterministic bootstrap seed');
      await press('\r', 'Excluded alignment regions'); await press('\r', '[I] Add');
      assert.deepEqual(session.getSnapshot().draft!.plan.commands, [step], 'editing retains every parent and tree setting');

      test.input('c'); await waitFor(() => !session.getSnapshot().busy && (!!session.getSnapshot().document || !!session.getSnapshot().error));
      assert.equal(session.getSnapshot().error, null);
      const record = session.analysis(1), experiment = await replayAlignedPhylogenyExperiment(JSON.stringify(record));
      assert.deepEqual(experiment.options, parameters.options);
      assert.equal(experiment.pangenome!.source.reference, homology);
      assert.equal(experiment.result.usedSites, 9); assert.equal(experiment.result.bootstrap.completed, 20);
      const parent = await replayAlignmentPangenome(experiment.pangenome!.source.experiment);
      assert.equal(experiment.pangenome!.parentResultId, parent.record.resultId);
      assert.deepEqual(parent.graph.options, parameters.pangenome.options);
      const baseline = session.availableResults()!.json;
      test.input('r'); await waitFor(() => !!session.getSnapshot().completedRun && !session.getSnapshot().busy);
      assert.equal(session.availableResults()?.provenance, 'verified');
      assert.equal(session.availableResults()!.json, baseline);
      assert.equal(genomes.getSnapshot().review, null);
      assert(!test.output().includes(imported.genomes[0].sequence), 'the editor and result index never print private sequence input');
    } finally { test.ui.unmount(); session.cancel(); await genomes.close(); }
  }, 20000);

  it('preserves imported TN93 masks and block sampling through keyboard edits, recording and complete replay', async () => {
    // Columns 4 and 5 favor a competing split and are deliberately masked.
    // Column 14 is ambiguous. Retained column 6 alone distinguishes A/B from
    // C/D; the fixed first ACGT run keeps every bootstrap composition defined.
    const sequences = ['ACGTACACGTACGTNACGTACGT', 'ACGTGTACGTACGTNACGTACGT',
      'ACGTACGCGTACGTNACGTACGT', 'ACGTGTGCGTACGTNACGTACGT'];
    const imported = await importLocalGenomes({ name: 'masked-tree.fa',
      text: sequences.map((sequence, index) => `>${'ABCD'[index]}\n${sequence}\n`).join('') });
    const ids = imported.genomes.map(genome => genome.phage.localGenome!.contentId);
    const parameters = researchPhylogenyParameters(researchPangenomeParameters(ids,
      { referenceId: `local-${ids[0]}`, alignment: 'provided', terminalGaps: 'alleles' }),
    'Masked block control', 'Supplied synthetic homologous columns',
    { distance: 'tn93', bootstrap: 20, seed: 17, bootstrapBlockSize: 4, excludedRegions: [{ start: 4, end: 6 }] });
    const step = { actionId: ActionIds.OverlayPhylodynamics, parameters: analysisJson(parameters) };
    const content = serializeCommandPlan({ format: 'phage-explorer-command-plan', version: 1,
      name: 'Imported masked phylogeny', context: { bundle: exportLocalGenomeBundle(imported.genomes) }, commands: [step] });
    const baseline = await runTerminalResearchWorker({ type: 'record', content, captureResults: true }, new AbortController().signal);
    assert(baseline.type === 'recorded');
    const directory = await mkdtemp(join(tmpdir(), 'phage-ink-masked-tree-')), file = join(directory, 'plan.json');
    await writeFile(file, content, { flag: 'wx', mode: 0o600 });
    const genomes = new TerminalGenomeSession(null, imported.genomes), session = new TerminalResearchSession();
    assert(await session.load(file));
    const test = terminal(session, genomes, () => assert.fail('the editor owns input'), () => assert.fail('editing does not import genomes'));
    const press = async (key: string, expected: string) => {
      const start = test.output().length; test.input(key); await waitFor(() => test.output().slice(start).includes(expected));
      await new Promise(resolve => setTimeout(resolve, 20));
    };
    const replace = async (before: string, after: string) => {
      for (const _character of before) { test.input('\u007f'); await new Promise(resolve => setTimeout(resolve, 10)); }
      if (after) test.input(after);
      await new Promise(resolve => setTimeout(resolve, 30));
    };
    const openSettings = async () => {
      await press('e', 'Choose a workflow action');
      for (const label of ['Choose the captured reference genome', 'Choose comparison genomes',
        'Choose exact-reference GenBank or GFF3 annotations', 'Choose the alignment method',
        'Terminal gaps (missing or alleles)', 'Phylogeny name', 'Why are these backbone columns homologous?',
        'Distance model', 'Bootstrap replicates', 'Bootstrap block size']) await press('\r', label);
    };
    try {
      await waitFor(test.ready); await press('d', 'Draft:'); await openSettings();
      await press('\r', 'Deterministic bootstrap seed');
      await press('\r', 'Excluded alignment regions');
      await press('\r', '[I] Add');
      assert.deepEqual(session.getSnapshot().draft!.plan.commands, [step], 'a no-change edit retains the complete imported scientific policy');
      test.input('c'); await waitFor(() => !session.getSnapshot().busy && (!!session.getSnapshot().document || !!session.getSnapshot().error));
      assert.equal(session.getSnapshot().error, null);
      assert.equal(session.availableResults()!.json, baseline.allResultsJson);
      const experiment = await replayAlignedPhylogenyExperiment(serializeAnalysisRecord(session.analysis(1)));
      assert.deepEqual(experiment.options, parameters.options);
      assert.equal(experiment.record.method.version, '6.0.0');
      assert.deepEqual(experiment.pangenome!.retainedAlignmentColumns,
        [0, 1, 2, 3, 6, 7, 8, 9, 10, 11, 12, 13, 15, 16, 17, 18, 19, 20, 21, 22]);
      assert.equal(experiment.result.usedSites, 20);
      assert.deepEqual(experiment.result.blockResampling, { method: 'stratified-circular-block', coordinates: 'source-alignment',
        requestedBlockSize: 4, runs: [{ start: 0, end: 4, blockSize: 4 }, { start: 6, end: 14, blockSize: 4 }, { start: 15, end: 23, blockSize: 4 }],
        blocksPerReplicate: 5, truncatedBlocksPerReplicate: 0, fixedRuns: 1, fixedSites: 4 });
      const pair = experiment.result.tn93Comparisons!.find(pair => [pair.taxonA, pair.taxonB].includes(`local-${ids[0]}`)
        && [pair.taxonA, pair.taxonB].includes(`local-${ids[2]}`))!;
      assert.deepEqual(pair.pooledBaseCounts, { A: 9, C: 10, G: 11, T: 10 });
      assert.equal(pair.purineTransitions, 1);
      assert.equal(pair.pyrimidineTransitions, 0); assert.equal(pair.transversions, 0);
      // Five draws per replicate: one fixed run, two variable-run starts, two
      // invariant-run starts. At seed 17, draws 5r+2/5r+3 cover column 6 in
      // 15 of the 20 replicates (a start of 0, 5, 6 or 7 in the eight-site run).
      assert.deepEqual(experiment.result.bootstrap, { requested: 20, completed: 20, saturated: 0, missingComposition: 0, supportAvailable: true });
      assert.equal(experiment.result.splits.length, 1);
      assert.equal(experiment.result.splits[0].bootstrapCount, 15);
      assert.equal(experiment.result.splits[0].support, .75);
      const split = new Set(experiment.result.splits[0].side);
      assert([[ids[0], ids[1]], [ids[2], ids[3]]].some(group => group.every(id => split.has(`local-${id}`))));
      test.input('r'); await waitFor(() => !!session.getSnapshot().completedRun && !session.getSnapshot().busy);
      assert.equal(session.availableResults()!.json, baseline.allResultsJson);

      // Removing either policy is an explicit edit, never an effect of opening
      // the form. Invalid numeric or interval values leave the accepted draft.
      await press('d', 'Draft:'); await openSettings();
      await replace('4', '0'); await press('\r', 'Deterministic bootstrap seed');
      await press('\r', 'Excluded alignment regions');
      await press('\r', 'Bootstrap block size must be an integer');
      assert.deepEqual(session.getSnapshot().draft!.plan.commands, [step]);
      await press('\u001b[Z', 'Deterministic bootstrap seed');
      await press('\u001b[Z', 'Bootstrap block size'); await replace('0', '1');
      await press('\r', 'Deterministic bootstrap seed'); await press('\r', 'Excluded alignment regions');
      await replace('4:6', '6:4'); await press('\r', 'Excluded regions require nonempty');
      assert.deepEqual(session.getSnapshot().draft!.plan.commands, [step]);
      await replace('6:4', ''); await press('\r', '[I] Add');
      const changed = session.getSnapshot().draft!.plan.commands[0].parameters as unknown as ResearchPhylogenyParameters;
      assert.deepEqual(changed.options, { distance: 'tn93', deletion: 'complete', bootstrap: 20, seed: 17 });
      assert.equal(session.availableResults()!.json, baseline.allResultsJson, 'editing a draft preserves completed evidence');
    } finally { test.ui.unmount(); session.cancel(); await genomes.close(); }
  }, 20000);

  it('opens without filename shortcuts, replays, inspects and exports a result, then stages the final view', async () => {
    const previous = usePhageStore.getState(), f = await fixture();
    usePhageStore.setState({ phages: [], currentPhage: null, currentPhageIndex: 0, selectedGeneId: null });
    const session = new TerminalResearchSession(), genomes = new TerminalGenomeSession(null);
    let returned = 0, review = 0;
    const test = terminal(session, genomes, () => { returned++; }, () => { review++; });
    try {
      await waitFor(test.ready);
      test.input('o'); await waitFor(() => test.output().includes('Saved plan, workflow or complete archive path:'));
      test.input(f.file); await new Promise(resolve => setTimeout(resolve, 30));
      assert.equal(returned, 0); assert.equal(session.getSnapshot().completedRun, null);
      test.input('\r');
      await waitFor(() => session.getSnapshot().document !== null && session.getSnapshot().busy === null);
      await waitFor(() => test.output().includes('supported for terminal replay'));
      assert.equal(usePhageStore.getState().currentPhage, null);
      test.input('r');
      await waitFor(() => session.getSnapshot().completedRun !== null && session.getSnapshot().busy === null);
      await waitFor(() => test.output().includes('Ordered results'));
      assert.equal(session.entries()[1].analysis, null);
      assert.equal(genomes.getSnapshot().localCount, 0);
      test.input('\r'); await waitFor(() => test.output().includes('result fields'));
      assert(test.output().includes('sequence-gc-skew'));
      test.resize(18); await waitFor(() => test.output().includes('Lines 1–3'));
      test.input('e'); await waitFor(() => test.output().includes('New analysis destination (execution 1)'));
      test.input(f.output); await new Promise(resolve => setTimeout(resolve, 30)); test.input('\r');
      await waitFor(() => session.getSnapshot().notice?.startsWith('Saved the analysis') ?? false);
      assert.equal((await parseAnalysisRecord(await readFile(f.output, 'utf8'))).resultId, session.analysis(1).resultId);
      test.input('g'); await waitFor(() => review === 1);
      assert.equal(returned, 0); assert.equal(genomes.getSnapshot().localCount, 0);
      assert.equal(usePhageStore.getState().currentPhage, null);
      assert.equal(genomes.getSnapshot().reviewGeneId, f.view.geneId);
      assert.equal(await genomes.accept(false, installTerminalGenomes), true);
      const installed = usePhageStore.getState();
      assert.equal(installed.currentPhage?.localGenome?.contentId, f.view.contentId);
      assert.equal(installed.selectedGeneId, f.view.geneId);
      assert.equal(installed.viewMode, 'aa'); assert.equal(installed.readingFrame, -2); assert.equal(installed.scrollPosition, 3);
    } finally { test.ui.unmount(); session.cancel(); await genomes.close(); usePhageStore.setState(previous); }
  });

  it('Escape cancels an outstanding replay before a second Escape returns, and late work cannot publish', async () => {
    const f = await fixture(), genomes = new TerminalGenomeSession(null);
    let deliver!: (value: Awaited<ReturnType<typeof runTerminalResearchWorker>>) => void;
    let pending = false;
    const session = new TerminalResearchSession({ run: (...args) => {
      if (args[0].type === 'replay') { pending = true; return new Promise(resolve => { deliver = resolve; }); }
      return runTerminalResearchWorker(...args);
    } });
    assert(await session.load(f.file));
    let returned = 0;
    const test = terminal(session, genomes, () => { returned++; }, () => assert.fail('cancelled replay cannot stage inputs'));
    try {
      await waitFor(test.ready);
      test.input('r'); await waitFor(() => pending && session.getSnapshot().busy === 'replaying');
      test.input('\u001b'); await waitFor(() => session.getSnapshot().busy === null);
      assert.equal(returned, 0);
      deliver({ type: 'inspection', inspection: await inspectResearchTape(f.tape) });
      await new Promise(resolve => setTimeout(resolve, 30));
      assert.equal(session.getSnapshot().completedRun, null);
      assert.equal(genomes.getSnapshot().review, null);
      test.input('\u001b'); await waitFor(() => returned === 1);
    } finally { test.ui.unmount(); session.cancel(); await genomes.close(); }
  });
});
