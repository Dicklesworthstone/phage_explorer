/** Explicit model-gene deletion experiments using Boolean GPRs, never annotation-to-capacity guesses.
 * Semantics: COBRApy knock_out_model_genes, AND complexes / OR alternatives; inactive reactions
 * have BOTH signed bounds set to zero. No organismal essentiality or kinetic inference is made.
 * https://cobrapy.readthedocs.io/en/latest/autoapi/cobra/manipulation/delete/index.html
 */
import { analyzeHostMetabolism, parseCobraHostModel, resolveHostFluxOptions, validateHostModelInput,
  type HostModelInput, type HostFluxScenario, type HostNetwork } from './host-metabolism';
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, type AnalysisRecord } from '../analysis-result';

export const HOST_KNOCKOUT_LIMITS = { genes: 32, tokens: 4096, depth: 64, solves: 256 } as const;
export const HOST_KNOCKOUT_METHOD = { id: 'host-gene-knockout', version: '1',
  implementation: 'Strict Boolean GPR evaluation; zero signed reaction bounds; existing bounded simplex and objective-floor FVA' } as const;
type Expression = { kind: 'gene'; id: string } | { kind: 'and' | 'or'; children: Expression[] };
export interface GeneRule { expression: Expression | null; genes: string[] }
const identifier = (v: unknown): v is string => typeof v === 'string' && v.length <= 256 && /^[A-Za-z0-9_.:-]+$/.test(v) && !/^(and|or|not|xor|true|false)$/i.test(v);
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Deliberately no eval/Function: reject syntax outside identifiers, parentheses, AND and OR. */
export function parseHostGeneRule(rule: string, declared: ReadonlySet<string>): GeneRule {
  if (typeof rule !== 'string' || rule.length > 10000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(rule)) throw new Error('Invalid gene-reaction rule.');
  const tokens = rule.match(/\(|\)|[^\s()]+/g) ?? [];
  if (tokens.length > HOST_KNOCKOUT_LIMITS.tokens) throw new Error('Gene rule exceeds the token limit.');
  if (!tokens.length) return { expression: null, genes: [] };
  let cursor = 0;
  const genes = new Set<string>();
  const is = (op: string) => tokens[cursor]?.toLowerCase() === op;
  const atom = (depth: number): Expression => {
    if (depth > HOST_KNOCKOUT_LIMITS.depth) throw new Error('Gene rule exceeds the nesting limit.');
    if (is('(')) {
      cursor++; const node = disjunction(depth + 1);
      if (!is(')')) throw new Error('Unclosed gene-rule parenthesis.');
      cursor++; return node;
    }
    const id = tokens[cursor++];
    if (!identifier(id)) throw new Error('Gene rules support identifiers, parentheses, AND and OR only.');
    if (!declared.has(id)) throw new Error(`Gene rule references undeclared gene: ${id}`);
    genes.add(id); return { kind: 'gene', id };
  };
  const conjunction = (depth: number): Expression => {
    const children = [atom(depth)];
    while (is('and')) { cursor++; children.push(atom(depth)); }
    return children.length === 1 ? children[0] : { kind: 'and', children };
  };
  const disjunction = (depth: number): Expression => {
    const children = [conjunction(depth)];
    while (is('or')) { cursor++; children.push(conjunction(depth)); }
    return children.length === 1 ? children[0] : { kind: 'or', children };
  };
  const expression = disjunction(0);
  if (cursor !== tokens.length) throw new Error('Unexpected token or missing Boolean operator in gene rule.');
  return { expression, genes: [...genes].sort() };
}
export function hostGeneRuleActive(rule: GeneRule, absent: ReadonlySet<string>): boolean {
  const visit = (node: Expression): boolean => node.kind === 'gene' ? !absent.has(node.id)
    : node.kind === 'and' ? node.children.every(visit) : node.children.some(visit);
  // No association is unknown, not evidence that a reaction should be disabled.
  return rule.expression === null || visit(rule.expression);
}
export interface HostGeneOptions { genes: string[]; mode: 'joint' | 'single'; reference: string; variability: string[]; objectiveLoss: number }
export function resolveHostGeneOptions(value: unknown): HostGeneOptions {
  if (!object(value) || Object.keys(value).some(k => !['genes','mode','reference','variability','objectiveLoss'].includes(k))) throw new Error('Unsupported gene-knockout settings.');
  if (!Array.isArray(value.genes) || value.genes.length < 1 || value.genes.length > HOST_KNOCKOUT_LIMITS.genes || !value.genes.every(identifier)) throw new Error('Select 1–32 explicit model gene IDs (letters, digits, dot, underscore, colon or hyphen).');
  if (new Set(value.genes).size !== value.genes.length) throw new Error('Duplicate knockout gene IDs.');
  const mode = value.mode ?? 'joint';
  if (mode !== 'joint' && mode !== 'single') throw new Error('Knockout mode must be joint or single.');
  if (typeof value.reference !== 'string' || !value.reference.trim() || value.reference.length > 2000 || /[\u0000-\u001f\u007f-\u009f]/.test(value.reference)) throw new Error('State the knockout experiment source or explicit what-if assumption.');
  const { variability, objectiveLoss } = resolveHostFluxOptions({ variability: value.variability, objectiveLoss: value.objectiveLoss });
  const runs = mode === 'joint' ? 1 : value.genes.length;
  if ((runs + 1) * (1 + 2 * variability.length) > HOST_KNOCKOUT_LIMITS.solves) throw new Error('Knockout screen exceeds 256 LP solves; select fewer genes or flux ranges.');
  return { genes: [...value.genes].sort(), mode, reference: value.reference.trim(), variability, objectiveLoss };
}
export interface HostGeneIndex { genes: Array<{ id: string; reactionIds: string[] }>; unassociatedReactions: string[] }
function index(input: HostModelInput): { network: HostNetwork; rules: Map<string, GeneRule>; report: HostGeneIndex } {
  const network = parseCobraHostModel(input.cobra);
  const raw = input.cobra as Record<string, unknown>;
  if (!Array.isArray(raw.genes) || !raw.genes.length) throw new Error('Gene knockouts require a declared COBRA gene list; no IDs are inferred from labels.');
  const ids = raw.genes.map(g => {
    if (!object(g) || !identifier(g.id)) throw new Error('Model has a gene ID outside the supported Boolean-rule identifier syntax.');
    return g.id;
  });
  const declared = new Set(ids), rules = new Map<string, GeneRule>();
  for (const reaction of network.reactions) {
    try { rules.set(reaction.id, parseHostGeneRule(reaction.geneRule, declared)); }
    catch (cause) { throw new Error(`Reaction ${reaction.id}: ${cause instanceof Error ? cause.message : String(cause)}`); }
  }
  return { network, rules, report: {
    genes: [...ids].sort().map(id => ({ id, reactionIds: network.reactions.filter(r => rules.get(r.id)!.genes.includes(id)).map(r => r.id) })),
    unassociatedReactions: network.reactions.filter(r => !rules.get(r.id)!.expression).map(r => r.id),
  } };
}
export function inspectHostGeneRules(value: HostModelInput): HostGeneIndex { return index(validateHostModelInput(value)).report; }
export interface HostKnockoutRun {
  genes: string[];
  disabled: Array<{ reactionId: string; rule: string; genes: string[]; previousLowerBound: number; previousUpperBound: number }>;
  unassociatedGenes: string[];
  scenario: HostFluxScenario;
  objectiveDelta: number | null;
  relativeObjective: number | null;
}
export interface HostGeneResult {
  options: HostGeneOptions; index: HostGeneIndex; baseline: HostFluxScenario; runs: HostKnockoutRun[]; warnings: string[];
}
export function analyzeHostGeneKnockouts(value: HostModelInput, settings: unknown, progress: (phase: string) => void = () => {}): HostGeneResult {
  const input = validateHostModelInput(value), options = resolveHostGeneOptions(settings), { network, rules, report } = index(input);
  if (options.genes.some(id => !report.genes.some(g => g.id === id))) throw new Error('A selected gene is not declared in this exact host model.');
  // All syntax and work-budget checks happen before the first numerical solve.
  const fluxOptions = { variability: options.variability, objectiveLoss: options.objectiveLoss };
  const baseline = analyzeHostMetabolism(input, fluxOptions, progress).baseline;
  const medium = new Map(input.medium.bounds.map(b => [b.reactionId, b]));
  const groups = options.mode === 'joint' ? [options.genes] : options.genes.map(id => [id]);
  const runs = groups.map((genes, i): HostKnockoutRun => {
    progress(`Gene knockout ${i + 1}/${groups.length}`);
    const absent = new Set(genes);
    const disabled = network.reactions.filter(r => !hostGeneRuleActive(rules.get(r.id)!, absent)).map(r => ({
      reactionId: r.id, rule: r.geneRule, genes: rules.get(r.id)!.genes,
      previousLowerBound: medium.get(r.id)?.lowerBound ?? r.lowerBound,
      previousUpperBound: medium.get(r.id)?.upperBound ?? r.upperBound,
    }));
    const bounds = new Map(medium);
    for (const r of disabled) bounds.set(r.reactionId, { reactionId: r.reactionId, lowerBound: 0, upperBound: 0 });
    const scenario = disabled.length ? analyzeHostMetabolism({ ...input, medium: { ...input.medium, bounds: [...bounds.values()] } }, fluxOptions, progress).baseline : structuredClone(baseline);
    const comparable = baseline.status === 'optimal' && scenario.status === 'optimal' && baseline.objective !== null && scenario.objective !== null;
    return { genes: [...genes], disabled, unassociatedGenes: genes.filter(id => !report.genes.find(g => g.id === id)!.reactionIds.length), scenario,
      objectiveDelta: comparable ? scenario.objective! - baseline.objective! : null,
      // Ratios are not meaningful for zero or negative model baselines.
      relativeObjective: comparable && baseline.objective! > 1e-9 ? scenario.objective! / baseline.objective! : null };
  });
  return { options, index: report, baseline, runs, warnings: [
    'Conditional Boolean gene-deletion model, not measured essentiality, viability, fitness, host range or phage AMG activity.',
    'Declared genes not deleted are assumed functional. AND requires all components; OR permits alternatives. Association rules are supplied model evidence, not independently verified.',
    'An inactive rule sets both signed bounds to zero, overriding that reaction\'s medium bounds and any forced flux. Original bounds are retained in the result.',
    'Empty rules do not disable reactions. A gene with no associated reactions is reported as unassociated, not biologically dispensable.',
    'All deletions in a joint run apply simultaneously. Single mode is a set of separate deletions, not cumulative deletions or a combinatorial search.',
    'A non-optimal solver status is unavailable evidence, not a lethal knockout. Negative or zero baseline objectives have no reported objective ratio.',
    'Flux ranges describe alternative objective-constrained optima, not uncertainty intervals. Regulatory, kinetic, thermodynamic and loopless constraints are absent.',
    ...(input.source.kind === 'demo' ? ['Synthetic numerical example; no organism-specific calibration.'] : []),
  ] };
}
export function createHostGeneRecord(value: HostModelInput, result: HostGeneResult): Promise<AnalysisRecord> {
  const input = validateHostModelInput(value);
  return createAnalysisRecord({ method: HOST_KNOCKOUT_METHOD,
    inputs: [{ id: 'hostModel', accession: input.source.accession, source: input.source.kind === 'reference' ? 'external' : input.source.kind,
      description: input.source.name, data: analysisJson(input) }],
    parameters: analysisJson(resolveHostGeneOptions(result.options)) as AnalysisRecord['parameters'], seed: null,
    references: [{ id: 'host-model', version: input.source.version, description: input.source.reference },
      { id: 'boolean-gpr-deletion', version: '1', description: 'COBRA Boolean gene deletion semantics: AND complexes, OR alternatives, both inactive reaction bounds set to zero.' }],
    fields: { experiment: { label: 'Conditional gene-deletion scenarios and association coverage', kind: input.source.kind === 'demo' ? 'demo' : 'simulation',
      units: 'model-flux', value: analysisJson(result), coverage: { available: result.runs.filter(r => r.scenario.status === 'optimal').length,
        total: result.runs.length, unit: 'records' }, assumptions: ['Exact supplied host model and medium; binary gene availability; maximized model objective.'], limitations: result.warnings } } });
}
export async function replayHostGeneRecord(content: string, progress: (phase: string) => void = () => {}): Promise<{ input: HostModelInput; result: HostGeneResult; record: AnalysisRecord }> {
  const saved = await parseAnalysisRecord(content, { methodId: HOST_KNOCKOUT_METHOD.id, methodVersion: HOST_KNOCKOUT_METHOD.version });
  if (saved.inputs.length !== 1 || saved.inputs[0].id !== 'hostModel') throw new Error('Unsupported gene-knockout input contract.');
  const input = validateHostModelInput(saved.inputs[0].data), result = analyzeHostGeneKnockouts(input, saved.parameters, progress);
  const record = await createHostGeneRecord(input, result);
  if (record.resultId !== saved.resultId || record.cacheKey !== saved.cacheKey) throw new Error('Fresh gene-knockout results or evidence differ from the saved experiment.');
  return { input, result, record };
}

