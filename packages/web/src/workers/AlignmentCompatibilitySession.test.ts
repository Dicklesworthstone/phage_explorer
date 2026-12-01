import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { createCompatibilityExperiment, exportCompatibilityRecombinationTsv, type CompatibilityInput, type CompatibilityResult } from '../../../core/src/analysis/alignment-compatibility';
import { AlignmentCompatibilityPanel, CompatibilityRecombinationResults, compatibilityDraftFromExperiment,
  compatibilityRequestFromDraft } from '../components/overlays/AlignmentCompatibilityPanel';
import { runTerminalResearchWorker } from '../../../../scripts/research-workflow';
import {
  AlignmentCompatibilitySession, executeCompatibilityRequest, readCompatibilityFile,
  type AlignmentCompatibilityWorker, type AlignmentCompatibilityRequest, type AlignmentCompatibilityWork,
} from './AlignmentCompatibilitySession';

const fixture = (): CompatibilityInput => ({ format: 'phage-explorer-alignment-compatibility', version: 1, name: 'Private four-taxon fixture',
  source: { kind: 'demo', reference: 'Hand-counted, not biological data', version: '1', license: 'CC0' },
  alignment: { fasta: '>a\nAA\n>b\nAG\n>c\nGA\n>d\nGG\n', homologous: true, method: 'Constructed columns', reference: 'Fixture declaration' } });
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
class ManualWorker implements AlignmentCompatibilityWorker {
  onmessage: AlignmentCompatibilityWorker['onmessage'] = null;
  onerror: AlignmentCompatibilityWorker['onerror'] = null;
  onmessageerror: AlignmentCompatibilityWorker['onmessageerror'] = null;
  terminated = false;
  request: AlignmentCompatibilityRequest | null = null;
  terminate = () => { this.terminated = true; };
  postMessage = (request: AlignmentCompatibilityRequest) => { this.request = request; };
  result(value: AlignmentCompatibilityWork) { this.onmessage?.({ data: { kind: 'result', value } } as MessageEvent); }
}
const work = async (): Promise<AlignmentCompatibilityWork> => ({ ...await createCompatibilityExperiment(fixture()), verified: false });
function manual() {
  const workers: ManualWorker[] = [];
  const session = new AlignmentCompatibilitySession(() => { const worker = new ManualWorker(); workers.push(worker); return worker; });
  session.activate(); return { session, workers };
}
describe('owned aligned-site work', () => {
  test('actual isolated workers calculate and freshly replay the complete experiment', async () => {
    const session = new AlignmentCompatibilitySession(() => new Worker(new URL('./alignment-compatibility.worker.ts', import.meta.url), { type: 'module' }) as unknown as AlignmentCompatibilityWorker);
    session.activate();
    try {
      expect(await session.run({ kind: 'analyze', input: fixture() })).toBe(true);
      const accepted = session.getSnapshot().accepted!;
      expect(accepted.result.pairs).toEqual([[0, 1, 1, 1, 1, 1]]);
      const content = serializeAnalysisRecord(accepted.record);
      expect(await session.run({ kind: 'replay', content })).toBe(true);
      expect(session.getSnapshot().accepted?.verified).toBe(true);
      expect(session.getSnapshot().accepted?.record.resultId).toBe(accepted.record.resultId);
      expect(await session.run({ kind: 'replay', content: content.replace(accepted.record.resultId, '0'.repeat(64)) })).toBe(false);
      expect(session.getSnapshot().accepted?.record.resultId).toBe(accepted.record.resultId);
      expect(session.getSnapshot().error).toContain('checksum');
    } finally { session.deactivate(); }
  });
  test('captures direct mutable input before subscriber callbacks can change it', async () => {
    const { session, workers } = manual(), input = fixture();
    const unsubscribe = session.subscribe(() => { input.alignment.fasta = '>changed\nAAAA'; });
    const pending = session.run({ kind: 'analyze', input }); await tick();
    expect(workers[0].request?.kind).toBe('analyze');
    expect((workers[0].request as Extract<AlignmentCompatibilityRequest, { kind: 'analyze' }>).input.alignment.fasta).toContain('>d\nGG');
    unsubscribe(); session.cancel(); expect(await pending).toBe(false);
    expect(workers[0].terminated).toBe(true);
  });
  test('new work owns publication and canceled/late results cannot replace accepted evidence', async () => {
    const { session, workers } = manual(), accepted = await work();
    const first = session.run({ kind: 'analyze', input: fixture() }); await tick(); workers[0].result(accepted);
    expect(await first).toBe(true);
    const obsolete = session.run({ kind: 'analyze', input: fixture() }); await tick();
    const late = workers[1].onmessage;
    const latest = session.run({ kind: 'analyze', input: fixture() }); await tick();
    expect(await obsolete).toBe(false); expect(workers[1].terminated).toBe(true);
    late?.({ data: { kind: 'result', value: { ...accepted, verified: true } } } as MessageEvent);
    expect(session.getSnapshot().accepted?.verified).toBe(false);
    session.deactivate(); expect(await latest).toBe(false);
    expect(session.getSnapshot().busy).toBe(false);
    expect(session.getSnapshot().accepted).toEqual(accepted);
    expect(await session.run({ kind: 'analyze', input: fixture() })).toBe(false);
  });
  test('cancel settles an uncooperative file read, forwards abort, and never launches its late worker', async () => {
    const { session, workers } = manual(); let signal: AbortSignal | undefined;
    let resolve!: (value: AlignmentCompatibilityRequest) => void;
    const pending = session.run(owned => { signal = owned; return new Promise(yes => { resolve = yes; }); });
    await tick(); session.cancel();
    expect(await pending).toBe(false); expect(signal?.aborted).toBe(true);
    resolve({ kind: 'analyze', input: fixture() }); await tick();
    expect(workers.length).toBe(0); expect(session.getSnapshot().busy).toBe(false);
  });
  test('an uncooperative input read has a deadline and releases ownership before any late resolution', async () => {
    let signal: AbortSignal | undefined, resolve!: (value: AlignmentCompatibilityRequest) => void, workers = 0;
    const session = new AlignmentCompatibilitySession(() => { workers++; return new ManualWorker(); }, 5);
    session.activate();
    expect(await session.run(owned => { signal = owned; return new Promise(yes => { resolve = yes; }); })).toBe(false);
    expect(session.getSnapshot().error).toContain('read timed out');
    expect(session.getSnapshot().busy).toBe(false); expect(signal?.aborted).toBe(true);
    resolve({ kind: 'analyze', input: fixture() }); await tick(); expect(workers).toBe(0);
    session.deactivate();
  });
  test('valid worker records still must match the exact submitted source, interval and replay mode', async () => {
    const good = await work(), differentInput = fixture(); differentInput.name = 'Another valid alignment source';
    const otherSource = { ...await createCompatibilityExperiment(differentInput), verified: false };
    const otherInterval = { ...await createCompatibilityExperiment(fixture(), { start: 0, end: 1 }), verified: false };
    const replayRequest: AlignmentCompatibilityRequest = { kind: 'replay', content: serializeAnalysisRecord(good.record) };
    const cases: Array<[AlignmentCompatibilityRequest, AlignmentCompatibilityWork]> = [
      [{ kind: 'analyze', input: fixture() }, otherSource],
      [{ kind: 'analyze', input: fixture() }, otherInterval],
      [{ kind: 'analyze', input: fixture() }, { ...good, verified: true }],
      [replayRequest, { ...otherSource, verified: true }],
      [replayRequest, good],
    ];
    for (const [request, response] of cases) {
      const { session, workers } = manual();
      const pending = session.run(request); await tick(); workers[0].result(response);
      expect(await pending).toBe(false); expect(session.getSnapshot().accepted).toBeNull();
      expect(session.getSnapshot().error).toContain('unbound'); session.deactivate();
    }
  });
  test('termination failures and malformed transport shapes settle without crashing or publishing', async () => {
    const good = await work();
    const malformed = [
      { ...good, result: { ...good.result, sites: [null] } },
      { ...good, record: { ...good.record, inputs: [null] } },
      { ...good, record: { ...good.record, fields: { compatibility: 'bad' } } },
      { ...good, result: { ...good.result, pairs: [[0, 1, 0, 0, 0, 0]] } },
      { ...good, input: { ...good.input, source: { ...good.input.source, kind: ['demo'] } } },
    ];
    for (const value of malformed) {
      const { session, workers } = manual(); const pending = session.run({ kind: 'analyze', input: fixture() }); await tick();
      workers[0].terminate = () => { throw new Error('provider cleanup failure'); };
      workers[0].result(value as unknown as AlignmentCompatibilityWork);
      expect(await pending).toBe(false); expect(session.getSnapshot().busy).toBe(false);
      expect(session.getSnapshot().error).toContain('worker response'); expect(session.getSnapshot().accepted).toBeNull();
      expect(workers[0].onmessage).toBeNull(); session.deactivate();
    }
  });
  test('rehashing malformed worker evidence cannot replace the previous accepted experiment', async () => {
    const good = await work();
    const corruptions: Array<(result: CompatibilityResult) => void> = [
      result => { result.pairs[0] = [0, 1, -1, 1, 1, 3]; },
      result => { result.pairs[0] = [0, 1, 3, 1, 0, 0]; },
      result => { result.taxa[0] = 'not_in_the_alignment'; },
      result => { result.sites[0].assignments = '0101'; },
      result => { result.coverage.incompatiblePairs = 0; },
      result => { result.status = 'no-incompatibility-observed'; },
      result => { result.pairs[0][0] = 1; result.pairs[0][1] = 0; },
      result => { result.excluded.missing.push(0); },
      result => {
        result.sites = []; result.pairs = []; result.excluded.monomorphic = [0, 1];
        result.coverage.eligibleColumns = 0; result.coverage.comparedPairs = 0; result.coverage.incompatiblePairs = 0;
        result.status = 'insufficient-sites';
      },
    ];
    for (const corrupt of corruptions) {
      const fields = structuredClone(good.record.fields), result = fields.compatibility.value as unknown as CompatibilityResult;
      corrupt(result);
      const record = await createAnalysisRecord({ method: good.record.method,
        inputs: good.record.inputs.map(({ id, accession, source, description, data }) => ({ id, accession, source, description, data })),
        parameters: good.record.parameters, seed: good.record.seed, references: good.record.references, fields });
      await parseAnalysisRecord(serializeAnalysisRecord(record));
      const { session, workers } = manual();
      const first = session.run({ kind: 'analyze', input: fixture() }); await tick(); workers[0].result(good);
      expect(await first).toBe(true);
      const pending = session.run({ kind: 'analyze', input: fixture() }); await tick();
      workers[1].result({ ...good, result, record });
      expect(await pending).toBe(false); expect(session.getSnapshot().busy).toBe(false);
      expect(session.getSnapshot().error).toContain('worker response');
      expect(session.getSnapshot().accepted).toBe(good); session.deactivate();
    }
  });
  test('file import enforces actual byte size and strict UTF-8 while preserving a source BOM', async () => {
    const controller = new AbortController();
    const bytes = new TextEncoder().encode('\uFEFF>a\nAA');
    expect(await readCompatibilityFile({ size: bytes.length, arrayBuffer: async () => bytes.buffer }, controller.signal)).toBe('\uFEFF>a\nAA');
    await expect(readCompatibilityFile({ size: 1, arrayBuffer: async () => bytes.buffer }, controller.signal)).rejects.toThrow('size');
    await expect(readCompatibilityFile({ size: 2, arrayBuffer: async () => new Uint8Array([0xc0, 0x80]).buffer }, controller.signal)).rejects.toThrow('UTF-8');
    await expect(readCompatibilityFile({ size: 11, arrayBuffer: async () => bytes.buffer }, controller.signal, 10)).rejects.toThrow('limit');
    controller.abort(); await expect(readCompatibilityFile({ size: 1, arrayBuffer: async () => bytes.buffer }, controller.signal)).rejects.toThrow('cancelled');
  });
  test('request execution rejects unsupported kinds and incompatible saved methods', async () => {
    await expect(executeCompatibilityRequest({ kind: 'wrong' } as unknown as AlignmentCompatibilityRequest)).rejects.toThrow('Unsupported');
    const original = await work(), content = serializeAnalysisRecord(original.record).replace('aligned-dna-site-compatibility', 'different-method');
    await expect(executeCompatibilityRequest({ kind: 'replay', content })).rejects.toThrow('incompatible');
  });
});

