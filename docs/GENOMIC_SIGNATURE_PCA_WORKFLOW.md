# Preserve and reopen a complete genomic signature analysis

Open **Genomic Signature PCA** with **Alt+P**. The panel captures the complete
sequences and source labels of the current genome cohort, counts normalized
k-mer frequencies, fits principal components, and ranks neighbors using the
complete frequency vectors. Imported genomes participate through the current
repository in the same way as catalog genomes.

## Export or save the accepted experiment

The **Portable genomic signature experiment** section offers four exports.

| Export | Contents |
| --- | --- |
| Complete PCA JSON | Exact original DNA, source metadata and digests, every resolved setting, frequency vectors, means, loadings, eigenvalues, explained variance, projections, neighbor rankings and exclusions |
| PCA and neighbors TSV | Every source, its projection or unavailable state, and all directed neighbor rankings with full-space and projected distances |
| Frequencies and loadings TSV | Every k-mer feature, mean, loading and normalized frequency, plus a column-to-genome map with names, accessions, exact sequence digests and exclusion status |
| Original DNA FASTA | All exact captured sequences, including sequences excluded from the fit |

Open **Saved genomic signature PCA experiments on this device**, enter a name,
and choose **Save snapshot locally** to preserve the accepted result. Snapshots
are immutable. Saving again creates a separate entry. This kind is also included
in the existing portable saved-research collection backup.

Exports and snapshots contain the original genome bases. The panel does not
upload them. Browser storage is tied to the site's origin and browser profile;
download the complete JSON or collection backup for an independent copy.

## Reopen without the original repository

Use **Reopen complete PCA experiment JSON**, or open a saved snapshot. Both routes
derive fresh frequency vectors from the embedded DNA and recompute the fit,
projections and every neighbor distance. The complete recomputed record must
match the saved record before it becomes the displayed experiment.

The restored scatter plot, source labels, loadings, variance and neighbor lists
work even when the original catalog or private import session is unavailable.
The restored experiment is independent of the current explorer selection. Its
captured settings remain fixed; **Use current genomes** returns to analysis of
the current repository. A record requesting only one principal component labels
the second display axis as unfitted.

**Cancel PCA reopen**, closing the panel, a corrupt file, an unsupported method,
or a numerical mismatch preserves the preceding accepted experiment. Cancellation
terminates the owned worker, and a late result cannot replace newer evidence.
The same worker pool bounds ordinary computation and standalone reopening.

The earlier **Export signature neighbors JSON** remains available. That format
verifies neighbor distances from captured vectors and display coordinates. Use
the complete PCA export to preserve the sequence-to-vector calculation and fit.

## Verify in the terminal or a workflow

The new method is registered with the shared standalone experiment dispatcher.
An exported record can be opened in the browser research workspace or the
terminal research pane, and can be included as a captured experiment in a
command plan. The native command can independently verify it without a catalog.

```bash
phage-explorer workflow replay-experiment --input genomic-signature-pca.json
phage-explorer workflow replay-experiment --input genomic-signature-pca.json \
  --format tsv --output verified-neighbors.tsv
phage-explorer workflow replay-experiment --input genomic-signature-pca.json \
  --format fasta --output original-genomes.fasta
```

From a source checkout, use `bun run workflow` in place of
`phage-explorer workflow`. Output destinations must be new files.

## Create and reuse a cohort analysis

The **Saved research workflows** workspace now offers **Record genomic signature
PCA**. Select an explicit set of imported genomes and all effective settings:
k-mer length, reverse-complement inclusion, component count, solver sweeps and
relative tolerance. **Run and record genomic signature PCA** captures the sources
and result in the active recording. **Add genomic signature PCA to plan** appends
the same source-bound command to an editable plan. Newly imported genomes must
first be captured in that plan.

Use the existing recipe-rebinding controls to select replacement cohort members,
review affected steps, and accept a separately named unexecuted plan. Computing
it creates a fresh baseline. Earlier recordings and accepted numerical results
retain their original sources and settings. Exported complete analysis JSON also
opens in the standalone PCA panel.

The native command can produce a new experiment directly from local genomes:

```bash
phage-explorer workflow inspect-signature --input cohort.fa --k 4
phage-explorer workflow analyze-signature --input cohort.fa --k 4 \
  --reverse-complement true --components 3 --output cohort-pca.json
phage-explorer workflow analyze-signature --input cohort.fa --k 4 \
  --format matrix --output cohort-frequencies.tsv
```

These commands support the existing FASTA, GenBank, embedded-FASTA GFF3 and
portable genome-bundle importer, including bounded gzip input. Select a subset
with `--records` and complete content IDs from `inspect-genomes`. The default
uses all captured input genomes. The other export formats are `json`, `tsv`
(projections and neighbors), and `fasta` (exact original DNA). Inspection reports
coverage without fitting; production computes in the owned worker. Numerical
verification remains the separate `replay-experiment` operation.

[Native command details](TERMINAL_RESEARCH_REPLAY.md#create-genomic-signature-pca-from-local-genomes)
include explicit solver settings and output rules. The native producer and
headless plan runner do not add an interactive terminal PCA cohort editor.

## Numerical contract and limits

Method `sequence-genomic-signature-pca`, version 1, counts resolved A/C/G/T
windows and optionally their reverse complements. Ambiguous bases interrupt
windows, and the ends of a linear sequence are not joined. Each vector is
normalized by its counted windows. Genomes with no counted windows remain in
the input and exports but do not enter the fit or neighbor rankings. At least
three usable genomes are required for a fitted projection.

PCA centers the features without standardizing their variances and uses sample
covariance with denominator n−1. This method version always uses the shared
TypeScript Jacobi solver. It records the settings and fixes input order by
numeric source ID, so reopening does not depend on whether an optional WASM
backend has initialized. Published frequency vectors, means and loadings retain
the established Float32 representation; covariance decomposition and projection
accumulation use double precision. Constant cohorts have zero explained variance.

The method accepts 3–256 source records, k from 1 through 6, and at most 4 MiB
of captured DNA plus metadata. The complete JSON must fit within 10 MiB. Matrix,
neighbor-comparison and eigensolver work limits also apply; a large cohort with
a large k can hit these before its input-byte limit. Such requests fail explicitly
without sampling genomes or neighbors.

Neighbor ranking uses Euclidean distance across all frequency dimensions.
The plotted components can conceal differences in discarded dimensions. Neither
similar composition nor successful numerical replay establishes function,
ancestry, homology, source authenticity or biological equivalence.

## Verification

The core suite checks independently derived frequency and covariance examples,
degenerate cohorts, exclusions, complete replay, bounded inputs/outputs and
rehashed changes to both sources and numerical results. Worker tests verify
transport of the full experiment and typed arrays. The browser journey saves a
real computed cohort, reopens it without a repository, checks unchanged exports,
and rejects altered and cancelled late results. It also includes assertions for replaying the complete
browser result through native Bun and opening a one-component record with its
second display axis explicitly unfitted.
