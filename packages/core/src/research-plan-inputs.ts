/** Extend an unexecuted plan with explicitly supplied sources. Existing commands
 * keep their exact content IDs; recordings and expected results are never edited.
 */
import { analysisJson } from './analysis-result';
import { commandValuesEqual, parseCommandPlan, serializeCommandPlan, type CommandPlan } from './command-session';
import { GENOME_IMPORT_LIMITS, importLocalGenomes, type GenomeInput, type GenomeImportResult, type LocalGenome, type LocalGenomeView } from './genome-import';

interface Bundle { format: 'phage-explorer-local-genomes'; version: 1; inputs: GenomeInput[]; view?: LocalGenomeView }
export interface ResearchPlanInputExtension {
  plan: CommandPlan;
  added: number;
  duplicates: number;
}
export interface ResearchPlanInputExtensionOptions {
  allowAccessionCollisions?: boolean;
  signal?: AbortSignal;
  /** Native hosts use their existing owned import worker. Browser callers run
   * this helper inside the research worker. No parser receives paths or URLs.
   */
  parseBundle?: (content: string, signal: AbortSignal) => Promise<GenomeImportResult>;
}
export interface ResearchPlanSourceBinding { fromContentId: string; toContentId: string }
export interface ResearchPlanSourceRebinding {
  plan: CommandPlan;
  bindings: ResearchPlanSourceBinding[];
  /** Zero-based positions in the plan, in execution order. */
  changedStepIndices: number[];
}
export type ResearchPlanSourceRebindingOptions = Pick<ResearchPlanInputExtensionOptions, 'signal' | 'parseBundle'>;
/** Hosts adapt their canonical actions explicitly. Calling replace for every
 * actual source reference also checks missing sources and cohort collapse.
 * Reference JSON and arbitrary strings must never be searched or replaced.
 */
export type ResearchPlanCommandRebinder = (command: CommandPlan['commands'][number],
  replace: (contentId: string) => string, genomes: readonly LocalGenome[], signal: AbortSignal)
  => CommandPlan['commands'][number] | Promise<CommandPlan['commands'][number]>;
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
function check(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('Plan input extension cancelled.', 'AbortError');
}
function bundle(content: string): Bundle {
  if (typeof content !== 'string' || content.length > GENOME_IMPORT_LIMITS.bytes
    || new TextEncoder().encode(content).length > GENOME_IMPORT_LIMITS.bytes) throw new Error('Captured genome bundle exceeds the 10 MiB limit.');
  const value: unknown = JSON.parse(content.replace(/^\uFEFF/, ''));
  if (!object(value) || value.format !== 'phage-explorer-local-genomes' || value.version !== 1
    || Object.keys(value).some(key => !['format', 'version', 'inputs', 'view'].includes(key))
    || !Array.isArray(value.inputs) || !value.inputs.length || value.inputs.length > GENOME_IMPORT_LIMITS.records
    || value.inputs.some(input => !object(input) || Object.keys(input).sort().join('|') !== 'name|text'
      || typeof input.name !== 'string' || input.name.length > 2000 || typeof input.text !== 'string')
    || value.view !== undefined && (!object(value.view)
      || Object.keys(value.view).sort().join('|') !== 'contentId|readingFrame|scrollPosition|viewMode')) {
    throw new Error('Expected a supported version 1 local genome bundle containing complete original inputs.');
  }
  return value as unknown as Bundle;
}
function wait<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(new DOMException('Plan input extension cancelled.', 'AbortError'));
    signal.addEventListener('abort', cancel, { once: true });
    task.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
    if (signal.aborted) cancel();
  });
}

/** Reparse the complete merged originals, including duplicate records and
 * unsupported annotation rows, before allowing the extended plan to be saved.
 * Frontends must then apply their canonical action/source-aware plan validation.
 */
