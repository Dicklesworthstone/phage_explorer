# Replay browser research workflows from the terminal

A stopped **Local genomes → Saved research workflows** recording can be replayed
with `phage-explorer workflow` in a newly built executable, or from the source
checkout with Bun and the project's dependencies. This is an explicit, database-free
command; it does not start the graphical terminal viewer or modify the browser's
saved library. These source changes do not publish a release or update an older
installed executable. The existing `bun run workflow` entrypoint remains supported.

## Main executable commands

The main launcher now exposes the same pangenome, reference-count codon and workflow
implementations as the checkout scripts. Argument validation, model defaults, record
identities and exclusive-create output rules are shared, not reimplemented. No shell
or second Bun executable is launched to run these commands. Headless dispatch occurs
before loading the explorer UI, state store or catalog; no `--no-catalog` flag is needed.

```bash
phage-explorer pangenome build --input genomes.fasta --reference ref \
  --alignment affine --output graph.json
phage-explorer pangenome verify --experiment graph.json
phage-explorer codon-reference analyze --genome query.gb --reference counts.json \
  --output codons.json
phage-explorer workflow inspect --input workflow.json
phage-explorer workflow replay --input workflow.json --output analysis.json --progress
```

Use `phage-explorer pangenome --help`, `codon-reference --help` or `workflow --help`
for the complete options. Each command's help names the actual executable invocation;
help formatting never rewrites user metadata in JSON reports. Source equivalents are
`bun run pangenome`, `bun run codon:reference` and `bun run workflow` with the same
remaining arguments. Existing abundance/host-metabolism and interactive-import paths
remain separate and available.

The build's worker manifest now supplies the first-stage source entries, their
runtime URL definitions and the second-stage embedded entries together. This includes
the research replay worker alongside abundance, host metabolism and local import.
The runtime chooses a build-time embedded worker path in a compiled build, or a
module-relative TypeScript path in a source checkout. Neither depends on the working
directory nor accepts a worker path from user data or environment variables.
The compiled executable does not require adjacent worker files or a source checkout.

`packages/tui/src/commands/scientific-entrypoint.test.ts` includes real-process
entrypoint tests and a native two-stage compile/relocation test. The latter moves
staging artifacts away and runs the copied executable with an empty tool search
path, then verifies a recorded circular-repeat analysis. Native Bun and compiled
checks must actually run before claiming platform packaging validation; an auxiliary
Node/TypeScript execution is not a replacement for that test.

## Create a multi-genome workflow in the terminal

Accept the private FASTA or GenBank inputs in the terminal's local-genome workspace,
then press **W**, or choose **Research workflows: create, record and replay** from
the command palette. Press **N** to capture those inputs in a new draft, then **I**
and choose **Multi-genome pangenome + reference CDS consequences**.

Choose a reference and use **Space** to select 2–24 captured genomes. The reference
always stays selected. For coding consequences, select a GenBank record with exactly
the same bases and origin as the reference, then use all its CDS or select a subset.
The form offers only matching annotations; matching accessions alone are insufficient.

Choose exact unit-edit wavefront alignment, affine alignment with explicit penalties,
bounded global alignment, or unchanged input columns. The last option requires equal
input lengths. Review whether terminal gaps represent missing data or alleles. The
wavefront and affine methods also offer strand or complete-circle normalization;
complete-circle normalization rejects inputs explicitly annotated as linear.
Pangenomes accept at most 250,000 bases per sequence and 4,000,000 input bases in total.

Drafting and editing do not calculate results. Press **C** to compute and record the
reviewed experiment, **A** to export its complete archive, and **R** to independently
recompute and verify it. **P** exports the draft plan and **T** exports the accepted
command tape. Reopening a step preserves its sources, reference, CDS selection and
alignment settings; **Esc** discards an unfinished edit. Exported archives contain
the original private inputs and every recorded analysis result.

## Inspect a standalone experiment in the terminal

Choose **Research workflows: create, record and replay** from the command palette
(`:` or Ctrl+P), then press **O** and enter the path to an exported
`phage-explorer-analysis` JSON file. Browser and native exports use this same
portable record format. No catalog lookup or source reimport is needed.

You can also open a captured result directly from a workflow. Press **V**, select
an analysis execution, and press **B** in either the result list or its field view.
The exact selected record opens in the same standalone pane, with no intermediate
file. Navigation-only entries cannot be opened as analyses. The source archive,
completed workflow and unfinished draft remain available. This handoff checks
integrity and starts with standalone numerical verification unset; press **R**
to verify before exporting fresh JSON, TSV or reconstructed products.

