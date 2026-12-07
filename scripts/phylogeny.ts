#!/usr/bin/env bun
/** Offline aligned-DNA inference; the browser uses the same core and experiment format. */
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename } from 'node:path';
import { serializeAnalysisRecord, type AnalysisRecord } from '../packages/core/src/analysis-result';
import { PHYLOGENY_LIMITS, parseAlignedDNA, parsePhylogenyExcludedRegions, resolvePhylogenyOptions, createAlignedPhylogenyExperiment,
  replayAlignedPhylogenyExperiment, type PhylogenyOptions, type AlignedPhylogenyExperiment } from '../packages/core/src/analysis/aligned-phylogeny';
import { ROOTED_PHYLOGENY_METHOD, ROOTED_ANCESTRAL_METHOD, resolveOutgroupRooting, rootAlignedPhylogenyExperiment,
  replayRootedPhylogenyExperiment, type OutgroupRooting, type RootedPhylogenyExperiment } from '../packages/core/src/analysis/phylogeny-rooting';
import { resolveTemporalOptions, type TemporalOptions } from '../packages/core/src/analysis/temporal-signal';
import { resolveDatingOptions, exportDatedNewick, type DatingOptions } from '../packages/core/src/analysis/strict-clock';
import { resolveSkylineOptions, type SkylineOptions } from '../packages/core/src/analysis/coalescent-skyline';
import { ROOTED_TEMPORAL_METHOD, ROOTED_DATING_METHOD, createRootedTemporalExperiment,
  replayRootedTemporalExperiment, createRootedDatingExperiment, replayRootedDatingExperiment,
  type RootedTemporalMetadata, type RootedTemporalExperiment, type RootedDatingExperiment } from '../packages/core/src/analysis/phylogeny-temporal';

