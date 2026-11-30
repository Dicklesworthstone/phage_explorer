# Measured host-range evidence

The **Measured host-range evidence** workbench is at the top of the web
**Cocktail Compatibility Matrix** overlay (Alt+K). It imports categorical,
strain-level assay observations independently of the curated genome database.
The older annotation-based compatibility heuristic remains below it and does
not supply observations, fill missing cells, or affect measured coverage.

## Import and inspect

Import CSV, TSV or a saved experiment JSON, or paste CSV/TSV. The exact header is:

```csv
phage_id,host_id,assay,condition,replicate,outcome,source
```

Assay is `plaque` or `spot`; outcome is `positive`, `negative` or `indeterminate`.
Use exact strain identifiers, not a species label representing several strains.
Supply enough condition/source detail to identify the assay context and original
record. The software does not verify the supplied labels or experimental design.
A duplicate phage/strain/assay/condition/source/replicate tuple is rejected even
when the repeated outcome agrees. Different source labels do not prove independent
replication; the user must establish that independence from the original records.

Select the assay/condition pair, minimum replicate count, candidate phages and
target strains. Cells preserve six distinct states: positive, negative, mixed,
indeterminate, insufficient and untested. Contradictory determinate observations
are mixed regardless of their relative counts. Any indeterminate observation
prevents a non-mixed cell from being accepted as positive or negative. Missing
cells are untested, not negative. Select a cell to inspect its contributing rows.

Manual selection reports supported, all-negative and unresolved target strains.
The optional deterministic greedy selector adds the phage with the largest new
positive coverage, with lexical ID tie-breaking. It stops when there is no gain
or the requested size is reached. It is not a proven optimal selection and does
not infer mixture compatibility, antagonism, clinical efficacy or safety.
Spot coverage describes reported clearing, not proof of productive infection.

## Terminal and source-checkout workflow

The same implementation is available through the lazy terminal launcher:

```sh
bun packages/tui/src/index.tsx host-range inspect --input observations.csv
bun packages/tui/src/index.tsx host-range analyze --input observations.csv \
  --assay plaque --condition 'Recorded condition' --min-replicates 2 \
  --select phage-a --output experiment.json
bun packages/tui/src/index.tsx host-range replay --input experiment.json
```

A binary compiled from this source also accepts `phage-explorer host-range`.
These source changes do not publish or replace an existing released binary.
`bun scripts/host-range.ts` calls the same command implementation directly.
Use `--help` for repeated `--phage`/`--host` filters, explicit `--greedy`, selection
size and synthetic provenance. Analysis requires explicit assay and condition.
Without `--select` or `--greedy`, no phage is selected automatically. Replay
refuses analysis overrides and uses the saved settings. No command opens Ink,
loads a genome catalog or makes a network request.

## Export and replay

Export JSON retains the complete imported observations, original source labels,
provenance, query, manual/current selection, and maximum greedy-selection size.
The browser and CLI accept the same `categorical-host-range-v1` experiment.
Every result is recomputed from these inputs. Saved result fields are ignored,
not authenticated: replay is not a signature check or independent verification
of an assay. Retain the original experimental records separately.

Browser work is held in component memory only. Export before closing the overlay
or page; there is no automatic upload or persistent browser save. Edits invalidate
old results, and a late file read cannot replace newer input. Terminal exports
use exclusive creation and owner-only permissions; existing files, including
symlinks, are never overwritten. Input files are bounded regular UTF-8 files.

Bounds are 2 MB UTF-8 input/output, 5000 observations, 128 phages, 256 strains,
64 assay/condition pairs, 1–100 minimum replicates and 1–10 greedy selections.
Large browser matrices are paginated, and an export exceeding the import bound
is refused rather than producing a file that cannot be restored.

## Quantitative efficiency of plating from exact counts

The `host-range eop` command accepts original plaque counts, dilution fractions
and plated volumes, together with explicit matched target/reference-host
comparisons. It estimates titers and their ratio without converting categorical
spot or plaque outcomes into invented counts.

### Prepare an input

Use this exact CSV/TSV header. Every physical plate needs a unique `plate_id`.
Plaque counts must contain decimal integer digits (for example `0` or `125`),
without exponents or decimal points. Dilution is a fraction such as `0.000001`,
and volume is in **mL**; dilution and volume also accept scientific notation.

The following is a synthetic arithmetic example, not laboratory data:

```csv
plate_id,phage_id,batch_id,condition,host_id,plaque_count,dilution_fraction,volume_ml
reference-1,P1,preparation-1,declared-condition,reference-host,40,0.000001,0.1
target-1,P1,preparation-1,declared-condition,test-host,10,0.000001,0.1
zero-1,P1,preparation-1,declared-condition,zero-host,0,0.000001,0.1
```

Save it as `plates.csv`. A separate `metadata.json` supplies the explicit
comparisons and provenance:

