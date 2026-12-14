#!/usr/bin/env bun
/** Headless replay of browser research tapes, with interruptible private computation. */
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename } from 'node:path';
import { Worker } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { COMMAND_LIMITS, parseCommandTape, parseCommandPlan, serializeCommandPlan, commandValuesEqual, type CommandPlan } from '../packages/core/src/command-session';
import { analysisJson, parseAnalysisRecord, serializeAnalysisRecord } from '../packages/core/src/analysis-result';
import { WORKFLOW_RESULTS_LIMITS, parseWorkflowResults, workflowResultIndex, type WorkflowResults } from '../packages/core/src/workflow-results';
import { resolveGCSkewOptions } from '../packages/core/src/analysis/gc-skew';
import { PERIODICITY_METHOD, PERIODICITY_LIMITS, resolvePeriodicityOptions, parsePeriodicityRecord,
  exportPeriodicityTsv } from '../packages/core/src/analysis/periodicity';
import { ANNOTATED_CODON_BIAS_LIMITS, parseAnnotatedCodonBiasRecord, exportAnnotatedCodonBiasTsv } from '../packages/core/src/analysis/codon-bias';
import { resolveExactRepeatOptions } from '../packages/core/src/analysis/exact-repeat-pairs';
import { GENOMIC_SIGNATURE_METHOD, resolveGenomicSignatureOptions,
  type GenomicSignatureOptions } from '../packages/core/src/analysis/genomic-signature-experiment';
import type { PCAResult } from '../packages/core/src/analysis/pca';
import { decodeGenomeFile, GENOME_IMPORT_LIMITS } from '../packages/core/src/genome-import';
import { parseRNAInterval, parseRNAStructureRecord, exportRNAStructureTsv } from '../packages/core/src/analysis/rna-structure-experiment';
import { resolveRNAStructureOptions, RNA_STRUCTURE_LIMITS, type RNAStructureOptions, type RNAStructureAnalysis } from '../packages/core/src/analysis/rna-structure';
import { MOSAIC_METHOD, parseMosaicDataset, resolveMosaicRadarConfig, exportMosaicTsv,
  type MosaicDataset, type MosaicRadarConfig, type MosaicRadarResult } from '../packages/core/src/analysis/recombination-radar';
import { COMPOSITION_ISLAND_METHOD, parseCompositionIslandInput, resolveHGTOptions,
  compositionIslandResultFromRecord } from '../packages/comparison/src/hgt-tracer';
import { parseProteinReferenceBundle } from '../packages/core/src/protein-reference';
import { PROTEIN_STRUCTURE_METHOD, PROTEIN_STRUCTURE_LIMITS, resolveProteinStructureOptions,
  proteinStructureResultFromRecord, exportProteinStructureTsv, type ProteinStructureOptions } from '../packages/core/src/analysis/tail-fiber-structure';
import type { PlaqueGrowthResult } from '../packages/core/src/analysis/plaque-growth';
import type { GrowthCurveFit } from '../packages/core/src/analysis/one-step-growth';
import { INACTIVATION_METHOD, INACTIVATION_LIMITS, parseInactivationInput, createInactivationTemplate,
  exportInactivationTsv, type InactivationFit } from '../packages/core/src/analysis/virion-stability';
import { ancestralFasta, type AncestralResult } from '../packages/core/src/analysis/ancestral-reconstruction';
import { FITTED_ANCESTRAL_METHOD } from '../packages/core/src/analysis/phylogeny-likelihood-fit';
import { ATTACHMENT_LIMITS, ATTACHMENT_RECONSTRUCTION_METHOD, PROPHAGE_EXCISION_METHOD,
  resolveAttachmentOptions, exportAttachmentProductsFasta,
  type AttachmentOptions, type AttachmentReconstructionInput, type ProphageExcisionInput } from '../packages/core/src/analysis/prophage-excision';
import { validateTerminalResearchRequest, validateTerminalAnalysis, isTerminalGenomeSummary, terminalAnalysisRequestSha256, terminalAnalysisParametersMatch, terminalSequenceSummary,
  terminalResultsInspection, terminalResultExtraction, terminalMosaicInspection, terminalMosaicRequestSha256, prepareTerminalPeriodicity,
  prepareTerminalAnnotatedCodonBias,
  prepareTerminalGenomicSignature, terminalGenomicSignatureRequestSha256, terminalGenomicSignatureExport,
  parseTerminalExactRepeatSource, terminalExactRepeatRequestSha256, terminalExactRepeatRecordMatches, terminalHGTRequestSha256,
  terminalProteinReferenceInspection, terminalProteinStructureRequestSha256, prepareTerminalRNA, terminalRNARequestSha256,
  parseTerminalAttachmentInput, terminalAttachmentRequestSha256, terminalAttachmentRecordMatches, terminalAttachmentSummary,
  type TerminalAnalysis, type TerminalResearchRequest, type TerminalResearchResult,
  type TerminalResearchMessage } from '../packages/tui/src/research-replay.worker';
import type { ReplayProgress } from '../packages/tui/src/research-replay';

// Build-time path only; never supplied by an input file or environment variable.
declare const PHAGE_RESEARCH_WORKER: string | undefined;