export const PHYLOGENY_HELP = `Aligned DNA neighbor joining (offline, unrooted)

bun scripts/phylogeny.ts inspect --alignment aligned.fasta
bun scripts/phylogeny.ts infer --alignment aligned.fasta --source CITATION --output experiment.json
  [--name NAME] [--distance p-distance|jc69|k80|tn93] [--bootstrap 0|20..200] [--seed UINT32] [--demo]
  [--exclude-regions 0:10,25:30] [--bootstrap-block-size 1] [--branch-lengths nj|nonnegative-least-squares]
bun scripts/phylogeny.ts infer-pangenome --experiment pangenome.json
  --column-policy reference-backbone-complete --source HOMOLOGY_PROVENANCE --output experiment.json
  [--name NAME] [--distance p-distance|jc69|k80|tn93] [--bootstrap 0|20..200] [--seed UINT32] [--timeout-ms 300000]
  [--exclude-regions 0:10,25:30] [--bootstrap-block-size 1] [--branch-lengths nj|nonnegative-least-squares]
bun scripts/phylogeny.ts root --experiment experiment.json --outgroup A,B --fraction 0.25
  --rooting-evidence 'Outgroup and branch-placement rationale' --date-independent --output rooted.json
bun scripts/phylogeny.ts ancestral --experiment rooted.json --license ALIGNMENT_LICENSE
  [--options ancestral-options.json] --output ancestral.json [--timeout-ms 300000]
bun scripts/phylogeny.ts temporal --experiment rooted.json --dates samples.csv --name COHORT
  --source DESCRIPTION --license LICENSE --date-independent --output temporal.json
  [--reference CITATION] [--demo-dates] [--permutations 19..9999] [--seed UINT32]
  [--scheme unrestricted|within-groups] [--exclude SAMPLE1,SAMPLE2]
bun scripts/phylogeny.ts date --experiment temporal.json --output dated.json
  [--rate-mode estimate|fixed] [--fixed-rate RATE --rate-source CITATION]
  [--minimum-rate RATE] [--maximum-rate RATE] [--iterations 1..20000]
bun scripts/phylogeny.ts skyline --experiment fitted-dating.json --output skyline.json
  [--events-per-group 1..127] [--support-deviance 0.01..100] [--timeout-ms 300000]
bun scripts/phylogeny.ts replay --experiment experiment.json [--output verified.json]
bun scripts/phylogeny.ts export --experiment experiment.json --format FORMAT --output NEW_FILE
  FORMAT: newick|distances|distances-tsv|splits|splits-tsv|branches-tsv|dated-newick|alignment-fasta|ancestral-fasta|pangenome-experiment|skyline-tsv|dating-experiment
  distances-tsv and splits-tsv include provenance and sampling metadata; splits is JSON.
  branches-tsv compares original signed NJ lengths with accepted lengths and fit diagnostics.

Input must already be aligned DNA: 3–64 unique taxa, equal nonzero lengths,
up to 500000 sites and 2 MiB UTF-8 across the entire FASTA. The computation budget
still applies. Gaps and ambiguity exclude the entire column
from every pair. All retained columns, including invariant ones, are resampled.
Inference defaults: observed p-distance, complete deletion, bootstrap 0, seed 1.
--branch-lengths nj (default) retains signed NJ lengths and existing experiment identities.
nonnegative-least-squares explicitly fits nonnegative lengths on the fixed NJ topology,
minimizing unweighted squared errors between observed pair distances and tree paths.
This is a constrained estimate, not clipping: original signed lengths, original/fitted
residuals and a numerical optimality certificate remain in JSON and branches-tsv.
Each estimable bootstrap replicate fits its own NJ topology under the same constraint.
Budget exhaustion or numerical nonconvergence fails instead of accepting a partial fit.
Zero-length edges remain unresolved; fitting does not establish the topology, root,
branch uncertainty or clock. Constrained residuals can exceed the original NJ residuals.
--bootstrap-block-size 1 (default) preserves the IID site bootstrap. Larger values
request circular blocks within consecutive retained ORIGINAL alignment-column runs,
with 20–200 replicates. Each run keeps its observed length; blocks wrap within that
run, never across excluded/missing/reference-gap columns, and its final draw is
shortened as needed. Short runs retain fixed site weights; a design with only fixed
runs is rejected. JSON/TSV record the run boundaries and effective block lengths.
This explicit stratified sampling does not select a block size, detect recombination
or establish genomic circularity. Between-run and block-size uncertainty is omitted.
JC69, K80 and TN93 reject saturated distances; any unavailable bootstrap withholds all support.
K80 distinguishes transitions from transversions under equal equilibrium base frequencies.
TN93 estimates each pair's pooled A/C/G/T frequencies and separate A/G and C/T
transition classes on retained sites; bootstrap re-estimates this composition.
A nonidentical pair missing any nucleotide is unavailable, with no pseudocount
or model fallback. Identity pairs return zero. TN93 assumes homogeneous sites
and stationary composition; it does not fit gamma rates or lineage composition changes.

--exclude-regions supplies zero-based, half-open start:end ranges. Coordinates name
the original aligned FASTA for infer, or the full reconstructed parent alignment
before reference-backbone projection for infer-pangenome. Every distance and
bootstrap draw uses the same retained columns. Out-of-range or wholly excluded
alignments fail. This records a supplied selection, not recombination correction.
Original FASTA exports keep excluded columns; ancestral window/gap policy is separate.

infer-pangenome reconstructs the exact saved parent sequences and alignment in a
terminable worker. The explicit reference-backbone-complete policy excludes
reference-gap columns before complete deletion: independently placed insertions
have no established mutual homology. --source supplies the biological basis for
treating the backbone as homologous; reconstruction does not establish it.
Original parent bytes, settings, provenance and original-column coverage are
retained. Local/demo provenance is inherited. The parent and phylogeny work/size
limits both apply; bootstrap conditions on the chosen reference and alignment.
alignment-fasta exports the derived backbone for this input; pangenome-experiment
recovers the exact original JSON, including sequences and excluded insertions.

The inferred tree is unrooted: its Newick serialization root is not an ancestor
or date. Signed NJ limbs are retained unless fitting is explicitly requested. Bootstrap
proportions refer to positive-length unrooted splits, not rooted clade labels.
Homology and submitted provenance are not independently verified. --demo marks
synthetic input; never label demonstration data as a measured reference.

root records a USER-SPECIFIED outgroup and branch-position hypothesis. --fraction
is strictly between 0 and 1, measured from the outgroup-side endpoint; there is
no midpoint default. --date-independent asserts that neither decision used
collection dates. Both the outgroup and the placement need supplied rationale.
At least two ingroup taxa must remain. The outgroup must be separated by one
positive-length edge; any negative accepted limb is rejected, never clipped.
An explicitly fitted parent can be rooted only on a numerically resolved positive
edge. Rooting preserves that parent's accepted lengths and original fit evidence.
Rooting retains every taxon and pairwise tree path. It does not estimate or
validate a biological root or molecular clock. Original split support gives
no root support. The original alignment and settings remain in rooted.json.

ancestral uses the existing terminable worker to reconstruct conditional states
from a verified JC69, K80 or TN93 rooted experiment and its original aligned columns.
The complete ancestral input remains limited to 100000 columns; choosing a
shorter reconstruction window does not bypass that limit or truncate the source.
--license records explicit alignment permission; --options is a bounded JSON
object containing startColumn, endColumn, gapPolicy, minPosterior, and optionally
a fully sourced substitution model/site-rate mixture. Defaults are columns
1..min(length,4096), missing gaps, threshold 0.9 and conditional JC69. A K80 or TN93
distance tree does not silently supply a fitted ancestral model. No tree, root
or branch length is refitted. Full JSON retains and replays every parent stage;
ancestral-fasta exports thresholded consensus only, not a replayable experiment.
The standalone ancestral replay command also accepts this linked record.

Temporal analysis accepts only a verified JC69, K80 or TN93 rooted experiment and an exact
collection-date table. The user must declare that dates did not guide alignment,
cohort selection, tree inference or rooting. The temporal record retains and
recomputes the complete alignment/root/date lineage. Strict-clock dating consumes
that verified temporal record and preserves its diagnostic settings; date-based
diagnostic exclusions are not silently reused as clock-fit pruning.

skyline accepts a fitted standalone or alignment-linked dating record and replays
its complete input chain before counting lineages and binary coalescent events.
Serial collection dates change lineage exposure; equal-time events stay together.
The grouping parameter is explicit (default one event), and true polytomies are
rejected. Conditional lineage-pair years per event are a population scale in
years, not an organism count or an epidemic reconstruction. Zero-exposure groups
are unavailable. Optional --support-deviance D includes scales with conditional
likelihood >= exp(-D/2) times each group's maximum, fixing the dated genealogy and
grouping. This is per-group relative-likelihood support, without confidence/credible
calibration, simultaneous coverage, tree/date uncertainty or clock validation.
Omitting the flag preserves the original point-only experiment. skyline-tsv exports
cutoffs, bounds/status, exposure and event counts; dating-experiment recovers the complete
verified dated parent. The full skyline JSON retains both source and settings.

Replay accepts original, rooted, ancestral, temporal, dated OR skyline experiment JSON and verifies
hashes AND recomputes the complete result. Newick from a rooted record uses the
specified root; distance and split exports remain the original UNROOTED results.
root requires the original unrooted record; rerooting is an explicit new operation
on that original, not an accumulated edit to a previous root. Analysis options
cannot override replay. Experiments are limited to 10 MiB. Outputs use exclusive
creation with owner-only permissions; existing files are never replaced.
Summaries go to stdout, errors to stderr. No network, database or terminal UI.
`;
export type PhylogenyCommand = { type: 'help' }
  | { type: 'inspect'; alignment: string }
  | { type: 'infer'; alignment: string; output: string; source: string; name?: string; demo: boolean; options: PhylogenyOptions }
  | { type: 'infer-pangenome'; experiment: string; output: string; source: string; name?: string; options: PhylogenyOptions; timeoutMs: number }
  | { type: 'root'; experiment: string; output: string; rooting: OutgroupRooting }
  | { type: 'ancestral'; experiment: string; output: string; license: string; optionsPath?: string; timeoutMs: number }
  | { type: 'temporal'; experiment: string; dates: string; output: string; metadata: Omit<RootedTemporalMetadata, 'sampleTable'>; options: TemporalOptions }
  | { type: 'date'; experiment: string; output: string; options: DatingOptions }
  | { type: 'skyline'; experiment: string; output: string; options: SkylineOptions; timeoutMs: number }
  | { type: 'replay'; experiment: string; output?: string }
  | { type: 'export'; experiment: string; output: string; format: 'newick' | 'distances' | 'distances-tsv' | 'splits' | 'splits-tsv' | 'branches-tsv' | 'dated-newick' | 'alignment-fasta' | 'ancestral-fasta' | 'pangenome-experiment' | 'skyline-tsv' | 'dating-experiment' };