/** A separate experiment identity keeps previously exported single/joint runs reproducible. */
export const HOST_GENE_INTERACTION_METHOD = { id: 'host-gene-interactions', version: '1',
  implementation: 'Boolean GPR baseline/single/pair FBA; cached inactive-reaction sets; nonscaled multiplicative objective contrast; explicit relative objective-loss threshold' } as const;
export const HOST_GENE_INTERACTION_LIMITS = { genes: 22, solves: 256, scenarioBytes: 4 * 1024 * 1024 } as const;
export const HOST_GENE_INTERACTION_OBJECTIVE_TOLERANCE = 1e-9;
export interface HostGeneInteractionOptions {
  genes: string[]; reference: string; variability: string[]; objectiveLoss: number;
  /** Both single ratios must exceed this threshold and the pair must be at or below it. */
  lossThreshold: number;
}
export interface HostGeneInteractionScenario {
  disabled: HostKnockoutRun['disabled']; scenario: HostFluxScenario;
}
export interface HostGeneInteractionRun {
  genes: string[]; scenarioIndex: number; unassociatedGenes: string[];
  objectiveDelta: number | null; relativeObjective: number | null;
}
export interface HostGeneInteractionPair extends HostGeneInteractionRun {
  singleA: number; singleB: number;
  expectedRelativeObjective: number | null; interaction: number | null;
  syntheticLoss: boolean | null; lossThresholdTolerance: number | null; unavailableReasons: string[];
}
export interface HostGeneInteractionResult {
  options: HostGeneInteractionOptions; index: HostGeneIndex;
  /** Scenario zero is the baseline. Each distinct inactive-reaction set is stored once. */
  scenarios: HostGeneInteractionScenario[];
  singles: HostGeneInteractionRun[]; pairs: HostGeneInteractionPair[];
  work: { requestedScenarios: number; uniqueScenarios: number; cachedScenarios: number; lpSolveUpperBound: number; lpSolves: number };
  warnings: string[];
}
export function resolveHostGeneInteractionOptions(value: unknown): HostGeneInteractionOptions {
  if (!object(value) || Object.keys(value).some(k => !['genes','reference','variability','objectiveLoss','lossThreshold'].includes(k))) {
    throw new Error('Unsupported gene-pair interaction settings.');
  }
  // Share exact gene identifiers and source/FVA validation without changing the old method contract.
  const resolved = resolveHostGeneOptions({ genes: value.genes, reference: value.reference,
    variability: value.variability, objectiveLoss: value.objectiveLoss });
  if (resolved.genes.length < 2 || resolved.genes.length > HOST_GENE_INTERACTION_LIMITS.genes) throw new Error('Select 2–22 explicit model genes for the complete pair screen.');
  if (typeof value.lossThreshold !== 'number' || !Number.isFinite(value.lossThreshold) || value.lossThreshold < 0 || value.lossThreshold >= 1) {
    throw new Error('Supply a relative objective-loss threshold from 0 (inclusive) to 1 (exclusive).');
  }
  const scenarios = 1 + resolved.genes.length + resolved.genes.length * (resolved.genes.length - 1) / 2;
  if (scenarios * (1 + 2 * resolved.variability.length) > HOST_GENE_INTERACTION_LIMITS.solves) {
    throw new Error('Complete gene-pair screen exceeds 256 LP solves; select fewer genes or flux ranges. No pairs are truncated.');
  }
  return { genes: resolved.genes, reference: resolved.reference, variability: resolved.variability,
    objectiveLoss: resolved.objectiveLoss, lossThreshold: value.lossThreshold };
}

