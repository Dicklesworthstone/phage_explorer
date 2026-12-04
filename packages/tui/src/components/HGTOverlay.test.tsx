import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { render } from 'ink';
import { importLocalGenomes, type SelectedCdsSource, type MosaicDataset } from '@phage-explorer/core';
import { createCompositionIslandExperiment, replayCompositionIslandExperiment, resolveHGTOptions } from '@phage-explorer/comparison';
import { HGTOverlay, captureCompositionIslandSource, compositionIslandLines, type prepareCompositionIslands } from './HGTOverlay';

const sequence = 'A'.repeat(8000) + 'G'.repeat(2000) + 'A'.repeat(8000);
async function fixture(bases = sequence, name = 'composition-source'): Promise<SelectedCdsSource> {
  const imported = await importLocalGenomes({ name: 'private-query.fa', text: `>${name}\n${bases}` });
  return { owner: {}, sequence: bases, phage: { ...imported.genomes[0].phage, id: 42 } };
}
async function panel(source: SelectedCdsSource): Promise<MosaicDataset> {
  const input = await captureCompositionIslandSource(source, null, new AbortController().signal);
  input.dataset.references.push({ id: 'private-reference', label: 'Supplied reverse-strand reference', accession: null,
    sequence: 'C'.repeat(2000), source: 'local', sourceDescription: 'Literal supplied reference', sourceReference: null,
    sourceLicense: null, sourceStart: 100, sourceLength: 5000 });
  input.dataset.excludedReferences.push({ id: 'not-read', label: 'Unavailable source', accession: null, reason: 'Explicit unavailable-reference test control' });
  return input.dataset;
}
const pause = () => new Promise(resolve => setTimeout(resolve, 20));
async function waitFor(predicate: () => boolean, diagnostic: () => string = () => '') {
  const until = Date.now() + 10000;
  while (!predicate()) { if (Date.now() > until) throw new Error('Composition terminal did not reach expected state.\n' + diagnostic().slice(-2500)); await new Promise(resolve => setTimeout(resolve, 10)); }
}
function terminal(element: React.ReactElement) {
  let output = '', last = '', ready = false;
  const stdout = Object.assign(new Writable({ write(chunk, _encoding, done) { last = stripVTControlCharacters(chunk.toString()); output += last; done(); } }), { columns: 90, rows: 30 });
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() { ready = true; }, ref() {}, unref() {} });
  const ui = render(element, { stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream,
    stderr: stdout as unknown as NodeJS.WriteStream, debug: true, patchConsole: false, exitOnCtrlC: false });
  return { ui, stdout, input: (value: string) => stdin.write(value), last: () => last, output: () => output, ready: () => ready };
}
async function save(test: ReturnType<typeof terminal>, key: string, path: string) {
  test.input(key); await waitFor(() => test.last().includes('destination:'), test.output);
  test.input(path); await pause(); test.input('\r');
  await waitFor(() => test.last().includes('Saved complete composition-island'), test.output);
  return readFile(path, 'utf8');
}
describe('terminal composition-island source and evidence workflow', () => {
  it('uses the real native worker and exports every actual window/reference count in new files', async () => {
    const source = await fixture(), references = await panel(source), directory = await mkdtemp(join(tmpdir(), 'phage-composition-'));
    const current = (value: SelectedCdsSource) => value === source;
    const test = terminal(<HGTOverlay source={source} referenceDataset={references} isCurrentSource={current} onClose={() => {}} />);
    try {
      await waitFor(() => test.ready() && test.last().includes('[Regions]'), test.output);
      assert.match(test.last(), /1 candidate regions/); assert.match(test.last(), /\[8000,10000\)/);
      assert.match(test.last(), /Supplied reverse-strand reference/);
      assert(!/recent|ancient|PASSPORT/.test(test.last()));
      test.input('\t'); await waitFor(() => test.last().includes('[Windows]'), test.output);
      assert.match(test.last(), /\[8000,10000\) GC 2000\/2000 = 100\.000000/);
      test.input('\t'); await waitFor(() => test.last().includes('[References]'), test.output);
      assert.match(test.last(), /shared=1/); assert.match(test.last(), /J=1\.000000/);
      const jsonPath = join(directory, 'complete evidence.json'), json = await save(test, 'j', jsonPath);
      const replay = await replayCompositionIslandExperiment(json);
      assert.deepEqual(replay.result.islands.map(region => [region.start, region.end, region.closestReference]), [[8000, 10000, 'Supplied reverse-strand reference']]);
      assert.equal(replay.result.windows.length, 17); assert.equal(replay.input.dataset.references[0].sourceStart, 100);
      assert.equal(replay.input.dataset.references[0].sourceLength - replay.input.dataset.references[0].sequence.length, 3000);
      const tsv = await save(test, 't', join(directory, 'all evidence.tsv'));
      assert.match(tsv, /8000\t10000\t2000\t2000\t100/); assert.match(tsv, /Unavailable source/);
      assert.match(tsv, /Supplied reverse-strand reference\t1\t1\t1\t1\t1\t1/);
      assert.equal((await stat(jsonPath)).mode & 0o777, 0o600);
      test.input('j'); await waitFor(() => test.last().includes('destination:'), test.output); test.input(jsonPath); await pause(); test.input('\r');
      await waitFor(() => /EEXIST|exist/i.test(test.last()), test.output); assert.equal(await readFile(jsonPath, 'utf8'), json);
      test.input('\u001b'); await waitFor(() => test.last().includes('[References]'), test.output);
      test.stdout.columns = 60; test.stdout.rows = 20; test.stdout.emit('resize'); await pause();
      assert(test.last().split('\n').every(line => line.length <= 60), 'reference evidence and controls fit a narrow terminal');
      test.input('p'); await waitFor(() => test.last().includes('Settings:'), test.output);
      test.input('\u001b'); await waitFor(() => test.last().includes('[References]'), test.output);
    } finally { test.ui.unmount(); }
  }, 20000);

  it('invalidates late same-ID repository work and blocks stale exports before React accepts the new selection', async () => {
    const first = await fixture(), second = await fixture('N'.repeat(sequence.length), 'replacement-query');
    let live = first, release!: () => void, started = false, oldSignal: AbortSignal | null = null;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const prepare: typeof prepareCompositionIslands = async (source, references, options, signal) => {
      const value = await createCompositionIslandExperiment(await captureCompositionIslandSource(source, references, signal), options, signal);
      if (source === first) { oldSignal = signal; started = true; await gate; } return value;
    };
    const current = (source: SelectedCdsSource) => source === live;
    const test = terminal(<HGTOverlay source={first} referenceDataset={null} isCurrentSource={current} onClose={() => {}} prepare={prepare} />);
    try {
      await waitFor(() => started, test.output); live = second; test.input('j'); await pause(); assert(!test.last().includes('destination:'));
      test.ui.rerender(<HGTOverlay source={second} referenceDataset={null} isCurrentSource={current} onClose={() => {}} prepare={prepare} />);
      await waitFor(() => test.last().includes('GC evidence unavailable'), test.output);
      assert.match(test.last(), /replacement-query/); assert.equal((oldSignal as AbortSignal | null)?.aborted, true);
      release(); await pause(); assert.match(test.last(), /replacement-query/); assert(!test.last().includes('1 candidate regions'));
      live = first; test.input('t'); await pause(); assert(!test.last().includes('destination:'));
      test.ui.rerender(<HGTOverlay source={null} referenceDataset={null} isCurrentSource={current} onClose={() => {}} prepare={prepare} />);
      await waitFor(() => test.last().includes('Waiting for the complete accepted genome'), test.output); assert(!test.last().includes('[Regions]'));
    } finally { release(); test.ui.unmount(); }
  });

  it('rejects incomplete genomes and mismatched panels, retaining no-reference and all-missing evidence honestly', async () => {
    const source = await fixture(), references = await panel(source), signal = new AbortController().signal;
    await assert.rejects(captureCompositionIslandSource({ ...source, sequence: source.sequence.slice(1) }, references, signal), /complete matching/);
    await assert.rejects(captureCompositionIslandSource({ ...source, sequence: 'T' + source.sequence.slice(1) }, null, signal), /fingerprint/);
    const mismatch = structuredClone(references); mismatch.query.id = 'repository:41';
    await assert.rejects(captureCompositionIslandSource(source, mismatch, signal), /different complete query/);
    const noPanel = await createCompositionIslandExperiment(await captureCompositionIslandSource(source, null, signal), resolveHGTOptions());
    assert.equal(noPanel.result.islands.length, 1); assert.equal(noPanel.result.islands[0].referenceStatus, 'no-evidence');
    assert.match(compositionIslandLines(noPanel, 0, 500).join('\n'), /0\/0 usable references/);
    const allMissing = await fixture('N'.repeat(sequence.length));
    const missing = await createCompositionIslandExperiment(await captureCompositionIslandSource(allMissing, null, signal));
    assert.equal(missing.result.genomeGC, null); assert.equal(missing.result.diagnostics.validWindows, 0);
    assert.match(compositionIslandLines(missing, 0, 500).join('\n'), /unavailable/);
  });
});
