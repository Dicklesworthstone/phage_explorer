import { describe, expect, it } from 'bun:test';
import type { GeneInfo } from '@phage-explorer/core';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  findNextGenePosition,
  findPreviousGenePosition,
  genePositionToScroll,
} from './gene-navigation';
import { App, matchModifierBinding, matchesTerminalOverlaySource, type ModifierBinding, type TerminalOverlayCacheEntry } from './App';
import type { PhageRepository } from '@phage-explorer/db-runtime';
import { createLocalGenomeRepository } from '@phage-explorer/db-runtime';
import React from 'react';
import { render, renderToString } from 'ink';
import { PassThrough, Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import { importLocalGenomes } from '@phage-explorer/core';
import { usePhageStore } from '@phage-explorer/state';
import { GeneMap } from './GeneMap';
import { Header } from './Header';
import { Model3DView } from './Model3DView';
import { FoldQuickview } from './FoldQuickview';
import { GelView } from './GelView';
import { RepeatOverlay } from './RepeatOverlay';
import { GCOverlay, computeTerminalGCSkew } from './GCOverlay';
import { StructureConstraintOverlay } from './StructureConstraintOverlay';
import { computeRepeatMarks, findTerminalPalindromes, type NumericOverlay } from '../overlay-computations';

describe('terminal analysis cache source identity', () => {
  const repository = {} as PhageRepository;
  const phage = { id: 1, name: 'snapshot', accession: 'same-accession', genomeLength: 12000,
    genes: [{ id: 1, name: 'first', startPos: 0, endPos: 12, strand: '+', qualifiers: { codon_start: 1 } }],
    tropismPredictions: [{ geneId: 1, receptor: 'LamB', confidence: 0.5, evidence: ['source'] }] };
  const sequence = 'A'.repeat(12000);
  const entry = (): TerminalOverlayCacheEntry => ({ repository, sequence, phageJson: JSON.stringify(phage), data: {} });

  it('retains an unchanged cache hit while rejecting same-length changes between sampled bases', () => {
    const cached = entry();
    expect(matchesTerminalOverlaySource(cached, repository, sequence, JSON.stringify(phage))).toBe(true);
    // The former sampler inspected offsets 0, 2, 4, ... at this length.
    const edited = 'AC' + sequence.slice(2);
    expect(edited.length).toBe(sequence.length);
    expect(matchesTerminalOverlaySource(cached, repository, edited, JSON.stringify(phage))).toBe(false);
  });

  it('invalidates annotation and prediction changes even when sequence and numeric ID are unchanged', () => {
    const cached = entry();
    for (const modified of [
      { ...phage, genes: [{ ...phage.genes[0], qualifiers: { codon_start: 2 } }] },
      { ...phage, genes: [{ ...phage.genes[0], name: 'renamed' }] },
      { ...phage, tropismPredictions: [{ ...phage.tropismPredictions[0], evidence: ['replacement source'] }] },
    ]) {
      expect(matchesTerminalOverlaySource(cached, repository, sequence, JSON.stringify(modified))).toBe(false);
    }
    expect(cached.phageJson).toBe(JSON.stringify(phage));
  });

  it('binds a numeric genome ID to its exact repository and complete snapshot', () => {
    const cached = entry();
    expect(matchesTerminalOverlaySource(cached, {} as PhageRepository, sequence, cached.phageJson)).toBe(false);
    expect(matchesTerminalOverlaySource(cached, repository, sequence.slice(1), cached.phageJson)).toBe(false);
    expect(matchesTerminalOverlaySource(undefined, repository, sequence, cached.phageJson)).toBe(false);
  });
});

describe('native terminal cache publication', () => {

  it('opens owned composition evidence with the real selected query and excludes it from the reference panel', async () => {
    const prior = usePhageStore.getState();
    const imported = await importLocalGenomes({ name: 'composition-cohort.fa', text:
      '>a_query\n' + 'A'.repeat(8000) + 'G'.repeat(2000) + 'A'.repeat(8000) + '\n>z_reference\n' + 'C'.repeat(2000) + '\n' });
    const repository = createLocalGenomeRepository(null, imported.genomes);
    let last = '', inputReady = false;
    const stdout = Object.assign(new Writable({ write(chunk, _encoding, done) {
      last = stripVTControlCharacters(chunk.toString()); done();
    } }), { columns: 100, rows: 30 });
    const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() { inputReady = true; }, ref() {}, unref() {} });
    usePhageStore.setState({ phages: [], currentPhage: null, currentPhageIndex: 0, overlays: [], overlayData: {},
      error: null, isLoadingPhage: false, show3DModel: false, model3DFullscreen: false, diffEnabled: false,
      experienceLevel: 'novice', viewMode: 'dna', readingFrame: 0, scrollPosition: 0, quitConfirmPending: false });
    const ui = render(React.createElement(App, { repository }), {
      stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream,
      stderr: stdout as unknown as NodeJS.WriteStream, debug: true, patchConsole: false, exitOnCtrlC: false,
    });
    const wait = async (ready: () => boolean) => {
      const deadline = Date.now() + 3000;
      while (!ready()) {
        if (Date.now() > deadline) throw new Error('Composition app did not reach the expected source state.\n' + last);
        await new Promise(done => setTimeout(done, 10));
      }
      expect(usePhageStore.getState().error).toBeNull();
    };
    try {
      await wait(() => inputReady && !!usePhageStore.getState().overlayData.tropism);
      expect(usePhageStore.getState().currentPhage?.name).toBe('a_query');
      expect(usePhageStore.getState().overlayData.hgt).toBeUndefined();
      stdin.write('\u001b[15~');
      await wait(() => last.includes('COMPOSITION ISLANDS') && last.includes('1 candidate regions') && last.includes('1/1 usable references'));
      expect(last).toContain('[8000,10000)');
      expect(last).toContain('z_reference');
      expect(last).not.toContain('2/2 usable references');
      const referenceIndex = usePhageStore.getState().phages.findIndex(phage => phage.name === 'z_reference');
      expect(referenceIndex).toBeGreaterThanOrEqual(0);
      usePhageStore.getState().setCurrentPhageIndex(referenceIndex);
      await wait(() => last.includes('COMPOSITION ISLANDS') && last.includes('0 candidate regions') && last.includes('Genome GC 100.000000%'));
      expect(usePhageStore.getState().currentPhage?.name).toBe('z_reference');
      expect(last).not.toContain('[8000,10000)');
      stdin.write('\u001b');
      await wait(() => !usePhageStore.getState().overlays.includes('hgt'));
    } finally { ui.unmount(); await repository.close(); usePhageStore.setState(prior); }
  }, 10000);

  it('lets Escape close structural analysis even when no protein result is available', async () => {
    const prior = usePhageStore.getState();
    let inputReady = false;
    const stdout = Object.assign(new Writable({ write(_chunk, _encoding, done) { done(); } }), { columns: 100, rows: 30 });
    const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() { inputReady = true; }, ref() {}, unref() {} });
    usePhageStore.setState({ overlays: ['structureConstraints'] });
    const ui = render(React.createElement(StructureConstraintOverlay, { proteinReport: null }), {
      stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream,
      stderr: stdout as unknown as NodeJS.WriteStream, debug: true, patchConsole: false, exitOnCtrlC: false,
    });
    try {
      const deadline = Date.now() + 2000;
      while (!inputReady && Date.now() < deadline) await new Promise(done => setTimeout(done, 10));
      expect(inputReady).toBe(true);
      stdin.write('\u001b');
      const closeDeadline = Date.now() + 2000;
      while (usePhageStore.getState().overlays.length && Date.now() < closeDeadline) await new Promise(done => setTimeout(done, 10));
      expect(usePhageStore.getState().overlays).toEqual([]);
    } finally { ui.unmount(); usePhageStore.setState(prior); }
  });

  it('renders freshly computed structural proteins on the first visit, before any cache hit', async () => {
    const prior = usePhageStore.getState();
    const imported = await importLocalGenomes({ name: 'capsid.gb', text: [
      'LOCUS       capsid                    14 bp    DNA     linear',
      'ACCESSION   CAPS.1',
      'FEATURES             Location/Qualifiers',
      '     CDS             join(1..6,9..14)',
      '                     /product="capsid protein"',
      'ORIGIN',
      '        1 atgaaaccgcttaa',
      '//', '',
    ].join('\n') });
    const repository = createLocalGenomeRepository(null, imported.genomes);
    let output = '';
    const stdout = Object.assign(new Writable({ write(chunk, _encoding, done) { output += chunk.toString(); done(); } }), { columns: 100, rows: 30 });
    const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
    usePhageStore.setState({ phages: [], currentPhage: null, currentPhageIndex: 0, overlays: [], overlayData: {},
      error: null, isLoadingPhage: false, show3DModel: false, model3DFullscreen: false, diffEnabled: false,
      viewMode: 'dna', readingFrame: 0, scrollPosition: 0, quitConfirmPending: false });
    const ui = render(React.createElement(App, { repository }), {
      stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream,
      stderr: stdout as unknown as NodeJS.WriteStream, debug: true, patchConsole: false, exitOnCtrlC: false,
    });
    try {
      const deadline = Date.now() + 5000;
      while (!usePhageStore.getState().overlayData.tropism && Date.now() < deadline) await new Promise(done => setTimeout(done, 10));
      expect(usePhageStore.getState().error).toBeNull();
      expect(usePhageStore.getState().overlayData.structureConstraints).toBeDefined();
      output = '';
      usePhageStore.getState().openOverlay('structureConstraints');
      while (!stripVTControlCharacters(output).includes('Avg composition score:') && Date.now() < deadline) {
        await new Promise(done => setTimeout(done, 10));
      }
      expect(stripVTControlCharacters(output)).toContain('Avg composition score:');
      expect(stripVTControlCharacters(output)).toContain('capsid protein');
    } finally { ui.unmount(); await repository.close(); usePhageStore.setState(prior); }
  }, 10000);

  it('renders a measured zero GC fraction without treating it as missing or emitting raw text', async () => {
    const prior = usePhageStore.getState();
    const imported = await importLocalGenomes({ name: 'zero.fa', text: '>zero\nAAAATTTT' });
    try {
      usePhageStore.setState({ currentPhage: imported.genomes[0].phage, isLoadingPhage: false });
      const zero = stripVTControlCharacters(renderToString(React.createElement(Header), { columns: 120 }));
      expect(zero).toContain('0.0%');
      usePhageStore.setState({ currentPhage: { ...imported.genomes[0].phage, gcContent: null } });
      const missing = stripVTControlCharacters(renderToString(React.createElement(Header), { columns: 120 }));
      expect(missing).toContain('?%');
    } finally { usePhageStore.setState(prior); }
  });

  it('recomputes real overlay values for an unsampled edit when returning to a genome', async () => {
    const prior = usePhageStore.getState();
    const imported = await importLocalGenomes({ name: 'cache.fa', text: '>query\n' + 'A'.repeat(12000) + '\n>other\nTTTTTTTTTTTT' });
    const queryId = imported.genomes[0].phage.id, otherId = imported.genomes[1].phage.id;
    const base = createLocalGenomeRepository(null, imported.genomes);
    let querySequence = imported.genomes[0].sequence;
    const repository = new Proxy(base, { get(target, property) {
      if (property === 'getSequenceWindow') return async (id: number, start: number, end: number) => id === queryId
        ? querySequence.slice(start, end) : base.getSequenceWindow(id, start, end);
      return Reflect.get(target, property);
    } });
    let output = '';
    const stdout = Object.assign(new Writable({ write(chunk, _encoding, done) { output += chunk.toString(); done(); } }), { columns: 100, rows: 30 });
    const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
    usePhageStore.setState({ phages: [], currentPhage: null, currentPhageIndex: 0, overlays: [], overlayData: {},
      error: null, isLoadingPhage: false, show3DModel: false, model3DFullscreen: false, diffEnabled: false,
      viewMode: 'dna', readingFrame: 0, scrollPosition: 0, quitConfirmPending: false });
    const ui = render(React.createElement(App, { repository }), {
      stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream,
      stderr: stdout as unknown as NodeJS.WriteStream, debug: true, patchConsole: false, exitOnCtrlC: false,
    });
    const ready = async (id: number) => {
      const deadline = Date.now() + 5000;
      while (usePhageStore.getState().currentPhage?.id !== id || !usePhageStore.getState().overlayData.tropism) {
        if (usePhageStore.getState().error) throw new Error(usePhageStore.getState().error!);
        if (Date.now() > deadline) throw new Error('Terminal analysis did not finish: ' + JSON.stringify({
          selected: usePhageStore.getState().currentPhage?.id, expected: id, overlays: Object.keys(usePhageStore.getState().overlayData),
        }) + '\n' + stripVTControlCharacters(output).slice(-1200));
        await new Promise(done => setTimeout(done, 10));
      }
    };
    try {
      await ready(queryId);
      const original = usePhageStore.getState().overlayData.gcSkew as NumericOverlay;
      expect(original.values).toEqual(Array(24).fill(0.5)); // Every GC ratio is zero, normalized as a flat trace.
      querySequence = 'AC' + querySequence.slice(2); // The old two-base sampler never read this position.
      usePhageStore.getState().setCurrentPhageIndex(1);
      await ready(otherId);
      usePhageStore.getState().setCurrentPhageIndex(0);
      await ready(queryId);
      const changed = usePhageStore.getState().overlayData.gcSkew as NumericOverlay;
      // First 500-base window has one C and no G (-1); the rest have zero.
      expect(changed.values).toEqual([0, ...Array(23).fill(1)]);
      expect(original.values).toEqual(Array(24).fill(0.5));
    } finally { ui.unmount(); await repository.close(); usePhageStore.setState(prior); }
  }, 20000);
});

