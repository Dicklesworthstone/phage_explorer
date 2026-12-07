/**
 * Portable simulation experiments. The exact initialization, RNG cursor and
 * accepted step partition belong to the run, not to a browser or worker.
 */
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord,
  type AnalysisJson, type AnalysisRecord } from './analysis-result';
import { SPEED_OPTIONS, type Simulation, type SimState, type SimulationId,
  type SimParameter, type SimulationContext } from './simulation';
import type { PhageFull } from './types';
import { GENOME_IMPORT_LIMITS } from './genome-import';
import { RESISTANCE_MAX_TICKS } from './simulation-implementations';

export interface SimulationRandomState {
  algorithm: 'lcg32-v1';
  seed: number;
  cursor: number;
}

export type SeededSimState = SimState & { randomState: SimulationRandomState };
export const MAX_SIMULATION_EXPERIMENT_STEPS = 10000;

/** Bound recorded calls while allowing the finite resistance horizon at the slowest UI speed. */
export function getSimulationExperimentStepLimit(simId: SimulationId): number {
  return simId === 'resistance-cocktail'
    ? Math.ceil(RESISTANCE_MAX_TICKS / SPEED_OPTIONS[0])
    : MAX_SIMULATION_EXPERIMENT_STEPS;
}

// Advance the version when the model equations, defaults or checkpoint encoding change.
const EXPERIMENT_VERSION = '1';
const EXPERIMENT_IMPLEMENTATION = 'bundled core models; lcg32-v1; typed-array snapshots-v1';
const EXPERIMENT_REFERENCES = [{ id: 'core-simulation-models', version: '2026-09-26',
  description: 'Bundled computational models and defaults; no new empirical calibration is supplied by replay.' }];
const RIBOSOME_EXPERIMENT = {
  version: '2',
  implementation: 'exact annotated CDS; synonymous-frequency heuristic-v1; exclusion-preserving ordered TASEP; accumulated discrete steps; lcg32-v1',
  references: [{ id: 'core-ribosome-traffic', version: '2',
    description: 'Exact transcript reconstruction and an uncalibrated codon-frequency rate model; finite-track completions are not measured protein yields.' }],
};
const RESISTANCE_EXPERIMENT = {
  version: '2',
  implementation: 'finite-pool Poisson tau-leap-v2; infected pools; mean-rate lysis; accumulated 0.01-hour ticks; active-hazard substeps; lcg32-v1',
  references: [{ id: 'core-resistance-cocktail', version: '2',
    description: 'Uncalibrated teaching model with member-specific susceptibility and explicit infected cells; not an exact Gillespie SSA.' }],
};
const LYSOGENY_EXPERIMENT = {
  version: '3',
  implementation: 'exact genome and explicit CDS annotations; conservative both-strand regulatory motifs-v1; adaptive RK4-v1; quasi-steady CII/RecA portrait; bounded residual-checked equilibria and full-Jacobian stability-v1; lcg32-v1',
  references: [{ id: 'core-lysogeny-circuit', version: '3',
    description: 'Source-bound annotation hypotheses and observed motif candidates, separate from illustrative CI/Cro/CII/RecA kinetics and fate scores. No empirical calibration or computed basin boundaries.' },
  { id: 'sigma70-boxes', version: 'doi:10.1128/JB.05947-11', description: 'Sigma70 box/spacer context; the exact motif scan is a restricted candidate rule, not a calibrated promoter predictor.' },
  { id: 'lambda-OR1-sequence', version: 'PMID:2949139', description: 'Exact 17-base lambda OR1 reference sequence. An occurrence in another input is sequence evidence, not measured binding.' },
  { id: 'intrinsic-termination', version: 'doi:10.1016/j.cell.2008.01.027', description: 'Hairpin/U-tract context; the restricted complementary GC-stem rule does not estimate termination efficiency.' }],
};
const PACKAGING_EXPERIMENT = {
  version: '2',
  implementation: 'spherical-shell energy-v2; analytic dE/dL and -dE/dV; linear motor load-speed; 0.05-second midpoint ticks; complete/stall/packing/horizon stops',
  references: [{ id: 'core-packaging-motor', version: '2',
    description: 'Uncalibrated dsDNA teaching model with effective interaction amplitude 380.84 pN, spherical morphology defaults and nominal motor presets. Pressure is the negative volume derivative at fixed packaged length. Operational stall below 0.01 bp/s; non-overlap spacing at 2 nm; 1800-second horizon.' },
  { id: 'purohit-kondev-phillips-2003', version: 'doi:10.1073/pnas.0737893100',
    description: 'Primary source for the distinct force and pressure derivatives; this implementation does not reproduce its minimized-spacing potential or experimental calibration.' }],
};
const experimentMethod = (simId: SimulationId) => simId === 'ribosome-traffic' ? RIBOSOME_EXPERIMENT
  : simId === 'resistance-cocktail' ? RESISTANCE_EXPERIMENT
  : simId === 'lysogeny-circuit' ? LYSOGENY_EXPERIMENT
  : simId === 'packaging-motor' ? PACKAGING_EXPERIMENT : {
  version: EXPERIMENT_VERSION, implementation: EXPERIMENT_IMPLEMENTATION, references: EXPERIMENT_REFERENCES,
};

