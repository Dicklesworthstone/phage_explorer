import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import snapshot from '../../../../data/protein-references/lambda-lamb-v1.json';
import { analysisJson, createAnalysisRecord, serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { parseProteinReferenceBundle, parseProteinAlignmentFasta, PROTEIN_ALIGNMENT_LIMITS, prepareProteinCoordinateInput, PROTEIN_COORDINATE_LIMITS, validateProteinCoordinateInput } from '../../../core/src/protein-reference';
import { importLocalGenomes } from '../../../core/src/genome-import';
import { type ProteinStructureOptions } from '../../../core/src/analysis/tail-fiber-structure';
import { type ProteinSuperpositionInput } from '../../../core/src/analysis/protein-superposition';
import { replaySavedResearch } from '../db/research-storage';
import {
  ProteinEvidenceSession, executeProteinEvidenceRequest, readProteinEvidenceFile, captureProteinGenomicCds,
  type ProteinEvidenceWorker, type ProteinEvidenceRequest, type ProteinEvidenceMessage, type ProteinEvidenceOrigin,
} from './ProteinEvidenceSession';

const origin: ProteinEvidenceOrigin = { kind: 'reference-file', name: 'exact-reference.json' };

const genomicSource = { name: 'private-original.gb', text: '\uFEFFLOCUS       PRIVATE 14 bp DNA circular\r\nACCESSION   PRIVATE\r\nVERSION     PRIVATE.1\r\n' +
  'FEATURES             Location/Qualifiers\r\n     CDS             join(1..3,8..14)\r\n' +
  '                     /codon_start=2\r\n                     /transl_table=15\r\n                     /translation="MQ"\r\n' +
  'ORIGIN\r\n        1 aatccccgtagtaa\r\n//\r\n' };
async function loadedGenomicSource() {
  const imported = await importLocalGenomes(genomicSource), genome = imported.genomes[0];
  const repository = { getFullGenomeLength: async () => genome.sequence.length,
    getSequenceWindow: async () => genome.sequence };
  return { imported, genome, repository };
}

describe('complete current-genome CDS capture', () => {
  it('retains the original private source and captures annotation before asynchronous repository reads', async () => {
    const { imported, genome, repository } = await loadedGenomicSource();
    const phage = structuredClone(genome.phage);
    const pending = captureProteinGenomicCds(repository, phage, 1, imported.genomes, new AbortController().signal);
    phage.genes[0].name = 'Changed after submit';
    const linked = await pending;
    assert.deepEqual(linked.source.input, genomicSource);
    assert.equal(linked.source.contentId, genome.phage.localGenome!.contentId);
    assert.equal(linked.protein.sequence, 'MQ'); assert.equal(linked.reference.codonStart, 2);
    assert.equal(linked.gene.name, genome.phage.genes[0].name);
  });

  it('captures complete catalog bases, original annotation rows and explicit catalog provenance', async () => {
    const { genome, repository } = await loadedGenomicSource();
    const phage = { ...genome.phage, id: 17, slug: 'catalog-private', localGenome: undefined };
    const linked = await captureProteinGenomicCds({ ...repository,
      getOfflineDataset: () => ({ describe: () => ({ contentVersion: '7'.repeat(64) }) }) }, phage, 1, [], new AbortController().signal);
    const source = JSON.parse(linked.source.input.text);
    assert.equal(source.format, 'phage-explorer-catalog-snapshot');
    assert.equal(source.provenance.contentVersion, '7'.repeat(64));
    assert.equal(source.genome.sequence, genome.sequence); assert.deepEqual(source.genome.genes, phage.genes);
    assert.equal(linked.genome.phage.localGenome!.format, 'catalog-snapshot'); assert.equal(linked.protein.sequence, 'MQ');
  });

  it('refuses missing originals, truncated bases and same-ID source or annotation mismatches', async () => {
    const { imported, genome, repository } = await loadedGenomicSource(), signal = new AbortController().signal;
    await assert.rejects(captureProteinGenomicCds(repository, genome.phage, 1, [], signal), /original source/);
    await assert.rejects(captureProteinGenomicCds({ ...repository, getSequenceWindow: async () => genome.sequence.slice(0, -1) },
      genome.phage, 1, imported.genomes, signal), /incomplete/);
    await assert.rejects(captureProteinGenomicCds({ ...repository, getSequenceWindow: async () => 'C' + genome.sequence.slice(1) },
      genome.phage, 1, imported.genomes, signal), /differ/);
    const phage = structuredClone(genome.phage); phage.genes[0].name = 'Another annotation';
    await assert.rejects(captureProteinGenomicCds(repository, phage, 1, imported.genomes, signal), /annotation differ/);
    await assert.rejects(captureProteinGenomicCds(repository, genome.phage, 2, imported.genomes, signal), /exactly one/);
  });

  it('stops capture on cancellation and an in-place dataset version change', async () => {
    const { imported, genome, repository } = await loadedGenomicSource();
    let finish!: (value: string) => void;
    const controller = new AbortController();
    const pending = captureProteinGenomicCds({ ...repository, getSequenceWindow: () => new Promise(done => { finish = done; }) },
      genome.phage, 1, imported.genomes, controller.signal);
    await tick(); controller.abort(); await assert.rejects(pending, /cancel|abort/i); finish(genome.sequence);
    let version = 'one';
    await assert.rejects(captureProteinGenomicCds({ ...repository,
      getOfflineDataset: () => ({ describe: () => ({ contentVersion: version }) }),
      getSequenceWindow: async () => { version = 'two'; return genome.sequence; } },
    genome.phage, 1, imported.genomes, new AbortController().signal), /version changed/);
  });

  it('preserves original mmCIF BOM and CRLF bytes through the actual file reader', async () => {
    const content = '\uFEFFdata_original\r\n#\r\n';
    const bytes = new TextEncoder().encode(content);
    assert.equal(await readProteinEvidenceFile({ size: bytes.length, arrayBuffer: async () => bytes.buffer }, 'coordinates'), content);
  });

  it('captures a selected CDS then inspects, computes and replays its genomic mapping in actual disposable workers', async () => {
    const { imported, genome, repository } = await loadedGenomicSource();
    const linked = await captureProteinGenomicCds(repository, genome.phage, 1, imported.genomes, new AbortController().signal);
    const cif = 'data_local\nloop_\n' + ['group_PDB','type_symbol','label_atom_id','label_alt_id','label_comp_id',
      'label_asym_id','label_seq_id','auth_asym_id','auth_seq_id','pdbx_PDB_ins_code','Cartn_x','Cartn_y','Cartn_z',
      'occupancy','pdbx_PDB_model_num'].map(name => '_atom_site.' + name).join('\n') + '\n' +
      'ATOM C CA . MET A 1 Z 1 ? 0 0 0 1 1\nATOM C CA . GLN A 2 Z 2 ? 3 4 0 1 1\n#\n';
    const input = validateProteinCoordinateInput({ ...prepareProteinCoordinateInput(cif,
      `>${linked.protein.id}\n${linked.protein.sequence}`, 'local.cif', { labelAsymId: 'A', proteinStart: 1 }), genomicCds: linked.source });
    const scope = {}, session = new ProteinEvidenceSession(() => new Worker(new URL('./protein-evidence.worker.ts', import.meta.url), { type: 'module' }));
    session.activate(); session.setScope(scope);
    try {
      assert.equal(await session.run(scope, { kind: 'inspect-coordinates', input }, origin), true, session.getSnapshot().error ?? '');
      assert.deepEqual(session.getSnapshot().coordinates!.genomicCds!.input, genomicSource);
      assert.equal(await session.run(scope, { kind: 'analyze-coordinates', input,
        options: { contactCutoffAngstrom: 5, minSequenceSeparation: 1 } }, origin), true, session.getSnapshot().error ?? '');
      const experiment = session.getSnapshot().coordinateAccepted!;
      assert.equal(experiment.record.method.version, '5'); assert.equal(experiment.result.contacts[0].distanceAngstrom, 5);
      assert.deepEqual(experiment.result.residues[0].genomic,
        { codon: 'ATG', segments: [{ start: 1, end: 3, strand: '+' }, { start: 7, end: 8, strand: '+' }] });
      assert.equal(await session.run(scope, { kind: 'replay-coordinates', content: serializeAnalysisRecord(experiment.record) },
        { kind: 'saved-experiment', name: 'genomic-coordinate.json' }), true, session.getSnapshot().error ?? '');
      assert.equal(session.getSnapshot().verified, true);
      assert.equal(session.getSnapshot().coordinateAccepted!.record.resultId, experiment.record.resultId);
      session.setScope({ repository: {}, phage: { id: genome.phage.id }, selectedGeneId: 1 });
      assert.equal(session.getSnapshot().coordinateAccepted, null); assert.equal(session.getSnapshot().coordinates, null);
    } finally { session.deactivate(); }
  }, 20000);
});

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
async function request(options: ProteinStructureOptions = {}): Promise<ProteinEvidenceRequest> {
  return { kind: 'analyze', reference: await parseProteinReferenceBundle(snapshot), options };
}
class WorkerProbe implements ProteinEvidenceWorker {
  onmessage: ProteinEvidenceWorker['onmessage'] = null;
  onerror: ProteinEvidenceWorker['onerror'] = null;
  onmessageerror: ProteinEvidenceWorker['onmessageerror'] = null;
  requests: ProteinEvidenceRequest[] = [];
  terminated = 0;
  postMessage(value: ProteinEvidenceRequest) { this.requests.push(value); }
  terminate() { this.terminated++; }
  emit(message: ProteinEvidenceMessage) { this.onmessage?.({ data: message } as MessageEvent<ProteinEvidenceMessage>); }
}
function workspace() {
  const workers: WorkerProbe[] = [], scope = { repository: {}, phage: { id: 1 }, selectedGeneId: 42 };
  const session = new ProteinEvidenceSession(() => { const worker = new WorkerProbe(); workers.push(worker); return worker; });
  session.activate(); session.setScope(scope); return { workers, session, scope };
}

function superpositionInput(): ProteinSuperpositionInput {
  const header = 'data_comparison\nloop_\n' + ['group_PDB','type_symbol','label_atom_id','label_alt_id','label_comp_id',
    'label_asym_id','label_seq_id','auth_asym_id','auth_seq_id','pdbx_PDB_ins_code','Cartn_x','Cartn_y','Cartn_z','occupancy','pdbx_PDB_model_num']
    .map(name => '_atom_site.' + name).join('\n') + '\n';
  const prepare = (id: string, points: number[][]) => prepareProteinCoordinateInput(header + points.map((p, i) =>
    'ATOM C CA . ALA A ' + (i + 1) + ' Z ' + (i + 11) + ' ? ' + p.join(' ') + ' 1 1').join('\n') + '\n#\n',
    '>' + id + '\nAAAA', id + '.cif', { labelAsymId: 'A', proteinStart: 1 });
  return { format: 'phage-explorer-protein-superposition', version: 1, name: 'Worker structural displacement',
    reference: prepare('reference', [[0,0,0],[3,0,0],[0,4,0],[2,2,2]]), mobile: prepare('mobile', [[10,-5,7],[10,-2,7],[6,-5,7],[8,-3,17]]),
    alignment: { input: parseProteinAlignmentFasta('>reference\nAAAA\n>mobile\nAAAA', 'explicit.faa'), referenceProteinId: 'reference', mobileProteinId: 'mobile' } };
}

describe('owned structural-superposition worker journey', () => {
  it('validates both mappings, fits explicit anchors and freshly replays exact identities in disposable workers', async () => {
    const input = superpositionInput(), scope = {}, session = new ProteinEvidenceSession(() => new Worker(new URL('./protein-evidence.worker.ts', import.meta.url), { type: 'module' }));
    session.activate(); session.setScope(scope);
    try {
      assert.equal(await session.run(scope, { kind: 'inspect-superposition', input }, origin), true, session.getSnapshot().error ?? '');
      assert.deepEqual(session.getSnapshot().superposition, input);
      assert.equal(await session.run(scope, { kind: 'analyze-superposition', input, options: { fitColumns: [3,1,2] } }, origin), true, session.getSnapshot().error ?? '');
      const experiment = session.getSnapshot().superpositionAccepted!;
      assert.deepEqual(experiment.options.fitColumns, [1,2,3]); assert.ok(experiment.result.fitRmsdAngstrom! < 1e-12);
      assert.ok(Math.abs(experiment.result.matchedRmsdAngstrom! - 4) < 1e-12);
      assert.equal(await session.run(scope, { kind: 'replay-superposition', content: serializeAnalysisRecord(experiment.record) },
        { kind: 'saved-experiment', name: 'saved-superposition.json' }), true, session.getSnapshot().error ?? '');
      assert.equal(session.getSnapshot().verified, true); assert.deepEqual(session.getSnapshot().superpositionAccepted, experiment);
      session.setScope({ changed: true }); assert.equal(session.getSnapshot().superpositionAccepted, null); assert.equal(session.getSnapshot().superposition, null);
    } finally { session.deactivate(); }
  }, 15000);

  it('rejects mismatched source replies and retires an in-flight comparison after a scope change', async () => {
    const { session, workers, scope } = workspace(), input = superpositionInput();
    const request: ProteinEvidenceRequest = { kind: 'analyze-superposition', input, options: { fitColumns: [1,2,3] } };
    const pending = session.run(scope, request, origin); await tick();
    const changed = structuredClone(request); if (changed.kind !== 'analyze-superposition') throw new Error('Expected comparison request');
    changed.input.mobile.source.description = 'Different original source';
    workers[0].emit(await executeProteinEvidenceRequest(changed));
    assert.equal(await pending, false); assert.match(session.getSnapshot().error!, /submitted sources/);
    const next = session.run(scope, request, origin); await tick(); const late = workers[1].onmessage;
    session.setScope({ replaced: true }); assert.equal(await next, false);
    late?.({ data: await executeProteinEvidenceRequest(request) } as MessageEvent<ProteinEvidenceMessage>);
    await tick(); assert.equal(session.getSnapshot().superpositionAccepted, null); assert.equal(workers[1].terminated, 1);
    session.deactivate();
  });

  it('keeps an accepted result after rejected replay and cannot assert current-genome identity', async () => {
    const input = superpositionInput(), reply = await executeProteinEvidenceRequest({ kind: 'analyze-superposition', input, options: {} });
    if (reply.kind !== 'superposition-experiment') throw new Error('Expected comparison');
    const { session, workers, scope } = workspace();
    const first = session.run(scope, { kind: 'analyze-superposition', input, options: {} }, origin); await tick(); workers[0].emit(reply); assert.equal(await first, true);
    const bad = structuredClone(reply.experiment.record); (bad.fields.comparison.value as any).matchedRmsdAngstrom = 0;
    await assert.rejects(executeProteinEvidenceRequest({ kind: 'replay-superposition', content: serializeAnalysisRecord(await createAnalysisRecord(bad)) }), /Fresh|differ/);
    assert.equal(await session.run(scope, { kind: 'replay-superposition', content: '{}' }, { kind: 'saved-experiment', name: 'bad.json' }), false);
    assert.deepEqual(session.getSnapshot().superpositionAccepted, reply.experiment);
    assert.equal(await session.run(scope, { kind: 'analyze-superposition', input, options: {} },
      { kind: 'current-cds', genomeAccession: 'invented', geneId: 1, proteinAccession: 'invented' }), false);
    assert.match(session.getSnapshot().error!, /standalone/); session.deactivate();
  });
});

describe('protein evidence worker operations', () => {
  it('loads the exact portable reference without running geometry', async () => {
    const result = await executeProteinEvidenceRequest({ kind: 'inspect', content: JSON.stringify(snapshot) });
    assert.equal(result.kind, 'reference');
    if (result.kind !== 'reference') throw new Error('Expected reference');
    assert.deepEqual(result.reference, snapshot);
    assert.equal('experiment' in result, false);
  });
  it('computes all real residues and verifies numerical replay with preserved source identity', async () => {
    const first = await executeProteinEvidenceRequest(await request({ contactCutoffAngstrom: 15 }));
    assert.equal(first.kind, 'experiment');
    if (first.kind !== 'experiment') throw new Error('Expected experiment');
    assert.equal(first.experiment.result.protein.length, 1132);
    assert.equal(first.experiment.result.coverage.coordinateResidues, 420);
    assert.equal(first.experiment.result.coverage.interchainContacts, 1);
    assert.equal(first.experiment.result.residues[33].alignment!.entropyBits, null);
    const replay = await executeProteinEvidenceRequest({ kind: 'replay', content: serializeAnalysisRecord(first.experiment.record) });
    if (replay.kind !== 'experiment') throw new Error('Expected replay');
    assert.equal(replay.verified, true);
    assert.equal(replay.experiment.record.resultId, first.experiment.record.resultId);
    assert.deepEqual(replay.experiment.reference, snapshot);
  });
  it('rejects rehashed invented geometry on the actual replay path', async () => {
    const first = await executeProteinEvidenceRequest(await request());
    if (first.kind !== 'experiment') throw new Error('Expected experiment');
    const forged = structuredClone(first.experiment.record);
    forged.fields.structure.value = { invented: true };
    const signed = await createAnalysisRecord(forged);
    await assert.rejects(executeProteinEvidenceRequest({ kind: 'replay', content: serializeAnalysisRecord(signed) }), /differ|recomput|identity/i);
  });
  it('rejects oversized and malformed UTF-8 files, including dishonest size metadata', async () => {
    await assert.rejects(readProteinEvidenceFile({ size: 600000, arrayBuffer: async () => { throw new Error('Must not read oversized input'); } }, 'reference'), /limit/);
    await assert.rejects(readProteinEvidenceFile({ size: 2, arrayBuffer: async () => new Uint8Array([0xc3, 0x28]).buffer }, 'reference'));
    await assert.rejects(readProteinEvidenceFile({ size: 1, arrayBuffer: async () => new ArrayBuffer(600000) }, 'reference'), /limit/);
    const source = JSON.stringify(snapshot);
    const file = { size: source.length, arrayBuffer: async () => new TextEncoder().encode('\uFEFF' + source).buffer };
    assert.equal(await readProteinEvidenceFile(file, 'reference'), source);
  });
});

describe('owned protein evidence sessions', () => {
  it('cancels a pending file read before a worker can start', async () => {
    const { workers, session, scope } = workspace();
    let release!: (value: ProteinEvidenceRequest) => void;
    const work = session.run(scope, () => new Promise(done => { release = done; }), origin);
    session.cancel(); assert.equal(await work, false);
    release(await request()); await tick();
    assert.equal(workers.length, 0); assert.equal(session.getSnapshot().accepted, null);
    session.deactivate();
  });
  it('discards late results after same-ID repository replacement or selected-gene changes', async () => {
    const { workers, session, scope } = workspace();
    const input = await request(), result = await executeProteinEvidenceRequest(input);
    const old = session.run(scope, input, { kind: 'current-cds', genomeAccession: 'NC_001416.1', geneId: 42, proteinAccession: 'P03749' });
    await tick(); const late = workers[0].onmessage!;
    const replacement = { repository: {}, phage: { id: 1 }, selectedGeneId: 42 };
    session.setScope(replacement); assert.equal(await old, false); assert.equal(workers[0].terminated, 1);
    late({ data: result } as MessageEvent<ProteinEvidenceMessage>);
    assert.equal(session.getSnapshot().accepted, null); assert.equal(session.getSnapshot().origin, null);
    const changed = session.run(replacement, input, origin); await tick();
    const lateGene = workers[1].onmessage!;
    session.setScope({ ...replacement, selectedGeneId: 41 }); assert.equal(await changed, false);
    lateGene({ data: result } as MessageEvent<ProteinEvidenceMessage>);
    assert.equal(session.getSnapshot().accepted, null); session.deactivate();
  });
  it('captures submitted data before yielding and refuses a valid result for different settings', async () => {
    const { workers, session, scope } = workspace();
    const input = await request(), other = await executeProteinEvidenceRequest(await request({ contactCutoffAngstrom: 15 }));
    const work = session.run(scope, input, origin);
    if (input.kind === 'analyze') input.reference.proteins[0].sequence = 'A';
    await tick();
    const sent = workers[0].requests[0];
    assert.equal(sent.kind === 'analyze' && sent.reference.proteins[0].sequence.length, 1132);
    workers[0].emit(other);
    assert.equal(await work, false);
    assert.match(session.getSnapshot().error!, /submitted|settings|identity/);
    assert.equal(session.getSnapshot().accepted, null);
    session.deactivate();
  });
  it('rejects correctly rehashed worker replies with foreign source metadata or a seed', async () => {
    const { workers, session, scope } = workspace();
    const input = await request(), result = await executeProteinEvidenceRequest(input);
    if (result.kind !== 'experiment') throw new Error('Expected experiment');
    try {
      for (const variant of ['source', 'accession', 'seed'] as const) {
        const changed = structuredClone(result);
        if (variant === 'source') changed.experiment.record.inputs[0].source = 'local';
        else if (variant === 'accession') changed.experiment.record.inputs[0].accession = 'FOREIGN-PROTEIN';
        else changed.experiment.record.seed = 123;
        changed.experiment.record = await createAnalysisRecord(changed.experiment.record);
        const pending = session.run(scope, input, origin); await tick();
        const worker = workers.at(-1)!; worker.emit(changed);
        assert.equal(await pending, false, 'Reject foreign ' + variant);
        assert.match(session.getSnapshot().error!, /submitted|source|identity/);
        assert.equal(session.getSnapshot().accepted, null);
        assert.equal(worker.terminated, 1);
      }
    } finally { session.deactivate(); }
  });
  it('terminates malformed replies and allows a successful retry with owned source labels', async () => {
    const { workers, session, scope } = workspace();
    const input = await request();
    const first = session.run(scope, input, origin); await tick();
    workers[0].emit({ kind: 'experiment', verified: false, experiment: {} } as ProteinEvidenceMessage);
    assert.equal(await first, false); assert.equal(workers[0].terminated, 1);
    const retry = session.run(scope, input, origin); await tick();
    workers[1].emit(await executeProteinEvidenceRequest(input));
    assert.equal(await retry, true, session.getSnapshot().error ?? 'No result');
    assert.deepEqual(session.getSnapshot().origin, origin);
    assert.equal(session.getSnapshot().accepted!.result.protein.accession, 'P03749');
    session.deactivate();
  });
  it('clears accepted exports after a settings scope change and ignores old operation replies', async () => {
    const { workers, session, scope } = workspace();
    const input = await request(), result = await executeProteinEvidenceRequest(input);
    const first = session.run(scope, input, origin); await tick(); workers[0].emit(result);
    assert.equal(await first, true);
    const edited = { ...scope, revision: 2 }; session.setScope(edited);
    assert.equal(session.getSnapshot().accepted, null);
    const pending = session.run(edited, input, origin); await tick();
    const late = workers[1].onmessage!;
    const replacement = session.run(edited, await request({ chainLabelAsymId: null }), origin); await tick();
    assert.equal(await pending, false);
    late({ data: result } as MessageEvent<ProteinEvidenceMessage>); assert.equal(session.getSnapshot().accepted, null);
    workers[2].emit(await executeProteinEvidenceRequest(workers[2].requests[0]));
    assert.equal(await replacement, true); assert.equal(session.getSnapshot().accepted!.result.chain, null);
    session.deactivate();
  });
  it('retains accepted source and export across cancelled or mismatched saved replays, then replaces them atomically', async () => {
    let created!: (worker: WorkerProbe) => void;
    const nextWorker = () => new Promise<WorkerProbe>(resolve => { created = resolve; });
    const scope = {}, session = new ProteinEvidenceSession(() => { const worker = new WorkerProbe(); created(worker); return worker; });
    session.activate(); session.setScope(scope);
    try {
      const input = await request({ contactCutoffAngstrom: 15 });
      const initialWorker = nextWorker(), first = session.run(scope, input, origin);
      (await initialWorker).emit(await executeProteinEvidenceRequest(input));
      assert.equal(await first, true);
      const accepted = session.getSnapshot().accepted!;
      const saved = serializeAnalysisRecord(accepted.record);
      const open = (signal: AbortSignal, content = saved) => replaySavedResearch(signal, {
        run: () => session.run(scope, { kind: 'replay', content }, { kind: 'saved-experiment', name: 'Saved reference' }),
        cancel: session.cancel, error: () => session.getSnapshot().error,
      });
      const cancelWorker = nextWorker(), controller = new AbortController(), cancelled = open(controller.signal);
      const stopped = await cancelWorker, late = stopped.onmessage!;
      assert.equal(session.getSnapshot().accepted, accepted);
      controller.abort(); await assert.rejects(cancelled, /cancel/i);
      assert.equal(stopped.terminated, 1);
      late({ data: await executeProteinEvidenceRequest({ kind: 'replay', content: saved }) } as MessageEvent<ProteinEvidenceMessage>);
      assert.equal(session.getSnapshot().accepted, accepted);
      assert.deepEqual(session.getSnapshot().origin, origin);
      assert.equal(session.getSnapshot().verified, false);

      const other = await executeProteinEvidenceRequest(await request({ contactCutoffAngstrom: 8 }));
      if (other.kind !== 'experiment') throw new Error('Expected mapped experiment');
      const wrongWorker = nextWorker(), mismatch = open(new AbortController().signal);
      (await wrongWorker).emit({ ...other, verified: true });
      await assert.rejects(mismatch, /saved identity/);
      assert.equal(serializeAnalysisRecord(session.getSnapshot().accepted!.record), saved);
      assert.equal(session.getSnapshot().accepted!.options.contactCutoffAngstrom, 15);
      assert.deepEqual(session.getSnapshot().reference, accepted.reference);

      const replayWorker = nextWorker(), replay = open(new AbortController().signal);
      (await replayWorker).emit(await executeProteinEvidenceRequest({ kind: 'replay', content: saved }));
      await replay;
      assert.equal(session.getSnapshot().verified, true);
      assert.deepEqual(session.getSnapshot().origin, { kind: 'saved-experiment', name: 'Saved reference' });
      assert.equal(serializeAnalysisRecord(session.getSnapshot().accepted!.record), saved);
      session.setScope({ repository: {} });
      assert.equal(session.getSnapshot().accepted, null);
      assert.equal(session.getSnapshot().origin, null);
    } finally { session.deactivate(); }
  });
  it('keeps accepted results during file validation and clears every old family only after a new source is accepted', async () => {
    const { workers, session, scope } = workspace();
    try {
      const input = await request(), first = session.run(scope, input, origin); await tick();
      workers[0].emit(await executeProteinEvidenceRequest(input)); assert.equal(await first, true);
      const accepted = session.getSnapshot().accepted!;
      assert.equal(await session.run(scope, async () => { throw new Error('Unreadable replacement'); },
        { kind: 'saved-experiment', name: 'Broken import' }), false);
      assert.equal(session.getSnapshot().accepted, accepted);
      assert.deepEqual(session.getSnapshot().origin, origin);
      const replacement: ProteinEvidenceRequest = { kind: 'inspect-alignment', content: '>a\nAC\n>b\nAG\n',
        name: 'Separate supplied alignment', source: { kind: 'demo', description: 'Synthetic acceptance fixture', reference: null } };
      const pending = session.run(scope, replacement, { kind: 'reference-file', name: 'New alignment' }); await tick();
      assert.equal(session.getSnapshot().accepted, accepted);
      workers[1].emit(await executeProteinEvidenceRequest(replacement)); assert.equal(await pending, true);
      assert.equal(session.getSnapshot().accepted, null); assert.equal(session.getSnapshot().reference, null);
      assert.equal(session.getSnapshot().alignment!.name, 'Separate supplied alignment');
      assert.equal(session.getSnapshot().coordinateAccepted, null);
      assert.equal(session.getSnapshot().verified, false);
    } finally { session.deactivate(); }
  });
});

describe('actual protein evidence worker', () => {
  it('runs reference load, computation and fresh replay in disposable workers', async () => {
    const scope = {}, session = new ProteinEvidenceSession(() => new Worker(new URL('./protein-evidence.worker.ts', import.meta.url), { type: 'module' }));
    session.activate(); session.setScope(scope);
    try {
      assert.equal(await session.run(scope, { kind: 'inspect', content: JSON.stringify(snapshot) }, origin), true, session.getSnapshot().error ?? '');
      assert.equal(session.getSnapshot().accepted, null);
      const reference = session.getSnapshot().reference!;
      assert.equal(await session.run(scope, { kind: 'analyze', reference, options: {} }, origin), true, session.getSnapshot().error ?? '');
      const first = session.getSnapshot().accepted!;
      assert.equal(first.result.coverage.intrachainContacts, 958);
      assert.equal(await session.run(scope, { kind: 'replay', content: serializeAnalysisRecord(first.record) }, { kind: 'saved-experiment', name: 'saved.json' }), true, session.getSnapshot().error ?? '');
      assert.equal(session.getSnapshot().verified, true);
      assert.equal(session.getSnapshot().accepted!.record.resultId, first.record.resultId);
    } finally { session.deactivate(); }
  }, 20000);
  it('terminates a started computation and never exposes a partial record', async () => {
    const scope = {}, session = new ProteinEvidenceSession(() => new Worker(new URL('./protein-evidence.worker.ts', import.meta.url), { type: 'module' }));
    session.activate(); session.setScope(scope); let started = false;
    const stop = session.subscribe(() => {
      if (!started && session.getSnapshot().phase.startsWith('Computing observed')) { started = true; session.cancel(); }
    });
    try {
      assert.equal(await session.run(scope, await request({ contactCutoffAngstrom: 30 }), origin), false);
      assert.equal(started, true); assert.equal(session.getSnapshot().busy, false); assert.equal(session.getSnapshot().accepted, null);
    } finally { stop(); session.deactivate(); }
  }, 20000);
});


describe('standalone aligned protein evidence', () => {
  const fasta = '>target supplied row\nA-CXG\n>h1\nA-CYG\n>h2\nC--ZX\n>h3\nXTC-W\n';
  const input = () => parseProteinAlignmentFasta(fasta, 'local-proteins.faa',
    { kind: 'local', description: 'Private source alignment', reference: 'Notebook 17' });
  const alignmentRequest = (proteinId = 'target'): ProteinEvidenceRequest => ({ kind: 'analyze-alignment', input: input(), options: { proteinId } });

  it('imports ordinary FASTA, computes independent counts, and replays exact source metadata', async () => {
    const inspected = await executeProteinEvidenceRequest({ kind: 'inspect-alignment', content: fasta,
      name: 'local-proteins.faa', source: input().source });
    if (inspected.kind !== 'alignment') throw new Error('Expected supplied alignment');
    assert.deepEqual(inspected.input, input());
    assert.equal('chains' in inspected.input, false);
    const first = await executeProteinEvidenceRequest(alignmentRequest());
    if (first.kind !== 'alignment-experiment') throw new Error('Expected alignment experiment');
    assert.deepEqual(first.experiment.result.residues[0].counts, { A: 2, C: 1 });
    assert.ok(Math.abs(first.experiment.result.residues[0].entropyBits! - 0.9182958340544896) < 1e-14);
    assert.equal(first.experiment.result.residues[2].entropyBits, null);
    const text = serializeAnalysisRecord(first.experiment.record);
    const replay = await executeProteinEvidenceRequest({ kind: 'replay-alignment', content: text });
    if (replay.kind !== 'alignment-experiment') throw new Error('Expected alignment replay');
    assert.equal(replay.verified, true);
    assert.equal(replay.experiment.record.resultId, first.experiment.record.resultId);
    assert.deepEqual(replay.experiment.input, input());
    await assert.rejects(executeProteinEvidenceRequest({ kind: 'replay', content: text }), /method/i);
    const forged = structuredClone(first.experiment.record);
    forged.fields.diversity.value = { invented: true };
    await assert.rejects(executeProteinEvidenceRequest({ kind: 'replay-alignment',
      content: serializeAnalysisRecord(await createAnalysisRecord(forged)) }), /differs/);
  });

  it('binds accepted results to target and provenance, and clears them on changed view scope', async () => {
    const { session, scope, workers } = workspace();
    try {
      const submitted = alignmentRequest(), wrong = await executeProteinEvidenceRequest(alignmentRequest('h3'));
      const work = session.run(scope, submitted, origin); await tick();
      workers[0].emit(wrong);
      assert.equal(await work, false);
      assert.match(session.getSnapshot().error!, /source|target|identity/);
      assert.equal(session.getSnapshot().alignmentAccepted, null);
      const good = session.run(scope, submitted, origin); await tick();
      workers[1].emit(await executeProteinEvidenceRequest(submitted));
      assert.equal(await good, true, session.getSnapshot().error ?? '');
      assert.equal(session.getSnapshot().alignmentAccepted!.result.protein.id, 'target');
      assert.equal(session.getSnapshot().accepted, null);
      session.setScope({ ...scope, revision: 1 });
      assert.equal(session.getSnapshot().alignmentAccepted, null);
      assert.equal(session.getSnapshot().alignment, null);
    } finally { session.deactivate(); }
  });

  it('captures inputs, refuses renamed source replies, and cannot claim a verified genomic CDS', async () => {
    const { session, scope, workers } = workspace();
    try {
      const submitted = alignmentRequest();
      const pending = session.run(scope, submitted, origin);
      if (submitted.kind === 'analyze-alignment') submitted.input.source.description = 'Late mutation';
      await tick();
      const sent = workers[0].requests[0];
      assert.equal(sent.kind === 'analyze-alignment' && sent.input.source.description, 'Private source alignment');
      const response = await executeProteinEvidenceRequest(sent);
      if (response.kind !== 'alignment-experiment') throw new Error('Expected experiment');
      response.experiment.record.inputs[0].source = 'external';
      response.experiment.record = await createAnalysisRecord(response.experiment.record);
      workers[0].emit(response);
      assert.equal(await pending, false);
      assert.equal(session.getSnapshot().alignmentAccepted, null);
      assert.equal(await session.run(scope, alignmentRequest(), { kind: 'current-cds',
        genomeAccession: 'NC_001416.1', geneId: 42, proteinAccession: 'P03749' }), false);
      assert.match(session.getSnapshot().error!, /cannot assert a verified genomic CDS/);
      assert.equal(workers.length, 1);
    } finally { session.deactivate(); }
  });

  it('rejects oversized or malformed alignment imports without accepting partial evidence', async () => {
    let reads = 0;
    await assert.rejects(readProteinEvidenceFile({ size: PROTEIN_ALIGNMENT_LIMITS.bytes + 1,
      arrayBuffer: async () => { reads++; return new ArrayBuffer(0); } }, 'alignment'), /limit/);
    assert.equal(reads, 0);
    await assert.rejects(executeProteinEvidenceRequest({ kind: 'inspect-alignment', content: '>one\nA-C\n>two\nA-C',
      name: 'bad.faa', source: input().source }), /all-gap/);
    const { session, scope, workers } = workspace();
    let release!: (value: ProteinEvidenceRequest) => void;
    try {
      const pending = session.run(scope, () => new Promise(done => { release = done; }), origin);
      session.cancel(); assert.equal(await pending, false);
      release(alignmentRequest()); await tick();
      assert.equal(workers.length, 0);
      assert.equal(session.getSnapshot().alignmentAccepted, null);
    } finally { session.deactivate(); }
  });

  it('runs FASTA import, a selected target and fresh replay through the actual disposable worker', async () => {
    const scope = {}, session = new ProteinEvidenceSession(() => new Worker(new URL('./protein-evidence.worker.ts', import.meta.url), { type: 'module' }));
    session.activate(); session.setScope(scope);
    try {
      assert.equal(await session.run(scope, { kind: 'inspect-alignment', content: fasta, name: 'local-proteins.faa', source: input().source }, origin), true, session.getSnapshot().error ?? '');
      assert.equal(session.getSnapshot().alignment!.rows.length, 4);
      assert.equal(session.getSnapshot().alignmentAccepted, null);
      assert.equal(await session.run(scope, alignmentRequest('h3'), origin), true, session.getSnapshot().error ?? '');
      const first = session.getSnapshot().alignmentAccepted!;
      assert.equal(first.result.protein.sequence, 'XTCW');
      assert.equal(first.result.residues[1].entropyBits, null);
      assert.equal(await session.run(scope, { kind: 'replay-alignment', content: serializeAnalysisRecord(first.record) },
        { kind: 'saved-experiment', name: 'saved-alignment.json' }), true, session.getSnapshot().error ?? '');
      assert.equal(session.getSnapshot().verified, true);
      assert.equal(session.getSnapshot().alignmentAccepted!.record.resultId, first.record.resultId);
      assert.equal(session.getSnapshot().accepted, null);
    } finally { session.deactivate(); }
  }, 20000);
});


describe('standalone local mmCIF evidence', () => {
  // Independent 3-4-5 / 5-12-13 geometry, with missing polymer positions and author insertions.
  const cif = `data_private
loop_
_atom_site.group_PDB
_atom_site.type_symbol
_atom_site.label_atom_id
_atom_site.label_alt_id
_atom_site.label_comp_id
_atom_site.label_asym_id
_atom_site.label_seq_id
_atom_site.auth_asym_id
_atom_site.auth_seq_id
_atom_site.pdbx_PDB_ins_code
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
_atom_site.occupancy
_atom_site.pdbx_PDB_model_num
ATOM C CA . ALA A 1 Z -2 ? 0 0 0 1 1
ATOM C CA . ASP A 3 Z 10 A 3 4 0 1 1
ATOM C CA . GLY A 6 Z 10 B 0 0 12 1 1
#
`;
  const input = () => prepareProteinCoordinateInput(cif, '>private\nMKACDEFGH', 'private.cif',
    { labelAsymId: 'A', proteinStart: 3 }, { kind: 'local', description: 'Private coordinate source', reference: 'Notebook 23' });
  const coordinateRequest = (cutoff = 5): ProteinEvidenceRequest => ({ kind: 'analyze-coordinates', input: input(),
    options: { contactCutoffAngstrom: cutoff, minSequenceSeparation: 1 } });

  it('imports only explicitly mapped coordinates and replays independent literal distances', async () => {
    const inspected = await executeProteinEvidenceRequest({ kind: 'inspect-coordinates', input: input() });
    if (inspected.kind !== 'coordinates') throw new Error('Expected coordinate input');
    assert.deepEqual(inspected.input, input());
    assert.equal('experiment' in inspected, false);
    const first = await executeProteinEvidenceRequest(coordinateRequest());
    if (first.kind !== 'coordinate-experiment') throw new Error('Expected coordinate experiment');
    assert.deepEqual(first.experiment.result.coverage, {
      proteinResidues: 9, coordinateResidues: 3, unmappedResidues: 6, intrachainContacts: 1,
    });
    assert.deepEqual(first.experiment.result.contacts.map(contact =>
      [contact.query.proteinPosition, contact.partner.proteinPosition, contact.distanceAngstrom]), [[3, 5, 5]]);
    assert.equal(first.experiment.result.residues[3].coordinate, null);
    assert.equal(first.experiment.result.residues[3].intrachainNeighbors, null);
    assert.equal(first.experiment.result.residues[7].intrachainNeighbors, 0);
    assert.equal(first.experiment.record.fields.alignment.kind, 'unavailable');
    const exported = serializeAnalysisRecord(first.experiment.record);
    const replay = await executeProteinEvidenceRequest({ kind: 'replay-coordinates', content: exported });
    if (replay.kind !== 'coordinate-experiment') throw new Error('Expected coordinate replay');
    assert.equal(replay.verified, true);
    assert.equal(replay.experiment.record.resultId, first.experiment.record.resultId);
    assert.deepEqual(replay.experiment.input, input());
    await assert.rejects(executeProteinEvidenceRequest({ kind: 'replay', content: exported }), /method/i);
    await assert.rejects(executeProteinEvidenceRequest({ kind: 'replay-alignment', content: exported }), /method/i);
    const forged = structuredClone(first.experiment.record);
    forged.fields.geometry.value = { invented: true };
    await assert.rejects(executeProteinEvidenceRequest({ kind: 'replay-coordinates',
      content: serializeAnalysisRecord(await createAnalysisRecord(forged)) }), /differ|recomput|identity/i);
  });

  it('accepts the submitted mapping and rejects valid geometry from other settings or sources', async () => {
    const { session, workers, scope } = workspace();
    try {
      const pending = session.run(scope, { kind: 'inspect-coordinates', input: input() }, origin);
      await tick();
      workers[0].emit(await executeProteinEvidenceRequest(workers[0].requests[0]));
      assert.equal(await pending, true, session.getSnapshot().error ?? '');
      assert.equal(session.getSnapshot().coordinates!.structure.proteinStart, 3);
      assert.equal(session.getSnapshot().coordinateAccepted, null);
      const settings = session.run(scope, coordinateRequest(), origin); await tick();
      workers[1].emit(await executeProteinEvidenceRequest(coordinateRequest(12)));
      assert.equal(await settings, false);
      assert.match(session.getSnapshot().error!, /source|mapping|settings|identity/);
      assert.equal(session.getSnapshot().coordinateAccepted, null);

      const submitted = coordinateRequest();
      const captured = session.run(scope, submitted, origin);
      if (submitted.kind === 'analyze-coordinates') submitted.input.source.description = 'Late mutation';
      await tick();
      const sent = workers[2].requests[0];
      assert.equal(sent.kind === 'analyze-coordinates' && sent.input.source.description, 'Private coordinate source');
      const other = structuredClone(sent);
      if (other.kind === 'analyze-coordinates') other.input.source.description = 'A different source';
      workers[2].emit(await executeProteinEvidenceRequest(other));
      assert.equal(await captured, false);
      assert.equal(session.getSnapshot().coordinateAccepted, null);
      const good = session.run(scope, coordinateRequest(), origin); await tick();
      workers[3].emit(await executeProteinEvidenceRequest(workers[3].requests[0]));
      assert.equal(await good, true, session.getSnapshot().error ?? '');
      assert.equal(session.getSnapshot().coordinateAccepted!.result.contacts[0].distanceAngstrom, 5);
      assert.equal(session.getSnapshot().accepted, null);
      assert.equal(session.getSnapshot().alignmentAccepted, null);
      session.setScope({ ...scope, revision: 1 });
      assert.equal(session.getSnapshot().coordinateAccepted, null);
      assert.equal(session.getSnapshot().coordinates, null);
    } finally { session.deactivate(); }
  });

  it('never accepts a genomic-CDS origin, malformed mapping, or late cancelled coordinate result', async () => {
    const { session, workers, scope } = workspace();
    try {
      assert.equal(await session.run(scope, coordinateRequest(), { kind: 'current-cds',
        genomeAccession: 'NC_001416.1', geneId: 42, proteinAccession: 'P03749' }), false);
      assert.match(session.getSnapshot().error!, /cannot assert a verified genomic CDS/);
      assert.equal(workers.length, 0);
      const bad = input(); bad.structure.proteinStart = 1;
      await assert.rejects(executeProteinEvidenceRequest({ kind: 'inspect-coordinates', input: bad }), /residue|sequence|mapping/i);
      const submitted = coordinateRequest(), reply = await executeProteinEvidenceRequest(submitted);
      const pending = session.run(scope, submitted, origin); await tick();
      const late = workers[0].onmessage!;
      session.cancel();
      assert.equal(await pending, false); assert.equal(workers[0].terminated, 1);
      late({ data: reply } as MessageEvent<ProteinEvidenceMessage>);
      assert.equal(session.getSnapshot().coordinateAccepted, null);
    } finally { session.deactivate(); }
  });

  it('binds same-file partner geometry to exact submitted mappings and preserves accepted output on rejected or cancelled replacements', async () => {
    const complex = input();
    complex.structure.content = cif.replace('\n#\n', '\nATOM C CA . GLY B 1 Y -8 A 0 0 4 1 1\n#\n');
    complex.partners = [{ protein: { id: 'partner', description: 'Own partner sequence', sequence: 'MGAT' },
      labelAsymId: 'B', proteinStart: 2, alternateLocation: null }];
    const request: ProteinEvidenceRequest = { kind: 'analyze-coordinates', input: complex,
      options: { contactCutoffAngstrom: 5, minSequenceSeparation: 1 } };
    const { session, workers, scope } = workspace();
    try {
      const good = session.run(scope, request, origin); await tick();
      const answer = await executeProteinEvidenceRequest(workers[0].requests[0]);
      if (answer.kind !== 'coordinate-experiment') throw new Error('Expected coordinate result');
      assert.equal(answer.experiment.record.method.version, '3');
      assert.equal(answer.experiment.result.coverage.interchainContacts, 1);
      workers[0].emit(answer);
      assert.equal(await good, true, session.getSnapshot().error ?? '');
      const accepted = session.getSnapshot().coordinateAccepted!.record.resultId;
      const changed = structuredClone(request);
      changed.input.partners![0].protein.id = 'foreign';
      const replacement = session.run(scope, request, origin); await tick();
      workers[1].emit(await executeProteinEvidenceRequest(changed));
      assert.equal(await replacement, false);
      assert.match(session.getSnapshot().error!, /source|mapping|settings|identity/);
      assert.equal(session.getSnapshot().coordinateAccepted!.record.resultId, accepted);

      const forged = structuredClone(answer);
      forged.experiment.result.partners![0].structure.labelAsymId = 'unsubmitted';
      forged.experiment.record.fields.geometry.value = analysisJson(forged.experiment.result);
      forged.experiment.record = await createAnalysisRecord(forged.experiment.record);
      const wrongMetadata = session.run(scope, request, origin); await tick(); workers[2].emit(forged);
      assert.equal(await wrongMetadata, false);
      assert.equal(session.getSnapshot().coordinateAccepted!.record.resultId, accepted);

      const pending = session.run(scope, request, origin); await tick();
      const late = workers[3].onmessage!;
      session.cancel(); assert.equal(await pending, false);
      late({ data: answer } as MessageEvent<ProteinEvidenceMessage>);
      assert.equal(session.getSnapshot().coordinateAccepted!.record.resultId, accepted);
      const replay = await executeProteinEvidenceRequest({ kind: 'replay-coordinates', content: serializeAnalysisRecord(answer.experiment.record) });
      assert.equal(replay.kind === 'coordinate-experiment' && replay.verified, true);
    } finally { session.deactivate(); }
  });

  it('bounds both raw coordinate and single-protein inputs before reading their bytes', async () => {
    for (const [kind, maximum] of [['coordinates', PROTEIN_COORDINATE_LIMITS.bytes],
      ['protein', PROTEIN_COORDINATE_LIMITS.proteinBytes]] as const) {
      let reads = 0;
      await assert.rejects(readProteinEvidenceFile({ size: maximum + 1,
        arrayBuffer: async () => { reads++; return new ArrayBuffer(0); } }, kind), /limit/);
      assert.equal(reads, 0);
      await assert.rejects(readProteinEvidenceFile({ size: 1,
        arrayBuffer: async () => new ArrayBuffer(maximum + 1) }, kind), /limit/);
      await assert.rejects(readProteinEvidenceFile({ size: 2,
        arrayBuffer: async () => new Uint8Array([0xc3, 0x28]).buffer }, kind));
    }
  });

  it('imports, computes, exports and freshly replays in actual disposable workers', async () => {
    const scope = {}, session = new ProteinEvidenceSession(() => new Worker(new URL('./protein-evidence.worker.ts', import.meta.url), { type: 'module' }));
    session.activate(); session.setScope(scope);
    try {
      assert.equal(await session.run(scope, { kind: 'inspect-coordinates', input: input() }, origin), true, session.getSnapshot().error ?? '');
      assert.equal(session.getSnapshot().coordinates!.protein.id, 'private');
      assert.equal(await session.run(scope, coordinateRequest(), origin), true, session.getSnapshot().error ?? '');
      const first = session.getSnapshot().coordinateAccepted!;
      assert.deepEqual(first.result.contacts.map(contact => contact.distanceAngstrom), [5]);
      assert.equal(await session.run(scope, { kind: 'replay-coordinates', content: serializeAnalysisRecord(first.record) },
        { kind: 'saved-experiment', name: 'saved-coordinates.json' }), true, session.getSnapshot().error ?? '');
      assert.equal(session.getSnapshot().verified, true);
      assert.equal(session.getSnapshot().coordinateAccepted!.record.resultId, first.record.resultId);
      assert.equal(session.getSnapshot().accepted, null);
    } finally { session.deactivate(); }
  }, 20000);

  it('keeps accepted combined evidence through failed replacement and verifies replay in real workers', async () => {
    const scope = {}, session = new ProteinEvidenceSession(() => new Worker(new URL('./protein-evidence.worker.ts', import.meta.url), { type: 'module' }));
    session.activate(); session.setScope(scope);
    const combined = { ...input(), alignment: { proteinId: 'msa-target', input: parseProteinAlignmentFasta(
      '>msa-target\n-MKACD-EFGH\n>second\n-MK-CN-EFGH\n>third\nAMKXCXKEFGH\n', 'private-alignment.faa',
      { kind: 'local', description: 'Private MSA source', reference: 'Alignment notebook' }) } };
    try {
      assert.equal(await session.run(scope, { kind: 'analyze-coordinates', input: combined,
        options: { contactCutoffAngstrom: 5, minSequenceSeparation: 1 } }, origin), true, session.getSnapshot().error ?? '');
      const first = session.getSnapshot().coordinateAccepted!;
      assert.equal(first.record.method.version, '2');
      assert.equal(first.result.residues[2].alignment!.entropyBits, null);
      assert.equal(first.result.residues[4].alignment!.entropyBits, 1);
      assert.equal(first.result.residues[3].coordinate, null);
      assert.equal(first.result.residues[7].coordinate!.insertionCode, 'B');
      const invalid = structuredClone(combined); invalid.alignment.proteinId = 'absent';
      assert.equal(await session.run(scope, { kind: 'inspect-coordinates', input: invalid }, origin), false);
      assert.equal(session.getSnapshot().coordinateAccepted, first);
      const saved = serializeAnalysisRecord(first.record);
      await replaySavedResearch(new AbortController().signal, {
        run: () => session.run(scope, { kind: 'replay-coordinates', content: saved }, { kind: 'saved-experiment', name: 'Combined evidence' }),
        cancel: session.cancel, error: () => session.getSnapshot().error,
      });
      assert.equal(session.getSnapshot().verified, true);
      assert.equal(serializeAnalysisRecord(session.getSnapshot().coordinateAccepted!.record), saved);
      assert.deepEqual(session.getSnapshot().coordinates!.alignment, combined.alignment);
    } finally { session.deactivate(); }
  }, 20000);

  it('rejects valid coordinate evidence produced from a different attached alignment', async () => {
    const { session, workers, scope } = workspace();
    const combined = { ...input(), alignment: { proteinId: 'target', input: parseProteinAlignmentFasta(
      '>target\nMKACDEFGH\n>second\nMKACDEFGH', 'msa.faa') } };
    try {
      const pending = session.run(scope, { kind: 'analyze-coordinates', input: combined, options: {} }, origin);
      await tick();
      const changed = structuredClone(combined); changed.alignment.input.rows[1].alignedSequence = 'MKACNEFGH';
      workers[0].emit(await executeProteinEvidenceRequest({ kind: 'analyze-coordinates', input: changed, options: {} }));
      assert.equal(await pending, false);
      assert.match(session.getSnapshot().error!, /source|mapping|settings|identity/);
      assert.equal(session.getSnapshot().coordinateAccepted, null);
      assert.equal(workers[0].terminated, 1);
    } finally { session.deactivate(); }
  });
});

describe('supplied heavy-atom surface worker evidence', () => {
  // Two carbon spheres 4 Å apart, plus an isolated oxygen. The second query
  // residue has no atoms; both observed glycines have incomplete atom coverage.
  const cif = 'data_surface\nloop_\n' + ['group_PDB','type_symbol','label_atom_id','label_alt_id','label_comp_id',
    'label_asym_id','label_seq_id','auth_asym_id','auth_seq_id','pdbx_PDB_ins_code','Cartn_x','Cartn_y','Cartn_z',
    'occupancy','pdbx_PDB_model_num'].map(name => '_atom_site.' + name).join('\n') + '\n' +
    'ATOM C CA . GLY A 1 Z -2 ? 0 0 0 1 1\nATOM O O . GLY A 1 Z -2 ? 20 0 0 1 1\n' +
    'ATOM C CA . GLY B 1 Y 7 A 0 0 4 1 1\n#\n';
  const request = (pointsPerAtom = 960): Extract<ProteinEvidenceRequest, {kind:'analyze-coordinates'}> => {
    const input = prepareProteinCoordinateInput(cif, '>query\nGG\n', 'surface.cif',
      {labelAsymId:'A',proteinStart:1}, {kind:'demo',description:'Analytic sphere control',reference:null});
    input.partners = [{protein:{id:'partner',description:'Sphere partner',sequence:'G'},
      labelAsymId:'B',proteinStart:1,alternateLocation:null}];
    input.alignment = {proteinId:'target',input:parseProteinAlignmentFasta('>target\nGG\n>other\nGA\n',
      'surface.faa',{kind:'demo',description:'Independent aligned rows',reference:null})};
    return {kind:'analyze-coordinates',input,options:{surface:{probeRadiusAngstrom:1.4,pointsPerAtom}}};
  };

  it('computes independent sphere areas and complete saved replay through real disposable workers', async () => {
    const scope = {}, session = new ProteinEvidenceSession(() => new Worker(new URL('./protein-evidence.worker.ts', import.meta.url), {type:'module'}));
    session.activate(); session.setScope(scope);
    try {
      assert.equal(await session.run(scope, request(), origin), true, session.getSnapshot().error ?? '');
      const first = session.getSnapshot().coordinateAccepted!, surface = first.result.surface!;
      assert.equal(first.record.method.version, '4');
      assert.equal(surface.coverage.heavyAtoms, 3); assert.equal(surface.coverage.proteinResidues, 3);
      assert.equal(surface.coverage.missingResidues, 1); assert.equal(surface.coverage.incompleteResidues, 2);
      assert.equal(surface.coverage.observedStandardHeavyAtoms, 3); assert.equal(surface.coverage.expectedStandardHeavyAtoms, 12);
      assert.ok(Math.abs(surface.queryIsolatedSasaAngstrom2 - 4*Math.PI*(3.1**2 + 2.92**2)) < 1e-10);
      assert.ok(Math.abs(surface.partnersIsolatedSasaAngstrom2! - 4*Math.PI*3.1**2) < 1e-10);
      // Two equal intersecting spheres lose two caps: 4πR(R-d/2), independently
      // of the numerical sampler. Finite point quadrature allows 0.5 Å² error.
      assert.ok(Math.abs(surface.totalBuriedSasaAngstrom2! - 4*Math.PI*3.1*(3.1-2)) < 0.5);
      assert.equal(surface.interfaceAreaAngstrom2, surface.totalBuriedSasaAngstrom2! / 2);
      assert.equal(surface.residues[1].authSeqId, 7); assert.equal(surface.residues[1].insertionCode, 'A');
      const saved = serializeAnalysisRecord(first.record);
      assert.equal(await session.run(scope, {kind:'replay-coordinates',content:saved},
        {kind:'saved-experiment',name:'surface.json'}), true, session.getSnapshot().error ?? '');
      assert.equal(session.getSnapshot().verified, true);
      assert.equal(serializeAnalysisRecord(session.getSnapshot().coordinateAccepted!.record), saved);
    } finally { session.deactivate(); }
  }, 20000);

  it('rejects mismatched surface sampling and late replies without replacing accepted evidence', async () => {
    const {session,workers,scope} = workspace();
    try {
      const pending = session.run(scope, request(), origin); await tick();
      const good = await executeProteinEvidenceRequest(workers[0].requests[0]);
      workers[0].emit(good); assert.equal(await pending, true, session.getSnapshot().error ?? '');
      const accepted = session.getSnapshot().coordinateAccepted!.record.resultId;
      const changed = session.run(scope, request(), origin); await tick();
      workers[1].emit(await executeProteinEvidenceRequest(request(1920)));
      assert.equal(await changed, false); assert.match(session.getSnapshot().error!, /settings|identity/);
      assert.equal(session.getSnapshot().coordinateAccepted!.record.resultId, accepted);
      const cancelled = session.run(scope, request(), origin); await tick();
      const late = workers[2].onmessage!; session.cancel(); assert.equal(await cancelled, false);
      late({data:good} as MessageEvent<ProteinEvidenceMessage>);
      assert.equal(session.getSnapshot().coordinateAccepted!.record.resultId, accepted);
    } finally { session.deactivate(); }
  });

  it('loads a side-chain-only conformer through browser inspection, surface analysis and saved replay', async () => {
    const alternates=cif.slice(0,cif.indexOf('ATOM'))+
      'ATOM N N . ALA A 1 Z -2 ? -1 0 0 1 1\nATOM C CA . ALA A 1 Z -2 ? 0 0 0 1 1\n'+
      'ATOM C C . ALA A 1 Z -2 ? 1 0 0 1 1\nATOM O O . ALA A 1 Z -2 ? 1 1 0 1 1\n'+
      'ATOM C CB A ALA A 1 Z -2 ? 0 1 0 0.5 1\nATOM C CB B ALA A 1 Z -2 ? 0 -1 0 0.5 1\n#\n';
    const input=prepareProteinCoordinateInput(alternates,'>query\nA\n','alternates.cif',
      {labelAsymId:'A',proteinStart:1,alternateLocation:'A'},
      {kind:'demo',description:'Shared backbone and explicit side-chain conformer',reference:null});
    const scope={},session=new ProteinEvidenceSession(() => new Worker(new URL('./protein-evidence.worker.ts',import.meta.url),{type:'module'}));
    session.activate(); session.setScope(scope);
    try {
      assert.equal(await session.run(scope,{kind:'inspect-coordinates',input},origin),true,session.getSnapshot().error ?? '');
      assert.equal(session.getSnapshot().coordinates!.structure.alternateLocation,'A');
      assert.equal(session.getSnapshot().coordinates!.structure.content,alternates);
      assert.equal(await session.run(scope,{kind:'analyze-coordinates',input,options:{surface:{}}},origin),true,session.getSnapshot().error ?? '');
      const first=session.getSnapshot().coordinateAccepted!;
      assert.equal(first.record.method.version,'4'); assert.equal(first.result.surface!.coverage.heavyAtoms,5);
      assert.equal(first.result.surface!.coverage.completeResidues,1); assert.equal(first.result.surface!.coverage.omittedAlternateAtoms,1);
      assert.equal(first.result.structure.omittedAlternateAtoms,0);
      const content=serializeAnalysisRecord(first.record);
      assert.equal(await session.run(scope,{kind:'replay-coordinates',content},
        {kind:'saved-experiment',name:'alternates.json'}),true,session.getSnapshot().error ?? '');
      assert.equal(serializeAnalysisRecord(session.getSnapshot().coordinateAccepted!.record),content);
    } finally { session.deactivate(); }
  },20000);
});