describe('terminal GC count evidence', () => {
  const renderGC = (sequence: string) => stripVTControlCharacters(
    renderToString(React.createElement(GCOverlay, { sequence }), { columns: 100 })
  );

  it('counts ambiguous input separately from AT and preserves inclusive per-base prefixes', () => {
    // Eight input bases: two ambiguous, two G, two C, one A and one T.
    const result = computeTerminalGCSkew('nnGGccAt');
    expect(result.scan.sequenceLength).toBe(8);
    expect(result.scan.resolvedBases).toBe(6);
    expect(result.scan.gcBases).toBe(4);
    expect([result.gcPercent, result.atPercent, result.ambiguousPercent]).toEqual([50, 25, 25]);
    expect(result.values).toEqual([0, 0, 1, 2, 1, 0, 0, 0]);
    expect(result.scan.originPosition).toBe(0);
    expect(result.scan.terminusPosition).toBe(3);
    const rendered = renderGC('nnGGccAt');
    expect(rendered).toMatch(/GC Content:\s+50\.0%/);
    expect(rendered).toMatch(/AT Content:\s+25\.0%/);
    expect(rendered).toMatch(/Ambiguous:\s+25\.0%/);
    expect(rendered).toContain('Percent of all 8 bases; 6 resolved A/C/G/T.');
  });

  it('plots literal cumulative counts even when normalized window ratios are cached', () => {
    const saved = usePhageStore.getState();
    try {
      usePhageStore.setState({ overlayData: {} });
      const fresh = renderGC('GGGCCC');
      usePhageStore.setState({ overlayData: { gcSkew: {
        id: 'gcSkew', label: 'GC skew', values: [0, 1], width: 2,
      } } });
      const cached = renderGC('GGGCCC');
      // Hand counts are [1, 2, 3, 2, 1, 0], not the cached [0, 1].
      expect(cached).toBe(fresh);
      expect(cached).toContain('min: 0.00 │ max: 3.00');
      expect(cached).toContain('First sampled minimum: 6 bp');
      expect(cached).toContain('First sampled maximum: 3 bp');
      expect(cached).not.toContain('Origin (min skew)');
      expect(cached).not.toContain('Terminus (max skew)');
      const changed = renderGC('CCCGGG');
      expect(changed).toContain('min: -3.00 │ max: 0.00');
      expect(changed).toContain('First sampled minimum: 3 bp');
      expect(changed).toContain('First sampled maximum: 6 bp');
    } finally { usePhageStore.setState(saved); }
  });

  it('withholds extrema for missing GC information and distinguishes unknown from AT', () => {
    for (const [sequence, expectedAT, expectedAmbiguous] of [['NNRY', 0, 100], ['ATAT', 100, 0]] as const) {
      const result = computeTerminalGCSkew(sequence);
      expect([result.gcPercent, result.atPercent, result.ambiguousPercent]).toEqual([0, expectedAT, expectedAmbiguous]);
      expect(result.scan.originPosition).toBeNull();
      expect(result.scan.terminusPosition).toBeNull();
      const rendered = renderGC(sequence);
      expect(rendered).toContain('First sampled minimum: unavailable');
      expect(rendered).toContain('First sampled maximum: unavailable');
      expect(rendered).not.toContain('NaN');
      expect(rendered).not.toContain('Infinity');
    }
    expect(renderGC('NNRY')).toMatch(/AT Content:\s+0\.0%/);
    expect(renderGC('')).toContain('No sequence loaded');
    expect(renderGC('')).not.toContain('First sampled minimum:');
    expect(renderGC('G')).toContain('First sampled minimum: unavailable');
  });

  it('uses the first tied sampled coordinate and keeps its 1-based display separate', () => {
    const result = computeTerminalGCSkew('GCGC');
    expect(result.values).toEqual([1, 0, 1, 0]);
    expect(result.scan.originPosition).toBe(1);
    expect(result.scan.terminusPosition).toBe(0);
    const rendered = renderGC('GCGC');
    expect(rendered).toContain('First sampled minimum: 2 bp');
    expect(rendered).toContain('First sampled maximum: 1 bp');
  });

  it('bounds long-genome sampling without dropping intervening bases from prefix counts', () => {
    const result = computeTerminalGCSkew('G' + 'C'.repeat(40000));
    expect(result.stepSize).toBe(3);
    expect(result.values.length).toBe(13334);
    expect(result.values.length).toBeLessThanOrEqual(20000);
    expect(result.scan.resolvedBases).toBe(40001);
    expect(result.scan.gcBases).toBe(40001);
    expect(result.values.slice(0, 4)).toEqual([1, -2, -5, -8]);
    expect(result.values.at(-1)).toBe(-39998);
    expect(result.scan.originPosition).toBe(39999);
    expect(result.scan.terminusPosition).toBe(0);
  });
});