export const RESEARCH_WORKFLOW_HELP = `Replay recorded research locally, without a database or browser

bun run workflow growth-template [--version 1|2]
bun run workflow fit-growth --input plates.json [--output NEW_FILE]
bun run workflow fit-pfu-growth --input corrected-pfu.json [--output NEW_FILE]
  [--format json|tsv] [--timeout-ms 300000]
bun run workflow stability-template
bun run workflow fit-stability --input inactivation.json [--output NEW_FILE]
  [--format json|tsv] [--timeout-ms 300000]
bun run workflow attachment-template
bun run workflow excision-template
bun run workflow analyze-attachment --input attachment.json [--flank 50]
  [--output NEW_FILE] [--format json|fasta] [--timeout-ms 300000]
bun run workflow analyze-excision --input integrated-locus.json [--flank 50]
  [--output NEW_FILE] [--format json|fasta] [--timeout-ms 300000]
bun run workflow inspect --input workflow.json [--timeout-ms 300000]
bun run workflow record --input plan.json --output NEW_WORKFLOW.json
  [--results] [--timeout-ms 300000] [--progress]
bun run workflow rebind-plan --input plan.json --name "New sample recipe"
  --bindings source-map.json --output NEW_PLAN.json [--timeout-ms 300000]
bun run workflow replay --input workflow.json [--repetitions 1] [--output analysis.json]
  [--results] [--timeout-ms 300000] [--progress]
bun run workflow replay-results --input complete-results.json [--output NEW_RESULTS.json]
  [--timeout-ms 300000] [--progress]
bun run workflow inspect-results --input complete-results.json [--timeout-ms 300000]
bun run workflow extract-result --input complete-results.json --execution 2
  --output NEW_ANALYSIS.json [--timeout-ms 300000]
bun run workflow replay-experiment --input experiment.json [--output NEW_FILE]
  [--format json|tsv|fasta] [--timeout-ms 300000]
bun run workflow inspect-genomes --input genomes.fa
bun run workflow inspect-signature --input cohort.fa [--records CONTENT_ID,...]
  [--k 4] [--reverse-complement true|false] [--components 3]
  [--max-iterations 100] [--tolerance 1e-8] [--timeout-ms 300000]
bun run workflow analyze-signature --input cohort.fa [--records CONTENT_ID,...]
  [--k 4] [--reverse-complement true|false] [--components 3]
  [--max-iterations 100] [--tolerance 1e-8] [--output NEW_FILE]
  [--format json|tsv|matrix|fasta] [--timeout-ms 300000]
bun run workflow inspect-rna --input genome.gb [--record CONTENT_ID] [--gene CDS_ID]
  [--timeout-ms 300000]
bun run workflow analyze-rna --input genome.gb --start POSITION --end POSITION --strand +|-
  [--record CONTENT_ID] [--gene CDS_ID] [--window BP] [--step BP] [--min-loop 3]
  [--wobble true|false] [--synonymous true|false] [--output NEW_FILE]
  [--format json|tsv] [--timeout-ms 300000]
bun run workflow inspect-protein-reference --input reference.json
bun run workflow analyze-protein-structure --input reference.json [--protein ID]
  [--chain LABEL_CHAIN_ID|none] [--cutoff 8] [--min-separation 3]
  [--contact-scope chain|assembly] [--output NEW_FILE] [--format json|tsv]
  [--section residues|contacts] [--timeout-ms 300000]
bun run workflow mosaic-template
bun run workflow inspect-mosaic --input panel.json
bun run workflow analyze-mosaic --input panel.json [--output NEW_FILE]
  [--format json|tsv] [--section windows|segments|switches]
  [--k 5] [--window 2000] [--step 1000] [--min-similarity 0.05]
  [--max-references 30] [--top-n 3] [--timeout-ms 300000]
bun run workflow list-enzymes
bun run workflow analyze-experiment --input genomes.fa --method dot-plot
  [--record CONTENT_ID] [--bins 120] [--window BP] [--output NEW_FILE]
  [--format json|tsv] [--timeout-ms 300000]
bun run workflow analyze-experiment --input genomes.fa --method pairwise-dot-plot
  --record ROW_CONTENT_ID --compare-record COLUMN_CONTENT_ID
  [--bins 120] [--window BP] [--output NEW_FILE] [--format json|tsv]
  [--timeout-ms 300000]
bun run workflow analyze-experiment --input genome.gb --method restriction-digest
  --enzymes EcoRI,BamHI --topology linear|circular [--record CONTENT_ID]
  [--output NEW_FILE] [--format json|tsv] [--timeout-ms 300000]
bun run workflow analyze-experiment --input genome.fa --method gc-skew
  [--window BP] [--step BP] [--record CONTENT_ID] [--output NEW_FILE]
  [--format json|tsv] [--timeout-ms 300000]
bun run workflow analyze-experiment --input genome.fa --method exact-repeats
  --topology linear|circular [--arm-length BP] [--max-gap BP] [--max-pairs COUNT]
  [--record CONTENT_ID] [--output NEW_FILE] [--format json|tsv] [--timeout-ms 300000]
bun run workflow analyze-experiment --input genome.gb --method annotated-codon-bias
  [--record CONTENT_ID] [--output NEW_FILE] [--format json|tsv] [--timeout-ms 300000]
bun run workflow analyze-experiment --input genome.fa --method periodicity
  [--encoding purine|gc] [--window BP] [--step BP] [--min-period BP] [--max-period BP]
  [--min-valid-pairs COUNT] [--candidate-threshold 0.65] [--max-top-periods COUNT]
  [--max-candidates COUNT] [--record CONTENT_ID] [--output NEW_FILE]
  [--format json|tsv] [--timeout-ms 300000]

--results changes the record/replay output to a complete workflow-results JSON
archive, preserving the exact tape and every distinct analysis in first-execution
order. It requires --output. Identical records are stored once; every repeated
execution keeps its own step number. Navigation is not an analysis. Default
record/replay output remains the command tape / last analysis respectively.
replay-results validates the whole archive then recomputes every original command
using the saved repetition count; it never regenerates failed expected results.
All archive records and their execution bindings are checked before file creation.
Only complete archives may use the 32 MiB input/output limit; the 10 MiB individual
tape/analysis limits remain unchanged. Archives contain private genomes and
annotations and are not anonymized. No partial archive is returned on computation
failure, retention-limit failure or cancellation.
inspect-results lists all ordered executions and record identities without running
methods or printing raw sequences. extract-result copies the selected 1-based
execution's AnalysisRecord JSON; navigation steps have no analysis to extract.
Both check complete-archive integrity, but neither claims numerical replay or
method availability. Extracted records retain their original private inputs and
can be used with the existing compatible analysis viewers/replay-experiment.

Annotation-order synteny workflows use action overlay.synteny with explicit
contentId (query), comparisonContentId (reference), and settings:
{ "order": "supplied", "similarity": "informative-name-or-domain-jaccard",
  "matchDistanceBelow": 0.8, "matrixPrecision": "float32",
  "reverseMinimumGenes": 2, "coordinateConvention": "zero-based-half-open" }.
Both sources must be annotated genomes in the embedded input bundle. The supplied
row order, annotations and source identities are preserved; no catalog or network
lookup is performed. Self comparison is an explicit two-input control. Bounds are
2,000 annotation rows per source, 500,000 pair cells and 2 MiB of annotation input.
These heuristic annotation-order matches do not establish sequence homology or
validated rearrangements. The terminal draft editor can author the same action.

analyze-attachment accepts version-1 phage-explorer-attachment-reconstruction JSON
with complete host/phage sequences, explicit topology and source declarations,
attB/attP core coordinates/strands/evidence, and an explicit circularization choice.
analyze-excision accepts version-1 phage-explorer-prophage-excision JSON with the
complete integrated locus and declared attL/attR sites. Coordinates are zero-based,
half-open and non-wrapping; the excised arc may cross a circular locus's origin.
Both require unambiguous DNA and exactly matching oriented cores. No site discovery,
sequence repair, recombinase activity or integration/excision probability is inferred.
The matching template command prints an explicitly SYNTHETIC schema example.
Inputs are bounded to 4 MiB and 1,500,000 total bases; each integration source is
at most 1,000,000 bases. --flank controls junction previews only (0..1000 bases).
JSON retains every source declaration, full product, junction and coordinate map
and can be restored in the browser or numerically checked with replay-experiment.
FASTA writes the integrated product or BOTH excised-phage/restored-host products,
with declared topology and result identity; it is not a replayable experiment.
Product sequences preserve the core method's orientation and stored-origin rules.
Neither explicit export anonymizes bases; stdout reports lengths, hashes and maps.
Computation uses the owned worker; cancellation/timeout during computation rejects
late results.

fit-stability accepts version-1 phage-explorer-inactivation-input JSON with exact
infectious-plaque-counts CSV, source attribution, a single preparation/batch,
assay host, fixed measured temperature, buffer and optional measured pH.
stability-template prints an explicitly SYNTHETIC example. CSV columns are
time_min,plaque_count,dilution_fraction,volume_ml (at most 2048 plates / 1 MB).
Counts include real zeros; TNTC, censored bounds and corrected PFU/mL are rejected.
The nonnegative exponential rate is fitted with Poisson count/exposure likelihood,
profiling the concentration at the first observed time. Rate likelihood support
is NOT a calibrated confidence interval. A zero-rate boundary, unbounded rate,
or unidentified experiment is reported explicitly; no finite rate is invented.
Half-life and one-log reduction time are conditional on the fitted model at the
supplied conditions. No temperature extrapolation or storage advice is inferred.
JSON embeds the exact source and every plate; TSV exports all fitted observations.
replay-experiment recomputes and checks the complete saved evidence. Both exports
retain private measurements. This method is separate from catalog illustrations.

fit-pfu-growth accepts the existing one-step-growth-v1 corrected extracellular
PFU/mL experiment JSON, with explicit provenance, observations, denominator,
bootstrapSamples and seed. It uses equal-row least squares, not plate-count
likelihood. Legacy exports with a result field are numerically checked; a changed
saved result fails rather than being silently regenerated. Output is the shared
AnalysisRecord format (or --format tsv), and replay-experiment recomputes its
complete fit and conditional residual-bootstrap intervals. Bootstrap work runs
in the isolated worker; no raw counts or exposures are inferred from PFU/mL.

fit-growth accepts version-1 or version-2 phage-explorer-plaque-growth-input JSON with an
explicit extracellular-plaque-counts assay, title, source provenance, embedded
CSV and options. growth-template prints a SYNTHETIC format example; no files are
read or written by that operation. CSV columns are time_min,plaque_count,
dilution_fraction,volume_ml. Version 2 adds the required count_status column:
exact (N=k), at-most (N<=k), or at-least (N>=k). Bounds are inclusive; thresholds
are not exact counts. Bare TNTC without an explicit numeric bound is rejected.
A finite-upper observation at one of the last two times is required to bound
every candidate plateau. growth-template --version 2 prints a bounded example.
Use integer counts or thresholds, dilution FRACTIONS
and explicit plated mL; zero counts are real data, not missing values. Supply
6–2048 independent plates at 6–32 distinct times, at most 1,000,000 UTF-8 bytes.
options requires supportDeviance and infectedCentersPerMl (null when unmeasured).
The fit maximizes a Poisson exposure likelihood over observed-time ramps, retains
plate-level residuals and profiles increase over all candidate knots. A constant
curve in the support set withholds rise timing; grid-boundary support is flagged.
This is descriptive population growth, not single-cell latency or mechanistic
burst size. Likelihood support is NOT a calibrated confidence interval. Yield is
conditional on an independent infected-center denominator; its error is not
propagated. Dilution uncertainty, overdispersion, correlated plates, unknown
censoring mechanisms, secondary infection and phage loss are not modeled. JSON
retains original inputs and fits; replay-experiment recomputes and checks them.
Growth TSV distinguishes exact counts from inclusive bounds. Bound-plate residuals
are unavailable, not zero; their likelihood contributions are retained instead.
Neither export anonymizes measurements. Existing PFU curve fits
and demonstration growth methods are not silently reinterpreted as plate counts.

inspect-genomes, analyze-experiment, inspect-rna and analyze-rna accept plain or
gzipped genome inputs, including DNA FASTA, GenBank, GFF3 with embedded FASTA,
and version-1 local genome bundles. A gzip header is detected with any filename.
Both the input file and its expanded UTF-8 text must fit within 10 MiB. Input
hashes use the expanded text after removing one leading UTF-8 byte order mark.
inspect-genomes reports unique record content IDs, sequence hashes, lengths, topology and
annotation/ambiguity coverage without computing an analysis or printing bases.
analyze-experiment uses the same importer and numerical methods as the browser.
annotated-codon-bias preserves every imported annotation, joined/reverse-strand
CDS and explicit translation table. No coding sequence or genetic code is inferred.
Unannotated FASTA reports zero CDS coverage; unsupported CDS retain exclusion
reasons. JSON embeds exact sequence/annotations for shared replay; TSV contains
per-code counts and CDS coverage. No method-specific flags or code overrides apply.
For multiple unique records, --record must select the complete content ID from
inspect-genomes; neither file order nor a bundle's saved view selects implicitly.
Bins must be 1–200; an omitted window uses the core default, while an explicit
window must fit the selected sequence. Dot plots sample LINEAR windows even for
circular records. Input whitespace/case are normalized by the shared importer.
JSON can be restored in the browser or checked with replay-experiment. TSV is
coordinate/score output only, not a replayable experiment. No catalog is needed.

Pairwise analysis selects BOTH axes explicitly from the same multi-record input
or local-genome bundle. --record is row/Y; --compare-record is column/X. Both
require complete content IDs, not accessions or record positions. An explicit
window must fit both sequences; automatic windows use the shorter length.
The same ID on both axes is an explicit self-control, not an implicit fallback.
The two selected sequences together must fit the 5,000,000-base experiment limit.
JSON includes both full sequences. Comparisons count resolved matches, not
alignments, structural variants or biological validation.

Restriction digests require explicit --enzymes and --topology. list-enzymes reports
the actual bundled enzyme definitions; names are exact and comma-separated.
--enzymes none requests the uncut control. No enzyme or topology is guessed.
Known source topology must agree; for unknown topology the explicit choice is
reported as an assumption. This command does not simulate topology changes.
Circular cut products retain their origin-crossing coordinates. Results describe
ideal complete digestion, not methylation, partial digestion or measured mobility.

GC skew uses the portable counted-window method (v2). --window and --step resolve
through the shared core defaults (500 and one quarter of the chosen window).
Only complete linear windows are sampled. No-GC ratios are null (empty TSV cells),
not zero; a short sequence can have no windows. The report counts informative
windows. More than 20,000 windows fails rather than silently reducing resolution.

Periodicity computes positive binary lag associations in complete linear windows.
Defaults are purine encoding, a 2048-base window, quarter-window step, lags 2–80,
128 minimum resolved pairs, threshold 0.65, 10 ranked lags and 12 merged candidates.
Smaller windows resolve fitting default lags/pair minima; explicit settings are
validated without clamping. Short sources can have no complete windows. Ambiguous
bases are excluded pairwise, preserving coordinates; insufficient cells are null
(blank TSV scores), while valid anticorrelation is clipped to zero. Means exclude
unavailable windows. Uniform composition can score 1 without an exact repeat or
biological mechanism. --max-candidates 0 omits interval summaries while retaining
every matrix score and pair count. Reports count available/unavailable cells and
retained/omitted candidates; JSON embeds exact normalized DNA and source metadata.
All settings are bound to the result identity. The 1,000,000-base, 200,000-cell,
250,000,000-pair-work and 10 MiB record bounds fail before matrix allocation.

Exact repeats enumerate fixed-length, non-overlapping direct/inverted pairs with
resolved A/C/G/T arms. --arm-length, --max-gap and --max-pairs use shared defaults
8, 5000 and 2000; a zero gap is valid. Explicit topology must agree with known
source metadata, otherwise it is a reported assumption. Circular search wraps
the origin, uses shortest spacer arcs and exports traversal-ordered arm segments.
The report and TSV distinguish complete searches from truncated output prefixes.
Comparison-budget exhaustion fails the job. These are not maximal repeat families
or biological structure predictions. Neither new method changes the input bases.

inspect reparses embedded inputs and reports action support; no analyses run.
rebind-plan creates a separately named, UNEXECUTED plan using sources already
captured in its bundle. --bindings is a JSON array of objects containing exactly
fromContentId and toContentId. Bindings apply simultaneously and must be one-to-one.
Append new genomes to the editable plan first. Whole-genome methods, comparisons,
mosaic panels and pangenome cohorts retain their settings and explicit references.
Selected CDS, RNA intervals and nondefault saved views require explicit edits;
they are never transferred by matching a numeric feature ID or position. Recorded
tapes are rejected: make an editable copy first. Original inputs, recordings and
results remain unchanged. Only record computes a new numerical baseline.

record creates a NEW recording from a version-1 phage-explorer-command-plan.
Plans contain name, context: {bundle: ORIGINAL_GENOME_BUNDLE_JSON}, and ordered
commands with only actionId and parameters. Use the existing canonical action IDs
and explicit content IDs/settings; command output expectations, file paths, shell commands,
implicit genome selection and nested execution are not supported. The whole plan
is validated before any computation. Recorded tapes cannot be used as plans.
Each command is computed through the same adapters as browser recording/replay;
new output identities are recorded, not supplied by the plan. The output is a
normal portable command tape that the browser and replay command can verify.
This is fresh authoring, not replay verification. All commands must finish before
the output is created; a failed command produces no partial tape or success report.
Plans and the completed tape must each fit 10 MiB; allow room for recorded outputs.

Captured standalone experiments can be composed with genome actions using
action research.replayExperiment and parameters {recordJson: EXACT_ANALYSIS_JSON}.
Each step embeds its original analysis file, freshly recomputes its supported
method, and checks the complete result and captured inputs before acceptance.
The same standalone replay methods are available, including measured assays,
protein evidence, host flux models and dated trees. Unsupported methods fail at
their step; no filename, URL, command tape or arbitrary code is executed.
Experiment-only plans use context: {bundle: null}; genome actions still require
their original embedded genome bundle. The browser standalone panel and terminal
workspace (open experiment, then A) can add these steps to editable plans.
Original records, including private measurements and references, remain embedded
in every exported tape and complete results archive.

replay recomputes every supported command and checks its recorded output identity.
Supported: saved navigation, reference-backed and legacy illustrative codon analysis,
pangenome/CDS experiments, linked pangenome-backed phylogenies, portable GC-skew counts, exact-pairs repeats, self/pairwise
dot plots, restriction digests, RNA pairing intervals, Mosaic reference panels and sourced spacer comparisons. Source-corpus references are freshly
reparsed and recounted. Legacy browser-bound repeats and unknown actions are
rejected before any command executes. Navigation is headless, not a TUI rendering.

Recorded phylogeny uses actionId overlay.phylodynamics with parameters
{pangenome, name, reference, options}. pangenome contains the same explicit
captured content IDs, reference/alignment settings and optional GenBank CDS
selection as a pangenome command. Supply 3–24 taxa and a reference backbone of
at most 100,000 bases; reference states the required homology assessment.
options explicitly contains distance (p-distance, jc69, k80 or tn93), deletion:
complete, bootstrap (0 or 20–200) and seed (0–4294967295). Every execution
reconstructs the parent before computing the unrooted tree. Reference-gap
columns are excluded and complete deletion removes gaps/ambiguity. These steps
support record/replay and complete-results archives with the full parent.

inspect-rna lists record names/content IDs for multi-record inputs without choosing
one implicitly. Select --record CONTENT_ID to inspect captured CDS IDs and the
chosen genome/CDS source length, without folding or printing sequences.
--gene CDS_ID switches to the exact
annotation-derived transcript, honoring joined/complemented segments and codon_start.
inspect-rna --gene reports whether that transcript supports synonymous analysis.

analyze-rna starts from local FASTA, GenBank or a private genome bundle; no browser
export is needed. --start/--end are required 1-based inclusive coordinates in the
selected genome or extracted CDS transcript, with at most 6000 supplied bases.
--strand is required; a CDS uses + transcript order and starts at 1,4,7,...
Defaults are 120-base windows/30-base steps for genomes and 60/15 for CDS, reduced
to the interval length when shorter, min-loop 3, wobble true and synonymous false.
Explicit windows are 1..240, steps 1..6000 and min-loop 0..30. Synonymous analysis
requires supported table 1/11 CDS without exceptional/pseudogene annotations.
JSON retains a complete ordinary RNA AnalysisRecord accepted by replay-experiment
and the browser RNA explorer; TSV retains every window and its source coordinates.
Both formats include private bases; stdout reports metadata without sequences.
The owned worker enforces the existing numerical budget and is terminated on
timeout/cancellation. No partial or overwriting output is created.

Recorded RNA pairing uses actionId overlay.rnaStructure and parameters
{contentId, geneId, start, end, strand, options}. A null geneId selects forward
genome coordinates; a CDS ID selects its extracted, annotation-defined transcript.
start/end are zero-based, half-open and bound a nonempty interval of at most 6000
bases. strand is + or - for genomic input, and + for an already oriented CDS;
CDS starts must be codon boundaries. options explicitly contains windowSize,
stepSize, minLoopSize, allowWobble, frame: 0 and includeSynonymousStress.
Synonymous sensitivity additionally requires a table 1 or 11 CDS without
exceptional/pseudogene annotations. Complete original genomes and annotations
come from context.bundle; source labels and interval bases are derived again on
every execution. The bounded maximum-pairing producer is shared with the RNA
explorer, not a thermodynamic model. These steps work with record, replay and
complete-results archives; extracted records support replay-experiment and TSV.

Recorded spacer comparisons use actionId overlay.crispr and parameters
{contentId, libraryText, topology, hostId, maxMismatches}. libraryText embeds the
complete version-1 phage-explorer-spacer-library JSON (at most 2 MiB), including
source attribution, host/array identities and explicitly supplied PAM/seed rules.
hostId is an exact library host ID or null for all listed hosts; maxMismatches is
an integer from 0 to 5. topology is explicitly linear, circular or unknown and
must agree with known source annotation. Unknown topology never wraps the origin.
The exact query comes from context.bundle, never the catalog or a file path.
Both-strand hits retain rule outcomes, missing reference coverage and exclusions;
no match does not establish host susceptibility or anti-CRISPR activity.
These steps work with record, replay, replay-results and extract-result. An
extracted spacer record can be verified with replay-experiment and exported as
complete hit TSV. Repeated runs preserve distinct execution identities.

Mosaic commands consume a version-1 phage-explorer-mosaic-dataset JSON containing
the exact query/reference sequences, attribution, source ranges and explicit
exclusions. mosaic-template prints an explicitly synthetic format example.
inspect-mosaic checks the dataset and reports source coverage without computing.
analyze-mosaic runs canonical k-mer Jaccard in an isolated worker and records all
effective settings. JSON contains private sequence inputs; windows/segments/switches
TSV retains source offsets and evidence coverage. Replay uses the embedded panel,
never the current catalog. Unknown, tied and below-threshold evidence stays distinct;
reference switches do not establish donors, recombination events or transfer age.

Recorded Mosaic commands use the canonical actionId overlay.mosaicRadar and
parameters {queryContentId, referenceContentIds, options}. The options object must
include k, window, step, minSimilarity, maxReferences and topN explicitly.
Reference content IDs are sorted, distinct and exclude the query. All selected
genomes must exist in context.bundle; their complete sequences are retained.
No current catalog or background selection supplies missing inputs. These steps
work with record, replay, replay-results and extract-result, including repeated
executions and analysis steps followed by navigation.

Protein structure commands consume a version-1 phage-explorer-protein-reference
snapshot. inspect-protein-reference checks its source identities, alignment and
observed coordinate mappings without computing distances or printing sequences.
analyze-protein-structure derives unweighted observed-column entropy and C-alpha
neighborhoods from those exact inputs. --protein selects a source protein ID;
the default is the declared CDS protein. --chain uses the mmCIF LABEL chain ID;
none explicitly requests alignment-only output. An omitted chain is chosen only
when the selected protein has a unique mapped chain. --cutoff is in Angstroms;
--min-separation applies only within the selected chain. Assembly scope includes
that chain's proximity to other supplied chains in the same validated assembly;
it never constructs missing chains, atoms or symmetry mates. Source protein,
label-sequence and author-residue positions remain distinct in exports.
Single-observation alignment columns have unavailable entropy, and missing
coordinates have unavailable geometry. These are finite-sample diversity and
C-alpha distances, not population conservation, SASA, docking or mutation effects.
No catalog is opened and the declared CDS is not checked against a current genome.
Use replay-experiment to recompute a saved protein-structure experiment; its TSV
export is the residue table. All analysis settings are resolved before dispatch.

replay-experiment accepts self/pairwise dot-plot, restriction-digest, portable
GC-skew v2, linear/circular exact-repeat-pairs, RNA maximum-pairing intervals,
attachment integration, declared prophage excision, mosaic reference-similarity, annotation-order synteny, aligned-DNA site compatibility, sourced spacer-comparison, reference protein-structure,
supplied protein-alignment diversity, aligned-codon dN/dS, abundance CLR/NMF,
complete genome and selected-region comparisons, alignment pangenomes (including captured CDS),
aligned-DNA and pangenome-backed neighbor-joining phylogenies, explicit outgroup
rooting, direct/linked temporal diagnostics and strict-clock dating, conditional
dated-tree skylines, direct
JC69/reversible and linked ancestral reconstruction, reference-codon adaptation
(count tables and source-backed corpora), Non-B DNA motifs,
plaque-count-growth, corrected-PFU growth, mechanistic growth fits and likelihood
profiles, measured inactivation and measured
epistasis-assay JSON. Measured epistasis TSV retains the supplied assay units,
scale, replicate design, source declarations and unavailable contrasts. Method-2
assays export both pairwise and third-order contrasts with an explicit order
column; the original method-1 pairwise table remains unchanged. Supplied
protein alignment TSV preserves every target residue, alignment column and missing
observation; aligned-codon, reference-codon, abundance, genome comparison,
pangenome and phylogeny replay
export complete JSON only. Rooted/temporal/dating/ancestral replay recomputes the
captured parent chain and retains the requested target record with complete
lineage; unavailable diagnostics and boundary fits stay unavailable. It does not
validate the root hypothesis or biological clock. Non-B DNA TSV retains all candidates and their exact
inclusive coordinates. A leading UTF-8 BOM is accepted while the report hashes
the submitted input text. Abundance
versions 1 and 2 retain their original complete-sample and missingness semantics.
Legacy accelerated GC-skew
v1 and sampled-repeat overview records are not relabeled as portable methods.
Aligned-site compatibility TSV contains every compared pair and original alignment
coordinates; use the alignment-compatibility command's sites export for excluded columns.
Synteny TSV exports every annotation-order block; JSON retains all input rows,
matrix cells, blocks, spans and limitations for the browser synteny workspace.
Region-comparison TSV retains original source identities, explicit interval strands,
every alignment run and mapped source coordinates. Skyline TSV retains every
conditional lineage-exposure group and its verified dating parent. Mechanistic
growth fits and likelihood profiles export complete JSON, including quantified
or censored observations, fixed initial infected cohorts, nonidentifiability and
unavailable uncertainty. Profile replay retains the profile itself and its
recomputed baseline identity; it never substitutes the simpler baseline fit.
These records may be produced by the terminal or
exported by the browser. Pairwise replay preserves both ordered row/Y and column/X
inputs, sampled coordinates and independent coverage. It recomputes embedded inputs/settings with the same core
methods and verifies all saved evidence, not just file checksums. No catalog,
external source lookup or current browser selection is needed. Unsupported
methods/versions and changed outputs are rejected. This is numerical reproducibility,
not source authentication or biological validation. --format requires --output;
json (default) retains full source sequences. Attachment integration and prophage
excision replay preserve every product, junction and source-coordinate map from
the embedded source declarations. They accept JSON or product FASTA output;
--format tsv is rejected before file creation. FASTA is supported only for these
two reconstruction methods. They reconstruct conditional sequence composition,
not recombinase activity or an integration/excision probability.
For other supported methods, TSV retains the method's complete evidence table;
spacer hits include protospacer/PAM bases, original attribution,
guide-oriented mismatches and wrapped coordinate segments. Neither format
anonymizes the evidence. The stdout report never includes raw sequences.

RNA replay preserves the saved forward-genome or CDS-transcript coordinate system,
interval, strand, complete model settings, structures and source coverage. JSON
retains the complete experiment; TSV exports every window, its source coordinates,
pair count, dimensionless pairing score, dot-bracket structure and pair positions.
Pairing scores are not thermodynamic energies or experimentally validated effects.
The original 6000-base interval and 100,000,000-candidate work limits still apply.

The JSON report goes to stdout only on success. --output exclusively creates the
command tape for record, or the freshly computed/successfully replayed analysis
for other commands; it never writes the report.
Command-tape replay retains the last analysis's real step identity even when later
navigation occurs. Existing files/symlinks are never
replaced. No analysis output is written if computation/verification fails.
A failed or interrupted final disk write may leave a partial NEW file.

Inputs are regular UTF-8 files of at most 10 MiB, with 128 commands, 10 repetitions
and 256 executions maximum. Timeout is 1–3600000 ms (default 300000), including
input reading and final output handling. --progress emits metadata-only JSON lines
to stderr. Exit codes: 0 success, 1 failure, 124 timeout, 130 SIGINT, 143 SIGTERM.
Exported analysis JSON contains private sequences. No network or shell commands.
`;
export type WorkflowCommand = { type: 'help' } | { type: 'list-enzymes' } | { type: 'mosaic-template' } | { type: 'stability-template' } | { type: 'growth-template'; version: 1 | 2 } |
  { type: 'inspect-signature'; input: string; contentIds: string[] | null; options: GenomicSignatureOptions; timeoutMs: number } |
  { type: 'analyze-signature'; input: string; contentIds: string[] | null; options: GenomicSignatureOptions;
    output?: string; outputFormat: 'json' | 'tsv' | 'matrix' | 'fasta'; timeoutMs: number } |
  { type: 'attachment-template' } | { type: 'excision-template' } |
  { type: 'analyze-attachment'; input: string; options: AttachmentOptions; output?: string;
    outputFormat: 'json' | 'fasta'; timeoutMs: number } |
  { type: 'analyze-excision'; input: string; options: AttachmentOptions; output?: string;
    outputFormat: 'json' | 'fasta'; timeoutMs: number } |
  { type: 'inspect-rna'; input: string; contentId: string | null; geneId: number | null; timeoutMs: number } |
  { type: 'analyze-rna'; input: string; contentId: string | null; geneId: number | null;
    start: number; end: number; strand: '+' | '-'; options: Required<RNAStructureOptions>;
    output?: string; outputFormat: 'json' | 'tsv'; timeoutMs: number } |
  { type: 'inspect-protein-reference'; input: string; timeoutMs: number } |
  { type: 'analyze-protein-structure'; input: string; options: ProteinStructureOptions; output?: string;
    outputFormat: 'json' | 'tsv'; section: 'residues' | 'contacts'; timeoutMs: number } |
  { type: 'inspect-mosaic'; input: string; timeoutMs: number } |
  { type: 'analyze-mosaic'; input: string; options: Required<MosaicRadarConfig>; output?: string;
    outputFormat: 'json' | 'tsv'; section: 'windows' | 'segments' | 'switches'; timeoutMs: number } |
  { type: 'fit-growth'; input: string; output?: string; outputFormat: 'json' | 'tsv'; timeoutMs: number } |
  { type: 'fit-pfu-growth'; input: string; output?: string; outputFormat: 'json' | 'tsv'; timeoutMs: number } |
  { type: 'fit-stability'; input: string; output?: string; outputFormat: 'json' | 'tsv'; timeoutMs: number } |
  { type: 'record'; input: string; output: string; timeoutMs: number; progress: boolean; allResults?: boolean } |
  { type: 'rebind-plan'; input: string; output: string; name: string; bindings: string; timeoutMs: number } |
  { type: 'replay-results'; input: string; output?: string; timeoutMs: number; progress: boolean } |
  { type: 'inspect-results'; input: string; timeoutMs: number } |
  { type: 'extract-result'; input: string; output: string; execution: number; timeoutMs: number } |
  { type: 'inspect'; input: string; timeoutMs: number } |
  { type: 'inspect-genomes'; input: string; timeoutMs: number } |
  { type: 'analyze-experiment'; input: string; contentId: string | null; analysis: TerminalAnalysis;
    output?: string; outputFormat: 'json' | 'tsv'; timeoutMs: number } |
  { type: 'replay'; input: string; repetitions: number; output?: string; timeoutMs: number; progress: boolean; allResults?: boolean } |
  { type: 'replay-experiment'; input: string; output?: string; outputFormat: 'json' | 'tsv' | 'fasta'; timeoutMs: number };