```json
{
  "format": "phage-explorer-plaque-eop-input",
  "version": 1,
  "title": "Synthetic matched plaque comparison",
  "provenance": {
    "kind": "synthetic",
    "source": "Hand-specified arithmetic example; not laboratory observations",
    "reference": null,
    "license": "CC0-1.0"
  },
  "comparisons": [
    {
      "phageId": "P1",
      "batchId": "preparation-1",
      "condition": "declared-condition",
      "hostId": "test-host",
      "referenceHostId": "reference-host"
    },
    {
      "phageId": "P1",
      "batchId": "preparation-1",
      "condition": "declared-condition",
      "hostId": "zero-host",
      "referenceHostId": "reference-host"
    }
  ],
  "options": { "confidenceLevel": 0.95 }
}
```

For actual observations, declare `kind: "user-supplied"` and supply their
source, permission/license and optional reference. The batch must identify the
shared preparation being compared. Exact condition and strain identifiers are
preserved; a name does not independently establish a matched experimental design.

```sh
phage-explorer host-range eop inspect plates.csv \
  --metadata metadata.json --output plaque-input.json
phage-explorer host-range eop analyze plaque-input.json --output eop.json
phage-explorer host-range eop replay eop.json \
  --format tsv --section comparisons --output eop-comparisons.tsv
phage-explorer host-range eop replay eop.json \
  --format tsv --section plates --output eop-plates.tsv
```

A source checkout uses `bun packages/tui/src/index.tsx host-range eop ...`.
The prepared JSON embeds the exact original table alongside its metadata.
Alternatively, analyze the CSV directly with `--metadata`. Input `-` reads
stdin; metadata requires a regular file. Replay uses the saved input and refuses
metadata or confidence overrides. New output files are created exclusively with
owner-only permissions.

### Estimates and unavailable results

Within each identical phage/batch/condition/host group, technical plate counts
are summed and exposure is the sum of `dilution_fraction × volume_ml`. Titer is
total count divided by that exposure. EOP is target titer divided by matched
reference titer. The example gives reference titer 400,000,000 PFU/mL, target
titer 100,000,000 PFU/mL and EOP 0.25. EOP can exceed one.

| Situation | Result |
|---|---|
| Target and reference observed; reference count positive | Estimated EOP and central conditional interval |
| Target count is zero; reference count positive | EOP zero, with a positive finite upper confidence bound |
| Target, reference or both have no matching plates | Explicit missing status; EOP and interval unavailable |
| Matched reference plates contain zero plaques | Explicit zero-reference status; EOP and interval unavailable |
| Target and reference are the same host | Rejected because the same plates are not independent samples |

Unrelated batches and conditions are retained but never pooled. Complete output
identifies every used and unused plate. Blank counts, TNTC, thresholds, negative
or fractional counts are rejected; this method requires exact uncensored counts.

The interval conditions two independent Poisson totals on their sum, obtains a
central Clopper–Pearson binomial interval, then transforms its odds by the
reference/target exposure ratio. It describes counting variation under fixed
exposures and a common titer within each group. It excludes biological variation,
dilution/pipetting uncertainty, overdispersion and selective retention of
countable plates. Intervals are marginal: comparisons sharing a reference are
correlated, and the intervals are not simultaneous bounds. See the
[official R method description](https://stat.ethz.ch/R-manual/R-devel/library/stats/html/poisson.test.html).

A zero count does not establish absolute resistance. The implementation assigns
no host-range categories and makes no inference about untested hosts, cocktail
compatibility or clinical response. Plaque EOP and spot clearing remain separate
measurements; see [Khan Mirzaei and Nilsson, 2015](https://doi.org/10.1371/journal.pone.0118557).

### Complete evidence and replay

Method `plaque-count-eop`, version 1, produces the shared
`phage-explorer-analysis` record. It retains the original table, comparisons,
source declaration, confidence level, count/exposure/titer totals, exact interval
method, plate membership, unavailable states and limitations. Numerical replay
recomputes all fields and checks the complete canonical record. Changing a
numerical result and regenerating its hash cannot make it verified.

The experiment also opens in the shared browser/terminal standalone workspaces
and `workflow replay-experiment`. Generic TSV export contains every comparison;
the dedicated command additionally exports every original plate. TSV uses
`NA` for unavailable values and is not the replayable JSON format.

Input limits are 2 MB UTF-8, 2,048 plates, 256 explicit comparisons, 1,000,000
plaques per plate and 2,000,000 plaques in the entire table. Dilution fractions
range from `1e-12` to 1; plated volumes range from `1e-6` to 10 mL; confidence
levels range from 0.5 to 0.999. Exact-tail computation has a bounded shared work
budget and fails without a partial result if exceeded. File input and complete
analysis JSON retain the existing 10 MiB record boundary. Computation and export
run in owned workers so cancellation and timeouts stop obsolete work.

## Regression entry points

```sh
bun test packages/core/src/analysis/host-range-evidence.test.ts packages/tui/src/host-range-cli.test.ts
bun run lint
bun run typecheck:all
bun run check:scripts
bun run build:web
cd packages/web
bunx playwright test --project=chromium --workers=1 e2e/host-range-evidence.e2e.ts
```

Run these gates through DSR under the repository automation policy. Tests use explicitly synthetic
observations, independent expected cell/coverage results, adversarial file reads,
and a terminal → browser → terminal experiment round trip. Their results are
software-conformance evidence, not empirical validation of the submitted assays.