describe('imported terminal genome views', () => {
  it('keeps genuine cached palindrome marks separate from full source-owned repeat evidence', () => {
    expect(computeRepeatMarks('NNNNNNNN').positions).toEqual([]);
    expect(computeRepeatMarks('GAANTTC').positions).toEqual([]);
    expect(findTerminalPalindromes('gaattc')).toEqual([{ pos: 1, len: 6 }]);
    const marks = computeRepeatMarks('GAATTC');
    expect(marks.positions).toEqual([1]);
    expect(marks.lengths).toEqual([6]);
    const saved = usePhageStore.getState();
    try {
      usePhageStore.setState({ overlayData: { repeats: marks } });
      const rendered = stripVTControlCharacters(renderToString(React.createElement(RepeatOverlay,
        { source: null, isCurrentSource: () => false, onClose: () => {} }), { columns: 100 }));
      expect(rendered).toContain('Waiting for the complete accepted genome');
      expect(rendered).not.toContain('len=6');
    } finally { usePhageStore.setState(saved); }
  });

  it('renders a circular origin cut, correct cut count and separated ladder bands', async () => {
    const { genomes } = await importLocalGenomes({ name: 'origin.fasta', text: '>Origin digest [topology=circular]\nAATTCAAAAG\n' });
    const saved = usePhageStore.getState();
    try {
      usePhageStore.setState({ currentPhage: genomes[0].phage });
      const circular = stripVTControlCharacters(renderToString(React.createElement(GelView, { sequence: genomes[0].sequence }), { columns: 100 }));
      expect(circular).toContain('Cuts: 1; fragments: 1');
      expect(circular).toContain('10 bp');
      expect(circular).toContain('Topology: circular');
      const rows = [20000, 10000, 5000, 2000, 1000, 500, 200].map(size => circular.split('\n').findIndex(line => line.includes(`—${size}—`)));
      expect(rows.every(row => row >= 0)).toBe(true);
      expect(rows.map(row => row - rows[0])).toEqual([0, 3, 5, 8, 10, 12, 15]);
      const phage = genomes[0].phage;
      usePhageStore.setState({ currentPhage: { ...phage, localGenome: { ...phage.localGenome!, topology: 'linear' } } });
      const linear = stripVTControlCharacters(renderToString(React.createElement(GelView, { sequence: genomes[0].sequence }), { columns: 100 }));
      expect(linear).toContain('Cuts: 0; fragments: 1');
      expect(linear).toContain('Topology: linear');
    } finally { usePhageStore.setState(saved); }
  });

  it('renders the hand-derived joined-CDS gaps and no invented private 3D model', async () => {
    const input = 'LOCUS       X 24 bp DNA circular\nFEATURES             Location/Qualifiers\n     CDS             complement(join(1..6,19..24))\nORIGIN\n        1 atgaaacccgggtttaaaccctag\n//\n';
    const { genomes } = await importLocalGenomes({ name: 'x.gb', text: input });
    const saved = usePhageStore.getState();
    try {
      usePhageStore.setState({ currentPhage: genomes[0].phage, scrollPosition: 0, viewMode: 'dna', overlayData: {}, show3DModel: true });
      const rendered = stripVTControlCharacters(renderToString(React.createElement(GeneMap, { width: 90, showDensityHistogram: false }), { columns: 100 }));
      const genesLine = rendered.split('\n').find(line => line.includes('Genes '));
      const bar = genesLine?.match(/[▼█▓◆·?]+/)?.[0];
      // 80 columns / 24 bases: 20 CDS, 40 gap, 20 CDS; column zero is the cursor.
      expect(bar).toBe(`▼${'█'.repeat(19)}${'·'.repeat(40)}${'█'.repeat(20)}`);
      const model = stripVTControlCharacters(renderToString(React.createElement(Model3DView, { width: 30, height: 16 }), { columns: 100 }));
      expect(model).toContain('No model');
      expect(model).not.toContain(genomes[0].phage.slug!);
      const fold = stripVTControlCharacters(renderToString(React.createElement(FoldQuickview, {
        embeddings: [{ geneId: genomes[0].phage.genes[0].id, vector: [1, 0], length: 4, name: 'Curated collision', product: null }],
        genomeSequence: genomes[0].sequence,
      }), { columns: 100 }));
      expect(fold).toContain('Fold reference data was not supplied');
      expect(fold).not.toContain('Novelty:');
      expect(fold).not.toContain('Nearest folds');
    } finally { usePhageStore.setState(saved); }
  });
});

