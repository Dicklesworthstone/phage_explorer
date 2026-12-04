/** Private sequence-graph workspace. Only accepted results replace the visible experiment. */
import { buildAlignmentPangenome, createAlignmentPangenomeRecord, parsePangenomeInput, replayAlignmentPangenome,
  mapPangenomeNodeToOriginal, resolveAlignmentGraphOptions, validatePangenomeInput, type AlignmentGraphOptions, type AlignmentPangenome,
  createAnnotatedAlignmentPangenome, type PangenomeCdsSelection, type PangenomeInput } from '../../../core/src/analysis/alignment-pangenome';
import type { AnalysisRecord } from '../../../core/src/analysis-result';
import type { CdsConsequenceExperiment } from '../../../core/src/analysis/cds-consequences';
import type { GenomeInput, LocalGenome, LocalGenomeView } from '../../../core/src/genome-import';
import { createPangenomeInversionExperiment, replayPangenomeInversionExperiment,
  type PangenomeInversionExperiment, type PangenomeInversionOptions } from '../../../core/src/analysis/pangenome-inversions';

export type PangenomeRequest =
  | { kind: 'import'; content: string; filename: string }
  | { kind: 'local-genomes'; input: PangenomeInput }
  | { kind: 'analyze'; input: PangenomeInput; options: AlignmentGraphOptions }
  | { kind: 'annotate'; input: PangenomeInput; options: AlignmentGraphOptions; annotation: GenomeInput; selection?: PangenomeCdsSelection }
  | { kind: 'inversions'; parentContent: string; options?: Partial<PangenomeInversionOptions> }
  | { kind: 'demo' };
export interface PangenomeAccepted {
  input: PangenomeInput; options: AlignmentGraphOptions;
  graph: AlignmentPangenome | null; record: AnalysisRecord | null; verified: boolean;
  /** Original parent experiment text when imported; never a parsing-only or child JSON view. */
  recordContent?: string;
  cds?: CdsConsequenceExperiment;
  inversions?: PangenomeInversionExperiment;
}
export type PangenomeMessage = { kind: 'progress'; phase: string } | { kind: 'result'; result: PangenomeAccepted } | { kind: 'error'; message: string };
export interface PangenomeSnapshot { accepted: PangenomeAccepted | null; busy: boolean; phase: string; error: string | null; notice: string | null }
export type PangenomeWorker = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror' | 'onmessageerror'>;

/** Preserve UTF-8 source bytes, including BOM, for derived experiment lineage. */
export async function pangenomeRequestFromFile(file: Pick<File, 'name' | 'size' | 'arrayBuffer'>): Promise<Extract<PangenomeRequest, { kind: 'import' }>> {
  if (file.size > 10 * 1024 * 1024) throw new Error('Pangenome file exceeds 10 MiB.');
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength > 10 * 1024 * 1024) throw new Error('Pangenome file exceeds 10 MiB.');
  return { kind: 'import', content: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), filename: file.name };
}

/** Snapshot chosen private sequences without catalog lookups or accession-based merging.
 * Validation of full sequence payloads remains off-thread in executePangenomeRequest.
 */
export function pangenomeRequestFromLocalGenomes(genomes: readonly {
  sequence: string; phage: { name: string; accession: string; localGenome?: { contentId: string } };
}[], contentIds: readonly string[]): Extract<PangenomeRequest, { kind: 'local-genomes' }> {
  if (contentIds.length < 2 || contentIds.length > 24 || new Set(contentIds).size !== contentIds.length) {
    throw new Error('Choose 2–24 distinct imported genomes.');
  }
  const sequences = contentIds.map(contentId => {
    if (!/^[a-f0-9]{64}$/.test(contentId)) throw new Error('Invalid local genome content identity.');
    const matches = genomes.filter(g => g.phage.localGenome?.contentId === contentId);
    if (matches.length !== 1) throw new Error('A selected local genome is missing or duplicated. Choose the current inputs again.');
    const genome = matches[0];
    return { id: `local-${contentId}`, description: `${genome.phage.name} (${genome.phage.accession})`, sequence: genome.sequence };
  });
  return { kind: 'local-genomes', input: { format: 'phage-explorer-pangenome', version: 1,
    name: 'Imported genome comparison', source: 'local', sequences } };
}

/** Follow the surviving allele's alignment columns after the caller's minimal
 * suffix/prefix trimming. Reference-coordinate overlap alone is insufficient:
 * trimming can move an insertion away from its original boundary or remove an
 * insertion that precedes a substitution. Deletions select the reference path.
 */
