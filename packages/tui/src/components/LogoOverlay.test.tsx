import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { render } from 'ink';
import { usePhageStore } from '@phage-explorer/state';
import { importLocalGenomes, type SelectedCdsSource } from '@phage-explorer/core';
import { TerminalGenomeSession } from '../local-genome-session';
import { LocalGenomeApp } from './LocalGenomeApp';
import { LogoOverlay, prepareGeneStartLogo, geneStartLogoFasta, geneStartLogoTsv } from './LogoOverlay';

// Independent, literal genomic coordinate control: the minus-strand CDS at
// 41..50 is GGGGTTTCAT, so its coding-oriented context is A*20 + ATGAAACCCC.
const genome = 'ATGN' + 'C'.repeat(16) + 'ATGAAACCCC' + 'G'.repeat(10) + 'GGGGTTTCAT' + 'T'.repeat(30) + 'ACGT'.repeat(5);
const forwardWindow = 'ATGN' + 'C'.repeat(16) + 'ATGAAACCCC';
const reverseWindow = 'A'.repeat(20) + 'ATGAAACCCC';
const originWindow = 'ACGT'.repeat(5) + 'ATGNCCCCCC';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
function fixture(sequence = genome, name = 'starts_fixture', topology = 'circular') {
  return [
    `LOCUS       ${name.padEnd(20)} 100 bp    DNA     ${topology}`,
    'ACCESSION   STARTS.1', 'FEATURES             Location/Qualifiers',
    '     CDS             21..29', '                     /gene="forward_start"',
    '     CDS             complement(41..50)', '                     /gene="reverse_start"',
    '     CDS             1..9', '                     /gene="origin_start"',
    '     CDS             21..29', '                     /gene="duplicate_start"',
    '     CDS             21..29', '                     /gene="partial_start"', '                     /codon_start=2',
    '     CDS             21..29', '                     /gene="unsupported_table"', '                     /transl_table=99',
    '     CDS             31..39', '                     /gene="not_an_initiator"',
    '     CDS             join(21..22,31..37)', '                     /gene="split_start"',
    'ORIGIN', `        1 ${sequence.toLowerCase()}`, '//', '',
  ].join('\n');
}
async function source(sequence = genome, name = 'starts_fixture', topology = 'circular'): Promise<SelectedCdsSource> {
  const imported = await importLocalGenomes({ name: 'private starts.gb', text: fixture(sequence, name, topology) });
  const phage = imported.genomes[0].phage;
  return { owner: {}, sequence, phage: { ...phage, id: 42 } };
}
const pause = () => new Promise(resolve => setTimeout(resolve, 20));
async function waitFor(predicate: () => boolean, diagnostic: () => string = () => '') {
  const end = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > end) throw new Error('Gene-start terminal did not reach the expected state.\n' + diagnostic().slice(-2500));
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
function terminal(element: React.ReactElement) {
  let output = '', last = '', inputReady = false;
  const stdout = Object.assign(new Writable({ write(chunk, _encoding, done) {
    last = stripVTControlCharacters(chunk.toString()); output += last; done();
  } }), { columns: 100, rows: 30 });
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() { inputReady = true; }, ref() {}, unref() {} });
  const ui = render(element, { stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream,
    stderr: stdout as unknown as NodeJS.WriteStream, debug: true, patchConsole: false, exitOnCtrlC: false });
  return { ui, stdout, input: (value: string) => stdin.write(value), output: () => output, last: () => last, ready: () => inputReady };
}
function resetStore() {
  usePhageStore.setState({ phages: [], currentPhage: null, currentPhageIndex: 0, selectedGeneId: null,
    experienceLevel: 'novice', overlays: [], overlayData: {}, error: null, isLoadingPhage: false,
    quitConfirmPending: false, show3DModel: false, model3DFullscreen: false, diffEnabled: false,
    viewMode: 'dna', readingFrame: 0, scrollPosition: 0 });
}
async function exportTo(test: ReturnType<typeof terminal>, key: string, path: string) {
  test.input(key); await waitFor(() => test.last().includes('destination:'), test.output);
  test.input(path); await pause(); test.input('\r');
  await waitFor(() => test.last().includes('Saved complete gene-start'), test.output);
  return readFile(path, 'utf8');
}

