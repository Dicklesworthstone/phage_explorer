/** Portable, source-bound protein evidence computed in disposable workers. */
import { analysisJson, parseAnalysisRecord, type AnalysisRecord } from '../../../core/src/analysis-result';
import { parseProteinReferenceBundle, parseProteinAlignmentFasta, PROTEIN_ALIGNMENT_LIMITS,
  validateProteinCoordinateInput, parseProteinCoordinates, PROTEIN_COORDINATE_LIMITS,
  prepareProteinGenomicCds, validateProteinCoordinateCds, type ResolvedProteinGenomicCds,
  type ProteinReferenceBundle, type ProteinAlignmentInput, type ProteinCoordinateInput } from '../../../core/src/protein-reference';
import {
  createProteinStructureExperiment, replayProteinStructureExperiment, resolveProteinStructureOptions,
  PROTEIN_STRUCTURE_LIMITS, PROTEIN_STRUCTURE_METHOD, type ProteinStructureOptions,
  createProteinAlignmentExperiment, replayProteinAlignmentExperiment, resolveProteinAlignmentOptions,
  PROTEIN_ALIGNMENT_METHOD, type ProteinAlignmentOptions, type ProteinAlignmentExperiment,
  createProteinCoordinateExperiment, replayProteinCoordinateExperiment, resolveProteinCoordinateOptions,
  PROTEIN_COORDINATE_METHOD, proteinCoordinateMethod, type ProteinCoordinateExperiment,
} from '../../../core/src/analysis/tail-fiber-structure';
import { createProteinSuperpositionExperiment, replayProteinSuperpositionExperiment, validateProteinSuperpositionInput,
  resolveProteinSuperpositionOptions, PROTEIN_SUPERPOSITION_METHOD, PROTEIN_SUPERPOSITION_LIMITS,
  type ProteinSuperpositionInput, type ProteinSuperpositionOptions, type ProteinSuperpositionExperiment } from '../../../core/src/analysis/protein-superposition';
import { exportCatalogGenomeSnapshot, type LocalGenome } from '../../../core/src/genome-import';
import type { PhageFull } from '../../../core/src/types';

export interface ProteinCdsRepository {
  getFullGenomeLength(id: number): Promise<number>;
  getSequenceWindow(id: number, start: number, end: number): Promise<string>;
  getOfflineDataset?: () => { describe(): { contentVersion: string } } | null;
}

/** Verify the complete active sequence and selected annotation against a
 * replayable original input. This never uploads or publishes a private genome.
 */
export async function captureProteinGenomicCds(repository: ProteinCdsRepository, phage: PhageFull,
  geneId: number, localGenomes: readonly LocalGenome[], signal: AbortSignal): Promise<ResolvedProteinGenomicCds> {
  signal.throwIfAborted();
  const captured = structuredClone(phage), selected = captured.genes.filter(gene => gene.id === geneId);
  if (selected.length !== 1 || selected[0].type !== 'CDS') throw new Error('Select exactly one annotated CDS in the current genome.');
  const local = captured.localGenome ? localGenomes.filter(genome => genome.phage.localGenome?.contentId === captured.localGenome!.contentId) : [];
  if (captured.localGenome && local.length !== 1) throw new Error('The complete original source for this private genome is unavailable. Reimport its source before linking a CDS.');
  const original = local[0] ? { ...local[0].original } : null;
  const version = () => repository.getOfflineDataset?.()?.describe().contentVersion ?? null, contentVersion = version();
  const check = () => { signal.throwIfAborted(); if (version() !== contentVersion) throw new Error('The repository version changed while reading the selected CDS. Retry using the current genome.'); };
  const length = await abortable(repository.getFullGenomeLength(captured.id), signal); check();
  if (!Number.isSafeInteger(length) || length < 1 || length > PROTEIN_COORDINATE_LIMITS.bytes || length !== captured.genomeLength) {
    throw new Error('The complete selected genome must match its declared length and fit the 4 MiB coordinate-input limit.');
  }
  const sequence = await abortable(repository.getSequenceWindow(captured.id, 0, length), signal); check();
  if (sequence.length !== length) throw new Error('The repository returned incomplete genomic sequence; no CDS mapping was accepted.');
  const input = original ?? await abortable(exportCatalogGenomeSnapshot(captured, sequence.toUpperCase(), { contentVersion }), signal);
  check();
  const resolved = await abortable(prepareProteinGenomicCds(input, {
    ...(captured.localGenome ? { contentId: captured.localGenome.contentId } : {}), accession: captured.accession, geneId,
  }, signal), signal);
  check();
  if (resolved.genome.sequence !== sequence.toUpperCase() || !same(resolved.gene, selected[0])) {
    throw new Error('The active genome bases or selected annotation differ from their retained source. Reload the exact source before linking residues.');
  }
  return resolved;
}