export function pangenomeVariantNode(graph: AlignmentPangenome, variantId: string): { nodeId: string; pathId: string } | null {
  const variant = graph.variants.find(value => value.id === variantId);
  const reference = graph.paths.find(path => path.sequenceId === graph.options.referenceId);
  const ref = graph.alignment.find(row => row.id === graph.options.referenceId)?.sequence;
  if (!variant || !reference || !ref) return null;
  const known = (base: string) => base === '-' || base === 'A' || base === 'C' || base === 'G' || base === 'T';
  const bounds = (sequence: string): [number, number] => {
    let first = 0, last = sequence.length - 1;
    while (sequence[first] === '-') first++;
    while (sequence[last] === '-') last--;
    return [first, last];
  };
  const [refFirst, refLast] = bounds(ref);
  for (const supportingPathId of variant.pathIds) {
    const path = graph.paths.find(value => value.id === supportingPathId);
    const query = graph.alignment.find(row => row.id === path?.sequenceId)?.sequence;
    if (!path || !query || query.length !== ref.length) continue;
    const [queryFirst, queryLast] = bounds(query);
    let referenceOffset = 0, runPosition = -1, referenceBases = '', alternateBases = '';
    let referenceColumns: number[] = [], alternateColumns: number[] = [];
    const finish = (): { nodeId: string; pathId: string } | null => {
      if (runPosition < 0) return null;
      let refEnd = referenceBases.length, altEnd = alternateBases.length;
      while (refEnd && altEnd && referenceBases[refEnd - 1] === alternateBases[altEnd - 1]) { refEnd--; altEnd--; }
      let prefix = 0;
      while (prefix < refEnd && prefix < altEnd && referenceBases[prefix] === alternateBases[prefix]) prefix++;
      const matches = runPosition + prefix === variant.referenceStart
        && referenceBases.slice(prefix, refEnd) === variant.reference
        && alternateBases.slice(prefix, altEnd) === variant.alternate;
      const column = variant.alternate ? alternateColumns[prefix] : referenceColumns[prefix];
      runPosition = -1; referenceBases = ''; alternateBases = ''; referenceColumns = []; alternateColumns = [];
      if (!matches || column === undefined) return null;
      const pathId = variant.alternate ? path.id : reference.id;
      const node = graph.nodes.find(value => value.pathIds.includes(pathId)
        && value.alignmentStart <= column && column < value.alignmentEnd);
      return node ? { nodeId: node.id, pathId } : null;
    };
    for (let column = 0; column < ref.length; column++) {
      const a = ref[column], b = query[column], position = referenceOffset;
      if (a !== '-') referenceOffset++;
      if (a === '-' && b === '-') continue;
      if (!known(a) || !known(b) || a === b || graph.options.terminalGaps === 'missing'
        && (column < Math.max(refFirst, queryFirst) || column > Math.min(refLast, queryLast))) {
        const selected = finish(); if (selected) return selected;
        continue;
      }
      if (runPosition < 0) runPosition = position;
      if (a !== '-') { referenceBases += a; referenceColumns.push(column); }
      if (b !== '-') { alternateBases += b; alternateColumns.push(column); }
    }
    const selected = finish(); if (selected) return selected;
  }
  return null;
}

export type PangenomeLocus = { kind: 'variant'; variantId: string }
  | { kind: 'node'; pathId: string; nodeId: string; segmentIndex: number };
/** Resolve against exact imported originals before requesting explorer navigation.
 * A matching accession, display name or numeric catalog ID is never sufficient.
 * Node spans use the existing reversible strand/circular maps. The explorer
 * opens the original forward-coordinate DNA view; strand remains explicit in
 * the graph's span label, and a circular wrap is offered as separate spans.
 */