const uint32 = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

/** Refuse an unseeded/unsupported checkpoint instead of silently inventing a trajectory. */
export function getSimulationRandomState(state: SimState): SimulationRandomState {
  const random = (state as Partial<SeededSimState>).randomState;
  if (!random || random.algorithm !== 'lcg32-v1' || !uint32(random.seed) || !uint32(random.cursor)) {
    throw new Error('Simulation has no supported random-state checkpoint. Reset it before continuing.');
  }
  return { ...random };
}

function createRandom(checkpoint: SimulationRandomState) {
  let cursor = checkpoint.cursor;
  return {
    next: () => {
      cursor = (Math.imul(cursor, 1664525) + 1013904223) >>> 0;
      // Divide by 2^32, not UINT32_MAX: random draws must be strictly less than 1.
      return cursor / 0x100000000;
    },
    snapshot: (): SimulationRandomState => ({ ...checkpoint, cursor }),
  };
}

/** Shared numerical entry points used by interactive RPC and portable replay. */
export function initializeSeededSimulation(simulation: Simulation, input: {
  seed?: number; params?: Record<string, number | boolean | string>;
  phage?: PhageFull | null; context?: SimulationContext;
}): SeededSimState {
  const seed = input.seed ?? Date.now();
  if (!Number.isSafeInteger(seed) || seed < 0) throw new Error('Simulation seed must be a non-negative safe integer.');
  const effectiveSeed = seed >>> 0;
  const random = createRandom({ algorithm: 'lcg32-v1', seed: effectiveSeed, cursor: effectiveSeed });
  const state = simulation.init(structuredClone(input.phage), structuredClone(input.params), random.next, structuredClone(input.context));
  if (state.type !== simulation.id) throw new Error('Simulation returned a different state type.');
  return { ...state, randomState: random.snapshot() };
}

export function advanceSeededSimulation(simulation: Simulation, state: SimState, dt: number): SeededSimState {
  if (!Number.isFinite(dt) || dt <= 0) throw new Error('Simulation time delta must be positive and finite.');
  if (simulation.id !== state.type) throw new Error('Simulation checkpoint belongs to a different model.');
  const random = createRandom(getSimulationRandomState(state));
  // Models may mutate arrays: a cancelled step or branch must never alter an
  // accepted checkpoint, including typed-array backing stores.
  const next = simulation.step(structuredClone(state), dt, random.next);
  if (next.type !== state.type) throw new Error('Simulation returned a different state type.');
  return { ...next, randomState: random.snapshot() };
}

/** Explicit array encoding preserves type and rejects nonfinite values instead of JSON's null coercion. */
export function simulationStateJson(value: unknown, depth = 0): AnalysisJson {
  if (depth > 64) throw new Error('Simulation state exceeds the nesting limit.');
  if (ArrayBuffer.isView(value)) {
    if (value instanceof DataView) throw new Error('DataView is not a supported simulation array.');
    return { arrayType: Object.prototype.toString.call(value).slice(8, -1),
      values: Array.from(value as unknown as ArrayLike<number>, item => analysisJson(item)) };
  }
  if (Array.isArray(value)) return value.map(item => simulationStateJson(item, depth + 1));
  if (value && typeof value === 'object' && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    return Object.fromEntries(Object.keys(value).sort().filter(key => Reflect.get(value, key) !== undefined)
      .map(key => [key, simulationStateJson(Reflect.get(value, key), depth + 1)]));
  }
  return analysisJson(value);
}

function simulationInput(phage: PhageFull | null) {
  return { id: 'simulationInput', accession: phage?.accession ?? null,
    source: phage ? phage.localGenome ? 'local' as const : 'catalog' as const : 'demo' as const,
    description: 'Exact phage metadata, genes and codon data supplied to the model; null selects generic inputs. This is not an experimental assay or a complete nucleotide-sequence record.',
    data: analysisJson(phage) };
}