export type ProteinEvidenceExperiment = Awaited<ReturnType<typeof createProteinStructureExperiment>>;
export type ProteinEvidenceOrigin =
  | { kind: 'current-cds'; genomeAccession: string; geneId: number; proteinAccession: string }
  | { kind: 'reference-file' | 'saved-experiment'; name: string };
export type ProteinEvidenceRequest =
  | { kind: 'analyze'; reference: ProteinReferenceBundle; options: ProteinStructureOptions }
  | { kind: 'inspect' | 'replay' | 'replay-alignment' | 'replay-coordinates' | 'replay-superposition'; content: string }
  | { kind: 'inspect-superposition'; input: ProteinSuperpositionInput }
  | { kind: 'analyze-superposition'; input: ProteinSuperpositionInput; options: ProteinSuperpositionOptions }
  | { kind: 'inspect-coordinates'; input: ProteinCoordinateInput }
  | { kind: 'analyze-coordinates'; input: ProteinCoordinateInput; options: ProteinStructureOptions }
  | { kind: 'inspect-alignment'; content: string; name: string; source: ProteinAlignmentInput['source'] }
  | { kind: 'analyze-alignment'; input: ProteinAlignmentInput; options: ProteinAlignmentOptions };
export type ProteinEvidenceResult =
  | { kind: 'reference'; reference: ProteinReferenceBundle }
  | { kind: 'experiment'; experiment: ProteinEvidenceExperiment; verified: boolean }
  | { kind: 'coordinates'; input: ProteinCoordinateInput }
  | { kind: 'coordinate-experiment'; experiment: ProteinCoordinateExperiment; verified: boolean }
  | { kind: 'superposition'; input: ProteinSuperpositionInput }
  | { kind: 'superposition-experiment'; experiment: ProteinSuperpositionExperiment; verified: boolean }
  | { kind: 'alignment'; input: ProteinAlignmentInput }
  | { kind: 'alignment-experiment'; experiment: ProteinAlignmentExperiment; verified: boolean };
export type ProteinEvidenceMessage = ProteinEvidenceResult
  | { kind: 'progress'; phase: string } | { kind: 'error'; message: string };
export const PROTEIN_EXPERIMENT_FILE_LIMIT = 10 * 1024 * 1024;

function checkContent(content: unknown, maximum: number): asserts content is string {
  if (typeof content !== 'string' || content.length > maximum || new TextEncoder().encode(content).length > maximum) {
    throw new Error('Protein input exceeds the ' + maximum / 1024 + ' KiB file limit.');
  }
}

export async function readProteinEvidenceFile(file: Pick<File, 'size' | 'arrayBuffer'>, kind: 'reference' | 'experiment' | 'alignment' | 'coordinates' | 'protein' | 'superposition'): Promise<string> {
  const maximum = kind === 'reference' ? PROTEIN_STRUCTURE_LIMITS.referenceBytes
    : kind === 'alignment' ? PROTEIN_ALIGNMENT_LIMITS.bytes : kind === 'coordinates' ? PROTEIN_COORDINATE_LIMITS.bytes
      : kind === 'protein' ? PROTEIN_COORDINATE_LIMITS.proteinBytes : kind === 'superposition' ? PROTEIN_SUPERPOSITION_LIMITS.inputBytes : PROTEIN_EXPERIMENT_FILE_LIMIT;
  if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > maximum) throw new Error('Protein input exceeds the ' + maximum / 1024 + ' KiB file limit.');
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength > maximum) throw new Error('Protein input exceeds the ' + maximum / 1024 + ' KiB file limit.');
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: kind === 'coordinates' }).decode(bytes);
  return kind === 'coordinates' ? text : text.replace(/^\uFEFF/, '');
}