export function parseWorkflowCommand(args: readonly string[]): WorkflowCommand {
  if (args.length === 1 && ['help', '--help', '-h'].includes(args[0])) return { type: 'help' };
  if (args.length === 1 && args[0] === 'list-enzymes') return { type: 'list-enzymes' };
  if (args.length === 1 && args[0] === 'mosaic-template') return { type: 'mosaic-template' };
  if (args.length === 1 && args[0] === 'stability-template') return { type: 'stability-template' };
  if (args.length === 1 && (args[0] === 'attachment-template' || args[0] === 'excision-template')) return { type: args[0] };
  if (args[0] === 'growth-template') {
    if (args.length === 1) return { type: 'growth-template', version: 1 };
    if (args.length === 3 && args[1] === '--version' && (args[2] === '1' || args[2] === '2')) {
      return { type: 'growth-template', version: args[2] === '1' ? 1 : 2 };
    }
    throw new Error('Use growth-template with no options or exactly --version 1|2.');
  }
  const [type, ...rest] = args;
  if (type !== 'inspect' && type !== 'record' && type !== 'rebind-plan' && type !== 'replay' && type !== 'replay-results' && type !== 'inspect-results' && type !== 'extract-result' && type !== 'replay-experiment' && type !== 'inspect-genomes' && type !== 'analyze-experiment' && type !== 'inspect-mosaic' && type !== 'analyze-mosaic' && type !== 'inspect-protein-reference' && type !== 'analyze-protein-structure' && type !== 'fit-growth' && type !== 'fit-pfu-growth' && type !== 'fit-stability' && type !== 'inspect-rna' && type !== 'analyze-rna' && type !== 'analyze-attachment' && type !== 'analyze-excision' && type !== 'inspect-signature' && type !== 'analyze-signature') {
    throw new Error('Choose record, inspect, replay, replay-results, inspect-results, extract-result, replay-experiment, inspect-genomes, analyze-experiment, inspect-mosaic, analyze-mosaic, inspect-protein-reference, analyze-protein-structure, fit-growth, fit-pfu-growth, fit-stability, inspect-rna, analyze-rna, analyze-attachment, analyze-excision, inspect-signature or analyze-signature; see --help.');
  }
  const allowed = type === 'rebind-plan' ? ['--input', '--output', '--name', '--bindings', '--timeout-ms']
    : type === 'inspect-signature' ? ['--input', '--records', '--k', '--reverse-complement', '--components', '--max-iterations', '--tolerance', '--timeout-ms']
    : type === 'analyze-signature' ? ['--input', '--records', '--k', '--reverse-complement', '--components', '--max-iterations', '--tolerance', '--output', '--format', '--timeout-ms']
    : type === 'extract-result' ? ['--input', '--output', '--execution', '--timeout-ms']
    : type === 'analyze-attachment' || type === 'analyze-excision' ? ['--input', '--flank', '--output', '--format', '--timeout-ms']
    : type === 'inspect-rna' ? ['--input', '--record', '--gene', '--timeout-ms']
    : type === 'analyze-rna' ? ['--input', '--record', '--gene', '--start', '--end', '--strand', '--window', '--step', '--min-loop', '--wobble', '--synonymous', '--output', '--format', '--timeout-ms']
    : type === 'analyze-protein-structure' ? ['--input', '--output', '--format', '--section', '--protein', '--chain', '--cutoff', '--min-separation', '--contact-scope', '--timeout-ms']
    : type === 'analyze-mosaic' ? ['--input', '--output', '--format', '--section', '--k', '--window', '--step', '--min-similarity', '--max-references', '--top-n', '--timeout-ms']
    : type === 'record' || type === 'replay-results' ? ['--input', '--timeout-ms', '--output'] : type === 'inspect' || type === 'inspect-genomes' || type === 'inspect-results' || type === 'inspect-mosaic' || type === 'inspect-protein-reference' ? ['--input', '--timeout-ms'] : type === 'analyze-experiment'
    ? ['--input', '--timeout-ms', '--output', '--format', '--method', '--record', '--compare-record', '--bins', '--window', '--enzymes', '--topology', '--step', '--arm-length', '--max-gap', '--max-pairs',
      '--encoding', '--min-period', '--max-period', '--min-valid-pairs', '--candidate-threshold', '--max-top-periods', '--max-candidates'] : type === 'replay-experiment' || type === 'fit-growth' || type === 'fit-pfu-growth' || type === 'fit-stability'
    ? ['--input', '--timeout-ms', '--output', '--format'] : ['--input', '--timeout-ms', '--output', '--repetitions'];
  const values = new Map<string, string>(); let progress = false, allResults = false;
  for (let i = 0; i < rest.length;) {
    const key = rest[i++];
    if (key === '--progress' && (type === 'replay' || type === 'record' || type === 'replay-results')) {
      if (progress) throw new Error('Repeated --progress flag.'); progress = true; continue;
    }
    if (key === '--results' && (type === 'record' || type === 'replay')) {
      if (allResults) throw new Error('Repeated --results flag.'); allResults = true; continue;
    }
    if (!allowed.includes(key) || values.has(key)) throw new Error(`Unsupported or repeated option: ${key}`);
    const value = rest[i++];
    if (typeof value !== 'string' || !value.trim() || value.startsWith('--') || /[\u0000-\u001f\u007f-\u009f]/.test(value)) throw new Error(`Provide a value for ${key}.`);
    values.set(key, value);
  }
  const input = values.get('--input'); if (!input) throw new Error('Missing --input.');
  const integer = (key: string, fallback: number, maximum: number) => {
    const value = values.get(key); if (value === undefined) return fallback;
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > maximum) throw new Error(`${key} must be an integer from 1 to ${maximum}.`);
    return Number(value);
  };
  const timeoutMs = integer('--timeout-ms', 300000, 3600000);
  if (type === 'inspect-signature' || type === 'analyze-signature') {
    const contentIds = values.has('--records') ? values.get('--records')!.split(',').map(id => id.trim()).sort() : null;
    if (contentIds !== null && (contentIds.length < 3 || contentIds.length > 256 || new Set(contentIds).size !== contentIds.length
      || contentIds.some(id => !/^[a-f0-9]{64}$/.test(id)))) throw new Error('--records requires 3–256 distinct complete genome content IDs, separated by commas.');
    const reverseComplement = values.get('--reverse-complement') ?? 'true';
    if (reverseComplement !== 'true' && reverseComplement !== 'false') throw new Error('--reverse-complement must be true or false.');
    const options = resolveGenomicSignatureOptions({ k: integer('--k', 4, 6), includeReverseComplement: reverseComplement === 'true',
      numComponents: integer('--components', 3, 3), maxIterations: integer('--max-iterations', 100, 1000),
      tolerance: Number(values.get('--tolerance') ?? '1e-8') });
    if (type === 'inspect-signature') return { type, input, contentIds, options, timeoutMs };
    const outputFormat = values.get('--format') ?? 'json';
    if (outputFormat !== 'json' && outputFormat !== 'tsv' && outputFormat !== 'matrix' && outputFormat !== 'fasta') {
      throw new Error('--format must be json, tsv, matrix or fasta.');
    }
    if (values.has('--format') && !values.has('--output')) throw new Error('--format requires --output NEW_FILE.');
    return { type, input, contentIds, options, timeoutMs, outputFormat,
      ...(values.has('--output') ? { output: values.get('--output')! } : {}) };
  }
  if (type === 'rebind-plan') {
    const output = values.get('--output'), name = values.get('--name'), bindings = values.get('--bindings');
    if (!output || !name || !bindings) throw new Error('rebind-plan requires --name NEW_NAME, --bindings SOURCE_MAP.json and --output NEW_PLAN.json.');
    if (name.length > 120) throw new Error('The new recipe name must contain 1–120 printable characters.');
    return { type, input, output, name, bindings, timeoutMs };
  }
  if (allResults && !values.has('--output')) throw new Error('--results requires --output NEW_RESULTS.json.');
  if (type === 'replay-results') return { type, input, timeoutMs, progress,
    ...(values.has('--output') ? { output: values.get('--output')! } : {}) };
  if (type === 'extract-result') {
    const output = values.get('--output');
    if (!output || !values.has('--execution')) throw new Error('extract-result requires --execution NUMBER and --output NEW_ANALYSIS.json.');
    return { type, input, output, timeoutMs, execution: integer('--execution', 1, COMMAND_LIMITS.executions) };
  }
  if (type === 'record') {
    const output = values.get('--output');
    if (!output) throw new Error('record requires --output NEW_WORKFLOW.json; authoring never replaces the plan.');
    return { type, input, output, timeoutMs, progress, ...(allResults ? { allResults: true } : {}) };
  }
  if (type === 'inspect' || type === 'inspect-genomes' || type === 'inspect-results' || type === 'inspect-mosaic' || type === 'inspect-protein-reference') return { type, input, timeoutMs };
  if (type === 'analyze-attachment' || type === 'analyze-excision') {
    const outputFormat = values.get('--format') ?? 'json', flank = values.get('--flank');
    if (outputFormat !== 'json' && outputFormat !== 'fasta') throw new Error('Attachment/excision --format must be json or fasta.');
    if (values.has('--format') && !values.has('--output')) throw new Error('--format requires --output NEW_FILE.');
    if (flank !== undefined && !/^(?:0|[1-9]\d*)$/.test(flank)) throw new Error('--flank must be an integer from 0 to 1000.');
    const options = resolveAttachmentOptions(flank === undefined ? {} : { flankLength: Number(flank) });
    return { type, input, timeoutMs, options, outputFormat,
      ...(values.has('--output') ? { output: values.get('--output')! } : {}) };
  }
  if (type === 'inspect-rna' || type === 'analyze-rna') {
    const contentId = values.get('--record') ?? null;
    if (contentId !== null && !/^[a-f0-9]{64}$/.test(contentId)) throw new Error('--record requires a complete content ID from inspect-rna.');
    const geneId = values.has('--gene') ? integer('--gene', 1, Number.MAX_SAFE_INTEGER) : null;
    if (type === 'inspect-rna') return { type, input, timeoutMs, contentId, geneId };
    if (!values.has('--start') || !values.has('--end')) throw new Error('analyze-rna requires --start and --end as 1-based inclusive positions.');
    const strand = values.get('--strand');
    if (strand !== '+' && strand !== '-') throw new Error('analyze-rna requires --strand +|-; CDS intervals use + transcript order.');
    const startText = values.get('--start')!, endText = values.get('--end')!;
    const interval = parseRNAInterval(startText, endText, GENOME_IMPORT_LIMITS.bases, geneId !== null);
    const boolean = (key: string, fallback: boolean) => {
      const value = values.get(key);
      if (value === undefined) return fallback;
      if (value !== 'true' && value !== 'false') throw new Error(key + ' must be true or false.');
      return value === 'true';
    };
    const minLoop = values.get('--min-loop');
    if (minLoop !== undefined && !/^(?:0|[1-9]\d*)$/.test(minLoop)) throw new Error('--min-loop must be an integer from 0 to 30.');
    const length = interval.end - interval.start;
    const options = resolveRNAStructureOptions({
      windowSize: integer('--window', Math.min(geneId === null ? 120 : 60, length), RNA_STRUCTURE_LIMITS.foldBases),
      stepSize: integer('--step', Math.min(geneId === null ? 30 : 15, length), RNA_STRUCTURE_LIMITS.sequenceBases),
      minLoopSize: minLoop === undefined ? 3 : Number(minLoop), allowWobble: boolean('--wobble', true),
      includeSynonymousStress: boolean('--synonymous', false), frame: 0,
    });
    const outputFormat = values.get('--format') ?? 'json';
    if (outputFormat !== 'json' && outputFormat !== 'tsv') throw new Error('--format must be json or tsv.');
    if (values.has('--format') && !values.has('--output')) throw new Error('--format requires --output NEW_FILE.');
    const request = { type, content: '', contentId, geneId, ...interval, strand, options };
    validateTerminalResearchRequest(request);
    return { type, input, timeoutMs, contentId, geneId, ...interval, strand, options, outputFormat,
      ...(values.has('--output') ? { output: values.get('--output')! } : {}) };
  }
  if (type === 'analyze-protein-structure') {
    const outputFormat = values.get('--format') ?? 'json', section = values.get('--section') ?? 'residues';
    if (outputFormat !== 'json' && outputFormat !== 'tsv') throw new Error('--format must be json or tsv.');
    if (section !== 'residues' && section !== 'contacts') throw new Error('--section must be residues or contacts.');
    if ((values.has('--format') || values.has('--section')) && !values.has('--output')) throw new Error('--format and --section require --output NEW_FILE.');
    if (values.has('--section') && outputFormat !== 'tsv') throw new Error('--section selects a TSV table; use --format tsv.');
    const contactScope = values.get('--contact-scope');
    if (contactScope !== undefined && contactScope !== 'chain' && contactScope !== 'assembly') throw new Error('--contact-scope must be chain or assembly.');
    const cutoff = values.get('--cutoff');
    if (cutoff !== undefined && (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(cutoff) || !Number.isFinite(Number(cutoff)) || Number(cutoff) <= 0 || Number(cutoff) > 30)) {
      throw new Error('--cutoff must be a positive finite decimal distance of at most 30 Angstroms.');
    }
    const separation = values.get('--min-separation');
    const options: ProteinStructureOptions = {
      ...(values.has('--protein') ? { proteinId: values.get('--protein')! } : {}),
      ...(values.has('--chain') ? { chainLabelAsymId: values.get('--chain') === 'none' ? null : values.get('--chain')! } : {}),
      ...(contactScope === undefined ? {} : { contactScope }),
      ...(cutoff === undefined ? {} : { contactCutoffAngstrom: Number(cutoff) }),
      ...(separation === undefined ? {} : { minSequenceSeparation: integer('--min-separation', 3, 10000) }),
    };
    return { type, input, timeoutMs, options, outputFormat, section,
      ...(values.has('--output') ? { output: values.get('--output')! } : {}) };
  }
  if (type === 'analyze-mosaic') {
    const outputFormat = values.get('--format') ?? 'json', section = values.get('--section') ?? 'windows';
    if (outputFormat !== 'json' && outputFormat !== 'tsv') throw new Error('--format must be json or tsv.');
    if (!['windows', 'segments', 'switches'].includes(section)) throw new Error('--section must be windows, segments or switches.');
    if ((values.has('--format') || values.has('--section')) && !values.has('--output')) throw new Error('--format and --section require --output NEW_FILE.');
    if (values.has('--section') && outputFormat !== 'tsv') throw new Error('--section selects a TSV table; use --format tsv.');
    const similarity = values.get('--min-similarity');
    if (similarity !== undefined && !/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(similarity)) throw new Error('--min-similarity must be a decimal from 0 to 1.');
    const options = resolveMosaicRadarConfig({
      ...(values.has('--k') ? { k: integer('--k', 5, 16) } : {}),
      ...(values.has('--window') ? { window: integer('--window', 2000, 5000000) } : {}),
      ...(values.has('--step') ? { step: integer('--step', 1000, 5000000) } : {}),
      ...(similarity === undefined ? {} : { minSimilarity: Number(similarity) }),
      ...(values.has('--max-references') ? { maxReferences: integer('--max-references', 30, 30) } : {}),
      ...(values.has('--top-n') ? { topN: integer('--top-n', 3, 30) } : {}),
    });
    return { type, input, timeoutMs, options, outputFormat, section: section as 'windows' | 'segments' | 'switches',
      ...(values.has('--output') ? { output: values.get('--output')! } : {}) };
  }
  if (type === 'replay-experiment') {
    const outputFormat = values.get('--format') ?? 'json';
    if (outputFormat !== 'json' && outputFormat !== 'tsv' && outputFormat !== 'fasta') throw new Error('--format must be json, tsv or fasta.');
    if (values.has('--format') && !values.has('--output')) throw new Error('--format requires --output NEW_FILE.');
    return { type, input, timeoutMs, outputFormat, ...(values.has('--output') ? { output: values.get('--output')! } : {}) };
  }
  if (type === 'analyze-experiment' || type === 'fit-growth' || type === 'fit-pfu-growth' || type === 'fit-stability') {
    const outputFormat = values.get('--format') ?? 'json';
    if (outputFormat !== 'json' && outputFormat !== 'tsv') throw new Error('--format must be json or tsv.');
    if (values.has('--format') && !values.has('--output')) throw new Error('--format requires --output NEW_FILE.');
    if (type === 'analyze-experiment') {
      const method = values.get('--method');
      if (method !== 'dot-plot' && method !== 'pairwise-dot-plot' && method !== 'restriction-digest' && method !== 'gc-skew' && method !== 'exact-repeats' && method !== 'periodicity' && method !== 'annotated-codon-bias') {
        throw new Error('Choose --method dot-plot, pairwise-dot-plot, restriction-digest, gc-skew, exact-repeats, periodicity or annotated-codon-bias.');
      }
      const contentId = values.get('--record') ?? null;
      if (contentId !== null && !/^[a-f0-9]{64}$/.test(contentId)) throw new Error('--record requires a complete content ID from inspect-genomes.');
      let analysis: TerminalAnalysis;
      const methodFlags: Record<TerminalAnalysis['method'], readonly string[]> = {
        'annotated-codon-bias': [],
        'dot-plot': ['--bins', '--window'], 'pairwise-dot-plot': ['--compare-record', '--bins', '--window'],
        'restriction-digest': ['--enzymes', '--topology'], 'gc-skew': ['--window', '--step'],
        'exact-repeats': ['--arm-length', '--max-gap', '--max-pairs', '--topology'],
        'periodicity': ['--encoding', '--window', '--step', '--min-period', '--max-period', '--min-valid-pairs', '--candidate-threshold', '--max-top-periods', '--max-candidates'],
      };
      for (const key of ['--compare-record', '--bins', '--window', '--enzymes', '--topology', '--step', '--arm-length', '--max-gap', '--max-pairs',
        '--encoding', '--min-period', '--max-period', '--min-valid-pairs', '--candidate-threshold', '--max-top-periods', '--max-candidates']) {
        if (values.has(key) && !methodFlags[method].includes(key)) throw new Error(`${key} is not an option for ${method}.`);
      }
      if (method !== 'pairwise-dot-plot' && values.has('--compare-record')) throw new Error('--compare-record is only valid for pairwise-dot-plot.');
      if (method === 'pairwise-dot-plot') {
        if (values.has('--enzymes') || values.has('--topology')) throw new Error('Enzymes and topology are restriction-digest options, not dot-plot options.');
        const columnContentId = values.get('--compare-record');
        if (contentId === null || typeof columnContentId !== 'string' || !/^[a-f0-9]{64}$/.test(columnContentId)) {
          throw new Error('Pairwise analysis requires --record ROW_CONTENT_ID and --compare-record COLUMN_CONTENT_ID from inspect-genomes.');
        }
        analysis = { method, columnContentId, bins: integer('--bins', 120, 200),
          window: values.has('--window') ? integer('--window', 1, 5000000) : null };
      } else if (method === 'dot-plot') {
        if (values.has('--enzymes') || values.has('--topology')) throw new Error('Enzymes and topology are restriction-digest options, not dot-plot options.');
        analysis = { method, bins: integer('--bins', 120, 200), window: values.has('--window') ? integer('--window', 1, 5000000) : null };
      } else if (method === 'annotated-codon-bias') {
        analysis = { method };
      } else if (method === 'periodicity') {
        const cap = values.get('--max-candidates'), threshold = values.get('--candidate-threshold');
        if (cap !== undefined && (!/^(0|[1-9]\d*)$/.test(cap) || !Number.isSafeInteger(Number(cap)) || Number(cap) > 1000)) {
          throw new Error('--max-candidates must be an integer from 0 to 1000.');
        }
        if (threshold !== undefined && !/^(?:0|1|0?\.\d+|1\.0+)$/.test(threshold)) {
          throw new Error('--candidate-threshold must be a decimal from 0 to 1.');
        }
        analysis = { method, ...resolvePeriodicityOptions({
          ...(values.has('--encoding') ? { encoding: values.get('--encoding') } : {}),
          ...(values.has('--window') ? { windowSize: integer('--window', 2048, PERIODICITY_LIMITS.windowBases) } : {}),
          ...(values.has('--step') ? { stepSize: integer('--step', 512, PERIODICITY_LIMITS.sequenceBases) } : {}),
          ...(values.has('--min-period') ? { minPeriod: integer('--min-period', 2, PERIODICITY_LIMITS.windowBases - 1) } : {}),
          ...(values.has('--max-period') ? { maxPeriod: integer('--max-period', 80, PERIODICITY_LIMITS.windowBases - 1) } : {}),
          ...(values.has('--min-valid-pairs') ? { minValidPairs: integer('--min-valid-pairs', 128, PERIODICITY_LIMITS.windowBases - 1) } : {}),
          ...(values.has('--max-top-periods') ? { maxTopPeriods: integer('--max-top-periods', 10, 1000) } : {}),
          ...(threshold === undefined ? {} : { candidateThreshold: Number(threshold) }),
          ...(cap === undefined ? {} : { maxCandidates: Number(cap) }),
        }) };
      } else if (method === 'gc-skew') {
        analysis = { method, ...resolveGCSkewOptions({
          ...(values.has('--window') ? { windowSize: integer('--window', 500, 1000000) } : {}),
          ...(values.has('--step') ? { stepSize: integer('--step', 1, 5000000) } : {}),
        }) };
      } else if (method === 'exact-repeats') {
        const topology = values.get('--topology');
        if (topology !== 'linear' && topology !== 'circular') throw new Error('Exact repeats require --topology linear|circular.');
        const gap = values.get('--max-gap');
        if (gap !== undefined && (!/^(0|[1-9]\d*)$/.test(gap) || !Number.isSafeInteger(Number(gap)) || Number(gap) > 100000)) {
          throw new Error('--max-gap must be an integer from 0 to 100000.');
        }
        analysis = { method, ...resolveExactRepeatOptions({
          ...(values.has('--arm-length') ? { armLength: integer('--arm-length', 8, 256) } : {}),
          ...(gap === undefined ? {} : { maxGap: Number(gap) }),
          ...(values.has('--max-pairs') ? { maxPairs: integer('--max-pairs', 2000, 20000) } : {}), topology,
        }), topology };
      } else {
        if (values.has('--bins') || values.has('--window')) throw new Error('Bins and window are dot-plot options, not restriction-digest options.');
        const enzymes = values.get('--enzymes'), topology = values.get('--topology');
        if (enzymes === undefined || (topology !== 'linear' && topology !== 'circular')) {
          throw new Error('Restriction analysis requires --enzymes NAMES|none and --topology linear|circular.');
        }
        analysis = { method, enzymes: enzymes === 'none' ? [] : enzymes.split(',').map(name => name.trim()), topology };
      }
      validateTerminalAnalysis(analysis);
      return { type, input, timeoutMs, contentId, analysis, outputFormat,
        ...(values.has('--output') ? { output: values.get('--output')! } : {}) };
    }
    return { type, input, timeoutMs, outputFormat, ...(values.has('--output') ? { output: values.get('--output')! } : {}) };
  }
  return { type, input, timeoutMs, progress, repetitions: integer('--repetitions', 1, COMMAND_LIMITS.repetitions),
    ...(allResults ? { allResults: true } : {}),
    ...(values.has('--output') ? { output: values.get('--output')! } : {}) };
}
function abort(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException('Research workflow cancelled.', 'AbortError');
}
export type TerminalWorker = Pick<Worker, 'on' | 'once' | 'off' | 'postMessage' | 'terminate'>;
export interface WorkflowRuntime {
  signal?: AbortSignal;
  onProgress?: (progress: ReplayProgress) => void;
  createWorker?: () => TerminalWorker;
}