export function analyzeHostGeneInteractions(value: HostModelInput, settings: unknown,
  progress: (phase: string) => void = () => {}): HostGeneInteractionResult {
  const input = validateHostModelInput(value), options = resolveHostGeneInteractionOptions(settings), { network, rules, report } = index(input);
  const associations = new Map(report.genes.map(g => [g.id, g.reactionIds]));
  if (options.genes.some(id => !associations.has(id))) throw new Error('A selected gene is not declared in this exact host model.');
  if (options.variability.some(id => !network.reactions.some(r => r.id === id))) throw new Error('A requested flux-range reaction is absent from this exact host model.');
  const medium = new Map(input.medium.bounds.map(b => [b.reactionId, b]));
  const groups = [[], ...options.genes.map(id => [id])];
  for (let a = 0; a < options.genes.length; a++) for (let b = a + 1; b < options.genes.length; b++) groups.push([options.genes[a], options.genes[b]]);
  const fluxOptions = { variability: options.variability, objectiveLoss: options.objectiveLoss };
  const scenarios: HostGeneInteractionScenario[] = [], cache = new Map<string, number>();
  let scenarioBytes = 0, lpSolves = 0;
  const runs = groups.map((genes, groupIndex): HostGeneInteractionRun => {
    const absent = new Set(genes);
    const disabled = network.reactions.filter(r => !hostGeneRuleActive(rules.get(r.id)!, absent)).map(r => ({
      reactionId: r.id, rule: r.geneRule, genes: [...rules.get(r.id)!.genes],
      previousLowerBound: medium.get(r.id)?.lowerBound ?? r.lowerBound,
      previousUpperBound: medium.get(r.id)?.upperBound ?? r.upperBound,
    }));
    const signature = JSON.stringify(disabled.map(r => r.reactionId));
    let scenarioIndex = cache.get(signature);
    progress(`Gene-pair screen scenario ${groupIndex + 1}/${groups.length}${scenarioIndex === undefined ? '' : ' (reused inactive reactions)'}`);
    if (scenarioIndex === undefined) {
      const bounds = new Map(medium);
      for (const r of disabled) bounds.set(r.reactionId, { reactionId: r.reactionId, lowerBound: 0, upperBound: 0 });
      const scenario = analyzeHostMetabolism({ ...input, medium: { ...input.medium, bounds: [...bounds.values()] } }, fluxOptions, progress).baseline;
      const entry = { disabled, scenario };
      // Bound the retained certificate/flux/rule payload as well as numerical work.
      scenarioBytes += new TextEncoder().encode(JSON.stringify(entry, null, 2)).length;
      if (scenarioBytes > HOST_GENE_INTERACTION_LIMITS.scenarioBytes) throw new Error('Gene-pair scenario evidence exceeds 4 MiB; select fewer genes or flux ranges. No results were truncated.');
      lpSolves += 1 + 2 * scenario.ranges.length;
      scenarioIndex = scenarios.length; scenarios.push(entry); cache.set(signature, scenarioIndex);
    }
    const baseline = scenarios[0].scenario, scenario = scenarios[scenarioIndex].scenario;
    const comparable = baseline.status === 'optimal' && scenario.status === 'optimal' && baseline.objective !== null && scenario.objective !== null;
    return { genes: [...genes], scenarioIndex, unassociatedGenes: genes.filter(id => !associations.get(id)!.length),
      objectiveDelta: comparable ? scenario.objective! - baseline.objective! : null,
      relativeObjective: comparable && baseline.objective! > HOST_GENE_INTERACTION_OBJECTIVE_TOLERANCE ? scenario.objective! / baseline.objective! : null };
  });
  const singles = runs.slice(1, 1 + options.genes.length), baseline = scenarios[0].scenario;
  const pairs = runs.slice(1 + options.genes.length).map((run): HostGeneInteractionPair => {
    const singleA = options.genes.indexOf(run.genes[0]), singleB = options.genes.indexOf(run.genes[1]);
    const a = singles[singleA], b = singles[singleB], unavailableReasons: string[] = [];
    if (baseline.status !== 'optimal' || baseline.objective === null) unavailableReasons.push(`Baseline solver status is ${baseline.status}; no interaction is inferred.`);
    else if (baseline.objective <= HOST_GENE_INTERACTION_OBJECTIVE_TOLERANCE) unavailableReasons.push('The baseline objective must exceed 1e-9 for normalized interactions.');
    for (const item of [a, b, run]) {
      const scenario = scenarios[item.scenarioIndex].scenario;
      if (scenario.status !== 'optimal' || scenario.objective === null) unavailableReasons.push(`Deletion ${item.genes.join(' + ')} has solver status ${scenario.status}; failure is not zero objective.`);
      else if (scenario.objective < -HOST_GENE_INTERACTION_OBJECTIVE_TOLERANCE) unavailableReasons.push(`Deletion ${item.genes.join(' + ')} has a negative objective; the nonnegative multiplicative comparison is unavailable.`);
    }
    if (run.unassociatedGenes.length) unavailableReasons.push(`No reaction association for ${run.unassociatedGenes.join(', ')}; unchanged model flux is not evidence of a gene's biological effect.`);
    const valid = !unavailableReasons.length && a.relativeObjective !== null && b.relativeObjective !== null && run.relativeObjective !== null;
    const expectedRelativeObjective = valid ? a.relativeObjective! * b.relativeObjective! : null;
    // Use the existing solver's disclosed objective slack for a stable numerical
    // threshold comparison, without changing raw optima/contrasts or calling it
    // a confidence interval. In particular +/- roundoff around zero agree.
    const lossThresholdTolerance = valid ? Math.max(baseline.objectiveSlack!, ...[a, b, run].map(item => scenarios[item.scenarioIndex].scenario.objectiveSlack!)) / baseline.objective! : null;
    const cutoff = options.lossThreshold + (lossThresholdTolerance ?? 0);
    return { ...run, singleA, singleB, expectedRelativeObjective,
      interaction: valid ? run.relativeObjective! - expectedRelativeObjective! : null,
      syntheticLoss: valid ? a.relativeObjective! > cutoff && b.relativeObjective! > cutoff && run.relativeObjective! <= cutoff : null,
      lossThresholdTolerance, unavailableReasons };
  });
  return { options, index: report, scenarios, singles, pairs,
    work: { requestedScenarios: groups.length, uniqueScenarios: scenarios.length, cachedScenarios: groups.length - scenarios.length,
      lpSolveUpperBound: groups.length * (1 + 2 * options.variability.length), lpSolves },
    warnings: [
      'Conditional model-gene interactions, not measured fitness, organism essentiality, lethality, host range or phage activity. The exact supplied model and medium determine every result.',
      'Every selected single and unordered pair is evaluated separately. AND requires all components; OR permits alternatives. Unselected genes are assumed functional.',
      'Inactive reactions receive both signed bounds [0, 0], overriding forced medium flux. Original rules and bounds are retained. Such overrides can increase the objective; ratios are never clipped to [0, 1].',
      'The nonscaled contrast is pair/baseline minus (single A/baseline) × (single B/baseline). It uses the multiplicative null, not the scaled Segrè interaction measure, significance testing or measured uncertainty.',
      'Synthetic objective loss means both single ratios exceed the explicit relative loss threshold plus its disclosed numerical tolerance while the pair is at or below that cutoff. Tolerance is the maximum reported objective slack across baseline, singles and pair divided by baseline; it stabilizes near-zero roundoff, not a statistical interval or biological synthetic lethality.',
      'Nonoptimal solves, baseline objectives at or below 1e-9, materially negative deletion objectives and selected genes without associations have no interaction or loss classification. Raw numerical objectives, including tiny signed residuals, are retained.',
      'Empty gene rules leave reactions available and are reported as association gaps. Missing associations are not inferred from gene names or annotations.',
      'Identical inactive-reaction sets share one stored scenario. The complete uncached LP bound is enforced before solving; cached scenarios do not expand the allowed screen.',
      'Flux ranges describe alternative objective-constrained solutions, not confidence intervals. The allowed FVA objective loss does not change the primary optimum used in the interaction. Kinetic, regulatory, thermodynamic and loopless constraints are absent.',
      ...(input.source.kind === 'demo' ? ['Synthetic numerical example; no organism-specific calibration.'] : []),
    ] };
}

