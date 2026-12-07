/** Extend an unexecuted plan with explicitly supplied sources. Existing commands
 * keep their exact content IDs; recordings and expected results are never edited.
 */
import { analysisJson } from './analysis-result';
import { commandValuesEqual, parseCommandPlan, serializeCommandPlan, type CommandPlan } from './command-session';
import { GENOME_IMPORT_LIMITS, importLocalGenomes, type GenomeInput, type GenomeImportResult, type LocalGenomeView } from './genome-import';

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