/** Only the real core producer and fresh numerical replay can produce an experiment. */
export async function executeProteinEvidenceRequest(request: ProteinEvidenceRequest,
  progress: (phase: string) => void = () => {}): Promise<ProteinEvidenceResult> {
  if (!request || typeof request !== 'object') throw new Error('Unsupported protein evidence request.');
  if (request.kind === 'inspect-superposition') {
    progress('Validating both coordinate sources, explicit alignment rows and complete protein mappings');
    const input = validateProteinSuperpositionInput(request.input);
    await validateProteinCoordinateCds(input.reference); await validateProteinCoordinateCds(input.mobile);
    parseProteinCoordinates(input.reference); parseProteinCoordinates(input.mobile);
    return { kind: 'superposition', input };
  }
  if (request.kind === 'analyze-superposition') {
    progress('Fitting the selected aligned C-alpha anchors and measuring all matched residue displacements');
    return { kind: 'superposition-experiment', experiment: await createProteinSuperpositionExperiment(request.input, request.options), verified: false };
  }
  if (request.kind === 'replay-superposition') {
    checkContent(request.content, PROTEIN_EXPERIMENT_FILE_LIMIT);
    progress('Recomputing the proper rigid fit, correspondence and displacement evidence from both original sources');
    return { kind: 'superposition-experiment', experiment: await replayProteinSuperpositionExperiment(request.content.replace(/^\uFEFF/, '')), verified: true };
  }
  if (request.kind === 'analyze') {
    progress('Computing observed alignment diversity and mapped C-alpha geometry');
    return { kind: 'experiment', experiment: await createProteinStructureExperiment(request.reference, request.options), verified: false };
  }
  if (request.kind === 'inspect') {
    checkContent(request.content, PROTEIN_STRUCTURE_LIMITS.referenceBytes);
    progress('Validating source identities, alignment rows and observed coordinate mappings');
    return { kind: 'reference', reference: await parseProteinReferenceBundle(JSON.parse(request.content.replace(/^\uFEFF/, ''))) };
  }
  if (request.kind === 'replay') {
    checkContent(request.content, PROTEIN_EXPERIMENT_FILE_LIMIT);
    progress('Recomputing the saved reference experiment and verifying its complete result identity');
    return { kind: 'experiment', experiment: await replayProteinStructureExperiment(request.content.replace(/^\uFEFF/, '')), verified: true };
  }
  if (request.kind === 'inspect-coordinates') {
    progress('Validating supplied mmCIF chain/model, exact protein mapping and any attached alignment target');
    await validateProteinCoordinateCds(validateProteinCoordinateInput(request.input));
    return { kind: 'coordinates', input: parseProteinCoordinates(request.input).input };
  }
  if (request.kind === 'analyze-coordinates') {
    progress('Computing mapped query/partner C-alpha geometry and any exactly matched alignment diversity');
    return { kind: 'coordinate-experiment', experiment: await createProteinCoordinateExperiment(request.input, request.options), verified: false };
  }
  if (request.kind === 'replay-coordinates') {
    checkContent(request.content, PROTEIN_EXPERIMENT_FILE_LIMIT);
    progress('Recomputing saved local mmCIF geometry and any attached alignment from exact source inputs');
    return { kind: 'coordinate-experiment', experiment: await replayProteinCoordinateExperiment(request.content.replace(/^\uFEFF/, '')), verified: true };
  }
  if (request.kind === 'inspect-alignment') {
    checkContent(request.content, PROTEIN_ALIGNMENT_LIMITS.bytes);
    progress('Validating supplied protein alignment rows and source attribution');
    return { kind: 'alignment', input: parseProteinAlignmentFasta(request.content, request.name, request.source) };
  }
  if (request.kind === 'analyze-alignment') {
    progress('Computing observed protein alignment diversity and missing-data coverage');
    return { kind: 'alignment-experiment', experiment: await createProteinAlignmentExperiment(request.input, request.options), verified: false };
  }
  if (request.kind === 'replay-alignment') {
    checkContent(request.content, PROTEIN_EXPERIMENT_FILE_LIMIT);
    progress('Recomputing saved protein alignment diversity from its exact supplied rows');
    return { kind: 'alignment-experiment', experiment: await replayProteinAlignmentExperiment(request.content.replace(/^\uFEFF/, '')), verified: true };
  }
  throw new Error('Unsupported protein evidence operation.');
}