/** Bind a newly authored tape to every submitted command and reported output.
 * This is transport/identity validation, not another numerical executor.
 */
function recordingMatches(value: Extract<TerminalResearchResult, { type: 'recorded' }>,
  plan: CommandPlan, planSha256: string, completed: number): boolean {
  const report = value.report, total = plan.commands.length;
  if (!report || report.format !== 'phage-explorer-workflow-recording' || report.version !== 1
    || report.headless !== true || 'verified' in report || report.name !== plan.name || report.planSha256 !== planSha256
    || completed !== total || total < 1 || report.completed !== total || !Array.isArray(report.steps)
    || report.steps.length !== total || typeof value.tapeJson !== 'string'
    || report.tapeSha256 !== createHash('sha256').update(value.tapeJson, 'utf8').digest('hex')) return false;
  const tape = parseCommandTape(value.tapeJson);
  if (tape.name !== plan.name || !commandValuesEqual(tape.context, plan.context) || tape.commands.length !== total) return false;
  for (let i = 0; i < total; i++) {
    const command = tape.commands[i], planned = plan.commands[i], step = report.steps[i];
    if (!step || command.actionId !== planned.actionId || !commandValuesEqual(command.parameters, planned.parameters)
      || step.execution !== i + 1 || step.step !== i + 1 || step.iteration !== 1 || step.actionId !== planned.actionId) return false;
    if (step.analysis !== null) {
      if (!step.analysis || !/^[a-f0-9]{64}$/.test(step.analysis.cacheKey) || !/^[a-f0-9]{64}$/.test(step.analysis.resultId)
        || !commandValuesEqual(command.expected, step.analysis)) return false;
    } else {
      const expected = command.expected;
      if (!expected || typeof expected !== 'object' || Array.isArray(expected)
        || Object.keys(expected).sort().join('|') !== 'sequenceSha256|view'
        || typeof expected.sequenceSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(expected.sequenceSha256)
        || !commandValuesEqual(expected.view, step.view)) return false;
    }
  }
  let last: number | null = null;
  for (const step of report.steps) if (step.analysis !== null) last = step.execution;
  return report.lastAnalysisExecution === last && commandValuesEqual(report.finalView, report.steps[total - 1].view);
}