export function pangenomeLocalLocus(accepted: PangenomeAccepted, genomes: readonly LocalGenome[], locus: PangenomeLocus): {
  genome: LocalGenome; view: LocalGenomeView; start: number; end: number; strand: '+' | '-';
} {
  const graph = accepted.graph;
  if (!graph || !accepted.record || accepted.input.source !== 'local') throw new Error('Build a graph from imported local genomes before opening a locus.');
  let sequenceId: string, span: { start: number; end: number; strand: '+' | '-' };
  if (locus.kind === 'variant') {
    const variant = graph.variants.find(value => value.id === locus.variantId);
    if (!variant) throw new Error('The selected variant is no longer in this graph.');
    sequenceId = graph.options.referenceId;
    span = { start: variant.referenceStart, end: variant.referenceEnd, strand: '+' };
  } else {
    const path = graph.paths.find(value => value.id === locus.pathId);
    if (!path) throw new Error('The selected input path is no longer in this graph.');
    const segments = mapPangenomeNodeToOriginal(graph, path.id, locus.nodeId);
    if (!Number.isSafeInteger(locus.segmentIndex) || locus.segmentIndex < 0 || locus.segmentIndex >= segments.length) {
      throw new Error('Choose an original-coordinate span belonging to this node and path.');
    }
    sequenceId = path.sequenceId;
    span = segments[locus.segmentIndex];
  }
  const identity = /^local-([a-f0-9]{64})$/.exec(sequenceId);
  if (!identity) throw new Error('This graph input is not linked to an imported genome. Build a graph using the imported-genome selection to open its loci.');
  const contentId = identity[1], matches = genomes.filter(genome => genome.phage.localGenome?.contentId === contentId);
  if (matches.length !== 1) throw new Error('The exact original local genome is unavailable. Reimport its original file or local genome bundle first; matching accessions are not substituted.');
  const genome = matches[0], original = accepted.input.sequences.find(row => row.id === sequenceId);
  if (!original || original.sequence.replaceAll('-', '') !== genome.sequence
    || genome.sequence.length !== genome.phage.genomeLength) {
    throw new Error('The original genome bases differ from the graph input. The explorer view was preserved.');
  }
  if (!Number.isSafeInteger(span.start) || !Number.isSafeInteger(span.end) || span.start < 0
    || span.end < span.start || span.end > genome.sequence.length) throw new Error('The selected locus is outside its original genome.');
  return { genome, ...span, view: { contentId, viewMode: 'dna', readingFrame: 0,
    // An end-of-sequence insertion is an interbase boundary, not an extra base.
    scrollPosition: Math.min(span.start, genome.sequence.length - 1) } };
}

export async function executePangenomeRequest(request: PangenomeRequest, report: (phase: string) => void = () => {}): Promise<PangenomeAccepted> {
  if (request.kind === 'inversions') {
    report('Verifying the supplied alignment and scanning exact inversion-compatible blocks');
    const inversions = await createPangenomeInversionExperiment(request.parentContent, request.options);
    return { ...inversions.parent, options: inversions.parent.graph.options, recordContent: inversions.parentContent, inversions, verified: false };
  }
  if (request.kind === 'local-genomes') {
    report('Validating selected local genomes');
    const input = validatePangenomeInput(request.input);
    if (input.source !== 'local' || input.sequences.some(s => s.sequence.includes('-'))) throw new Error('Imported genomes must be local ungapped DNA.');
    return { input, options: resolveAlignmentGraphOptions(input, { alignment: 'wavefront' }), graph: null, record: null, verified: false };
  }
  if (request.kind === 'annotate') {
    report('Rebuilding the sequence graph and comparing annotated coding transcripts');
    const result = await createAnnotatedAlignmentPangenome(request.input, request.options, request.annotation, request.selection);
    return { ...result, options: result.graph.options, graph: result.graph, verified: false };
  }
  if (request.kind === 'analyze') {
    const input = validatePangenomeInput(request.input);
    report('Aligning sequences and constructing exact graph paths');
    const graph = buildAlignmentPangenome(input, request.options);
    report('Binding sequence inputs, graph and variants to the result');
    const record = await createAlignmentPangenomeRecord(input, graph);
    return { input, options: graph.options, graph, record, verified: false };
  }
  if (request.kind === 'demo') {
    const input = { ...parsePangenomeInput('>reference\nACGT--ACGT\n>insertion_deletion\nACGTGGAC-T\n>substitution\nATGT--ACGT', 'Synthetic alignment example'), source: 'demo' as const };
    return { input, options: resolveAlignmentGraphOptions(input, { referenceId: 'reference' }), graph: null, record: null, verified: false };
  }
  if (request.kind !== 'import') throw new Error('Unsupported pangenome operation.');
  if (typeof request.content !== 'string' || request.content.length > 10 * 1024 * 1024 || new TextEncoder().encode(request.content).length > 10 * 1024 * 1024) {
    throw new Error('Pangenome file exceeds 10 MiB (sequence datasets are limited to 4 MiB).');
  }
  const content = request.content.replace(/^\uFEFF/, '');
  report('Reading local sequence input');
  if (content.trimStart().startsWith('{') && JSON.parse(content).format === 'phage-explorer-analysis') {
    if (JSON.parse(content).method?.id === 'pangenome-aligned-inversions') {
      report('Recomputing the parent graph and exact inversion-compatible blocks');
      const inversions = await replayPangenomeInversionExperiment(content);
      return { ...inversions.parent, options: inversions.parent.graph.options, recordContent: inversions.parentContent, inversions, verified: true };
    }
    report('Recomputing and verifying the saved sequence graph');
    const result = await replayAlignmentPangenome(content);
    return { ...result, options: result.graph.options, recordContent: request.content, verified: true };
  }
  const input = parsePangenomeInput(content, request.filename);
  return { input, options: resolveAlignmentGraphOptions(input), graph: null, record: null, verified: false };
}

function aborted(): DOMException { return new DOMException('Pangenome work cancelled.', 'AbortError'); }
/** One owned worker job, shared by the interactive workspace and command playback.
 * Returning evidence does not install it in either UI; the caller verifies ownership first.
 */