// The App component is tightly coupled to Ink and the database, so we test
// the navigation helpers directly. These are the same functions used by the
// `[` / `]` key handlers.
describe('gene jump helpers', () => {
  const genes: GeneInfo[] = [
    { id: 1, name: 'A', startPos: 0, endPos: 100, strand: '+', type: 'CDS', product: null, locusTag: null },
    { id: 2, name: 'B', startPos: 250, endPos: 400, strand: '-', type: 'CDS', product: null, locusTag: null },
    { id: 3, name: 'C', startPos: 500, endPos: 700, strand: '+', type: 'CDS', product: null, locusTag: null },
  ];

  describe('findNextGenePosition', () => {
    it('jumps to the next gene start in DNA view', () => {
      expect(findNextGenePosition(genes, 0, 'dna')).toBe(250);
      expect(findNextGenePosition(genes, 250, 'dna')).toBe(500);
      expect(findNextGenePosition(genes, 500, 'dna')).toBeNull();
    });

    it('jumps to the next gene start in AA view (base-pair / 3)', () => {
      expect(findNextGenePosition(genes, 0, 'aa')).toBe(83); // floor(250 / 3)
      expect(findNextGenePosition(genes, 83, 'aa')).toBe(166); // floor(500 / 3)
    });

    it('returns null when there is no later gene', () => {
      expect(findNextGenePosition(genes, 600, 'dna')).toBeNull();
      expect(findNextGenePosition([], 0, 'dna')).toBeNull();
    });
  });

  describe('findPreviousGenePosition', () => {
    it('jumps to the previous gene start in DNA view', () => {
      expect(findPreviousGenePosition(genes, 600, 'dna')).toBe(500);
      expect(findPreviousGenePosition(genes, 500, 'dna')).toBe(250);
      expect(findPreviousGenePosition(genes, 0, 'dna')).toBeNull();
    });

    it('jumps to the previous gene start in AA view', () => {
      expect(findPreviousGenePosition(genes, 200, 'aa')).toBe(166); // floor(500 / 3)
      expect(findPreviousGenePosition(genes, 82, 'aa')).toBe(0);
    });

    it('returns null when there is no earlier gene', () => {
      expect(findPreviousGenePosition(genes, 0, 'dna')).toBeNull();
      expect(findPreviousGenePosition([], 0, 'dna')).toBeNull();
    });
  });

  describe('genePositionToScroll', () => {
    it('maps base-pair coordinates unchanged for DNA and dual views', () => {
      expect(genePositionToScroll(300, 'dna')).toBe(300);
      expect(genePositionToScroll(300, 'dual')).toBe(300);
    });

    it('maps base-pair coordinates to codon positions for AA view', () => {
      expect(genePositionToScroll(0, 'aa')).toBe(0);
      expect(genePositionToScroll(2, 'aa')).toBe(0);
      expect(genePositionToScroll(3, 'aa')).toBe(1);
      expect(genePositionToScroll(299, 'aa')).toBe(99);
    });
  });
});