export interface ProteinEvidenceWorker {
  postMessage(request: ProteinEvidenceRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<ProteinEvidenceMessage>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
}
interface ProteinEvidenceSnapshot {
  scope: object | null;
  reference: ProteinReferenceBundle | null;
  accepted: ProteinEvidenceExperiment | null;
  alignment: ProteinAlignmentInput | null;
  alignmentAccepted: ProteinAlignmentExperiment | null;
  coordinates: ProteinCoordinateInput | null;
  coordinateAccepted: ProteinCoordinateExperiment | null;
  superposition: ProteinSuperpositionInput | null;
  superpositionAccepted: ProteinSuperpositionExperiment | null;
  origin: ProteinEvidenceOrigin | null;
  verified: boolean;
  busy: boolean;
  phase: string;
  error: string | null;
}
const emptyEvidence = { reference: null, accepted: null, alignment: null, alignmentAccepted: null,
  coordinates: null, coordinateAccepted: null, superposition: null, superpositionAccepted: null, origin: null, verified: false };
const cancelled = () => new DOMException('Protein evidence operation cancelled.', 'AbortError');
const same = (a: unknown, b: unknown) => JSON.stringify(analysisJson(a)) === JSON.stringify(analysisJson(b));
function abortable<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(cancelled());
    signal.addEventListener('abort', abort, { once: true });
    pending.then(value => { signal.removeEventListener('abort', abort); resolve(value); },
      cause => { signal.removeEventListener('abort', abort); reject(cause); });
    if (signal.aborted) abort();
  });
}