describe('terminal gene-start evidence and complete exports', () => {
  it('uses independent strand/origin windows and resolved-base arithmetic, preserving all exclusions in TSV', async () => {
    const accepted = await source(), report = await prepareGeneStartLogo(accepted, new AbortController().signal);
    assert.equal(report.source.genomeSha256, digest(genome));
    assert.equal(report.source.annotationsSha256, digest(JSON.stringify(accepted.phage.genes)));
    assert.equal(report.alignment.totalCds, 8);
    assert.deepEqual(report.alignment.windows.map(window => window.sequence), [forwardWindow, reverseWindow, originWindow]);
    assert.deepEqual(report.alignment.windows.map(window => [window.anchor, window.strand, window.wrapped]),
      [[20, '+', false], [49, '-', false], [0, '+', true]]);
    assert.deepEqual(report.alignment.excluded.map(gene => gene.reason),
      ['duplicate-start', 'partial-start', 'unsupported-code', 'unsupported-initiator', 'split-initiator']);
    const start = report.columns.find(column => column.offset === 0)!;
    assert.deepEqual(start.counts, { A: 3, C: 0, G: 0, T: 0 });
    assert(start.logo.totalBits !== null);
    assert(Math.abs(start.logo.totalBits - (2 - 3 / (6 * Math.log(2)))) < 1e-12);
    const ambiguous = report.columns.find(column => column.offset === 3)!;
    assert.equal(ambiguous.resolved, 2); assert.equal(ambiguous.unresolved, 1);
    assert.deepEqual(ambiguous.counts, { A: 2, C: 0, G: 0, T: 0 });
    assert(ambiguous.logo.totalBits !== null);
    assert(Math.abs(ambiguous.logo.totalBits - (2 - 3 / (4 * Math.log(2)))) < 1e-12);
    const fasta = geneStartLogoFasta(report), tsv = geneStartLogoTsv(report);
    assert.deepEqual(fasta.split('\n').filter(line => line && !line.startsWith('>')), [forwardWindow, reverseWindow, originWindow]);
    assert.match(fasta, /anchor_1based=50 strand=-/); assert.match(fasta, /topology=circular wrapped=true/);
    assert.match(tsv, /relative_position\tresolved_count\tunresolved_count\tA_count\tC_count\tG_count\tT_count/);
    const row = tsv.split('\n').find(line => line.startsWith('3\t2\t1\t'))!.split('\t');
    assert.equal(Number(row[7]), ambiguous.logo.totalBits); assert.equal(Number(row[8]), ambiguous.logo.totalBits);
    assert.match(tsv, /split_start\tsplit-initiator\t/); assert.match(tsv, /unsupported_table\tunsupported-code\t/);
    assert.equal(report.columns.length, 30);
    const unknown = await source(genome, 'unknown_starts', 'unknown');
    const edge = await prepareGeneStartLogo(unknown, new AbortController().signal);
    assert.equal(edge.alignment.windows.length, 2);
    assert(edge.alignment.excluded.some(gene => gene.name === 'origin_start' && gene.reason === 'genome-edge'));
  });

  it('keeps missing genomic-context columns distinct from observed zero information in terminal exports', async () => {
    const sequence = 'N'.repeat(20) + 'ATGAAATAA' + 'C'.repeat(31);
    const imported = await importLocalGenomes({ name: 'missing-context.gb', text:
      'LOCUS       MISSING 60 bp DNA linear\nFEATURES             Location/Qualifiers\n     CDS             21..29\nORIGIN\n        1 ' + sequence + '\n//\n' });
    const phage = imported.genomes[0].phage;
    const report = await prepareGeneStartLogo({ owner: {}, sequence, phage }, new AbortController().signal);
    assert.equal(report.alignment.windows.length, 1);
    assert.equal(report.columns[0].resolved, 0); assert.equal(report.columns[0].logo.totalBits, null);
    assert.equal(report.columns[20].resolved, 1); assert.equal(report.columns[20].logo.totalBits, 0);
    const rows = geneStartLogoTsv(report).split('\n');
    assert.equal(rows.find(row => row.startsWith('-20\t')), '-20\t0\t1\t0\t0\t0\t0\t\t\t\t\t');
    assert.equal(rows.find(row => row.startsWith('0\t1\t')), '0\t1\t0\t1\t0\t0\t0\t0\t0\t0\t0\t0');
  });

  it('imports a real file, discovers the novice palette and menu, resizes, inspects windows and saves complete new files', async () => {
    const previous = usePhageStore.getState(), directory = await mkdtemp(join(tmpdir(), 'phage-logo-journey-'));
    const inputPath = join(directory, 'quite private starts.gb'); await writeFile(inputPath, fixture());
    const session = new TerminalGenomeSession(null); resetStore();
    const test = terminal(<LocalGenomeApp session={session} initiallyOpen />);
    try {
      await waitFor(test.ready); test.input('i');
      await waitFor(() => test.last().includes('FASTA, GenBank, GFF3 or portable bundle path'), test.output);
      test.input(inputPath); await pause(); test.input('\r');
      await waitFor(() => !!session.getSnapshot().review && !session.getSnapshot().busy, test.output);
      test.input('\r');
      await waitFor(() => !!usePhageStore.getState().currentPhage && !usePhageStore.getState().isLoadingPhage
        && !!usePhageStore.getState().overlayData.tropism, test.output);
      usePhageStore.getState().setScrollPosition(70);
      test.input(':'); await waitFor(() => test.last().includes('COMMAND PALETTE'), test.output);
      test.input('Gene-start'); await pause(); test.input('\r');
      await waitFor(() => test.last().includes('3 included / 8 CDS'), test.output);
      assert.equal(usePhageStore.getState().experienceLevel, 'novice');
      assert.match(test.last(), /GENE-START SEQUENCE LOGO/);
      assert(!test.last().includes('Mock'));
      test.stdout.columns = 80; test.stdout.rows = 24; test.stdout.emit('resize');
      await waitFor(() => test.last().includes('Positions -20 to +2'), test.output);
      test.input('\u001b[C'); await waitFor(() => test.last().includes('Positions +3 to +9'), test.output);
      assert(test.last().split('\n').every(line => line.length <= 80), 'logo and controls fit at 80 columns');
      test.input('\t'); await waitFor(() => test.last().includes('[Counts]'), test.output);
      test.input('\u001b[6~'); await pause();
      assert.match(test.last(), /1\.278652/);
      test.input('\t'); await waitFor(() => test.last().includes('[Windows]'), test.output);
      assert.match(test.last(), /reverse_start/); assert.match(test.last(), /anchor 50 \(-\)/);
      assert.match(test.last(), /AAAAAAAAAAAAAAAAAAAA \| ATGAAACCCC/);
      const fastaPath = join(directory, 'quite complete starts.fna');
      const fasta = await exportTo(test, 'f', fastaPath);
      assert.deepEqual(fasta.split('\n').filter(line => line && !line.startsWith('>')), [forwardWindow, reverseWindow, originWindow]);
      assert.equal((await stat(fastaPath)).mode & 0o777, 0o600);
      const tsv = await exportTo(test, 't', join(directory, 'complete numerical evidence.tsv'));
      assert.match(tsv, new RegExp('# genome_sha256\\t' + digest(genome)));
      assert.match(tsv, /unsupported_table\tunsupported-code\t/);
      assert.equal(tsv.split('\n').filter(line => /^-?\d+\t\d+\t\d+\t\d+\t\d+\t\d+\t\d+\t/.test(line)).length, 30);
      test.input('f'); await waitFor(() => test.last().includes('destination:'), test.output);
      test.input(fastaPath); await pause(); test.input('\r');
      await waitFor(() => /EEXIST|exist/i.test(test.last()), test.output);
      assert.equal(await readFile(fastaPath, 'utf8'), fasta);
      test.input('\u001b'); await waitFor(() => test.last().includes('[Windows]'), test.output);
      test.input('\t'); await waitFor(() => test.last().includes('[Excluded]'), test.output);
      assert.match(test.last(), /5 of 8 annotated CDS excluded/);
      test.input('\u001b[6~'); await pause(); assert.match(test.last(), /split_start/);
      assert.equal(usePhageStore.getState().viewMode, 'dna'); assert.equal(usePhageStore.getState().readingFrame, 0);
      assert.equal(usePhageStore.getState().scrollPosition, 70, 'window evidence and export input do not consume explorer shortcuts');
      assert.equal(usePhageStore.getState().quitConfirmPending, false);
      test.input('\u001b'); await waitFor(() => !usePhageStore.getState().overlays.includes('logo'), test.output);
      usePhageStore.setState({ experienceLevel: 'intermediate' });
      test.input('a'); await waitFor(() => test.last().includes('ANALYSIS MENU'), test.output);
      test.input('Gene-start'); await pause(); test.input('\r');
      await waitFor(() => test.last().includes('3 included / 8 CDS'), test.output);
    } finally { test.ui.unmount(); await session.close(); usePhageStore.setState(previous); }
  }, 20000);
});

