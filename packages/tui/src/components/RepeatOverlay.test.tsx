import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { render } from 'ink';
import { usePhageStore } from '@phage-explorer/state';
import { createAnalysisRecord, importLocalGenomes, serializeAnalysisRecord, type SelectedCdsSource } from '@phage-explorer/core';
import { createExactRepeatRecord, replayExactRepeatRecord } from '../../../core/src/analysis/exact-repeat-pairs';
import { runTerminalResearchWorker, type TerminalWorker } from '../../../../scripts/research-workflow';
import { executeTerminalResearchRequest, terminalExactRepeatRequestSha256, type TerminalResearchRequest,
  type TerminalResearchResult } from '../research-replay.worker';
import { TerminalGenomeSession } from '../local-genome-session';
import { LocalGenomeApp } from './LocalGenomeApp';
import { RepeatOverlay, captureRepeatSource } from './RepeatOverlay';

const pause = () => new Promise(resolve => setTimeout(resolve, 20));
async function waitFor(predicate: () => boolean, diagnostic: () => string = () => '') {
  const end = Date.now() + 3000;
  while (!predicate()) {
    if (Date.now() > end) throw new Error('Repeat terminal did not reach expected state.\n' + diagnostic().slice(-2500));
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
async function source(sequence = 'A'.repeat(24), name = 'repeat_fixture', topology = 'linear'): Promise<SelectedCdsSource> {
  const imported = await importLocalGenomes({ name: 'repeat.fa', text: '>' + name + ' [topology=' + topology + ']\n' + sequence + '\n' });
  return { owner: {}, sequence: imported.genomes[0].sequence, phage: { ...imported.genomes[0].phage, id: 42 } };
}
function terminal(element: React.ReactElement) {
  let output = '', last = '', ready = false;
  const stdout = Object.assign(new Writable({ write(chunk, _encoding, done) {
    last = stripVTControlCharacters(chunk.toString()); output += last; done();
  } }), { columns: 100, rows: 30 });
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() { ready = true; }, ref() {}, unref() {} });
  const ui = render(element, { stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream,
    stderr: stdout as unknown as NodeJS.WriteStream, debug: true, patchConsole: false, exitOnCtrlC: false });
  return { ui, stdout, input: (value: string) => stdin.write(value), output: () => output, last: () => last, ready: () => ready };
}
function resetStore() {
  usePhageStore.setState({ phages: [], currentPhage: null, currentPhageIndex: 0, selectedGeneId: null,
    experienceLevel: 'novice', overlays: [], overlayData: {}, error: null, isLoadingPhage: false,
    quitConfirmPending: false, show3DModel: false, model3DFullscreen: false, diffEnabled: false,
    viewMode: 'dna', readingFrame: 0, scrollPosition: 0 });
}
async function form(test: ReturnType<typeof terminal>, key: string, prompt: string, value: string) {
  test.input(key); await waitFor(() => test.last().includes(prompt), test.output);
  test.input(value); await pause(); test.input('\r');
}
const request = (sequence = 'ACGTNNACGTACGT'): Extract<TerminalResearchRequest, { type: 'analyze-exact-repeat-source' }> => ({
  type: 'analyze-exact-repeat-source',
  content: JSON.stringify({ sequence, accession: 'EXACT.1', source: 'catalog', topology: 'unknown' }),
  options: { armLength: 4, maxGap: 20, maxPairs: 2000, topology: 'linear' },
});
class ReplyWorker extends EventEmitter {
  constructor(private reply: TerminalResearchResult) { super(); }
  postMessage() { queueMicrotask(() => this.emit('message', this.reply)); }
  terminate() { return Promise.resolve(0); }
}