export function parsePhylogenyCommand(args: readonly string[]): PhylogenyCommand {
  if (args.length === 1 && ['help', '--help', '-h'].includes(args[0])) return { type: 'help' };
  const [type, ...rest] = args;
  if (!['inspect', 'infer', 'infer-pangenome', 'root', 'ancestral', 'temporal', 'date', 'skyline', 'replay', 'export'].includes(type)) throw new Error('Choose inspect, infer, infer-pangenome, root, ancestral, temporal, date, skyline, replay or export; use --help for usage.');
  const allowed = type === 'infer' ? ['--alignment', '--output', '--source', '--name', '--distance', '--bootstrap', '--bootstrap-block-size', '--branch-lengths', '--seed', '--demo', '--exclude-regions']
    : type === 'infer-pangenome' ? ['--experiment', '--column-policy', '--output', '--source', '--name', '--distance', '--bootstrap', '--bootstrap-block-size', '--branch-lengths', '--seed', '--timeout-ms', '--exclude-regions']
    : type === 'root' ? ['--experiment', '--output', '--outgroup', '--fraction', '--rooting-evidence', '--date-independent']
    : type === 'ancestral' ? ['--experiment', '--output', '--license', '--options', '--timeout-ms']
    : type === 'temporal' ? ['--experiment', '--dates', '--output', '--name', '--source', '--reference', '--license', '--date-independent', '--demo-dates', '--permutations', '--seed', '--scheme', '--exclude']
    : type === 'date' ? ['--experiment', '--output', '--rate-mode', '--fixed-rate', '--rate-source', '--minimum-rate', '--maximum-rate', '--iterations']
    : type === 'skyline' ? ['--experiment', '--output', '--events-per-group', '--support-deviance', '--timeout-ms']
    : type === 'inspect' ? ['--alignment'] : type === 'export' ? ['--experiment', '--output', '--format'] : ['--experiment', '--output'];
  const values = new Map<string, string>();
  for (let i = 0; i < rest.length; i++) {
    const key = rest[i];
    if (!allowed.includes(key) || values.has(key)) throw new Error(`Unsupported or repeated option: ${key}`);
    if (key === '--demo' || key === '--date-independent' || key === '--demo-dates') { values.set(key, 'true'); continue; }
    const value = rest[++i];
    if (!value || !value.trim() || value.startsWith('--') || /[\u0000-\u001f\u007f-\u009f]/.test(value)) throw new Error(`Provide a printable value for ${key}.`);
    values.set(key, value);
  }
  const required = (key: string): string => { const value = values.get(key); if (!value) throw new Error(`Missing ${key}.`); return value; };
  if (type === 'inspect') return { type, alignment: required('--alignment') };
  if (type === 'root') {
    if (!values.has('--date-independent')) throw new Error('Declare --date-independent for both outgroup choice and branch placement.');
    const fraction = required('--fraction');
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(fraction)) throw new Error('--fraction requires an explicit decimal between 0 and 1.');
    const rooting = resolveOutgroupRooting({ outgroup: required('--outgroup').split(','), fractionFromOutgroup: Number(fraction),
      evidence: required('--rooting-evidence'), dateIndependent: true });
    return { type, experiment: required('--experiment'), output: required('--output'), rooting };
  }
  if (type === 'ancestral') {
    const timeout = values.get('--timeout-ms') ?? '300000';
    if (!/^\d+$/.test(timeout) || !Number.isSafeInteger(Number(timeout)) || Number(timeout) < 1 || Number(timeout) > 3600000) {
      throw new Error('--timeout-ms must be an integer from 1 to 3600000.');
    }
    return { type, experiment: required('--experiment'), output: required('--output'), license: required('--license'), timeoutMs: Number(timeout),
      ...(values.has('--options') ? { optionsPath: required('--options') } : {}) };
  }
  if (type === 'skyline') {
    const timeout = values.get('--timeout-ms') ?? '300000';
    if (!/^\d+$/.test(timeout) || !Number.isSafeInteger(Number(timeout)) || Number(timeout) < 1 || Number(timeout) > 3600000) {
      throw new Error('--timeout-ms must be an integer from 1 to 3600000.');
    }
    const events = values.get('--events-per-group') ?? '1';
    if (!/^\d+$/.test(events)) throw new Error('--events-per-group requires a positive decimal integer.');
    const support = values.get('--support-deviance');
    if (support !== undefined && !/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(support)) {
      throw new Error('--support-deviance requires a positive decimal number from 0.01 to 100.');
    }
    return { type, experiment: required('--experiment'), output: required('--output'), timeoutMs: Number(timeout),
      options: resolveSkylineOptions({ eventsPerGroup: Number(events),
        ...(support === undefined ? {} : { supportDeviance: Number(support) }) }) };
  }
  if (type === 'temporal') {
    if (!values.has('--date-independent')) throw new Error('Declare --date-independent for alignment/cohort selection, inference and rooting.');
    const number = (key: string, fallback: number): number => {
      const value = values.get(key); if (value === undefined) return fallback;
      if (!/^\d+$/.test(value)) throw new Error(`${key} requires a nonnegative decimal integer.`);
      return Number(value);
    };
    const scheme = values.get('--scheme') ?? 'unrestricted';
    if (scheme !== 'unrestricted' && scheme !== 'within-groups') throw new Error('--scheme must be unrestricted or within-groups.');
    const options = resolveTemporalOptions({ permutations: number('--permutations', 999), seed: number('--seed', 42),
      permutationScheme: scheme, excludedSamples: values.has('--exclude')
        ? values.get('--exclude')!.split(',').map(value => value.trim()).filter(Boolean) : [] });
    return { type, experiment: required('--experiment'), dates: required('--dates'), output: required('--output'),
      metadata: { name: required('--name'), kind: values.has('--demo-dates') ? 'demo' : 'local',
        description: required('--source'), reference: values.get('--reference') ?? null, license: required('--license'), dateIndependent: true },
      options };
  }
  if (type === 'date') {
    const decimal = (key: string, fallback: number): number => {
      const value = values.get(key); if (value === undefined) return fallback;
      if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) throw new Error(`${key} requires a positive decimal number.`);
      return Number(value);
    };
    const rateMode = (values.get('--rate-mode') ?? 'estimate') as DatingOptions['rateMode'];
    if (rateMode !== 'estimate' && rateMode !== 'fixed') throw new Error('--rate-mode must be estimate or fixed.');
    const iterations = values.get('--iterations');
    if (iterations !== undefined && !/^\d+$/.test(iterations)) throw new Error('--iterations requires a positive decimal integer.');
    const options = resolveDatingOptions({ rateMode,
      fixedRate: values.has('--fixed-rate') ? decimal('--fixed-rate', 0) : null,
      rateSource: values.get('--rate-source') ?? null,
      minimumRate: decimal('--minimum-rate', 1e-10), maximumRate: decimal('--maximum-rate', 1),
      maxIterations: iterations === undefined ? 10000 : Number(iterations) });
    return { type, experiment: required('--experiment'), output: required('--output'), options };
  }
  if (type === 'replay') return { type, experiment: required('--experiment'), ...(values.has('--output') ? { output: values.get('--output')! } : {}) };
  if (type === 'export') {
    const format = required('--format');
    if (format !== 'newick' && format !== 'distances' && format !== 'distances-tsv' && format !== 'splits' && format !== 'splits-tsv' && format !== 'branches-tsv' && format !== 'dated-newick'
      && format !== 'alignment-fasta' && format !== 'ancestral-fasta' && format !== 'pangenome-experiment'
      && format !== 'skyline-tsv' && format !== 'dating-experiment') throw new Error('Export format must be newick, distances, distances-tsv, splits, splits-tsv, branches-tsv, dated-newick, alignment-fasta, ancestral-fasta, pangenome-experiment, skyline-tsv or dating-experiment.');
    return { type, experiment: required('--experiment'), output: required('--output'), format };
  }
  const number = (key: string, fallback: number): number => {
    const value = values.get(key);
    if (value === undefined) return fallback;
    if (!/^\d+$/.test(value)) throw new Error(`${key} requires a nonnegative decimal integer.`);
    return Number(value);
  };
  const branchLengths = values.get('--branch-lengths') ?? 'nj';
  if (branchLengths !== 'nj' && branchLengths !== 'nonnegative-least-squares') throw new Error('--branch-lengths must be nj or nonnegative-least-squares.');
  const options = resolvePhylogenyOptions({ distance: (values.get('--distance') ?? 'p-distance') as PhylogenyOptions['distance'],
    deletion: 'complete', bootstrap: number('--bootstrap', 0), seed: number('--seed', 1),
    bootstrapBlockSize: number('--bootstrap-block-size', 1), branchLengths,
    excludedRegions: parsePhylogenyExcludedRegions(values.get('--exclude-regions') ?? '') });
  if (type === 'infer-pangenome') {
    if (required('--column-policy') !== 'reference-backbone-complete') throw new Error('--column-policy must be reference-backbone-complete; independent insertion homology is not inferred.');
    const timeoutMs = number('--timeout-ms', 300000);
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 3600000) throw new Error('--timeout-ms must be an integer from 1 to 3600000.');
    return { type, experiment: required('--experiment'), output: required('--output'), source: required('--source'), options, timeoutMs,
      ...(values.has('--name') ? { name: values.get('--name')! } : {}) };
  }
  return { type: 'infer', alignment: required('--alignment'), output: required('--output'), source: required('--source'),
    ...(values.has('--name') ? { name: values.get('--name')! } : {}), demo: values.has('--demo'), options };
}
/** Nonblocking open rejects FIFOs without hanging; bounded reads also handle growing files. */
export async function readPhylogenyInput(path: string, maximum: number): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('Phylogeny input must be a regular file.');
    if (stat.size > maximum) throw new Error(`Input exceeds the ${maximum}-byte limit.`);
    const bytes = Buffer.alloc(maximum + 1); let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > maximum) throw new Error(`Input exceeds the ${maximum}-byte limit.`);
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset));
  } finally { await handle.close(); }
}
async function writeOutput(path: string, content: string): Promise<void> {
  const handle = await open(path, 'wx', 0o600);
  try { await handle.writeFile(content, 'utf8'); await handle.sync(); }
  finally { await handle.close(); }
}
type ReplayablePhylogeny = AlignedPhylogenyExperiment | RootedPhylogenyExperiment | RootedTemporalExperiment | RootedDatingExperiment;
function summary(experiment: ReplayablePhylogeny, verified: boolean): Record<string, unknown> {
  if ('datingRecord' in experiment) return { resultId: experiment.datingRecord.resultId, method: experiment.datingRecord.method, verified,
    temporalResultId: experiment.record.resultId, status: experiment.dating.status, rate: experiment.dating.rate,
    rootDate: experiment.dating.rootDate, exactTips: experiment.dating.exactTips, intervalTips: experiment.dating.intervalTips,
    residualRMSE: experiment.dating.rootMeanSquaredResidual, certificate: experiment.dating.certificate,
    clockValidated: experiment.dating.clockValidated, uncertainty: experiment.dating.uncertainty, warnings: experiment.dating.warnings };
  if ('rootedSource' in experiment) return { resultId: experiment.record.resultId, method: experiment.record.method, verified,
    rootedResultId: experiment.rootedResultId, unrootedResultId: experiment.unrootedResultId,
    tips: experiment.result.tips.length, regression: experiment.result.regression, randomization: experiment.result.randomization,
    clockCalibrated: experiment.result.clockCalibrated, warnings: experiment.result.warnings };
  const original = 'unrooted' in experiment ? experiment.unrooted : experiment;
  const { result, source, options } = original;
  return { resultId: experiment.record.resultId, method: experiment.record.method, verified, source: { name: source.name, kind: source.kind }, options,
    taxa: result.taxa, alignmentSites: result.alignmentSites, usedSites: result.usedSites, variableSites: result.variableSites,
    excludedColumns: result.excludedColumns.length, negativeEdges: result.negativeEdges, bootstrap: result.bootstrap,
    ...(result.branchFit ? { branchFit: { method: result.branchFit.method, pairs: result.branchFit.pairs,
      originalNegativeEdges: result.branchFit.originalNegativeEdges, originalResidualRMSE: result.branchFit.originalResidualRMSE,
      residualRMSE: result.branchFit.residualRMSE, iterations: result.branchFit.iterations,
      bootstrapFits: result.branchFit.bootstrapFits, certificate: result.branchFit.certificate } } : {}),
    ...(result.blockResampling ? { blockResampling: result.blockResampling } : {}),
    distanceResidualRMSE: result.distanceResidualRMSE, warnings: 'unrooted' in experiment ? [...result.warnings, ...experiment.result.warnings] : result.warnings,
    ...('unrooted' in experiment ? { sourceResultId: experiment.result.sourceResultId, rooting: experiment.result.rooting,
      distancePreservation: experiment.result.distancePreservation } : {}) };
}
/** Inspect only the method selector here; the selected replay verifies all inputs AND outputs. */
async function replay(content: string): Promise<ReplayablePhylogeny> {
  const value: unknown = JSON.parse(content);
  const method = value && typeof value === 'object' && 'method' in value ? value.method : null;
  const id = method && typeof method === 'object' && 'id' in method ? method.id : null;
  if (id === ROOTED_DATING_METHOD.id) return replayRootedDatingExperiment(content);
  if (id === ROOTED_TEMPORAL_METHOD.id) return replayRootedTemporalExperiment(content);
  if (id === ROOTED_PHYLOGENY_METHOD.id) return replayRootedPhylogenyExperiment(content);
  return replayAlignedPhylogenyExperiment(content);
}
function replayRecord(experiment: ReplayablePhylogeny): AnalysisRecord {
  return 'datingRecord' in experiment ? experiment.datingRecord : experiment.record;
}
export async function executePhylogenyCommand(command: Exclude<PhylogenyCommand, { type: 'help' }>, signal?: AbortSignal): Promise<Record<string, unknown>> {
  signal?.throwIfAborted();
  if (command.type === 'inspect') {
    const taxa = parseAlignedDNA(await readPhylogenyInput(command.alignment, PHYLOGENY_LIMITS.bytes));
    return { taxa: taxa.map(taxon => taxon.id), alignmentSites: taxa[0].sequence.length,
      interpretation: 'Submitted alignment dimensions only; homology and usable-column coverage have not been validated.' };
  }
  if (command.type === 'infer') {
    const experiment = await createAlignedPhylogenyExperiment({ name: command.name ?? basename(command.alignment),
      fasta: await readPhylogenyInput(command.alignment, PHYLOGENY_LIMITS.bytes), kind: command.demo ? 'demo' : 'local', reference: command.source }, command.options);
    await writeOutput(command.output, serializeAnalysisRecord(experiment.record));
    return summary(experiment, false);
  }
  if (command.type === 'infer-pangenome') {
    const { runPhylogenyCommand } = await import('../packages/tui/src/headless-phylogeny');
    const result = await runPhylogenyCommand(['infer-pangenome', '--experiment', command.experiment,
      '--column-policy', 'reference-backbone-complete', '--name', command.name ?? basename(command.experiment),
      '--reference', command.source, '--distance', command.options.distance, '--bootstrap', String(command.options.bootstrap),
      ...(command.options.bootstrapBlockSize ? ['--bootstrap-block-size', String(command.options.bootstrapBlockSize)] : []),
      ...(command.options.branchLengths ? ['--branch-lengths', command.options.branchLengths] : []),
      '--seed', String(command.options.seed), '--output', command.output, '--timeout-ms', String(command.timeoutMs),
      ...(command.options.excludedRegions ? ['--exclude-regions', command.options.excludedRegions.map(region => `${region.start}:${region.end}`).join(',')] : [])]);
    if (typeof result === 'string') throw new Error('Pangenome phylogeny worker returned no result summary.');
    return { ...result, verified: false };
  }
  if (command.type === 'root') {
    const rooted = await rootAlignedPhylogenyExperiment(await readPhylogenyInput(command.experiment, 10 * 1024 * 1024), command.rooting);
    await writeOutput(command.output, serializeAnalysisRecord(rooted.record));
    return summary(rooted, false);
  }
  if (command.type === 'ancestral') {
    const { runPhylogenyCommand } = await import('../packages/tui/src/headless-phylogeny');
    const result = await runPhylogenyCommand(['ancestral', '--experiment', command.experiment, '--license', command.license,
      '--output', command.output, '--timeout-ms', String(command.timeoutMs),
      ...(command.optionsPath ? ['--options', command.optionsPath] : [])]);
    if (typeof result === 'string') throw new Error('Ancestral worker returned no result summary.');
    return { ...result, verified: false };
  }
  if (command.type === 'temporal') {
    const sampleTable = await readPhylogenyInput(command.dates, 2 * 1024 * 1024);
    const experiment = await createRootedTemporalExperiment(await readPhylogenyInput(command.experiment, 10 * 1024 * 1024),
      { ...command.metadata, sampleTable }, command.options);
    await writeOutput(command.output, serializeAnalysisRecord(experiment.record));
    return summary(experiment, false);
  }
  if (command.type === 'date') {
    const experiment = await createRootedDatingExperiment(await readPhylogenyInput(command.experiment, 10 * 1024 * 1024), command.options);
    await writeOutput(command.output, serializeAnalysisRecord(experiment.datingRecord));
    return summary(experiment, false);
  }
  if (command.type === 'skyline') {
    const { runPhylogenyCommand } = await import('../packages/tui/src/headless-phylogeny');
    const result = await runPhylogenyCommand(['skyline', '--experiment', command.experiment,
      '--events-per-group', String(command.options.eventsPerGroup), '--output', command.output,
      ...(command.options.supportDeviance === undefined ? [] : ['--support-deviance', String(command.options.supportDeviance)]),
      '--timeout-ms', String(command.timeoutMs)], signal);
    if (typeof result === 'string') throw new Error('Skyline worker returned no result summary.');
    return { ...result, verified: false };
  }
  const savedContent = await readPhylogenyInput(command.experiment, 10 * 1024 * 1024);
  const selected: unknown = JSON.parse(savedContent);
  const method = selected && typeof selected === 'object' && 'method' in selected ? selected.method : null;
  if (method && typeof method === 'object' && 'id' in method
      && (method.id === ROOTED_ANCESTRAL_METHOD.id || method.id === 'conditional-coalescent-skyline')
    || command.type === 'export' && (command.format === 'ancestral-fasta' || command.format === 'alignment-fasta' || command.format === 'pangenome-experiment'
      || command.format === 'distances-tsv' || command.format === 'splits-tsv' || command.format === 'branches-tsv' || command.format === 'skyline-tsv' || command.format === 'dating-experiment')
    || method && typeof method === 'object' && 'id' in method && 'version' in method && ['2.0.0', '3.0.0', '4.0.0', '5.0.0', '6.0.0', '7.0.0', '8.0.0'].includes(String(method.version))
      && (method.id === 'aligned-dna-neighbor-joining' || method.id === ROOTED_PHYLOGENY_METHOD.id)) {
    const { executePhylogenyTask } = await import('../packages/tui/src/headless-phylogeny');
    const result = await executePhylogenyTask(command.type === 'replay' ? { type: 'verify', content: savedContent }
      : { type: 'export', content: savedContent, format: command.format === 'distances' ? 'distances-tsv'
        : command.format === 'splits' ? 'splits-json' : command.format }, 300000, signal);
    signal?.throwIfAborted();
    if (command.output !== undefined) {
      if (result.output === undefined) throw new Error('Ancestral worker returned no export.');
      await writeOutput(command.output, result.output);
    }
    return { ...result.summary, verified: true };
  }
  const experiment = await replay(savedContent);
  if (command.type === 'replay') {
    if (command.output) await writeOutput(command.output, serializeAnalysisRecord(replayRecord(experiment)));
  } else {
    if (command.format === 'dated-newick') {
      if (!('datingRecord' in experiment)) throw new Error('dated-newick export requires a verified strict-clock dating record.');
      await writeOutput(command.output, exportDatedNewick(experiment.dating));
      return summary(experiment, true);
    }
    if ('rootedSource' in experiment) throw new Error('Temporal/dating records support dated-newick only after strict-clock fitting; use their JSON record for diagnostics.');
    const original = 'unrooted' in experiment ? experiment.unrooted : experiment;
    const { result } = original;
    const content = command.format === 'newick' ? experiment.result.newick + '\n' : command.format === 'splits'
      ? JSON.stringify({ resultId: experiment.record.resultId, bootstrap: result.bootstrap, splits: result.splits, warnings: result.warnings,
        ...('unrooted' in experiment ? { sourceResultId: original.record.resultId, rooting: experiment.result.rooting,
          rootingWarnings: experiment.result.warnings, supportScope: 'Original unrooted splits; no root-placement support.' } : {}) }, null, 2) + '\n'
      : ['taxon\t' + result.taxa.join('\t'), ...result.taxa.map((id, i) => id + '\t' + result.distances[i].join('\t'))].join('\n') + '\n';
    await writeOutput(command.output, content);
  }
  return summary(experiment, true);
}
export async function phylogenyMain(args: readonly string[], output: (text: string) => void, error: (text: string) => void,
  invocation = 'bun scripts/phylogeny.ts'): Promise<number> {
  try {
    const command = parsePhylogenyCommand(args);
    if (command.type === 'help') output(PHYLOGENY_HELP.replaceAll('bun scripts/phylogeny.ts', invocation));
    else output(JSON.stringify(await executePhylogenyCommand(command), null, 2) + '\n');
    return 0;
  } catch (cause) {
    error((cause instanceof Error ? cause.message : 'Phylogeny command failed.').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ') + '\n');
    return 1;
  }
}
if (import.meta.main) {
  void phylogenyMain(process.argv.slice(2), text => { process.stdout.write(text); }, text => { process.stderr.write(text); })
    .then(code => { process.exitCode = code; });
}