type CompleteResultReply = Extract<TerminalResearchResult, { type: 'recorded' | 'replayed' | 'results-replayed' }>;
/** Validate every returned record and execution before opening an output file.
 * Numerical recomputation belongs to the isolated worker, not this transport check.
 */
async function checkCompleteResults(value: CompleteResultReply, tapeJson: string, repetitions: number,
  signal: AbortSignal, saved?: WorkflowResults): Promise<void> {
  const text = value.type === 'results-replayed' ? value.archiveJson : value.allResultsJson;
  if (typeof text !== 'string') throw new Error('The complete workflow results were not returned.');
  const archive = await parseWorkflowResults(text, signal);
  abort(signal);
  if (archive.tapeJson !== tapeJson || archive.repetitions !== repetitions
    || saved !== undefined && !commandValuesEqual(archive, saved)) throw new Error('Complete results differ from the submitted workflow.');
  const index = workflowResultIndex(tapeJson, repetitions), tape = parseCommandTape(tapeJson), report = value.report;
  if (!report || report.version !== 1 || report.headless !== true || report.name !== tape.name
    || report.tapeSha256 !== createHash('sha256').update(tapeJson, 'utf8').digest('hex')
    || report.completed !== index.length || !Array.isArray(report.steps) || report.steps.length !== index.length) {
    throw new Error('Complete results differ from their execution report.');
  }
  let lastAnalysisExecution: number | null = null;
  for (let i = 0; i < index.length; i++) {
    const step = report.steps[i], expected = index[i];
    if (!step || !commandValuesEqual({ execution: step.execution, iteration: step.iteration,
      step: step.step, actionId: step.actionId, analysis: step.analysis }, expected)) {
      throw new Error(`Complete result execution ${i + 1} differs from the recorded analysis.`);
    }
    if (expected.analysis) lastAnalysisExecution = i + 1;
    else {
      const output = tape.commands[expected.step - 1].expected as { view: unknown };
      if (!commandValuesEqual(step.view, output.view)) throw new Error('Navigation output differs from the recorded view.');
    }
  }
  if (report.lastAnalysisExecution !== lastAnalysisExecution
    || !commandValuesEqual(report.finalView, report.steps[index.length - 1].view)) {
    throw new Error('Complete workflow results have an incorrect final analysis or view.');
  }
}

/** Each invocation owns exactly one worker; a late message cannot settle it twice.
 * Worker exit without a result is an error, including a zero exit code.
 */
