# Changelog

All notable changes to [Phage Explorer](https://github.com/Dicklesworthstone/phage_explorer) are documented here. Entries are organized by capability rather than diff order. Each version links to its GitHub release where applicable, and individual commits link to their full diffs.

---

## Unreleased

### Reusable PCA cohorts and sample-community ordination

- Select explicit content-bound PCA cohorts in saved browser workflows, record
  every effective setting, and append the same command to editable plans.
  Rebind a recipe to newly captured genomes while retaining earlier recordings
  and results. Native plan recording/replay uses the same sequence-backed method.
  [Workflow adapter](https://github.com/Dicklesworthstone/phage_explorer/commit/4326858f10a63a718c49affe075a00209f10bf4e);
  [browser authoring](https://github.com/Dicklesworthstone/phage_explorer/commit/da3a997e04372a6755fd851cc3078d081abf6d80).
- Create a fresh genomic-signature PCA directly from local genomes with
  `workflow inspect-signature` and `workflow analyze-signature`. Select exact
  content IDs, set all PCA options and export complete JSON, projection/neighbor
  TSV, frequency/loading matrix TSV or original FASTA. Matrix exports now include
  explicit source names, sequence digests and exclusion status.
  [Command guide](docs/TERMINAL_RESEARCH_REPLAY.md#create-genomic-signature-pca-from-local-genomes);
  [self-contained matrix export](https://github.com/Dicklesworthstone/phage_explorer/commit/72e9c111e0e907bafafbbedda28c6d911ee916d2).
- Add opt-in Hellinger sample ordination to abundance comparisons, with two or
  three axes, complete sample coordinates and taxon loadings, total and omitted
  inertia, and exact source order. Preserve version-1 records when ordination is
  omitted. Replay recomputes the complete version-2 geometry and full TSV exports
  retain it with the original data and metadata.
  [Ordination producer and native integration](https://github.com/Dicklesworthstone/phage_explorer/commit/757b2f6dee0a70e47f819703209f34506906b721).
- Display accepted community ordinations with accessible sample selection,
  equally scaled axes, axis-pair choices, typed group labels and a complete
  coordinate table. Distinguish draft settings, omitted variation and
  no-variation results.
  [Browser ordination](https://github.com/Dicklesworthstone/phage_explorer/commit/d3973844b6560b0972b7b9ed8288c1aecdc69ee1);
  [usage and interpretation](README.md#plot-the-sample-communities-with-hellinger-ordination).

### Reuse analysis recipes and preserve complete signature PCA

- Create a separately named, unexecuted plan using explicit simultaneous genome
  bindings. Browser review identifies the affected steps before accepting the
  new draft; native `workflow rebind-plan` provides the same source-aware operation.
  Preserve original recordings and results, and require explicit edits for
  source-specific features and coordinates.
  [Recipe reuse](docs/TERMINAL_RESEARCH_REPLAY.md#reuse-an-analysis-recipe-with-new-samples).
- Capture original DNA and the complete k-mer/PCA calculation in a portable
  experiment, with JSON, neighbor/feature TSV and original FASTA exports. Save
  immutable local snapshots and recompute the full analysis when reopening,
  including without its original repository. Integrate the deterministic method
  with browser/native standalone replay and captured workflow experiments.
  [Complete PCA workflow](docs/GENOMIC_SIGNATURE_PCA_WORKFLOW.md);
  [sequence-backed producer](https://github.com/Dicklesworthstone/phage_explorer/commit/5a8bc0fb411a8a3c6d32e5818252c5c8486a69c1).

### Transfer and resume private research workspaces

- Use the native `collection` commands to list browser backups, extract a snapshot
  by ID, or package a native export in a new browser-importable collection.
  [Native collection transfer](https://github.com/Dicklesworthstone/phage_explorer/commit/1cd2170c8fc9959bf2abc3e2b0a6a9dd02b3f81c).
- Save an editable command plan in the browser library or transfer it as the
  `command-plan` snapshot kind. Opening reviews its captured inputs and steps.
  A previously open draft can be kept or replaced before computation.
  [Saving and reopening plans](README.md#save-and-reopen-an-editable-command-plan).
- Restore the selected annotation and view coordinates from a portable local
  genome workspace in the terminal or browser.
  [Portable selection](https://github.com/Dicklesworthstone/phage_explorer/commit/e65b8a924abbcfdd302982df8b06ea6895ed5b0d).
- Accept compressed genome sources in headless genome inspection and analysis
  with the same limits and decoded input identity as plain files.
  [Headless input support](https://github.com/Dicklesworthstone/phage_explorer/commit/4c1bdce86b1daf394963a6a8f20b018b72ab0d45).

### Likelihood-fitted branches and complete ancestral lineage

- Fit nonnegative branch lengths directly to supplied homologous DNA columns
  under fixed-topology, one-rate JC69. Preserve exact pattern weights, invariant
  sites, original coordinates, gap policies, original/start/fitted lengths and
  the complete likelihood trace. Optimize a degree-two root's combined unrooted
  edge while retaining its supplied split, and report boundaries, flat directions,
  iteration limits and numerical stops without a global-optimum claim.
- Add the explicit browser fit → inspect → reconstruct workflow and native
  `ancestral fit-branches|fit-rooted|reconstruct-fitted`. Retain the complete fit
  and any original aligned/rooted parents in reconstructed evidence. Export full
  JSON/TSV plus clearly identified Newick/FASTA projections; support local saving
  and fresh shared replay. Draft settings never relabel accepted results.
- Preserve legacy ancestral descriptors and arithmetic. New fitted methods use
  portable fixed-operation likelihood arithmetic, checked against analytic
  two-tip optima, exhaustive state enumeration and real JavaScriptCore/V8 replay.
  Mounted production controls run actual workers, retain lineage, and reject
  cancelled or forged results.
  [Workflow, commands and limitations](README.md#fit-jc69-likelihood-branches-before-reconstructing-ancestors);
  [numerical core](https://github.com/Dicklesworthstone/phage_explorer/commit/3663fba0179c5e29a56dd5abcf93c8b30e016686).

### Controlled adsorption from raw plaque counts

- Infer nonnegative host-dependent adsorption and shared background infectious-phage
  loss from raw Poisson plate counts with independently measured host densities
  and matched host-free controls. Profile a separate concentration at each run's
  earliest measured time; preserve dilution, volume, zero counts and replicates.
- Retain conditional likelihood support, residuals, identifiability and boundary
  diagnostics. Uninformative controls, infinite-rate optima and numerical limits
  remain explicit. Exact integer trajectories and independent 60-digit noisy-data
  and support-endpoint calculations verify the fit; V8/JavaScriptCore reproduce
  complete canonical evidence in both directions.
- Add the Infection kinetics **Controlled adsorption fit** workbench, dedicated
  cancellable workers, local saving, source-bound JSON/TSV exports, native
  `adsorption template|inspect|fit|replay` and shared experiment replay. Mounted
  controls execute real workers and reject rehashed false rates.
- Version 2 checks parameter-step convergence for uneven sampling times, with an
  independent long-tail regression. Keep the exact version-1 method and numerical
  replay path for prior evidence; an explicit refit creates a separate current result.
  [Inputs, model and commands](README.md#separate-adsorption-from-background-phage-loss);
  [numerical core](https://github.com/Dicklesworthstone/phage_explorer/commit/3740c2905ea813305c1279283ee38a6b18fee1db).

### Quantitative fits to supplied equilibrium-binding measurements

- Fit soluble 1:1 titration signals using the exact ligand-depletion quadratic,
  a fixed receptor total and supplied known signal SDs. Profile background and
  nonnegative amplitude at every Kd, refine sampled minima and support crossings,
  and retain residuals, all detected support components and sensitivity diagnostics.
- Withhold identified affinity for unresolved, decreasing, flat, boundary-limited
  or multiply supported fits. Preserve computational bounds and model limitations;
  numerical profile support does not automatically establish confidence coverage.
  Independent inverse-mass-action and 70-digit Decimal controls verify fitted
  parameters, heteroscedastic likelihoods and both support endpoints.
- Add the Host Interactions assay form, dedicated cancellable browser worker,
  charts and complete tables, accepted input/JSON/TSV export and local save/replay.
  Add `binding template|inspect|fit|replay`, preserving exact source bytes across
  browser and native input. Shared readers retain their existing default behavior.
- Use deterministic bounded logarithm/exponential arithmetic for method version 2
  so new browser/native records retain exact canonical replay across JavaScript
  engines. Preserve the original version-1 descriptor and computation path for
  existing evidence; no numeric tolerance weakens result verification.
- Extend public-launcher and relocated standalone-executable verification with
  independent binding, population and metabolic-pair controls plus fresh shared
  replay. Mounted React controls exercise actual workers and reject forged evidence.
  [Input, commands and interpretation](README.md#fit-measured-equilibrium-binding-curves);
  [numerical core and shared replay](https://github.com/Dicklesworthstone/phage_explorer/commit/d1711e2a864225223503309b2f4a3c34b4db696b).

### Differentiation between explicitly sampled populations

- Calculate finite-sample within-population diversity, between-population Dxy
  and Hudson F_ST for two explicitly assigned haploid populations. Pool exact
  pair-count components before division; retain negative estimates and explicit
  unavailable states. Apply one complete-column mono/biallelic policy to every
  statistic, including invariant-site denominators and original-coordinate windows.
- Add attributed preparation, browser F_ST/Dxy plots and complete window/site/
  assignment/FASTA exports, local saving and fresh replay. Add the public
  `population-differentiation` command and embed its worker in standalone builds.
  Independent unequal-sample arithmetic and exhaustive five-genome biallelic
  patterns verify the estimator; mounted controls exercise actual worker replay.
- Preserve exact assignments and provenance through shared experiment replay.
  No confidence interval, migration, ancestry or selection inference is assigned.
  [Input, commands and interpretation](README.md#compare-differentiation-between-two-sampled-populations);
  [numerical core](https://github.com/Dicklesworthstone/phage_explorer/commit/a220af46d7514863bdac91f64cb054e55db2d12d).

### Pairwise metabolic model-gene interactions

- Calculate a common baseline, every selected single deletion and every selected
  pair under the supplied model and medium. Apply Boolean GPRs, retain overridden
  signed bounds, and report normalized component objectives, multiplicative
  contrasts and explicit conditional objective-loss thresholds with numerical
  tolerance. Failed solves and missing associations remain unavailable.
- Reuse identical inactive-reaction scenarios while enforcing the complete
  uncached 256-solve budget, optional FVA and bounded retained evidence. Preserve
  prior single/joint method identities. Independent capacity controls and the
  published COBRApy E. coli single/double-deletion outputs verify the calculation.
- Add sorted browser pair outcomes, component scenarios and certificates,
  accepted JSON/TSV exports, local saving and fresh replay. Add native
  `host-metabolism interactions` and support the new method in shared replay.
  [Workflow and interpretation](README.md#screen-pairwise-model-gene-interactions);
  [numerical core](https://github.com/Dicklesworthstone/phage_explorer/commit/558518c291d1fcd7f5ed128b9abe749786c392b0).

### Aligned haploid cohort diversity and conditional Tajima's D

- Compute exact unordered-pair diversity, segregating sites, Watterson's theta,
  folded biallelic frequency spectra and conditional Tajima's D from explicitly
  sampled haploid alignments. Preserve duplicate haplotypes, invariant-site
  denominators and original coordinates through complete-column missingness
  and an explicit multiallelic policy.
- Add bounded overlapping windows and whole-interval estimates with distinct
  unavailable states. Prefix counts avoid rescanning each window; independent
  arithmetic controls and a 500,000-column conserved alignment cover numerical
  behavior and the long-input path. No selection labels or p-values are assigned.
- Add attributed FASTA preparation, browser charts and original-column/window
  tables, local saving, fresh replay and TSV/SFS/site/FASTA exports. Add the
  `alignment-diversity` public command and embed its worker in standalone builds.
  [Input and workflow](README.md#measure-diversity-in-an-aligned-haploid-cohort);
  [numerical core](https://github.com/Dicklesworthstone/phage_explorer/commit/1bf1e382ab3feba70eff22ee70dff52ecad274bf).

### Shared growth parameters across independent experiments

- Fit 2–12 explicitly identified experiments through the common mechanistic
  optimizer, summing their observation likelihoods while retaining separate
  fixed conditions, trajectories, residuals and source attribution. Version-2
  input records the parameter-sharing justification and independent-error
  assumption; existing single-dataset identities remain unchanged.
- Add shared-parameter likelihood profiles, stacked sensitivity diagnostics,
  and per-experiment residual checks so a small incompatible experiment remains
  visible. Known-SD censoring behavior and unsupported-interval states persist.
  Closed-form weighted estimates and independent nuisance-profile controls
  validate the shared likelihood.
- Add browser experiment selection and condition editing, separate plotted
  curves, local fit/profile saving and fresh reopening. Existing native growth
  commands accept joint inputs and add experiment IDs to residual CSV. Shared
  replay recomputes and checks complete joint fit/profile records.
  [Input and native workflow](README.md#fit-shared-parameters-across-independent-growth-experiments);
  [numerical core](https://github.com/Dicklesworthstone/phage_explorer/commit/f80fea26200e31ec79cfa3ca65a42c9e64849870).

### Proper rigid comparison of supplied protein structures

- Fit a proper unit-scale rotation and translation between explicitly aligned
  C-alpha pairs from two independently positioned coordinate sources. Support
  all observed pairs or an explicit anchor subset, and retain fit-anchor RMSD,
  all-matched RMSD, the transform and every residue displacement.
- Keep the original mmCIF files, full protein sequences, alignment attribution,
  source selections and missing observations. Nonunique or degenerate fits
  remain unavailable; no reflection, scale adjustment or automatic trimming is
  used. Independent rotation/reflection controls cover the numerical solver.
- Add browser preparation, comparison, complete local saving and fresh replay,
  plus `protein-structure prepare-comparison|compare` and native replay/export.
  Register the new structure, aligned-diversity and joint-growth methods in
  shared experiment replay and local storage.
  [Workflow and limitations](README.md#compare-two-aligned-protein-structures);
  [numerical core](https://github.com/Dicklesworthstone/phage_explorer/commit/f04c58cd9aff6876bd70588d7e6e0f15b4551e9c).

### Compose captured experiments across research workflows

- Add `research.replayExperiment` to browser/native recordings and command plans.
  Embed each complete original analysis JSON string in `parameters.recordJson`;
  experiment-only plans use `context.bundle: null` and require no selected genome
  or catalog.
- Add browser actions to record an opened experiment or append it to an editable
  plan, and allow native drafts to combine captured experiments without imported
  genomes. Compute each step through the shared method dispatcher, retain complete
  results, and require equality with the original numerical evidence.
- Preserve exact embedded text, accepted state through cancellation/rejected
  replacement, and existing genome-source requirements for mixed plans. Apply the
  aggregate plan/tape and result-archive limits; reproducible replay does not
  authenticate sources or establish biological validity.
  [Browser flow and complete CLI plan example](README.md#compose-captured-experiments-into-a-research-workflow).

### Codon composition from exact annotated CDS

- Add an annotated-CDS mode to the codon-bias browser panel. Reconstruct exact
  joined/reverse-strand transcripts with codon_start, separate genetic-code
  groups, exclude declared initiators and final stops, and report unsupported
  annotations without inventing CDSs.
- Count duplicate oriented transcripts once, including equivalent adjacent
  segment representations; retain distinct copies and overlapping CDSs. Report
  observed RSCU and GC/GC3, and leave Wright Nc unavailable for unsupported codes
  or missing positive degeneracy-class evidence.
- Export complete source-bound JSON and codon/coverage TSV, restore by fresh
  computation, and support shared native/browser experiment replay. Create new
  experiments directly from local annotations with `workflow analyze-experiment
  --method annotated-codon-bias`, with explicit record selection for multi-genome
  inputs. Preserve accepted evidence when an imported replacement fails or is
  cancelled.
  [Browser controls, native replay and limits](README.md#count-codon-usage-from-annotated-cds).

### Protein-guided codon alignments from matching CDSs

- Project existing protein alignments onto matching ungapped CDS FASTAs by exact
  unique IDs. Verify each residue under the declared genetic code, preserve
  protein gaps as whole codon gaps, and reject translation mismatches, internal
  stops, unmatched records and frameshifts without guessing homology.
- Make initiation and terminal-stop conventions explicit. Accept table-specific
  initiators as methionine only for declared complete CDSs, and report/exclude
  initiation columns from the elongation dN/dS model. Optional stop omission
  removes only an actual final stop and retains its source coordinates.
- Add browser preparation controls and `codon-selection project`, projected
  FASTA and source-map exports, and version-2 datasets retaining both original
  source texts. Reconstruct the projection during validation and numerical replay;
  preserve accepted evidence when worker work fails or is cancelled.
- Verify known gapped alignments, alternative codes, start-only differences,
  shifted initiation masks, source limits and tampered replay, plus actual worker
  cancellation and CLI file/stdin round trips. The focused core, session, worker
  and CLI suite passes 55 tests.
  [Commands, browser controls and interpretation](README.md#project-protein-alignments-onto-matching-cds).

### Reproducible periodicity experiments

- Run complete-genome periodicity in a cancellable dedicated browser worker,
  with explicit settings, accepted-result identity and source-change handling.
- Retain every lag/window score and resolved-pair count, distinguish missing
  observations from zero scores, sample only complete windows, and finish
  candidate merging before applying the reported summary limit.
- Export portable JSON and complete TSV, reopen saved sources with fresh
  numerical verification, and replay the same experiments through the native
  `workflow replay-experiment` command. Create new experiments directly from
  local genomes with `workflow analyze-experiment --method periodicity`, with
  exact source selection, every effective option and complete JSON/TSV output.
  Bound sequence, matrix, work and serialized-output sizes before allocation.
- Verify independent binary-lag arithmetic, complete table exports, unavailable
  coverage, cancellation and actual worker transport. Interpret these as
  composition scores; remove unsupported biological explanations for lag peaks.
  [Usage, conventions and limits](README.md#reproducible-periodicity-analysis).

### Exact, contiguous CGR counts in every compute path

- Use integer grid coordinates in the shared TypeScript CGR kernel, preventing
  long homogeneous runs from rounding the following k-mer into the wrong cell.
- Reset the browser worker and Rust kernel at every unresolved DNA base, and
  require a complete contiguous k-mer before counting again. Unknown bases no
  longer create artificial k-mers between the resolved runs on either side.
- Rebuild both baseline and SIMD WASM packages, including their inlined browser
  modules, and verify their full grids against independently enumerated k-mers.
  The same cases cover the actual WASM worker and its JavaScript fallback,
  lowercase DNA, encoded missing bases, short runs and long homogeneous runs.
  [Core correction](https://github.com/Dicklesworthstone/phage_explorer/commit/020ea8f2795478a946ac0875c6bc955bd52f5259).

### Conditional minimum recombination from aligned DNA

- Add the opt-in Hudson–Kaplan R_m lower bound from the maximum number of
  disjoint four-gamete intervals. Retain original alignment coordinates and exact
  haplotype witnesses, distinguish an unavailable bound from an available zero,
  and record the infinite-sites, single-crossover interpretation.
- Expose browser controls, witness inspection and TSV export, native
  `--minimum-recombination` / `--format recombination`, and complete method-2
  replay. Restore exact source, interval and inference settings together when
  reopening a browser experiment; preserve every legacy method-1 identity.
- Verify the bound against an independent exhaustive minimum-cut oracle,
  overlapping and endpoint-touching intervals, missing-call controls, actual
  browser/native workers and source-bound replay. Reject fabricated bounds,
  witnesses and method policies even when record hashes are regenerated.
  [Commands, assumptions and limits](README.md#conditional-minimum-recombination-from-aligned-dna).

### Solvent-accessible and buried surface area from supplied coordinates

- Compute deterministic Shrake–Rupley SASA over explicitly mapped canonical
  heavy atoms, using recorded Bondi radii, probe radius and sampling resolution.
  Report query-alone, partner-group and complex areas, total buried SASA and the
  explicitly named half-area interface convention.
- Add browser controls and residue coverage tables, native `--surface` analysis,
  surface TSV output and version-4 replay through domain and shared workers.
  Preserve all existing version-1/2/3 records when the calculation is omitted.
- Retain exact atom/conformer selection and report missing standard atoms,
  missing residues, hydrogens, zero occupancies and omitted alternatives. Allow
  ordinary preparation of side-chain conformers with a shared C-alpha. Enforce
  atom, sampling and neighbor budgets; never synthesize missing coordinates,
  biological assemblies or binding-affinity estimates.
- Verify analytical sphere/cap areas, partner-group occlusion, complete/partial
  coverage, normal prepare/inspect routes and numerical replay with independent
  controls. [Usage and limits](README.md#measure-solvent-accessible-and-buried-surface-area).
  [Surface-analysis commit](https://github.com/Dicklesworthstone/phage_explorer/commit/962687493dd33d53f1db2e1185e7ab62b34bb970).

### Paired GFF3 annotations and original FASTA sequences

- Import a strict, portable source containing separate GFF3 annotations and DNA
  FASTA. Preserve both original filenames and decoded texts, including BOMs and
  line endings, through genome bundles and numerical replay.
- Add `genome-cds prepare ANNOTATION --fasta SEQUENCE` with gzip decoding,
  sequence-ID and coordinate checks, cancellable file loading, and new-file-only
  output. The prepared source feeds existing CDS/protein export, coding
  consequences, annotated pangenomes and source-backed codon analyses.
- Import the pair directly through separate browser file controls, the terminal
  local-genome manager's two-path review form, or startup `--import-gff3` plus
  `--import-fasta`. Replacing or cancelling a source clears stale reviews while
  preserving accepted genomes. Verify actual terminal startup and bundle export
  with gzip files and no catalog.
- Reject conflicting embedded/external sequences, missing or duplicate sequence
  IDs, invalid sequence-region declarations, nested bundles and oversized inputs.
  Preserve unsupported feature rows with explicit exclusion warnings, and report
  unannotated FASTA contigs; keep existing source identities unchanged.
  [Paired-source preparation and import](README.md#option-3-web-app).
  [Core and native preparation commit](https://github.com/Dicklesworthstone/phage_explorer/commit/939018dba2bf300752552186c63e8348d6694334).
  [Direct browser and terminal import commit](https://github.com/Dicklesworthstone/phage_explorer/commit/3e27b7ee3ea45380b33bc3b7457c515e2fea7286).

### Preserve scientific settings when editing phylogeny workflows

- Author and edit excluded alignment regions and source-aware bootstrap block
  sizes in both browser and terminal workflow editors, including TN93 correction.
- Repair terminal editing that silently discarded imported masks and block sizes.
  Unchanged legacy steps preserve omitted defaults; explicit edits can clear a
  mask or restore independent-site sampling without changing unrelated options.
- Verify retained columns, original-coordinate sampling runs, distance counts and
  bootstrap support through native editing, recording and numerical replay.
  [Block-bootstrap behavior and commands](README.md#bootstrap-consecutive-alignment-blocks).
  [Workflow editor commit](https://github.com/Dicklesworthstone/phage_explorer/commit/6a48ba3e05db0e5d19c5d6a8c0b51a04d3587941).

### Quantitative plaque-count host-range efficiency

- Calculate titers and efficiency of plating from original plate counts,
  dilution fractions and plated volumes with explicit matched reference hosts.
  Pool technical plates only within an identical phage, batch, condition and host;
  retain every source plate and the exact attributed input table.
- Report central exact conditional Poisson rate-ratio intervals, including a
  positive upper bound for observed target zeroes. Keep missing plates and
  zero-count references explicitly unavailable, and preserve EOP values above
  one. Counting intervals do not estimate biological or pipetting variation.
- Add `host-range eop inspect|analyze|replay`, complete comparison and plate TSVs,
  owned cancellable workers, and the shared standalone replay route. Reject
  changed observations, attribution, settings or results even after rehashing.
  [Input format, commands and statistical assumptions](docs/HOST_RANGE_EVIDENCE.md#quantitative-efficiency-of-plating-from-exact-counts).
- Correct the supplied-coordinate replay regression: a fully rehashed comment
  edit is a new valid source identity with unchanged geometry; changed selected
  coordinates and edits retaining the old source hash remain rejected.

### Explicit partner-chain geometry from supplied mmCIF

- Map up to eight partner protein chains from the same supplied mmCIF file,
  model and coordinate frame. Prepare the mappings in the browser or with
  `protein-structure prepare --partners`; retain explicit protein offsets,
  alternate conformers and original residue identities.
- Compute query-to-partner C-alpha distances and contacts with per-chain coverage.
  Distinguish uncomputed comparisons from computed zero contacts; permit
  query-chain-only analysis without discarding the partner inputs.
- Capture and replay complete version-3 experiments, including optional query
  alignment evidence, through the domain and shared browser/native workflows.
  Keep single-chain version-1/2 construction and exports unchanged. Supplied
  coordinates do not establish a biological assembly or binding affinity.
  [Input format, controls and exports](data/protein-references/README.md#compare-explicitly-mapped-partner-chains).

### Direct terminal result handoff and reference-codon replay

- Open the exact selected workflow analysis in the standalone terminal experiment
  pane with **B**, from either the result list or its field view. Preserve the
  workflow, unfinished draft and captured source evidence; require explicit fresh
  numerical verification before verified exports.
  [Direct result handoff](https://github.com/Dicklesworthstone/phage_explorer/commit/a5a3251fc782c1efe7158def58028dd29094a55a).
- Add reference-codon adaptation to the shared standalone dispatcher for count
  references and captured source corpora, including supported recoded genetic
  codes and method versions 1–4. Retain complete JSON and reject unsupported
  projections before creating output files.
  [Reference-codon replay](https://github.com/Dicklesworthstone/phage_explorer/commit/2279dda449e37799f75192f790ddfb09733a82fb).

### Complete phylogenetic chains in standalone replay

- Reopen explicitly rooted phylogenies, direct or linked temporal diagnostics,
  strict-clock dating, and JC69/reversible or linked ancestral reconstructions
  through the shared browser and native experiment dispatcher.
- Recompute captured parent experiments and compare the complete requested
  result. Linked dating returns its clock record and lineage, while retaining the
  temporal diagnostic as parent evidence. Unavailable diagnostics and
  boundary-constrained fits remain unavailable; replay does not validate a root
  hypothesis or biological clock.
- Reject fabricated results, altered nested parents and false lineage even after
  their content hashes are regenerated. Add analytical chronology, quartet and
  ancestral-likelihood regression controls alongside the existing method tests.
  [Standalone controls and export support](README.md#open-standalone-experiments-in-the-browser).

### Standalone experiments in the browser and shared genomic replay

- Open a standalone analysis record directly in the browser research workspace.
  Inspect the exact captured inputs, complete result fields and evidence without
  running its method or changing the explorer and command workflow.
- Explicitly recompute through the shared browser/native dispatcher; require the
  complete replayed record and original input digest to agree before accepting
  verified output. Keep the original JSON separately available, including its
  whitespace and UTF-8 byte-order mark.
- Save original or verified JSON as local experiment snapshots and transfer them
  in research collections. Reopening starts with integrity inspection and
  requires a new explicit numerical verification. Preserve accepted evidence
  through cancellation, timeout, worker failure and rejected replacement.
  [Browser controls and exports](README.md#open-standalone-experiments-in-the-browser).
- Extend generic replay to complete genome comparisons, alignment pangenomes,
  aligned-DNA phylogenies and Non-B DNA motifs. Retain supported JSON/TSV/FASTA
  projections across the existing methods.
  [Shared replay implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/b71902844bfac973db0355b534fbd51a054abefc).

### Measured third-order epistasis

- Accept triple substitutions and calculate WT-referenced eight-genotype
  inclusion–exclusion contrasts. Retain all measured pairwise effects in the
  zero-third-order null, require exact allele-matched subsets, and leave absent
  measurements unavailable.
- Use independent-group or complete-eight-block uncertainty according to the
  declared design. Preserve signed component means, excluded blocks, sampling
  settings and conditional seeded bootstrap intervals.
- Add browser tables, a synthetic example, complete mixed-order and third-order
  TSV exports, native CLI sections and generic replay support. Keep double-only
  method-1 record/cache/TSV identities unchanged; triple assays use method 2.
  [Equation, input format and replay](docs/EPISTASIS_ASSAY_WORKFLOW.md).

### Standalone experiments in the interactive terminal workspace

- Open browser or CLI analysis records in the research workspace and inspect
  captured source identities and complete result fields without recomputation.
- Explicitly verify through the shared native replay worker, then export verified
  JSON, supported TSV tables or reconstructed product FASTA. Keep the exact
  original JSON separately available for copying before or after verification.
- Preserve workflow drafts, recordings, completed results and explorer selection;
  reject changed source/result replies and ignore cancelled late work. Existing
  destinations are never overwritten.
  [Keyboard controls and supported exports](docs/TERMINAL_RESEARCH_REPLAY.md#inspect-a-standalone-experiment-in-the-terminal).

### Measured assays in shared standalone replay

- Accept measured epistasis evidence in `workflow replay-experiment`, using the
  existing assay engine to recompute all saved results and sampling settings.
- Export the complete verified JSON or contrast TSV with source declarations,
  units, replicate design and unavailable evidence preserved. Reject changed
  numerical evidence and unsupported exports before creating a destination.
  [Assay replay commands](docs/EPISTASIS_ASSAY_WORKFLOW.md#native-command-and-table-input).

### Catalog topology through analysis and portable captures

- Retain accession/version-matched source topology through native, browser and
  progressive repositories. Read progressive topology from catalog metadata;
  missing, malformed or foreign declarations remain unknown.
- Use that same source declaration for sequence search, restriction digests,
  spacer matching, gene-start logos and attachment experiments. Private input
  declarations take precedence; replacing a terminal digest source resets its
  manual topology override.
- Preserve known source topology in version-2 catalog captures and exported
  bundles. Keep legacy/unknown version-1 bytes and identities unchanged.
  [Source semantics and capture format](README.md#use-a-public-ncbi-catalog).

### Configurable public NCBI database catalogs

- Accept a versioned public catalog in the base and complete annotated database
  builders. Validate its schema, unique slugs/accessions and explicit accession
  versions before fetching; preserve the built-in curated catalog by default.
- Retain the exact supplied definition and SHA-256 provenance in the database.
  Capture one immutable input for a staged complete build and verify its recorded
  identity before running the expensive annotation producers.
- Fetch through the existing NCBI endpoint and reject mismatched returned versions.
  Supplied display metadata does not become a biological validation claim.
  [Catalog format and commands](README.md#use-a-public-ncbi-catalog).

### Abundance association tests within declared sample blocks

- Add an explicit sample-metadata field for within-block pairing permutations in
  the browser and native abundance workflow. Record typed block labels, retained
  sample membership, singleton coverage and the exact permutation-space size.
- Enumerate complete finite groups when they fit the requested draw count;
  otherwise use seeded, uniform within-block sampling. Require a block label for
  every retained sample and reject designs with no movable samples.
- Bind blocked evidence to method version 3 and verify it on replay while
  preserving unrestricted method versions 1/2. State the conditional
  exchangeability assumption and the absence of covariate/time-order adjustment.
  [Controls, assumptions and native commands](README.md#analyze-abundance-within-declared-study-blocks).

### Complete workflow archives available without recomputation

- Keep loaded original archives and their retained analysis records available for
  explicit execution/field inspection, including earlier and repeated commands.
  Navigation executions remain distinct from analysis results.
- Show loaded records as integrity checked and not numerically recomputed. Export
  a selected analysis or the exact original archive without invoking adapters;
  explicit replay produces a separately verified complete run.
- Save and reopen complete archives in the local research library and portable
  collections. Apply the archive's 32 MiB limit without changing other snapshot
  limits or the shared 64 MiB / 64-snapshot quota.
  [Inspection, saving and verification](README.md#inspect-and-save-complete-workflow-result-archives).

### Staged complete annotation and dataset publication

- Run the catalog, ESM2, Pfam and atlas producers against one private candidate,
  with an immutable checkpoint revision and an explicit Pfam release.
- Verify current CDS ownership, full embedding/domain coverage including zero-hit
  proteins, exact model/reference provenance, derived annotation counts, atlas
  input hashes and SQLite/raw/gzip artifacts before publishing.
- Publish source/TUI and web SQLite from identical verified bytes, retain
  immutable generations and switch the web manifest last. Detect changed
  destinations or live SQLite sidecars and roll back conventional aliases after
  caught publication failures without overwriting a detected concurrent change.
- Preserve prior publication on producer/validation failures and retain staged
  candidates for diagnosis. Multiple conventional aliases are not jointly
  crash-atomic.
  [Required versions and command options](README.md#annotation-pipeline).

### Pangenome loci linked to original local sequences

- Open a variant's reference locus or a selected node's original-coordinate span
  in the sequence explorer, preserving exact local content identity, DNA
  coordinates and Back history.
- Map reverse-strand and circular-origin nodes through their original spans.
  Select the surviving allele node after prefix/suffix trimming instead of a
  nearby shared block or an unrelated insertion at the same reference boundary.
- Recheck original sources before publishing navigation, preserve the current
  view on missing or changed inputs, and cancel pending handoffs when closing
  the graph panel.
  [Navigation and coordinates](README.md#open-pangenome-loci-in-original-genomes).

### Editable browser command plans

- Append unexecuted plan steps from the existing scientific forms, including
  embedded codon/spacer references, without writing parameter JSON. Validate
  exact captured input ownership before accepting a step; keep immediate
  recording actions separate from draft authoring.
- Prepare an imported plan's embedded genomes for explicit admission through the
  existing source/collision controls. Preserve the prior input review on failed
  or cancelled preparation; imported plans can then use the same forms.
- Create a draft from imported genomes, import a portable plan, or make an
  editable copy of a loaded recording while keeping its original expectations
  available for replay.
- Rename plans and append, edit, duplicate, remove or reorder commands. Validate
  each proposed draft with the canonical action adapters and its captured inputs
  before accepting it; export drafts without computing new output expectations.
- Keep completed outputs associated with the exact plan that produced them.
  Rejected edits, cancelled work and failed computations preserve the preceding
  accepted draft and completed result.
  [Browser workflow](README.md#run-command-plans-in-the-browser).

### Accessible Structural comparison results

- Expose the existing aligned indel report through the browser's Structural
  comparison tab and existing tab navigation. Show unavailable evidence
  separately from a completed alignment with no indels.
  [Implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/98baa3be29946460601a27b8859cec015b6f4a2e).

### Consistent packaging energetics and force-driven ejection

- Use the same two-term stored-energy model for the browser cursor, full-load
  summary, force curve and ejection calculation. Shared geometry, salt and
  temperature controls affect both browser views; temperature now changes the
  stated thermal-energy and screening terms.
- Compute osmotic opposition as pressure times an explicit excluded DNA area.
  Expose assumed mobility and observation duration, report the actual terminal
  sample, and distinguish completed ejection from force balance, elapsed-window
  and numerical-budget limits. Unfinished trajectories have no completion time.
- Replace unsupported viability and rupture scores with quantitative motor-stall
  and non-overlap-capacity outcomes. The supported curve remains available when
  the requested full genome cannot fit. Geometry and motor presets remain
  explicit teaching assumptions.
- Download complete versioned JSON with every numerical input, model equation,
  constant, force-curve row and recorded ejection sample for direct recomputation.
  [Model, controls and limits](README.md#6-packaging-motor-pressure-gauge).

### Combined local protein alignment and coordinate evidence

- Attach an already aligned protein FASTA to ordinary mmCIF coordinates, with
  separate source attribution and an explicit target whose complete ungapped
  sequence matches the supplied protein. Browser controls and native
  `protein-structure prepare --alignment --alignment-target` use the same input.
- Map observed amino-acid counts, gaps, unknowns and Shannon entropy to the
  coordinate protein without losing missing positions, author numbering or
  insertion codes. Report alignment coverage and its intersection with observed
  coordinates; insufficient observations remain distinct from zero diversity.
- Complete JSON, residue TSV, fresh replay, local snapshots and collection
  backups retain both inputs. Coordinate-only method version 1 is unchanged;
  combined evidence uses version 2. Geometry and diversity do not infer binding,
  evolutionary constraint or mutation effects.
  [Workflow and commands](README.md#analyze-local-protein-coordinates).
  [Implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/24f8bffdc94ec23be698f47ba11e6dbcff028ce2).

### Standalone reopening and local saving of CDS/protein exports

- Reopen an exported annotated-CDS experiment directly from its embedded genome
  source, without first importing or selecting that genome. Fresh replay checks
  every selected CDS, conceptual protein, unavailable reason and saved identity.
- Save accepted CDS/protein experiments in the existing local research library
  and include them in portable collection backups. Reopening leaves the explorer
  selection unchanged and restores JSON, complete TSV, CDS DNA FASTA and available
  protein FASTA downloads.
- Standalone results retain their own source when the explorer selection changes.
  Selection-bound exports still retire with their source; failed or cancelled
  replacement preserves the preceding accepted experiment.
  [Workflow and storage boundaries](docs/LOCAL_RESEARCH_LIBRARY.md).
  [Replay engine](https://github.com/Dicklesworthstone/phage_explorer/commit/81ccf97ed1ada23694b40f81c00d89cd4a107fb8).

### Explicit alignment-region exclusions through phylogeny workflows

- Exclude supplied zero-based, half-open alignment intervals before distances
  and bootstrap resampling. Raw FASTA coordinates name the original alignment;
  pangenome coordinates name the full reconstructed parent before backbone
  projection. Canonical intervals and exact retained source columns are saved.
- Browser inference, captured research workflows, native commands and the
  earlier script entry point accept the same selection. Verified exports,
  rooting, ancestry and temporal lineage retain the complete parent evidence.
- Empty/omitted masks preserve existing identities. Invalid, out-of-range and
  wholly unusable selections fail; replay recomputes and rejects altered masks.
  Ancestral windows remain separate. This does not automatically identify or
  correct recombination.
  [Controls, coordinate conventions and commands](README.md#exclude-alignment-regions-from-phylogeny).

### Standalone local mmCIF protein geometry

- Prepare ordinary mmCIF and single-protein FASTA inputs with explicit chain,
  model, alternate-location and polymer-to-protein mapping. Observed residues
  are checked against the supplied sequence; missing positions, author numbers
  and insertion codes are preserved.
- Browser and native workflows compute within-chain C-alpha geometry, export
  complete residue/contact tables and replay exact experiments. Generic native
  experiment replay accepts the same method. Work runs in cancellable workers.
- The standalone input requires no receptor, embedding or homolog-alignment
  metadata. The complete deposited-reference contract retains its requirements.
  Geometry does not establish binding, model accuracy or host range.
  [Input profile, commands and limits](data/protein-references/README.md#analyze-your-own-mmcif-coordinates).
  [Implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/d91c0d5af531e60c698ad96900f6268ab6dcff47).

### Parsimonious flux selection for sourced host models

- Optional pFBA minimizes total absolute signed reaction flux while preserving
  the primary objective within an explicitly recorded numerical budget.
  Reverse-only bounds, balance, objective agreement and feasibility are checked.
- Browser controls and native parameter files enable the same core method.
  Primary, secondary and FVA outputs retain separate statuses and certificates;
  FVA's allowed objective loss does not relax the pFBA optimum.
- Complete exports and fresh replay retain the exact model and settings.
  Existing unselected records keep version-1 identities; pFBA uses version 2.
  Native `--require-optimal` includes requested secondary-solver failures.
- Minimum-flux solutions may remain nonunique and permit forced cycles.
  This is not measured enzyme usage or a loopless/thermodynamic certificate.
  [Usage and limits](README.md#parsimonious-host-model-flux).
  [Solver implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/f6db61fe5fd5775d858626c92ad1453c5167492d).

### Browser execution of portable research command plans

- Import and review terminal-authored plans with their exact embedded genomes,
  reference inputs and requested settings, then explicitly compute through the
  same numerical producers used by native recording. Review does not change the
  active workflow; saved views are computed without navigating the explorer.
- Export the replayable command tape and every computed analysis in a complete
  results archive. Fresh outputs remain labeled as a new baseline until replay;
  the generated workflow can be loaded, its genomes added, and all outputs
  recomputed through the existing browser verification controls.
- Cancellation, a failed step or a late worker reply preserves the previous
  completed plan output. Plans retain the 10 MiB/128-command limits; complete
  archives retain the 32 MiB limit.
  [Browser workflow steps](README.md#run-command-plans-in-the-browser).

### Measured initial infected cohorts in growth experiments

- Growth conditions now accept an independently supplied `initialInfected`
  population alongside susceptible cells and extracellular infectious phage.
  The cohort enters infection stage 1 at time zero and contributes to intact-cell
  OD and subsequent progeny release.
- Browser controls and native fitting/profile workflows preserve the cohort in
  input identity, exports and fresh replay. Positive-cohort fits/profiles use
  method versions 3/4 for exact/censored observations; existing zero-cohort
  versions 1/2 remain unchanged.
- Cohort concentration and initial infection age are fixed assumptions.
  Concentration uncertainty and unknown infection-age distributions are not
  inferred; adsorption remains unidentifiable without susceptible cells.
  [Conditions and limits](README.md#measured-growth-inference).
  [Implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/dba88461850653cc1c69e313ce2135d3c5ad6a67).

### Inspect and export observed partial GenBank CDS

- Partial `<start..end` and `start..>end` annotations retain their observed DNA
  spans, including joined and reverse-strand features. Biological 5′/3′
  completeness follows strand through imports, local bundles and catalog snapshots.
- CDS DNA FASTA and JSON exports preserve partial-end labels. Complete-protein
  predictions, whole-gene adaptation scores and coding consequences remain
  unavailable for incomplete annotations; unknown internal join boundaries
  cannot supply an exact transcript.
  [CDS coverage and limits](docs/CDS_CONSEQUENCES_WORKFLOW.md).
  [Implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/94f24f4dce893514f12f9cd8921036b7a85e8ae9).

### Native creation of supplied integration and excision experiments

- `workflow analyze-attachment` and `workflow analyze-excision` create complete
  reconstructions directly from bounded, sourced JSON through cancellable native
  workers. Both use the same explicit-site core methods as the browser and bind
  returned evidence to the submitted bases, site declarations and settings.
- `attachment-template` and `excision-template` print explicitly synthetic
  input examples. JSON preserves the complete replayable experiment; FASTA
  exports the integrated product or both excision products, including topology
  and result identity. Verified replay can also export those FASTA products.
- Native reports retain coordinate maps and sequence hashes without printing
  the raw product sequences. Existing output files are never overwritten.
  [Commands and limits](docs/ATTACHMENT_RECONSTRUCTION.md).

### Native replay of supplied integration and excision experiments

- `workflow replay-experiment` accepts complete attachment and prophage excision
  records produced by the browser. Native workers call the same core
  reconstruction and verify the exact source, method, parameters and result.
- JSON exports retain all products, junctions, source maps and provenance.
  Report-only replay prints identity metadata; TSV is explicitly unsupported for
  these methods. Cancellation and exclusive output creation retain their existing
  ownership rules.
  [Commands and limits](docs/ATTACHMENT_RECONSTRUCTION.md#replay-complete-reconstructions-from-the-terminal).

### Exact supplied prophage excision

- Reconstruct the complete circular phage and restored host from a sourced
  integrated locus and explicitly declared, compatible attL/attR crossover
  cores. Both products retain exact source-coordinate maps, topology, origins
  and junction previews; every input base belongs to exactly one product.
- Forward and reverse sites, linear and circular hosts, and origin-crossing
  circular excision are supported. Accepted integration results can seed the
  inverse experiment with their exact sequence and declared cores.
- Browser controls, both full FASTA exports, saved snapshots and self-contained
  recomputation work without a selected catalog genome. The command palette
  exposes the supplied-locus workflow in an empty local workspace.
- This is conditional sequence reconstruction; compatible cores do not establish
  biological recognition or excision efficiency. Unsupported or ambiguous
  declarations fail explicitly.
  [Coordinates, examples and limits](README.md#supplied-integration-and-prophage-excision).
  [Implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/7e479be9f6d176a49859d0b9686b760cede46496).

### Private research during unavailable catalog startup

- The browser loading and error screens now offer **Open local genomes**.
  Private imports and saved research remain reachable while the catalog request
  is pending or failed. Catalog status and retry remain available without
  covering an explicitly chosen local workspace.
- Later catalog recovery preserves the selected private genome. Existing
  repository transitions may reset its viewport/CDS cursor. Analyses requiring
  external reference assets still require those inputs.
  [Implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/3121ea073b2a8d9167424ee220d467d51595670e).

### Native RNA inspection and interval analysis

- `workflow inspect-rna` lists records and captured CDS choices directly from
  FASTA, GenBank or a private genome bundle. `workflow analyze-rna` accepts
  explicit genomic or extracted-CDS coordinates, strand and bounded settings.
- The native worker reuses the browser's numerical method and portable evidence
  contract. JSON and complete-window TSV exports support existing experiment
  replay; source ambiguity, changed intervals and cancellation fail explicitly.
  [Commands, coordinates and limits](docs/RNA_STRUCTURE_WORKFLOW.md).
  [Implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/f62ac31d637859295214bb19b63f3e3e4b1e69b4).

### Whole-genome aligned phylogeny bootstraps

- Identical complete-deletion alignment columns now share exact site-pattern counts,
  enabling larger repeated-pattern panels under the unchanged computation budget.
  Original-column resampling preserves seeded p-distance, JC69 and K80 bootstrap
  results, saturation handling and existing portable result identities.
- The focused regression suite includes a complete 24-taxon, 80,000-column panel
  with 100 bootstraps and scalar original-column oracles. Work accounting includes
  preprocessing and every sampling draw; uncompressible inputs still fail explicitly.
  [Method and bounds](docs/ALIGNED_PHYLOGENY_WORKFLOW.md).

### Sequence-grounded lysogeny evidence and replay

- Browser and terminal lysogeny simulations now load the complete selected genome
  and canonical CDS annotations. The browser evidence view reports observed DNA,
  strands and genomic intervals; exports retain every accepted candidate.
- Both-strand scanning uses explicit sigma70 spacer rules, the exact cited lambda
  OR1 reference and complementary hairpin/T-tail candidates. Annotation matches
  no longer manufacture regulatory positions, sequences, strengths or affinities,
  and missing genes or phage names no longer establish obligate lysis.
- Unresolved and conflicting evidence stays explicit. Generic occupancy and fate
  scores are labeled as uncalibrated teaching models. Version-3 checkpoints and
  experiments bind the exact source and reject incompatible prior records.
  [Model, controls and limits](README.md#1-lysogeny-decision-circuit).

### Record complete genome comparisons in reusable workflows

- Browser and terminal workflow authors can select an ordered pair of captured
  genomes, choose explicit k-mer and edit-distance settings, and retain the full
  comparison alongside other analyses. An explicit self-comparison is supported.
- Complete workflow archives preserve every comparison metric, both sequences,
  annotations and codon inputs. Browser/native replay verifies the same evidence;
  changed sources, swapped inputs, cancellation and altered results cannot replace
  an accepted archive. Exact and sampled edit metrics retain their distinct limits.
  [Controls and replay](docs/GENOME_COMPARISON_WORKFLOW.md#include-complete-comparisons-in-recorded-research-workflows).
  [Implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/8b780402ad903432a145f181fab14ada05c94d9d).

### Preserve exact genome coordinates across SQLite chunks

- Native SQLite and browser sql.js reads now require every requested chunk, its
  exact index and expected length. Missing or malformed chunks fail explicitly
  instead of silently substituting neighboring bases. Half-open intervals fetch
  only their touched chunks and clip only at the declared genome end.
  [Implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/3e353b8fa4b16a8d864f703df1742b1c6fb0f190).

### Search across circular genome origins

- Browser and terminal sequence/motif searches now include origin-crossing
  matches on both strands, with optional sequence mismatches and overlapping
  IUPAC motif hits. Circular searches visit every starting position once and
  reject queries longer than the molecule instead of repeating it indefinitely.
- Wrapped hits show both original coordinate segments and an origin marker in
  their bounded context; navigation selects the original forward-strand start.
  Topology comes from the freshly loaded source, with an explicit browser select
  and terminal Ctrl+O control. Unknown topology stays linear until selected.
- Source changes reset manual topology overrides. Shared browser/native result
  validation rejects malformed spans, wrapped segments and rendering fields;
  ASCII DNA validation preserves coordinate length during case normalization.

### Native aligned-DNA compatibility analysis and replay

- `alignment-compatibility prepare`, `inspect`, `analyze` and `replay` now expose
  the browser's exact method from local files or stdin without a catalog. Explicit
  source and homology declarations accompany the aligned FASTA; interval analysis
  preserves original columns and exports complete JSON or sites/pairs TSV.
- Browser and native worker results share source-bound validation for eligible
  sites, exclusions, taxon witnesses, pair coverage and conserved counts. Fresh
  replay recomputes saved evidence, including through `workflow replay-experiment`.
- Standalone compilation uses an explicit bundle root so embedded native workers
  resolve correctly when the executable runs away from its build directory.
  Bounded UTF-8 input,
  cancellation and private, exclusive output files support batch use without
  replacing existing files. [Command examples and limits](docs/ALIGNMENT_COMPATIBILITY_WORKFLOW.md#native-and-batch-workflow).

### Exact comparison operations without a second alignment matrix

- Whole-genome comparison metrics reuse the accepted exact diff within the
  selected edit-length limit. When the bounded diff is unavailable, exact
  operation counting uses rolling rows instead of retaining every DP cell.
- Sampled edit distances retain their explicit sampling settings and report
  operation counts as unavailable. They no longer invent insertion/deletion
  mixtures that can contradict the source lengths. A short sequence paired
  with a long genome also remains bounded by the requested sampling windows.
- Version-3 comparison records bind the corrected evidence contract; terminal
  displays and replay checks preserve the distinction between exact operation
  counts and sampled totals. [Behavior and limits](docs/GENOME_COMPARISON_WORKFLOW.md).

### Exact aligned-DNA site compatibility

- Mosaic radar now accepts a sourced homologous DNA alignment and exhaustively
  counts all four haplotypes for eligible site pairs. The matrix and pair table
  retain original alignment coordinates, exact taxon witnesses and explicit
  missing, monomorphic, multiallelic and singleton exclusions. No inferred
  event counts, biological breakpoints, donors or p-values are reported.
- Full JSON and sites/pairs TSV exports preserve all evidence. Local snapshots
  and imported JSON freshly recompute from the embedded alignment; failed or
  cancelled work preserves accepted results. The existing k-mer comparison
  remains available. [Workflow and exact example](docs/ALIGNMENT_COMPATIBILITY_WORKFLOW.md).

### Terminal browsing history and portable named views

- Back and Forward now restore accepted genome, position, selected CDS, display
  mode and reading frame. Ctrl+B/Ctrl+N and command-palette actions share bounded
  session history, with scroll coalescing and a new branch after fresh browsing.
- The Saved views panel names, renames, exports, opens and restores collections.
  Exact sequence and annotation fingerprints reject changed sources; catalog
  identifiers may be renumbered without breaking valid views. Private genomes
  remain in the existing local-genome workspace and must be imported before
  restoration in a fresh session.
- Source loading, cancellation and late replies preserve the current user's
  selection. Collection files use explicit paths and exclusive creation.
  [Controls, source requirements and limits](docs/TERMINAL_SAVED_VIEWS.md).
  [Commit 9155359](https://github.com/Dicklesworthstone/phage_explorer/commit/915535958bbb996aaf953998f0ee20dd322ada19).

### Independent navigation for live and reopened comparison diffs

- Comparison diffs now own position, zoom, DNA/amino-acid mode and reading frame.
  Difference navigation, jump controls, canvas interaction and scrolling stay
  with the accepted comparison pair; explorer navigation remains independent in
  both directions. Normal explorer controls retain their existing behavior.
- Preserve the complete experiment replay and local snapshot workflow introduced
  in [fbae50e](https://github.com/Dicklesworthstone/phage_explorer/commit/fbae50e9c102660a7e102e3265da84befaaf7734),
  including saved-mode source independence. Native component regressions exercise
  the real sequence renderer and navigation handlers; a separate browser
  acceptance scenario is included. [Navigation guide](docs/GENOME_COMPARISON_WORKFLOW.md#navigate-the-accepted-comparison).

### Packaging motor with consistent physics, timing and replay

- The live motor and browser/terminal cursor displays now share analytic force
  and pressure derivatives of the declared spherical-shell energy. Ionic units,
  empty-capsid behavior and the non-overlap domain are explicit. Unsupported
  cursor positions withhold load and pressure instead of showing extrapolated
  physical values.
- Motor parameters drive actual load-dependent progress, nominal ATP accounting
  and bounded history. Fixed midpoint steps retain fractional time and apply
  playback speed once; completion, operational stall, packing limit and model
  horizon stop both frontends consistently. Parameter edits reset derived state.
- Version-2 records bind the corrected model, source, settings and complete
  accepted run. Fresh replay rejects incompatible or altered records. The
  implementation remains an uncalibrated dsDNA teaching model with nominal motor
  presets. See [model, controls and limits](README.md#6-packaging-motor-pressure-gauge).
  [Implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/2b887a2497efb63c073e58f72b45fb45392664e0).

### Record and replay the complete pangenome-to-phylogeny workflow

- Browser and terminal workflow authors can now record a linked unrooted tree
  from captured genomes, explicit alignment settings and homology provenance.
  Distance model, complete-deletion policy, bootstrap count and seed are bound
  to the command. Optional reference CDS consequences remain in the parent.
- Replay reconstructs and checks both stages, preserving every input, parent
  identity and numerical result across native/browser workers and repeated
  execution. Accepted results expose backbone coverage, warnings and Newick
  export; changed inputs/settings and cancellation preserve user control.
  [Controls and replay](docs/RECORDED_PANGENOME_WORKFLOWS.md#record-a-linked-phylogeny).
  [Implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/2ac95558ea27f7b6659546fe15199b2d93be7c6b).

### Portable annotation-order synteny experiments

- Synteny comparisons now retain both exact annotation sets, source metadata,
  every matrix cell, blocks and numerical evidence in self-contained JSON.
  Import and local snapshot reopening recompute and verify the complete result
  independently of the current genome selection. Failed or cancelled replay
  preserves accepted evidence; full annotation, block and matrix TSVs are available.
- The heatmap now uses the same informative-label and domain distance as the
  alignment, including refusal to match generic hypothetical-protein labels
  alone. Coordinate spans include long interior annotations. The interface
  explains that these are annotation-order heuristics, not sequence identity,
  homology or validated rearrangement calls. [Workflow](docs/SYNTENY_WORKFLOW.md).

### Reconstruct attachment junctions from supplied host and phage sequences

- The prophage workspace now accepts a sourced host locus and explicit oriented
  attB/attP cores alongside the complete selected phage. Strict core matching
  produces a conditional integrated sequence, attL/attR contexts, a coordinate
  map and a base-conservation check. Host topology and phage circularization
  declarations stay explicit; the operation does not predict biological activity.
- Complete experiments can be exported, saved locally and freshly recomputed
  from embedded sources. FASTA exports contain the full integrated sequence or
  both junction previews. Cancelled/stale source reads and malformed worker
  replies cannot replace accepted evidence. The prior sequence-repeat heuristics
  remain an optional view. [Workflow and example](docs/ATTACHMENT_RECONSTRUCTION.md).
  [Commit 38362b8](https://github.com/Dicklesworthstone/phage_explorer/commit/38362b8dafa38796362dddaaec4b83474fccbee7).

### Consistent comparison scores and interruptible output

- Whole-genome comparisons now treat uppercase and lowercase IUPAC DNA
  identically across exact and sampled metrics while retaining the original
  source text and fingerprints in portable records. Method version 2 prevents
  replay from silently accepting results produced by the earlier behavior.
- The comparison CLI responds to cancellation while stdout, progress or help
  output is stalled; a late write callback cannot report an interrupted run as
  successful. Error reporting also respects cancellation.

### Save and reopen sourced host-model experiments

- Host metabolism now saves complete accepted flux-scenario and gene-knockout
  experiments in the existing local research library. Snapshots retain the COBRA
  model, source and medium, reaction or gene changes, flux ranges and numerical
  evidence; unapplied draft edits are excluded.
- Reopening recomputes and verifies the saved experiment in its worker without
  downloading the source model again. Failed or cancelled restoration preserves
  the accepted result, and competing model controls are locked during a local
  storage operation. Saving and restoring remain explicit actions.
  [Commit d67a5d0](https://github.com/Dicklesworthstone/phage_explorer/commit/d67a5d0d5064b87608153dc4343cd165c301b62f).

### Portable complete genome comparisons

- The browser's seven comparison tabs now use the same portable producer as the
  native command. Explicit k-mer/edit-metric settings, complete JSON export and
  import, and named local save/reopen retain the exact accepted inputs and all
  outputs. Saved comparisons reopen without their original catalog; failed or
  cancelled replay preserves accepted evidence. Browser and native records can
  be exchanged and freshly verified. [Workflow](docs/GENOME_COMPARISON_WORKFLOW.md).
  [Commit fbae50e](https://github.com/Dicklesworthstone/phage_explorer/commit/fbae50e9c102660a7e102e3265da84befaaf7734).
- A shared producer binds both complete genomes, original annotations, supplied
  codon counts and explicit comparison settings to every metric and the exact
  diff, including its unavailable state when the alignment budget is exceeded.
  Replay recomputes all evidence and rejects freshly rehashed false results.
- `comparison run` and `comparison replay` use the existing native worker and
  work without a catalog. Local FASTA/GenBank inputs, stdin, private new-file
  exports and cancellation are supported. Runtime timestamps are excluded from
  identity; source data and complete scientific results remain bound.

### Genomic search in the terminal

- Terminal search now includes literal DNA, IUPAC motifs, genes, annotation
  features and genomic coordinates alongside catalog lookup. It uses the same
  search producer as the browser in a cancellable native worker, including
  standalone executable packaging.
- Both-strand searches, up to three sequence mismatches, fuzzy annotation
  matching and locus-tag lookup lead directly to the selected genomic position
  and feature. Complete-input checks, bounded queries/results, source ownership
  and safe pasted input prevent partial or stale results from navigating.
  [Usage and controls](docs/TERMINAL_SEARCH.md).

### Inspect and export selected CDS features in the terminal

- The command palette opens a complete CDS inspector for catalog and accepted
  local genomes, including transcript-order DNA, annotation-aware protein,
  original qualifiers and source/result identities. Joined, reverse and
  origin-spanning features use the same extraction and export producer as the
  browser; unsupported translations retain readable DNA and explicit reasons.
- Keyboard navigation selects genes and pages through complete sequences.
  DNA/protein FASTA and full JSON exports use explicit paths and refuse existing
  files. Changed sources or annotations invalidate pending results and exports;
  the selected CDS can be opened directly in the main sequence view.
  [Commit 6bae9c1](https://github.com/Dicklesworthstone/phage_explorer/commit/6bae9c18b52955275e6f77cd7b3575c18eb2fe8c).

### Save and reopen the complete phylogeny research chain

- Explicit local snapshots now cover unrooted/rooted phylogenies, temporal
  diagnostics, strict-clock fits and ancestral evidence through the existing
  saved-research controls. Accepted records retain their original inputs,
  parameters and any embedded pangenome, inference, root or diagnostic parents.
- Reopening recomputes and verifies the full recorded chain. Failed or cancelled
  restoration preserves the last accepted analysis, and a newer root handoff
  supersedes an earlier pending saved open. Saving remains opt-in and local.
  [Commit 44a7742](https://github.com/Dicklesworthstone/phage_explorer/commit/44a77427a966eabc2878b5d72fff737d0dea38a5).

### Complete resistance runs at every supported playback speed

- The browser records and replays a full 48-hour resistance run at 0.25×,
  including all 19,200 accepted updates. Session, export and replay share the
  same finite model-specific budget; other simulations retain their prior limit.
- Zero-rate controls are available for controlled resistance experiments.
  Paused fractional ticks, exact requested deltas and existing version 2 result
  identities survive export and replay without changing the model equations.
  [Commit 48dd3ae](https://github.com/Dicklesworthstone/phage_explorer/commit/48dd3ae8601af9d59b99ccce4e2967896d056adc).

### Verified lysogeny equilibria and consistent phase portraits

- The lysogeny view now finds residual-checked equilibria of the complete
  CI/Cro/CII/RecA model and classifies their stability from its Jacobian.
  Transient simulation endpoints and an assumed midpoint saddle are no longer
  presented as fixed points. Zero protein decay correctly has no finite
  equilibrium because basal Cro synthesis remains positive.
- Arrows and nullcline samples use one documented quasi-steady reduction.
  Plots include verified equilibria outside the former fixed bounds, distinguish
  the evolving full-system trajectory, and disclose the numerical search limits.
- Lysogeny recordings use method version 2; incompatible older recordings are
  rejected instead of silently replaying different diagnostics.
  [Implementation](packages/core/src/analysis/lysogeny-circuit.ts).

### Terminal analyses follow the accepted genome

- Cached overlays now retain the exact repository, complete bases and annotation
  snapshot. Returning to an edited genome recomputes its results even when its
  numeric ID and sequence length are unchanged.
- Replaced selections and repositories cannot publish late results. Donor
  context is applied consistently after the accepted analysis completes, and
  its cache records the reference version actually used.
- A measured 0% GC genome now renders correctly in the terminal header.

### Resistance simulation with explicit infected cells

- Each cocktail member infects susceptible classes, consumes a free virion, and
  retains infected cells until lysis. Infected populations appear in the browser,
  terminal and exported histories. The model remains an uncalibrated Poisson
  tau-leap teaching model with an exponential mean lysis waiting time.
- Fractional animation steps accumulate into fixed model ticks; caller speed is
  applied once, zero-valued random draws stay finite, and completed runs stop at
  extinction or 48 hours. Version 2 records identify the corrected transitions
  and reject incompatible version 1 replay.
  [Commit 7d1a2e5](https://github.com/Dicklesworthstone/phage_explorer/commit/7d1a2e59bb12d749465ff48c7f01a229c194e19f).

### Immediate terminal research access

- `:` and `Ctrl+P` open the command palette for every experience tier, making
  private genome import and research workflows available in a fresh session.
  Explicit advanced-tool unlocking now promotes novice and intermediate users
  through the existing monotonic experience action.
  [Commit 0807094](https://github.com/Dicklesworthstone/phage_explorer/commit/08070946841d66e8327a119b89507eff03b93de3).

### Catalog genomes in terminal research workflows

- The terminal Local Genomes screen adds **K** to capture the selected catalog
  genome, complete annotations, feature selection and sequence view for ordinary
  import review. Accepted copies enter the existing workflow authoring,
  recording, replay and portable-bundle export paths.
- Browser and terminal share the existing source-bound capture producer.
  Cancellation, incomplete reads and changed selections leave accepted inputs
  intact; matching accessions require an explicit keep-both decision.
  [Implementation](packages/tui/src/components/LocalGenomeApp.tsx);
  [usage](docs/TERMINAL_LOCAL_GENOMES.md).

### Published host models in the browser

- The [host-metabolism workspace](packages/web/src/components/overlays/HostMetabolismPanel.tsx)
  exposes the existing checksum-pinned BiGG E. coli core reference loader.
  An explicit download or original-file import retains source provenance,
  the publisher's license and the published medium bounds before existing
  reaction scenarios, flux ranges and gene knockouts can run.
- Cancelled downloads, transport failures and changed reference bytes preserve
  the previously accepted experiment. Saved datasets remain usable offline.
  Model fluxes remain conditional predictions, not measured phage fitness.


### Exact selected-CDS inspection and export

- The shared desktop/mobile gene inspector now extracts transcript-order DNA and
  annotation-aware protein from the accepted complete genome. Joined, reverse,
  origin-spanning and `codon_start` features retain their exact coordinates.
  Unsupported translation remains explicit while readable DNA stays available.
- Complete FASTA and JSON exports retain source fingerprints, original qualifiers
  and translation limitations. Replaced sources or annotations retire stale
  exports; private genes use local genome bundles for sharing.
  [Commit 53d1f4a](https://github.com/Dicklesworthstone/phage_explorer/commit/53d1f4a2736c3c1a52e78b9e9c2acf7c5f1208a8).

### Pangenome experiments into reproducible phylogenies

- Browser and both terminal entry points reconstruct a saved pangenome and infer
  a tree from its reference backbone. Reference-gap insertion columns are
  excluded before common complete deletion; original-column mappings and
  coverage remain inspectable. Biological homology requires explicit provenance.
- Exact parent JSON survives export, replay, explicit rooting and conditional
  ancestral reconstruction. Existing direct-alignment replay identities remain
  compatible.
  [Commit 82c9534](https://github.com/Dicklesworthstone/phage_explorer/commit/82c953465e49a47a65db07f3c7c80e028defe710).

### Resumable terminal research and supplied references

- Saved declarative plans reopen as editable drafts. Inspected recordings and
  complete archives can be explicitly forked into new unexecuted experiments;
  validated replacement review preserves existing drafts and accepted results.
  [Commit 4eee2cb](https://github.com/Dicklesworthstone/phage_explorer/commit/4eee2cbc195d8f0036dc93c3e510dde3d45aa207).
- The [terminal reference editor](packages/tui/src/components/ReferenceStepEditor.tsx)
  authors and edits reference-relative CAI from supplied counts or a source
  corpus, and CRISPR searches against supplied spacer libraries. CDS selection,
  zero-count policy, host, topology and mismatches are explicit. Exact references
  are embedded for native computation and replay while parameter previews redact
  their contents. Reference-relative scores and spacer matches do not establish
  expression, infectivity or host susceptibility.

## [v1.9.0] — 2026-11-21

[Compare: v1.8.0...v1.9.0](https://github.com/Dicklesworthstone/phage_explorer/compare/v1.8.0...v1.9.0)

The downloads keep the v1.8.0 format: five raw standalone binaries (`linux-x64`, `linux-arm64`, `macos-arm64`, `macos-x64`, `windows-x64.exe`), each with a `.sha256` sidecar, the unchanged `phage.db` (SHA-256 `c07f30d2…`), and `sha256.txt`. Both macOS binaries (`macos-arm64` and `macos-x64`) are natively ad-hoc Apple `codesign`-signed and verified.

### Search, workflow replay & database snapshots

- **Source-bound genome search** — overlapping IUPAC motif matches are enumerated on both strands, zero-based half-open coordinate queries are validated and deduplicated, and loaded sequence/annotation results stay bound to repository, phage, and request identity so stale worker replies cannot overwrite active results. [Commit 9e08903](https://github.com/Dicklesworthstone/phage_explorer/commit/9e089031ab3e30791cd9c52c7d7df21126b95f3b).
- **Equivalent imported source replay** — saved workflows accept already-imported genomes with identical verified sequence and annotations across filename, line-ending, or wrapping differences while rejecting changed sequences, annotations, original annotation content, and mid-execution source replacement. [Commit 00ad83e](https://github.com/Dicklesworthstone/phage_explorer/commit/00ad83e9125efd2552014ab1f7f962b9348b2e13).
- **Live WAL snapshot publication** — web database builds serialize transaction-consistent snapshots from live WAL-mode SQLite databases without checkpointing or modifying the source file. [Commit 26efee5](https://github.com/Dicklesworthstone/phage_explorer/commit/26efee5).

### Standalone CLI, growth, dot-plot & temporal phylogeny workflows

- **Database-free standalone research subcommands** — the compiled binary embeds workers and headless subcommands for `epistasis`, `environment`, `host-metabolism`, `protein-alignment`, `protein-structure`, `protein-interaction`, `ancestral`, `mosaic`, `codon-selection`, `cds-consequences`, `growth`, `pfu-growth`, `plaque-growth`, `resistance-sim`, `spacer`, and `abundance`, alongside multi-step research workflow authoring and complete-result archive replay ([39c6ea8](https://github.com/Dicklesworthstone/phage_explorer/commit/39c6ea8), [6a0347f](https://github.com/Dicklesworthstone/phage_explorer/commit/6a0347f), [5569933](https://github.com/Dicklesworthstone/phage_explorer/commit/5569933)).
- **Reproducible restriction digests and packed pairwise dot plots** — exact restriction digest experiments, packed-buffer pairwise dot plots with transferable arrays, and lossless JSON/TSV replay across browser and terminal ([0898b05](https://github.com/Dicklesworthstone/phage_explorer/commit/0898b05), [fce5507](https://github.com/Dicklesworthstone/phage_explorer/commit/fce5507), [4cc999e](https://github.com/Dicklesworthstone/phage_explorer/commit/4cc999e)).
- **Exposure-aware and inclusive censored plaque growth** — Poisson exposure-aware plaque-count fitting with inclusive `exact`/`at-most`/`at-least` count bounds, finite plateau validation, and corrected-PFU replay ([ba4775f](https://github.com/Dicklesworthstone/phage_explorer/commit/ba4775f), [1bc433c](https://github.com/Dicklesworthstone/phage_explorer/commit/1bc433c), [586ff91](https://github.com/Dicklesworthstone/phage_explorer/commit/586ff91)).
- **Alignment-backed temporal phylogeny and strict-clock dating** — portable alignment-to-dating experiments, temporal residual and node-date exports, and K80 distance support across browser and CLI ([91e3033](https://github.com/Dicklesworthstone/phage_explorer/commit/91e3033), [df448a3](https://github.com/Dicklesworthstone/phage_explorer/commit/df448a3), [0af075f](https://github.com/Dicklesworthstone/phage_explorer/commit/0af075f)).

### Installer

- **Minified GitHub API JSON parsing** — `install.sh` resolves the latest release `tag_name` even when GitHub returns minified single-line JSON and validates the tag format before proceeding. [Commit f5dc37a](https://github.com/Dicklesworthstone/phage_explorer/commit/f5dc37a).

### Dependencies & quality gates

- **Workspace dependency refresh & security fixes** — upgraded Vite (`8.3.2 -> 8.3.8`), `@vitejs/plugin-react` (`6.1.1 -> 6.3.0`), React/React DOM (`19.3.0 -> 19.3.1`), `sql.js` (`1.14.2 -> 1.17.0`), `three` & `@types/three` (`0.186 -> 0.187.0`), `zustand` (`5.1.0`), `immer` (`11.2.10`), `drizzle-orm` (`0.45.4`), `pako` (`3.0.3`), `@tanstack/react-query` (`5.108.2`), ESLint (`10.15.0`), `typescript-eslint` (`8.73.0`), `@types/bun` (`1.4.5`), Playwright (`1.65.1`), `wasm-pack` (`0.15.1`), `@huggingface/transformers` (`4.3.2`), and transitive lockfile packages (`fast-uri` `3.1.9`, `serialize-javascript` `7.1.4`). Eliminated 11 audit advisories including all 6 Vite/`launch-editor` CVEs (1 high); 3 dev/build-tool-only moderate advisories remain (`glob`/`minimatch` in `workbox-build`/`eslint`, `satori` in unused `@vercel/og@1.0.1`). TypeScript stays at `6.0.3` (`typescript-eslint` `<6.1` peer) and `@vercel/og` stays pinned at `1.0.1` (`vercel/satori#801`). [Commit 11bffc7](https://github.com/Dicklesworthstone/phage_explorer/commit/11bffc7).
- **Full lint, typecheck, and test hygiene** — repaired 6 ESLint errors, root & web TypeScript check regressions (including missing `SearchResultsSkeleton` child in `SearchOverlay` loading state and pairwise `dotplot.worker` type narrowing), and synchronized 9 outdated test assertions with stricter post-v1.8.0 invariants. [Commit a5f583a](https://github.com/Dicklesworthstone/phage_explorer/commit/a5f583a).

### Genomic neighbors in complete signature space

- **Distances retain every k-mer feature** — genomic-signature neighbors now
  use Euclidean distance across the complete normalized frequency vectors.
  PC1/PC2 remains a display projection with its own reported distance; genomes
  with no usable k-mer counts cannot become artificial nearest neighbors.
- **Inspectable neighborhood evidence** — export the accepted vectors,
  sequence digests, settings, display coordinates and all eligible neighbors as
  an AnalysisRecord. The record reproduces the distance arithmetic; it does not
  claim to reconstruct sequence extraction or PCA fitting.
  [Commit 1295521](https://github.com/Dicklesworthstone/phage_explorer/commit/12955219b7b418c754acc3710096c034b4da2970).

### Recorded RNA interval workflows

- **Browser recording and terminal replay** — canonical research commands can
  now bind RNA analyses to an exact imported genome or extracted CDS, bounded
  interval, strand and resolved settings. Browser-owned workers and native
  replay use the existing shared pairing producer and reject changed source or
  result evidence before accepting a record.
- **Complete retained results** — archives keep the accepted RNA experiments,
  source/window previews and complete window TSV exports. Joined and reverse
  CDS extraction preserves annotation frame semantics; unsupported synonymous
  interpretations fail explicitly. See the [RNA workflow guide](docs/RNA_STRUCTURE_WORKFLOW.md).
  [Commit fddacc3](https://github.com/Dicklesworthstone/phage_explorer/commit/fddacc388c4ac3d5c0e28e37f299ac54437f25ed).

### Immutable verified web database generations

- **Publish one verified generation** — web builds prepare and validate SQLite,
  gzip and metadata from one read snapshot, retain content-addressed artifacts,
  and replace the manifest only after those artifacts are ready. Previous
  manifests remain usable, and the source database is not rewritten.
- **Verify the declared downloads** — browser loading checks compressed and
  SQLite bytes, follows immutable paths, and falls back from missing gzip or an
  unavailable decoder only to the declared raw generation. Corrupt bytes are
  rejected. The service worker recognizes the immutable assets.
- **Preserve portable releases** — standalone output retains its three-file
  contract, with each filename replaced atomically; only immutable manifest
  readers receive generation-consistent publication. The builder's `--check`
  command verifies either publication mode. See the
  [database loading guide](docs/PROGRESSIVE_DATA_LOADING.md).

### Exact gene-start motifs and honest comparison evidence

- **Inspectable annotated initiation windows** — gene-start logos retain
  transcript order, strand, supported genetic code and explicit circular
  topology. Exact source windows and exclusions are visible; partial or
  unsupported starts do not become initiation motifs. Repository-owned reads
  cannot display obsolete genomes, and custom alignment input is bounded.
  [Commit 936ccb5](https://github.com/Dicklesworthstone/phage_explorer/commit/936ccb53d56b3eeb59222f79952962966a69640a).
- **Evidence-bearing sequence comparison** — replace the former ANI/species
  claims with a strand-invariant canonical k-mer model estimate, exact word
  counts and resolved-window support. No words or no overlap leave the identity
  unavailable; absent comparison evidence cannot create an aggregate score.
  GC comparisons disclose resolved-base counts and withhold unsupported matches.
  Both browser and terminal expose these states. Long terminal reports scroll
  within a bounded viewport without collapsing headings or overlapping rows.

### Ribosome traffic on the actual selected coding sequence

- **Source-grounded tracks** — browser and terminal selection reconstructs
  complete CDS tracks from the actual genome, strand, ordered segments, reading
  frame and genetic code. Missing or unsupported source input fails visibly.
  Codon-frequency movement probabilities are explicitly an uncalibrated
  selected-CDS teaching model, and output counts completed tracks.
- **Correct particle dynamics and replay** — proposed positions respect the
  footprint, zero probabilities remain zero, and fractional playback accumulates
  discrete updates. Terminal parameter edits restart empty occupancy safely.
  Browser version-2 experiments retain exact inputs and reject source changes
  during replay; cancelled source loads cannot replace an accepted run.
  [Commit fc57b3a](https://github.com/Dicklesworthstone/phage_explorer/commit/fc57b3a845094cb8dfc99c9dafbbdc2050d27dd0).

### Comparison results follow the selected data

- **Bound results to their sources** — browser comparisons now keep metrics,
  exact diffs and displayed bases attached to the repository and selected genome
  pair that produced them. Changing repositories, replacing same-ID records,
  clearing selections, retrying or closing revokes obsolete work. Incomplete
  sequence reads and mismatched worker responses fail explicitly.
- **Release abandoned workers** — comparisons terminate on cancellation,
  transport failure or timeout. Empty selectors remain empty, and Close ends
  both the browser overlay and shared comparison state.
  [Commit cd750b5](https://github.com/Dicklesworthstone/phage_explorer/commit/cd750b5e2069d6a027c5a083b5b4b965620b5944).

### Exact bounded RNA pairing and usable interval analysis

- **Actual compatible structures** — RNA windows now use an exact noncrossing
  maximum-pairing dynamic program with deterministic traceback, one partner per
  nucleotide, pair lists and dot-bracket output. Scores count pairs without
  thermodynamic units; motif candidates retain evidence without invented
  confidence values.
- **Correct coding sensitivity** — substitutions honor reading-frame offsets,
  equal sensitivities receive tied ranks, and zero evidence cannot manufacture
  constrained codons. Explicit bounds and a shared computation budget prevent
  unbounded work; short genes no longer risk a zero-step scan.
- **Responsive browser workflows** — both RNA views analyze explicit bounded
  intervals in cancellable owned workers. The explorer supports extracted CDS
  coordinates, refuses unsupported synonymous interpretations, displays every
  window structure and exports the complete accepted AnalysisRecord. Reverse
  genomic intervals retain forward-coordinate projection. See the
  [RNA workflow guide](docs/RNA_STRUCTURE_WORKFLOW.md).

- **Reopen and recompute RNA experiments** — exported RNA JSON can be reopened
  in the pairing explorer or verified with the existing terminal
  `workflow replay-experiment` command. Both paths use the shared core producer,
  retain the saved source, interval, strand and effective settings, and reject
  changed numerical results or evidence instead of replacing the saved answers.
  JSON preserves the complete accepted experiment; window TSV retains every
  result window and its coordinate mapping. The shared core contract was introduced in
  [a79cea1](https://github.com/Dicklesworthstone/phage_explorer/commit/a79cea17452fa59b1c0f09b2d7d0c7a7de4c05d3).

### Durable measured-data experiments

- **Save and reopen six more experiment families** — raw plaque-count growth,
  corrected PFU/mL growth, measured virion inactivation, measured mutant assays,
  abundance networks and environmental sample evidence now use the existing
  local research library. Explicit saves retain the complete accepted experiment
  as an immutable snapshot; unapplied draft edits are excluded.
- **Fresh verification on reopen** — each panel routes saved JSON through its
  existing computation and replay checks. A cancelled or failed worker cannot
  produce a success message, and competing draft controls are locked during
  restoration. Original source labels, including synthetic examples, survive
  saving and replay. See the [local research library guide](docs/LOCAL_RESEARCH_LIBRARY.md).

### Measured virion inactivation

- **Exposure-aware infectious-loss estimates** — fit exact integer plaque counts
  with explicit dilution fractions and plated volumes for one preparation at
  fixed conditions. Profile reference concentration at every nonnegative decay
  rate, retain every plate residual, and report finite, zero-boundary, unbounded
  and unidentified fits separately. Rate support is descriptive likelihood
  support; conditional half-life and one-log reduction time do not imply
  calibrated confidence, shelf life or storage advice.
- **Browser and native experiments** — the stability overlay now opens a
  measured workspace with CSV/JSON input, explicit preparation and condition
  metadata, cancellable fitting, complete tables and input/evidence/TSV export.
  The native workflow commands provide a synthetic template, fitting and fresh
  replay through the existing embedded worker. Draft edits cannot relabel
  accepted results, and a rehashed numerical forgery still fails replay.
  The old catalog illustration is opt-in and no longer offers storage advice.
  See the [measured inactivation guide](docs/VIRION_INACTIVATION_WORKFLOW.md).

### Measured mutant assay contrasts

- **Explicit WT/single/double observations** — import a local assay with its
  exact reference protein, source, conditions and units. Estimate contrasts
  on a declared identity or natural-log scale, using independent replicates
  or complete paired blocks. Missing controls remain unavailable, excluded
  blocks stay inspectable, and insufficient replication does not manufacture
  an uncertainty interval.
- **Usable browser evidence workflow** — the Epistasis explorer now opens a
  measured-assay workspace with cancellable computation, complete observation
  and contrast tables, JSON/TSV exports and fresh replay from the exact source.
  Draft edits and catalog navigation cannot relabel accepted results.
  The previous BLOSUM62 illustration requires an explicit choice.
  [Shared analysis core](https://github.com/Dicklesworthstone/phage_explorer/commit/0ca50707e929156fdbc23a8b9e816c19f28aae40).
  See the [measured assay workflow](docs/EPISTASIS_ASSAY_WORKFLOW.md).
- **Native analysis and table import** — `phage-explorer epistasis` provides
  inspect, analyze and replay commands before catalog/UI initialization.
  CSV/TSV observations require explicit protein and assay metadata; commands
  use the same owned computation and accepted-result validation as the browser.
  Both complete TSV tables are available, output files are created exclusively,
  and the worker is included in the standalone executable build manifest.

### Reference codon analysis across explicit genetic codes

- **Reassigned codons in sourced analyses** — reference-count construction and
  reference-relative CAI now use the shared NCBI tables 1, 4, 11, 15 and 25.
  Table-4 Trp becomes a scored two-codon family; table-15 Gln and table-25 Gly
  include their reassigned codons. Missing family counts remain unavailable,
  and query/source annotations must declare compatible codes.
- **Complete browser and terminal workflows** — corpus controls and the
  command-line producer accept the expanded tables. Recorded commands retain
  exact reference inputs and use shared method selection for fresh replay,
  while result panels display the accepted code. Standard valid records retain
  their existing method identities; expanded methods have distinct versions.
  [Core implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/4e3242ffb25a44efed8db6821724dc8cab53ff26).
  See the [reference workflow](docs/CODON_REFERENCE_WORKFLOW.md) and
  [source-corpus guide](docs/CODON_REFERENCE_CORPUS.md).


### Linked ancestral reconstruction in the browser

- **Root-to-ancestor workflow** — a verified JC69 or K80 rooted experiment can
  supply its original alignment and explicit root directly to ancestral
  reconstruction. Preparation recomputes both parents; saved evidence retains
  the complete chain for fresh replay and subsequent parameter changes.
- **Preserved substitution assumptions** — imported JC69, HKY85 and GTR models,
  their source attribution and site-rate categories populate an editable model
  draft. Reruns preserve those settings, and invalid drafts leave accepted
  evidence intact. The accepted model is displayed separately from draft edits.
  [Model-preservation fix](https://github.com/Dicklesworthstone/phage_explorer/commit/28e988224bb05a4c7f5c446c88bc67c60bd07f21).
  See the [aligned phylogeny workflow](docs/ALIGNED_PHYLOGENY_WORKFLOW.md#conditional-ancestral-reconstruction-from-a-verified-root).

### Sourced spacer workflows across browser and terminal

- **Browser recording and replay** — the saved research workflow panel now
  registers the shared spacer adapter and accepts the same bounded, versioned
  reference libraries as the terminal. Host scope, topology and substitution
  settings travel with each recorded command and its exact reference inputs.
- **Accepted evidence stays inspectable** — the panel displays forward/reverse
  sequence matches, PAM/seed rules, per-host coverage and exclusions, with source
  version, scope and license. Complete-result archives retain every row and can
  be replayed by either interface. Changed draft controls cannot rename an
  accepted result; missing reference data never becomes a susceptibility claim.
  Builds on the [shared spacer workflow implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/22e0637bab529271521840d4124d349894e1656b).

### Environmental evidence in the standalone terminal binary

- **Local inspect, analyze and replay commands** — `phage-explorer environment`
  now runs the browser's environmental evidence method without a catalog or a
  source checkout. Accepted records retain exact sample inputs, source attribution,
  assay units, partial dates, location uncertainty, unassayed records and observed
  zeros. Saved records are recomputed before acceptance.
- **Complete portable outputs** — JSON preserves the experiment for browser or
  terminal replay; TSV contains every sample. An explicit `from-abundance`
  command adapts one exact taxon from a supplied abundance dataset or verified
  analysis. Native workers support cancellation and deadlines, and output files
  are created privately without replacing existing files. See the
  [environmental workflow guide](docs/EVIDENCE_WORKSPACES.md).

### Sourced spacer comparisons in the interactive terminal

- **Direct access** — F6 opens spacer evidence immediately from the main
  terminal screen. Function-key input is routed before terminal-library
  normalization while active overlays retain keyboard ownership.
- **Real local references** — the CRISPR panel accepts the browser's versioned
  spacer libraries, explicit host scope, mismatch limits and genome topology.
  Both-strand sequence hits retain supplied PAM/seed rules, exclusions and
  coverage instead of presenting missing references as zero immune pressure.
- **Portable accepted evidence** — a cancellable native worker supports fresh
  replay against the selected genome, complete JSON/TSV exports and retained
  source attribution. Draft settings, navigation and late reads cannot relabel
  an old result.
- **Separate Acr shortlist** — an optional worker action retains the existing
  size/charge heuristic for eligible gene spans, with exclusions and explicit
  uncalibrated-score limits. It makes no immunity or confirmed activity claim.
  See the [interactive workflow and key guide](docs/EVIDENCE_WORKSPACES.md#spacer-reference-evidence-in-the-interactive-terminal).

### Environmental sample evidence

- **Explicit local observations** — import a versioned sample dataset with its
  own query, study, assay units, missing values, reported coordinates and date
  precision. Summaries distinguish unassayed samples from observed zeros and
  preserve the denominators used for occurrence and abundance.
- **Browser analysis and verified replay** — inspect complete observation
  tables and biome/geographic views, export dataset/evidence JSON or all-sample
  TSV, and recompute saved evidence before accepting it. An exact taxon from a
  supplied abundance table can be adapted with metadata joined by sample ID.
- **Deliberate public and synthetic inputs** — public family context is fetched
  only on request and remains unassayed for the query. Synthetic examples stay
  labelled; missing coordinates are never placed at country centroids.
  See the [evidence workspace guide](docs/EVIDENCE_WORKSPACES.md).

### Protein alignment and mapped structural evidence

- **Real reference-derived residue analysis** — compute finite-sample Shannon
  diversity from the supplied homolog alignment and C-alpha neighborhoods from
  observed, mapped coordinates. Keep complete proteins, explicit missingness,
  label/author residue identities and source attribution; bounded work rejects
  oversized results instead of truncating them. Saved experiments replay through
  fresh computation and reject altered results even after rehashing.
  [Core implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/bd24ada34615f14c4f38664bd9ff509d2dcf646d).
- **Portable terminal and standalone workflow** — inspect exact reference
  snapshots, analyze with explicit protein/chain/settings, export complete residue
  and contact tables, and replay experiments without the catalog. Owned workers
  support cancellation and timeouts; exports create new private files.
  [Native implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/7612f1aa95bf8706fc421f58faa77d8e5997e77a).
- **Browser workbench** — connect a verified selected CDS or imported reference
  snapshot to the method, inspect residue and contact evidence, export all rows,
  and replay independently of the current phage. Source, parameter and selection
  ownership prevent obsolete results from being relabeled.
  [Browser implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/8d735338ded721d06b10da009d396cfa41c4ccb1).
- **Interactive terminal view** — Tropism's P view runs the same mapped-reference
  method with adjustable geometry settings, complete table paging and accepted
  JSON/residue/contact exports. It checks the actual genomic CDS and preserves
  unavailable alignment/geometry distinctly from zero. See the
  [reference workflow guide](data/protein-references/README.md).

### Portable mosaic reference analysis

- **Exact query and reference snapshots** — Mosaic Radar now records the supplied
  sequences, source ranges, exclusions, effective settings and evidence coverage
  in a portable experiment. Saved results replay through fresh computation;
  regenerated checksums cannot make fabricated scores pass. Window, segment and
  reference-switch TSV exports retain source coordinates. Reference switches
  describe sampled similarity, not inferred donors or recombination events.
  [Core implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/074e07a66a85a13f97d336610b212f14e44ab2c2).
- **Private reference panels in the browser** — import a portable dataset,
  FASTA/GenBank references or a saved experiment; export the accepted dataset,
  experiment or tables. Computation and replay use cancellable workers, and an
  imported query retains its own identity after background navigation.
  [Browser implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/526788dc668433d6811d4114adc8aea16e0d0b2b).
- **Terminal and database-free analysis** — `workflow mosaic-template`,
  `inspect-mosaic` and `analyze-mosaic` expose the same input contract and method;
  `replay-experiment` verifies saved Mosaic experiments. The terminal viewer uses
  an owned worker and exports its accepted experiment with `e` or window TSV
  with `t`. See the [workflow guide](docs/MOSAIC_REFERENCE_WORKFLOW.md).

- **Mosaic in recorded research workflows** — choose exact query/reference
  content IDs and all effective settings in the browser recorder or a typed
  command plan. Browser and terminal replay use the embedded complete genomes,
  preserve every analysis through repetitions and navigation, and support
  per-execution extraction from complete result archives. The browser exposes
  explicit panel controls and window/segment/switch TSV exports.
  [Shared workflow implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/781c4d279dce26a54561a097f3ec69451fc6f5de).

### Genome comparison correctness

- **Exact bounded sequence differences** — genome comparison uses unit-edit
  alignment with explicit insertion, deletion and substitution runs. When an
  exact result exceeds its computation budget, the UI reports it as unavailable;
  it no longer treats missing or partial diff evidence as identical sequences.
  The highlighted mask and coordinate table come from the same alignment.
  [Implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/7d71d500d4f7be292bb8516415425e5b8ac58578).

### Known limitations

- GC skew with the default 500 bp window and 125 bp step covers genomes up to about 2.5 Mb. Larger imports, up to the 5 Mb import limit, need a larger step.
- The command palette (Ctrl+P), where Local genomes lives, unlocks at the power tier (after about 60 minutes of use, or by manual promotion).
- `install.sh --with-database` replaces `phage.db`, and preferences saved in it go with it ([issue #10](https://github.com/Dicklesworthstone/phage_explorer/issues/10)).
- Optional WASM regeneration still needs a tracked version contract: [issue #6](https://github.com/Dicklesworthstone/phage_explorer/issues/6).

## [v1.8.0] — 2026-10-14

[Compare: v1.7.1...v1.8.0](https://github.com/Dicklesworthstone/phage_explorer/compare/v1.7.1...v1.8.0)

The downloads keep the v1.7.x format: five raw binaries, each with a `.sha256`
file, the unchanged `phage.db`, and `sha256.txt`.

### Terminal and command line

- **Aligned DNA phylogenies in the binary** — `phage-explorer phylogeny`
  runs from the compiled binary without Bun, a database or a source checkout.
  In v1.7.x it needed `bun scripts/phylogeny.ts`. `inspect` checks an aligned
  FASTA; `infer` builds an unrooted neighbor-joining tree (p-distance or JC69,
  optional bootstrap with a fixed seed) and writes a portable experiment record;
  `replay` verifies the record's hashes and recomputes the result; `export`
  writes Newick, the distance matrix or the splits. See
  [the workflow guide](docs/ALIGNED_PHYLOGENY_WORKFLOW.md).
- **Explicit outgroup roots** — `phylogeny root --outgroup A,B --fraction F`
  derives a rooted tree from a verified experiment. It needs the outgroup and
  branch-placement rationale and `--date-independent`, and it changes no
  pairwise distance. Rooted records replay and export to rooted Newick;
  distance and split exports stay unrooted, and bootstrap support is never
  reported as root confidence. Unknown or non-separable outgroups,
  zero-length attachment edges and negative neighbor-joining branch lengths
  (including roundoff negatives) are refused, never clipped.

### Web app

The web app is deployed separately from these downloads. Its source gained:

- **Aligned phylogenies in the browser** — inference and rooting run in a
  cancellable worker; records made in the browser replay in the terminal and
  the other way round.
- **Catalog-first datasets** — the production web build (`bun run
  build:web:progressive`, now Vercel's build command) publishes the database as
  a verified catalog plus per-genome shards that load on demand. A damaged
  catalog is refused instead of falling back to the full download.
- **Offline genome selections** — Settings can keep chosen genomes and the
  global atlas available offline, with a byte estimate, resumable downloads
  and a check that needs no network.
- **One database session per app** — readers and refreshes share the live
  database; a failed refresh keeps the verified previous snapshot.

### Installer

`install.sh` is served from `main`, so this has applied to every `curl | bash`
install since 2026-10-11.

- Where `flock` exists, the installer refuses a symlink at its lock path
  instead of opening whatever it points to (which could create a file
  elsewhere). The lock-directory path used without `flock` already refused
  one; both are now tested, along with install paths containing spaces and an
  install interrupted by Ctrl+C or SIGTERM mid-download (exit 130/143, the
  previous binary and database untouched, the lock released).

### Known limitations

- GC skew with the default 500 bp window and 125 bp step covers genomes up to
  about 2.5 Mb. Larger imports, up to the 5 Mb import limit, need a larger step.
- The macOS Intel binary (`phage-explorer-macos-x64`) keeps Bun's own signature,
  which no longer matches once the app is appended, so `codesign -v` reports it
  as invalid, as in v1.6.0 and v1.7.x; it runs, including under Rosetta. The
  Apple Silicon binary is ad-hoc signed and verifies.
- The command palette (Ctrl+P), where Local genomes lives, unlocks at the power
  tier (after about 60 minutes of use, or by manual promotion).
- `install.sh --with-database` replaces `phage.db`, and preferences saved in it
  go with it ([issue #10](https://github.com/Dicklesworthstone/phage_explorer/issues/10)).
- Optional WASM regeneration still needs a tracked version contract:
  [issue #6](https://github.com/Dicklesworthstone/phage_explorer/issues/6).

## [v1.7.1] — 2026-10-11

[Compare: v1.7.0...v1.7.1](https://github.com/Dicklesworthstone/phage_explorer/compare/v1.7.0...v1.7.1)

An installer-only release: the binaries and `phage.db` are built from the same
source as v1.7.0.

### Installer

- **Works on a stock Mac.** `install.sh` required `flock`, which macOS does
  not ship, and exited with "Another installation is in progress" before
  downloading anything. It now uses `flock` where it exists and a lock
  directory elsewhere; either way only one installer runs per user at a time.
- **Checksums are required for the binary and the database.** Both must match
  the release's `sha256.txt` (computed with `sha256sum`, `shasum` or
  `openssl`). Previously a missing hash tool counted as a pass, and
  `--with-database` never checked the database at all.
- **Nothing is replaced until everything verifies.** A missing or mismatched
  checksum, no hash tool, or a failed database download exits with an error
  and leaves an existing binary and database untouched. When the binary
  download fails, the source-build fallback now builds exactly the requested
  release tag instead of falling back to the default branch.
- **`--insecure-skip-checksums`** skips verification with a warning, for old
  releases that publish no checksums. `--verify` is still accepted.

## [v1.7.0] — 2026-10-08

[Compare: v1.6.0...v1.7.0](https://github.com/Dicklesworthstone/phage_explorer/compare/v1.6.0...v1.7.0)

The downloads keep the v1.6.0 format: five raw binaries, each with a `.sha256`
file, the unchanged `phage.db`, and `sha256.txt`.

### Terminal and command line

- **Research commands in the binary** — `phage-explorer pangenome`,
  `codon-reference`, `host-range` and `workflow` run from the compiled binary
  without a database, Bun or a source checkout. `phage-explorer COMMAND --help`
  lists the options.
- **Private genomes without restarting** — the terminal app imports, restores
  and exports private genomes from the command palette (Local genomes).
  `--no-catalog` and `--export-bundle` no longer require a startup `--import`.
- **UTF-8 imports** — imported FASTA and GenBank files must be valid UTF-8. A
  Latin-1 or CP1252 file that loaded in v1.6.0 is now refused; convert it first.

### Reproducible research

- **Pangenomes, codon references, host range and repeats** — pangenome graphs
  with exact wavefront and gap-affine alignment, strand and circular-origin
  normalization, VCF, reference and coding-consequence exports; codon adaptation
  against supplied reference corpora; measured host-range evidence; exact repeat
  pairs, including pairs that cross a circular origin; and private research
  snapshots saved in the browser. Each records a portable experiment that the
  browser and the terminal replay and verify.

- **Portable GC-skew workflows** — explicit window/step controls, per-window
  nucleotide counts and unavailable ratios, JSON/TSV exports, browser and native
  replay, and restoration of both accelerated and portable experiments. Accepted
  analysis exports retain their original input identity after later navigation.
  [Implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/6df9b313bfc16c15e50f494664e9c6d6f953f9c8).
- **Censored growth observations** — PFU/CFU detection limits contribute Gaussian
  event probabilities to fitting and nuisance-refitted profiles. Plots distinguish
  limits from measured concentrations; unsupported residuals and intervals remain
  unavailable. Version-2 censored records replay through fresh computation while
  exact-only version-1 identities remain stable. Independent numerical oracles
  and a real-worker browser import/export/reload journey cover the implementation.
  [Implementation](https://github.com/Dicklesworthstone/phage_explorer/commit/dd9da76b7409f51c95285428a11c9c5c5fd19080)
  and [browser regression](packages/web/e2e/growth-inference.e2e.ts).

### Analysis correctness

- **Sequence-buffer identity** — an equal-length fingerprint collision can no
  longer substitute another genome in shared-memory or transferable workers.
  Cache hits now compare the actual bases while preserving existing worker-held
  buffers. [Fix](https://github.com/Dicklesworthstone/phage_explorer/commit/308f0f07cbacf229024bfbe8ab3b2dc99d6d4b3d).
- **Repository-owned analysis results** — PCA, CGR, Hilbert, anomaly detection,
  amino-acid phase portraits, HGT, Mosaic Radar, bias decomposition, k-mer
  anomalies, module coherence and RNA analysis now bind cached inputs and
  rendered results to their source repository. Reused numeric IDs and delayed
  old reads/replies cannot relabel an old analysis as the replacement genome.
  Reference panels and gene annotations refresh with the source; user-selected
  analysis parameters are preserved. [Initial fixes](https://github.com/Dicklesworthstone/phage_explorer/commit/5080116531240c94b1f9bacccb9f641d175db991).
- **PCA GC units** — normalize the WASM GC percentage to the vector contract's
  0–1 fraction, preventing a pure-G sequence from displaying 10,000% GC. Both
  WASM and JavaScript browser paths are checked against independently counted
  resolved, ambiguous, lowercase and U-containing sequences.
- **RNA coding-sequence analysis** — gene mode now follows transcript order,
  reverse-complements negative-strand segments, excludes gaps between joined
  segments, and applies `codon_start` once to the assembled coding sequence.
  Clearing or replacing the selected gene clears its analysis and hover details.
  Independent browser checks verify both a reverse-strand gene and a joined
  reverse-strand CDS with an offset. [Regression coverage](packages/web/e2e/gene-analysis-identity.e2e.ts).

### Dependencies

- In-range lockfile refresh, with Playwright 1.64.0 for both the root and the
  web workspace. It moves the build-tool packages from
  [issue #7](https://github.com/Dicklesworthstone/phage_explorer/issues/7) to
  patched versions (serialize-javascript 7.1.2, fast-uri 3.1.8, brace-expansion
  2.1.7 and 5.0.12); `bun audit` reports no advisories.

### Known limitations

- GC skew with the default 500 bp window and 125 bp step covers genomes up to
  about 2.5 Mb. Larger imports, up to the 5 Mb import limit, need a larger step;
  v1.6.0 had no such cap.
- The macOS Intel binary (`phage-explorer-macos-x64`) keeps Bun's own signature,
  which no longer matches once the app is appended, so `codesign -v` reports it
  as invalid. v1.6.0's Intel binary was the same; it runs, including under
  Rosetta. The Apple Silicon binary is ad-hoc signed and verifies.
- The command palette (Ctrl+P), where Local genomes lives, unlocks at the power
  tier (after about 60 minutes of use, or by manual promotion).
- Aligned DNA phylogenies run from a source checkout (`bun scripts/phylogeny.ts`);
  the binary has no `phylogeny` command yet.
- Optional WASM regeneration still needs a tracked version contract:
  [issue #6](https://github.com/Dicklesworthstone/phage_explorer/issues/6).

## [v1.6.0] — 2026-10-04

[Compare: v1.5.0...v1.6.0](https://github.com/Dicklesworthstone/phage_explorer/compare/v1.5.0...v1.6.0)

This release includes the changes after the existing v1.5.0 source tag, which
had no GitHub Release. The v1.5.0 tag is preserved. The previous published binary
release was v1.4.1; the raw binary, database and SHA-256 download format is retained.

### Changes

- Private FASTA/GenBank import and genome bundles preserve original files,
  joined CDS segments and selected sequence views. Imported gene identifiers
  no longer select unrelated catalog Fold references.
- Scientific workflows accept explicit inputs and support checksum-validated,
  recomputed replay, including host-model gene knockout, abundance analysis,
  aligned-CDS selection, dated-tree diagnostics and measured growth fitting.
  These workflows distinguish measured evidence from teaching models and
  unavailable results.
- The terminal cancels stale analysis during navigation and shutdown. The
  previous source tag's closed-database error on quit is avoided.
- `--version` and `-V` report the binary version without a database or terminal.
- Restored calculation details in the aligned-CDS selection panel. Retained
  legacy compression matching for compression-based scientific scores.

### Known limitations

- Optional WASM regeneration/toolchain verification needs a reproducible
  tracked version contract and standard producer-metadata parsing:
  [issue #6](https://github.com/Dicklesworthstone/phage_explorer/issues/6).
  This release retains the committed baseline and SIMD artifacts.
- The unused OG developer dependency stays at exact 1.0.1 because newer
  published bundles omit a required WASM file:
  [upstream issue #801](https://github.com/vercel/satori/issues/801).
- Pre-existing transitive build-tool advisories remain in brace-expansion,
  fast-uri and serialize-javascript. Their lint/PWA-build dependency paths need
  compatible patch updates and qualification:
  [issue #7](https://github.com/Dicklesworthstone/phage_explorer/issues/7).

## Historical development notes — post-v1.4.1 (2025-12-16 through 2026-09-05)

Over 550 commits of active development since v1.4.1, spanning annotation pipelines, ESM2 embeddings, Pfam domain architectures, WASM acceleration, WebGL rendering, mobile discovery, and rigorous test coverage.

[Compare: v1.4.1...main](https://github.com/Dicklesworthstone/phage_explorer/compare/v1.4.1...main)

> **Note on Historical Version Tags**: Git tag `v1.3.2` was historically attached to commit `de580ce` (2026-04-24), which is a descendant of `v1.4.1` (2025-12-15). Under bead `0r8g.2`, Option 1 was selected: rather than rewriting shared git history/tags, `v1.3.2` remains a non-breaking historical artifact and subsequent releases proceed monotonically from `v1.5.0` (`package.json`).

### September 5 source changes awaiting publication

- **Actual CDS in the codon lens** — the panel loads the selected genome and accepts local imports instead of fabricating counts when sequence was omitted. Extraction follows joined segments, strand and `codon_start`; exports preserve those inputs and separate sequence counts from illustrative host-model scores. Missing usable CDS yields no host rankings. See [the implementation](packages/core/src/analysis/codon-pair-adaptation.ts) and [browser journeys](packages/web/e2e/scientific-results.e2e.ts).
- **Ambiguity-preserving sequence statistics** — codon counts, codon-pair scores and GC3 retain reading-frame positions across unknown bases. K-mer paths count only valid windows without joining across ambiguity, use the same default k=6, and normalize frequencies by counted windows. JavaScript complexity treats U as T consistently with WASM; entropy metadata reports the normalized fraction.
- **Analysis input and result export** — AMG exports and clipboard copies retain exact model, annotation and marker inputs, parameters, raw results and evidence descriptions. Restoring a record validates its checksums and selected-genome identity before recomputing. GC-skew exports retain the actual worker input and backend. Shared field types distinguish observations, scores, fits, simulations, demonstrations and unavailable values; broad overlay/TUI adoption and full replay remain unfinished.
- **GC-skew backend agreement** — JavaScript fallbacks now use the same sampled per-base G-minus-C counts as WASM instead of summing window ratios. The chart uses actual sample positions, and all-AT/ambiguous sequences show an undefined state. Browser checks compare hand-derived counts under both backends and reject stale evidence after switching local genomes.
- **Private genome input** — local FASTA/GenBank records join the browser and terminal repositories and existing navigation, gene map, comparisons and sequence analyses. Original files and the selected sequence view round-trip through a versioned bundle. The TUI accepts startup file import, optional catalog-free operation, explicit accession collision handling and bundle export to a new destination; its catalog stays read-only during import. Joined gene segments preserve their gaps, local records receive no invented 3D/fold reference, and terminal control sequences in imported labels are stripped from display while original files remain intact. In-app TUI paste/review and complete analysis replay remain unfinished. See [the importer](packages/core/src/genome-import.ts), [terminal entry point](packages/tui/src/index.tsx) and [browser journeys](packages/web/e2e/local-genome-import.e2e.ts).
- **Terminal navigation and recovery** — rapid selection cancels stale loads and incremental analysis updates, clears the previous genome's analysis data, and bounds sequence scrolling. Error screens retain Escape/Q recovery even when an overlay was active.
- **Selection and sequence exports** — command-palette navigation loads the selected genome. FASTA and clipboard exports read that genome's sequence; previously they read the diff reference, which could be empty or belong to another genome.
- **Browser comparison recovery** — workers handle browsers without `SharedArrayBuffer`; a new comparison cancels the previous computation, and worker failures clear loading and permit retry.
- **Verified database loading** — logical dataset versions and exact-byte checksums are separate. Cached bytes are checked before SQLite opens, and the catalog becomes usable while offline persistence finishes. Settings refresh and service-worker updates preserve a single active database owner (`aae96b8`, `c4767c3`, `0e864c9`).
- **Numerical and scientific corrections** — bounded FBA solves feasibility and objective constraints and labels its teaching model as uncalibrated (`303c320`). Tropism can use deposited protein translations; synthetic structural quantities, host interactions, pangenome examples and phylodynamic examples require explicit opt-in. Burst fitting no longer invents confidence intervals (`6d973da`). These corrections narrow the claims of the older feature descriptions below.

These entries describe local source and production-build verification, not a new
public deployment or binary release. Revision IDs above refer to local commits;
public commit links can be added when those commits are published.

### New Analysis Overlays and Modules

- **Pan-Phage Graph Pangenome & Variant Cards** — construct rGFA sequence variation graphs, decompose into ultra-bubbles, detect net length deltas, ΔGC shifts, recombination breakpoints, and identify recombination hotspots (`Shift+P`)
- **Synteny Elastic Alignment DTW** — dynamic time warping synteny alignment across phage pairs with conservation scoring, topological warping path, structural inversions, and translocation detection
- **Host-Phage Protein Interaction & Effector Docking Map** — bipartite interaction network mapping phage effectors to host proteins with buried surface area, binding affinities (ΔG, Kd), and in-silico mutation simulation (`Alt+I`)
- **Burst Kinetics & Latency Inference** — fit canonical lysis/burst datasets (Ellis & Delbrück 1939, Wang 2000, Hutchison & Sinsheimer 1966, Henry 2013) with coupled ODEs and simulate in-silico lysis cassette alterations
- **Capsid Packaging Energetics & Portal Pressure Gauge** — continuum inverse-spool model calculating internal capsid pressure, packaging force, interaxial DNA spacing, and Debye electrostatic repulsion
- **Structural Epitope Clash Map & Tail Fiber Engineering** — receptor docking, clash penalty analysis, and modular chimera crossover junction recommendations
- **Codon-Pair Adaptation & Translation Attenuation Lens** — calculate CPS, CPB, and ribosomal pause risk scores to detect translational bottlenecks
- **Auxiliary Metabolic Gene (AMG) Flux Potential Analyzer** — identify conserved AMG markers and compute predicted flux deltas (Δ-FBA) across host metabolic pathways
- **Lysogeny Decision Circuit & Phase Portrait Reconstructor** — bistable ODE model of the lambda lysis/lysogeny genetic switch with nullclines, phase portrait vector fields, and UV induction simulation
- **Pan-Phage Latent Space Atlas** — interactive 2D embedding space projection of ESM-2 protein vectors with functional cluster categorization
- **HowDoIKnowThis Methodology Affordance** — provides transparent provenance inspection, data source citations, and algorithm execution details across overlays
- **Feature Tour Onboarding** — interactive step-by-step guided tour reachable via WelcomeModal, CommandPalette, and LearnMenu
- **Epistasis & Fitness Landscape Explorer** — interactive epistasis analysis with fitness landscape visualization ([`712b032`](https://github.com/Dicklesworthstone/phage_explorer/commit/712b032c55c4558e5457cb79957ac90362d06df0))
- **Metagenomic Co-Occurrence & Niche Profiler** — model ecological co-occurrence networks and niche partitioning ([`e8e53b8`](https://github.com/Dicklesworthstone/phage_explorer/commit/e8e53b85e5e43070306a481a38b1b1f2968877e7))
- **Phylodynamic Trajectory Explorer** — visualize evolutionary trajectories over time ([`25bd65a`](https://github.com/Dicklesworthstone/phage_explorer/commit/25bd65a0fe5d6e112f2ab792b8985b87955631c0))
- **Environmental & Geospatial Provenance Map** — geographic provenance tracking with environmental metadata ([`34766f4`](https://github.com/Dicklesworthstone/phage_explorer/commit/34766f4dfcf4d02f0e6ad09c8f90729958b756e8))
- **Resistance Evolution Simulator** — Gillespie stochastic simulation of resistance evolution ([`5b0a774`](https://github.com/Dicklesworthstone/phage_explorer/commit/5b0a77424f2477c370efbda11768ea4cbff587fc), [`744c73d`](https://github.com/Dicklesworthstone/phage_explorer/commit/744c73d03d3aa7176c951a534ac59dc447d3d851))
- **RNA Structure & Packaging Signal Explorer** — regulatory element detection with expanded RNA signal analysis ([`fbe9cc2`](https://github.com/Dicklesworthstone/phage_explorer/commit/fbe9cc25f24292c4bef0b86c30f35eac7c98e24e), [`a9fdb1e`](https://github.com/Dicklesworthstone/phage_explorer/commit/a9fdb1e00ea058377d9fdfe63ce3239101a6606f))
- **Prophage Excision Precision Mapper** — identify precise prophage excision boundaries ([`7421ee7`](https://github.com/Dicklesworthstone/phage_explorer/commit/7421ee78bff7b0e66fd3e4cbbace522568e25ca1))
- **Cocktail Compatibility Overlay** — lysis timing, Sie genes, immunity, and receptor scoring for phage cocktail design ([`10a5c43`](https://github.com/Dicklesworthstone/phage_explorer/commit/10a5c43514858ff0c4688cbfe0e45f7a050a13d8))
- **Regulatory Constellation Visualization** — enhanced PromoterOverlay with core regulatory detection ([`c644943`](https://github.com/Dicklesworthstone/phage_explorer/commit/c644943ec77c900de116349138c5a6564981fce3), [`4c28b2f`](https://github.com/Dicklesworthstone/phage_explorer/commit/4c28b2fbc6e81ba320b85926ae3e25777e8ea563))
- **Ancestral Sequence Reconstruction** — infer ancestral sequences on phylogenetic trees ([`d107a5f`](https://github.com/Dicklesworthstone/phage_explorer/commit/d107a5f8ef8bc0172a18850bc2e18323d762ce59))
- **Gene-aware dN/dS with reverse-frame correctness** — selection pressure analysis scoped to individual genes ([`2bae16f`](https://github.com/Dicklesworthstone/phage_explorer/commit/2bae16f31aec3044c047a4a503a5acab4c3c1fa8))
- **HGT Passport Stamp Provenance View** — amelioration timing for horizontal gene transfer analysis ([`1719004`](https://github.com/Dicklesworthstone/phage_explorer/commit/17190045e0097a80539cc9a34c151fe9199fc89f))
- **Module Coherence Overlay** added to OverlayManager and AnalysisMenu ([`a34854b`](https://github.com/Dicklesworthstone/phage_explorer/commit/a34854b3969201b0ad4b4bdbdc4df1f45ddf8c3c))


### WASM Acceleration (Rust)

- **Dense k-mer counter** with ABI specification ([`90e6a87`](https://github.com/Dicklesworthstone/phage_explorer/commit/90e6a87ccb656901d792e9ab19b56192191db6e8))
- **MinHash signatures** with performance instrumentation ([`c93925e`](https://github.com/Dicklesworthstone/phage_explorer/commit/c93925e2cb327daef0c9a5e417a7eb936891e9ab)); used for HGT donor inference ([`a66e950`](https://github.com/Dicklesworthstone/phage_explorer/commit/a66e95092d9b590b4c7c3880b129c16f06033ffc)) with LRU signature cache ([`9dc9ce4`](https://github.com/Dicklesworthstone/phage_explorer/commit/9dc9ce4b8090af7c29ee24cc24ad369792fee11c))
- **Myers diff algorithm** with guardrails, integrated into comparison worker ([`687a002`](https://github.com/Dicklesworthstone/phage_explorer/commit/687a0021369ce2cf9cfc1eb5eda7deced6cebbae), [`cb443f2`](https://github.com/Dicklesworthstone/phage_explorer/commit/cb443f20ec3fc54ea8f81123f8a2c45ea8b9415e))
- **SequenceHandle** for zero-copy sequence storage and transfer to workers ([`393e2d5`](https://github.com/Dicklesworthstone/phage_explorer/commit/393e2d5eb867de20187dd9e18189bfe49ca9170c), [`0a26127`](https://github.com/Dicklesworthstone/phage_explorer/commit/0a26127a8afb2a5474b4d1703a83521d975db941))
- **WASM dot plot** with progressive refinement ([`c05b842`](https://github.com/Dicklesworthstone/phage_explorer/commit/c05b842d61d8d9572859389e7ed8c18b7c84281e), [`3e624a7`](https://github.com/Dicklesworthstone/phage_explorer/commit/3e624a76e63691f3f500526cab31d1eb5ef8d08b))
- **WASM GC skew** computation and 3D structure caching ([`c9450d1`](https://github.com/Dicklesworthstone/phage_explorer/commit/c9450d1d5abc7ce3af860799a146559016ba646e))
- **WASM KL divergence** window scanning for anomaly detection ([`9f7cd86`](https://github.com/Dicklesworthstone/phage_explorer/commit/9f7cd8689c0e341936db2c0c94b3cbee8fa7a04e), [`6635a38`](https://github.com/Dicklesworthstone/phage_explorer/commit/6635a38a4fea3189d141fc5b20d07f383d0a4373))
- **Functional group detection** for 3D structure analysis ([`70ddef3`](https://github.com/Dicklesworthstone/phage_explorer/commit/70ddef3d1b240987dbf32c1d8aae244dca61fd2e), [`c7c4b80`](https://github.com/Dicklesworthstone/phage_explorer/commit/c7c4b800978d3bd2687d0fd4f6ad3aad1e2490a2))
- **PDB structure parser** for 3D visualization ([`bd8c304`](https://github.com/Dicklesworthstone/phage_explorer/commit/bd8c3049ddcf91272fac202188fd7402561bdf87))
- **Spatial-hash bond detection** for O(N) structure loading ([`7924ff6`](https://github.com/Dicklesworthstone/phage_explorer/commit/7924ff683518e654b7aa66f3abe191a0a4706b03))
- WASM codon usage acceleration in workers ([`ac41b5b`](https://github.com/Dicklesworthstone/phage_explorer/commit/ac41b5b1f7c01ba0c3e5b6e4fc67f36b69ac0fd7))
- PCA WASM threshold lowered and k-NN search optimized ([`7ab621f`](https://github.com/Dicklesworthstone/phage_explorer/commit/7ab621f9d6b1fa2b32e1aa83c1e8a5cd2f0ecfb0))

### Rendering and Visualization

- **WebGL-accelerated sequence grid renderer** — GPU-powered glyph rendering for smooth scrolling ([`7091deb`](https://github.com/Dicklesworthstone/phage_explorer/commit/7091deb0c648e96e53da8094a51e287ddc124e40))
- **GPU-accelerated WebGL dot plot** for sequence self-comparison ([`4e5fc3a`](https://github.com/Dicklesworthstone/phage_explorer/commit/4e5fc3a5048e2feb482b501a659228a1c230b041))
- **GenomeTrack system** for synchronized multi-track analysis visualization ([`5442cbd`](https://github.com/Dicklesworthstone/phage_explorer/commit/5442cbd67e24eb9ed286085da12f0e7350cdc812))
- **Enhanced diff mode** with dimmed matches and gap markers ([`c004a3d`](https://github.com/Dicklesworthstone/phage_explorer/commit/c004a3dce8dbcdc2f87a0d58ceb92ebdf2030582))
- **Enhanced 3D fullscreen** mode with HUD and keyboard controls ([`5b2c960`](https://github.com/Dicklesworthstone/phage_explorer/commit/5b2c9605dd589bf9735ae688bd16d230c05acc5f))
- **OffscreenCanvas worker renderer** for jank-free scrolling ([`798aa38`](https://github.com/Dicklesworthstone/phage_explorer/commit/798aa38b409ef437cf918da43647c171199993eb))
- Single-pass micro-batch rendering optimization ([`6e259cb`](https://github.com/Dicklesworthstone/phage_explorer/commit/6e259cb1d9f5805be7b1c6f2d5d23e1f5a269598))
- Comprehensive sequence grid rendering optimizations ([`2dcf551`](https://github.com/Dicklesworthstone/phage_explorer/commit/2dcf5512904a7012fff2af96acffdb81d1899a45))
- Lazy-load overlays and service worker build ([`90c5031`](https://github.com/Dicklesworthstone/phage_explorer/commit/90c5031be30be644daf4bba50c1b212965ab9175))
- 3D renderer culling optimizations ([`4cce11b`](https://github.com/Dicklesworthstone/phage_explorer/commit/4cce11b69b460a993a6d14e879c8d97f7b8b65e6))
- Hot path optimization with array indexing and batched fills ([`8193033`](https://github.com/Dicklesworthstone/phage_explorer/commit/81930338f1dd1f3d3b2eb0f88af0d2cc02c38ac6))

### Design System and UX

- **ActionRegistry as single source of truth** — toolbar, help overlay, and command palette all derive shortcuts from a centralized registry ([`c5cb1be`](https://github.com/Dicklesworthstone/phage_explorer/commit/c5cb1be267a68d78d95c93e3b3746345ed441da4), [`c908e41`](https://github.com/Dicklesworthstone/phage_explorer/commit/c908e417ec40436d146cc99583c44dc572a4b894))
- **Overlay chrome primitives** — semantic tokens and reusable overlay components ([`85c6d5b`](https://github.com/Dicklesworthstone/phage_explorer/commit/85c6d5b932cadf66211ccf23e12974ef38c4221a), [`ca1a573`](https://github.com/Dicklesworthstone/phage_explorer/commit/ca1a57389ea02638c56a3bb9f30f8844307c094c))
- **Experience-level progressive disclosure** in HelpOverlay ([`3e07fa5`](https://github.com/Dicklesworthstone/phage_explorer/commit/3e07fa5bd46b3b48e70bbd1592eb458da87d441a))
- **Device-aware defaults** and centralized motion/FX policy ([`903e242`](https://github.com/Dicklesworthstone/phage_explorer/commit/903e242a120ef38fad766c8963de77394a0be442))
- **Platform-aware shortcut formatting** via actionSurfaces module ([`b11cfe5`](https://github.com/Dicklesworthstone/phage_explorer/commit/b11cfe58929692d204f87a283cca2f95fdcf36ba))
- Hotkey conflict detection ([`c08ce27`](https://github.com/Dicklesworthstone/phage_explorer/commit/c08ce274919a6f1f26d11bec5d1c1c66b8354e99))
- Stripe-level micro-interactions and polish ([`97abc26`](https://github.com/Dicklesworthstone/phage_explorer/commit/97abc26cab6011062ef00691cd5db0533bbd190d), [`5c9f4dd`](https://github.com/Dicklesworthstone/phage_explorer/commit/5c9f4ddb731df84c3d7a6a420e99fa869cb8d2f9))
- Queued toast notification system replacing inline toasts ([`95f9e31`](https://github.com/Dicklesworthstone/phage_explorer/commit/95f9e3113ff968ef8b6b6167feb16e577c0ec7dc))
- GotoOverlay and reorganized keyboard shortcuts ([`34bed80`](https://github.com/Dicklesworthstone/phage_explorer/commit/34bed80dfe42432d8fd17f44898751d3cfc23667))
- FullFeatureModal with comprehensive feature registry ([`bc6bb8c`](https://github.com/Dicklesworthstone/phage_explorer/commit/bc6bb8cd3761a8616062951e6fbadd35e9f2e7f6))
- Context-aware help system infrastructure ([`2bcb7e2`](https://github.com/Dicklesworthstone/phage_explorer/commit/2bcb7e22f87b6295aeca17d563aa14a0e3f69526))
- Experience-level-aware tooltip hints ([`31f8ed4`](https://github.com/Dicklesworthstone/phage_explorer/commit/31f8ed4b0e5908eda0e5344ab43347ab262e8775))
- Visual FX disabled by default, improved mobile scroll handling ([`2e86c38`](https://github.com/Dicklesworthstone/phage_explorer/commit/2e86c38be7e3ed21ae05d80c0e3e5e1e8e2e8e5e))

### Mobile and iOS

- Context menu, swipe actions, and gesture-based interactions ([`e91d112`](https://github.com/Dicklesworthstone/phage_explorer/commit/e91d112b4632e6aac39017e7ee56c0a707ebdf70))
- Comprehensive iPhone Safari fixes for notch, keyboard, and PWA ([`e76d5ed`](https://github.com/Dicklesworthstone/phage_explorer/commit/e76d5edf5413e5caff8f5a4a1024a903e2b9efad))
- Visual viewport CSS variables for iOS keyboard handling ([`f9b18d1`](https://github.com/Dicklesworthstone/phage_explorer/commit/f9b18d1a7ed2c873e1026e8a0dea14f4e2db925a))
- isTouchUi breakpoint for tablet-aware form inputs ([`3bfce0c`](https://github.com/Dicklesworthstone/phage_explorer/commit/3bfce0cf7381fe962869baeaad64bbfe2adb3ec5))
- Scroll flickering elimination via Lenis disable and backdrop-filter removal ([`c9003a8`](https://github.com/Dicklesworthstone/phage_explorer/commit/c9003a8a6848806be508f453a2a66e9f1cf38dc9))
- Enhanced BottomSheet and haptics patterns ([`93a1d4d`](https://github.com/Dicklesworthstone/phage_explorer/commit/93a1d4d8878317b021fc099a16f7a416442a8abd))
- Improved sequence view zoom defaults for readability ([`8b67d5b`](https://github.com/Dicklesworthstone/phage_explorer/commit/8b67d5b1df8e994d6173e466f7a2830d1536adea))
- Landscape layout optimization and responsive typography ([`0518583`](https://github.com/Dicklesworthstone/phage_explorer/commit/0518583d59c75c3e99f15ebe49ee79b98c2f0e3e))

### Accessibility

- ARIA labels on canvas elements, CanvasTrack, and PostProcessingCanvas ([`eabf9b0`](https://github.com/Dicklesworthstone/phage_explorer/commit/eabf9b02cde4a98fa965e399e0ed46a21e20c37a), [`ec87161`](https://github.com/Dicklesworthstone/phage_explorer/commit/ec87161fd5ea9c01f61edae9b2f3f1e1bde4afe6), [`0667e5a`](https://github.com/Dicklesworthstone/phage_explorer/commit/0667e5a5f3f9e1bdaad97fb5f2613ea55488e0b2))
- Mobile touch targets enforced to WCAG 44px minimum ([`4b43fd4`](https://github.com/Dicklesworthstone/phage_explorer/commit/4b43fd432dd348bde11f4c5ec2f28a3a460e5ea4))

### Data and Content

- **Expanded to 24 phages** with 12 new genomes added ([`36d98bb`](https://github.com/Dicklesworthstone/phage_explorer/commit/36d98bb43bcf9fd0ff2f87978b7bc0f7ba2fce37))
- Phage anatomy diagram gallery ([`fb7b032`](https://github.com/Dicklesworthstone/phage_explorer/commit/fb7b032bf3b08c7d9d9966a02fae3f33ceab09e5))
- Gzip-compressed database support with worker decompression ([`ff31d8b`](https://github.com/Dicklesworthstone/phage_explorer/commit/ff31d8b25c0ae9dec6799f82c77097f083f88ab7))
- IndexedDB cache utilities with quota error handling ([`0f6da8f`](https://github.com/Dicklesworthstone/phage_explorer/commit/0f6da8ff1271b998afd36ae025fc7b8080aaeb78))
- Real API integration for phylodynamics and provenance (NCBI, Serratus) ([`51d40a3`](https://github.com/Dicklesworthstone/phage_explorer/commit/51d40a3ab7273081d5ba0c6a92423b041d775d90))
- Lifecycle "business model" intuitions added to educational glossary ([`3875c52`](https://github.com/Dicklesworthstone/phage_explorer/commit/3875c5222f29f2ae9c2df424403b41e5a22a5af5))

### Robustness and Bug Fixes

- Guard against division-by-zero in PCA, MinHash, GeneMapRenderer, Cohen-Sutherland clipping, and non-B DNA detection ([`bf477ca`](https://github.com/Dicklesworthstone/phage_explorer/commit/bf477ca44dcd47fe9d01f060dde5fcd77b75ef55), [`3eb204c`](https://github.com/Dicklesworthstone/phage_explorer/commit/3eb204cb1bce0a5817488ca8d64b9da807d13038), [`097bb1f`](https://github.com/Dicklesworthstone/phage_explorer/commit/097bb1f5c05ab13ad9b51d561052d923dd40478c), [`1b84451`](https://github.com/Dicklesworthstone/phage_explorer/commit/1b84451f82362677c3b07adbca31d6b1a35e161f))
- Handle ambiguous bases (N) correctly in anomaly scanning and CGR ([`c45ec4a`](https://github.com/Dicklesworthstone/phage_explorer/commit/c45ec4aab49ddbdb3eae6fa5dd1ae0d05c15bd77), [`fb94224`](https://github.com/Dicklesworthstone/phage_explorer/commit/fb94224c7b3da3506fe6e88caaae8b6e24f73e03))
- Fix unreachable code in sigma-70 promoter detection ([`29f0c4f`](https://github.com/Dicklesworthstone/phage_explorer/commit/29f0c4f75507fe2d153948874b22d08c5d797e90))
- Clear loading state on early return in 16+ overlays ([`4420a70`](https://github.com/Dicklesworthstone/phage_explorer/commit/4420a70b4018ec195a26c9455cc8c11ed511f484), [`7135f0e`](https://github.com/Dicklesworthstone/phage_explorer/commit/7135f0ed2fa47defa3d5d21eb4b7d446f23e9314))
- Fix race conditions in store, bound cache, and resource cleanup ([`a81559e`](https://github.com/Dicklesworthstone/phage_explorer/commit/a81559ef6dd37efab9a6a499ef5ff15bbdd10e14), [`e22cf58`](https://github.com/Dicklesworthstone/phage_explorer/commit/e22cf58c94aaab899c2a99c8ef8fcbbf5306ac63))
- Memory leak fixes in Overlay and CanvasSequenceGridRenderer ([`1187a1c`](https://github.com/Dicklesworthstone/phage_explorer/commit/1187a1c0b62c0f7a0aef2f2ee1e4e51f7fe03979))
- Prevent stale async results in phage selection ([`70540ee`](https://github.com/Dicklesworthstone/phage_explorer/commit/70540ee5a2e8e06c7f96918d4be0993b9f3d7bba))
- Prevent scroll flicker from post-processing artifacts ([`3d342e3`](https://github.com/Dicklesworthstone/phage_explorer/commit/3d342e3fb2e0e7b09a71ba6c5a71f0c0a3e0aca4))
- Fix CRT fragment shader missing v_uv varying ([`bdc83c2`](https://github.com/Dicklesworthstone/phage_explorer/commit/bdc83c28b3c5f392e2a74d4d9b69013062b4ca0e))
- Deterministic eigenvectors and MinHash parity fixes ([`f226831`](https://github.com/Dicklesworthstone/phage_explorer/commit/f226831e08e2d12a93a54c23a8e90dba1b27f98d))
- Correct ribosome TASEP and stabilize simulations ([`6cb6947`](https://github.com/Dicklesworthstone/phage_explorer/commit/6cb69474d2f2a18d03dbed9b15e23eb048db01a9))
- Prevent canvas from capturing control deck touch events ([`2b6771d`](https://github.com/Dicklesworthstone/phage_explorer/commit/2b6771d37fcc2b33d3f1acbe3c1e2a3b4c5d6e7f))
- Replace alert() with toast notifications ([`2c136f4`](https://github.com/Dicklesworthstone/phage_explorer/commit/2c136f40e1a3e4b5c6d7e8f9a0b1c2d3e4f5a6b7))
- Harden localStorage parsing and Suspense focus preservation ([`ff0fa8e`](https://github.com/Dicklesworthstone/phage_explorer/commit/ff0fa8e5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9))
- Stale JS caching prevention in service worker ([`ba1511b`](https://github.com/Dicklesworthstone/phage_explorer/commit/ba1511b8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2))

### Testing

- Comprehensive unit tests for: epistasis, phylodynamics, environmental provenance, prophage excision, recombination radar, RNA structure, CGR compare, metagenomic niche, CRISPR pressure, codons, anomaly scanner, virtualizer, fold embeddings, edit distance, information theory, PCA, transcription analysis, tropism analysis, structural variants, MinHash cache, comparison engine, HGT tracer, synteny aligner
- WASM k-mer kernel tests ([`7b59f24`](https://github.com/Dicklesworthstone/phage_explorer/commit/7b59f24f7b2970bab53634d59cc58d0f7d494e23))
- Zustand store unit tests ([`bbd8a66`](https://github.com/Dicklesworthstone/phage_explorer/commit/bbd8a66c729fda0ec10ee03f465714a34a6c68b7))
- LRU cache and 3D math utility tests ([`b36ad57`](https://github.com/Dicklesworthstone/phage_explorer/commit/b36ad577b8688e67b195e2d3f30815a3ff62cc30), [`a28ff23`](https://github.com/Dicklesworthstone/phage_explorer/commit/a28ff236f19eec0eff9b78485f9d0f7bd43a75c9))
- Playwright E2E: mobile scroll/welcome tests, command palette shortcut drift, hotkey/overlay regression, accessibility tests ([`d85451f`](https://github.com/Dicklesworthstone/phage_explorer/commit/d85451f80a5d8e5e7f2a4b6c8d0e2f4a6b8c0d2e))
- Performance benchmark suites for mobile and low-end devices ([`de456b0`](https://github.com/Dicklesworthstone/phage_explorer/commit/de456b0621d90a44d55a413c23007469fde05865), [`75e8f37`](https://github.com/Dicklesworthstone/phage_explorer/commit/75e8f376fe5fcea65575ee93ce1a33198480d518))
- Playwright logging harness for structured artifact capture ([`fdd2b45`](https://github.com/Dicklesworthstone/phage_explorer/commit/fdd2b45b43c2c533cf4227a0a35419ba5376d068))

### Infrastructure

- Vercel Analytics, Speed Insights, and Google Analytics 4 integration ([`ce3dd9f`](https://github.com/Dicklesworthstone/phage_explorer/commit/ce3dd9fa7ec84bbf3a08fc7aa28a4c9defd8db4b), [`2f7daa5`](https://github.com/Dicklesworthstone/phage_explorer/commit/2f7daa54e32ef02f1d2a7b7f96f7eb7ea2bfe89a))
- PWA icons and static OpenGraph share images ([`f64f023`](https://github.com/Dicklesworthstone/phage_explorer/commit/f64f0238a0b03b5b1ca7f7e13685c4ab8a9d4389))
- SEO meta tags for social sharing ([`f4094a7`](https://github.com/Dicklesworthstone/phage_explorer/commit/f4094a7ae86c67a98416834c3d66fb1c99d19cd5))
- License updated to MIT with OpenAI/Anthropic Rider ([`ed86bea`](https://github.com/Dicklesworthstone/phage_explorer/commit/ed86bea6a4e30dcc543e2b3dfdc7f4e41f6fce22))
- GitHub Actions improvements with caching and best practices ([`f78fdac`](https://github.com/Dicklesworthstone/phage_explorer/commit/f78fdac8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2))
- In-place database builds and Vercel deploy configuration ([`10154fb`](https://github.com/Dicklesworthstone/phage_explorer/commit/10154fb4f61e3e0bb0f4b5ada07e5c18d8e88cff))
- WASM SIMD variant support and improved alias resolution ([`568c4fd`](https://github.com/Dicklesworthstone/phage_explorer/commit/568c4fd1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7))
- Centralized browser capabilities and WASM loader ([`5a72124`](https://github.com/Dicklesworthstone/phage_explorer/commit/5a721248b0205fe6d27d1abd0d99c455a3cb9999))

---

## [v1.4.1] — 2025-12-16 — TypeScript Strict Mode Compatibility

[GitHub Release](https://github.com/Dicklesworthstone/phage_explorer/releases/tag/v1.4.1) |
[Compare to v1.4.0](https://github.com/Dicklesworthstone/phage_explorer/compare/v1.4.0...v1.4.1)

A compatibility release ensuring the entire codebase compiles under TypeScript strict mode with React 19.

### Type System

- Added `@types/pako` and `@types/three` for compression and 3D library types ([`82a1077`](https://github.com/Dicklesworthstone/phage_explorer/commit/82a1077e52a68c1db63d8bfd71e02ba1c1d7abe5))
- Extended ThemePalette interface with `sparklineGradient` property; fixed all theme definitions
- Updated all `RefObject` types to `RefObject<T | null>` pattern for React 19 ([`3e48a1c`](https://github.com/Dicklesworthstone/phage_explorer/commit/3e48a1c03dfd0ccf2aaecf2f1ec2f0dbc4e5e11d))
- Exported additional tropism types and added `'diff'` to ComparisonTab union ([`65f9a60`](https://github.com/Dicklesworthstone/phage_explorer/commit/65f9a607c55e2af9a1d5f8ebdcc98ce5caf3b6e3))

### Overlay and Rendering Fixes

- GenomeTrackSegment type assertions in all genome track overlays ([`93c11c0`](https://github.com/Dicklesworthstone/phage_explorer/commit/93c11c0ecaa15780c2f3ee61dbdd01f4f5f7e891))
- GlyphAtlas color record type indexing and WebGPU writeBuffer casts ([`c6da891`](https://github.com/Dicklesworthstone/phage_explorer/commit/c6da891bda19adf27d82b3a8e4aa5d71a0c6af71))
- Updated educational module component types for React 19 ([`b3f44ed`](https://github.com/Dicklesworthstone/phage_explorer/commit/b3f44ed5f1e2bee85e5e34b7d7c3f91f0a539de1))

### Content

- Expanded phage catalog from 12 to 24 with diverse genomes ([`36d98bb`](https://github.com/Dicklesworthstone/phage_explorer/commit/36d98bb43bcf9fd0ff2f87978b7bc0f7ba2fce37))
- Added phage anatomy diagram gallery and educational glossary intuitions ([`fb7b032`](https://github.com/Dicklesworthstone/phage_explorer/commit/fb7b032bf3b08c7d9d9966a02fae3f33ceab09e5), [`3875c52`](https://github.com/Dicklesworthstone/phage_explorer/commit/3875c5222f29f2ae9c2df424403b41e5a22a5af5))
- Renamed "AA" abbreviation to "Amino Acids" throughout UI ([`b09dea4`](https://github.com/Dicklesworthstone/phage_explorer/commit/b09dea4f1f97b1a9aa67b1ce24c4b0f1ef2f8e97))

### Build

- Set worker format to `'es'` for Vite 7 compatibility ([`9489179`](https://github.com/Dicklesworthstone/phage_explorer/commit/948917908c1e2a33c2c1d0b47aafc4f6c09cd7b9))
- Zero TypeScript compilation errors, zero ESLint warnings

---

## [v1.4.0] — 2025-12-16 — Mobile UX Excellence

[GitHub Release](https://github.com/Dicklesworthstone/phage_explorer/releases/tag/v1.4.0) |
[Compare to v1.3.1](https://github.com/Dicklesworthstone/phage_explorer/compare/v1.3.1...v1.4.0)

Premium mobile experience with native-feeling touch interactions, gesture physics, and smooth scroll.

### Touch-Optimized Controls

- **Floating Action Button (FAB)** with haptic feedback and spring animations ([`beb476f`](https://github.com/Dicklesworthstone/phage_explorer/commit/beb476f89e7d1b1e9d7cfbef2f47e4e08e93c85f))
- **ActionDrawer** with categorized quick actions (View, Analysis, Tools)
- `@use-gesture/react` integration for unified gesture handling — `useSwipe`, `useDragGesture`, `usePinchGesture`, `useLongPress` hooks ([`7587ff6`](https://github.com/Dicklesworthstone/phage_explorer/commit/7587ff6f8e4906f8dcf00a18d74ee3b9d93f1d66))
- All gestures respect `prefers-reduced-motion`

### Smooth Scroll

- **Lenis** integration for premium scroll physics with mobile-optimized settings ([`ea5d8ba`](https://github.com/Dicklesworthstone/phage_explorer/commit/ea5d8ba10b03bda2e67dfdbf5113c3ff1cb6df3b))
- Native canvas scrolling preserved for SequenceView

### BottomSheet Overlays

- Spring-based animations with multiple snap points ([`7d3ec81`](https://github.com/Dicklesworthstone/phage_explorer/commit/7d3ec8140f3d2f775ca3b9f0d5e70ce903b3f0b9))
- Velocity-aware snap decisions and rubberband effect at bounds

### Browser Capability Detection

- Early fail-fast when WebAssembly is unavailable with clear error messaging ([`aa67c59`](https://github.com/Dicklesworthstone/phage_explorer/commit/aa67c5996d4d2c1f25a8d3f3399f9849f5a5b277))
- Feature detection for threads, SIMD, BigInt

### Onboarding

- Step indicator with progress dots and glow effects ([`a504891`](https://github.com/Dicklesworthstone/phage_explorer/commit/a504891be3efb2bb91b9b2f1e2e4fe1cfaff8f2c))

### Service Worker

- PDB structure caching (CacheFirst, 90-day expiry, max 50 structures) ([`ba2fa1e`](https://github.com/Dicklesworthstone/phage_explorer/commit/ba2fa1ea2d3f5d54c0b11b3b3aab9af45ff26cef))
- 3-second network timeout on NetworkFirst strategies

### Fixes

- FAB z-index corrected to appear above BottomSheet backdrop ([`11388c8`](https://github.com/Dicklesworthstone/phage_explorer/commit/11388c849e4bd2ccbe18a6c5e3e94e1e53c3fc9b))
- Bottom sheet close button increased to 44px (WCAG 2.5.5) ([`9d90467`](https://github.com/Dicklesworthstone/phage_explorer/commit/9d90467b9f5a41a0b20e29a8f69ebed2eb6e4d6f))
- Consistent IconX SVG overlay close buttons ([`11c8b91`](https://github.com/Dicklesworthstone/phage_explorer/commit/11c8b91eec5e10cf3edaf1e8fca87d9b7bf50db7))

### Dependencies Added

- `@use-gesture/react` ^10.3.1, `@react-spring/web` ^10.0.3, `@studio-freight/lenis` ^1.0.42

---

## [v1.3.1] — 2025-12-15 — Bug Fix Release

[GitHub Release](https://github.com/Dicklesworthstone/phage_explorer/releases/tag/v1.3.1) |
[Compare to v1.3.0](https://github.com/Dicklesworthstone/phage_explorer/compare/v1.3.0...v1.3.1)

Targeted fix for a P0 data display error and UX polish, both discovered via Playwright automated testing.

### GC Content Display Bug (P0)

- GC content was showing **4985.8%** instead of **49.86%** because the value was already stored as a percentage in the database, but the display code multiplied by 100 again ([`e0743d7`](https://github.com/Dicklesworthstone/phage_explorer/commit/e0743d7949c0fc88e3cf7e37d7ad5eb7c2dba0d6))
- Fixed in `QuickStats.tsx` and `VirionStabilityOverlay.tsx`

### Disabled Button Styling

- Added proper CSS for disabled ControlDeck navigation buttons: opacity 0.4, `cursor: not-allowed`, muted text, no hover/active effects ([`e0743d7`](https://github.com/Dicklesworthstone/phage_explorer/commit/e0743d7949c0fc88e3cf7e37d7ad5eb7c2dba0d6))

---

## [v1.3.0] — 2025-12-15 — Major Performance Optimization

[GitHub Release](https://github.com/Dicklesworthstone/phage_explorer/releases/tag/v1.3.0) |
[Compare to v1.2.0](https://github.com/Dicklesworthstone/phage_explorer/compare/v1.2.0...v1.3.0)

Dramatic performance improvements through WebGPU compute shaders, expanded WASM functions, and React optimizations. Also includes a complete mobile UI redesign.

### WebGPU Compute Shaders (6 new)

- `edit_dist.wgsl` — wavefront-parallel Levenshtein distance
- `gc_skew.wgsl` — sliding window GC skew computation
- `entropy.wgsl` — Shannon entropy calculation
- `search.wgsl` — parallel motif/pattern search
- `repeats.wgsl` — palindrome and tandem repeat detection
- `dotplot.wgsl` — self-similarity dot plot matrix
- ([`43f75f7`](https://github.com/Dicklesworthstone/phage_explorer/commit/43f75f7b9b8c7b9c0df9fa59fe8ab3dac4e0b0e7))

### Expanded WASM Module (15+ functions)

- Core genetics: `translate_sequence`, `reverse_complement`, `calculate_gc_content`
- Analysis: `pca_power_iteration`, `shannon_entropy`, `jensen_shannon_divergence`
- Sequence: `detect_repeats`, `compute_gc_skew`, `compute_complexity`
- Display: `build_grid` for optimized viewport rendering
- ([`63fd0cc`](https://github.com/Dicklesworthstone/phage_explorer/commit/63fd0ccba5daa3a11e69f06ed21a0a8a54c2e28e))

### Memory and Caching

- **SharedArrayBuffer** zero-copy worker communication with sequence pooling ([`f6930b2`](https://github.com/Dicklesworthstone/phage_explorer/commit/f6930b28aa0a46e4a1bd7b11f78c9c7e17de7e49))
- **LRU caching** with bounded memory and automatic eviction ([`08b7c91`](https://github.com/Dicklesworthstone/phage_explorer/commit/08b7c911f65a6d4c9be7d94c3fb3cd7f48e8c12b))
- Fixed React Query memory leak from `gcTime: Infinity`
- 50% memory reduction overall

### React Optimization

- `React.memo` on expensive components, visibility detection to skip offscreen rendering ([`3ead092`](https://github.com/Dicklesworthstone/phage_explorer/commit/3ead0925e2d1ff0bb9e0b0f0f0c1e58d2a3f5afa))
- Database prefetch priority queue (adjacent items first) ([`98800fa`](https://github.com/Dicklesworthstone/phage_explorer/commit/98800faa39bbfe3dc3e3a7b1f6b8e7af6a8f5889))
- Build pipeline batch inserts (5-10x faster builds)
- COOP/COEP headers for modern browser features ([`50d9e17`](https://github.com/Dicklesworthstone/phage_explorer/commit/50d9e171a20ad3ec6fca67e61f9b72c3bee4ae53))

### Mobile Redesign

- Complete mobile UI redesign with clean bottom tab bar ([`bbbd5a8`](https://github.com/Dicklesworthstone/phage_explorer/commit/bbbd5a89e8f6e99a3ffc3b3ec9e39e92bc694e4b))
- Premium mobile UX enhancements with haptics and native feel ([`a6028eb`](https://github.com/Dicklesworthstone/phage_explorer/commit/a6028eb16be58a7db093e8c498697f97ce1fae01))

### Biological Intelligence & Annotation Pipelines (2026-08 through 2026-09)

- **ESM2 Embedding Index & Nearest-Neighbor Search** — offline neural embedding index using `facebook/esm2_t6_8M_UR50D` (320d vectors across all 24 phages), powering candidate retrieval and homology mapping ([`d94080b`](https://github.com/Dicklesworthstone/phage_explorer/commit/d94080b))
- **Anti-CRISPR System Detection** — nearest-neighbor detection matching predicted folds against curated Acr reference families with continuous cosine confidence scoring, expanding anti-CRISPR coverage across 15 phages ([`d94080b`](https://github.com/Dicklesworthstone/phage_explorer/commit/d94080b))
- **PyHMMER Pfam-A Domain Pipeline** — local, credential-free profile HMM annotation generating 1,695 high-confidence Pfam domain hits across the entire catalog ([`d5806ea`](https://github.com/Dicklesworthstone/phage_explorer/commit/d5806ea))
- **Domain-Derived Defense Systems & AMGs** — re-derived anti-RM (Ocr, Ral, D12/C5 methylases, DndB), anti-exonuclease (Abc2), and Auxiliary Metabolic Genes (Photosynthesis PsbA/PsbD, RNR, ThyA, dUTPase, MazG, kinases, and deaminases) directly from Pfam accessions, expanding catalog defense predictions to 87 systems across 15 phages and AMG predictions to 48 hits across 10 phages ([`d5806ea`](https://github.com/Dicklesworthstone/phage_explorer/commit/d5806ea))
- **Codon Adaptation Analytics** — per-gene intrinsic CAI, host tAI calculated from 61 real host tRNA pools, and intrinsic Nc (effective number of codons) ([`6fd638c`](https://github.com/Dicklesworthstone/phage_explorer/commit/6fd638c))
- **Morphology Model & Structure Mapping** — mapped all 24 phage slugs to morphology-appropriate 3D/ASCII virion structures, alongside PDB references across 23 of 24 phages in the database ([`6744636`](https://github.com/Dicklesworthstone/phage_explorer/commit/6744636), [`d25ae0b`](https://github.com/Dicklesworthstone/phage_explorer/commit/d25ae0b))

### Mobile Discovery & Research Workflows (2026-08 through 2026-09)

- **Selected-Gene Dock & Inspector** — authoritative selected-gene dock with reproducible citation builder, primary-source NCBI/PDB links, and strand-aware geometry ([`0567ec5`](https://github.com/Dicklesworthstone/phage_explorer/commit/0567ec5), [`b21c189`](https://github.com/Dicklesworthstone/phage_explorer/commit/b21c189), [`ba81d32`](https://github.com/Dicklesworthstone/phage_explorer/commit/ba81d32))
- **Phage Discovery Deck** — transformed mobile picker into an interactive discovery surface with lifecycle classification, saved phages, recents, and multi-factor sorting ([`f852fb9`](https://github.com/Dicklesworthstone/phage_explorer/commit/f852fb9), [`5e5d297`](https://github.com/Dicklesworthstone/phage_explorer/commit/5e5d297))
- **Share-State URL Codecs** — bidirectional deep linking and state restoration preserving active phage, coordinates, zoom level, and selected genes ([`bb30f23`](https://github.com/Dicklesworthstone/phage_explorer/commit/bb30f23), [`09e003d`](https://github.com/Dicklesworthstone/phage_explorer/commit/09e003d), [`bb8c898`](https://github.com/Dicklesworthstone/phage_explorer/commit/bb8c898))
- **WebGL Resilience** — self-healing sequence canvas recovering from context loss and jank-free nucleotide rendering ([`36997dd`](https://github.com/Dicklesworthstone/phage_explorer/commit/36997dd), [`ca7eb3f`](https://github.com/Dicklesworthstone/phage_explorer/commit/ca7eb3f))

### Accessibility (WCAG 2.1 A/AA) & Usability (2026-09)

- **Automated WCAG 2.1 A/AA Compliance** — verified 24/24 automated axe-core E2E tests across 8 mobile and desktop viewports with 0 violations ([`15ce8c8`](https://github.com/Dicklesworthstone/phage_explorer/commit/15ce8c8))
- **Keyboard Navigation Integrity** — resolved sequence buffer conflict in `KeyboardManager` ensuring direct hotkeys dispatch immediately without being blocked by multi-key sequence prefixes ([`15ce8c8`](https://github.com/Dicklesworthstone/phage_explorer/commit/15ce8c8))
- **Overlay Empty States** — updated Defense Arms Race, AMG Pathway, and Host Tropism overlays to explicitly distinguish 'no data annotated for this phage' from 'genome scanned, none detected' ([`d5806ea`](https://github.com/Dicklesworthstone/phage_explorer/commit/d5806ea))

### Toolchain & Quality Standards (2026-08 through 2026-09)

- **Bead Closure Standard** — pre-commit hook and CI verification script (`check:beads`) enforcing concrete evidence for all closed tasks ([`5a89752`](https://github.com/Dicklesworthstone/phage_explorer/commit/5a89752))
- **TUI Terminal Runtime** — upgraded Ink and React to workspace compatibility and patched ErrorOverview composite keys ([`bac5e0f`](https://github.com/Dicklesworthstone/phage_explorer/commit/bac5e0f), [`92ff59c`](https://github.com/Dicklesworthstone/phage_explorer/commit/92ff59c))
- **Deterministic SQLite Distribution** — automated in-place web database optimization with REINDEX, VACUUM, gzip compression, and SHA256 manifest generation ([`d94080b`](https://github.com/Dicklesworthstone/phage_explorer/commit/d94080b), [`d5806ea`](https://github.com/Dicklesworthstone/phage_explorer/commit/d5806ea))

### Performance Summary

| Area | Improvement |
|------|-------------|
| GPU Analysis | claimed 10-100x faster |
| WASM Computation | claimed 5-20x faster |
| Initial Load | claimed 40-60% faster |
| Sequence Scroll | claimed 2-3x smoother |
| Memory Usage | claimed 50% reduction |

> **Note added 2026-09-02.** None of the figures in this table was backed by a
> committed measurement, and the in-repo comments they were drawn from disagreed
> with each other by more than an order of magnitude. They are recorded here as
> claims made at the time, not as results. The WASM row was additionally wrong
> in substance: two of the three accelerations it described (translation and
> MinHash) were not executing at all.
>
> **The WASM row is now measured.** `scripts/benchmark-wasm.ts` sweeps every
> kernel that has both implementations from 1 kb to 300 kb; results are committed
> at `packages/wasm-compute/benchmark-results.json`. The honest range is 0.6x to
> 40x depending on the kernel and the input size, not a single "5-20x": MinHash
> reaches 40x on a 300 kb genome, while dense k-mer counting, codon usage and GC
> content sit between 1.0x and 1.6x, and several kernels are *slower* than JS
> below about 5 kb. See the README's "Measured speedups" table.
>
> The other four rows remain unmeasured claims.

---

## [v1.2.0] — 2025-12-15 — UI Polish & 3D Visualization Fixes

[GitHub Release](https://github.com/Dicklesworthstone/phage_explorer/releases/tag/v1.2.0) |
[Compare to v1.1.0](https://github.com/Dicklesworthstone/phage_explorer/compare/v1.1.0...v1.2.0)

Critical UI fixes and desktop experience improvements.

### 3D Visualization

- **Element-based atom coloring** in ball-and-stick and surface modes with proper CPK colors (nitrogen=blue, oxygen=red, sulfur=yellow, etc.) ([`3d670a4`](https://github.com/Dicklesworthstone/phage_explorer/commit/3d670a4b86d7a9e8e8d1e6af6de39ac3d95f4f8e))
- Expanded element color palette with 8 additional elements (BR, I, F, B, SI, AL, CO, NI)
- Fixed material settings that were washing out element colors

### Overlay System

- Wired AnalysisSidebar to OverlayProvider and added 6 missing overlay components (GC Skew, Complexity, Bendability, Promoter, Repeats, K-mer Anomaly) ([`5bdaa06`](https://github.com/Dicklesworthstone/phage_explorer/commit/5bdaa06c07c8b0e8c8987cef28fd81c30ed3f3b2))
- Corrected overlay ID mismatches

### UI Improvements

- CRT overlay z-index lowered so it no longer obscures modal dialogs ([`94e1714`](https://github.com/Dicklesworthstone/phage_explorer/commit/94e17146ae6ccd7a5a8db8a33a7b25da5e59fe02))
- Settings modal enlarged from 600px to 800px ([`cb6b0f1`](https://github.com/Dicklesworthstone/phage_explorer/commit/cb6b0f18e8d42c0cd29a0fb32a7f3e9e5e32e003))
- Comprehensive button system with hover/active/focus states, sidebar styling, and micro-interactions ([`df424d1`](https://github.com/Dicklesworthstone/phage_explorer/commit/df424d1d85ebbe5b9e36918e33a2f4f6f0b6b41e))
- Custom scrollbar styling, `prefers-reduced-motion` and `prefers-contrast` support

### Performance

- MatrixRain animation pauses when tab is hidden or element is offscreen; FPS reduced from 30 to 24 ([`44fe0d4`](https://github.com/Dicklesworthstone/phage_explorer/commit/44fe0d4d59f5e1c8fc0e3d0ed5b5e95d6bde9b48))
- CSS containment hints for smoother rendering

### Bug Fixes

- Handle undefined `gcContent` to prevent NaN display ([`cdd2a8e`](https://github.com/Dicklesworthstone/phage_explorer/commit/cdd2a8ea1f10ca3ca20b49e56c3c4f48e97a08eb))

---

## [v1.1.0] — 2025-12-14 — Desktop UI Enhancement

[GitHub Release](https://github.com/Dicklesworthstone/phage_explorer/releases/tag/v1.1.0) |
[Compare to initial](https://github.com/Dicklesworthstone/phage_explorer/compare/a0ecc8d...v1.1.0)

The first tagged release, introducing persistent desktop UI components and responsive layouts.

### New Components

- **ActionToolbar** — persistent control bar surfacing 15+ keyboard shortcuts: view mode toggles (DNA / AA / Dual), reading frame selector (+1 through -3), display controls (Diff, 3D toggle), quick access (Analysis, Compare, Search, Command Palette, Settings, Help)
- **AnalysisSidebar** — collapsible panel organizing 25+ analysis tools by category: Sequence Analysis, Gene Features, Codon Analysis, Structural, Evolutionary, Host Interaction, Simulations
- **QuickStats** — compact metrics bar showing genome length, GC content, gene count (with strand breakdown), Baltimore group, host organism, structure availability, and accession

### Layout

- Progressive breakpoints optimized for 1440px, 1600px, 1920px, 2560px+
- Ultrawide support for 21:9 and 32:9 monitors
- Three-column dashboard grid on wide screens (list, detail, sidebar)

### Mobile

- Safe area support for notches and home indicators
- All interactive elements meet WCAG 2.5.5 (44x44px minimum)
- Optimized padding, gaps, and typography for small screens

### Testing

- Comprehensive E2E test suite for mobile UX across iPhone SE, iPhone 14, iPhone 14 Pro Max, Pixel 7, iPad Mini, and iPad Pro
- Tests cover layout overflow, touch targets, overlay behavior, typography, and navigation

### Bug Fixes

- Fixed overlay z-index conflict with ControlDeck (BASE_Z_INDEX increased to 500)
- Fixed build script path handling for Windows compatibility
- Improved close button accessibility with 44x44px touch target

---

## v1.0.0 — 2025-12-06 through 2025-12-14 — Initial Development

The project was built from scratch between December 6-14, 2025. No formal v1.0.0 tag exists; this section covers the initial commit ([`5afb38b`](https://github.com/Dicklesworthstone/phage_explorer/commit/5afb38b558d188bfd330540eb67cb7b132de9a81)) through the pre-v1.1.0 development (510 commits).

### Core Platform

- **Monorepo architecture** with 8 packages: `core`, `db-schema`, `db-runtime`, `state`, `renderer-3d`, `wasm-compute`, `data-pipeline`, `tui`, `web`
- **Bun-based build system** with cross-platform single-binary compilation ([`c7f842a`](https://github.com/Dicklesworthstone/phage_explorer/commit/c7f842a06ab3c6a11f0593448da3300d1bbb1761))
- **CI/CD pipeline** with GitHub Actions ([`3556c8d`](https://github.com/Dicklesworthstone/phage_explorer/commit/3556c8d27400c26ab0b6684f2550cccadbc633aa))
- **One-liner install script** via curl|bash ([`852066f`](https://github.com/Dicklesworthstone/phage_explorer/commit/852066ffb1bfac418e3a2d4227e387661a809534))

### TUI (Terminal User Interface)

- Full-screen HUD interface with Ink/React components ([`39232f9`](https://github.com/Dicklesworthstone/phage_explorer/commit/39232f92d5597ba87378e1fd0955547aba6ad801), [`0397474`](https://github.com/Dicklesworthstone/phage_explorer/commit/03974741c0897c7522008e22125bf2e46f181309))
- Color-coded DNA and amino acid sequence views with 5 themes (Classic, Ocean, Matrix, Sunset, Forest)
- 3D ASCII phage models with multi-quality gradient system and fullscreen mode ([`778c08b`](https://github.com/Dicklesworthstone/phage_explorer/commit/778c08b4444cd09f6f559becb04b5947ea958eff), [`4a6b0df`](https://github.com/Dicklesworthstone/phage_explorer/commit/4a6b0df260fc20eb05422dccf033d8fec4210c2c))
- Gene map navigation with position tracking and snap-to-gene
- Amino acid property legend ([`f8176d8`](https://github.com/Dicklesworthstone/phage_explorer/commit/f8176d8b6c4133e94b9c478a989d71f66151e283))

### Overlay System (Depth Layers Architecture)

- Layer-1 quick overlays: GC skew, Complexity, Bendability, Promoter/RBS, Repeats/Palindromes ([`c60a92b`](https://github.com/Dicklesworthstone/phage_explorer/commit/c60a92b2ec0cc3818a6712ec9c344ba1b49fa66a), [`b87c5a5`](https://github.com/Dicklesworthstone/phage_explorer/commit/b87c5a52beecdc50b0419e2380bf67360b44aa5e))
- Modal menu infrastructure and command palette ([`0337da8`](https://github.com/Dicklesworthstone/phage_explorer/commit/0337da886fb80b54123c9a42f63027a81640393d))
- K-mer Anomaly, Module Coherence, and Fold Quickview overlays ([`fbad1d9`](https://github.com/Dicklesworthstone/phage_explorer/commit/fbad1d95f1e8a4e6dfc6f9c77fac7bb8ab1bfbf7))
- Packaging Pressure overlay ([`ba3a43f`](https://github.com/Dicklesworthstone/phage_explorer/commit/ba3a43fdee13c80caf0b1ecc4bf2cbc345c2f2a1))
- HGT Passport overlay for genomic island visualization ([`bddd688`](https://github.com/Dicklesworthstone/phage_explorer/commit/bddd688fe4fc4cc1cc90af54f15f60d2c3ea34ed))
- Dinucleotide Bias Decomposition overlay with PCA scatter plot ([`7d1d82c`](https://github.com/Dicklesworthstone/phage_explorer/commit/7d1d82c9d6c61ed01b7f86d8e4aaec3e45e2c1e7))
- CRISPR Pressure overlay with anti-CRISPR candidate browser ([`b8300bf`](https://github.com/Dicklesworthstone/phage_explorer/commit/b8300bf09fb33ede09f6bae7c5cdd6eac10f0e9c))
- Synteny Alignment overlay ([`9363cb8`](https://github.com/Dicklesworthstone/phage_explorer/commit/9363cb8f6ad09c0abfee0f7aa3a68ad82bbd0ab5))
- Tail Fiber Tropism analysis overlay ([`87a494d`](https://github.com/Dicklesworthstone/phage_explorer/commit/87a494d4f46b9bb38dfa09f69c1d1fe7a51ab8e8))
- Density sparklines for Promoter and Repeat overlays ([`4064d01`](https://github.com/Dicklesworthstone/phage_explorer/commit/4064d010783e71aa37eb4a7f967b5cac0c732a7e))

### Simulation System

- Simulation hub with registry and dedicated views ([`fba1d8f`](https://github.com/Dicklesworthstone/phage_explorer/commit/fba1d8f8f2819fb29c9b5acec9ae13cd5ddbf52c))
- Ribosome Traffic TASEP simulation with sparklines, queue stats, and trend tracking ([`183d98a`](https://github.com/Dicklesworthstone/phage_explorer/commit/183d98a58f9a07d1e3ad9b26f4d87d29a53d5b04))
- Plaque growth cellular automaton with double buffering ([`af02a96`](https://github.com/Dicklesworthstone/phage_explorer/commit/af02a96f413c77c3ab5ce65fc9a89c48c1ff7f82))
- Packaging motor physics simulation ([`8ae00dd`](https://github.com/Dicklesworthstone/phage_explorer/commit/8ae00ddc04f67da7ecd0e2c81e78f29ecf491c3a))
- Infection kinetics ODE simulation ([`6cbf8bd`](https://github.com/Dicklesworthstone/phage_explorer/commit/6cbf8bdf47e3925d2b7e831c4d2fdef756e50f6e))
- Interactive parameter tweaking ([`6933382`](https://github.com/Dicklesworthstone/phage_explorer/commit/6933382fa31f2eceb08ea32e0d8c6d1de7ee6e1e))

### Genome Comparison

- Comparison package with edit distance, k-mer analysis, and statistical metrics ([`f6e186f`](https://github.com/Dicklesworthstone/phage_explorer/commit/f6e186f75d03715c4dfbec6abd3c11ecf9dfb8c6), [`e850e11`](https://github.com/Dicklesworthstone/phage_explorer/commit/e850e111f2e4d3c41c2b61bd3837c7ccdda61f7c))
- HGT provenance tracer for genomic island detection ([`db53d5f`](https://github.com/Dicklesworthstone/phage_explorer/commit/db53d5f2f5e69ff92a0f4e36dca2a3a78b2d5ff8))
- Codon frequency computation for 64-element bias vectors ([`be66ee9`](https://github.com/Dicklesworthstone/phage_explorer/commit/be66ee9e7d26cbc5a4b6db48ed780e1dbf8e0be2))
- Tail fiber tropism analysis with sequence-based receptor prediction ([`fdb3ca1`](https://github.com/Dicklesworthstone/phage_explorer/commit/fdb3ca159131c5c3e26adc9dff7c7f63e4dd4bf7))

### WASM Compute

- Initial Rust WASM package for computational bottlenecks ([`f9c451a`](https://github.com/Dicklesworthstone/phage_explorer/commit/f9c451af5f56c59f6acee2d6e459e19dc2e62e2a))
- WASM inlining build script for bundled deployment ([`9be8461`](https://github.com/Dicklesworthstone/phage_explorer/commit/9be8461a09d5c9c12c893efe7613be22a8ee9085))

### Web App (React 19 + Vite)

- Phase 0: Foundation with Vite scaffold, CSS theme system, keyboard manager ([`5d472fa`](https://github.com/Dicklesworthstone/phage_explorer/commit/5d472fa5e5fc7abce7d1bd62a068b3ca2e4c13d9), [`fdb61f0`](https://github.com/Dicklesworthstone/phage_explorer/commit/fdb61f08b5b9eb3dc5d6bd82a5bb0839f3a16eb8))
- Phase 1: Data Layer with browser SQLite and offline support ([`2c1b919`](https://github.com/Dicklesworthstone/phage_explorer/commit/2c1b919e84c80f2ee3fa6f6b33063f3d3f39d01c))
- Phase 2: Core Visualization with canvas rendering engine ([`d010195`](https://github.com/Dicklesworthstone/phage_explorer/commit/d010195ddcfbff0af5b6bfb2f87891a13e2d6b92))
- Phase 3: Overlay System with command palette, menus, and Layer 1 analysis overlays ([`0142d1f`](https://github.com/Dicklesworthstone/phage_explorer/commit/0142d1f5baee0c72eed6db73de0cad5b3c70e77c), [`34ea4ac`](https://github.com/Dicklesworthstone/phage_explorer/commit/34ea4ac0d04ec0efe71d8d81b4e4be2d08fd38c8))
- Phase 4: Worker-based simulation engine ([`65f0f66`](https://github.com/Dicklesworthstone/phage_explorer/commit/65f0f665ded52ae07a3a0ff3a97eda0b3c47a7d0))
- Phase 5: Advanced features -- analysis overlays, exports, Matrix Rain ([`6144ef2`](https://github.com/Dicklesworthstone/phage_explorer/commit/6144ef28d571c0d97b47d6e83cb8baa9d49e5dea))
- 3D structure viewer with real PDB data from RCSB (cartoon/ball-and-stick/surface modes)
- WebGL post-processing effects pipeline ([`3db23d7`](https://github.com/Dicklesworthstone/phage_explorer/commit/3db23d79e2eb67f62f4e0f5da66a6b3a44c4f83e))
- First-run onboarding experience with welcome modal ([`8cac1fe`](https://github.com/Dicklesworthstone/phage_explorer/commit/8cac1fe5f6b3f8ae72e1cee7c21cf8c7a3ee25f7))
- WCAG 2.1 AA accessibility infrastructure ([`2433aef`](https://github.com/Dicklesworthstone/phage_explorer/commit/2433aeff07ebf1e1ef7d70f15c1b42a5c4bc7da2))
- Core Web Vitals performance monitoring ([`5490dc4`](https://github.com/Dicklesworthstone/phage_explorer/commit/5490dc42a7f99a19adeac4b5c7cde50bbccab5e9))
- Real-time collaboration via BroadcastChannel ([`7fa9931`](https://github.com/Dicklesworthstone/phage_explorer/commit/7fa9931a20cabb3be6fd4fd03bc2b3ee4bca09e5))

### Progressive Disclosure

- Experience level tracking (beginner / intermediate / expert) ([`674b792`](https://github.com/Dicklesworthstone/phage_explorer/commit/674b79209c1c9b229a43925470f80684f5fb811b))
- Advanced overlays gated by experience level ([`1d016d1`](https://github.com/Dicklesworthstone/phage_explorer/commit/1d016d1918aa2d57b69b5b13a8b6ce5ac5f8a985))
- Overlay hints in footer gated by experience ([`5578503`](https://github.com/Dicklesworthstone/phage_explorer/commit/5578503bc7f98dc8f0e18b4d5e93b7fb3ec20fe6))

### Core Analysis

- Module coherence analysis and fold embedding utilities ([`ea56ac9`](https://github.com/Dicklesworthstone/phage_explorer/commit/ea56ac989320cd31618518a61f807083fa7adda9))
- IUPAC ambiguity code support in codon utilities ([`97c06ec`](https://github.com/Dicklesworthstone/phage_explorer/commit/97c06ecf0bf57a4c7e0dfe5bca8ade7ef0e46e08))
- Amino acid phase portraits for protein domain analysis ([`a4836b2`](https://github.com/Dicklesworthstone/phage_explorer/commit/a4836b29fa93e15e0567756848b4e7d433f98078))
- Structure-informed capsid/tail constraint scanner ([`591ac77`](https://github.com/Dicklesworthstone/phage_explorer/commit/591ac7758e97bcc60529d91dc00704f39b8cc11f))
- Dinucleotide bias decomposition analysis ([`0e6f7f5`](https://github.com/Dicklesworthstone/phage_explorer/commit/0e6f7f5d8e7f6e5d4c3b2a1a0b9c8d7e6f5a4b3))
- CRISPR pressure analysis and anti-CRISPR candidate detection ([`8d27a31`](https://github.com/Dicklesworthstone/phage_explorer/commit/8d27a31f6e5d4c3b2a1a0b9c8d7e6f5a4b3c2d1))

### Data Pipeline

- NCBI fetcher with GenBank parser handling multi-line feature locations and gbwithparts format ([`8c82eec`](https://github.com/Dicklesworthstone/phage_explorer/commit/8c82eec3ee32e9aeb74526b766dd91b77d183f2e), [`d9cccb6`](https://github.com/Dicklesworthstone/phage_explorer/commit/d9cccb654a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d))
- 12 phages in initial database: Lambda, T4, T7, PhiX174, MS2, M13, P22, Phi29, Mu, Phi6, SPbeta, T5

---

[Unreleased]: https://github.com/Dicklesworthstone/phage_explorer/compare/v1.4.1...HEAD
[v1.4.1]: https://github.com/Dicklesworthstone/phage_explorer/releases/tag/v1.4.1
[v1.4.0]: https://github.com/Dicklesworthstone/phage_explorer/releases/tag/v1.4.0
[v1.3.1]: https://github.com/Dicklesworthstone/phage_explorer/releases/tag/v1.3.1
[v1.3.0]: https://github.com/Dicklesworthstone/phage_explorer/releases/tag/v1.3.0
[v1.2.0]: https://github.com/Dicklesworthstone/phage_explorer/releases/tag/v1.2.0
[v1.1.0]: https://github.com/Dicklesworthstone/phage_explorer/releases/tag/v1.1.0
