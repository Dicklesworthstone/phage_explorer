import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from './analysis-result';
import { replayAnalysisRecord } from './analysis-replay';
import { getAllSimulations } from './simulation-implementations';
import { importLocalGenomes } from './genome-import';
import { createSimulationExperimentRecord, replaySimulationExperiment, simulationStateJson,
  getSimulationExperimentStepLimit, type SeededSimState } from './simulation-experiment';
import type { SimState, SimulationId, SimulationContext } from './simulation';
import type { PhageFull } from './types';
import { createSimulationAPI } from '../../web/src/workers/simulation-runtime';

async function exportedRun(simId: SimulationId, phage: PhageFull | null = null, context?: SimulationContext) {
  const api = createSimulationAPI(getAllSimulations());
  const seed = 42, stepDeltas = [0.25, 0.5, 1, 2];
  const initial = await api.init({ simId, seed, phage, context });
  let final = initial;
  for (const dt of stepDeltas) final = await api.step({ state: final, dt });
  const record = await createSimulationExperimentRecord({ simId, phage, context, seed,
    parameters: initial.params, stepDeltas, initialState: initial, finalState: final });
  return { record, initial, final };
}

describe('portable seeded simulation replay', () => {
  it('replays exports from all seven browser models without a selected genome, database or live checkpoint', async () => {
    for (const simulation of getAllSimulations()) {
      const { record, initial, final } = await exportedRun(simulation.id);
      const content = serializeAnalysisRecord(record);
      const fresh = await replaySimulationExperiment(content);
      assert.deepEqual(fresh.initialState, initial, simulation.id);
      assert.deepEqual(fresh.finalState, final, simulation.id);
      assert.deepEqual(fresh.record, record, simulation.id);
      const original = '\uFEFF\n' + JSON.stringify(record, null, 1) + '\r\n';
      const replay = await replayAnalysisRecord(original);
      assert.equal(replay.inputSha256, createHash('sha256').update(original).digest('hex'));
      assert.equal(replay.exportText, content);
      assert.deepEqual(replay.formats, ['json']);
      assert.equal(record.fields.finalState.kind, 'simulation');
      assert.deepEqual(record.parameters.stepDeltas, [0.25, 0.5, 1, 2]);
      if (simulation.id === 'plaque-automata') {
        assert(fresh.finalState.type === 'plaque-automata');
        assert(fresh.finalState.grid instanceof Uint8Array);
        assert(fresh.finalState.infectionTimes instanceof Float32Array);
      }
    }
  });

  it('reconstructs private reverse-strand CDS and lysogeny evidence from the exact embedded source', async () => {
    const imported = await importLocalGenomes({ name: 'private coding source.gb', text: [
      'LOCUS       PRIVATE 18 bp DNA linear', 'ACCESSION   PRIVATE', 'FEATURES             Location/Qualifiers',
      '     CDS             complement(1..18)', '                     /gene="cI"',
      'ORIGIN', '        1 ttacagcagcagtagcat', '//', '',
    ].join('\n') });
    const { phage, sequence } = imported.genomes[0];
    for (const simId of ['ribosome-traffic', 'lysogeny-circuit'] as const) {
      const context = { genomeSequence: sequence, geneId: phage.genes[0].id };
      const { record, final } = await exportedRun(simId, phage, context);
      const fresh = await replaySimulationExperiment(serializeAnalysisRecord(record));
      assert.deepEqual(fresh.finalState, final);
      assert.equal(record.inputs[0].source, 'local');
      assert.deepEqual(record.inputs[0].data, simulationStateJson({ phage, context }));
      if (fresh.finalState.type === 'ribosome-traffic') {
        assert.equal(fresh.finalState.transcript?.cds, 'ATGCTACTGCTGCTGTAA');
        assert.equal(fresh.finalState.transcript?.protein, 'MLLLL*');
      } else {
        assert(fresh.finalState.type === 'lysogeny-circuit');
        assert.equal(fresh.finalState.circuitInfo?.sequenceStatus, 'scanned');
        assert.equal(fresh.finalState.circuitInfo?.genes.ci?.id, phage.genes[0].id);
      }
      const changed = structuredClone(record);
      (changed.inputs[0].data as unknown as { context: SimulationContext }).context.genomeSequence = 'A'.repeat(18);
      const content = serializeAnalysisRecord(await createAnalysisRecord(changed));
      await parseAnalysisRecord(content); // Hash integrity is distinct from numerical replay.
      await assert.rejects(replaySimulationExperiment(content), /unavailable|differs/);
    }
  });

  it('refuses rehashed changes to states, evidence, methods, seed and recorded parameters', async () => {
    const { record } = await exportedRun('plaque-automata');
    const variants: Array<(record: AnalysisRecord) => void> = [
      input => { (input.fields.initialState.value as unknown as SeededSimState).randomState.cursor++; },
      input => { (input.fields.finalState.value as unknown as SimState).time++; },
      input => { input.fields.finalState.label = 'Changed scientific interpretation'; },
      input => { input.method.version = 'obsolete'; },
      input => { input.method.id = 'simulation-unknown'; },
      input => { input.seed = 43; },
      input => { (input.parameters.initialParameters as Record<string, number>).grid = 1_000_000; },
      input => { delete (input.parameters.initialParameters as Record<string, number>).grid; },
      input => { (input.parameters.initialParameters as Record<string, number>).unsupported = 1; },
      input => { input.parameters.randomAlgorithm = 'another-rng'; },
      input => { input.parameters.stepDeltas = [0]; },
      input => { input.parameters.stepDeltas = Array(getSimulationExperimentStepLimit('plaque-automata') + 1).fill(0.25); },
      input => { input.inputs[0].source = 'catalog'; },
      input => { input.inputs[0].data = { url: 'https://example.test/unsupplied-genome.json' }; },
    ];
    for (const mutate of variants) {
      const changed = structuredClone(record); mutate(changed);
      const content = serializeAnalysisRecord(await createAnalysisRecord(changed));
      await parseAnalysisRecord(content);
      await assert.rejects(replaySimulationExperiment(content));
    }
    const unknownField = { ...record, extraClaim: 'This is not part of the supported experiment' };
    await assert.rejects(replaySimulationExperiment(JSON.stringify(unknownField)), /complete evidence/);
    await assert.rejects(replayAnalysisRecord(serializeAnalysisRecord(record), 'tsv'), /TSV export is not defined/);
  });

  it('honors cancellation without changing the accepted source record', async () => {
    const { record } = await exportedRun('ribosome-traffic');
    const content = serializeAnalysisRecord(record), abort = new AbortController();
    abort.abort(new DOMException('Cancelled before replay', 'AbortError'));
    await assert.rejects(replaySimulationExperiment(content, abort.signal), /Cancelled before replay/);
    assert.equal(serializeAnalysisRecord(record), content);
    assert.deepEqual((await replaySimulationExperiment(content)).record, record);
  });
});