describe('live terminal exact repeat sources and workers', () => {
  it('uses real native computation with independent pairs and preserves catalog identity, topology and full source', async () => {
    const value = await runTerminalResearchWorker(request(), new AbortController().signal);
    assert.equal(value.type, 'exact-repeats-analyzed');
    if (value.type !== 'exact-repeats-analyzed') throw new Error('Wrong reply');
    const record = await replayExactRepeatRecord(value.recordJson);
    assert.equal(record.inputs[0].source, 'catalog'); assert.equal(record.inputs[0].accession, 'EXACT.1');
    assert.equal(record.inputs[0].data, 'ACGTNNACGTACGT');
    assert.deepEqual((record.fields.pairs.value as Array<{ type: string; leftStart: number; rightStart: number }>).map(p => [p.type, p.leftStart, p.rightStart]),
      [['direct', 0, 6], ['inverted', 0, 6], ['direct', 0, 10], ['direct', 6, 10], ['inverted', 0, 10], ['inverted', 6, 10]]);
    const circular = request('GA' + 'N'.repeat(4) + 'ACGA' + 'N'.repeat(8) + 'AC');
    circular.options.topology = 'circular';
    const wrapped = await runTerminalResearchWorker(circular, new AbortController().signal);
    assert.equal(wrapped.type, 'exact-repeats-analyzed');
    if (wrapped.type !== 'exact-repeats-analyzed') throw new Error('Wrong reply');
    const saved = await replayExactRepeatRecord(wrapped.recordJson);
    assert.deepEqual(saved.fields.pairs.value, [{ type: 'direct', leftStart: 18, leftEnd: 22, rightStart: 6, rightEnd: 10, gap: 4 }]);
    assert.equal(saved.method.version, '2');
  });

  it('rejects incomplete sources, contradictory topology, cancelled work and substituted worker evidence', async () => {
    const selected = await source();
    await assert.rejects(captureRepeatSource({ ...selected, sequence: 'A' }, new AbortController().signal), /complete/);
    await assert.rejects(captureRepeatSource({ ...selected, sequence: 'C'.repeat(24) }, new AbortController().signal), /fingerprint/);
    const conflict = request(); conflict.content = JSON.stringify({ ...JSON.parse(conflict.content), topology: 'linear' });
    conflict.options.topology = 'circular';
    await assert.rejects(runTerminalResearchWorker(conflict, new AbortController().signal), /conflicts/);
    const controller = new AbortController(); controller.abort();
    await assert.rejects(runTerminalResearchWorker(request(), controller.signal));
    const different = await createExactRepeatRecord('T'.repeat(14), request().options, { accession: 'EXACT.1', source: 'catalog' });
    const fake: TerminalResearchResult = { type: 'exact-repeats-analyzed',
      inputFileSha256: createHash('sha256').update(request().content).digest('hex'),
      requestSha256: terminalExactRepeatRequestSha256(request()), recordJson: serializeAnalysisRecord(different) };
    await assert.rejects(runTerminalResearchWorker(request(), new AbortController().signal, undefined,
      () => new ReplyWorker(fake) as unknown as TerminalWorker), /differs from the captured sequence/);
    const valid = await createExactRepeatRecord('ACGTNNACGTACGT', request().options, { accession: 'EXACT.1', source: 'catalog' });
    const malformedSearch = await createAnalysisRecord({ ...valid, fields: { ...valid.fields,
      search: { ...valid.fields.search, value: null } } });
    const malformedPair = await createAnalysisRecord({ ...valid, fields: { ...valid.fields,
      pairs: { ...valid.fields.pairs, value: [{ type: 'direct', leftStart: -1, leftEnd: 3, rightStart: 6, rightEnd: 10, gap: 3 }] } } });
    for (const malformed of [malformedSearch, malformedPair]) {
      await assert.rejects(runTerminalResearchWorker(request(), new AbortController().signal, undefined,
        () => new ReplyWorker({ ...fake, recordJson: serializeAnalysisRecord(malformed) }) as unknown as TerminalWorker),
      /bounded result structure/, 'hash-valid malformed data cannot reach repeat rendering or navigation');
    }
  });
});