Opening validates the record's integrity and shows its method, captured source
identities and complete result fields. It does not calculate results or establish
their numerical correctness. Select a row with the arrow keys and press **Enter**
to inspect it; Up/Down scrolls and Left/Right pages through long fields. Source
identity inspection omits the raw input contents from the screen. Exports retain
the full captured inputs and results.

| Key in the standalone pane | Action |
|---|---|
| **R** | Recompute the exact embedded inputs/settings and verify the complete saved result |
| **E** | Copy the original JSON bytes, including original formatting, to a new file |
| **J** | Save canonical verified JSON after a successful replay |
| **W** | Recompute and export the method's supported TSV projection after verification |
| **B** | Recompute and export reconstructed product FASTA after verification, for attachment integration or prophage excision |
| **S**, **V**, **D** | Return to workflow steps, workflow results or the current draft |
| **U** from a workflow pane | Return to the accepted standalone experiment |
| **Esc** during work | Cancel the owned operation; a late reply cannot replace accepted evidence |

The replay engine is shared with `phage-explorer workflow replay-experiment`
and the browser's standalone experiment workspace. It supports the same methods
and versions, including complete genome comparisons, alignment pangenomes,
aligned-DNA phylogenies (including pangenome-backed and masked versions), explicit
outgroup rooting, direct or linked temporal diagnostics and strict-clock dating,
JC69/reversible or linked ancestral reconstruction, reference-backed codon adaptation (count tables or captured source corpora,
including recoded genetic codes), Non-B DNA motifs, circular digests and exact
repeats, RNA interval pairing,
attachment/excision products, supplied measured assays, reference comparisons and
supported protein evidence. Comparison, pangenome, phylogeny and reference-codon
records provide complete JSON, including captured parent records and their lineage.
Non-B DNA also provides candidate-coordinate TSV. Unsupported
methods remain inspectable and can be copied as original JSON; they cannot
be marked numerically verified. Not every method has a TSV or FASTA projection.
An unsupported export fails before creating a destination.

Loaded originals and verified results are separate. A failed or cancelled open,
replay or projection preserves the previously accepted evidence. Existing
workflow recordings, completed runs, unfinished drafts and the explorer's
selected genome/view are retained. File writes use the existing exclusive-create
writer: destinations must be new, and source files are never overwritten.
Numerical verification checks reproducibility of the supplied record; source
attribution remains the author's declaration.

## Reuse an analysis recipe with new samples

`workflow rebind-plan` creates a separately named, **unexecuted** plan by explicitly
mapping the old genome sources to other genomes captured in that plan. It retains
the method settings, seeds, embedded reference files and complete original input
bundle. It does not alter a recorded tape, replace a prior numerical result or
run any analysis.

First make an editable copy of a recorded workflow in the browser or terminal
workflow editor. Add the new samples to that draft using **Add imported genomes to
editable plan** in the browser or **L** in the terminal, and export the plan with
**P**. Each replacement must already be captured in this plan. The source IDs are
shown in the browser plan review and can also be obtained with
`phage-explorer workflow inspect-genomes --input original-samples.fa` for the
original input files. Accessions alone do not select a genome.

Create a local `source-map.json` array, replacing the placeholders below with the
complete 64-character content IDs:

```json
[
  { "fromContentId": "OLD_CONTENT_ID", "toContentId": "NEW_CONTENT_ID" }
]
```

```bash
phage-explorer workflow rebind-plan --input captured-plan.json \
  --name "New cohort analysis" --bindings source-map.json --output new-plan.json
phage-explorer workflow record --input new-plan.json --results --output new-results.json
phage-explorer workflow replay-results --input new-results.json
```

The new name must differ from the original. Bindings apply simultaneously, so a
swap is handled as a swap rather than a sequence of replacements. Different
recipe sources cannot collapse onto the same genome, including an unchanged
source already used by another step. Unused bindings fail with a specific error.
All requested actions and their captured sources are checked before a new file
is created. Output files must be new; the source plan and mapping file are never
overwritten. The command's stdout contains names, hashes, bindings and changed
step numbers, without genome bases or embedded reference contents.

Supported reuse includes whole-genome GC skew, exact repeats, non-B DNA,
restriction digests, sourced spacer comparisons, all-CDS codon analyses,
self/pairwise dot plots, complete comparisons, annotation-order synteny, mosaic
panels and pangenome cohorts with their linked phylogenies. Ordered axes and
query/reference roles are preserved. Pangenome reference IDs change together with
their source, and a mapped annotation must still match the reference's exact
bases and origin. Embedded captured experiments remain byte-exact fixed steps.