describe('terminal gene-start source ownership and unavailable states', () => {
  it('retires late work from a replaced repository with the same numeric ID and exports only the new complete source', async () => {
    const previous = usePhageStore.getState(), directory = await mkdtemp(join(tmpdir(), 'phage-logo-replace-'));
    resetStore(); const first = await source(), second = await source(genome.slice(0, 80) + 'C'.repeat(20), 'replacement');
    assert.equal(first.phage.id, second.phage.id); assert.notEqual(first.owner, second.owner);
    let release!: () => void, started = false, firstSignal: AbortSignal | null = null;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const prepare: typeof prepareGeneStartLogo = async (accepted, signal) => {
      const report = await prepareGeneStartLogo(accepted, signal);
      if (accepted === first) { firstSignal = signal; started = true; await gate; }
      return report;
    };
    let live = first;
    const isCurrent = (accepted: SelectedCdsSource) => accepted === live;
    const test = terminal(<LogoOverlay source={first} isCurrentSource={isCurrent} onClose={() => {}} prepare={prepare} />);
    try {
      await waitFor(() => started, test.output);
      live = second;
      test.input('t'); await pause(); assert(!test.last().includes('destination:'), 'live ownership guard applies before React renders replacement');
      test.ui.rerender(<LogoOverlay source={second} isCurrentSource={isCurrent} onClose={() => {}} prepare={prepare} />);
      await waitFor(() => test.last().includes('3 included / 8 CDS'), test.output);
      assert.match(test.last(), /replacement/); assert.equal((firstSignal as AbortSignal | null)?.aborted, true);
      release(); await pause(); assert.match(test.last(), /replacement/);
      const fasta = await exportTo(test, 'f', join(directory, 'replacement.fna'));
      assert.match(fasta, new RegExp('genome_sha256=' + digest(second.sequence)));
      assert(!fasta.includes('genome_sha256=' + digest(first.sequence)));
      assert.equal(fasta.split('\n').filter(line => line && !line.startsWith('>'))[2], 'C'.repeat(20) + 'ATGNCCCCCC');
      live = first;
      test.ui.rerender(<LogoOverlay source={null} isCurrentSource={isCurrent} onClose={() => {}} prepare={prepare} />);
      await waitFor(() => test.last().includes('Waiting for the complete accepted genome'), test.output);
      test.input('f'); await pause(); assert(!test.last().includes('destination:')); assert(!test.last().includes('3 included'));
    } finally { release(); test.ui.unmount(); usePhageStore.setState(previous); }
  });

  it('rejects truncated and mismatched local genomes, supports retry, and explains every excluded CDS without inventing a logo', async () => {
    const accepted = await source(), signal = new AbortController().signal;
    await assert.rejects(prepareGeneStartLogo({ ...accepted, sequence: accepted.sequence.slice(0, 30) }, signal), /complete matching genome/);
    await assert.rejects(prepareGeneStartLogo({ ...accepted, sequence: 'T' + accepted.sequence.slice(1) }, signal), /fingerprint/);
    const cancelled = new AbortController(); cancelled.abort();
    await assert.rejects(prepareGeneStartLogo(accepted, cancelled.signal), /abort/i);
    const previous = usePhageStore.getState(); resetStore();
    const excluded = { ...accepted, phage: { ...accepted.phage, genes: accepted.phage.genes.filter(gene => gene.name === 'unsupported_table') } };
    let attempt = 0;
    const prepare: typeof prepareGeneStartLogo = async (value, active) => {
      if (attempt++ === 0) throw new Error('Fixture read failed; no accepted result.');
      return prepareGeneStartLogo(value, active);
    };
    const isCurrent = (value: SelectedCdsSource) => value === excluded;
    const test = terminal(<LogoOverlay source={excluded} isCurrentSource={isCurrent} onClose={() => {}} prepare={prepare} />);
    try {
      await waitFor(() => test.last().includes('Fixture read failed'), test.output);
      assert(!test.last().includes('[Logo]')); test.input('f'); await pause(); assert(!test.last().includes('destination:'));
      test.input('r'); await waitFor(() => test.last().includes('0 included / 1 CDS'), test.output);
      assert.match(test.last(), /all annotated CDS were excluded/);
      test.input('f'); await waitFor(() => test.last().includes('FASTA unavailable'), test.output);
      test.input('t'); await waitFor(() => test.last().includes('TSV destination:'), test.output);
      test.input('\u001b'); await waitFor(() => test.last().includes('[Logo]'), test.output);
      test.input('\t'); await waitFor(() => test.last().includes('[Counts]'), test.output);
      test.input('\t'); await waitFor(() => test.last().includes('[Windows]'), test.output); test.input('\t');
      await waitFor(() => test.last().includes('[Excluded]'), test.output);
      assert.match(test.last(), /Unsupported translation table/);
      const noGenes = await prepareGeneStartLogo({ ...accepted, phage: { ...accepted.phage, genes: [] } }, signal);
      assert.equal(noGenes.alignment.totalCds, 0); assert.equal(noGenes.columns.length, 0);
      assert.throws(() => geneStartLogoFasta(noGenes), /No eligible/);
      assert.match(geneStartLogoTsv(noGenes), /# annotated_cds\t0/);
    } finally { test.ui.unmount(); usePhageStore.setState(previous); }
  }, 10000);
});