/**
 * Modifier-bearing keys must not be shadowed by plain letters.
 *
 * Ink reports Ctrl+F as input 'f' with ctrl set, and Shift+Y as input 'Y' with
 * shift set. The input handler was one long if/else-if chain that tested
 * `input` without checking modifiers first, so whichever branch was written
 * earlier won:
 *
 *   Ctrl+F   documented as fold quickview   -> cycled the reading frame
 *   Ctrl+P   documented as command palette   -> opened the promoter overlay
 *   Shift+Y  documented as synteny           -> opened transcription flow
 *
 * Shift+A, Shift+G, Shift+P and Shift+S happened to sit before their
 * plain-letter branches and so worked. That is the tell that this was an
 * ordering accident rather than a design: the behaviour depended on the order
 * two unrelated branches were written in.
 */
describe('modifier key dispatch', () => {
  const fired: string[] = [];
  const bindings: ModifierBinding[] = [
    { ctrl: true, keys: ['f', 'F'], run: () => fired.push('ctrl+f') },
    { ctrl: true, keys: ['p', 'P'], run: () => fired.push('ctrl+p') },
    { shift: true, keys: ['y', 'Y'], run: () => fired.push('shift+y') },
    { shift: true, keys: ['a', 'A'], run: () => fired.push('shift+a') },
  ];

  const press = (input: string, key: { ctrl?: boolean; shift?: boolean }) =>
    matchModifierBinding(bindings, input, key)?.keys.join('');

  it('matches Ctrl+F, which Ink reports as lowercase f with ctrl', () => {
    expect(press('f', { ctrl: true })).toBe('fF');
  });

  it('matches Shift+Y, which Ink reports as uppercase Y with shift', () => {
    expect(press('Y', { shift: true })).toBe('yY');
  });

  it('does not match a plain letter against a ctrl binding', () => {
    // The half of the bug that mattered in the other direction: if matching
    // were loose, pressing 'f' would open the fold quickview instead of
    // cycling the reading frame.
    expect(press('f', {})).toBeUndefined();
    expect(press('p', {})).toBeUndefined();
  });

  it('does not match a shift binding when ctrl is also held', () => {
    // Exact matching on BOTH modifiers. Ctrl+Shift+Y is not Shift+Y.
    expect(press('Y', { shift: true, ctrl: true })).toBeUndefined();
  });

  it('does not match a ctrl binding when shift is also held', () => {
    expect(press('f', { ctrl: true, shift: true })).toBeUndefined();
  });

  it('distinguishes two bindings that share a letter', () => {
    // Ctrl+P is the command palette; Shift+P is phase portraits. A matcher that
    // ignored which modifier was held would fire the wrong one.
    expect(press('p', { ctrl: true })).toBe('pP');
    expect(press('P', { shift: true })).toBeUndefined(); // no shift+p in this fixture
  });

  it('runs the bound action', () => {
    fired.length = 0;
    matchModifierBinding(bindings, 'f', { ctrl: true })?.run();
    expect(fired).toEqual(['ctrl+f']);
  });
});