Selected CDS IDs, RNA intervals and positioned or framed views are tied to the
original source and require an explicit step edit. A mapped navigation step must
be an unselected DNA view at position 0 and frame 0. Codon and mapped pangenome
annotations must select all CDS rather than a numeric subset. These restrictions
prevent a feature number or coordinate from silently acquiring a different
meaning in another genome. The command reports the affected step so it can be
edited deliberately before retrying. Topology conflicts, incompatible dot-plot
windows, unequal supplied alignment columns and missing sources likewise fail
before output. After recording the new plan, replay verifies the new baseline;
the original recording remains independently replayable against its own inputs.

## Source checkout examples

```bash
# Reparse the bundled inputs and inspect supported actions without calculating.
bun run workflow inspect --input workflow.json

# Recompute and verify every command; print a JSON execution report to stdout.
bun run workflow replay --input workflow.json

# Also create the last verified analysis for the existing analysis tools.
bun run workflow replay --input workflow.json --output analysis.json --progress

# Repeat the full recorded experiment, subject to the total execution limit.
bun run workflow replay --input workflow.json --repetitions 2 --timeout-ms 600000

# When the exported analysis is an annotated pangenome, existing exports work.
bun run pangenome verify --experiment analysis.json
bun run pangenome export --experiment analysis.json --format protein-fasta --output proteins.fasta
```

The input is a **command tape**, not a pangenome analysis or an IndexedDB database.
Export the stopped workflow JSON, or use its saved snapshot's JSON backup action.
The original FASTA/GenBank inputs are embedded in that tape. The terminal reparses
those inputs into an isolated headless host; it neither looks up matching accessions
in a catalog nor reads filenames embedded in source metadata. Matching accessions
remain separate content-identified genomes.

## Supported actions and exact limits

The terminal reuses `ResearchWorkflow`, `CommandSession`, the canonical action IDs,
and the existing numerical producers. It does not maintain a second command engine.

| Recorded action | Terminal behavior |
| --- | --- |
| `nav.goto` | Validate the exact genome, gene, reading frame, view mode and position; apply headless view state. No screen is rendered. |
| `overlay.pangenomeGraph` | Recompute the sequence graph with supplied/global/unit-wavefront/affine settings, optional strand/circular normalization, and optional GenBank CDS consequences. |
| `overlay.codonAdaptation` | Commands with `method: "reference-cai"` recompute reference-backed CAI from embedded count JSON or a freshly recounted source-corpus experiment. Legacy commands without the discriminator retain their illustrative host model; no command is silently migrated. |
| `overlay.repeats` with `method: "exact-pairs"` | Recompute unsampled fixed-length direct/inverted pairs with the portable method, including its explicit completeness and output limit. |
| `overlay.rnaStructure` | Re-extract an explicit genome or CDS interval from the embedded source, then recompute maximum-pairing windows, optional synonymous sensitivity and motif observations with every recorded setting. |
| Legacy `overlay.repeats` without that method | Browser-only transport/backend identity; the terminal does not relabel another engine or ignore an identity mismatch. |

Unknown actions and legacy repeat commands reject the **whole replay before its first
command**. Known command parameters are also validated before computation. `inspect`
reports unsupported steps; `canReplay` indicates supported actions and accepted
input/parameter shape, not that numerical verification has already succeeded.
New exact-pair recordings are described in `EXACT_REPEAT_WORKFLOWS.md`.
RNA recordings and their coordinate/annotation requirements are described in
`RNA_STRUCTURE_WORKFLOW.md`. They use the existing RNA method and are accepted by
the declarative terminal `record` command as well as `replay`; the interactive
terminal draft editor does not yet offer an RNA form.
No commands are skipped, no shell fragments are executed, and no remote references
are fetched. A tape containing unsupported actions should be replayed in the browser.

Limits remain 10 MiB of UTF-8 command input, 128 recorded commands, 1–10 repetitions,
and at most 256 executed commands. Original importer, alignment, graph, CDS and
10 MiB analysis-export limits still apply. Default timeout is 300,000 milliseconds;
`--timeout-ms` accepts 1–3,600,000 and covers input reading, execution and output.
All analysis computation and genome parsing run in an owned worker thread.

## Verification, output and cancellation

Each step's freshly computed method, input identity and result identity must match
its recorded expectation **before** the shared adapter applies it. Changed bases,
annotations, selected IDs, model settings, method versions or computed results stop
with a step-specific error. Verification is against the tape's own declared inputs
and expectations; it does not authenticate its author or validate biology.

The successful stdout report contains the exact decoded tape text's SHA-256,
execution/iteration/step indexes, action IDs, analysis identities and headless views.
It does not contain genome bases, transcript sequences or protein sequences. Names,
accessions and identifiers may nevertheless be sensitive metadata.

