import { describe, expect, it, spyOn } from 'bun:test';
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { createRestrictionDigestRecord } from '../../../core/src/analysis/restriction-digest';
import { reconstructProphageExcision, createProphageExcisionRecord, type ProphageExcisionInput } from '../../../core/src/analysis/prophage-excision';
import { executeResearchRequest, type ResearchWorkerResult } from './research-workflow.worker';
import { RESEARCH_EXPERIMENT_LIMIT, ResearchExperimentSession, type ResearchExperimentWorker } from './ResearchExperimentSession';

type Request = Parameters<ResearchExperimentWorker['postMessage']>[0];
type Replayed = Extract<ResearchWorkerResult, { type: 'experiment-replayed' }>;
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}
class ManualWorker implements ResearchExperimentWorker {
  onmessage: ResearchExperimentWorker['onmessage'] = null;
  onerror: ResearchExperimentWorker['onerror'] = null;
  onmessageerror: ResearchExperimentWorker['onmessageerror'] = null;
  request: Request | null = null;
  terminated = 0;
  constructor(private readonly posted: (worker: ManualWorker) => void) {}
  postMessage(request: Request) { this.request = request; this.posted(this); }
  terminate() { this.terminated++; }
  result(result: ResearchWorkerResult) { this.onmessage?.({ data: { type: 'result', result } } as MessageEvent); }
  error(message: string) { this.onmessage?.({ data: { type: 'error', message } } as MessageEvent); }
}
function harness(timeoutMs = 300000) {
  let waiting = deferred<ManualWorker>();
  const workers: ManualWorker[] = [];
  const session = new ResearchExperimentSession(() => {
    const worker = new ManualWorker(value => waiting.resolve(value));
    workers.push(worker); return worker;
  }, timeoutMs);
  session.activate();
  return { session, workers, async start<T>(action: () => Promise<T>) {
    waiting = deferred<ManualWorker>();
    const completion = action(), worker = await waiting.promise;
    return { completion, worker };
  } };
}
async function answer(job: { worker: ManualWorker; completion: Promise<boolean> }) {
  job.worker.result(await executeResearchRequest(job.worker.request!));
  expect(await job.completion).toBe(true);
}
async function digestRecord() {
  return createRestrictionDigestRecord('GAATTCAA', { enzymes: ['EcoRI'], topology: 'circular' },
    { accession: 'PRIVATE_DIGEST', source: 'local' });
}
async function excisionRecord() {
  const input: ProphageExcisionInput = {
    format: 'phage-explorer-prophage-excision', version: 1,
    locus: { name: 'Origin-crossing arithmetic control', accession: null, sequence: 'TTGATTAACCGACG', topology: 'circular',
      source: { kind: 'local', reference: 'Declared synthetic arithmetic fixture', version: '1', license: null } },
    attL: { start: 10, end: 12, strand: '+', evidence: 'Declared GA core' },
    attR: { start: 2, end: 4, strand: '+', evidence: 'Declared GA core' },
  };
  return createProphageExcisionRecord(input, reconstructProphageExcision(input, { flankLength: 2 }));
}