export function runPangenomeWorker(request: PangenomeRequest, signal: AbortSignal,
  createWorker: () => PangenomeWorker, report: (phase: string) => void = () => {}): Promise<PangenomeAccepted> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(aborted()); return; }
    const submitted = structuredClone(request);
    const worker = createWorker();
    let settled = false;
    const finish = (outcome: { result: PangenomeAccepted } | { error: unknown }) => {
      if (settled) return; settled = true;
      signal.removeEventListener('abort', cancel);
      worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null;
      try { worker.terminate(); } catch { /* Cleanup must not conceal the computation outcome. */ }
      if ('error' in outcome) reject(outcome.error); else resolve(outcome.result);
    };
    const cancel = () => finish({ error: aborted() });
    signal.addEventListener('abort', cancel, { once: true });
    worker.onmessage = event => {
      if (settled) return;
      if (signal.aborted) { cancel(); return; }
      const message = event.data as PangenomeMessage | null;
      try {
        if (message?.kind === 'progress' && typeof message.phase === 'string') report(message.phase);
        else if (message?.kind === 'result' && message.result?.input?.format === 'phage-explorer-pangenome' && message.result.options) finish({ result: message.result });
        else finish({ error: new Error(message?.kind === 'error' ? message.message : 'Unexpected pangenome worker response.') });
      } catch (cause) { finish({ error: cause }); }
    };
    worker.onerror = event => { event.preventDefault(); finish({ error: new Error('Pangenome worker failed. Retry the operation.') }); };
    worker.onmessageerror = () => finish({ error: new Error('Pangenome worker response could not be read.') });
    try { if (signal.aborted) cancel(); else worker.postMessage(submitted); } catch (cause) { finish({ error: cause }); }
  });
}
function cancellable<T>(value: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(aborted());
    signal.addEventListener('abort', cancel, { once: true });
    // Always attach both handlers, including for an already-cancelled file read.
    value.then(result => { signal.removeEventListener('abort', cancel); resolve(result); }, cause => {
      signal.removeEventListener('abort', cancel); reject(cause);
    });
    if (signal.aborted) cancel();
  });
}
export class PangenomeSession {
  private active = false;
  private operation: AbortController | null = null;
  private snapshot: PangenomeSnapshot = { accepted: null, busy: false, phase: '', error: null, notice: null };
  private listeners = new Set<() => void>();
  constructor(private createWorker: () => PangenomeWorker) {}
  getSnapshot = (): PangenomeSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(change: Partial<PangenomeSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...change }; for (const listener of this.listeners) listener();
  }
  activate = (): void => { this.active = true; };
  deactivate = (): void => { this.active = false; this.cancel(); };
  cancel = (): void => {
    const previous = this.operation; this.operation = null; previous?.abort();
    this.publish({ busy: false, phase: '', ...(previous ? { notice: 'Pangenome work cancelled; the accepted dataset and result are unchanged.' } : {}) });
  };
  run = async (request: PangenomeRequest | Promise<PangenomeRequest>): Promise<void> => {
    if (!this.active) { if (request instanceof Promise) void request.catch(() => {}); return; }
    this.cancel();
    const operation = new AbortController(); this.operation = operation;
    const current = () => this.active && this.operation === operation && !operation.signal.aborted;
    this.publish({ busy: true, phase: 'Reading local input', error: null, notice: null });
    try {
      // Snapshot synchronous requests before yielding to user edits.
      const submitted = request instanceof Promise ? request.then(value => structuredClone(value)) : Promise.resolve(structuredClone(request));
      const value = await cancellable(submitted, operation.signal);
      if (!current()) return;
      const result = await runPangenomeWorker(value, operation.signal, () => this.createWorker(), phase => {
        if (current()) this.publish({ phase });
      });
      if (current()) this.publish({ accepted: result,
        notice: result.inversions ? result.verified
          ? 'Verified inversion-signature replay: the complete parent graph and exact block evidence match the saved experiment.'
          : 'Exact inversion-compatible blocks computed from the verified supplied alignment. These signatures do not establish rearrangement events.'
          : result.verified ? `Verified pangenome replay: recomputed graph, paths, variants${result.cds ? ', coding transcripts and consequences' : ''} and complete result identity match.`
          : result.cds ? 'Sequence graph and CDS consequences computed from the submitted genomes and exact-matched annotated reference.'
          : result.graph ? 'Sequence graph computed from the submitted inputs and settings.' : 'Input loaded locally. Choose the reference and alignment settings, then build the graph.' });
    } catch (cause) {
      if (current()) this.publish({ error: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      if (current()) { this.operation = null; this.publish({ busy: false, phase: '' }); }
    }
  };
}