function simulationInputs(simId: SimulationId, phage: PhageFull | null, context?: SimulationContext) {
  if (simId !== 'ribosome-traffic' && simId !== 'lysogeny-circuit') return [simulationInput(phage)];
  if (phage && !context) throw new Error('Sequence-based simulation experiments require the exact genome sequence and annotation selection.');
  if (!phage && context) throw new Error('A synthetic simulation demonstration cannot carry a genome input.');
  return [{ ...simulationInput(phage),
    description: simId === 'ribosome-traffic'
      ? 'Exact phage metadata, canonical annotations, genome bases and requested CDS selection supplied to the model; null selects the explicit synthetic demonstration.'
      : 'Exact phage metadata, canonical CDS annotations and complete genome bases scanned for regulatory candidates; null selects the generic teaching model.',
    data: analysisJson({ phage, context: context ?? null }),
  }];
}

export interface SimulationExperimentInput {
  simId: SimulationId;
  phage: PhageFull | null;
  context?: SimulationContext;
  seed: number;
  parameters: Record<string, number | boolean | string>;
  stepDeltas: number[];
  initialState: SimState;
  finalState: SimState;
}

function validateExperimentSteps(steps: unknown, simId: SimulationId): asserts steps is number[] {
  const limit = getSimulationExperimentStepLimit(simId);
  const min = SPEED_OPTIONS[0], max = SPEED_OPTIONS[SPEED_OPTIONS.length - 1];
  if (!Array.isArray(steps) || steps.length > limit ||
    steps.some(dt => typeof dt !== 'number' || !Number.isFinite(dt) || dt < min || dt > max)) {
    throw new Error(`Simulation experiment requires at most ${limit} step deltas between ${min} and ${max}.`);
  }
}

/** Bind a completed run to its actual initialization input and accepted step partition. */
export function createSimulationExperimentRecord(input: SimulationExperimentInput): Promise<AnalysisRecord> {
  validateExperimentSteps(input.stepDeltas, input.simId);
  if (!uint32(input.seed) || input.initialState.type !== input.simId || input.finalState.type !== input.simId ||
    getSimulationRandomState(input.initialState).seed !== input.seed || getSimulationRandomState(input.finalState).seed !== input.seed) {
    throw new Error('Simulation experiment state, method and seed disagree.');
  }
  const field = (label: string, state: SimState) => ({
    label, kind: 'simulation' as const, units: 'records' as const, value: simulationStateJson(state),
    coverage: { available: 1, total: 1, unit: 'records' as const },
    assumptions: ['Bundled model equations and defaults, the supplied initialization data, recorded seed and exact accepted step deltas.'],
    limitations: ['Numerical reproducibility is not biological validation. State variables retain model-specific units and assumptions.'],
  });
  const method = experimentMethod(input.simId);
  return createAnalysisRecord({
    method: { id: `simulation-${input.simId}`, version: method.version, implementation: method.implementation },
    inputs: simulationInputs(input.simId, input.phage, input.context),
    parameters: { initialParameters: analysisJson(input.parameters), stepDeltas: [...input.stepDeltas], randomAlgorithm: 'lcg32-v1' },
    seed: input.seed, references: method.references,
    fields: { initialState: field('Initial numerical state', input.initialState), finalState: field('Final numerical state', input.finalState) },
  });
}

/** Validate before scheduling any model work. Saved output is never deserialized into live state. */
export async function parseSimulationExperiment(content: string, simId: SimulationId, phage: PhageFull | null, context?: SimulationContext): Promise<{
  record: AnalysisRecord; seed: number; parameters: Record<string, number | boolean | string>; stepDeltas: number[];
}> {
  const expectedInputs = simulationInputs(simId, phage, context);
  const method = experimentMethod(simId);
  const record = await parseAnalysisRecord(content, { methodId: `simulation-${simId}`, methodVersion: method.version });
  const equal = (a: unknown, b: unknown) => JSON.stringify(analysisJson(a)) === JSON.stringify(analysisJson(b));
  if (record.method.implementation !== method.implementation || !equal(record.references, method.references)) {
    throw new Error('Simulation implementation/reference version is incompatible.');
  }
  if (record.inputs.length !== expectedInputs.length || !equal(record.inputs.map(input => ({ ...input, sha256: undefined })), expectedInputs)) {
    throw new Error('Selected simulation input differs from the saved experiment. Select the same phage, annotations, genome sequence and CDS.');
  }
  if (!uint32(record.seed) || !equal(Object.keys(record.parameters).sort(), ['initialParameters', 'randomAlgorithm', 'stepDeltas']) ||
    record.parameters.randomAlgorithm !== 'lcg32-v1') throw new Error('Simulation experiment has unsupported parameters or seed.');
  const parameters = record.parameters.initialParameters;
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters) || Object.values(parameters).some(value =>
    !['string', 'boolean', 'number'].includes(typeof value) || typeof value === 'number' && !Number.isFinite(value))) {
    throw new Error('Simulation initial parameters must be finite primitive values.');
  }
  validateExperimentSteps(record.parameters.stepDeltas, simId);
  if (!equal(Object.keys(record.fields).sort(), ['finalState', 'initialState']) ||
    Object.values(record.fields).some(field => field.kind !== 'simulation' || field.units !== 'records')) {
    throw new Error('Simulation experiment lacks the initial and final model-state fields.');
  }
  return { record, seed: record.seed, parameters: parameters as Record<string, number | boolean | string>,
    stepDeltas: record.parameters.stepDeltas };
}