describe('standalone browser experiment execution', () => {
  it('verifies a browser simulation export in the standalone worker without ambient selection', async () => {
    const { createSimulationAPI } = await import('./simulation-runtime');
    const { getAllSimulations } = await import('../../../core/src/simulation-implementations');
    const { createSimulationExperimentRecord } = await import('../../../core/src/simulation-experiment');
    const api = createSimulationAPI(getAllSimulations());
    const initial = await api.init({ simId: 'packaging-motor', seed: 19 });
    const final = await api.step({ state: initial, dt: .25 });
    const record = await createSimulationExperimentRecord({ simId: 'packaging-motor', phage: null, seed: 19,
      parameters: initial.params, stepDeltas: [.25], initialState: initial, finalState: final });
    const session = new ResearchExperimentSession(() => new Worker(new URL('./research-workflow.worker.ts', import.meta.url),
      { type: 'module' }) as unknown as ResearchExperimentWorker);
    session.activate();
    try {
      const original = '\uFEFF\r\n' + JSON.stringify(record, null, 2);
      expect(await session.openText(original, 'Captured motor simulation')).toBe(true);
      expect(session.getSnapshot().document?.verified).toBeNull();
      expect(await session.export('original')).toBe(original);
      expect(await session.verify()).toBe(true);
      expect(session.getSnapshot().document?.verified?.record).toEqual(record);
      expect(session.getSnapshot().document?.verified?.formats).toEqual(['json']);
      expect(await session.export('json')).toBe(serializeAnalysisRecord(record));
      const altered = structuredClone(record);
      (altered.fields.finalState.value as { time: number }).time = 900;
      expect(await session.openText(serializeAnalysisRecord(await createAnalysisRecord(altered)))).toBe(true);
      expect(await session.verify()).toBe(false);
      expect(session.getSnapshot().error).toMatch(/differs/);
      expect(session.getSnapshot().document?.verified).toBeNull();
    } finally { session.deactivate(); }
  }, 30000);

  it('reopens annotated CDS and recoded consequences through real workers with exact sources and verified tables', async () => {
    const { createGenomeCdsExperiment, exportGenomeCdsTable } = await import('../../../core/src/genome-cds-export');
    const { createCdsConsequenceExperiment, exportCdsConsequenceTable } = await import('../../../core/src/analysis/cds-consequences');
    // Table 4 initiates TTA as Met and translates internal TGA as Trp.
    // ATG/TGG has the same protein, so both changed codons are synonymous.
    const input = { name: 'private recoded α.gb', text: '\uFEFF' + [
      'LOCUS       RECODED 9 bp DNA linear', 'VERSION     RECODED.1', 'FEATURES             Location/Qualifiers',
      '     CDS             1..9', '                     /transl_table=4', 'ORIGIN', '        1 ttatgataa', '//', '',
    ].join('\r\n') };
    const cds = await createGenomeCdsExperiment(input);
    const consequences = await createCdsConsequenceExperiment({ name: 'Explicit synonymous substitutions', source: 'local', sequences: [
      { id: 'r', description: 'Supplied reference', sequence: 'TTATGATAA' },
      { id: 'q', description: 'Both codons changed', sequence: 'ATGTGGTAA' },
    ] }, input, { referenceId: 'r', terminalGaps: 'missing' });
    const session = new ResearchExperimentSession(() => new Worker(new URL('./research-workflow.worker.ts', import.meta.url),
      { type: 'module' }) as unknown as ResearchExperimentWorker);
    session.activate();
    try {
      for (const [record, table] of [[cds.record, exportGenomeCdsTable(cds)],
        [consequences.record, exportCdsConsequenceTable(consequences)]] as const) {
        const original = '\uFEFF \r\n' + JSON.stringify(record) + '\r\n ', bytes = new TextEncoder().encode(original);
        expect(await session.openFile({ name: 'private experiment.json', size: bytes.length, arrayBuffer: async () => bytes.slice().buffer })).toBe(true);
        expect(session.getSnapshot().document?.verified).toBeNull();
        expect(await session.export('original')).toBe(original);
        expect(await session.verify()).toBe(true);
        const verified = session.getSnapshot().document!.verified!;
        expect(verified.record).toEqual(record); expect(verified.formats).toEqual(['json', 'tsv']);
        expect(verified.record.inputs.some(source => JSON.stringify(source.data) === JSON.stringify(input))).toBe(true);
        if (record.method.id === 'genome-annotated-cds-export') {
          expect((verified.record.fields.cds.value as unknown as typeof cds.result).rows[0].protein).toBe('MW*');
        } else {
          const rows = verified.record.fields.consequences.value as unknown as typeof consequences.consequences;
          expect(rows[0].queryProtein).toBe('MW*'); expect(rows[0].effects).toEqual(['synonymous']);
        }
        expect(await session.export('json')).toBe(serializeAnalysisRecord(record));
        expect(await session.export('tsv')).toBe(table);
        expect(await session.export('fasta')).toBeNull(); // CDS DNA versus protein requires an explicit molecule choice.
        expect(session.getSnapshot().document!.verified).toBe(verified);
      }
      const changed = structuredClone(cds.record);
      (changed.fields.cds.value as unknown as typeof cds.result).rows[0].protein = 'MA*';
      const forged = serializeAnalysisRecord(await createAnalysisRecord(changed));
      expect(await session.openText(forged, 'Altered protein')).toBe(true);
      const inspected = session.getSnapshot().document;
      expect(await session.verify()).toBe(false);
      expect(session.getSnapshot().error).toMatch(/differ/);
      expect(session.getSnapshot().document).toBe(inspected);
      expect(session.getSnapshot().document?.verified).toBeNull();
      expect(await session.export('original')).toBe(forged);
    } finally { session.deactivate(); }
  }, 30000);

  it('restores environmental observations and exports missing samples without turning them into observed zeros', async () => {
    const { validateEnvironmentalDataset, analyzeEnvironmentalDataset, createEnvironmentalAnalysisRecord,
      environmentalEvidenceTsv } = await import('../../../core/src/analysis/environmental-evidence');
    const dataset = validateEnvironmentalDataset({ format: 'phage-explorer-environmental', version: 1,
      name: 'Hand-counted sample panel', query: { id: 'private', label: 'Explicit synthetic query', accession: null },
      source: { kind: 'local', study: 'Arithmetic fixture, not empirical research', reference: null, version: '1', license: 'CC0' },
      measurement: { type: 'counts', method: 'Declared fixture counts', normalization: 'Equal sample volumes' },
      samples: [['detected', 8], ['not-detected', 0], ['not-assayed', null]].map(([occurrence, abundance], index) => ({
        id: 'sample-' + index, accession: null, biome: 'freshwater', country: null, location: null,
        collectionDate: index === 0 ? '2024-02' : null, occurrence, abundance,
      })) });
    const analysis = analyzeEnvironmentalDataset(dataset), record = await createEnvironmentalAnalysisRecord(dataset, analysis);
    const session = new ResearchExperimentSession(() => new Worker(new URL('./research-workflow.worker.ts', import.meta.url),
      { type: 'module' }) as unknown as ResearchExperimentWorker);
    session.activate();
    try {
      expect(await session.openText(serializeAnalysisRecord(record))).toBe(true);
      expect(await session.verify()).toBe(true);
      const verified = session.getSnapshot().document!.verified!, result = verified.record.fields.environment.value as unknown as typeof analysis;
      expect(result.totals).toEqual({ samples: 3, assayed: 2, detected: 1, notDetected: 1, notAssayed: 1, located: 0, dated: 1 });
      expect(result.biomes[0].detectionFraction).toBe(.5); expect(result.biomes[0].meanAbundance).toBe(4);
      expect(verified.record.inputs[0].data).toEqual(analysisJson(dataset));
      const table = await session.export('tsv');
      expect(table).toBe(environmentalEvidenceTsv(dataset, analysis));
      expect(table).toContain('not-assayed'); expect(table).toContain('2024-02');
      expect(await session.export('json')).toBe(serializeAnalysisRecord(record));
      expect(session.getSnapshot().document!.verified).toBe(verified);
    } finally { session.deactivate(); }
  }, 30000);

  it('inspects an unknown method without running it, then retains the original when verification is unsupported', async () => {
    const record = await digestRecord();
    const unknown = await createAnalysisRecord({ ...record, method: { ...record.method, id: 'unsupported-method-from-another-version' } });
    const content = serializeAnalysisRecord(unknown);
    const inspected = await executeResearchRequest({ type: 'experiment-inspect', content });
    expect(inspected.type).toBe('experiment-inspected');
    if (inspected.type !== 'experiment-inspected') throw new Error('Expected inspection');
    expect(inspected.record).toEqual(unknown);
    await expect(executeResearchRequest({ type: 'experiment-replay', content, format: 'json' })).rejects.toThrow(/unsupported|not supported/i);
    const h = harness();
    try {
      await answer(await h.start(() => h.session.openText(content, 'Original unknown method')));
      expect(h.session.getSnapshot().document?.verified).toBeNull();
      const original = h.session.getSnapshot().document;
      const verification = await h.start(() => h.session.verify());
      verification.worker.error('The saved method is unsupported.');
      expect(await verification.completion).toBe(false);
      expect(h.session.getSnapshot().document).toBe(original);
      expect(await h.session.export('original')).toBe(content);
      expect(await h.session.export('json')).toBeNull();
    } finally { h.session.deactivate(); }
  });

  it('uses real isolated workers to verify circular digest coordinates, retain BOM bytes and export a complete table', async () => {
    const record = await digestRecord(), original = '\uFEFF \n' + JSON.stringify(record) + '\r\n';
    const bytes = new TextEncoder().encode(original);
    const session = new ResearchExperimentSession(() => new Worker(new URL('./research-workflow.worker.ts', import.meta.url),
      { type: 'module' }) as unknown as ResearchExperimentWorker);
    session.activate();
    try {
      expect(await session.openFile({ name: 'digest.json', size: bytes.length, arrayBuffer: async () => bytes.slice().buffer })).toBe(true);
      expect(session.getSnapshot().document?.content).toBe(original);
      expect(session.getSnapshot().document?.verified).toBeNull();
      expect(await session.export('original')).toBe(original);
      expect(await session.verify()).toBe(true);
      const document = session.getSnapshot().document!;
      expect(document.verified?.record.fields.cutSites.value).toEqual([1]);
      expect(document.verified?.record.fields.fragments.value).toEqual([{ start: 1, end: 1, length: 8, wrapsOrigin: true }]);
      expect(document.verified?.formats).toEqual(['json', 'tsv']);
      expect(await session.export('json')).toBe(serializeAnalysisRecord(record));
      expect(await session.export('tsv')).toContain('1\t1\t8\ttrue\n');
      expect(await session.export('fasta')).toBeNull();
      expect(session.getSnapshot().document).toBe(document);
      expect(await session.openText('{invalid')).toBe(false);
      expect(session.getSnapshot().document).toBe(document);
    } finally { session.deactivate(); }
  }, 30000);

  it('exports every circular excision product through the same real worker replay path', async () => {
    const record = await excisionRecord();
    const session = new ResearchExperimentSession(() => new Worker(new URL('./research-workflow.worker.ts', import.meta.url),
      { type: 'module' }) as unknown as ResearchExperimentWorker);
    session.activate();
    try {
      expect(await session.openText(serializeAnalysisRecord(record))).toBe(true);
      expect(await session.verify()).toBe(true);
      expect(session.getSnapshot().document?.verified?.formats).toContain('fasta');
      const fasta = await session.export('fasta');
      expect(fasta?.trimEnd().split(/^>/m).filter(Boolean).map(part => part.split('\n').slice(1).join('')))
        .toEqual(['GACGTT', 'GATTAACC']);
      expect(fasta).toContain('>excised_phage topology=circular');
      expect(fasta).toContain('source_origin_start0=2');
      expect(fasta).toContain(record.resultId);
    } finally { session.deactivate(); }
  }, 30000);

  it('allows inspection of a freshly rehashed false claim but rejects its actual numerical replay', async () => {
    const original = await digestRecord(), changed = structuredClone(original);
    changed.fields.fragments.value = [{ start: 1, end: 1, length: 999, wrapsOrigin: true }];
    const forged = await createAnalysisRecord(changed), content = serializeAnalysisRecord(forged);
    await parseAnalysisRecord(content);
    const inspection = await executeResearchRequest({ type: 'experiment-inspect', content });
    expect(inspection.type).toBe('experiment-inspected');
    await expect(executeResearchRequest({ type: 'experiment-replay', content, format: 'json' })).rejects.toThrow(/Recomputed restriction/);
  });

  it('rejects a valid foreign record, extra unhashed metadata, wrong raw source digest and malformed export capabilities', async () => {
    const content = serializeAnalysisRecord(await digestRecord());
    const other = await createRestrictionDigestRecord('CCCCCCCC', { enzymes: ['EcoRI'], topology: 'circular' });
    const response = await executeResearchRequest({ type: 'experiment-replay', content, format: 'json' });
    if (response.type !== 'experiment-replayed') throw new Error('Expected replay');
    const mutations: Array<(value: Replayed) => void> = [
      value => { value.inputSha256 = '0'.repeat(64); },
      value => { value.record = other; value.exportText = serializeAnalysisRecord(other); },
      value => { Object.assign(value.record, { unverifiedExtension: { value: 123 } }); value.exportText = serializeAnalysisRecord(value.record); },
      value => { value.formats = ['json', 'json']; },
      value => { value.formats = ['json', 'binary'] as unknown as Replayed['formats']; },
      value => { value.exportText = JSON.stringify(value.record); },
    ];
    for (const change of mutations) {
      const h = harness();
      try {
        await answer(await h.start(() => h.session.openText(content)));
        await answer(await h.start(() => h.session.verify()));
        const accepted = h.session.getSnapshot().document;
        const job = await h.start(() => h.session.verify()), forged = structuredClone(response);
        change(forged); job.worker.result(forged);
        expect(await job.completion).toBe(false);
        expect(h.session.getSnapshot().document).toBe(accepted);
        expect(h.session.getSnapshot().error).not.toBeNull();
        expect(job.worker.terminated).toBe(1);
      } finally { h.session.deactivate(); }
    }
  });

  it('bounds the actual projected output while retaining already verified evidence', async () => {
    const content = serializeAnalysisRecord(await digestRecord()), h = harness();
    try {
      await answer(await h.start(() => h.session.openText(content)));
      await answer(await h.start(() => h.session.verify()));
      const accepted = h.session.getSnapshot().document;
      const job = await h.start(() => h.session.export('tsv'));
      const response = await executeResearchRequest(job.worker.request!);
      if (response.type !== 'experiment-replayed') throw new Error('Expected replay');
      response.exportText = 'x'.repeat(RESEARCH_EXPERIMENT_LIMIT + 1);
      job.worker.result(response);
      expect(await job.completion).toBeNull();
      expect(h.session.getSnapshot().error).toContain('10 MiB');
      expect(h.session.getSnapshot().document).toBe(accepted);
    } finally { h.session.deactivate(); }
  });
});