/**
 * The structural half. The matcher above can be correct while the handler still
 * consults it too late, which is precisely the bug that existed: the modifier
 * branches were present and unreachable.
 */
describe('the modifier table is consulted before the plain-letter chain', () => {
  const src = readFileSync(join(import.meta.dir, 'App.tsx'), 'utf8');

  it('dispatches modifiers before any plain-letter comparison in the handler', () => {
    const handlerStart = src.indexOf('useInput((input, key) => {');
    expect(handlerStart).toBeGreaterThan(0);
    const handler = src.slice(handlerStart);

    const dispatchAt = handler.indexOf('matchModifierBinding(modifierBindings');
    expect(dispatchAt).toBeGreaterThan(0);

    // The first plain-letter branch of the main chain. Anything matching
    // `input === '<single char>'` after the dispatch is fine; before it is the
    // bug. The fullscreen-3D block runs earlier and returns, so search from the
    // point where the shared handler proper begins.
    const chainStart = handler.indexOf("const promote = (level: ExperienceLevel)");
    expect(chainStart).toBeGreaterThan(0);
    expect(dispatchAt).toBeGreaterThan(chainStart);

    const between = handler.slice(chainStart, dispatchAt);
    expect(between).not.toMatch(/input === '[a-zA-Z]'/);
  });

  it('leaves no modifier test in the plain-letter chain', () => {
    // Every key.ctrl / key.shift test should now live in the table. A stray one
    // in the chain means a binding is back to depending on branch order.
    const handlerStart = src.indexOf('useInput((input, key) => {');
    const dispatchEnd =
      src.indexOf('matchModifierBinding(modifierBindings', handlerStart);
    const chain = src.slice(dispatchEnd);
    const code = chain
      .split('\n')
      .filter(l => !l.trimStart().startsWith('//'))
      .join('\n');
    expect(code).not.toMatch(/key\.ctrl/);
    expect(code).not.toMatch(/key\.shift/);
  });

  it('has no F-key in the escape table without a handler', () => {
    // F12 sat in the table with no handler, so pressing it did nothing while
    // the table implied it was bound.
    const fKeySrc = readFileSync(join(import.meta.dir, 'terminal-function-keys.ts'), 'utf8');
    const table = fKeySrc.slice(fKeySrc.indexOf('const FUNCTION_KEYS'), fKeySrc.indexOf('};', fKeySrc.indexOf('const FUNCTION_KEYS')));
    const declared = [...table.matchAll(/'(F\d+)'/g)].map(m => m[1]);
    expect(declared.length).toBeGreaterThan(0);
    for (const f of new Set(declared)) {
      expect(src).toContain(`fKey === '${f}'`);
    }
  });
});