/** Interactive controls and portable replay enforce the same parameter domain. */
export function validateSimulationParameter(parameter: SimParameter | undefined, value: unknown): void {
  if (!parameter) throw new Error('Unknown simulation parameter.');
  if (parameter.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value) ||
      parameter.min !== undefined && value < parameter.min || parameter.max !== undefined && value > parameter.max) {
      throw new Error(`${parameter.label} must be a finite number within its supported range.`);
    }
  } else if (parameter.type === 'boolean') {
    if (typeof value !== 'boolean') throw new Error(`${parameter.label} must be a boolean.`);
  } else if (!parameter.options?.some(option => option.value === value)) {
    throw new Error(`${parameter.label} must be one of the supported options.`);
  }
}

export function validateSimulationReplayParameters(definitions: SimParameter[],
  parameters: Record<string, number | boolean | string>, derived: Record<string, number | boolean | string>): void {
  for (const parameter of definitions) {
    if (!Object.hasOwn(parameters, parameter.id)) throw new Error(`Missing simulation parameter: ${parameter.id}`);
  }
  for (const [id, value] of Object.entries(parameters)) {
    // Catalog-derived model inputs may lie outside a control's editing range,
    // but only the value derived from this exact captured source is accepted.
    if (Object.hasOwn(derived, id) && derived[id] === value) continue;
    validateSimulationParameter(definitions.find(parameter => parameter.id === id), value);
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Validate source shapes and finite work before using untrusted embedded data.
 * These are supplied metadata, not authenticated catalog observations. The model
 * still owns CDS reconstruction and its biological/numerical input validation.
 */
function capturedPhage(value: unknown): PhageFull | null {
  if (value === null) return null;
  const nullableText = (item: unknown) => item === null || typeof item === 'string';
  if (!object(value) || !Number.isSafeInteger(value.id) || typeof value.name !== 'string' || typeof value.accession !== 'string'
    || ['slug', 'family', 'host', 'morphology', 'lifecycle', 'description', 'baltimoreGroup', 'genomeType'].some(key => !nullableText(value[key]))
    || value.genomeLength !== null && (typeof value.genomeLength !== 'number' || !Number.isSafeInteger(value.genomeLength)
      || value.genomeLength < 1 || value.genomeLength > GENOME_IMPORT_LIMITS.bases)
    || value.gcContent !== null && (typeof value.gcContent !== 'number' || !Number.isFinite(value.gcContent)
      || value.gcContent < 0 || value.gcContent > 100)
    || !Array.isArray(value.genes) || value.genes.length > GENOME_IMPORT_LIMITS.features
    || !Array.isArray(value.pdbIds) || value.pdbIds.some(id => typeof id !== 'string') || typeof value.hasModel !== 'boolean') {
    throw new Error('Simulation experiment needs complete bounded phage metadata and annotations.');
  }
  for (const gene of value.genes) {
    if (!object(gene) || !Number.isSafeInteger(gene.id)
      || ['name', 'locusTag', 'product', 'type', 'strand'].some(key => !nullableText(gene[key]))
      || typeof gene.startPos !== 'number' || !Number.isSafeInteger(gene.startPos) || gene.startPos < 0
      || typeof gene.endPos !== 'number' || !Number.isSafeInteger(gene.endPos) || gene.endPos <= gene.startPos
      || gene.endPos > (value.genomeLength ?? GENOME_IMPORT_LIMITS.bases)
      || gene.domains !== undefined && (!Array.isArray(gene.domains) || gene.domains.some(domain => typeof domain !== 'string'))
      || gene.qualifiers !== undefined && gene.qualifiers !== null && !object(gene.qualifiers)) {
      throw new Error('Simulation experiment contains invalid or out-of-bounds gene annotations.');
    }
  }
  if (value.localGenome !== undefined && (!object(value.localGenome)
    || typeof value.localGenome.contentId !== 'string' || !/^[a-f0-9]{64}$/.test(value.localGenome.contentId)
    || typeof value.localGenome.sequenceSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.localGenome.sequenceSha256)
    || !['fasta', 'genbank', 'gff3', 'catalog-snapshot'].includes(String(value.localGenome.format))
    || !['linear', 'circular', 'unknown'].includes(String(value.localGenome.topology)))) {
    throw new Error('Simulation experiment contains invalid local genome identity.');
  }
  return value as unknown as PhageFull;
}

/** Recompute from the original initialization, never from a saved live-state
 * object. Run inside an owned worker: termination also interrupts synchronous
 * model work, while this signal covers callers between initialization and steps.
 */
export async function replaySimulationExperiment(content: string, signal?: AbortSignal): Promise<{
  record: AnalysisRecord; initialState: SeededSimState; finalState: SeededSimState;
}> {
  signal?.throwIfAborted();
  const original = await parseAnalysisRecord(content);
  signal?.throwIfAborted();
  const { getAllSimulations, derivePhageSimDefaults } = await import('./simulation-implementations');
  const simulation = getAllSimulations().find(candidate => original.method.id === `simulation-${candidate.id}`);
  if (!simulation) throw new Error('Unsupported simulation experiment method: ' + original.method.id);
  const simId = simulation.id;
  if (original.inputs.length !== 1 || original.inputs[0].id !== 'simulationInput') {
    throw new Error('Simulation replay requires its exact embedded initialization input.');
  }
  const source = original.inputs[0].data;
  const sequenceBased = simId === 'ribosome-traffic' || simId === 'lysogeny-circuit';
  if (sequenceBased && (!object(source) || !Object.hasOwn(source, 'phage') || !Object.hasOwn(source, 'context')
    || Object.keys(source).length !== 2)) throw new Error('Sequence-based simulation replay needs embedded phage and genome context.');
  const phage = capturedPhage(sequenceBased ? (source as Record<string, unknown>).phage : source);
  let context: SimulationContext | undefined;
  if (sequenceBased) {
    const raw = (source as Record<string, unknown>).context;
    if (raw !== null) {
      if (!object(raw) || Object.keys(raw).some(key => key !== 'genomeSequence' && key !== 'geneId')
        || typeof raw.genomeSequence !== 'string' || raw.genomeSequence.length < 1
        || raw.genomeSequence.length > GENOME_IMPORT_LIMITS.bases || /[^ACGTRYSWKMBDHVN]/i.test(raw.genomeSequence)
        || raw.geneId !== undefined && (typeof raw.geneId !== 'number' || !Number.isSafeInteger(raw.geneId) || raw.geneId < 0)) {
        throw new Error('Simulation replay requires a complete bounded IUPAC genome and an explicit valid CDS selection.');
      }
      context = raw as unknown as SimulationContext;
    }
  }
  const saved = await parseSimulationExperiment(content, simId, phage, context);
  if (context && phage?.localGenome) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(context.genomeSequence));
    const digest = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
    if (digest !== phage.localGenome.sequenceSha256) {
      throw new Error('Embedded simulation genome differs from its captured local sequence identity.');
    }
  }
  validateSimulationReplayParameters(simulation.parameters, saved.parameters, derivePhageSimDefaults(simId, phage));
  signal?.throwIfAborted();
  const initialState = initializeSeededSimulation(simulation, { phage, context, seed: saved.seed, params: saved.parameters });
  if (JSON.stringify(simulationStateJson(initialState)) !== JSON.stringify(simulationStateJson(saved.record.fields.initialState.value))) {
    throw new Error('Fresh initial simulation state differs from the saved experiment.');
  }
  let finalState = initialState;
  for (const dt of saved.stepDeltas) {
    signal?.throwIfAborted();
    finalState = advanceSeededSimulation(simulation, finalState, dt);
  }
  signal?.throwIfAborted();
  const record = await createSimulationExperimentRecord({ simId, phage, context, seed: saved.seed,
    parameters: saved.parameters, stepDeltas: saved.stepDeltas, initialState, finalState });
  signal?.throwIfAborted();
  if (serializeAnalysisRecord(record) !== serializeAnalysisRecord(saved.record)) {
    throw new Error('Fresh simulation result or complete evidence differs from the saved experiment.');
  }
  return { record, initialState, finalState };
}