describe('standalone experiment ownership and cancellation', () => {
  it('preserves accepted evidence across cancellation, replacement, worker failure and deactivation', async () => {
    const content = serializeAnalysisRecord(await digestRecord()), h = harness();
    try {
      await answer(await h.start(() => h.session.openText(content)));
      await answer(await h.start(() => h.session.verify()));
      const accepted = h.session.getSnapshot().document;
      const old = await h.start(() => h.session.verify()), late = old.worker.onmessage!;
      h.session.cancel();
      expect(await old.completion).toBe(false);
      expect(old.worker.terminated).toBe(1);
      const newer = await h.start(() => h.session.openText(content, 'Replacement inspection'));
      late({ data: { type: 'result', result: await executeResearchRequest(old.worker.request!) } } as MessageEvent);
      expect(h.session.getSnapshot().document).toBe(accepted);
      newer.worker.error('Injected input failure');
      expect(await newer.completion).toBe(false);
      expect(h.session.getSnapshot().document).toBe(accepted);
      const last = await h.start(() => h.session.verify());
      h.session.deactivate();
      expect(await last.completion).toBe(false);
      expect(last.worker.terminated).toBe(1);
      expect(h.session.getSnapshot().document).toBe(accepted);
      expect(await h.session.openText(content)).toBe(false);
    } finally { h.session.deactivate(); }
  });

  it('cancels a pending file read before any worker starts and rejects malformed UTF-8 or changed byte counts', async () => {
    const content = serializeAnalysisRecord(await digestRecord()), bytes = new TextEncoder().encode(content);
    const h = harness(), read = deferred<ArrayBuffer>(), started = deferred<void>();
    try {
      const pending = h.session.openFile({ name: 'slow.json', size: bytes.length, arrayBuffer: () => { started.resolve(); return read.promise; } });
      await started.promise; h.session.cancel();
      expect(await pending).toBe(false);
      read.resolve(bytes.slice().buffer); await tick();
      expect(h.workers).toHaveLength(0);
      expect(await h.session.openFile({ name: 'invalid.json', size: 1, arrayBuffer: async () => Uint8Array.of(255).buffer })).toBe(false);
      expect(h.session.getSnapshot().error).toContain('invalid UTF-8');
      expect(await h.session.openFile({ name: 'changed.json', size: 4, arrayBuffer: async () => Uint8Array.of(1).buffer })).toBe(false);
      expect(h.session.getSnapshot().error).toContain('size changed');
      expect(await h.session.openText('🧬'.repeat(RESEARCH_EXPERIMENT_LIMIT / 4 + 1))).toBe(false);
      expect(h.session.getSnapshot().error).toContain('10 MiB');
      expect(h.workers).toHaveLength(0);
    } finally { h.session.deactivate(); }
  });

  it('the deadline covers uncooperative reads and silent workers without accepting a later reply', async () => {
    const content = serializeAnalysisRecord(await digestRecord()), bytes = new TextEncoder().encode(content);
    const reading = harness(20), read = deferred<ArrayBuffer>();
    try {
      expect(await reading.session.openFile({ name: 'never.json', size: bytes.length, arrayBuffer: () => read.promise })).toBe(false);
      expect(reading.session.getSnapshot().error).toContain('timed out');
      read.resolve(bytes.slice().buffer); await tick();
      expect(reading.workers).toHaveLength(0);
    } finally { reading.session.deactivate(); }
    const silent = harness(20);
    try {
      const pending = silent.session.openText(content);
      expect(await pending).toBe(false);
      expect(silent.session.getSnapshot().error).toContain('timed out');
      expect(silent.workers).toHaveLength(1);
      expect(silent.workers[0].terminated).toBe(1);
      expect(silent.session.getSnapshot().busy).toBe(false);
    } finally { silent.session.deactivate(); }
  });

  it('external saved-snapshot cancellation also prevents an in-progress integrity validation from publishing', async () => {
    const content = serializeAnalysisRecord(await digestRecord());
    const response = await executeResearchRequest({ type: 'experiment-inspect', content });
    const h = harness(), external = new AbortController(), digestStarted = deferred<void>(), hash = deferred<ArrayBuffer>();
    const originalDigest = crypto.subtle.digest.bind(crypto.subtle);
    const delayed = spyOn(crypto.subtle, 'digest').mockImplementation((algorithm, bytes) => {
      if (new TextDecoder().decode(bytes) === content) { digestStarted.resolve(); return hash.promise; }
      return originalDigest(algorithm, bytes);
    });
    try {
      const job = await h.start(() => h.session.openText(content, 'Saved snapshot', external.signal));
      job.worker.result(response); await digestStarted.promise;
      expect(job.worker.terminated).toBe(1); // Worker lifetime ended; parent validation is still pending.
      external.abort();
      expect(await job.completion).toBe(false);
      hash.resolve(await originalDigest('SHA-256', new TextEncoder().encode(content)));
      await tick();
      expect(h.session.getSnapshot().document).toBeNull();
      expect(h.session.getSnapshot().busy).toBe(false);
      expect(h.session.getSnapshot().notice).toContain('Cancelled');
    } finally { delayed.mockRestore(); h.session.deactivate(); }
  });

  it('rejects unknown worker response types instead of leaving the workspace busy', async () => {
    const content = serializeAnalysisRecord(await digestRecord()), h = harness();
    try {
      const job = await h.start(() => h.session.openText(content));
      job.worker.result({ type: 'analysis', record: await digestRecord() });
      expect(await job.completion).toBe(false);
      expect(h.session.getSnapshot().error).toContain('unexpected response');
      expect(h.session.getSnapshot().busy).toBe(false);
      expect(job.worker.terminated).toBe(1);
    } finally { h.session.deactivate(); }
  });
});