export async function extendResearchPlanInputs(content: string, incomingBundle: string,
  options: ResearchPlanInputExtensionOptions = {}): Promise<ResearchPlanInputExtension> {
  const signal = options.signal ?? new AbortController().signal;
  check(signal);
  if (options.allowAccessionCollisions !== undefined && typeof options.allowAccessionCollisions !== 'boolean') {
    throw new Error('Choose explicitly whether different genomes may keep matching accessions.');
  }
  const allowAccessionCollisions = options.allowAccessionCollisions ?? false;
  const plan = parseCommandPlan(content), context = plan.context;
  if (!object(context) || Object.keys(context).join('|') !== 'bundle' || context.bundle !== null && typeof context.bundle !== 'string') {
    throw new Error('A research plan must contain exactly its captured genome bundle or explicit null.');
  }
  const previous = context.bundle === null ? null : bundle(context.bundle), incoming = bundle(incomingBundle);
  const parse = options.parseBundle ?? ((text: string) => importLocalGenomes({ name: 'workflow-genomes.json', text }));
  const original = context.bundle === null ? { genomes: [] } : await wait(parse(context.bundle, signal), signal);
  check(signal);
  const imported = await wait(parse(incomingBundle, signal), signal);
  check(signal);
  const byId = new Map(original.genomes.map(genome => [genome.phage.localGenome!.contentId, genome]));
  const numericIds = new Map(original.genomes.map(genome => [genome.phage.id, genome.phage.localGenome!.contentId]));
  const accessionIds = new Map<string, Set<string>>();
  for (const genome of original.genomes) {
    const ids = accessionIds.get(genome.phage.accession) ?? new Set<string>();
    ids.add(genome.phage.localGenome!.contentId); accessionIds.set(genome.phage.accession, ids);
  }
  // Preserve even old source files that include duplicate records. Re-exporting
  // just the deduplicated genomes could silently drop their original bytes.
  const inputs = previous ? [...previous.inputs] : [];
  const sourceKey = (input: GenomeInput) => JSON.stringify([input.name, input.text]);
  const sources = new Set(inputs.map(sourceKey)), incomingSources = new Set(incoming.inputs.map(sourceKey));
  let added = 0, duplicates = 0;
  for (const genome of imported.genomes) {
    check(signal);
    const id = genome.phage.localGenome?.contentId;
    if (!id || !incomingSources.has(sourceKey(genome.original))) throw new Error('Parsed genome does not belong to the supplied original source bundle.');
    if (byId.has(id)) { duplicates++; continue; }
    if (numericIds.has(genome.phage.id) && numericIds.get(genome.phage.id) !== id) throw new Error('Genome identifier collision; the plan inputs were not changed.');
    const matches = accessionIds.get(genome.phage.accession);
    if (matches?.size && !allowAccessionCollisions) {
      throw new Error(`Accession ${genome.phage.accession} already belongs to a different captured genome. Explicitly allow keeping distinct records with matching accessions; old inputs are never replaced.`);
    }
    byId.set(id, genome); numericIds.set(genome.phage.id, id);
    const ids = matches ?? new Set<string>(); ids.add(id); accessionIds.set(genome.phage.accession, ids);
    if (!sources.has(sourceKey(genome.original))) { inputs.push(genome.original); sources.add(sourceKey(genome.original)); }
    added++;
  }
  if (!added) return { plan, added, duplicates };
  const merged: Bundle = { format: 'phage-explorer-local-genomes', version: 1, inputs, ...(previous?.view ? { view: previous.view } : {}) };
  const mergedText = JSON.stringify(merged, null, 2);
  // These checks include the outer command envelope as well as original sources.
  bundle(mergedText);
  const updated = parseCommandPlan(serializeCommandPlan({ ...plan, context: { bundle: mergedText } }));
  const reparsed = await wait(parse(mergedText, signal), signal);
  check(signal);
  if (reparsed.genomes.length !== byId.size) throw new Error('Combined genome sources changed the captured cohort.');
  for (const genome of reparsed.genomes) {
    const expected = byId.get(genome.phage.localGenome!.contentId);
    if (!expected || !commandValuesEqual(analysisJson(genome), analysisJson(expected))) {
      throw new Error('Combined genome sources changed an original sequence, annotation or source identity.');
    }
  }
  return { plan: updated, added, duplicates };
}

/** Build a separately named, unexecuted recipe using sources already captured
 * in this plan. The original bundle remains byte-exact, including its otherwise
 * unused originals. Bindings apply simultaneously, so swaps never chain.
 * Canonical action/parameter validation belongs to the host before and after
 * this operation; source-aware command validation belongs to its rebinder.
 */