export async function runTerminalResearchWorker(request: TerminalResearchRequest, signal: AbortSignal,
  onProgress: (progress: ReplayProgress) => void = () => {},
  createWorker: () => TerminalWorker = () => new Worker(new URL(
    typeof PHAGE_RESEARCH_WORKER === 'string' ? PHAGE_RESEARCH_WORKER : '../packages/tui/src/research-replay.worker.ts', import.meta.url))): Promise<TerminalResearchResult> {
  abort(signal);
  validateTerminalResearchRequest(request);
  const submitted = structuredClone(request);
  const repeatSource = submitted.type === 'analyze-exact-repeat-source' ? parseTerminalExactRepeatSource(submitted.content) : null;
  const compositionInput = submitted.type === 'analyze-hgt' ? parseCompositionIslandInput(submitted.content) : null;
  const plan = submitted.type === 'record' ? parseCommandPlan(submitted.content) : null;
  const saved = submitted.type === 'replay-experiment' ? await parseAnalysisRecord(submitted.content.replace(/^\uFEFF/, '')) : null;
  const signaturePrepared = submitted.type === 'inspect-signature' || submitted.type === 'analyze-signature'
    ? await prepareTerminalGenomicSignature(submitted, signal) : null;
  const rnaPrepared = submitted.type === 'inspect-rna' || submitted.type === 'analyze-rna' ? await prepareTerminalRNA(submitted, signal) : null;
  const periodicityPrepared = submitted.type === 'analyze-experiment' && submitted.analysis.method === 'periodicity'
    ? await prepareTerminalPeriodicity(submitted, signal) : null;
  const annotatedCodonPrepared = submitted.type === 'analyze-experiment' && submitted.analysis.method === 'annotated-codon-bias'
    ? await prepareTerminalAnnotatedCodonBias(submitted, signal) : null;
  const stabilityInput = submitted.type === 'fit-stability' ? parseInactivationInput(submitted.content) : null;
  const attachmentInput = submitted.type === 'analyze-attachment' || submitted.type === 'analyze-excision'
    ? parseTerminalAttachmentInput(submitted) : null;
  const mosaicDataset = submitted.type === 'inspect-mosaic' || submitted.type === 'analyze-mosaic'
    ? parseMosaicDataset(submitted.content) : null;
  const proteinReference = submitted.type === 'inspect-protein-reference' || submitted.type === 'analyze-protein-structure'
    ? await parseProteinReferenceBundle(JSON.parse(submitted.content)) : null;
  const proteinOptions = submitted.type === 'analyze-protein-structure' && proteinReference
    ? resolveProteinStructureOptions(proteinReference, submitted.options) : null;
  if (submitted.type === 'analyze-protein-structure' && proteinOptions) submitted.options = proteinOptions;
  const archive = submitted.type === 'replay-results' || submitted.type === 'inspect-results' || submitted.type === 'extract-result'
    ? await parseWorkflowResults(submitted.content, signal)
    .catch(cause => { abort(signal); throw cause; }) : null;
  // Resolve extraction before allocation so navigation and invalid selection
  // cannot accidentally fall back to the last analysis in a worker response.
  const extracted = archive && submitted.type === 'extract-result'
    ? terminalResultExtraction(archive, createHash('sha256').update(submitted.content, 'utf8').digest('hex'), submitted.execution) : null;
  abort(signal);
  return new Promise((resolve, reject) => {
    abort(signal);
    const tape = archive ? parseCommandTape(archive.tapeJson)
      : submitted.type === 'inspect' || submitted.type === 'replay' ? parseCommandTape(submitted.content) : null;
    const total = archive ? tape!.commands.length * archive.repetitions
      : submitted.type === 'replay' ? tape!.commands.length * submitted.repetitions : plan?.commands.length ?? 0;
    const tapeSha256 = createHash('sha256').update(submitted.content, 'utf8').digest('hex');
    const worker = createWorker();
    let completed = 0;
    let done = false, validating = false;
    const finish = (result?: TerminalResearchResult, cause?: unknown) => {
      if (done) return; done = true;
      signal.removeEventListener('abort', cancelled);
      worker.off('message', message); worker.off('messageerror', messageError);
      // Keep error/exit handlers until actual exit, avoiding unhandled late errors.
      try { void worker.terminate().catch(() => {}); } catch { /* Settlement must not depend on teardown. */ }
      if (cause !== undefined) reject(cause); else resolve(result!);
    };
    const cancelled = () => {
      try { abort(signal); } catch (cause) { finish(undefined, cause); }
    };
    const error = (cause: Error) => finish(undefined, cause);
    const messageError = () => finish(undefined, new Error('Terminal research response could not be decoded.'));
    const exit = (code: number) => {
      // The one-shot worker closes its port after sending. Hash validation can
      // outlive that normal exit; it still obeys the parent's cancellation timer.
      if (code !== 0 || !validating) finish(undefined, new Error(`Terminal research worker exited (${code}) before returning a result.`));
      worker.off('error', error);
    };
    const acceptComplete = (value: CompleteResultReply, tapeJson: string, repetitions: number, savedResults?: WorkflowResults) => {
      validating = true;
      void checkCompleteResults(value, tapeJson, repetitions, signal, savedResults)
        .then(() => { abort(signal); finish(value); })
        .catch(cause => finish(undefined, cause));
    };
    const message = (value: TerminalResearchMessage) => {
      if (done || validating) return;
      try {
        abort(signal);
        if (value?.type === 'progress' && (submitted.type === 'replay' || submitted.type === 'record' || submitted.type === 'replay-results')) {
          const p = value.progress;
          if (!p || !['inputs', 'commands'].includes(p.phase) || !Number.isSafeInteger(p.completed) || !Number.isSafeInteger(p.total)
            || p.total !== total || p.total > COMMAND_LIMITS.executions || p.completed < completed || p.completed > completed + 1 || p.completed > p.total
            || !(p.actionId === null || typeof p.actionId === 'string')) throw new Error('Invalid terminal replay progress.');
          completed = p.completed;
          onProgress({ phase: p.phase, completed, total, actionId: p.actionId }); abort(signal); return;
        }
        if (value?.type === 'error' && typeof value.message === 'string') { finish(undefined, new Error(value.message)); return; }
        if (value?.type === 'rna-inspected' && submitted.type === 'inspect-rna' && rnaPrepared
          && commandValuesEqual(value.report, rnaPrepared.inspection)) finish(value);
        else if (value?.type === 'exact-repeats-analyzed' && submitted.type === 'analyze-exact-repeat-source' && repeatSource
          && value.inputFileSha256 === tapeSha256 && value.requestSha256 === terminalExactRepeatRequestSha256(submitted)
          && typeof value.recordJson === 'string' && new TextEncoder().encode(value.recordJson).length <= COMMAND_LIMITS.bytes) {
          validating = true;
          void parseAnalysisRecord(value.recordJson).then(record => {
            abort(signal);
            if (!terminalExactRepeatRecordMatches(record, repeatSource, submitted.options)) {
              throw new Error('Exact repeat output differs from the captured sequence, settings or bounded result structure.');
            }
            finish(value);
          }).catch(cause => finish(undefined, cause));
        }
        else if (value?.type === 'hgt-analyzed' && submitted.type === 'analyze-hgt' && compositionInput
          && value.inputFileSha256 === tapeSha256 && value.requestSha256 === terminalHGTRequestSha256(submitted)
          && typeof value.recordJson === 'string' && new TextEncoder().encode(value.recordJson).length <= COMMAND_LIMITS.bytes) {
          validating = true;
          void parseAnalysisRecord(value.recordJson).then(record => {
            abort(signal);
            const sources = [compositionInput.dataset.query, ...compositionInput.dataset.references];
            const source = sources.some(item => item.source === 'demo') ? 'demo' : sources.some(item => item.source === 'local') ? 'local'
              : sources.every(item => item.source === 'catalog') ? 'catalog' : 'external';
            if (!commandValuesEqual(record.method, COMPOSITION_ISLAND_METHOD) || record.seed !== null
              || !commandValuesEqual(record.parameters, resolveHGTOptions(submitted.options))
              || record.inputs.length !== 1 || record.inputs[0].id !== 'composition-input'
              || record.inputs[0].source !== source || record.inputs[0].accession !== compositionInput.dataset.query.accession
              || !commandValuesEqual(record.inputs[0].data, compositionInput)) {
              throw new Error('Composition-island output differs from the captured query, references, annotations or settings.');
            }
            compositionIslandResultFromRecord(record);
            abort(signal); finish(value);
          }).catch(cause => finish(undefined, cause));
        }
        else if (value?.type === 'attachment-analyzed' && (submitted.type === 'analyze-attachment' || submitted.type === 'analyze-excision')
          && attachmentInput && value.inputFileSha256 === tapeSha256 && value.requestSha256 === terminalAttachmentRequestSha256(submitted)
          && typeof value.recordJson === 'string' && new TextEncoder().encode(value.recordJson).length <= COMMAND_LIMITS.bytes) {
          validating = true;
          void parseAnalysisRecord(value.recordJson).then(record => {
            abort(signal);
            if (!terminalAttachmentRecordMatches(record, attachmentInput, submitted.options)) {
              throw new Error('Attachment/excision output differs from the submitted bases, sites, provenance or settings.');
            }
            finish(value);
          }).catch(cause => finish(undefined, cause));
        }
        else if (value?.type === 'signature-inspected' && submitted.type === 'inspect-signature' && signaturePrepared
          && commandValuesEqual(value.report, signaturePrepared.inspection)) finish(value);
        else if (value?.type === 'signature-analyzed' && submitted.type === 'analyze-signature' && signaturePrepared
          && value.inputFileSha256 === tapeSha256 && value.requestSha256 === terminalGenomicSignatureRequestSha256(submitted)
          && typeof value.recordJson === 'string' && new TextEncoder().encode(value.recordJson).length <= COMMAND_LIMITS.bytes
          && (submitted.outputFormat === 'none' ? value.exportText === null
            : typeof value.exportText === 'string' && value.exportText.length > 0 && new TextEncoder().encode(value.exportText).length <= COMMAND_LIMITS.bytes
              && (submitted.outputFormat !== 'json' || value.exportText === value.recordJson))) {
          validating = true;
          void parseAnalysisRecord(value.recordJson, { methodId: GENOMIC_SIGNATURE_METHOD.id, methodVersion: GENOMIC_SIGNATURE_METHOD.version })
            .then(async record => {
              abort(signal);
              const { researchGenomicSignatureRecordMatches } = await import('../packages/web/src/keyboard/ResearchWorkflow');
              abort(signal);
              if (!researchGenomicSignatureRecordMatches(record, signaturePrepared.sources, submitted.options)) {
                throw new Error('Genomic signature output differs from the exact selected cohort, source metadata or effective settings.');
              }
              if (terminalGenomicSignatureExport(record, signaturePrepared.sources, submitted.options, submitted.outputFormat) !== value.exportText) {
                throw new Error('Genomic signature export differs from its complete worker record.');
              }
              finish(value);
            }).catch(cause => finish(undefined, cause));
        }
        else if (value?.type === 'rna-analyzed' && submitted.type === 'analyze-rna' && rnaPrepared?.analysisRequest
          && value.inputFileSha256 === tapeSha256 && value.requestSha256 === terminalRNARequestSha256(submitted)
          && commandValuesEqual(value.genome, rnaPrepared.inspection.genome)
          && typeof value.recordJson === 'string' && new TextEncoder().encode(value.recordJson).length <= COMMAND_LIMITS.bytes) {
          validating = true;
          void parseRNAStructureRecord(value.recordJson, signal).then(({ request }) => {
            abort(signal);
            if (!commandValuesEqual(request, rnaPrepared.analysisRequest!)) {
              throw new Error('RNA output differs from the selected genome/CDS interval, annotation, strand or settings.');
            }
            finish(value);
          }).catch(cause => finish(undefined, cause));
        }
        else if (value?.type === 'growth-fitted' && (submitted.type === 'fit-growth' || submitted.type === 'fit-pfu-growth') && value.inputFileSha256 === tapeSha256
          && typeof value.recordJson === 'string' && new TextEncoder().encode(value.recordJson).length <= COMMAND_LIMITS.bytes) finish(value);
        else if (value?.type === 'stability-fitted' && submitted.type === 'fit-stability' && stabilityInput
          && value.inputFileSha256 === tapeSha256 && typeof value.recordJson === 'string'
          && new TextEncoder().encode(value.recordJson).length <= COMMAND_LIMITS.bytes) {
          validating = true;
          void parseAnalysisRecord(value.recordJson, { methodId: INACTIVATION_METHOD.id, methodVersion: INACTIVATION_METHOD.version })
            .then(record => {
              abort(signal);
              if (!commandValuesEqual(record.method, INACTIVATION_METHOD) || record.inputs.length !== 1
                || record.inputs[0].id !== 'experiment' || record.inputs[0].data !== submitted.content || record.inputs[0].accession !== null
                || record.inputs[0].source !== (stabilityInput.provenance.kind === 'synthetic' ? 'demo' : 'local')
                || !commandValuesEqual(record.parameters, stabilityInput.options) || record.seed !== null
                || !record.fields.fit || !record.fields.plates) {
                throw new Error('Inactivation output differs from the submitted measurements, source or settings.');
              }
              finish(value);
            }).catch(cause => finish(undefined, cause));
        }
        else if (value?.type === 'mosaic-inspected' && submitted.type === 'inspect-mosaic' && mosaicDataset
          && commandValuesEqual(value.report, terminalMosaicInspection(mosaicDataset, tapeSha256))) finish(value);
        else if (value?.type === 'protein-reference-inspected' && submitted.type === 'inspect-protein-reference' && proteinReference
          && commandValuesEqual(value.report, terminalProteinReferenceInspection(proteinReference, tapeSha256))) finish(value);
        else if (value?.type === 'protein-structure-analyzed' && submitted.type === 'analyze-protein-structure' && proteinReference && proteinOptions
          && value.inputFileSha256 === tapeSha256 && value.requestSha256 === terminalProteinStructureRequestSha256({ content: submitted.content, options: proteinOptions })
          && typeof value.recordJson === 'string' && new TextEncoder().encode(value.recordJson).length <= COMMAND_LIMITS.bytes) {
          validating = true;
          void parseAnalysisRecord(value.recordJson, { methodId: PROTEIN_STRUCTURE_METHOD.id, methodVersion: PROTEIN_STRUCTURE_METHOD.version })
            .then(record => {
              abort(signal);
              const selectedProtein = proteinReference.proteins.find(protein => protein.id === proteinOptions.proteinId)!;
              if (!commandValuesEqual(record.method, PROTEIN_STRUCTURE_METHOD) || !commandValuesEqual(record.parameters, proteinOptions)
                || record.seed !== null || record.inputs.length !== 1 || record.inputs[0].id !== 'reference'
                || record.inputs[0].source !== 'external' || record.inputs[0].accession !== selectedProtein.accession
                || !commandValuesEqual(record.inputs[0].data, proteinReference)) {
                throw new Error('Protein structure output differs from the submitted reference snapshot or effective settings.');
              }
              proteinStructureResultFromRecord(record);
              finish(value);
            }).catch(cause => finish(undefined, cause));
        }
        else if (value?.type === 'mosaic-analyzed' && submitted.type === 'analyze-mosaic' && mosaicDataset
          && value.inputFileSha256 === tapeSha256 && value.requestSha256 === terminalMosaicRequestSha256(submitted)
          && typeof value.recordJson === 'string' && new TextEncoder().encode(value.recordJson).length <= COMMAND_LIMITS.bytes) {
          validating = true;
          void parseAnalysisRecord(value.recordJson, { methodId: MOSAIC_METHOD.id, methodVersion: MOSAIC_METHOD.version })
            .then(record => {
              abort(signal);
              if (!commandValuesEqual(record.method, MOSAIC_METHOD) || !commandValuesEqual(record.parameters, submitted.options)
                || record.inputs.length !== 1 || !commandValuesEqual(record.inputs[0].data, mosaicDataset)) {
                throw new Error('Mosaic output differs from the submitted query, reference panel or effective settings.');
              }
              finish(value);
            }).catch(cause => finish(undefined, cause));
        }
        else if (value?.type === 'recorded' && submitted.type === 'record' && plan && recordingMatches(value, plan, tapeSha256, completed)) {
          if (submitted.captureResults) acceptComplete(value, value.tapeJson, 1);
          else if (value.allResultsJson !== undefined) throw new Error('Unrequested complete results were returned.');
          else finish(value);
        }
        else if (value?.type === 'results-replayed' && submitted.type === 'replay-results' && archive
          && value.inputArchiveSha256 === tapeSha256 && value.report?.format === 'phage-explorer-workflow-replay'
          && value.report.verified === true && value.report.repetitions === archive.repetitions && completed === total) {
          acceptComplete(value, archive.tapeJson, archive.repetitions, archive);
        }
        else if (value?.type === 'results-inspected' && submitted.type === 'inspect-results' && archive
          && commandValuesEqual(value.report, terminalResultsInspection(archive, tapeSha256))) finish(value);
        else if (value?.type === 'result-extracted' && submitted.type === 'extract-result' && extracted
          && commandValuesEqual(value.report, extracted.report) && value.recordJson === extracted.recordJson) finish(value);
        else if (value?.type === 'genomes-inspected' && submitted.type === 'inspect-genomes'
          && value.report?.format === 'phage-explorer-genome-inspection' && value.report.version === 1 && value.report.headless === true
          && value.report.inputFileSha256 === tapeSha256 && Array.isArray(value.report.genomes)
          && value.report.genomes.length > 0 && value.report.genomes.length <= 100 && value.report.genomes.every(isTerminalGenomeSummary)
          && new Set(value.report.genomes.map(row => row.contentId)).size === value.report.genomes.length) finish(value);
        else if (value?.type === 'experiment-analyzed' && submitted.type === 'analyze-experiment'
          && value.report?.format === 'phage-explorer-experiment-analysis' && value.report.version === 1 && value.report.headless === true
          && value.report.inputFileSha256 === tapeSha256 && value.report.requestSha256 === terminalAnalysisRequestSha256(submitted)
          && isTerminalGenomeSummary(value.report.genome)
          && (submitted.contentId === null || value.report.genome.contentId === submitted.contentId)
          && terminalAnalysisParametersMatch(submitted.analysis, value.report)
          && /^[a-f0-9]{64}$/.test(value.report.cacheKey) && /^[a-f0-9]{64}$/.test(value.report.resultId)
          && (submitted.outputFormat === 'none' ? value.exportText === null
            : typeof value.exportText === 'string' && new TextEncoder().encode(value.exportText).length <= COMMAND_LIMITS.bytes)) {
          if (submitted.analysis.method === 'annotated-codon-bias') {
            if (!annotatedCodonPrepared || !commandValuesEqual(value.report.genome, annotatedCodonPrepared.genome)
              || typeof value.recordJson !== 'string' || value.recordJson.length > ANNOTATED_CODON_BIAS_LIMITS.recordBytes
              || new TextEncoder().encode(value.recordJson).length > ANNOTATED_CODON_BIAS_LIMITS.recordBytes) {
              throw new Error('Unexpected annotated CDS source or missing complete worker record.');
            }
            validating = true;
            void parseAnnotatedCodonBiasRecord(value.recordJson, signal).then(({ request: captured, record }) => {
              abort(signal);
              const expectedExport = submitted.outputFormat === 'json' ? serializeAnalysisRecord(record)
                : submitted.outputFormat === 'tsv' ? exportAnnotatedCodonBiasTsv(record) : null;
              if (!commandValuesEqual(captured, annotatedCodonPrepared.request)
                || record.cacheKey !== value.report.cacheKey || record.resultId !== value.report.resultId
                || !commandValuesEqual(terminalSequenceSummary(record), value.report.summary)
                || value.exportText !== expectedExport) {
                throw new Error('Annotated codon output differs from the selected source, annotations or complete experiment.');
              }
              finish(value);
            }).catch(cause => finish(undefined, cause instanceof Error ? cause : new Error(String(cause))));
          } else if (submitted.analysis.method !== 'periodicity') finish(value);
          else {
            if (!periodicityPrepared || !commandValuesEqual(value.report.genome, periodicityPrepared.genome)
              || typeof value.recordJson !== 'string' || value.recordJson.length > PERIODICITY_LIMITS.recordBytes
              || new TextEncoder().encode(value.recordJson).length > PERIODICITY_LIMITS.recordBytes) {
              throw new Error('Unexpected periodicity source or missing complete worker record.');
            }
            validating = true;
            void parsePeriodicityRecord(value.recordJson, signal).then(({ request: captured, record }) => {
              abort(signal);
              const expectedExport = submitted.outputFormat === 'json' ? serializeAnalysisRecord(record)
                : submitted.outputFormat === 'tsv' ? exportPeriodicityTsv(record) : null;
              if (!commandValuesEqual(captured, periodicityPrepared.request)
                || record.cacheKey !== value.report.cacheKey || record.resultId !== value.report.resultId
                || !commandValuesEqual(terminalSequenceSummary(record), value.report.summary)
                || value.exportText !== expectedExport) {
                throw new Error('Periodicity output differs from the selected source, requested settings or complete experiment.');
              }
              finish(value);
            }).catch(cause => finish(undefined, cause));
          }
        }
        else if (value?.type === 'experiment-replayed' && submitted.type === 'replay-experiment' && saved
          && value.report?.format === 'phage-explorer-experiment-replay' && value.report.version === 1
          && value.report.headless === true && value.report.verified === true && value.report.inputRecordSha256 === tapeSha256
          && value.report.cacheKey === saved.cacheKey && value.report.resultId === saved.resultId
          && JSON.stringify(analysisJson(value.report.method)) === JSON.stringify(analysisJson(saved.method))
          && JSON.stringify(analysisJson(value.report.inputs)) === JSON.stringify(analysisJson(saved.inputs.map(
            ({ id, accession, source, sha256 }) => ({ id, accession, source, sha256 }))))
          && (submitted.outputFormat === 'none' ? value.exportText === null
            : typeof value.exportText === 'string' && new TextEncoder().encode(value.exportText).length <= COMMAND_LIMITS.bytes)) {
          if (submitted.outputFormat === 'json' && value.exportText !== serializeAnalysisRecord(saved)) {
            throw new Error('JSON output differs from the complete verified experiment.');
          }
          if (submitted.outputFormat === 'fasta') {
            let expected: string;
            if (saved.method.id === FITTED_ANCESTRAL_METHOD.id && saved.method.version === FITTED_ANCESTRAL_METHOD.version) {
              // The worker has freshly verified the complete parent chain. Bind
              // its projection to the accepted states and threshold/window,
              // rather than trusting arbitrary text beside a valid replay ID.
              const field = saved.fields.reconstruction, result = field?.value as unknown as AncestralResult;
              if (!field || (field.kind !== 'demo' && field.kind !== 'simulation') || field.units !== 'records'
                || !result || typeof result !== 'object' || Array.isArray(result)
                || !Array.isArray(result.nodes) || !Array.isArray(result.sites) || !Array.isArray(result.patterns)
                || !commandValuesEqual(result.options, saved.parameters)) {
                throw new Error('FASTA output requires the complete accepted fitted ancestral reconstruction field.');
              }
              expected = ancestralFasta(result);
            } else if (saved.method.id === ATTACHMENT_RECONSTRUCTION_METHOD.id || saved.method.id === PROPHAGE_EXCISION_METHOD.id) {
              // Retain the existing method/version, bases, topology and source-origin checks.
              expected = exportAttachmentProductsFasta(saved);
            } else {
              throw new Error('FASTA output requires a supported attachment, excision or fitted ancestral experiment.');
            }
            if (value.exportText !== expected) throw new Error('FASTA output differs from the verified experiment projection.');
          }
          if (submitted.outputFormat === 'tsv' && saved.method.id === PERIODICITY_METHOD.id
            && value.exportText !== exportPeriodicityTsv(saved)) {
            throw new Error('Periodicity TSV output differs from the complete verified experiment.');
          }
          finish(value);
        }
        else if (value?.type === 'inspection' && submitted.type === 'inspect' && tape && value.inspection?.format === 'phage-explorer-workflow-inspection'
          && value.inspection.tapeSha256 === tapeSha256 && value.inspection.name === tape.name) finish(value);
        else if (value?.type === 'replayed' && submitted.type === 'replay' && tape && value.report?.format === 'phage-explorer-workflow-replay'
          && value.report.tapeSha256 === tapeSha256 && value.report.name === tape.name && value.report.version === 1
          && value.report.verified === true && value.report.headless === true && value.report.repetitions === submitted.repetitions
          && value.report.completed === total && completed === total && total > 0 && total <= COMMAND_LIMITS.executions
          && Array.isArray(value.report.steps) && value.report.steps.length === total
          && value.report.steps.every((step, i) => step.execution === i + 1 && step.step === i % tape.commands.length + 1
            && step.iteration === Math.floor(i / tape.commands.length) + 1 && step.actionId === tape.commands[i % tape.commands.length].actionId)
          && (submitted.exportAnalysis ? typeof value.analysisJson === 'string' : value.analysisJson === null)) {
          if (submitted.captureResults) acceptComplete(value, submitted.content, submitted.repetitions);
          else if (value.allResultsJson !== undefined) throw new Error('Unrequested complete results were returned.');
          else finish(value);
        }
        else throw new Error('Unexpected terminal research response.');
      } catch (cause) { finish(undefined, cause); }
    };
    worker.on('message', message); worker.on('messageerror', messageError); worker.on('error', error); worker.once('exit', exit);
    signal.addEventListener('abort', cancelled, { once: true });
    try { abort(signal); worker.postMessage(submitted); } catch (cause) { finish(undefined, cause); }
  });
}
async function readInputBytes(path: string, signal: AbortSignal, limit: number): Promise<Uint8Array> {
  abort(signal);
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    abort(signal);
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error('Workflow input must be a regular file.');
    if (stat.size > limit) throw new Error(`Workflow input exceeds ${limit / 1024 / 1024} MiB.`);
    const bytes = Buffer.alloc(limit + 1); let offset = 0;
    while (offset < bytes.length) {
      abort(signal);
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break; offset += bytesRead;
    }
    if (offset > limit) throw new Error(`Workflow input exceeds ${limit / 1024 / 1024} MiB.`);
    abort(signal);
    return bytes.subarray(0, offset);
  } finally { await file.close(); }
}