/** A view scope owns reads, worker lifetime, accepted results and their export identity. */
export class ProteinEvidenceSession {
  private active = false;
  private scope: object | null = null;
  private operation: AbortController | null = null;
  private readonly listeners = new Set<() => void>();
  private snapshot: ProteinEvidenceSnapshot = { scope: null, ...emptyEvidence, busy: false, phase: '', error: null };
  constructor(private readonly factory: () => ProteinEvidenceWorker) {}
  getSnapshot = (): ProteinEvidenceSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(update: Partial<ProteinEvidenceSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...update };
    for (const listener of this.listeners) listener();
  }
  activate = (): void => { this.active = true; };
  deactivate = (): void => { this.active = false; this.cancel(); };
  setScope = (scope: object): void => {
    if (scope === this.scope) return;
    this.scope = scope; this.cancel();
    this.publish({ scope, ...emptyEvidence, error: null, phase: '' });
  };
  cancel = (): void => {
    const old = this.operation; this.operation = null; old?.abort();
    this.publish({ busy: false, phase: old ? 'Cancelled. No partial evidence was accepted.' : '' });
  };
  run = async (scope: object, input: ProteinEvidenceRequest | ((signal: AbortSignal) => Promise<ProteinEvidenceRequest>),
    origin: ProteinEvidenceOrigin): Promise<boolean> => {
    if (!this.active || this.scope !== scope) return false;
    this.cancel();
    const owner = new AbortController(); this.operation = owner;
    const current = () => this.active && this.scope === scope && this.operation === owner && !owner.signal.aborted;
    try {
      const captured = typeof input === 'function' ? input : structuredClone(input);
      const capturedOrigin = structuredClone(origin);
      // Reopening is atomic: keep the preceding source, settings and result until
      // a complete replacement passes validation. A changed view scope still clears it.
      this.publish({ busy: true, error: null, phase: 'Reading exact protein inputs' });
      if (!current()) return false;
      const request = await abortable(typeof captured === 'function'
        ? captured(owner.signal).then(value => structuredClone(value)) : Promise.resolve(captured), owner.signal);
      if (!current()) return false;
      // Bind replies to submitted inputs/settings; the worker performs every numerical calculation.
      let expectedReference: unknown = null;
      let expectedAlignment: ProteinAlignmentInput | null = null;
      let expectedCoordinates: ProteinCoordinateInput | null = null;
      let expectedSuperposition: ProteinSuperpositionInput | null = null;
      if (request.kind === 'analyze') expectedReference = request.reference;
      else if (request.kind === 'inspect') {
        checkContent(request.content, PROTEIN_STRUCTURE_LIMITS.referenceBytes);
        expectedReference = JSON.parse(request.content.replace(/^\uFEFF/, ''));
      } else if (request.kind === 'analyze-alignment') expectedAlignment = request.input;
      else if (request.kind === 'inspect-alignment') {
        checkContent(request.content, PROTEIN_ALIGNMENT_LIMITS.bytes);
        expectedAlignment = parseProteinAlignmentFasta(request.content, request.name, request.source);
      } else if (request.kind === 'inspect-coordinates' || request.kind === 'analyze-coordinates') {
        expectedCoordinates = validateProteinCoordinateInput(request.input);
      } else if (request.kind === 'inspect-superposition' || request.kind === 'analyze-superposition') {
        expectedSuperposition = validateProteinSuperpositionInput(request.input);
      } else checkContent(request.content, PROTEIN_EXPERIMENT_FILE_LIMIT);
      if ((request.kind.endsWith('-alignment') || request.kind.endsWith('-coordinates') || request.kind.endsWith('-superposition')) && capturedOrigin.kind === 'current-cds') throw new Error('A standalone protein input cannot assert a verified genomic CDS.');
      const expectedOptions = request.kind === 'analyze' ? resolveProteinStructureOptions(request.reference, request.options) : null;
      const expectedAlignmentOptions = request.kind === 'analyze-alignment' ? resolveProteinAlignmentOptions(request.input, request.options) : null;
      const expectedCoordinateOptions = request.kind === 'analyze-coordinates' ? resolveProteinCoordinateOptions(request.input, request.options) : null;
      const expectedSuperpositionOptions = request.kind === 'analyze-superposition' ? resolveProteinSuperpositionOptions(request.input, request.options) : null;
      const saved: AnalysisRecord | null = request.kind === 'replay' || request.kind === 'replay-alignment' || request.kind === 'replay-coordinates' || request.kind === 'replay-superposition'
        ? await abortable(parseAnalysisRecord(request.content.replace(/^\uFEFF/, '')), owner.signal) : null;
      if (!current()) return false;
      const response = await new Promise<ProteinEvidenceResult>((resolve, reject) => {
        const worker = this.factory(); let done = false, validating = false;
        const finish = (value?: ProteinEvidenceResult, error?: Error) => {
          if (done) return; done = true;
          owner.signal.removeEventListener('abort', abort);
          worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null;
          try { worker.terminate(); } catch { /* Ownership still ends if termination fails. */ }
          if (error) reject(error); else resolve(value!);
        };
        const abort = () => finish(undefined, cancelled());
        owner.signal.addEventListener('abort', abort, { once: true });
        worker.onmessage = event => {
          if (done || validating || !current()) return;
          const message = event.data;
          try {
            if (message?.kind === 'progress' && typeof message.phase === 'string') { this.publish({ phase: message.phase }); return; }
            if (message?.kind === 'error' && typeof message.message === 'string') { finish(undefined, new Error(message.message)); return; }
            if (message?.kind === 'reference' && request.kind === 'inspect' && same(message.reference, expectedReference)) { finish(message); return; }
            if (message?.kind === 'alignment' && request.kind === 'inspect-alignment' && same(message.input, expectedAlignment)) { finish(message); return; }
            if (message?.kind === 'coordinates' && request.kind === 'inspect-coordinates' && same(message.input, expectedCoordinates)) { finish(message); return; }
            if (message?.kind === 'superposition' && request.kind === 'inspect-superposition' && same(message.input, expectedSuperposition)) { finish(message); return; }
            if (message?.kind === 'superposition-experiment') {
              if ((request.kind !== 'analyze-superposition' && request.kind !== 'replay-superposition') ||
                  message.verified !== (request.kind === 'replay-superposition') || message.experiment?.record?.method?.id !== PROTEIN_SUPERPOSITION_METHOD.id) {
                finish(undefined, new Error('Unexpected protein superposition worker response.')); return;
              }
              validating = true;
              void parseAnalysisRecord(JSON.stringify(message.experiment.record), { methodId: PROTEIN_SUPERPOSITION_METHOD.id, methodVersion: PROTEIN_SUPERPOSITION_METHOD.version })
                .then(record => {
                  if (done || !current()) return;
                  const experiment = message.experiment, { input, result } = experiment;
                  validateProteinSuperpositionInput(input);
                  const demo = [input.reference.source, input.mobile.source, input.alignment.input.source].some(source => source.kind === 'demo');
                  const fitValue = { transform: result.transform, fitRmsdAngstrom: result.fitRmsdAngstrom,
                    matchedRmsdAngstrom: result.matchedRmsdAngstrom, maximumDisplacementAngstrom: result.maximumDisplacementAngstrom, diagnostics: result.diagnostics };
                  const fitMatches = result.status === 'available'
                    ? result.transform !== null && record.fields.fit?.kind === (demo ? 'demo' : 'fitted-estimate') && same(record.fields.fit.value, fitValue)
                    : result.status === 'unavailable' && result.transform === null && record.fields.fit?.kind === 'unavailable'
                      && same(record.fields.fit.missingInputs, result.unavailableReasons);
                  if (!same(record.method, PROTEIN_SUPERPOSITION_METHOD) || record.seed !== null || record.inputs.length !== 1 || record.inputs[0].id !== 'comparison' ||
                      record.inputs[0].accession !== null || record.inputs[0].source !== (demo ? 'demo' : 'local') ||
                      !same(record.inputs[0].data, input) || !same(record.parameters, experiment.options) ||
                      !same(resolveProteinSuperpositionOptions(input, experiment.options), experiment.options) ||
                      record.fields.comparison?.kind !== (demo ? 'demo' : 'sequence-score') || !same(record.fields.comparison.value, result) || !fitMatches ||
                      !same(result.reference.protein, input.reference.protein) || !same(result.mobile.protein, input.mobile.protein) ||
                      result.alignment.referenceProteinId !== input.alignment.referenceProteinId || result.alignment.mobileProteinId !== input.alignment.mobileProteinId ||
                      (expectedSuperposition !== null && (!same(expectedSuperposition, input) || !same(expectedSuperpositionOptions, experiment.options))) ||
                      (saved !== null && !same(saved, record))) throw new Error('Protein superposition reply differs from its submitted sources, fit selection or saved identity.');
                  finish(message);
                }).catch(cause => finish(undefined, cause instanceof Error ? cause : new Error(String(cause))));
              return;
            }
            if (message?.kind === 'coordinate-experiment') {
              if ((request.kind !== 'analyze-coordinates' && request.kind !== 'replay-coordinates') ||
                  message.verified !== (request.kind === 'replay-coordinates') || message.experiment?.record?.method?.id !== PROTEIN_COORDINATE_METHOD.id) {
                finish(undefined, new Error('Unexpected local mmCIF worker response.')); return;
              }
              validating = true;
              void parseAnalysisRecord(JSON.stringify(message.experiment.record), { methodId: PROTEIN_COORDINATE_METHOD.id })
                .then(record => {
                  if (done || !current()) return;
                  const experiment = message.experiment, { input, result } = experiment;
                  validateProteinCoordinateInput(input);
                  const demo = input.source.kind === 'demo' || input.alignment?.input.source.kind === 'demo';
                  const alignmentMatches = input.alignment
                    ? result.alignment?.proteinId === input.alignment.proteinId && result.alignment.rows === input.alignment.input.rows.length
                      && result.alignment.columns === input.alignment.input.rows[0].alignedSequence.length
                      && record.fields.alignment?.kind === (demo ? 'demo' : 'sequence-score')
                      && same(record.fields.alignment.value, result.alignment)
                    : result.alignment === undefined && record.fields.alignment?.kind === 'unavailable';
                  const partnersMatch = input.partners
                    ? Array.isArray(result.partners) && result.partners.length === input.partners.length &&
                      result.partners.every((partner, index) => {
                        const expected = input.partners![index];
                        return partner.protein.id === expected.protein.id && partner.protein.description === expected.protein.description &&
                          partner.protein.length === expected.protein.sequence.length &&
                          partner.structure.labelAsymId === expected.labelAsymId && partner.structure.proteinStart === expected.proteinStart &&
                          partner.structure.model === input.structure.model && partner.structure.dataBlock === result.structure.dataBlock &&
                          partner.structure.alternateLocation === expected.alternateLocation &&
                          partner.compared === (experiment.options.contactScope === 'assembly');
                      })
                    : result.partners === undefined;
                  const surfaceMatches = experiment.options.surface
                    ? result.surface !== undefined &&
                      result.surface.probeRadiusAngstrom === experiment.options.surface.probeRadiusAngstrom &&
                      result.surface.pointsPerAtom === experiment.options.surface.pointsPerAtom &&
                      result.surface.scope === experiment.options.contactScope
                    : result.surface === undefined;
                  const genomicMatches = input.genomicCds
                    ? result.genomicCds?.contentId === input.genomicCds.contentId && result.genomicCds.geneId === input.genomicCds.geneId
                      && result.residues.every(row => row.genomic?.codon.length === 3 && row.genomic.segments.reduce((length, segment) => length + segment.end - segment.start, 0) === 3)
                    : result.genomicCds === undefined && result.residues.every(row => row.genomic === undefined);
                  if (!same(record.method, proteinCoordinateMethod(input, experiment.options)) || record.seed !== null || record.inputs.length !== 1 ||
                      record.inputs[0].id !== 'coordinates' || record.inputs[0].accession !== null || record.inputs[0].source !== input.source.kind ||
                      result.protein.id !== input.protein.id || result.protein.length !== input.protein.sequence.length ||
                      result.structure.labelAsymId !== input.structure.labelAsymId || result.structure.proteinStart !== input.structure.proteinStart ||
                      result.structure.model !== input.structure.model || result.structure.alternateLocation !== input.structure.alternateLocation ||
                      !same(record.inputs[0].data, input) || !same(record.parameters, experiment.options) ||
                      record.fields.geometry?.kind !== (demo ? 'demo' : 'sequence-score') ||
                      !same(record.fields.geometry.value, result) || !alignmentMatches || !partnersMatch || !surfaceMatches || !genomicMatches ||
                      (expectedCoordinates !== null && (!same(expectedCoordinates, input) || !same(expectedCoordinateOptions, experiment.options))) ||
                      (saved !== null && !same(saved, record))) {
                    throw new Error('Local mmCIF reply differs from its submitted source, mapping, settings or saved identity.');
                  }
                  finish(message);
                }).catch(cause => finish(undefined, cause instanceof Error ? cause : new Error(String(cause))));
              return;
            }
            if (message?.kind === 'alignment-experiment') {
              if ((request.kind !== 'analyze-alignment' && request.kind !== 'replay-alignment') || message.verified !== (request.kind === 'replay-alignment') ||
                message.experiment?.record?.method?.id !== PROTEIN_ALIGNMENT_METHOD.id) {
                finish(undefined, new Error('Unexpected protein alignment worker response.')); return;
              }
              validating = true;
              void parseAnalysisRecord(JSON.stringify(message.experiment.record), { methodId: PROTEIN_ALIGNMENT_METHOD.id, methodVersion: PROTEIN_ALIGNMENT_METHOD.version })
                .then(record => {
                  if (done || !current()) return;
                  const experiment = message.experiment;
                  const selectedProtein = experiment.input.rows.find(row => row.id === experiment.options.proteinId);
                  if (!same(record.method, PROTEIN_ALIGNMENT_METHOD) || record.seed !== null || record.inputs.length !== 1 || record.inputs[0].id !== 'alignment' ||
                    record.inputs[0].accession !== null || record.inputs[0].source !== experiment.input.source.kind || !selectedProtein ||
                    experiment.result.protein.id !== selectedProtein.id || experiment.result.protein.sequence !== selectedProtein.alignedSequence.replace(/-/g, '') ||
                    !same(record.inputs[0].data, experiment.input) || !same(record.parameters, experiment.options) ||
                    !same(record.fields.diversity?.value, experiment.result) || record.fields.geometry?.kind !== 'unavailable' ||
                    (expectedAlignment !== null && (!same(expectedAlignment, experiment.input) || !same(expectedAlignmentOptions, experiment.options))) ||
                    (saved !== null && saved.resultId !== record.resultId)) {
                    throw new Error('Protein alignment reply differs from its submitted source, target or saved identity.');
                  }
                  finish(message);
                }).catch(cause => finish(undefined, cause instanceof Error ? cause : new Error(String(cause))));
              return;
            }
            if (message?.kind !== 'experiment' || (request.kind !== 'analyze' && request.kind !== 'replay') || message.verified !== (request.kind === 'replay')
              || message.experiment?.record?.method?.id !== PROTEIN_STRUCTURE_METHOD.id) {
              finish(undefined, new Error('Unexpected protein evidence worker response.')); return;
            }
            validating = true;
            void parseAnalysisRecord(JSON.stringify(message.experiment.record), { methodId: PROTEIN_STRUCTURE_METHOD.id, methodVersion: PROTEIN_STRUCTURE_METHOD.version })
              .then(record => {
                if (done || !current()) return;
                const experiment = message.experiment;
                const selectedProtein = experiment.reference.proteins.find(protein => protein.id === experiment.options.proteinId);
                if (!same(record.method, PROTEIN_STRUCTURE_METHOD) || record.seed !== null || record.inputs.length !== 1 || record.inputs[0].id !== 'reference'
                  || record.inputs[0].source !== 'external' || !selectedProtein || record.inputs[0].accession !== selectedProtein.accession
                  || !same(record.inputs[0].data, experiment.reference) || !same(record.parameters, experiment.options)
                  || !same(record.fields.structure?.value, experiment.result)
                  || (expectedReference !== null && (!same(expectedReference, experiment.reference) || !same(expectedOptions, experiment.options)))
                  || (saved !== null && saved.resultId !== record.resultId)) {
                  throw new Error('Protein evidence reply differs from its submitted source, settings or saved identity.');
                }
                finish(message);
              }).catch(cause => finish(undefined, cause instanceof Error ? cause : new Error(String(cause))));
          } catch (cause) { finish(undefined, cause instanceof Error ? cause : new Error(String(cause))); }
        };
        worker.onerror = () => finish(undefined, new Error('Protein evidence worker failed. Retry the local computation.'));
        worker.onmessageerror = () => finish(undefined, new Error('Protein evidence worker response could not be decoded.'));
        try { if (owner.signal.aborted) abort(); else worker.postMessage(request); }
        catch (cause) { finish(undefined, cause instanceof Error ? cause : new Error(String(cause))); }
      });
      if (!current()) return false;
      if (response.kind === 'reference') this.publish({ ...emptyEvidence, reference: response.reference, origin: capturedOrigin,
        phase: 'Reference loaded. Choose a protein and mapped chain, then analyze.' });
      else if (response.kind === 'alignment') this.publish({ ...emptyEvidence, alignment: response.input, origin: capturedOrigin,
        phase: 'Alignment loaded. Choose a target protein record, then analyze.' });
      else if (response.kind === 'coordinates') this.publish({ ...emptyEvidence, coordinates: response.input, origin: capturedOrigin,
        phase: 'Local mmCIF mapping validated. Inspect the chain, model and polymer offset, then analyze.' });
      else if (response.kind === 'superposition') this.publish({ ...emptyEvidence, superposition: response.input, origin: capturedOrigin,
        phase: 'Both structure mappings and explicit alignment rows are validated. Choose fit columns, then compare.' });
      else if (response.kind === 'superposition-experiment') this.publish({ ...emptyEvidence, superposition: response.experiment.input,
        superpositionAccepted: response.experiment, origin: capturedOrigin, verified: response.verified,
        phase: response.verified ? 'Replay verified: the complete structure comparison agrees with fresh source calculations.'
          : response.experiment.result.status === 'available' ? 'Rigid fit complete. Fit-anchor and all-matched RMSDs use the same proper transform.'
            : 'Correspondence retained; the rigid fit is unavailable. Review the reported missing or degenerate anchors.' });
      else if (response.kind === 'coordinate-experiment') this.publish({ ...emptyEvidence, coordinates: response.experiment.input, coordinateAccepted: response.experiment,
        origin: capturedOrigin, verified: response.verified,
        phase: response.verified ? 'Replay verified: fresh local mmCIF geometry and any attached alignment agree with the complete saved result.'
          : response.experiment.input.alignment ? 'Local geometry and observed alignment diversity complete. Both inputs are retained.'
            : 'Local mmCIF geometry complete. Missing coordinates remain unavailable.' });
      else if (response.kind === 'alignment-experiment') this.publish({ ...emptyEvidence, alignment: response.experiment.input, alignmentAccepted: response.experiment,
        origin: capturedOrigin, verified: response.verified,
        phase: response.verified ? 'Replay verified: fresh diversity and the saved complete result identity agree.' : 'Alignment analysis complete. Inspect observed counts and missing coverage.' });
      else this.publish({ ...emptyEvidence, reference: response.experiment.reference, accepted: response.experiment, origin: capturedOrigin, verified: response.verified,
        phase: response.verified ? 'Replay verified: fresh calculations and the saved complete result identity agree.' : 'Analysis complete. Inspect the observed coverage and missing residues.' });
      return true;
    } catch (cause) {
      if (current()) this.publish({ error: cause instanceof Error ? cause.message : String(cause), phase: '' });
      return false;
    } finally { if (current()) { this.operation = null; this.publish({ busy: false }); } }
  };
}