describe('terminal repeat controls, export, replay and ownership', () => {
  it('imports through the app, discovers the novice command, pages all results and exports accepted evidence', async () => {
    const previous = usePhageStore.getState(), directory = await mkdtemp(join(tmpdir(), 'phage-repeat-ui-'));
    const inputPath = join(directory, 'private repeats.fa'); await writeFile(inputPath, '>repeat_fixture [topology=linear]\n' + 'A'.repeat(24) + '\n');
    const session = new TerminalGenomeSession(null); resetStore();
    const test = terminal(<LocalGenomeApp session={session} initiallyOpen />);
    try {
      await waitFor(test.ready); test.input('i');
      await waitFor(() => test.last().includes('FASTA, GenBank, GFF3 or portable bundle path'), test.output);
      test.input(inputPath); await pause(); test.input('\r');
      await waitFor(() => !!session.getSnapshot().review && !session.getSnapshot().busy, test.output); test.input('\r');
      await waitFor(() => !!usePhageStore.getState().currentPhage && !usePhageStore.getState().isLoadingPhage
        && !!usePhageStore.getState().overlayData.tropism, test.output);
      test.input(':'); await waitFor(() => test.last().includes('COMMAND PALETTE'), test.output);
      test.input('Exact repeat'); await pause(); test.input('\r');
      await waitFor(() => test.last().includes('45 pairs') && test.last().includes('COMPLETE for accepted'), test.output);
      assert.equal(usePhageStore.getState().experienceLevel, 'novice');
      test.input('r'); await waitFor(() => !usePhageStore.getState().overlays.includes('repeats'), test.output);
      test.input('R'); await waitFor(() => test.last().includes('45 pairs'), test.output);
      assert.equal(usePhageStore.getState().experienceLevel, 'novice', 'the advertised R shortcut works without promotion');
      test.stdout.columns = 80; test.stdout.rows = 24; test.stdout.emit('resize'); await pause();
      assert(test.last().split('\n').every(row => row.length <= 80), 'controls and evidence fit 80 columns');
      test.input('\u001b[6~'); test.input('\u001b[6~'); await pause();
      assert.match(test.last(), /> 21\. direct/, 'inspection reaches beyond the old first twelve hits');
      await form(test, 'l', 'Edit maxPairs:', '2');
      await waitFor(() => test.last().includes('draft not applied'), test.output);
      const fullPath = join(directory, 'accepted full.tsv');
      await form(test, 't', 'New repeat TSV destination:', fullPath);
      await waitFor(() => test.last().includes('Saved complete repeat TSV'), test.output);
      assert.equal((await readFile(fullPath, 'utf8')).split('\n').filter(row => row.startsWith('direct\t')).length, 45,
        'editing controls does not relabel or truncate the accepted export');
      test.input(' '); await waitFor(() => test.last().includes('2 pairs') && test.last().includes('TRUNCATED'), test.output);
      const savedPath = join(directory, 'limited evidence.json');
      await form(test, 'j', 'New repeat JSON destination:', savedPath);
      await waitFor(() => test.last().includes('Saved complete repeat JSON'), test.output);
      const saved = await replayExactRepeatRecord(await readFile(savedPath, 'utf8'));
      assert.equal((saved.fields.pairs.value as unknown[]).length, 2);
      assert.equal((saved.fields.search.value as { complete: boolean }).complete, false);
      assert.equal((await stat(savedPath)).mode & 0o777, 0o600);
      await form(test, 'j', 'New repeat JSON destination:', savedPath);
      await waitFor(() => /EEXIST|exist/i.test(test.last()), test.output);
      assert.deepEqual(await replayExactRepeatRecord(await readFile(savedPath, 'utf8')), saved);
      test.input('\u001b'); await waitFor(() => test.last().includes('2 pairs'), test.output);
      await form(test, 'i', 'Saved repeat JSON path:', savedPath);
      await waitFor(() => test.last().includes('freshly replayed'), test.output);
      test.input('c'); await waitFor(() => test.last().includes('conflicts'), test.output);
      assert.match(test.last(), /Draft: arm=8 gap<=5000 limit=2 linear/);
      test.input('\u001b[B'); test.input('\u001b[C'); await pause(); test.input('\r');
      await waitFor(() => !usePhageStore.getState().overlays.includes('repeats'), test.output);
      assert.equal(usePhageStore.getState().scrollPosition, 9); assert.equal(usePhageStore.getState().viewMode, 'dna');
      test.input('a'); await waitFor(() => test.last().includes('ANALYSIS MENU'), test.output);
      test.input('Exact Repeat'); await pause(); test.input('\r');
      await waitFor(() => test.last().includes('45 pairs'), test.output);
      assert.equal(usePhageStore.getState().experienceLevel, 'novice', 'Analysis-menu discovery also works without promotion');
    } finally { test.ui.unmount(); session.cancel(); usePhageStore.setState(previous); }
  });

  it('cancels obsolete work and rejects wrong-source restoration while preserving the accepted result', async () => {
    const alpha = await source('A'.repeat(24), 'same_label'), beta = await source('C'.repeat(24), 'same_label');
    let live = alpha, release!: (value: TerminalResearchResult) => void, pendingSignal: AbortSignal | null = null, first = true;
    const owns = (candidate: SelectedCdsSource) => candidate === live;
    const execute: typeof runTerminalResearchWorker = async (submitted, signal) => {
      if (first) { first = false; pendingSignal = signal; return new Promise(resolve => { release = resolve; }); }
      return runTerminalResearchWorker(submitted, signal);
    };
    let closed = 0;
    const test = terminal(<RepeatOverlay source={alpha} isCurrentSource={owns} onClose={() => { closed++; }} execute={execute} />);
    const directory = await mkdtemp(join(tmpdir(), 'phage-repeat-owner-'));
    try {
      await waitFor(() => !!pendingSignal, test.output);
      live = beta;
      test.ui.rerender(<RepeatOverlay source={beta} isCurrentSource={owns} onClose={() => { closed++; }} execute={execute} />);
      await waitFor(() => test.last().includes('45 pairs'), test.output);
      assert((pendingSignal as unknown as AbortSignal).aborted);
      release(await executeTerminalResearchRequest({ type: 'analyze-exact-repeat-source',
        content: JSON.stringify(await captureRepeatSource(alpha, new AbortController().signal)),
        options: { armLength: 8, maxGap: 5000, maxPairs: 2000, topology: 'linear' } }));
      await pause(); assert.match(test.last(), /Selected DNA: CCCCCCCC/);
      const foreign = await createExactRepeatRecord(alpha.sequence, { armLength: 8, maxGap: 5000, maxPairs: 2000 },
        { accession: alpha.phage.accession, source: 'local' });
      const path = join(directory, 'other-source.json'); await writeFile(path, serializeAnalysisRecord(foreign));
      await form(test, 'i', 'Saved repeat JSON path:', path);
      await waitFor(() => test.last().includes('does not match'), test.output);
      test.input('\u001b'); await waitFor(() => test.last().includes('45 pairs'), test.output); assert.match(test.last(), /Selected DNA: CCCCCCCC/);
      live = alpha;
      test.input('j'); test.input('\r'); await pause();
      assert.equal(closed, 0, 'a retired source cannot navigate');
      assert(!test.last().includes('New repeat JSON destination:'), 'a retired source cannot start an export');
    } finally { test.ui.unmount(); }
  });
});