export async function rebindResearchPlanInputs(content: string, name: string,
  bindings: readonly ResearchPlanSourceBinding[], rebind: ResearchPlanCommandRebinder,
  options: ResearchPlanSourceRebindingOptions = {}): Promise<ResearchPlanSourceRebinding> {
  const signal = options.signal ?? new AbortController().signal;
  check(signal);
  const original = parseCommandPlan(content);
  const renamed = parseCommandPlan(serializeCommandPlan({ ...original, name }));
  if (renamed.name.trim() === original.name.trim()) throw new Error('Choose a different name for the new, unexecuted recipe.');
  if (!Array.isArray(bindings) || !bindings.length || bindings.length > GENOME_IMPORT_LIMITS.records) {
    throw new Error('Supply 1–100 explicit source bindings.');
  }
  const mapping = new Map<string, string>(), targets = new Set<string>();
  for (const binding of bindings) {
    if (!object(binding) || Object.keys(binding).sort().join('|') !== 'fromContentId|toContentId'
      || typeof binding.fromContentId !== 'string' || !/^[a-f0-9]{64}$/.test(binding.fromContentId)
      || typeof binding.toContentId !== 'string' || !/^[a-f0-9]{64}$/.test(binding.toContentId)) {
      throw new Error('Each binding requires exactly fromContentId and toContentId as complete genome content IDs.');
    }
    if (binding.fromContentId === binding.toContentId) throw new Error('A source binding must select a different captured genome.');
    if (mapping.has(binding.fromContentId) || targets.has(binding.toContentId)) {
      throw new Error('Source bindings must be one-to-one, with no repeated source or target.');
    }
    mapping.set(binding.fromContentId, binding.toContentId); targets.add(binding.toContentId);
  }
  const context = original.context;
  if (!object(context) || Object.keys(context).join('|') !== 'bundle' || typeof context.bundle !== 'string') {
    throw new Error('Source reuse requires a plan with its complete captured genome bundle.');
  }
  bundle(context.bundle);
  const parse = options.parseBundle ?? ((text: string) => importLocalGenomes({ name: 'workflow-genomes.json', text }));
  const parsed = await wait(parse(context.bundle, signal), signal);
  check(signal);
  const genomes = structuredClone(parsed.genomes), available = new Set(genomes.map(genome => genome.phage.localGenome!.contentId));
  for (const [from, to] of mapping) {
    if (!available.has(from)) throw new Error('A source binding refers to an original genome absent from this plan.');
    if (!available.has(to)) throw new Error('A replacement genome is absent from this plan. Add its complete original input before reusing the recipe.');
  }
  const used = new Set<string>(), changedStepIndices: number[] = [];
  const replace = (id: string): string => {
    if (!available.has(id)) throw new Error('A command refers to a genome absent from the captured input bundle.');
    used.add(id); return mapping.get(id) ?? id;
  };
  const commands: CommandPlan['commands'] = [];
  for (const [index, command] of original.commands.entries()) {
    check(signal);
    try {
      const next = await wait(Promise.resolve(rebind(structuredClone(command), replace, genomes, signal)), signal);
      check(signal);
      if (next.actionId !== command.actionId) throw new Error('Source reuse cannot change an analysis action.');
      if (!commandValuesEqual(next, command)) changedStepIndices.push(index);
      commands.push(next);
    } catch (cause) {
      check(signal);
      throw new Error(`Step ${index + 1} (${command.actionId}): ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
  for (const from of mapping.keys()) {
    if (!used.has(from)) throw new Error('A requested source binding is unused by this recipe. Choose a genome referenced by a command.');
  }
  const finalSources = new Set<string>();
  for (const source of used) {
    const target = mapping.get(source) ?? source;
    if (finalSources.has(target)) throw new Error('This binding would collapse distinct recipe sources onto one genome. Map the complete cohort one-to-one.');
    finalSources.add(target);
  }
  if (!changedStepIndices.length) throw new Error('The requested bindings do not change any recipe command.');
  const plan = parseCommandPlan(serializeCommandPlan({ ...renamed, commands }));
  check(signal);
  return { plan, bindings: [...mapping].sort(([a], [b]) => a.localeCompare(b))
    .map(([fromContentId, toContentId]) => ({ fromContentId, toContentId })), changedStepIndices };
}