/**
 * The TUI must read the same database the web app does.
 *
 * `packages/tui/src/index.tsx` resolved `${cwd}/phage.db` BEFORE
 * `${cwd}/packages/web/public/phage.db`. Both exist in a working tree and they
 * are not the same file:
 *
 *   phage.db                      build intermediate, gitignored
 *   packages/web/public/phage.db  committed, shipped, read by the web app
 *
 * `bun run build:db` writes the first; `scripts/build-web-db.ts` then VACUUMs it
 * into the second. Critically, the plain `build:db` produces NO Pfam domains and
 * NO ESM2 embeddings -- those come from `build:db:annotated`. So a developer who
 * ran the plain build got a TUI missing those annotations while the web app
 * showed them, with nothing to indicate the two were reading different files.
 *
 * These are source-level assertions because the resolver reads the filesystem
 * and process.cwd(); asserting on the ORDER of the candidate list is what
 * actually pins the behaviour.
 */
describe('database resolution prefers the committed database', () => {
  const src = readFileSync(join(import.meta.dir, '../index.tsx'), 'utf8');

  const indexOfCandidate = (needle: string): number => src.indexOf(needle);

  it('reads the resolver source', () => {
    expect(src).toContain('getCandidateDbPaths');
  });

  it('puts the committed database ahead of the build intermediate', () => {
    const committed = indexOfCandidate("'packages', 'web', 'public', 'phage.db'");
    const intermediate = indexOfCandidate("add(path.join(process.cwd(), 'phage.db'))");
    expect(committed).toBeGreaterThan(0);
    expect(intermediate).toBeGreaterThan(0);
    expect(committed).toBeLessThan(intermediate);
  });

  it('still honours the explicit override ahead of both', () => {
    // Someone iterating on the pipeline needs a way to point at their own file.
    const override = indexOfCandidate('PHAGE_EXPLORER_DB_PATH');
    const committed = indexOfCandidate("'packages', 'web', 'public', 'phage.db'");
    expect(override).toBeGreaterThan(0);
    expect(override).toBeLessThan(committed);
  });

  it('keeps the intermediate as a fallback rather than dropping it', () => {
    // A fresh clone that has run build:db but has no committed database must
    // still work, so the intermediate stays in the list.
    expect(indexOfCandidate("add(path.join(process.cwd(), 'phage.db'))")).toBeGreaterThan(0);
  });

  it('says which database it chose when a different one is being shadowed', () => {
    // Silently preferring one of two databases is how the original confusion
    // arose. The warning names both and how to override.
    expect(src).toContain('warnIfShadowedDatabase');
    expect(src).toContain('being ignored');
    expect(src).toContain('PHAGE_EXPLORER_DB_PATH to');
  });
});