/** Shared by headless commands and the interactive terminal research workspace. */
export async function readInput(path: string, signal: AbortSignal, limit = COMMAND_LIMITS.bytes,
  preserveByteOrderMark = false): Promise<string> {
  const bytes = await readInputBytes(path, signal, limit);
  abort(signal);
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: preserveByteOrderMark }).decode(bytes);
}

async function readGenomeInput(path: string, signal: AbortSignal): Promise<string> {
  const bytes = await readInputBytes(path, signal, GENOME_IMPORT_LIMITS.bytes);
  try {
    const { text } = await decodeGenomeFile(bytes, basename(path), signal);
    // Workflow reports historically bind the UTF-8 text after one leading BOM.
    return text.replace(/^\uFEFF/, '');
  } finally {
    // Keep the workflow deadline's TimeoutError when the decoder observes cancellation.
    abort(signal);
  }
}
/** Exclusive creation preserves existing files, including symlink destinations. */
export async function writeNewOutput(path: string, content: string, signal: AbortSignal): Promise<void> {
  abort(signal);
  const file = await open(path, 'wx', 0o600);
  try { abort(signal); await file.writeFile(content, 'utf8'); await file.sync(); }
  finally { await file.close(); }
  abort(signal);
}
export async function executeWorkflowCommand(command: Exclude<WorkflowCommand, { type: 'help' }>, runtime: WorkflowRuntime = {}): Promise<object> {
  if (command.type === 'attachment-template' || command.type === 'excision-template') {
    if (runtime.signal) abort(runtime.signal);
    const source = { kind: 'local' as const, reference: 'SYNTHETIC format example; hand-written sequence arithmetic, not observed genomes or recombinase activity.',
      version: 'example-1', license: null };
    if (command.type === 'attachment-template') return {
      format: 'phage-explorer-attachment-reconstruction', version: 1,
      host: { name: 'Synthetic host locus', accession: null, sequence: 'TTACGG', topology: 'linear', source },
      phage: { name: 'Synthetic circular phage', accession: null, sequence: 'CCACAA', topology: 'circular', source },
      attB: { start: 2, end: 4, strand: '+', evidence: 'Assumed AC core in a synthetic host; not a validated attachment site.' },
      attP: { start: 2, end: 4, strand: '+', evidence: 'Assumed AC core in a synthetic phage; not a validated attachment site.' },
      circularization: 'already-circular',
    } satisfies AttachmentReconstructionInput;
    return {
      format: 'phage-explorer-prophage-excision', version: 1,
      locus: { name: 'Synthetic integrated locus', accession: null, sequence: 'CCGACGTTGATTAA', topology: 'linear', source },
      attL: { start: 2, end: 4, strand: '+', evidence: 'Assumed left GA core; not a validated attachment site.' },
      attR: { start: 8, end: 10, strand: '+', evidence: 'Assumed right GA core; not a validated attachment site.' },
    } satisfies ProphageExcisionInput;
  }
  if (command.type === 'stability-template') {
    if (runtime.signal) abort(runtime.signal);
    return createInactivationTemplate();
  }
  if ((command.type === 'record' || command.type === 'replay') && command.allResults && command.output === undefined) {
    throw new Error('--results requires --output NEW_RESULTS.json.');
  }
  if (command.type === 'growth-template') {
    if (runtime.signal) abort(runtime.signal);
    return { format: 'phage-explorer-plaque-growth-input', version: command.version, measurement: 'extracellular-plaque-counts',
      title: 'Synthetic plate-count format example',
      provenance: { kind: 'synthetic', source: 'Hand-constructed format example, not experimental observations. Replace counts and provenance before using real data.' },
      csv: 'time_min,plaque_count,dilution_fraction,volume_ml' + (command.version === 2 ? ',count_status' : '') + '\n'
        + [10, 10, 10, 10, 60, 110, 110, 110, 110].map((count, t) => `${t},${count},1,1`
          + (command.version === 2 ? `,${t === 2 ? 'at-most' : t === 5 ? 'at-least' : 'exact'}` : '')).join('\n'),
      options: { infectedCentersPerMl: null, supportDeviance: 3.84 } };
  }
  if (command.type === 'mosaic-template') {
    if (runtime.signal) abort(runtime.signal);
    const example = (id: string, sequence: string): MosaicDataset['query'] => ({
      id, label: id, accession: null, sequence, source: 'demo',
      sourceDescription: 'Hand-constructed format example; not an observed genome or evidence of recombination.',
      sourceReference: null, sourceLicense: null, sourceLength: sequence.length, sourceStart: 0,
    });
    return { format: 'phage-explorer-mosaic-dataset', version: 1, name: 'Synthetic reference-similarity format example',
      query: example('query', 'A'.repeat(400) + 'C'.repeat(400)),
      references: [example('reference-A', 'A'.repeat(400)), example('reference-C', 'C'.repeat(400))],
      excludedReferences: [] } satisfies MosaicDataset;
  }
  if (command.type === 'list-enzymes') {
    if (runtime.signal) abort(runtime.signal);
    const { RESTRICTION_ENZYMES } = await import('../packages/core/src/data/restriction-enzymes');
    if (runtime.signal) abort(runtime.signal);
    return { format: 'phage-explorer-restriction-enzymes', version: 1,
      enzymes: RESTRICTION_ENZYMES.map(enzyme => ({ ...enzyme })),
      interpretation: 'Bundled recognition definitions for ideal complete digestion, not a claim of experimental activity.' };
  }
  const controller = new AbortController();
  const cancel = () => controller.abort(runtime.signal?.reason ?? new DOMException('Research workflow cancelled.', 'AbortError'));
  runtime.signal?.addEventListener('abort', cancel, { once: true });
  if (runtime.signal?.aborted) cancel();
  const timer = setTimeout(() => controller.abort(new DOMException('Research workflow timed out.', 'TimeoutError')), command.timeoutMs);
  const signal = controller.signal;
  try {
    const archiveInput = command.type === 'replay-results' || command.type === 'inspect-results' || command.type === 'extract-result';
    const proteinInput = command.type === 'inspect-protein-reference' || command.type === 'analyze-protein-structure';
    const attachmentInput = command.type === 'analyze-attachment' || command.type === 'analyze-excision';
    const genomeInput = command.type === 'inspect-genomes' || command.type === 'analyze-experiment'
      || command.type === 'inspect-rna' || command.type === 'analyze-rna'
      || command.type === 'inspect-signature' || command.type === 'analyze-signature';
    const content = genomeInput ? await readGenomeInput(command.input, signal)
      : await readInput(command.input, signal, attachmentInput ? ATTACHMENT_LIMITS.inputBytes : command.type === 'fit-stability' ? INACTIVATION_LIMITS.bytes : proteinInput ? PROTEIN_STRUCTURE_LIMITS.referenceBytes
        : archiveInput ? WORKFLOW_RESULTS_LIMITS.bytes : COMMAND_LIMITS.bytes, command.type === 'replay-experiment');
    if (command.type === 'rebind-plan') {
      const mappingText = await readInput(command.bindings, signal, 64 * 1024);
      const { rebindResearchPlan } = await import('../packages/tui/src/research-replay');
      const { loadTerminalGenomeBundle } = await import('../packages/tui/src/local-genome-session');
      abort(signal);
      const rebound = await rebindResearchPlan(content, command.name, JSON.parse(mappingText), {
        signal, parseBundle: loadTerminalGenomeBundle,
      });
      const planText = serializeCommandPlan(rebound.plan);
      abort(signal);
      await writeNewOutput(command.output, planText, signal);
      return { format: 'phage-explorer-plan-rebinding', version: 1, headless: true,
        name: rebound.plan.name, originalPlanSha256: createHash('sha256').update(content).digest('hex'),
        planSha256: createHash('sha256').update(planText).digest('hex'), bindings: rebound.bindings,
        changedSteps: rebound.changedStepIndices.map(index => index + 1), commands: rebound.plan.commands.length,
        interpretation: 'Saved a new unexecuted recipe with explicitly selected captured sources. Original inputs and reference bytes are retained; no commands ran and no numerical results were verified.' };
    }
    const request: TerminalResearchRequest = command.type === 'inspect' || command.type === 'inspect-genomes' || command.type === 'inspect-mosaic' || command.type === 'inspect-protein-reference' || command.type === 'replay-results' || command.type === 'inspect-results' || command.type === 'fit-growth' || command.type === 'fit-pfu-growth' || command.type === 'fit-stability' ? { type: command.type, content }
      : command.type === 'inspect-signature' ? { type: 'inspect-signature', content, contentIds: command.contentIds, options: command.options }
      : command.type === 'analyze-signature' ? { type: 'analyze-signature', content, contentIds: command.contentIds, options: command.options,
        outputFormat: command.output === undefined ? 'none' : command.outputFormat }
      : command.type === 'analyze-attachment' || command.type === 'analyze-excision' ? { type: command.type, content, options: command.options }
      : command.type === 'inspect-rna' ? { type: 'inspect-rna', content, contentId: command.contentId, geneId: command.geneId }
      : command.type === 'analyze-rna' ? { type: 'analyze-rna', content, contentId: command.contentId, geneId: command.geneId,
        start: command.start, end: command.end, strand: command.strand, options: command.options }
      : command.type === 'analyze-protein-structure' ? { type: 'analyze-protein-structure', content, options: command.options }
      : command.type === 'analyze-mosaic' ? { type: 'analyze-mosaic', content, options: command.options }
      : command.type === 'extract-result' ? { type: 'extract-result', content, execution: command.execution }
      : command.type === 'record' ? { type: 'record', content, ...(command.allResults ? { captureResults: true } : {}) }
      : command.type === 'analyze-experiment' ? { type: 'analyze-experiment', content, contentId: command.contentId, analysis: command.analysis,
        outputFormat: command.output === undefined ? 'none' : command.outputFormat }
      : command.type === 'replay-experiment' ? { type: 'replay-experiment', content, outputFormat: command.output === undefined ? 'none' : command.outputFormat }
      : { type: 'replay', content, repetitions: command.repetitions, exportAnalysis: command.output !== undefined && !command.allResults,
        ...(command.allResults ? { captureResults: true } : {}) };
    const result = await runTerminalResearchWorker(request, signal, runtime.onProgress, runtime.createWorker);
    abort(signal);
    if (result.type === 'signature-inspected') return result.report;
    if (result.type === 'signature-analyzed') {
      if (command.type !== 'analyze-signature') throw new Error('Unexpected genomic signature result.');
      const record = await parseAnalysisRecord(result.recordJson);
      abort(signal);
      const pca = record.fields.pca.kind === 'sequence-score' ? record.fields.pca.value as unknown as PCAResult : null;
      if (command.output !== undefined) {
        if (result.exportText === null) throw new Error('The requested genomic signature export was not returned.');
        await writeNewOutput(command.output, result.exportText, signal);
      }
      return { format: 'phage-explorer-genomic-signature-analysis', version: 1, headless: true,
        inputFileSha256: result.inputFileSha256, requestSha256: result.requestSha256,
        method: record.method, parameters: record.parameters, cacheKey: record.cacheKey, resultId: record.resultId,
        inputs: record.inputs.map(({ id, accession, source, sha256 }) => ({ id, accession, source, sha256 })),
        summary: { genomes: record.inputs.length, projectedGenomes: pca?.projections.length ?? 0,
          excludedPhageIds: record.fields.exclusions.value, eigenvalues: pca?.eigenvalues ?? [],
          varianceExplained: pca?.varianceExplained ?? [], totalVariance: pca?.totalVariance ?? null,
          unavailableReason: record.fields.pca.kind === 'unavailable' ? record.fields.pca.missingInputs : null },
        interpretation: 'Fresh sequence-derived k-mer PCA and complete-frequency neighbor rankings from the selected captured cohort. This is not numerical replay verification or a claim of homology, taxonomy or phenotype. JSON retains the full replayable experiment; TSV, matrix TSV and FASTA are derived exports.' };
    }
    if (result.type === 'attachment-analyzed') {
      if (command.type !== 'analyze-attachment' && command.type !== 'analyze-excision') throw new Error('Unexpected attachment/excision result.');
      const record = await parseAnalysisRecord(result.recordJson);
      abort(signal);
      const summary = terminalAttachmentSummary(record);
      if (command.output !== undefined) {
        await writeNewOutput(command.output, command.outputFormat === 'json' ? result.recordJson : exportAttachmentProductsFasta(record), signal);
      }
      return { format: 'phage-explorer-attachment-analysis', version: 1, headless: true,
        inputFileSha256: result.inputFileSha256, requestSha256: result.requestSha256,
        method: record.method, parameters: record.parameters, cacheKey: record.cacheKey, resultId: record.resultId,
        inputs: record.inputs.map(({ id, accession, source, sha256 }) => ({ id, accession, source, sha256 })),
        summary,
        interpretation: 'Fresh conditional sequence reconstruction from supplied cores, strands, topology and source declarations. This is not site discovery, an activity prediction or replay verification. JSON and FASTA exports contain private product sequences; only JSON retains the complete replayable experiment.' };
    }
    if (result.type === 'rna-inspected') return result.report;
    if (result.type === 'rna-analyzed') {
      if (command.type !== 'analyze-rna') throw new Error('Unexpected RNA interval result.');
      const { request, record } = await parseRNAStructureRecord(result.recordJson, signal);
      const analysis = record.fields.analysis.value as unknown as RNAStructureAnalysis;
      if (command.output !== undefined) {
        await writeNewOutput(command.output, command.outputFormat === 'json' ? result.recordJson : exportRNAStructureTsv(record), signal);
      }
      return { format: 'phage-explorer-rna-analysis', version: 1, headless: true,
        inputFileSha256: result.inputFileSha256, requestSha256: result.requestSha256, genome: result.genome,
        source: request.source, method: record.method, parameters: record.parameters, cacheKey: record.cacheKey, resultId: record.resultId,
        summary: { windows: analysis.windows.length, pairedWindows: analysis.windows.filter(window => window.pairCount > 0).length,
          analyzedBases: request.sequence.length },
        interpretation: 'Fresh bounded maximum noncrossing pairing from the exact selected interval; no replay-verification claim. Unit-weight pair counts and synonymous score changes are descriptive, not folding energies, probabilities or biological validation. JSON and TSV exports contain private sequences.' };
    }
    if (result.type === 'mosaic-inspected') return result.report;
    if (result.type === 'protein-reference-inspected') return result.report;
    if (result.type === 'stability-fitted') {
      if (command.type !== 'fit-stability') throw new Error('Unexpected inactivation fit.');
      const record = await parseAnalysisRecord(result.recordJson, { methodId: INACTIVATION_METHOD.id, methodVersion: INACTIVATION_METHOD.version });
      abort(signal);
      const input = parseInactivationInput(content);
      const { fitted: _plates, ...summary } = record.fields.fit.value as unknown as InactivationFit;
      if (command.output !== undefined) {
        const text = command.outputFormat === 'json' ? result.recordJson : exportInactivationTsv(record);
        await writeNewOutput(command.output, text, signal);
      }
      return { format: 'phage-explorer-inactivation-fit', version: 1, headless: true, inputFileSha256: result.inputFileSha256,
        method: record.method, parameters: record.parameters, cacheKey: record.cacheKey, resultId: record.resultId,
        provenance: input.provenance.kind, preparation: input.preparation, conditions: input.conditions, summary,
        interpretation: 'Fresh preparation-specific exponential count fit. Likelihood support is not a calibrated confidence interval; no storage advice or temperature extrapolation is inferred.' };
    }
    if (result.type === 'protein-structure-analyzed') {
      if (command.type !== 'analyze-protein-structure') throw new Error('Unexpected protein structure result.');
      const record = await parseAnalysisRecord(result.recordJson, { methodId: PROTEIN_STRUCTURE_METHOD.id, methodVersion: PROTEIN_STRUCTURE_METHOD.version });
      abort(signal);
      const structure = proteinStructureResultFromRecord(record);
      if (command.output !== undefined) {
        const text = command.outputFormat === 'json' ? result.recordJson : exportProteinStructureTsv(record, command.section);
        await writeNewOutput(command.output, text, signal);
      }
      return { format: 'phage-explorer-protein-structure-analysis', version: 1, headless: true,
        inputFileSha256: result.inputFileSha256, requestSha256: result.requestSha256,
        method: record.method, parameters: record.parameters, cacheKey: record.cacheKey, resultId: record.resultId,
        summary: { protein: structure.protein, chain: structure.chain, alignment: structure.alignment, coverage: structure.coverage },
        interpretation: 'Fresh reference-derived sample entropy and observed C-alpha distances. No selected genome was checked; distances do not establish affinity, accessibility or mutation effects.' };
    }
    if (result.type === 'mosaic-analyzed') {
      if (command.type !== 'analyze-mosaic') throw new Error('Unexpected mosaic analysis result.');
      const record = await parseAnalysisRecord(result.recordJson, { methodId: MOSAIC_METHOD.id, methodVersion: MOSAIC_METHOD.version });
      abort(signal);
      const mosaic = record.fields.mosaic.value as unknown as MosaicRadarResult;
      if (command.output !== undefined) {
        const text = command.outputFormat === 'json' ? result.recordJson : exportMosaicTsv(record, command.section);
        await writeNewOutput(command.output, text, signal);
      }
      return { format: 'phage-explorer-mosaic-analysis', version: 1, headless: true,
        inputFileSha256: result.inputFileSha256, requestSha256: result.requestSha256,
        method: record.method, parameters: record.parameters, cacheKey: record.cacheKey, resultId: record.resultId,
        summary: { sampledWindows: mosaic.windows.length, displaySegments: mosaic.segments.length,
          referenceSwitches: mosaic.referenceSwitches.length, coverage: mosaic.coverage, referencePanel: mosaic.referencePanel },
        interpretation: 'Fresh canonical k-mer reference similarity. Reference switches are exploratory and do not establish donors, recombination events or transfer age.' };
    }
    if (result.type === 'growth-fitted') {
      if (command.type !== 'fit-growth' && command.type !== 'fit-pfu-growth') throw new Error('Unexpected growth fit.');
      const { plaqueGrowthMethod, parsePlaqueGrowthInput, exportPlaqueGrowthTsv } = await import('../packages/core/src/analysis/plaque-growth');
      const { GROWTH_CURVE_RECORD_METHOD, parseGrowthCurveRecordInput, exportGrowthCurveTsv } = await import('../packages/core/src/analysis/one-step-growth');
      const corrected = command.type === 'fit-pfu-growth';
      const input = corrected ? parseGrowthCurveRecordInput(content) : parsePlaqueGrowthInput(content);
      const method = 'schemaVersion' in input ? GROWTH_CURVE_RECORD_METHOD : plaqueGrowthMethod(input.version);
      const record = await parseAnalysisRecord(result.recordJson, { methodId: method.id, methodVersion: method.version });
      abort(signal);
      if (!commandValuesEqual(record.method, method) || record.inputs.length !== 1
        || record.inputs[0].id !== 'experiment' || record.inputs[0].data !== content || record.inputs[0].accession !== null
        || record.inputs[0].source !== (input.provenance.kind === 'synthetic' ? 'demo' : 'local')
        || !commandValuesEqual(record.parameters, input.options) || record.seed !== ('seed' in input.options ? input.options.seed : null)) {
        throw new Error('Growth output differs from the submitted measurements, source or settings.');
      }
      // Only bounded formatting runs here; all fitting and profiling ran in the worker.
      const { fitted: _plates, ...summary } = record.fields.fit.value as unknown as PlaqueGrowthResult | GrowthCurveFit;
      if (command.output !== undefined) {
        const text = command.outputFormat === 'json' ? result.recordJson : corrected ? exportGrowthCurveTsv(record) : exportPlaqueGrowthTsv(record);
        await writeNewOutput(command.output, text, signal);
      }
      return { format: 'phage-explorer-growth-fit', version: 1, headless: true, inputFileSha256: result.inputFileSha256,
        method: record.method, parameters: record.parameters, cacheKey: record.cacheKey, resultId: record.resultId,
        provenance: input.provenance.kind, summary };
    }
    if (result.type === 'recorded') {
      if (command.type !== 'record') throw new Error('Unexpected recording result.');
      const text = command.allResults ? result.allResultsJson : result.tapeJson;
      if (typeof text !== 'string') throw new Error('The completed workflow output was not returned.');
      await writeNewOutput(command.output, text, signal);
      return { ...result.report, ...(command.allResults ? { outputKind: 'complete-workflow-results',
        archiveSha256: createHash('sha256').update(text, 'utf8').digest('hex') } : {}) };
    }
    if (result.type === 'results-replayed') {
      if (command.type !== 'replay-results') throw new Error('Unexpected complete-results replay.');
      if (command.output !== undefined) await writeNewOutput(command.output, result.archiveJson, signal);
      return { ...result.report, inputArchiveSha256: result.inputArchiveSha256,
        archiveSha256: createHash('sha256').update(result.archiveJson, 'utf8').digest('hex') };
    }
    if (result.type === 'results-inspected') return result.report;
    if (result.type === 'result-extracted') {
      if (command.type !== 'extract-result') throw new Error('Unexpected stored analysis extraction.');
      await writeNewOutput(command.output, result.recordJson, signal);
      return result.report;
    }
    if (result.type === 'inspection') return result.inspection;
    if (result.type === 'genomes-inspected') return result.report;
    if (result.type === 'experiment-analyzed') {
      if (command.type !== 'analyze-experiment') throw new Error('Unexpected fresh analysis result.');
      if (command.output !== undefined) {
        if (result.exportText === null) throw new Error('No experiment output was returned.');
        if (command.outputFormat === 'json') {
          const record = await parseAnalysisRecord(result.exportText);
          const pairwise = command.analysis.method === 'pairwise-dot-plot';
          const structured = command.analysis.method === 'periodicity' || command.analysis.method === 'annotated-codon-bias';
          // Structured sources and complete projections were bound before
          // accepting the worker result, including summary-only/TSV jobs.
          const axes = structured ? [] : pairwise ? [
            { input: record.inputs[0], id: 'rowSequence', genome: result.report.genome },
            { input: record.inputs[1], id: 'columnSequence', genome: result.report.comparison },
          ] : [{ input: record.inputs[0], id: 'sequence', genome: result.report.genome }];
          if (record.cacheKey !== result.report.cacheKey || record.resultId !== result.report.resultId
            || JSON.stringify(analysisJson(record.method)) !== JSON.stringify(analysisJson(result.report.method))
            || JSON.stringify(analysisJson(record.parameters)) !== JSON.stringify(analysisJson(result.report.parameters))
            || JSON.stringify(analysisJson(terminalSequenceSummary(record) ?? null)) !== JSON.stringify(analysisJson(result.report.summary ?? null))
            || structured && result.exportText !== result.recordJson
            || pairwise && record.inputs.length !== 2
            || axes.some(({ input, id, genome }) => !input || !genome || input.id !== id || input.source !== 'local'
              || input.accession !== genome.accession || typeof input.data !== 'string' || input.data.length !== genome.bases
              || createHash('sha256').update(input.data).digest('hex') !== genome.sequenceSha256)) {
            throw new Error('Analysis output differs from the selected source or reported experiment.');
          }
        }
        await writeNewOutput(command.output, result.exportText, signal);
      }
      return result.report;
    }
    if (result.type === 'experiment-replayed') {
      if (command.type !== 'replay-experiment') throw new Error('Unexpected experiment result for a command tape.');
      if (command.output !== undefined) {
        if (result.exportText === null) throw new Error('No verified experiment output was returned.');
        if (command.outputFormat === 'json') {
          const record = await parseAnalysisRecord(result.exportText);
          if (record.cacheKey !== result.report.cacheKey || record.resultId !== result.report.resultId) throw new Error('Experiment output differs from the verified result.');
        }
        await writeNewOutput(command.output, result.exportText, signal);
      }
      return result.report;
    }
    if (result.type !== 'replayed') throw new Error('Unexpected direct-source analysis result for this workflow command.');
    if (command.type === 'replay' && command.output !== undefined) {
      if (command.allResults) {
        if (typeof result.allResultsJson !== 'string') throw new Error('No complete workflow results were returned.');
        await writeNewOutput(command.output, result.allResultsJson, signal);
        return { ...result.report, outputKind: 'complete-workflow-results',
          archiveSha256: createHash('sha256').update(result.allResultsJson, 'utf8').digest('hex') };
      }
      if (result.analysisJson === null) throw new Error('No verified analysis was returned.');
      const record = await parseAnalysisRecord(result.analysisJson);
      const index = result.report.lastAnalysisExecution;
      const identity = index === null ? null : result.report.steps[index - 1]?.analysis;
      if (!identity || record.cacheKey !== identity.cacheKey || record.resultId !== identity.resultId) throw new Error('Analysis output differs from the verified execution.');
      await writeNewOutput(command.output, result.analysisJson, signal);
    }
    return result.report;
  } finally {
    clearTimeout(timer); runtime.signal?.removeEventListener('abort', cancel);
  }
}
export async function researchWorkflowMain(args: readonly string[], output: (text: string) => void,
  error: (text: string) => void, runtime: WorkflowRuntime = {}, invocation = 'bun run workflow'): Promise<number> {
  try {
    const command = parseWorkflowCommand(args);
    if (command.type === 'help') output(RESEARCH_WORKFLOW_HELP.replaceAll('bun run workflow', invocation));
    else {
      const report = await executeWorkflowCommand(command, { ...runtime, onProgress: progress => {
        runtime.onProgress?.(progress);
        if ((command.type === 'replay' || command.type === 'record' || command.type === 'replay-results') && command.progress) error(JSON.stringify({ type: 'progress', ...progress }) + '\n');
      } });
      output(JSON.stringify(report, null, 2) + '\n');
    }
    return 0;
  } catch (cause) {
    error((cause instanceof Error ? cause.message : 'Research workflow failed.').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, 2000) + '\n');
    return cause instanceof Error && cause.name === 'TimeoutError' ? 124 : cause instanceof Error && cause.name === 'AbortError' ? 130 : 1;
  }
}
export async function runResearchWorkflowCli(args = process.argv.slice(2), invocation = 'bun run workflow'): Promise<void> {
  const controller = new AbortController(); let interrupted = 0;
  const sigint = () => { interrupted = 130; controller.abort(new DOMException('Research workflow interrupted.', 'AbortError')); };
  const sigterm = () => { interrupted = 143; controller.abort(new DOMException('Research workflow terminated.', 'AbortError')); };
  process.on('SIGINT', sigint); process.on('SIGTERM', sigterm);
  try {
    const code = await researchWorkflowMain(args, text => { process.stdout.write(text); }, text => { process.stderr.write(text); }, { signal: controller.signal }, invocation);
    process.exitCode = interrupted || code;
  } finally { process.off('SIGINT', sigint); process.off('SIGTERM', sigterm); }
}
if (import.meta.main) void runResearchWorkflowCli();