describe('conditional minimum recombination in the browser workflow', () => {
  // The three eligible columns encode 0011, 0101 and 0110. Every pair has
  // four haplotypes, but only two disjoint open intervals are available.
  // Missing/constant columns keep the witness coordinates in the source frame.
  const source = (): CompatibilityInput => ({ ...fixture(), name: 'Three pairs, two required crossovers',
    alignment: { ...fixture().alignment,
      fasta: '\uFEFF>a\r\nCANACCACC\r\n>b\r\nCAAGCCGCC\r\n>c\r\nCGAACCGCC\r\n>d\r\nCGAGCCACC\r\n' } });
  const request = (): Extract<AlignmentCompatibilityRequest, { kind: 'analyze' }> => ({
    kind: 'analyze', input: source(), options: { start: 1, end: 8, minimumRecombination: true },
  });

  test('real browser workers retain original-coordinate witnesses and replay the complete conditional result in the native worker', async () => {
    const session = new AlignmentCompatibilitySession(() => new Worker(new URL('./alignment-compatibility.worker.ts', import.meta.url), { type: 'module' }) as unknown as AlignmentCompatibilityWorker);
    session.activate();
    try {
      expect(await session.run(request())).toBe(true);
      const accepted = session.getSnapshot().accepted!, result = accepted.result;
      expect(accepted.record.method.version).toBe('2');
      expect(accepted.input.alignment.fasta).toBe(source().alignment.fasta);
      expect(result.sites.map(site => site.column)).toEqual([1, 3, 6]);
      expect(result.excluded).toEqual({ missing: [2], monomorphic: [4, 5, 7], multiallelic: [], singleton: [] });
      expect(result.pairs).toEqual([[0, 1, 1, 1, 1, 1], [0, 2, 1, 1, 1, 1], [1, 2, 1, 1, 1, 1]]);
      expect(result.coverage.incompatiblePairs).toBe(3);
      expect(result.minimumRecombination).toMatchObject({ method: 'hudson-kaplan-rm', status: 'available', lowerBound: 2,
        witnesses: [{ leftSite: 0, rightSite: 1, leftColumn: 1, rightColumn: 3 },
          { leftSite: 1, rightSite: 2, leftColumn: 3, rightColumn: 6 }] });
      const table = exportCompatibilityRecombinationTsv(accepted);
      expect(table).toContain('1\t2\t4\tA\tG\tA\tG\t1\t1\t1\t1');
      expect(table).toContain('2\t4\t7\tA\tG\tA\tG\t1\t1\t1\t1');
      const content = serializeAnalysisRecord(accepted.record);
      expect(await session.run({ kind: 'replay', content })).toBe(true);
      expect(session.getSnapshot().accepted?.verified).toBe(true);
      expect(serializeAnalysisRecord(session.getSnapshot().accepted!.record)).toBe(content);
      const native = await runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'json' }, AbortSignal.timeout(15000));
      if (native.type !== 'experiment-replayed') throw new Error('Expected a freshly replayed conditional experiment.');
      expect(native.exportText).toBe(content); expect(native.report.method.version).toBe('2');
    } finally { session.deactivate(); }
  }, 20000);

  test('restores exact source, selected interval and inference policy into a reusable draft without changing old method identities', async () => {
    const accepted = await executeCompatibilityRequest(request());
    const draft = compatibilityDraftFromExperiment(accepted);
    expect(draft).toMatchObject({ fasta: source().alignment.fasta, name: source().name, kind: 'demo', reference: source().source.reference,
      version: '1', license: 'CC0', method: source().alignment.method, alignmentReference: source().alignment.reference,
      homologous: true, whole: false, start: '2', end: '8', minimumRecombination: true });
    const rebuilt = await executeCompatibilityRequest(compatibilityRequestFromDraft(draft));
    expect(serializeAnalysisRecord(rebuilt.record)).toBe(serializeAnalysisRecord(accepted.record));
    const whole = compatibilityRequestFromDraft({ ...draft, whole: true });
    expect(whole.options).toEqual({ minimumRecombination: true });
    expect((await executeCompatibilityRequest(whole)).options).toEqual({ start: 0, end: 9, minimumRecombination: true });

    const old = await createCompatibilityExperiment(source(), { start: 1, end: 8 });
    const oldDraft = compatibilityDraftFromExperiment(old);
    expect(oldDraft.minimumRecombination).toBe(false);
    expect(compatibilityRequestFromDraft(oldDraft).options).toEqual({ start: 1, end: 8 });
    expect(serializeAnalysisRecord((await executeCompatibilityRequest(compatibilityRequestFromDraft(oldDraft))).record)).toBe(serializeAnalysisRecord(old.record));
    const disabled = await executeCompatibilityRequest(compatibilityRequestFromDraft({ ...draft, minimumRecombination: false }));
    expect(disabled.record.method.version).toBe('1'); expect(disabled.result.minimumRecombination).toBeUndefined();
    expect(serializeAnalysisRecord(disabled.record)).toBe(serializeAnalysisRecord(old.record));
    expect(compatibilityRequestFromDraft({ ...oldDraft, whole: true }).options).toBeUndefined();
    expect(() => compatibilityRequestFromDraft({ ...draft, homologous: false })).toThrow('Declare');
  });

  test('rejects another valid inference policy and rehashed false or overlapping witnesses without replacing accepted evidence', async () => {
    const good = await executeCompatibilityRequest(request()), { session, workers } = manual();
    try {
      const first = session.run(request()); await tick(); workers[0].result(good); expect(await first).toBe(true);
      const legacy = await executeCompatibilityRequest({ ...request(), options: { start: 1, end: 8 } });
      const mismatched = session.run(request()); await tick(); workers[1].result(legacy);
      expect(await mismatched).toBe(false); expect(session.getSnapshot().accepted).toBe(good);
      const alterations: Array<(result: CompatibilityResult) => void> = [
        result => { result.minimumRecombination!.lowerBound = 3; },
        result => { result.minimumRecombination!.witnesses[1] = { leftSite: 0, rightSite: 2, leftColumn: 1, rightColumn: 6 }; },
        result => { result.minimumRecombination!.witnesses[0].leftColumn = 0; },
        result => { result.minimumRecombination!.assumptions = []; },
      ];
      for (const alter of alterations) {
        const record = structuredClone(good.record), result = record.fields.compatibility.value as unknown as CompatibilityResult;
        alter(result);
        const resigned = await createAnalysisRecord(record), content = serializeAnalysisRecord(resigned);
        await parseAnalysisRecord(content);
        const pending = session.run(request()); await tick();
        workers[workers.length - 1].result({ ...good, result, record: resigned });
        expect(await pending).toBe(false); expect(session.getSnapshot().accepted).toBe(good);
        await expect(executeCompatibilityRequest({ kind: 'replay', content })).rejects.toThrow(/differs|bound|witness/);
      }
    } finally { session.deactivate(); }
  });

  test('captures the opt-in before mutable callbacks and discards a cancelled lower-bound result after newer legacy work', async () => {
    const { session, workers } = manual(), current = request();
    const unsubscribe = session.subscribe(() => { current.options = { start: 1, end: 8 }; });
    try {
      const pending = session.run(current); await tick();
      expect((workers[0].request as Extract<AlignmentCompatibilityRequest, { kind: 'analyze' }>).options)
        .toEqual({ start: 1, end: 8, minimumRecombination: true });
      unsubscribe();
      const bound = await executeCompatibilityRequest(workers[0].request!); const late = workers[0].onmessage!;
      session.cancel(); expect(await pending).toBe(false); expect(workers[0].terminated).toBe(true);
      const replacement = session.run(current); await tick();
      const legacy = await executeCompatibilityRequest(workers[1].request!); workers[1].result(legacy);
      expect(await replacement).toBe(true); expect(session.getSnapshot().accepted?.record.method.version).toBe('1');
      late({ data: { kind: 'result', value: bound } } as MessageEvent);
      expect(session.getSnapshot().accepted).toBe(legacy);
    } finally { unsubscribe(); session.deactivate(); }
  });

  test('presents unavailable and zero bounds distinctly, renders original witness columns and leaves legacy output without a conditional section', async () => {
    const ordinary = await createCompatibilityExperiment(fixture());
    expect(renderToStaticMarkup(createElement(CompatibilityRecombinationResults, { result: ordinary.result }))).toBe('');
    const input = fixture(); input.alignment.fasta = '>a\nAA\n>b\nAA\n>c\nGG\n>d\nGG\n';
    const zero = await createCompatibilityExperiment(input, { minimumRecombination: true });
    expect(zero.result.minimumRecombination?.lowerBound).toBe(0);
    const zeroHtml = renderToStaticMarkup(createElement(CompatibilityRecombinationResults, { result: zero.result }));
    expect(zeroHtml).toContain('Conditional lower bound: 0'); expect(zeroHtml).toContain('Recombination may still have occurred');
    const insufficient = await createCompatibilityExperiment(source(), { start: 1, end: 3, minimumRecombination: true });
    expect(insufficient.result.minimumRecombination?.lowerBound).toBeNull();
    const unavailable = renderToStaticMarkup(createElement(CompatibilityRecombinationResults, { result: insufficient.result }));
    expect(unavailable).toContain('Lower bound unavailable'); expect(unavailable).not.toContain('Conditional lower bound: 0');
    const good = await executeCompatibilityRequest(request());
    const html = renderToStaticMarkup(createElement(CompatibilityRecombinationResults, { result: good.result, onSelectPair: () => {} }));
    expect(html).toContain('Conditional lower bound: 2'); expect(html).toContain('single-crossover recombination events');
    expect(html).toContain('Inspect witness columns 2 and 4'); expect(html).toContain('Inspect witness columns 4 and 7');
    expect(html).toContain('not exact inferred breakpoints'); expect(html).toContain('Infinite-sites, no-homoplasy');
    const controls = renderToStaticMarkup(createElement(AlignmentCompatibilityPanel));
    expect(controls).toContain('Calculate conditional minimum recombination (R_m)');
    const optIn = controls.match(/<input[^>]*aria-label="Calculate conditional minimum recombination \(R_m\)"[^>]*>/)?.[0];
    expect(optIn).toBeDefined(); expect(optIn).not.toContain('checked');
  });
});