const interactionCanonical = (value: unknown) => JSON.stringify(analysisJson(value));
export function createHostGeneInteractionRecord(value: HostModelInput, result: HostGeneInteractionResult): Promise<AnalysisRecord> {
  const input = validateHostModelInput(value);
  return createAnalysisRecord({ method: HOST_GENE_INTERACTION_METHOD,
    inputs: [{ id: 'hostModel', accession: input.source.accession, source: input.source.kind === 'reference' ? 'external' : input.source.kind,
      description: input.source.name, data: analysisJson(input) }],
    parameters: analysisJson(resolveHostGeneInteractionOptions(result.options)) as AnalysisRecord['parameters'], seed: null,
    references: [{ id: 'host-model', version: input.source.version, description: input.source.reference },
      { id: 'boolean-gpr-deletion', version: '1', description: 'COBRA Boolean gene deletion: AND complexes, OR alternatives, both inactive reaction bounds zero; https://cobrapy.readthedocs.io/en/latest/deletions.html' },
      { id: 'doi:10.1038/ng1489', version: '2005', description: 'Segrè et al., Modular epistasis in yeast metabolism, Table 1: nonscaled contrast W_AB - W_A W_B. No scaled classification or biological calibration is applied.' }],
    fields: { experiment: { label: 'Conditional model-gene pair interactions, component scenarios and association coverage', kind: input.source.kind === 'demo' ? 'demo' : 'simulation',
      units: 'dimensionless', value: analysisJson(result), coverage: { available: result.pairs.filter(pair => pair.interaction !== null).length,
        total: result.pairs.length, unit: 'records' }, assumptions: ['Exact supplied host model and medium; binary gene availability; maximized model objective; explicit multiplicative null and relative loss threshold.'], limitations: result.warnings } } });
}
export async function replayHostGeneInteractionRecord(content: string, progress: (phase: string) => void = () => {}): Promise<{ input: HostModelInput; result: HostGeneInteractionResult; record: AnalysisRecord }> {
  const saved = await parseAnalysisRecord(content, { methodId: HOST_GENE_INTERACTION_METHOD.id, methodVersion: HOST_GENE_INTERACTION_METHOD.version });
  if (saved.inputs.length !== 1 || saved.inputs[0].id !== 'hostModel' || saved.seed !== null || interactionCanonical(saved.method) !== interactionCanonical(HOST_GENE_INTERACTION_METHOD)) {
    throw new Error('Unsupported gene-pair interaction input, method or seed contract.');
  }
  const input = validateHostModelInput(saved.inputs[0].data), result = analyzeHostGeneInteractions(input, saved.parameters, progress);
  const record = await createHostGeneInteractionRecord(input, result);
  if (interactionCanonical(record) !== interactionCanonical(saved)) throw new Error('Fresh gene-pair interactions differ from the saved model, metadata, parameters or evidence.');
  return { input, result, record };
}
/** Export only an accepted produced/replayed record; arbitrary input must first pass replay. */
export function exportHostGeneInteractionsTsv(record: AnalysisRecord): string {
  if (interactionCanonical(record.method) !== interactionCanonical(HOST_GENE_INTERACTION_METHOD) || record.inputs.length !== 1 || record.inputs[0].id !== 'hostModel') throw new Error('Expected an accepted gene-pair interaction record.');
  const result = record.fields.experiment?.value as unknown as HostGeneInteractionResult;
  if (!result || !Array.isArray(result.pairs) || !Array.isArray(result.scenarios)) throw new Error('Gene-pair interaction evidence is missing.');
  const cell = (value: unknown): string => value === null || value === undefined ? 'NA' : typeof value === 'string' ? value.replace(/[\t\r\n]/g, ' ') : String(value);
  const baseline = result.scenarios[0].scenario;
  const input = record.inputs[0], model = input.data as unknown as HostModelInput;
  return [`# method=${record.method.id}; version=${record.method.version}; result=${record.resultId}; inputSha256=${record.inputs[0].sha256}`,
    '# source=' + interactionCanonical({ accession: input.accession, source: input.source, description: input.description, model: model.source, medium: model.medium }),
    '# options=' + interactionCanonical(record.parameters),
    '# interpretation=Conditional model objective interactions; no measured fitness or organism lethality claim.',
    ['gene_a','gene_b','baseline_status','baseline_objective','single_a_status','single_a_objective','single_b_status','single_b_objective',
      'pair_status','pair_objective','single_a_ratio','single_b_ratio','pair_ratio','multiplicative_expected_ratio','interaction','synthetic_objective_loss',
      'relative_loss_threshold','loss_threshold_tolerance','disabled_reactions','unassociated_genes','unavailable_reasons'].join('\t'),
    ...result.pairs.map(pair => {
      const a = result.singles[pair.singleA], b = result.singles[pair.singleB], sa = result.scenarios[a.scenarioIndex].scenario,
        sb = result.scenarios[b.scenarioIndex].scenario, together = result.scenarios[pair.scenarioIndex];
      return [pair.genes[0], pair.genes[1], baseline.status, baseline.objective, sa.status, sa.objective, sb.status, sb.objective,
        together.scenario.status, together.scenario.objective, a.relativeObjective, b.relativeObjective, pair.relativeObjective,
        pair.expectedRelativeObjective, pair.interaction, pair.syntheticLoss, result.options.lossThreshold, pair.lossThresholdTolerance,
        together.disabled.map(r => r.reactionId).join(';'), pair.unassociatedGenes.join(';'), pair.unavailableReasons.join('; ')].map(cell).join('\t');
    }), ''].join('\n');
}