`--output` writes the **last verified analysis**, not the report or command tape.
Its `lastAnalysisExecution` in the report identifies the producing command, even
if later navigation clears the visible result. Navigation-only tapes can verify
without `--output`; requesting an analysis from them is an error. The complete tape
must finish successfully before a destination is opened. Files use exclusive
creation and mode 0600; existing files and symlinks are never overwritten. OS
permission semantics apply. A failure or interruption during the final disk write
may leave a partial new file; it is not silently removed. Choose a new destination
before retrying. Exported analysis files contain the private source sequences.

`--progress` emits structured progress lines to stderr, not stdout. Completed-step
progress does not certify that a requested output file was subsequently saved.
SIGINT/SIGTERM and timeouts terminate the invocation's own worker; they cannot
cancel a separate replay. Late results are ignored. No successful report or analysis
is published for a computation that fails or is interrupted. Interruption during
final file writing has the explicit partial-file caveat above. Exit status is 0
for success, 1 for failure, 124 for timeout, 130 for SIGINT and 143 for SIGTERM.

This adds unattended numerical replay, not arbitrary keyboard macros, interactive
TUI restoration, repeat-backend portability or predictive biological validation.

## Create genomic signature PCA from local genomes

The native workflow command can create a fresh sequence-backed PCA directly from
a local multi-record FASTA, GenBank, embedded-FASTA GFF3 or portable genome bundle.
The existing bounded genome reader also accepts gzip input, including a gzip
stream without a filename extension. No catalog or browser result is required.

```bash
phage-explorer workflow inspect-signature --input cohort.fa --k 4
phage-explorer workflow analyze-signature --input cohort.fa --k 4 \
  --reverse-complement true --components 3 --output cohort-pca.json
phage-explorer workflow analyze-signature --input cohort.fa --k 4 \
  --format tsv --output cohort-neighbors.tsv
phage-explorer workflow analyze-signature --input cohort.fa --k 4 \
  --format matrix --output cohort-frequencies.tsv
phage-explorer workflow analyze-signature --input cohort.fa --k 4 \
  --format fasta --output cohort-originals.fasta
```

With no `--records`, every captured input genome is selected. To select a cohort
from a larger source bundle, pass `--records CONTENT_ID,CONTENT_ID,CONTENT_ID,...`
using complete identifiers from `inspect-genomes`. Repeated, missing and stale
identifiers are rejected. The importer and shared PCA source/work limits apply;
the command never samples a larger cohort to fit those limits.

`inspect-signature` reports selected identities, source lengths, resolved settings
and whether at least three sources contain a resolved k-mer. It does not fit PCA.
`analyze-signature` computes normalized k-mer frequencies, a deterministic
sequence-backed PCA and complete full-frequency neighbor rankings in its owned
worker. The defaults are k=4, reverse complements enabled, three components,
100 eigensolver sweeps and tolerance 1e-8. Use `--max-iterations` and
`--tolerance` for explicit solver settings. Ambiguous-base windows are excluded
from counts. A genome with no counted k-mers remains in the result and exports
as an exclusion; fewer than three usable genomes yields an unavailable projection.

JSON contains the complete portable experiment and can be reopened with
`replay-experiment` or the browser PCA panel. The `tsv` format reports every
genome and directed neighbor; `matrix` is a TSV of every k-mer frequency, mean
and loading; `fasta` exports every exact captured sequence. Only JSON preserves
the entire replayable analysis. Reports printed to stdout contain metadata and
fit summaries rather than the raw sequences. Destinations use exclusive creation,
and a declared `--format` requires `--output`.

### Reuse a PCA cohort as a recipe

A version-1 command plan may use canonical action `overlay.genomicSignaturePCA`
with parameters `{contentIds, options}`. `contentIds` contains the distinct
captured cohort identifiers. `options` must explicitly contain `k`,
`includeReverseComplement`, `numComponents`, `maxIterations` and `tolerance`.
The ordinary `record`, `replay` and complete-results commands execute this action
through the same producer as direct native analysis.

`rebind-plan` maps all cohort identifiers simultaneously while retaining the
exact settings. Replacement sources must already be captured in the input bundle,
and mappings that collapse distinct cohort members are rejected. The output is an
unexecuted plan; recording it computes a new baseline. The old plan, command tape
and numerical result remain unchanged. A `research.replayExperiment` command
continues to verify its fixed captured experiment and does not become a
source-rebindable PCA recipe.

The native commands and source-bound workflow support do not add a graphical
terminal PCA scatter plot or an interactive terminal cohort editor.
