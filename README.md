# Phage Explorer

![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-blue)
![Runtime](https://img.shields.io/badge/runtime-Bun%201.1+-purple)
![License](https://img.shields.io/badge/License-MIT%2BOpenAI%2FAnthropic%20Rider-blue)

A Terminal User Interface (TUI) for browsing, visualizing, and analyzing bacteriophage genetic data. Features color-coded DNA/amino acid sequences, rotating 3D ASCII phage models, and instant navigation between genomes—no browser, no cloud, just a fast local binary.

**One-liner install:**
```bash
curl -fsSL "https://raw.githubusercontent.com/Dicklesworthstone/phage_explorer/main/install.sh?$(date +%s)" | bash
```

---

## Screenshots

<p align="center">
  <img src="docs/images/lambda_phage_full_interface.webp" alt="Phage Explorer main interface" width="100%">
  <br>
  <em>Main dashboard — Phage selector with 24 genomes, Lambda phage illustration, color-coded sequence grid, 3D protein structure viewer, and Analysis Tools panel</em>
</p>

<p align="center">
  <img src="docs/images/t5_phage_3d_structure.webp" alt="Sequence grid with 3D structure" width="100%">
  <br>
  <em>Sequence + Structure view — Color-coded amino acid grid with gene map, alongside the WebGL 3D structure viewer showing PDB 8ZVI, fetched live from RCSB and parsed in a worker</em>
</p>

<p align="center">
  <img src="docs/images/t5_phage_sequence_detail.webp" alt="Virtual Gel Electrophoresis" width="100%">
  <br>
  <em>Virtual Gel Electrophoresis [Alt+G] — Simulate restriction enzyme digestion with EcoRI, HindIII, BamHI and more; compare predicted band patterns against experimental gels</em>
</p>

<p align="center">
  <img src="docs/images/t5_phage_zoomed_view.webp" alt="Simulation Hub" width="100%">
  <br>
  <em>Simulation Hub [Shift+S] — Interactive phage biology simulations: Lysogeny Decision Circuit, Plaque Growth Automata, Ribosome Traffic, Burst Kinetics, and more</em>
</p>

---

## Phage 101 for engineers (why this field is wild)

**What phages are (in engineering terms):** self-assembling nanosyringes that package code (DNA/RNA) in a protein shell, land on bacteria, and inject that code to hijack the host. They’re the most abundant biological “edge devices” on Earth (≈10³¹ particles), continuously stress‑testing bacterial firmware.

### Why people study them
- *Medicine*: design phage cocktails to beat antibiotic‑resistant infections.
- *Biotech*: workhorse enzymes (T7 RNA polymerase, Phi29 DNA pol) are phage gifts used in PCR, in‑vitro transcription, and genome amplification.
- *Evolution & ecology*: phages rewrite bacterial genomes, drive the ocean carbon cycle, and shape your gut microbiome.
- *Engineering playground*: modular genomes swap parts (tail fibers, lysis cassettes) like microservice plugins.

### How phages cracked the genetic code
- **Hershey–Chase blender experiment (1952)** used phage T2 to prove DNA is the hereditary material.
- **Crick–Brenner frameshift experiment (1961)** in phage T4 rII genes showed the code is read in *triplets*—delete/insert three bases and the protein still works.
- **Early codon assignments** relied on phage RNA/DNA templates (e.g., poly‑U/UGG) to map base triplets to amino acids, paving the way for the 64‑codon table we use today.

---

- **What they are:** Bacteriophages (“phages”) are bacteria‑infecting viruses. They self‑assemble into nanomachines with a head (capsid) that stores DNA/RNA and a tail that injects it like a syringe.
- **Why they matter today**
  - *Medicine*: design phage cocktails to beat antibiotic‑resistant infections.
  - *Biotech*: workhorse enzymes (T7 RNA polymerase, Phi29 DNA pol) are phage gifts used in PCR, in‑vitro transcription, and genome amplification.
  - *Evolution & ecology*: phages are the most abundant biological entities on Earth. They rewrite bacterial genomes, drive the ocean carbon cycle, and shape your gut microbiome.
- **Modular by design:** Phage genomes behave like Lego kits—swapping tail fibers, lysis cassettes, and regulatory modules across lineages. That modularity is exactly what Phage Explorer visualizes.
- **Historical impact:** Foundational experiments (Hershey–Chase blender test for DNA as genetic material; Luria–Delbrück fluctuation test revealing random mutation) used phages. They were also the playground for cracking the genetic code.

### Quick mental model for software folks
- **Genome = source code** (A/C/G/T chars) with strongly typed 3-char opcodes (codons).
- **Promoter/RBS = function entry points** that recruit ribosomes (the runtime) to start decoding.
- **Reading frame = instruction pointer alignment;** shift by one base and every downstream opcode changes.
- **Stop codons = return;** terminate translation and hand control back to the host.
- **Phage lifecycle = deployment strategy:** lytic = `rm -rf host`; lysogenic = `git clone` into host genome and wait.

## A 90‑second genetic code primer

- DNA alphabet: A, C, G, T (RNA swaps T→U). Proteins are chains of 20 amino acids.
- Translation reads DNA in **codons**—non‑overlapping triplets of bases (64 possible combos). Every three letters → one amino acid or a stop signal.
- The mapping is fixed and mostly redundant (“degenerate”): several codons can encode the same amino acid. Three codons encode **stop**, and ATG usually marks **start**.
- Reading frames matter: shift by one base and every downstream codon changes. Phage Explorer lets you flip frames live to see amino acid strings reflow.
- Triplets are proven by phage genetics: three-base indels restore the reading frame; doublet/singlet changes scramble everything.
- Quick lookup:

| Codon | Amino acid | Notes |
|-------|------------|-------|
| ATG   | M (Methionine) | Start codon |
| TTT / TTC | F (Phenylalanine) | Aromatic |
| GAA / GAG | E (Glutamic acid) | Acidic |
| TGG | W (Tryptophan) | Unique single-codon amino acid |
| TAA / TAG / TGA | * (Stop) | Terminates translation |

- **Chemistry buckets:** Amino acids group into hydrophobic, polar, acidic, basic, and “special” (glycine, proline, cysteine, histidine). Themes color by these groups so chemical patterns pop while you scroll.

---

## Features

- **Full-Screen HUD Interface** — Navigate between phages instantly with arrow keys
- **Color-Coded Sequences** — DNA (ACTG) and amino acid views with distinct, beautiful colors
- **8 Color Themes** — Holographic, Cyberpunk, Classic, Ocean, Matrix, Sunset, Forest, Monochrome (cycle with `T`)
- **3D Structure Viewer** — Web: real structures fetched live from RCSB by catalog PDB ID, parsed (PDB and mmCIF) and rendered with Three.js, cached in IndexedDB and the service worker. TUI: procedural morphology models rendered as ASCII wireframe with a Z-buffer, one per phage morphotype
- **Gene Map Navigation** — Visual gene bar with position tracking and snap-to-gene
- **Layer-1 Quick Overlays** — `G` GC skew, `X` complexity, `B` bendability, `P` promoter/RBS motifs, `R` repeats/palindromes
- **Diff Mode** — Compare sequences between phages visually
- **Search** — Fuzzy search by name, host, family, or accession
- **Genome search** — Find exact sequences, bounded mismatches and IUPAC motifs on
  either strand, including matches across a circular genome's origin. Wrapped
  hits retain both original coordinate segments. Source topology is loaded from
  the selected genome, including accession-matched catalog records; use the
  browser topology selector or terminal Ctrl+O to choose a complete circular
  molecule when its topology is unknown.
- **24 Real Phages** — Lambda, T4, T7, PhiX174, MS2, M13, P22, Phi29, Mu, Phi6, SPbeta, T5, P1, P2, N4, Felix O1, D29, L5, PhiC31, PhiKZ, PRD1, PM2, Qβ, T1
- **WASM-Accelerated** — Rust-compiled sequence routines for fast in-browser analysis
- **Zero Dependencies at Runtime** — Single binary, no Bun/Node required

---

## Quick Start

### Option 1: Pre-built Binary (Recommended)

```bash
# Install the latest release and its catalog on a fresh machine
curl -fsSL "https://raw.githubusercontent.com/Dicklesworthstone/phage_explorer/main/install.sh?$(date +%s)" | bash

# Run
phage-explorer
```

Rerun the one-liner to upgrade. The installer checks the existing catalog against
published release checksums and updates an unmodified older release catalog
alongside the binary. A build from a release tag applies the same upgrade rule
using the raw database checksum in that tag’s manifest. This includes the
automatic fallback when a binary download is unavailable. The installer keeps
custom catalogs and catalogs with SQLite journals. Use `--without-database` for a binary-only upgrade or
`--with-database` to explicitly replace a closed catalog. If SQLite journal files are present,
close applications using the catalog and let SQLite finish recovery before retrying.

On current `main`, `phage-explorer --catalog-info` prints the resolved SQLite path,
logical content version, phage count, and gene count as JSON. Compare
`contentVersion` with `buildContentVersion` using `matchesBuildCatalog`. A mismatch
can indicate a custom or locally modified database. The hashes alone cannot tell
which catalog is newer. In `annotationRows`, a missing table appears as `null`
and an empty table as `0`. Use these counts to check which annotations came
with an upgrade. Detailed terminal help shows the active catalog path.
Set `PHAGE_EXPLORER_DB_PATH` to select a specific
database. A missing or invalid selection reports an error. Use `--no-catalog` for a
private workspace.

### Option 2: Build from Source

```bash
# Clone and install
git clone https://github.com/Dicklesworthstone/phage_explorer.git
cd phage_explorer
bun install

# Build the phage database (fetches from NCBI, ~1 minute)
bun run build:db

# Run the TUI
bun run dev
```

### Option 3: Web App

The full web experience is live at **https://phage-explorer.org**. It includes:

- **3D Structure Viewer** — Real PDB/mmCIF structures fetched live from RCSB and rendered with Three.js; 23 of 24 phages have catalog PDB IDs, the rest show an empty state
- **Interactive Sequence Grid** — Color-coded DNA/amino acid display with smooth scrolling
- **30+ Analysis Overlays** — GC skew, dot plots, Hilbert curves, composition-island evidence, synteny, and more
- **WASM-Accelerated** — Rust-compiled sequence operations (translation, k-mer counting, MinHash) for fast in-browser analysis
- **Mobile-Friendly** — Touch gestures, bottom sheets, haptic feedback

**Local genomes in the current source build:** Open the command palette and choose
**Local genomes: import or export**. Paste or select DNA FASTA, GenBank, GFF3
files with an embedded `##FASTA` section, or a prepared paired GFF3 source JSON;
choose **Separate GFF3 and FASTA files** to select the annotation and DNA files directly,
review their records and annotation warnings, then add them to the existing
sequence viewer, gene map, comparison tools and sequence analyses. Different
records with the same accession require an explicit choice; curated records are
preserved. GenBank complement/join segments retain their strand and coordinates.
Unsupported locations remain in the original source and are excluded from the map.

GFF3 imports retain each contig, original feature rows, attributes and CDS phases.
Multipart CDS with the same feature ID are joined in transcript order on either
strand. The first phase sets the reading offset once; later phases must agree
with the joined frame. Invalid or unsupported annotations are rejected or reported
as excluded, and no genes are inferred from bare FASTA. For separately supplied
GFF3 annotations and DNA FASTA, `genome-cds prepare` creates a portable source
containing both original filenames and exact decoded texts. Referenced sequence
identifiers must exist and declared `##sequence-region` bounds must fit the supplied
sequences. Unsupported feature coordinates retain the existing exclusion-warning
policy, with original rows preserved. An annotation
file cannot also embed a second FASTA source. Unannotated contigs remain available
with explicit warnings. Imported GFF3 CDS can be inspected and exported,
counted into source-backed codon references, and used for exact-reference coding
consequences and annotated pangenome workflows. Their original source travels with
portable bundles and replayable experiments. The host enzyme-to-reaction annotation
workbench retains its separate GenBank input contract.

Imports stay in browser memory for the session. Export a **local genome bundle**
before reloading to preserve the exact original files and selected sequence view
(mode, reading frame and position). Reimport that bundle to restore them. A public
share URL does not contain local sequences. Limits are 10 MiB per input/bundle,
100 records, 5,000,000 bases and 50,000 features per import. Reference-dependent
panels can be unavailable. A bundle containing every analysis action, parameter
and result remains unfinished; the current bundle preserves inputs and the
sequence view. These source changes have not been published in a release by this work.

The web **Codon-Pair Adaptation Lens** (Alt+T) reads actual annotated CDS from
catalog or imported genomes, applying joined segments, strand and `codon_start`.
Its experiment export retains the genome, annotations, consumed CDS and built-in
host weights. Host-model scores are illustrative; they are not infection
probabilities or evidence of host switching. CDS without an unambiguous adjacent
sense-codon pair, or with a declared translation table other than 1 or 11, are
excluded. Missing sequence or CDS produces no inferred host scores.

For **source-backed codon-pair bias (CPB)**, open **Local genomes: import or
export** → **Reference-backed codon adaptation** and select the CPB measure.
Build a reference from imported annotated GenBank/GFF3 CDS, or load a complete
codon-corpus experiment, then choose **Analyze codon pairs against source
corpus**. Count-only reference JSON cannot recover adjacency and is not accepted
for CPB. The same panel continues to provide reference-relative CAI.

This method recounts adjacent sense codons in the exact accepted reference
transcripts, derives observed/expected codon-pair log ratios, and reports each
query CDS's mean pair score only when every consumed pair has finite reference
support. The pooled CPB weights fully scorable genes by their pair counts.
Observed-zero pairs, missing marginals and missing amino-acid pairs remain
explicitly unavailable; no synthetic pair weights or pseudocounts are added.
Joined/reverse transcripts, phase, declared genetic code, deposited translation
agreement and excluded CDS are retained in the evidence. Query annotations must
use the declared corpus code; an absent translation-table annotation defaults
to table 1. Original initiator triplets use ordinary codon meanings for these
count statistics; initiation-specific methionine is used when validating the
deposited protein. CPB does not establish expression, infection or host range.

The native workflow is database-free and uses the same method:

```bash
# Choose the declared genetic code used by your query CDS.
phage-explorer codon-reference build-reference --genome reference.gb \
  --name "Chosen reference CDS" --organism "Declared organism" \
  --citation "Source accession and selection rationale" \
  --reference-version "1" --genetic-code 1 --output corpus.json
phage-explorer codon-reference analyze-pairs --genome query.gb \
  --reference corpus.json --output codon-pairs.json
phage-explorer codon-reference verify --experiment codon-pairs.json
phage-explorer codon-reference export-pairs --experiment codon-pairs.json \
  --output codon-pair-evidence.tsv
```

The complete JSON retains private query bases, annotations and the original
reference-corpus record. Reopening reparses sources and recomputes every count,
score and exclusion. TSV contains source warnings, transcript provenance,
query-pair counts and every reference pair, distinguishing unavailable scores
from observed zeros. Both exports are available through standalone experiment
replay and can be composed into saved research workflows. The browser's local
reference snapshots accept either CAI or CPB experiments.

For **supplied-reference tRNA adaptation (tAI)**, use **Reference-backed tRNA
adaptation** in the same local-genome workbench. Import a versioned JSON
reference with tRNA gene-copy counts, their counting definition, and an explicit
codon-to-isoacceptor decoding-efficiency matrix. Copy counts and decoding rules
have separate source attributions; the explorer does not invent a host tRNA
pool or infer wobble rules from an anticodon label. The panel explains the input
schema and displays every normalized codon weight alongside the per-CDS scores.

The calculation sums gene copies times supplied efficiency, normalizes across
the 60 standard-code non-Met sense codons, and takes a codon-weighted geometric
mean. Compatible query tables 1 and 11 are supported. Complete initiation
positions, other Met codons and stops are excluded; joined/reverse transcripts
and deposited phase are reconstructed from the annotations. Incomplete
reference coverage leaves normalization unavailable. Explicit zero weights are
either unavailable or receive the reference's declared geometric-mean
replacement; missing evidence and numerical underflow never become invented
zeros. Pooled tAI includes only fully scorable CDS and reports that coverage.

```bash
phage-explorer codon-reference analyze-trna --genome query.gb \
  --reference trna-reference.json --output trna-experiment.json
phage-explorer codon-reference verify --experiment trna-experiment.json
phage-explorer codon-reference export-trna --experiment trna-experiment.json \
  --output trna-evidence.tsv
phage-explorer workflow replay-experiment --input trna-experiment.json \
  --format tsv --output replayed-trna-evidence.tsv
```

JSON preserves the exact private query, annotations, source reference and
decoding assumptions. TSV includes query/input identities, per-CDS counts and
exclusions, all reference weights and each isoacceptor's contribution. Browser
reopening, local saved tRNA experiments and standalone workflow replay
recompute the full evidence before accepting it. tAI describes adaptation to
the supplied model; it does not measure expression, host range or infectivity.

Local-file import also accepts gzip-compressed FASTA, GenBank, embedded-FASTA GFF3, catalog snapshots
and genome bundles in both browser and terminal. Gzip members are decoded in order
with checksum validation; damaged archives, incomplete members and trailing data
are rejected before any records are added. The 10 MiB limit applies separately to
the compressed file and its expanded bytes. Decoding stays local and can be
cancelled. Bundles preserve the exact decompressed UTF-8 source, including line
endings and a source BOM, rather than gzip headers or compression settings.

The **current source TUI** uses the same parser and portable bundle:

```bash
# Add local records alongside the curated catalog; save to a new file on exit.
bun run dev --import my-phage.gb --export-bundle my-session.json

# Open a compressed genome directly; no manual decompression is needed.
bun run dev --import my-phage.gb.gz --no-catalog --export-bundle compressed-session.json

# Import supplied GFF3 annotations and their embedded sequences.
bun run dev --import annotated-phage.gff3.gz --no-catalog --export-bundle annotated-session.json

# Open a separate annotation/sequence pair directly in the explorer.
bun run dev --import-gff3 genomic.gff.gz --import-fasta genomic.fna.gz \
  --no-catalog --export-bundle paired-session.json

# Prepare separately supplied annotations and DNA, including gzip files.
phage-explorer genome-cds prepare genomic.gff.gz --fasta genomic.fna.gz \
  --output paired-source.json
bun run dev --import paired-source.json --no-catalog

# Reopen the exact inputs and selected view, without requiring a catalog database.
bun run dev --import my-session.json --no-catalog --export-bundle next-session.json
```

A saved local workspace now restores the selected annotation alongside the genome,
view mode, reading frame and scroll position. Browser and terminal check that the
feature belongs to the captured genome and that the offset fits the saved view.
Older bundles without a feature selection reopen with no annotation selected.

The export destination must not exist. Imports keep the curated database read-only.
Use `--allow-accession-collisions` to explicitly retain different records with the
same accession. In the TUI, `N` switches DNA/amino acids, `F` cycles the reading
frame, and Ctrl+C exits and saves the requested bundle. Joined CDS segments retain
their gaps in the terminal gene map. Local records without supplied structure or
fold references show unavailable states. The command palette (`:` or Ctrl+P) also
offers in-app local-file import/review/export and research workflow authoring;
broader analysis and replay coverage remains tracked in the bridge plan.
In the local-genome manager, **G** opens the separate GFF3/FASTA two-path form.
Both paths are required before reading; review the records before adding them.
Replacing either browser file or cancelling a read clears that pending review
without changing accepted genomes. Startup paired-file flags are mutually
exclusive with `--import`.

The **Research workflows: create, record and replay** workspace also opens a
standalone experiment JSON exported by the browser or CLI. Press **O** to open
it, inspect its source identities and result fields, and press **R** for an
explicit numerical replay. **E** copies the original bytes; after verification,
**J**, **W** and **B** export complete JSON, a supported TSV table or reconstructed
product FASTA. Existing workflow drafts and results remain accessible. See the
[standalone experiment guide](docs/TERMINAL_RESEARCH_REPLAY.md#inspect-a-standalone-experiment-in-the-terminal)
for formats, verification states and cancellation.

The paired source is a versioned `phage-explorer-gff3-source` envelope, usable
directly or inside ordinary local genome bundles. Both decoded files together,
and the serialized envelope, must fit within 10 MiB. Neither file is rewritten
or silently substituted. `genome-cds inspect paired-source.json` lists contigs
and mapped CDS; `genome-cds export paired-source.json --record CONTIG_ID
--format protein-fasta` exports the chosen contig's supplied annotations.

The native coding-consequence command also accepts self-contained GFF3 or a paired source through
`--annotation` (the existing `--genbank` flag remains accepted):

```bash
phage-explorer cds-consequences analyze aligned-dna.json \
  --annotation annotated-phage.gff3 --reference reference-id --terminal-gaps missing \
  --output coding-consequences.json
```

Choose **Inspect CDS: DNA, protein and exports** in that palette to inspect the
current genome's annotated coding sequences. Left/Right chooses a CDS; Tab moves
through its summary, complete paged DNA/protein, original qualifiers and source
fingerprints. Up/Down or Page Up/Page Down scrolls long content. Joined, reverse
and circular-origin segments use the same extraction as the browser, including
`codon_start` and the annotated genetic code. Unsupported translation retains
readable annotated DNA and explains why protein is unavailable. `D`, `P` and `J`
save annotated CDS DNA FASTA, protein FASTA or the JSON record to a new private file;
existing files are never overwritten. `G` returns to that gene in the sequence
viewer, and Escape returns without changing the sequence view. These exports
describe the annotated sequence; they do not establish expression or function.

Partial GenBank locations such as `<1..900`, `1..>900`, and joined or reverse-strand
variants retain their stated DNA spans and explicit biological 5′/3′ completeness
flags. DNA FASTA headers identify partial fragments; complete-protein predictions,
whole-gene adaptation scores and coding consequences remain unavailable for them.
An incomplete internal join cannot supply an exact transcript. Original sources
and completeness metadata survive bundle and catalog-snapshot exports.

Deployment details:
- Hosting: Vercel (prod alias: `phage-explorer.org`)
- Build command: `cd packages/web && bun run ../../scripts/build-web-db.ts --source public/phage.db --output public && bun run build`
- Output: `packages/web/dist`
- SQLite database bundled as static asset, queried via sql.js in-browser
- Minimal telemetry (Vercel Analytics and Speed Insights only), works offline after initial load

The **TUI** remains available for terminal enthusiasts:
- Local SQLite DB with instant queries
- ASCII 3D wireframe models
- Real-time keyboard controls, diff mode, command palette
- Build locally: `bun install && bun run build:db && bun run dev` (or use the prebuilt binary)

---

## Keyboard Controls

| Key | Action |
|-----|--------|
| `↑` / `↓` | Navigate between phages |
| `←` / `→` | Scroll sequence left/right |
| `PgUp` / `PgDn` | Scroll by one page |
| `Home` / `End` | Jump to start/end of genome |
| `N` / `C` | Toggle DNA / Amino Acid (codon) view |
| `F` | Cycle reading frame (1, 2, 3) |
| `T` | Cycle color theme |
| `D` | Toggle diff mode vs reference phage |
| `M` | Toggle 3D model display |
| `K` | Toggle amino acid key legend |
| `S` / `/` | Search phages |
| `[` / `]` | Jump to previous/next gene |
| `?` | Show help overlay |
| `Q` | Quit |

---

## Included Phages

| Phage | Genome | Type | Host | Notes |
|-------|--------|------|------|-------|
| **Lambda (λ)** | 48,502 bp | dsDNA | E. coli K-12 | Classic temperate phage, lysogenic |
| **T4** | 168,903 bp | dsDNA | E. coli B | Large lytic phage, contractile tail |
| **T7** | 39,937 bp | dsDNA | E. coli | Famous for its RNA polymerase |
| **PhiX174** | 5,386 bp | ssDNA | E. coli C | First DNA genome sequenced (1977) |
| **MS2** | 3,569 bp | ssRNA | E. coli | First genome ever sequenced (1976) |
| **M13** | 6,407 bp | ssDNA | E. coli | Filamentous, used in phage display |
| **P22** | 41,724 bp | dsDNA | Salmonella | Transducing phage |
| **Phi29** | 19,282 bp | dsDNA | B. subtilis | DNA polymerase for amplification |
| **Mu** | 36,717 bp | dsDNA | E. coli | Transposable phage |
| **Phi6** | 2,948 bp | dsRNA | P. syringae | Rare dsRNA phage with envelope |
| **SPbeta** | 134,416 bp | dsDNA | B. subtilis | Large temperate phage |
| **T5** | 121,750 bp | dsDNA | E. coli | Two-step DNA injection |
| **P1** | 94,800 bp | dsDNA | E. coli | Plasmid prophage, Cre-lox origin |
| **P2** | 33,593 bp | dsDNA | E. coli | Founding Peduovirus |
| **N4** | 70,153 bp | dsDNA | E. coli | Injects its own RNA polymerase |
| **Felix O1** | 86,155 bp | dsDNA | Salmonella | Classic Salmonella-typing phage |
| **D29** | 49,136 bp | dsDNA | Mycobacterium | SEA-PHAGES workhorse, TB research |
| **L5** | 52,297 bp | dsDNA | Mycobacterium | First sequenced mycobacteriophage |
| **PhiC31** | 41,489 bp | dsDNA | Streptomyces | Serine integrase for gene therapy |
| **PhiKZ** | 280,334 bp | dsDNA | Pseudomonas | Jumbo phage, forms nucleus-like shell |
| **PRD1** | 14,927 bp | dsDNA | E. coli | Tailless, internal lipid membrane |
| **PM2** | 10,079 bp | dsDNA | Pseudoalteromonas | Marine, first lipid-containing phage |
| **Qβ** | 4,215 bp | ssRNA | E. coli | RNA replicase, isothermal amplification |
| **T1** | 48,836 bp | dsDNA | E. coli | Notorious lab contaminant |

---

## Color Themes

Cycle through themes with `T`:

- **Classic** — Traditional bioinformatics colors (green A, blue C, amber G, red T)
- **Ocean** — Cool blue/teal palette
- **Matrix** — Green terminal aesthetic
- **Sunset** — Warm orange/coral tones
- **Forest** — Natural earth greens and browns

Each theme provides distinct colors for:
- 4 nucleotides (A, C, G, T) + N
- 20 amino acids grouped by property (hydrophobic, polar, acidic, basic, special) + stop codon

---

## Architecture

```
phage-explorer/
├── packages/
│   ├── core/           # Domain logic: codons, theming, grid virtualization
│   ├── db-schema/      # Drizzle ORM schema (phages, sequences, genes, etc.)
│   ├── db-runtime/     # Repository implementations over SQLite
│   ├── state/          # Zustand store for UI state management
│   ├── renderer-3d/    # ASCII 3D rendering engine with Z-buffering
│   ├── wasm-compute/   # Rust/WASM for performance-critical algorithms
│   ├── data-pipeline/  # NCBI fetcher and database builder
│   ├── web/            # React web app with WebGL 3D viewer
│   └── tui/            # Ink/React TUI components
├── phage.db            # SQLite database (generated)
└── install.sh          # One-liner installer script
```

---

## UI Design System

To keep 31+ planned features coherent, Phage Explorer follows a lightweight design system tailored for text UIs:

- **Color semantics**  
  - Green `#22c55e`: good / conserved / similar  
  - Yellow `#eab308`: caution / neutral  
  - Red `#ef4444`: warning / divergent  
  - Blue `#3b82f6`: informational metrics  
  - Purple `#a855f7`: notable / special  
  - Gray `#6b7280`: background / reference / inactive

- **Graph & sparkline standards**  
  - Height: 3–5 text rows; Width: terminal width where possible  
  - Auto-normalize values; show min/max in labels  
  - Prefer Braille dots for dense sparklines; fall back to ASCII if needed

- **Panels, modals, overlays**  
  - Single-line box borders, 1-char padding  
  - Headers bold, centered, include close hint (e.g., “Esc to close”)  
  - Max width 80 chars or `(terminal width - 4)`, whichever is smaller

- **Interaction “depth layers” (progressive disclosure)**  
  - Layer 0: Core always-on controls (navigation, view toggles, help, search)  
  - Layer 1: Quick overlays (single-key toggles; limit 3 active)  
  - Layer 2: Analysis menu (`A`) with numbered shortcuts + fuzzy search  
  - Layer 3: Simulation hub (`Shift+S`) for interactive models  
  - Layer 4: Command palette (`:` or `Ctrl+P`) that fuzzy-searches all actions

Use these conventions for any new component: pick colors from the palette above, respect padding/borders, and place advanced features in deeper layers so newcomers see a stable core UI.

---

## Depth Layers & Keybinding Conventions (progressive disclosure)

Phage Explorer serves both newcomers and power users by stacking features in “depth layers”:

- **Layer 0 – Always available**  
  Navigation: `↑` `↓` `←` `→` `PgUp` `PgDn` `Home` `End`  
  View: `N`/`C`/`Space` (DNA/AA), `F` (frame), `T` (theme), `D` (diff), `M` (3D model)  
  Meta: `?` (help), `S` or `/` (search), `Q` (quit)  
  These are the terminal bindings. **The web app differs on several of them**, and
  the differences are listed with their reasons in
  [docs/keyboard-shortcuts.md](docs/keyboard-shortcuts.md), which is generated
  from both registries. `c`, `v`, `j`, `k` and `[`/`]` do genuinely different
  things on the two surfaces, so learning one does not transfer cleanly to the
  other. This section previously described Layer 0 as "never changed" and
  "stable forever"; it was not, and saying so was worse than the divergence
  itself.

- **Layer 1 – Quick Overlays (single-key toggles; max 3 active)**  
  Reserved keys: `G` (GC skew), `X` (complexity), `B` (bendability), `P` (promoter/RBS), `R` (repeats).  
  Data is precomputed on phage selection so toggles feel instant. (Feature hooks coming next.)

- **Layer 2 – Analysis Menu (`A`)**  
  Categorized, numbered actions (e.g., GC skew analysis, dot plots, codon dashboards). Supports fuzzy search.

- **Layer 3 – Simulation Hub (`Shift+S`)**  
  Full-screen interactive simulations (lysogeny circuits, ribosome traffic, plaque automata, etc.).

- **Layer 4 – Command Palette (`:` or `Ctrl+P`)**  
  Fuzzy-search every action; shows the shortcut path (e.g., “GC skew [G] Overlay” or “Dot plot [A→4] Analysis”).

Keystroke budget rule: new features live in higher layers rather than taking a
Layer 0 key. This keeps discoverability for beginners and speed for experts.

Layer 0 is **not** immutable and never was — the two surfaces already disagree on
`c`, `v`, `j`, `k` and `[`/`]`. Some of that is forced (a browser reserves
combinations a terminal does not), and some was a local decision taken without
revising this section. Either way the honest statement is that the surfaces
differ for recorded reasons, and `bun run check` fails if the generated shortcut
document drifts from either registry.

---

## Installation Options

### Installer Flags

```bash
# Install to custom directory
curl -fsSL .../install.sh | bash -s -- --dest ~/bin

# Install system-wide
curl -fsSL .../install.sh | bash -s -- --system

# Install specific version
curl -fsSL .../install.sh | bash -s -- --version v1.0.0

# Install previously downloaded release assets offline
bash ./install.sh --release-dir "/path/to/release assets"

# Build from source instead of downloading binary
curl -fsSL .../install.sh | bash -s -- --from-source

# Build a specific commit from main (requires git and bun)
commit="$(git ls-remote https://github.com/Dicklesworthstone/phage_explorer.git refs/heads/main | cut -f1)"
curl -fsSL "https://raw.githubusercontent.com/Dicklesworthstone/phage_explorer/$commit/install.sh" | bash -s -- --revision "$commit"

# Replace an existing catalog with the release database
curl -fsSL .../install.sh | bash -s -- --with-database

# Install only the executable for headless commands or private inputs
curl -fsSL .../install.sh | bash -s -- --without-database

# Auto-add to PATH
curl -fsSL .../install.sh | bash -s -- --easy-mode
```

For an offline install, copy `install.sh`, the executable for your platform, the
release’s `sha256.txt`, and either `phage.db.gz` or `phage.db` from a trusted
release to the machine. Pass the asset directory to `--release-dir`. The checksum
for `phage.db` covers the decompressed catalog. The offline installer upgrades
an existing standalone catalog automatically only when it recognizes both
checksums and the staged catalog comes from a newer release. It keeps unknown,
modified, newer, and in-use catalogs. Use `--without-database` for a binary-only
install or `--with-database` to explicitly replace a closed catalog.

Save the full commit SHA to repeat a source install. With `--revision`, both the
build and the catalog come from that commit. The installer uses its frozen Bun
lockfile and verifies the catalog against its manifest. An existing catalog is
kept unless you also pass `--with-database`.

A fresh install includes the catalog. On upgrade, the installer also replaces an
unmodified catalog from a known older release when it can verify the new bytes.
It preserves custom catalogs and warns when their checksum differs from the release.
The installer verifies the binary and any downloaded database against the release's
`sha256.txt` (using `sha256sum`, `shasum` or `openssl`) before it replaces
anything. A missing or mismatched checksum, a missing hash tool, or a failed
database download exits with an error and leaves any existing install
untouched. If the binary itself cannot be downloaded, the installer builds that
same release tag from source when `git` and `bun` are available, and otherwise
exits with an error. Only one installer runs at a time per user: `flock` is used where it
exists, and a lock directory elsewhere (stock macOS has no `flock`).
`--insecure-skip-checksums` installs without verification, with a warning, and
exists only for old releases that publish no checksums.

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `VERSION` | latest | Pin specific release tag |
| `DEST` | `~/.local/bin` | Install directory |
| `OWNER` | `Dicklesworthstone` | GitHub owner |
| `REPO` | `phage_explorer` | GitHub repository |

---

## Scripts Reference

| Script | Description |
|--------|-------------|
| `bun run dev` | Run TUI in development mode |
| `bun run build:db` | Build phage database from NCBI |
| `bun run build` | Compile to single binary |
| `bun run build:all` | Build for all platforms |
| `bun run lint` | ESLint (zero warnings) |
| `bun run typecheck` | TypeScript checks, root project |
| `bun run typecheck:web` | TypeScript checks, web app (separate tsconfig: DOM lib + path aliases) |
| `bun run typecheck:all` | Both projects |
| `bun run check` | Lint + typecheck:all |
| `bun run test` | Run unit tests |

---

## Technical Details

- **Sequence Storage**: Chunked in 10kb segments for efficient virtualized rendering
- **Virtualized Rendering**: Only visible sequence portion rendered, smooth 60fps scrolling
- **3D Engine**: Custom ASCII renderer over procedural morphology models (TUI); WebGL/Three.js viewer over real RCSB structures (web)
- **WASM Acceleration**: Rust-compiled WebAssembly for sequence operations (translation, k-mer counting, MinHash) with automatic JS fallback
- **3D Structure Loading**: Web fetches `files.rcsb.org` by catalog PDB ID and parses PDB or mmCIF in a worker, with spatial-hash bond detection; two cache tiers (IndexedDB and the service worker) make repeat views instant
- **State Management**: Zustand for reactive UI updates
- **Database**: SQLite with Drizzle ORM, ~6 MB for 24 phages with PDB structure references

---

## Troubleshooting

| Issue | Solution |
|-------|----------|
| Database missing | Run `bun run build:db` or use `--with-database` flag |
| NCBI fetch errors | Retry `build:db`; NCBI has rate limits |
| Binary not in PATH | Use `--easy-mode` or manually add install directory |
| Terminal too small | Resize to at least 80x24 for best experience |
| Colors not showing | Ensure terminal supports 256 colors / truecolor |

---

## Security & Privacy

- **Network calls**: Catalog builds query NCBI; browser external-data views can also query NCBI, RCSB and their displayed providers. NCBI source-cohort discovery accepts catalog genomes; this view does not send imported genome names or sequences.
- **Minimal telemetry**: Vercel Analytics and Speed Insights only; no user data collection
- **Local data**: All data stored in local SQLite database
- **Open source**: Full source code available for audit

---

## Performance Notes

- Single-binary distribution, no runtime dependencies
- SQLite database for instant local queries
- Virtualized sequence rendering for genomes up to 500kb+
- Chunked fetching avoids loading entire genomes into memory
- 3D model rendering at ~20fps with minimal CPU usage
- **WASM acceleration**: Rust routines for translation, k-mer counting, and MinHash reduce CPU time on large genomes
- Web Worker isolation keeps UI responsive during heavy computation
- Automatic fallback to pure JS when WASM unavailable

---

## CI/CD

- **Lint, typecheck and unit tests**: every push and PR. Typecheck covers both
  the root project and the web app; the web package has its own tsconfig and was
  excluded from the root project until 2026-09-02
- **End-to-end (Playwright, chromium)**: every push and PR, against a locally
  built production bundle. Covers accessibility (axe-core), hotkeys and the
  overlay stack, lazy loading, deep links, database load, command palette and
  scroll repaint. Live-site specs run separately in `e2e-production.yml` after a
  deploy
- **Cross-platform builds**: macOS (arm64, x64), Linux (x64, arm64), Windows (x64) via `bun run build:<target>`
- **Release infrastructure**: GitHub Actions. Six workflows run against this repository: `ci.yml` (lint, typecheck, unit tests, web build, plus release build jobs), `lighthouse.yml`, `release.yml`, `release-automation.yml` (auto-tags on a `package.json` version bump), `e2e-production.yml` (post-deploy, against the live site), and `annotate-phages.yml` (weekly). There is no DSR configuration in the repository despite earlier references to it here
- **Database artifacts**: Pre-built `phage.db` included in releases

---

## Development

1. `bun install` to set up dependencies
2. `bun run build:db` to create the database
3. `bun run dev` to run the TUI
4. Run `bun run check` before committing changes

---

## Analysis Algorithms (25+)

Phage Explorer implements a comprehensive suite of genomic analysis algorithms, from classic bioinformatics to cutting-edge machine learning approaches.

### Sequence Homology & Structure

| Algorithm | Description | Complexity |
|-----------|-------------|------------|
| **Dot Plot** | Downsampled self-homology comparison with direct & inverted (reverse-complement) scoring | O(bins² × window) |
| **Chaos Game Representation** | Fractal IFS-based genomic fingerprinting; maps DNA to 2D coordinates using corner mappings (A→0,0 T→1,0 C→0,1 G→1,1) | O(N) |
| **Mosaic / Reference Similarity** | Canonical k-mer Jaccard against an explicit reference panel, with ties, coverage and sampled switch intervals | Bounded windows × references |
| **Hilbert Curve Atlas** | Maps 1D sequence to 2D via space-filling curve; preserves locality for visual pattern recognition | O(N) |

Genome comparisons report an exact canonical k-mer overlap and a Mash-style
identity estimate, with distinct/shared word counts and resolved-window coverage.
Canonical words make the result invariant to reverse complementation. The
estimate is a substitution-model approximation, not alignment-based ANI or a
species assignment; repeats, unequal lengths and ambiguous bases limit its
interpretation. Missing words or zero shared words leave identity unavailable.
No usable words at the selected comparison resolution also leave the aggregate
similarity unavailable. GC percentages use resolved A/C/G/T bases and disclose
their denominators; unknown-only inputs cannot imply a GC match.
In the terminal, ↑/↓ or Page Up/Down scroll long reports while ←/→ switches tabs.

Complete comparisons can also be created and replayed without a catalog:

```bash
phage-explorer comparison run reference.gb query.fa --output comparison.json
phage-explorer comparison replay comparison.json --output verified-comparison.json
```

Each input contains one accepted genome (FASTA, GenBank or a local genome bundle),
up to 1 million bases and 20,000 annotations. `--params settings.json` selects
`kmerSizes`, `maxEditDistanceLength`, `editDistanceWindowSize` and
`editDistanceWindowCount`. The complete portable record, bounded to 10 MiB,
retains both accepted sequences, annotations, supplied codon counts, parameters,
all metrics and the exact diff or its explicit unavailable reason. Replaying
recomputes the evidence and rejects changed results even if their checksums were
recalculated. Use `-` for one stdin input; output paths must be new files.
GenBank annotations are preserved; FASTA does not acquire inferred genes. With no
supplied codon counts, sequence composition uses frame zero of the whole genome.
These descriptive similarities do not establish homology, expression or function.

The browser **Comparison** panel uses the same complete experiment format.
**Comparison settings** exposes the four parameters above; draft edits apply
when you choose **Run**. **Export comparison JSON**, **Reopen comparison JSON**
and the local snapshot controls preserve accepted inputs and settings across
sessions. Reopening recomputes all evidence from the embedded genomes, even when
their original catalog is absent. Failed or cancelled replay retains the
previous accepted experiment.

The comparison's **Diff** view has its own position, zoom, DNA/amino-acid mode and
reading frame. Jumps, scrolling and difference navigation operate on that
accepted pair while the main explorer retains its own view. Changing the main
explorer's navigation also leaves this diff view in place. See the
[complete comparison workflow](docs/GENOME_COMPARISON_WORKFLOW.md) for settings,
saved snapshots, coordinate conventions and browser/terminal interchange.

Gene-start logos use complete, exact annotated initiation sites with supported
genetic codes. They display each -20 to +9 genomic window in coding orientation,
its source gene and every exclusion reason. Joined and reverse-strand starts
retain annotation order; edge windows wrap only for explicitly circular records.
Partial starts, unsupported initiators and split noncontiguous initiation codons
are excluded. Browser custom alignments accept aligned DNA or protein FASTA and
CLUSTAL/MUSCLE, bounded to 2 MiB, 1,000 sequences and 1,000 columns. Record IDs,
gaps and unresolved observations retain their original alignment positions;
malformed or incomplete alignments are rejected. The observation table includes
every column's counts, resolved denominator, entropy, correction and information.
Columns without resolved observations are unavailable, distinct from observed
zero information.

**Custom alignment exports:** Choose **Export replayable logo JSON** to retain
the original source text, record identities, selected alphabet and complete
calculation. Reopen that JSON in the logo overlay or research workspace, or use
`bun run workflow replay-experiment --input sequence-logo.json --output verified-logo.tsv --format tsv`.
Saved logos also work as captured steps in research workflows. Replay recomputes
every column and checks the complete record. **Export complete logo TSV** includes
all columns and alignment rows, including missing values. These calculations use
equal sequence weights and a uniform background; they do not establish homology,
independent biological sampling or functional conservation.

**Terminal gene-start logos:** Open the command palette (`:` or `Ctrl+P`) and
choose **Gene-start sequence logo and exports**, or choose **Gene-start Sequence
Logo** in the analysis menu. This uses the complete accepted catalog or imported
genome with its annotations. The current viewport does not determine the input.

`Tab` cycles through **Logo**, **Counts**, **Windows**, **Excluded** and **Identity**.
Use Left/Right to page logo columns, and Up/Down or Page Up/Page Down to inspect
long reports. The terminal stacks are rounded to 0.25 bits; the counts view and
TSV retain the actual information values. Ambiguous bases are reported separately
and excluded from each column's resolved-base denominator.

Press `F` to save all accepted, coding-oriented windows as FASTA, or `T` to save
the complete numerical TSV. The TSV includes every position, base count, letter
height, source window and excluded CDS, regardless of the visible page. Both
exports carry genome and annotation fingerprints. Enter a new output path;
existing files are never overwritten. Escape cancels an export form or returns
to the explorer. Source replacement invalidates the old view and pending work.

Sources without eligible starts show explicit reasons and can still export an
exclusion TSV. An unavailable logo does not establish absence of initiation
motifs. These within-genome start-context statistics do not measure expression
or conservation across genomes.

### Supplied Integration and Prophage Excision

Open **Prophage excision** from the command palette or press **Alt+X**. The
**Reconstruction operation** selector supports two explicit sequence experiments:

- **Integrate supplied host and phage sites:** provide a sourced host locus and
  declared attB/attP crossover cores. The selected phage supplies its complete
  sequence. Declare its circular topology or an explicit circularization
  assumption.
- **Excise a declared prophage from a supplied locus:** supply one complete
  integrated DNA sequence, its linear/circular topology and source metadata,
  and declared attL/attR cores. This operation does not need a selected phage.
  It returns the complete circular phage and restored host, their attP/attB
  junctions and exact source-to-product coordinate maps.

The form uses **1-based inclusive** core positions; exported records use
**0-based half-open** coordinates. Both excision cores must be non-overlapping,
non-wrapping intervals with the same declared orientation and an identical
oriented A/C/G/T sequence. On a forward site pair the removed forward arc runs
from attL to attR; on a reverse pair it runs from attR to attL. Only a circular
locus can support an arc crossing its stored origin. Both output sequences
retain the original input's forward orientation. Their coordinate maps account
for every input base exactly once and report any change of stored origin.

For a small synthetic sequence check, use the linear locus
`CCGACGTTGATTAA`, attL bases **3–4 (+)** and attR bases **9–10 (+)**.
The exact outputs are circular phage `GACGTT` and restored host
`CCGATTAA`. These declarations illustrate sequence composition and do not
identify experimentally functional attachment sites. An accepted integration
also offers **Excise this reconstructed prophage** to carry its exact sequence
and core coordinates into the inverse experiment.

Export both full FASTA molecules, oriented junction previews, or the complete
excision JSON experiment. Saved attachment snapshots and imported JSON are
verified by reconstructing the products again from the embedded source and
declarations. Excision accepts up to **1,500,000 integrated bases**; integration
retains its **1,000,000 bases per source** and **1,500,000 combined bases** limits.

The native workflow also creates these experiments directly from supplied JSON,
without a catalog or browser. Templates print explicitly synthetic inputs for
review; replace them with your sourced sequences and declared sites before use.

```bash
phage-explorer workflow attachment-template
phage-explorer workflow excision-template
phage-explorer workflow analyze-attachment --input attachment.json --output integration.json
phage-explorer workflow analyze-excision --input integrated-locus.json --output excision.json
phage-explorer workflow replay-experiment --input excision.json --output products.fasta --format fasta
```

Both analysis commands accept `--flank 0..1000` for junction previews and
`--format fasta` for complete products. Integration exports one molecule;
excision exports the circular phage and restored host. FASTA is a sequence
projection; retain the complete JSON for source maps, provenance and verified
replay. Output files are created exclusively, and the ordinary terminal report
contains lengths, hashes and coordinate maps rather than raw sequences. In a
source checkout, substitute `bun run workflow` for `phage-explorer workflow`.

These are conditional sequence reconstructions. Matching crossover cores do
not establish full-site recognition, compatible recombination machinery,
excision efficiency, infectivity or clinical risk. Unsupported orientation,
unknown topology, ambiguous DNA or an incompatible crossover is rejected.

### Codon & Translation Analysis

| Algorithm | Description |
|-----------|-------------|
| **Codon Bias (RSCU)** | Relative Synonymous Codon Usage; identifies preferred/rare codons per amino acid family |
| **Ribosome Traffic** | Exclusion-process teaching model on an exact annotated CDS; inspectable selected-CDS codon-frequency probabilities |
| **Periodicity Analysis** | Spectral analysis of GC% and purine runs; identifies repeating motifs (tandem repeats, period-3 codon patterns) |
| **K-mer Frequency** | 256-element tetranucleotide vectors for phylogenetic profiling; base-4 encoding for O(1) lookup |

#### Count codon usage from annotated CDS

Open **Codon Usage Bias** with **Alt+U** and keep **Analysis source** set to
**Annotated coding sequences**. The panel uses the selected catalog genome or a
locally imported GenBank/GFF3 genome and its exact CDS annotations. It reconstructs
joined and reverse-strand transcripts, applies `codon_start`, and groups counts by
the annotated NCBI translation table. Absent `codon_start` and `transl_table`
use their INSDC defaults of 1; no genes or translation tables are inferred.

The report shows elongation-codon counts, RSCU, coding GC/GC3, included transcript
coordinates and every excluded CDS with its reason. Supported initiators and
terminal stops are excluded as recorded. Partial, unresolved, exception-bearing
or inconsistent CDSs stay excluded. Duplicate annotations of the same oriented
transcript count once; distinct copies and overlapping CDSs count independently.
Genomes without usable CDS annotations show an explicit empty result. The
separate **Whole-genome frame-zero composition** mode remains available.

Use **Translation table** to inspect each code group. Unobserved amino-acid
families are identified rather than classified as avoided. Wright Nc is available
only for tables 1/11 with a positive observed homozygosity in every required
degeneracy class; missing classes are not assigned uniform usage. Any estimate
above 61 retains its raw value and an explicit clipping notice. These are
descriptive coding-sequence statistics, not expression, host-adaptation or
selection estimates.

**Export replayable CDS bias JSON** retains the genome, annotations, exclusions,
per-code results and method declarations. **Restore CDS bias experiment**
recomputes that captured source; **Export CDS counts and coverage TSV** includes
all codon rows and CDS coverage. The native dispatcher can create the same
experiment from an annotated local genome, then verify or export its saved
evidence without a selected genome:

```bash
phage-explorer workflow analyze-experiment --input annotated-genome.gb \
  --method annotated-codon-bias --output cds-bias.json
phage-explorer workflow replay-experiment --input cds-bias.json --output verified-cds-bias.json
phage-explorer workflow replay-experiment --input cds-bias.json --format tsv --output cds-bias.tsv
```

For inputs containing multiple genomes, list their full content IDs with
`phage-explorer workflow inspect-genomes --input INPUT`, then add
`--record CONTENT_ID` to select one explicitly. The method uses the captured
annotations' translation tables and codon_start; it has no genetic-code override.
`analyze-experiment --format tsv` exports counts/coverage and requires
`--output NEW_FILE`. Without `--output`, the command prints a metadata/coverage
report rather than the embedded sequence or a replayable analysis record.

Limits are **5,000,000 genome bases**, **20,000 annotations**, **20,000,000
projected CDS bases**, **8 MiB of input JSON** and **10 MiB per complete record**.
Keep the JSON for source-preserving replay; TSV is a counts/coverage projection.

#### Project protein alignments onto matching CDS

Open **Selection pressure (dN/dS)** from the browser command palette, or press
**Alt+Shift+S**. Under **Prepare aligned CDS input**, set **Coding alignment input
type** to **Aligned proteins and matching CDS DNA**. Supply an existing protein
alignment and ungapped DNA CDSs in coding 5′→3′ orientation, declare their source,
alignment method and homology evidence, then choose **Project and validate codon
alignment**. **Run aligned codon comparison** analyzes the accepted projection.
The selected genome and diff reference do not supply an implicit alignment.

The same workflow is available from local files:

```bash
phage-explorer codon-selection project aligned-proteins.faa --cds matching-cds.fna \
  --name "Protein-guided CDS comparison" \
  --source "Local supplied sequences" --reference "Dataset citation" \
  --license "Dataset permissions" --alignment-method "Protein alignment method and version" \
  --homology-reference "Evidence establishing homologous columns" --genetic-code 11 \
  --initiation complete-cds --terminal-stop omit --output projected-codons.json
phage-explorer codon-selection analyze projected-codons.json --output codon-comparison.json
phage-explorer codon-selection replay codon-comparison.json --output verified-codon-comparison.json
```

Both FASTAs must have the same **2–32 unique record IDs**; record order may
differ. Every protein residue consumes one source codon, and every protein gap
becomes `---`. The protein alignment may have at most **30,000 columns**, and the
complete dataset, including both original FASTAs, must fit **2 MiB**. Translation
mismatches, internal stops, partial codons and gapped CDS DNA are refused. Protein
`X` can match ambiguous DNA; those codons remain excluded from dN/dS.

Choose NCBI table **1, 4, 11, 15 or 25** and explicit translation conventions:

- **Initiation:** `elongation` (the default) uses ordinary codon meanings at every
  position. `complete-cds` requires a table-specific initiator and matches it to
  initial methionine. Declared initiation columns are reported and excluded from
  the elongation dN/dS model, so an ATG/GTG start difference is not counted as an
  amino-acid substitution.
- **Terminal stop:** `require-match` (the default) requires a protein `*` for any
  terminal stop codon. `omit` permits exactly one actual final stop to be absent
  from the protein alignment; it never discards an extra sense codon.

Export the accepted dataset or comparison JSON to retain both exact source texts,
policies and provenance for fresh validation and replay. Browser exports also
provide projected FASTA and a source-coordinate TSV; add `--format fasta` or
`--format map` to the CLI projection command for those outputs. The map uses
zero-based half-open coordinates in the supplied coding FASTA and records gaps
and omitted terminal stops explicitly. Keep JSON for reproducible replay.

Projection checks translation consistency with a supplied alignment. It does
not align proteins or establish biological homology. The resulting pairwise
dN/dS remains a conditional descriptive estimate, not a selection-significance
test. [Core projection tests](packages/core/src/analysis/codon-selection.test.ts),
[actual worker tests](packages/web/src/workers/CodonSelectionSession.native.test.ts)
and [CLI round trips](packages/tui/src/commands/codon-selection.test.ts) cover
known alignments, alternative initiation, stop handling, rejected inputs,
cancellation and numerical replay.

### Non-B DNA Detection

| Structure | Algorithm |
|-----------|-----------|
| **G-quadruplex** | G4Hunter scoring: +1 to +4 per G-run length, -1 to -4 per C-run; identifies potential G4-forming regions |
| **Z-DNA** | Dinucleotide propensity scoring; CG/GC repeats favor left-handed helix formation |
| **Cruciform** | Inverted repeat detection with stem-loop energy estimation |

### Defense & Tropism Prediction

| Feature | Method |
|---------|--------|
| **CRISPR Pressure** | Spacer matching against mock host CRISPR arrays; rates evolutionary pressure 0-10 scale |
| **Anti-CRISPR (ACR)** | Heuristic scoring for defense-suppressing genes; flags known families (e.g., AcrIIA4). Ocr-like proteins are classified as anti-RM. |
| **Tail Fiber Tropism** | Precomputed trigram receptor candidates from `data/tropism-embeddings.json`, with deposited GenBank protein translations and sequence hydropathy available in the panel and JSON export |
| **Prophage Excision** | Reconstructs exact excised phage and restored host molecules from declared attL/attR; preserves source maps, both FASTA products and portable replay; optional integrase/repeat clues |

Tropism candidates are annotation or similarity cues; they do not establish host range or binding affinity. Structural affinity and mutation illustrations, host interaction models, and synthetic pangenome or growth examples require explicit demonstration mode, with their inputs and assumptions shown beside the output. NCBI discovery exports complete sequence cohorts and offers a Mash/UPGMA similarity preview. Clock, skyline and selection estimates require the explicit local analysis workflows; raw unaligned NCBI records do not produce those estimates. Failed retrieval shows unavailable data and offers an explicit synthetic illustration.

### Measured Host-Range Efficiency

Analyze exact plaque counts with `phage-explorer host-range eop`. Supply each
plate's dilution fraction and volume, source attribution, and explicit
phage/batch/condition/test-host/reference-host comparisons. Technical plates
within each matched group produce an exposure-adjusted titer and EOP, with a
central exact conditional Poisson rate-ratio interval.

Missing plates and a zero-count reference remain unavailable. An observed
zero-count target retains a positive upper confidence bound; ratios above one
remain valid. Batches and conditions stay separate, and the method assigns no
automatic host-range or cocktail categories. Complete experiments and plate or
comparison TSV exports retain every input, status and assumption. Shared
standalone replay also accepts these experiments. See the
[quantitative input and native workflow](docs/HOST_RANGE_EVIDENCE.md#quantitative-efficiency-of-plating-from-exact-counts).

### Measured Growth Inference

The growth-inference panel accepts private PFU/mL, CFU/mL and OD600 observations
as CSV, TSV or dataset JSON. Supply the fixed initial populations, growth/decay
conditions, infection-stage count and OD calibration, then choose which adsorption,
latency and burst parameters to estimate. Fits retain observations, trajectories,
convergence checks and parameter-specific uncertainty status for export and fresh
replay.

For experiments that begin with freshly infected cells, set **Initially infected
cells/mL (start of stage 1)** or the optional `conditions.initialInfected` field
in dataset JSON. This independently supplied cohort starts at the beginning of
the infection-stage chain at time zero. `initialBacteria` counts susceptible
cells only; `initialPhage` counts extracellular infectious phage. OD includes
intact susceptible and infected cells. Omitting the cohort or setting it to zero
keeps the initially uninfected model.

The cohort concentration is fixed, not estimated from multiplicity of infection.
Its uncertainty is not propagated, and the setting does not recover an unknown
infection age or age distribution. With no susceptible cells, adsorption cannot
be estimated and should remain fixed.

The standard header is `timeMin,type,value,sigma`. An optional final `censoring`
column accepts `none` for quantified observations and `left` for a PFU/CFU count
reported below a known positive assay limit. For example,
`0,PFU,120000,0.03,left` describes a count below 120,000 PFU/mL; it is not an exact
measurement of that concentration. `sigma` is the known log10 standard deviation
for PFU/CFU and the ordinary standard deviation for OD. Input requires 6–256
observations at at least three distinct times, within 180 minutes; replicate rows
are retained. Zero counts and missing/unknown detection limits are rejected.

Censored observations contribute their below-limit probability to the likelihood.
The plot uses downward limit arrows, and the table reports their likelihood
contributions separately from quantified residuals. Censored fits withhold local
Wald intervals; nuisance-refitted profile intervals require sufficient quantified
data, numerical support and resolved likelihood crossings. Failed or unsupported
intervals remain unavailable. These are conditional model estimates, with supplied
independent error scales; they do not establish a biologically validated phenotype
or global identifiability. Right/interval censoring and censored OD are unsupported.
Existing zero-cohort exact-only fit/profile records retain their version-1 replay
identities, and zero-cohort censored analyses retain version 2. A positive initial
infected cohort uses version 3 for exact-only fits/profiles or version 4 with
censoring, preserving the initial-population model in exported and replayed evidence.

#### Fit shared parameters across independent growth experiments

Import a `phage-explorer-growth` **version 2** JSON experiment set in the same
growth-inference panel. It accepts 2–12 named experiments with unique IDs and
6–256 observations in total, spanning at least three distinct times overall.
Each experiment retains its own fixed starting
populations, bacterial growth and phage decay rates, OD calibration,
infection-stage count, observation times and known SDs. Adsorption rate, mean
latent period and burst size are shared across experiments; any of these can
remain fixed through the existing parameter controls.

The outer object has `format`, `version`, `name`, `source`,
`sharedParameters: { assumption, reference }`,
`errorModel: "independent-observations"`, and `experiments`. Each experiment
contains `id`, `name`, `source`, `conditions`, and `observations`, using the same
condition and observation fields as a single dataset. Export individual accepted
datasets from the panel to recover these exact fields. Give each experiment an
ID of 1–64 letters, digits, dots, underscores or hyphens, starting with a letter
or digit. All source kinds must be `local` or all must be `demo`.
The [independent analytical example](packages/core/src/analysis/joint-growth.fixture.ts)
shows a complete synthetic set; its observations are not measured biology.

The **Displayed experiment and fixed conditions** selector changes the visible
curve, residual table and editable conditions. A separate table keeps every
experiment's likelihood contribution and quantified residual RMS visible.
The fit sums observation likelihood contributions using their supplied SDs.
An experiment with quantified residual RMS above 2 withholds calibrated
intervals even when the combined residual diagnostic appears acceptable. This
is a descriptive model/noise screen, without assigning separate residual
degrees of freedom to individual experiments.

```bash
phage-explorer growth inspect joint-experiments.json
phage-explorer growth fit joint-experiments.json \
  --params fit-options.json --output joint-fit.json
phage-explorer growth profile joint-fit.json \
  --parameter burstSize --output joint-profile.json
phage-explorer growth replay joint-fit.json \
  --format residuals --output experiment-residuals.csv
phage-explorer workflow replay-experiment --input joint-profile.json \
  --output verified-joint-profile.json
```

`fit-options.json` accepts `initial`, `freeParameters`, `seed`, `starts` and
`maxIterations` from the existing fitter. Residual CSV adds `experiment_id`;
complete JSON retains every experiment's trajectory and source. Local saving,
browser reopening and native replay support both fits and profiles. Profiles
refit the remaining shared free parameters against every experiment at each
candidate value. Existing single-dataset records retain their identities.

Parameter sharing and independent observation errors within and across
experiments are explicit scientific assumptions. Different starting conditions
do not establish either assumption. Fixed-condition uncertainty, correlated
errors and between-experiment random effects are not estimated. Initial infected
counts remain independently supplied inputs. These methods report conditional
fit support and local identifiability diagnostics; they do not infer a validated
phenotype from genome sequence.

### Measured Pairwise and Third-Order Epistasis

The **Epistasis explorer** accepts a supplied protein sequence, assay conditions,
units and replicate observations. It computes pairwise contrasts from WT, both
singles and their double mutant, and third-order contrasts from all eight measured
genotypes in a WT-referenced three-substitution cycle. The third-order null retains
the measured pairwise effects; missing subsets remain unavailable.

Choose identity or natural-log scale and independent or paired replication
explicitly. Paired triples use only blocks complete across all eight genotypes.
The browser exposes signed component means, excluded blocks, standard errors and
conditional seeded bootstrap intervals. Complete JSON and TSV exports retain the
accepted source and settings; the same evidence is replayable through the native
CLI and interactive terminal workspace. Double-only records retain method version
1 and their existing identities; triple-containing records use version 2.

These are contrasts of supplied assay responses. They do not predict unmeasured
mutants or establish molecular contact, organismal fitness or clinical effect.
See the [measured assay guide](docs/EPISTASIS_ASSAY_WORKFLOW.md) for the input format,
eight-genotype equation, uncertainty assumptions and commands.

### Protein Structure & Function

| Feature | Description |
|---------|-------------|
| **Protein Domains** | 1,695 Pfam domain hits generated locally with PyHMMER and Pfam-A; E-values and protein boundaries included |
| **Fold Embeddings** | ESM2 `esm2_t6_8M_UR50D` mean-pooled 320-dimensional vectors for all CDS genes; deterministic k-mer hash fallback |
| **AMG Detection** | 25 conservative keyword-supported AMG predictions mapped to known KEGG orthologs; evidence and confidence retained |

---

## Interactive Simulations (7)

The Simulation Hub (`Shift+S`) provides interactive models of phage biology with adjustable parameters and real-time visualization.

Exported browser simulation experiments can also be opened in the research
workspace or terminal for standalone verification, and added as captured steps to
mixed analysis workflows. All seven models replay from their embedded inputs,
complete initialization parameters, seed and accepted step deltas. No catalog,
network lookup or matching current selection is required. Exact CDS and genome
inputs remain embedded for ribosome traffic and lysogeny. Replay reconstructs the
initial state and every step, then checks the complete final state and evidence;
saved state is never installed as an unchecked starting point.

```bash
bun run workflow replay-experiment --input simulation-packaging-motor.json \
  --output verified-motor.json
```

Simulation projections currently use JSON so typed-array checkpoints, model
units and assumptions remain intact. Cancellation retains previously accepted
work. Numerical agreement demonstrates reproducibility, not biological validity.

### 1. Lysogeny Decision Circuit

Open the Simulation Hub after selecting a genome. The browser and terminal
load its complete sequence and CDS annotations before starting. A missing or
incomplete selected source is reported; a generic demonstration is available
when no genome is selected.

**Genome evidence:** Explicit CDS labels provide candidate CI, Cro, CII, CIII,
antiterminator and integration roles. The scanner searches both strands for
restricted sigma70 box pairs with 15–19-base spacers, the exact published lambda
OR1 sequence, and complementary GC stems followed by T tracts. The browser's
**Genome regulatory evidence** section shows the observed DNA, strand and
1-based interval. It displays the first 50 candidates; experiment exports retain
all accepted candidates and exact source bases. Scans cover linear coordinates,
up to 5 million bases and 10,000 candidates. They do not span circular origins,
and no match does not establish an absence of regulation. Binding affinities,
promoter strengths and termination efficiencies remain unknown.

**Model:** An illustrative CI/Cro/CII/RecA* ODE switch with adjustable MOI,
nutrients, UV damage, synthesis, decay and cooperativity. Phase portraits show
the quasi-steady vector field, sampled nullcline zeros and verified equilibria;
time-series trajectories use the full system. The three-site operator display
is a generic model, separate from observed genomic sites. The displayed fate
score is an uncalibrated teaching score, not an infection probability. Annotation
labels select teaching presets without establishing circuit function or kinetic
rates; phage names and missing genes do not prove obligate lysis.

**Replay:** Browser experiment version 3 binds the full input sequence,
annotations, parameters and accepted steps. Reopening requires the same source.
Older lysogeny experiment/checkpoint versions must be restarted because they do
not carry the current source evidence model.

### 2. Ribosome Traffic Simulator

Select a CDS in the browser or terminal Simulation Hub. The default is the
longest annotated CDS; an invalid selection reports its problem rather than
silently substituting another gene. The track uses the complete repository
sequence and transcript-ordered annotation, including reverse strands, joined
segments, `codon_start` and the declared genetic code. Its length is the actual
CDS length, without padding or truncation. Source metadata and model assumptions
remain visible beside the track.

**Model:** A discrete exclusion process with a configurable ribosome footprint
(default nine codons), stochastic initiation/elongation/exit, and disjoint
particle occupancy. Per-codon movement probabilities range from 0.1 to 1 using
the codon's frequency relative to the most common synonymous codon in this
selected CDS. These are uncalibrated teaching probabilities, not measured host
tRNA supply, elongation times or protein yield. The explicit no-genome
demonstration uses a synthetic uniform track; missing data for a selected genome
does not fall back to that demonstration.

**Output:** Completed tracks, blocked moves and codon-position occupancy.
Fractional playback accumulates discrete steps without resampling extra events.
Browser experiment exports retain the exact genome, annotation and selected CDS
with the seed and accepted run history. Their version-2 replay rejects changed
source bases or gene selection and refuses legacy ribosome records lacking this
source contract.

In the terminal, ←/→ changes speed, `[`/`]` selects a parameter, and `+`/`-`
changes it. Ribosome parameter edits restart the exact selected track with empty
occupancy; `.` steps and `R` resets it. Bounds are 5 million genome bases,
50,000 annotations and 20,000 CDS codons.

### 3. Plaque Growth Automata
**Model:** Cellular automaton with reaction-diffusion dynamics
**Cell states:** Empty → Bacteria → Infected → Lysed → Phage → Lysogen
**Parameters:** Burst size, latent period, diffusion probability, adsorption rate, lysogeny probability
**Grid:** Toroidal wrap-around, ~100 steps/frame

### 4. Burst Kinetics Simulator
**Model:** SIR-like ODE system (dB/dt, dI/dt, dP/dt)
**Features:**
- Adsorption kinetics: k [mL/(phage·min)]
- Exponential latent period decay
- Logistic bacterial growth with carrying capacity

### 5. Resistance Cocktail Evolution
**Model:** Illustrative bounded Poisson tau-leaps with fixed 0.01-hour ticks and smaller substeps for high active hazards; this is not an exact Gillespie simulation or an experimentally calibrated predictor.
**States:** Sensitive, resistant to one cocktail member, fully resistant, infected by each member, and free phage. A cell resistant to one member remains susceptible to the others. Infection consumes one cell and one virion; infected cells occupy carrying capacity without dividing, then release progeny at lysis.
**Timing:** The latent-period parameter specifies the exponential **mean lysis waiting time**, not a fixed delay. Fractional animation steps accumulate without extra random draws, and runs stop at extinction or 48 model hours.
**Tracks:** Sensitive/resistant/infected populations, the first resistance-threshold crossing, and individual free-phage counts. Comparisons depend on the supplied parameters; faster resistance under monotherapy is not guaranteed.
**Reproducibility:** Version 2 experiment records include infected populations in JSON/TSV. Version 1 records require an explicit rerun under the corrected model and are not silently reinterpreted.

### 6. Packaging Motor Pressure Gauge

**Model:** An uncalibrated spherical dsDNA teaching model. Its energy per unit
contour length is `E/L = ξ_p·kT/(2r_eff²) + A·exp(−d/λ_D)`, with a mean occupied-shell
radius `r_eff`, persistence length 50 nm, thermal energy 4.11 pN·nm, and an effective
interaction amplitude `A = 380.84 pN`. Hexagonal spacing is
`d = √(2V/(√3·L))`; screening uses `λ_D = 0.304/√I nm` with ionic strength `I` in
mol/L. The motor's millimolar control is converted explicitly. Morphology supplies
an illustrative spherical radius; neither that radius nor the retained amplitude
is a measured calibration for the selected genome.

**Force and pressure:** Force is the analytic length derivative `dE/dL`, in pN.
Internal pressure is the independent negative volume derivative `−dE/dV` at fixed
packaged and total genome lengths, converted from pN/nm² to atm. The distinction
follows [Purohit, Kondev and Phillips (2003)](https://pmc.ncbi.nlm.nih.gov/articles/PMC404299/);
this simpler shell energy does not reproduce their minimized-spacing model. An
empty capsid has zero internal pressure and no DNA lattice spacing.

**Motor behavior:** Genome length, radius, ionic strength and nominal motor preset
control load-dependent progress. The headful, cos and phi29 presets declare their
unloaded speeds, load limits and ATP accounting. They are teaching assumptions.
The simulation starts empty, retains fractional time, advances with fixed
0.05-second midpoint steps, and applies playback speed once. It stops at complete
packaging, below 0.01 bp/s, at the 2 nm non-overlap limit, or after 30 model minutes.
The display shows actual trajectory history, packaged bases, velocity, load,
pressure, nominal ATP and the stop reason. Parameter edits restart the model;
terminal controls include parameter selection/editing, pause, step and reset.

**Cursor and complete scenarios:** The browser cursor-state tab, packaging/ejection
tab, terminal `V` overlay and live motor share this energy law. The browser tabs
share spherical geometry, monovalent salt, magnesium chloride and temperature
controls. Ideal MgCl2 contributes `3c` to ionic strength. Temperature scales
thermal energy and Debye length while the model holds persistence length,
dielectric constant and interaction amplitude fixed. These are declared modeling
assumptions. Loads beyond the 2 nm non-overlap limit are unavailable; the supported
portion of the force curve remains visible.

**Ejection:** The complete scenario uses the stored-energy force against external
osmotic pressure times an explicitly assumed excluded DNA area, following the
force-balance relationship in [Purohit et al. (2005)](https://pmc.ncbi.nlm.nih.gov/articles/PMC1305160/).
Constant mobility is a user-controlled assumption. Motor stall, geometric
capacity, osmotic force balance, observation-window expiry and numerical step
limits have separate outcomes. Completion time is unavailable when completion
has not occurred; elapsed time and the actual terminal trajectory sample remain
visible. These calculations do not infer viability, rupture pressure or infection.

**Exports:** Download the complete scenario as JSON, including model identity
`spherical-dsdna-packaging` version `2.0.0`, equations, constants, assumptions,
exact inputs, all force-curve rows and every recorded ejection sample.
`calculatePackagingEnergetics(saved.inputs)` recomputes the numerical scenario
without a catalog. The separate version-2 live-motor experiment format preserves
exact inputs, parameters and accepted steps for verified replay; older motor
records require a new run. Live-motor controls allow 0.001–5,000 kb, 10–60 nm
radius and 1–200 mM ionic strength. Using a selected genome's exact length does
not establish that a spherical dsDNA packaging model applies to its virion.

### 7. Evolution Replay
**Model:** Molecular clock with mutations and genetic drift
**Mechanics:**
- Poisson-distributed mutations per generation
- Selection coefficients from normal distribution
- Fitness clamped 0.6-1.5, effective population (Ne) tracks drift

---

## WASM Acceleration

Performance-critical algorithms are implemented in Rust and compiled to WebAssembly for near-native speed in the browser.

### What's Accelerated

Every kernel below runs in Rust/WASM at runtime and has a pure-JavaScript
fallback. Measured speedups are in the table under this one.

| Kernel | Used by | Fallback |
|--------|---------|----------|
| Dense k-mer counting (plain and canonical) | Anomaly scanning, k-mer signatures | TypedArray JS counter |
| Dot plot buffers | Self-homology dot plot, progressive refinement | Core `computeDotPlot` |
| GC skew, cumulative GC skew | GC skew overlay | JS sliding window |
| Windowed Shannon entropy | Sequence complexity overlay | Inline JS loop |
| KL-divergence window scan | K-mer anomaly cartography | Per-window JS KL |
| Myers diff, equal-length diff | Genome comparison (≥1 kb) | `computeDiff` |
| PCA by power iteration (f32) | Genomic signature PCA (≥20k elements) | JS power iteration |
| Hilbert curve raster, CGR counts | Hilbert atlas, chaos game fractal | `renderHilbert`, `computeCGR` |
| Codon usage counting | Codon bias, tRNA adaptation | Inline codon loop |
| Palindrome and tandem-repeat detection | Repeats overlay (≤120 kb) | JS scanner |
| MinHash signatures and Jaccard | Similarity sketches and benchmark tools | JS MinHash implementations |
| Levenshtein distance | Edit-distance comparison | JS dynamic programming |
| Spatial-hash bond detection, functional groups | 3D structure loading (≥2000 atoms) | JS neighbour search |

### Measured speedups

Earlier revisions quoted "5-20x", "2-10x" and "3-5x". None was backed by a
committed measurement and the figures disagreed with each other across four
documents. `scripts/benchmark-wasm.ts` now measures them; run it yourself with
`bun run bench:wasm`, and the raw numbers are committed at
`packages/wasm-compute/benchmark-results.json`.

Median of repeated runs after warm-up, on one machine under Bun. **The ratios
are what travel; the absolute times are machine-specific.**

| Kernel | 1 kb | 25 kb | 300 kb |
|---|---|---|---|
| MinHash Jaccard (k=12) | 3.9x | 21x | **40x** |
| k-mer analysis (k=6) | 5.7x | 11x | 13x |
| Reverse complement | 0.7x | 8.9x | 63x |
| Translate sequence | 5.6x | 3.6x | 2.6x |
| Levenshtein distance | 1.6x | — | — |
| Dense k-mer counting (k=6) | 0.9x | 1.3x | 1.1x |
| Codon usage counting | 0.7x | 1.2x | 1.3x |
| GC content | 0.6x | 1.5x | 1.6x |

Three things this table says that the old figures did not:

- **Below about 5 kb, WASM is often slower.** The call and copy overhead
  outweighs the work. Several kernels sit at 0.6-0.9x on a 1 kb input. That
  matters because the catalogue's smallest genome, MS2, is 3.5 kb.
- **Dense k-mer counting, codon usage and GC content are barely faster** --
  1.0-1.6x, not 5-20x. They are memory-bound loops that JavaScript's JIT handles
  well. Keeping their WASM paths is defensible; claiming an order of magnitude
  was not.
- **The large wins are real and larger than claimed.** MinHash reaches 40x at
  300 kb, and reverse complement 63x, where the JS path pays for string
  building.

Levenshtein is measured only to 5 kb: it is O(n·m), so larger inputs dominate
the sweep without adding signal.

One row is timed but its output is *not* compared: MinHash does not share a
hash family with its JS counterpart, so the two sample different k-mers and
return different estimates of the same quantity (`phage_explorer-i1cm`). The
benchmark labels it rather than quietly reporting a ratio between two different
computations.

`analyze_kmers` was in that category too and no longer is: the kernel counted
plain k-mers where the JS counted canonical ones, giving a Jaccard of 0.343
against 0.607 for the same input. It now counts canonical k-mers and agrees to
twelve decimal places (`phage_explorer-wbil`).

### Why Rust/WASM for Sequence Work

Genomic sequence operations can dominate CPU time on large phage genomes. The `wasm-compute` package handles hot paths that are otherwise pure JavaScript loops over hundreds of thousands of bases or amino acids:

1. Codon counting across every CDS, feeding codon bias and tRNA adaptation
2. K-mer extraction and counting for dot plots, Hilbert curves, and phylogenetic signatures
3. MinHash signatures for sequence-similarity previews and shared sketch caches

Composition-island evidence uses exact canonical DNA k-mer sets with fixed
settings in both interfaces. Its results do not depend on WASM availability.

Translation itself runs in TypeScript (`packages/core/src/codons.ts`); the Rust
translation entry points are not called.

The WASM module falls back to pure JavaScript implementations if WASM loading fails.

### Automatic Fallback

When WASM isn't available (older browsers, restricted environments), Phage Explorer gracefully falls back to pure JavaScript implementations. Users get the same features, just slower on large datasets.

---

## Precomputed Annotations

The SQLite database includes extensive precomputed annotations, enabling instant analysis with zero latency.

### Database Schema

| Table | Contents |
|-------|----------|
| `phages` | 24 reference phages with metadata (accession, family, genus, host, morphology, lifecycle, genome stats) |
| `sequences` | Chunked 10kb segments for virtualized streaming |
| `genes` | Full annotations (position, strand, type, qualifiers as JSON) |
| `codonUsage` | Per-phage amino acid and codon frequency counts |
| `proteinDomains` | 1,695 Pfam-A hits generated locally with PyHMMER, including E-values and boundaries |
| `foldEmbeddings` | 2,039 ESM2 320-dimensional vectors plus deterministic k-mer hash fallback vectors |
| `amgAnnotations` | 25 conservative heuristic predictions mapped to known KEGG orthologs |
| `defenseSystems` | Heuristic anti-CRISPR/anti-RM/anti-Abi predictions with confidence |
| `tropismPredictions` | Precomputed tail-fiber receptor predictions from `data/tropism-embeddings.json` |
| `codonAdaptation` | Intrinsic Nc (effective number of codons), per-gene intrinsic CAI, and host-specific tAI (for available hosts such as *E. coli*) |

### Annotation Pipeline

Core annotations are built by `bun run build:db`. The complete ESM2 + Pfam
pipeline requires explicit reference versions. Set `ESM_REVISION` to the selected
checkpoint's immutable 40-character commit and `PFAM_RELEASE` to its numeric
Pfam release, then run:

```bash
bun run build:db:annotated \
  --esm-revision "$ESM_REVISION" \
  --pfam-release "$PFAM_RELEASE"
```

The complete pipeline runs every producer against one private staging database:

1. **NCBI fetch** → Raw sequences and gene annotations
2. **Heuristic scans** → Anti-CRISPR / anti-RM / anti-Abi defense-system predictions
3. **Intrinsic codon metrics** → Nc (effective number of codons), per-gene intrinsic CAI, and host-specific tAI for available host tRNA pools
4. **Protein embeddings** → `bun run build:esm2` downloads the public 8M-parameter ESM2 checkpoint and stores mean-pooled 320-dimensional vectors
5. **Pfam domains** → `bun run build:pfam` scans all proteins locally with PyHMMER and Pfam-A
6. **Protein atlas** → `bun run build:atlas` recomputes UMAP coordinates and HDBSCAN clusters from the validated ESM2 vectors before the database is published
7. **Verified publication** → Validate current CDS identities, complete ESM2 and Pfam coverage, exact reference versions, derived annotation counts and atlas input hashes; prepare and verify raw SQLite, gzip and immutable web artifacts before replacing the published dataset

By default, publication updates `phage.db` and `packages/web/public`. Override
these with `--output` and `--web-output`. The source/TUI database and web SQLite
receive identical verified bytes. Existing immutable generations stay available,
and the web manifest switches last. Producer or validation failures preserve the
previous published files; caught publication errors restore conventional aliases
after checking for concurrent changes. This is not a promise of atomic replacement
of several files across a process or machine crash. Staged candidates and prior
snapshots are retained for inspection.

Optional controls include `--esm-model`, `--batch-size`, `--cpus`, `--e-value`,
`--pfam` and `--tropism`. The default Pfam cache filename includes the requested
release. A custom existing HMM needs its checksum-bound `.source.json` provenance;
an unversioned cache is refused. Live SQLite sidecars and destinations changed
during annotation also block publication.

#### Use a public NCBI catalog

Both database builders accept `--catalog public-catalog.json` to replace the
built-in curated list for that build. Supply a versioned document containing
public NCBI accessions and the display metadata you want in the catalog:

```json
{
  "format": "phage-explorer-public-catalog",
  "version": 1,
  "name": "Lambda study catalog",
  "entries": [
    {
      "slug": "lambda",
      "name": "Enterobacteria phage lambda",
      "accession": "NC_001416.1",
      "family": "Siphoviridae",
      "genus": "Lambdavirus",
      "host": "Escherichia coli K-12",
      "morphology": "siphovirus",
      "lifecycle": "lysogenic",
      "genomeType": "dsDNA",
      "baltimoreGroup": "I",
      "description": "Public reference genome selected for this study.",
      "pdbIds": ["7VI9"]
    }
  ]
}
```

```bash
bun run build:db --catalog public-catalog.json --output study.db

bun run build:db:annotated \
  --catalog public-catalog.json \
  --esm-revision "$ESM_REVISION" \
  --pfam-release "$PFAM_RELEASE" \
  --output study.db --web-output study-public
```

Catalogs are limited to 1 MiB of UTF-8 and 1,000 entries. Each accession must
include its explicit numeric version; slugs and accessions must be unique. The schema rejects unknown keys, arbitrary fetch URLs and embedded
sequence data. Fetches use the existing NCBI source, and returned accession
versions must match the requested records. Display metadata is supplied by the
catalog author, not inferred or independently certified.

Native, full-browser and progressive database readers retain the fetched record's
explicit linear/circular topology when its accession and version match the selected
catalog entry. Search, restriction digests, spacer comparisons, gene-start logos
and attachment experiments use that declaration. Missing, malformed or mismatched
metadata leaves topology unknown; family, lifecycle and genome names do not supply
it. A private import's own topology takes precedence over catalog metadata.

Capturing a catalog genome for private research retains a known source topology
in a version-2 snapshot, so it participates in the captured content identity and
survives bundle export/import. Unknown-topology captures keep the original
version-1 representation and identity. These declarations describe the supplied
sequence; they do not infer a biological circularization event.

The database retains the exact catalog JSON and its SHA-256 identity as the
`public_catalog` entry in `annotation_meta`. The complete annotated build captures
the definition before starting producers, passes a private staged copy to the base builder, and checks
that the resulting database records that same definition before annotation.
Changing the original catalog file during a run cannot change the captured input.
The default curated catalog remains available by omitting `--catalog`.
Custom catalogs do not automatically import the bundled tropism predictions,
which belong to the built-in catalog; use an explicit `--tropism` file when
supplying predictions for the custom records.

The input must be a regular file, not a symlink or pipe, and must be separate
from every database or conventional web publication target. These checks happen
before producers run, so a build cannot overwrite its own catalog definition.

Atlas generation writes only the database named by `--database` (default `phage.db`).
It verifies current CDS and embedding identities, records model revision, vector
digest, projection parameters and library versions, and replaces one model's
coordinates atomically. Changed inputs, invalid vectors, failed fitting or failed
publication preserve the previous atlas. At least four validated embeddings are
required; legacy vectors without source provenance must be rebuilt with
`build:esm2`. Projection proximity and density clusters do not establish protein
function or structural similarity.

InterPro/SMART and broader KEGG pipelines remain optional enhancements; the shipped database includes Pfam-A hits and conservative AMG-to-KEGG ortholog mappings without requiring credentials.

---

## Alignment-Free Genomics

Traditional sequence comparison requires alignment (BLAST, etc.), which is slow and fails for distant homologs. Phage Explorer includes alignment-free methods that work on raw k-mer statistics.

### Chaos Game Representation (CGR)

Maps a genome to a 2D fractal image:
- Start at center (0.5, 0.5)
- For each nucleotide, move halfway toward its corner
- Plot the point

**Result:** A unique "fingerprint" where similar genomes produce similar fractals. Visually identifies sequence biases, repeat structures, and phylogenetic relationships without alignment.

### K-mer PCA

1. Compute tetranucleotide (4-mer) frequency vectors (256 dimensions)
2. Run PCA to reduce to 2-3D
3. Cluster phages by genomic signature

The neighbor list ranks Euclidean distances across all accepted normalized
frequency dimensions. The plotted PC1/PC2 distance is descriptive and can differ
from that ranking because the projection omits dimensions. Genomes without
counted k-mers are excluded explicitly. Composition similarity does not establish
function or ancestry.

**Export signature neighbors JSON** retains the complete vectors, displayed
coordinates, source identities and settings. Existing version 1 exports can be
opened in the research workspace, replayed by the terminal's
`workflow replay-experiment` command, or captured in a research workflow. Replay
recomputes every distance, rank, exclusion and evidence field. The verified TSV
includes every genome, including the selected and excluded rows; missing distances
are blank and computed zero distances remain zero. This export verifies distances
from captured inputs. Raw sequences, vector extraction and PCA fitting are not
recomputed, and recorded source digests are not independently authenticated.

### Recombination Radar

Explores local similarity to an explicit panel of reference sequences:

1. Slide linear windows across the query and form exact canonical DNA k-mer sets.
2. Compare each window to the supplied reference sequences using Jaccard overlap.
3. Show unique closest references, ties, below-threshold matches and missing evidence separately.

Reference switches span the centers of supporting windows; their midpoint is a
navigation aid. They do not establish biological donors, recombination events or
transfer age. Display segments partition the query without double-counting
overlapping windows, and their lengths are not alignment coverage.

Portable experiments retain exact query/reference slices, source attribution,
omissions and all effective parameters. Browser exports can be recomputed with
`phage-explorer workflow replay-experiment`, and terminal exports use the same
method. See the [mosaic workflow guide](docs/MOSAIC_REFERENCE_WORKFLOW.md) for
local input, TSV exports, limits and terminal commands.

### Conditional minimum recombination from aligned DNA

The aligned-site compatibility workbench accepts an attributed DNA alignment
whose columns the supplier explicitly declares homologous. Enable **Calculate a
conditional minimum recombination count (Hudson–Kaplan Rₘ)** to calculate a lower
bound from the largest set of disjoint four-gamete intervals. The workbench keeps
the observed incompatible-pair count separate: several pairs can support the
same required crossover region.

Prepare exact aligned FASTA with its provenance, calculate the opt-in experiment,
then replay it to export the supporting intervals:

```bash
phage-explorer alignment-compatibility prepare homologous.fa \
  --name "Local aligned DNA" --source-kind local \
  --source-reference "My supplied alignment" --source-version "local-1" \
  --alignment-method "Your recorded alignment method" \
  --alignment-reference "Your evidence for column homology" \
  --homologous --output alignment-input.json

phage-explorer alignment-compatibility analyze alignment-input.json \
  --minimum-recombination --output minimum-recombination.json

phage-explorer alignment-compatibility replay minimum-recombination.json \
  --format recombination --output recombination-witnesses.tsv
```

Optional native `--start` and `--end` select a zero-based, half-open interval in
the original alignment. Browser interval controls and exported TSV columns are
1-based; exclusions never renumber sites. Each witness includes its original
endpoint columns, alleles and four observed haplotype counts. In the browser,
**Inspect exact taxa** opens the existing evidence view for that witness.

The bound assumes accurate homologous columns, at most one mutation per retained
site (the infinite-sites model), and one crossover point per model recombination
event. It is not a count of biological transfer or gene-conversion episodes with
multiple junctions. Witness intervals may share endpoint columns, but their open
interiors are disjoint; they do not locate exact breakpoints. Recurrent mutation,
incorrect homology and sequence errors can produce the same incompatibility.
The calculation does not infer donors, direction, time, rates or significance.

Fewer than two eligible sites produces an **unavailable** bound. An available
bound of **zero** means these pairs require no crossover under the model; it does
not establish absence of recombination. Only complete A/C/G/T columns with two
alleles, each observed at least twice, contribute. The existing limits remain:
4–64 taxa, 500,000 original alignment columns, 2 MiB including exact input and
metadata, at most 256 eligible sites with every pair evaluated, and a 10 MiB
saved experiment. Narrow the interval when the eligible-site limit is exceeded;
the method does not sample away excess evidence.

The explicit option creates method version 2. Omitting it preserves version-1
results and identities. Replay recomputes the complete saved source, interval,
bound and witnesses; browser replay also restores those input controls together.
Both versions remain usable through the shared standalone experiment workflow.
The complete JSON retains exact source attribution, assumptions and limitations;
the witness TSV includes those interpretation constraints.

Method: [Hudson and Kaplan (1985)](https://doi.org/10.1093/genetics/111.1.147);
the maximum-disjoint-interval definition is also described in
[Bafna and Bansal, section 2.1](https://cseweb.ucsd.edu/~vibansal/RecBounds/LowerBounds_JCB.pdf).

---

## Why Phage Explorer Exists

Most phage genomics tools are either:
- **Too specialized** — Built for one analysis type, require pipeline assembly
- **Too heavyweight** — Need cloud infrastructure, accounts, or complex installation
- **Too dated** — Command-line tools from the 2000s with no visualization

Phage Explorer combines:
- **Breadth** — 25+ analyses in one interface
- **Speed** — Precomputed annotations + WASM = instant results
- **Accessibility** — Single binary or web app, zero configuration
- **Education** — Interactive simulations teach the biology, not just display data

It's designed for the researcher who wants to *explore* a phage genome, not run a production pipeline.

---

## Rendering Pipeline

### Sequence Grid Virtualization

Phage Explorer handles genomes up to 500kb+ without loading the entire sequence into memory.

**How it works:**
1. Sequences stored in 10kb chunks in SQLite
2. Virtual window tracks visible region + 500bp overscan buffer
3. Only visible chunks loaded and rendered
4. Row tiles cached with content hashing—scroll reuses existing tiles
5. Incremental blitting renders only newly visible rows

**GlyphAtlas optimization:**
- Pre-renders all nucleotides and amino acids to a texture atlas
- 10x faster than calling `fillText()` per character
- O(1) array-based glyph lookup (not `Map.get()`)
- Automatic device pixel ratio scaling (1x to 3x)

**Zoom levels:**
| Preset | Cell Size | Use Case |
|--------|-----------|----------|
| Genome | 1px | Full genome overview |
| Micro | 4px | Regional patterns |
| Region | 8px | Gene-level navigation |
| Codon | 12px | Reading codons |
| Base | 18px | Individual nucleotides |

### 3D Rendering

**ASCII Renderer (TUI):**
- Renders procedural morphology models (icosahedral head, tail, fibers) generated per morphotype, not deposited structures; all 24 catalog phages are mapped to a morphology-appropriate model
- 70-character gradient for smooth shading: `.'-",:;Il!i><~+_-?][}{1)(|\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$`
- Float32 Z-buffer for proper occlusion
- Cohen-Sutherland line clipping with z-interpolation
- Front-to-back edge sorting for optimal depth writes
- Brightness mapping: depth → 0.2-1.0 intensity range

**WebGL Renderer (Web):**
- Three render modes: cartoon ribbons, ball-and-stick, surface mesh
- Fetches and parses real structures from RCSB by catalog PDB ID; falls back to an explicit empty state for the one phage with no deposited structure
- CRT post-processing: chromatic aberration, scanlines, bloom, vignette, film grain

---

## Color Theme System

8 scientifically-grounded themes, each with 40+ color tokens.

### Amino Acid Color Logic

Colors map to biochemical properties so structural patterns are visible while scrolling:

| Property | Amino Acids | Color Family | Rationale |
|----------|-------------|--------------|-----------|
| **Hydrophobic** | V, L, I, M, F, W | Blues/Purples | Nonpolar, buried in core |
| **Polar** | S, T, N, Q | Cyans/Teals | OH/NH₂ side chains |
| **Positive** | K, R, H | Blues | Basic, cationic |
| **Negative** | D, E | Reds | Acidic, anionic |
| **Special** | C, P, G, A | Yellows/Silvers | Unique structural roles |
| **Stop** | * | Bright Red | Termination signal |

### Available Themes

1. **Holographic** (default) — Glassmorphic cyan/magenta, electric accents
2. **Cyberpunk** — Neon grid aesthetic (cyan/magenta/yellow)
3. **Classic** — Traditional bioinformatics (green A, blue C, amber G, red T)
4. **Ocean** — Cool water-inspired blues and teals
5. **Matrix** — Green monochrome terminal aesthetic
6. **Sunset** — Warm orange/red/gold gradient
7. **Forest** — Natural greens and earth tones
8. **Monochrome** — Accessibility-focused grayscale

---

## Mobile UX

Phage Explorer is fully touch-optimized with gesture navigation and haptic feedback.

### Touch Gestures

| Gesture | Action |
|---------|--------|
| **Swipe left/right** | Navigate between phages (spring physics animation) |
| **Pinch** | Zoom sequence grid between presets |
| **Long press** | Context menu with progressive haptic buildup |
| **Pull down** | Refresh/reload data |

### Haptic Feedback Patterns

8 distinct vibration patterns for tactile feedback:

| Pattern | Duration | Use |
|---------|----------|-----|
| `light` | 10ms | Selections, toggles |
| `medium` | 25ms | Button presses |
| `heavy` | 50ms | Important actions |
| `success` | 15-50-25ms | Task completion |
| `warning` | 30-80-30ms | Destructive action alert |
| `error` | 50-100-50-100-50ms | Triple buzz for errors |
| `selection` | 5ms | Slider/picker scrubbing |
| `impact` | 35ms | Drag/drop or physical feedback |

Haptics respect `prefers-reduced-motion` and gracefully degrade on unsupported devices.

### Bottom Sheets

Mobile overlays use iOS-style bottom sheets:
- Snap points: 25%, 50%, 90% of screen height
- Drag handle with visual feedback
- Swipe-to-dismiss with velocity detection
- Safe area insets for notched devices

---

## Overlay Architecture

30+ analysis overlays, architected for performance and maintainability.

### Code Splitting

**Eager-loaded (instant):** Search, Help, Settings, Command Palette
**Lazy-loaded (on-demand):** All analysis overlays via React Suspense

Code splitting works: 83 lazy chunks are emitted and an overlay's code is not
downloaded until it is opened. The eager payload is larger than this section
once claimed, though. Measured on a clean production build:

| Eager chunk | Raw | Gzip |
|---|---|---|
| `index` (entry) | 828 kB | 249 kB |
| `phage-core` | 147 kB | 50 kB |
| `phage-state`, `vendor-state`, `vendor-worker`, `vendor-react` | 27 kB | 10 kB |
| `index.css` | 246 kB | 40 kB |

That is roughly 1.25 MB raw / 349 kB gzip before the database loads, against a
figure of "~200KB" claimed here previously. Reducing it is tracked; the number
above is what a build produces today.

### Overlay Categories

| Category | Overlays |
|----------|----------|
| **Sequence** | GC Skew, Complexity, Bendability, Promoter, Repeats, K-mer Anomaly |
| **Visualization** | CGR Fractal, Hilbert Curve, Dot Plot, Phase Portrait, Logo Plot |
| **Genomic** | Composition-island Evidence, CRISPR Systems, Non-B DNA, Prophage Excision |
| **Protein** | Codon Bias, RNA Structure, Fold Viewer (ESM2 with k-mer fallback), Pfam Domains |
| **Ecology** | Host Tropism (precomputed trigram), Defense Arms Race, Cocktail Compatibility, AMG Pathways (conservative KEGG mappings) |
| **Simulation** | All 7 interactive simulations |

**Virion stability** (`Alt+V`) opens a measured inactivation workspace. Supply
exact plaque counts and exposures for one preparation at fixed conditions to
fit an exponential infectivity-loss rate, inspect likelihood support and every
plate residual, export complete evidence, or verify a saved experiment by fresh
replay. Unidentified and unbounded rates remain explicit. The same method runs
in `phage-explorer workflow fit-stability`; see the
[measured inactivation guide](docs/VIRION_INACTIVATION_WORKFLOW.md).

The AMG Pathways **Flux Potential** tab is an FBA sandbox. Its default precursor
network is illustrative, with arbitrary flux units and user-adjusted reaction
capacities. Import a small model as JSON (up to 100 reactions and metabolites),
or export the model, parameters and raw flux results. Infeasible and invalid
models show a solver status without a gain. These model responses are not
measured host metabolism or phage fitness.

AMG experiment exports use a versioned JSON record containing the exact annotation
inputs, reaction model, marker rules, parameters, raw results and per-field units
and limitations. **Restore experiment** checks input identity against the selected
genome and recomputes the model. Copy/export preserve the same record; changing a
parameter changes its identity. Missing solver results remain explicitly unavailable.

The **GC skew** overlay exports the consumed sequence, window parameters, worker
backend and numerical results in the same format. Set the window and step sizes,
then run the analysis; changing the selected genome cancels obsolete work.
**Restore GC-skew experiment** checks the exact selected sequence and freshly
recomputes either an accelerated viewer record or a portable workflow record.
Its cumulative curve is a
per-base G-minus-C count sampled at each window start, including that base;
JavaScript fallback and WASM use the same convention. Genomes without G or C show
an undefined result. The candidate coordinates are sequence heuristics, not
experimentally identified replication sites.

In **Research workflow**, import the required local genomes, start recording and
choose **Run and record GC skew** with explicit window and step sizes. The
portable experiment retains per-window G/C counts, resolved-base coverage and
null skew for windows without G or C. Export the analysis JSON, the window-count
TSV or the complete workflow. Reloaded workflows recompute the same results in
the browser or through the native replay command:

```bash
bun run workflow inspect --input research-workflow.json
bun run workflow replay --input research-workflow.json --output verified-gc-skew.json
```

Only complete linear windows are sampled, including for circular genomes.
GC-skew inputs are bounded at 5,000,000 bases and 20,000 output windows; increase
the step size if a dense scan exceeds that limit. Window sizes are positive
integers up to 1,000,000 bases. Workflow files contain the private input sequences.

**Recorded pangenome-backed phylogenies** compose the captured alignment and tree
in one reproducible command. Select 3–24 imported genomes, explicit parent
alignment settings and homology provenance, then choose p-distance, JC69 or K80,
complete deletion, and a bootstrap count/seed. The browser recorder and terminal
workflow editor both support this command. Replaying reconstructs the complete
pangenome parent before verifying the unrooted tree; the accepted record includes
both stages and supports Newick export. The tree engine accepts up to 500,000
alignment columns; pangenome parents retain their 250,000-column limit. The
2 MiB aligned-FASTA and 100,000,000-work budgets still apply, so large inputs may
need fewer taxa or bootstrap replicates. Ancestral reconstruction retains its
separate 100,000-column input limit. See [recorded pangenome workflows](docs/RECORDED_PANGENOME_WORKFLOWS.md#record-a-linked-phylogeny)
for controls, limits and the native replay commands.

Record SHA-256 values identify canonical JSON content; they do not certify the
underlying biology or authenticate the author. Records are limited to 10 MiB.
The shared contract can describe observations, sequence scores, fitted estimates,
simulations, demonstrations and unavailable values. AMG and GC-skew viewers both
support export and recomputed restoration. Research workflows record only the
explicit actions in their panel; actions in other panels are not recorded.
Broader overlay coverage, TUI evidence display and complete action replay remain
open work.

### Exact repeat analysis in the terminal

Press **R**, choose **Exact Repeat Pairs** in the Analysis menu, or find
**Exact repeat** in the command palette. The terminal scans the complete accepted
catalog or imported genome in an interruptible worker. It enumerates fixed-length,
non-overlapping direct and inverted pairs; ambiguous bases retain their positions
but cannot match inside an arm. The initial arm length is 8 bases, maximum gap
5,000 bases and retained-pair limit 2,000.

| Key | Action |
|-----|--------|
| **A**, **G**, **L** | Edit arm length, maximum gap and retained-pair limit. |
| **C** | Switch the draft between linear and circular search. A declared linear source cannot be treated as circular. For unknown topology, circular search is an explicit complete-molecule assumption. |
| **Space** | Analyze the complete source with the draft settings. |
| **Tab** | Switch between pairs, search coverage and complete result/source identity. |
| **↑/↓**, **PgUp/PgDn** | Inspect every retained pair or scroll the evidence details. |
| **←/→**, **Enter** | Select an arm, then navigate to its original genomic start. |
| **J**, **T** | Write the accepted complete experiment JSON or all retained pairs as TSV to a new private file. |
| **I** | Replay saved repeat JSON and require it to match the exact selected sequence and source. |
| **X** or **Esc** while busy | Cancel the worker or current file operation, preserving the previous accepted result. |

The display distinguishes a complete scan from a truncated ordered prefix.
Changing a draft or browsing a page never changes accepted exports. Circular
arms crossing the origin show both original coordinate segments; exports retain
unrolled zero-based ends and the segment mapping. Selecting another source
retires its worker, results, navigation and export controls, including when two
genomes share a label. JSON replay recomputes both pairs and search coverage.
Output files are created with exclusive access and mode `0600`; existing paths
are preserved. The method supports 1–5,000,000 DNA bases, arms of 4–256 bases,
gaps up to 100,000 bases and at most 20,000 retained pairs. Exhausting the fixed
comparison budget fails the run rather than accepting a partial computation.

### Reproducible composition-island evidence

Open **Composition-island evidence** from the browser command palette (`Alt+H`),
or press **F5** in the terminal. The terminal also exposes it in the Analysis
menu and command palette. This workbench replaces the earlier HGT passport with
measured sequence-composition candidates and explicit reference comparisons.

The browser can capture the current genome and repository panel, import captured
input JSON, or replay a complete experiment. The terminal captures the complete
accepted genome and its current reference panel. Both retain query annotations,
the exact supplied reference slices, source ranges and excluded-reference
reasons. Repository panels omit the selected query and apply bounded reference
budgets; the source-coverage view shows which bases and references were actually
included. Input JSON can supply complete private references within those budgets.

The calculation samples complete linear windows with an end-anchored final
window, counts resolved A/C/G/T, and computes descriptive GC z scores across
eligible windows. Identical GC windows have zero variance and produce no
candidates. Thresholded windows are merged, then each candidate's GC is counted
from its actual union of bases. Feature overlaps use the real half-open annotation
segments, including joins; touching boundaries and gaps do not become overlaps.
Circular end-to-start windows are not searched.

Reference evidence uses exact strand-independent canonical DNA k-mers with the
same k in both interfaces. Each comparison reports shared and distinct word
counts, Jaccard overlap, and query/reference containment with explicit
denominators. Equal best scores remain unresolved. Zero overlap, missing usable
words and below-threshold evidence remain distinguishable; none supplies a
donor assignment. The display limit controls only the initially shown rows:
every usable reference comparison remains in the accepted record and export.

In the terminal, **P** edits the seven displayed parameters, **R** reruns,
**Tab** selects regions/windows/references/features/coverage, and arrows or
page keys inspect all rows. **J** exports the experiment, **T** the complete
numerical TSV and **I** the captured input JSON. **Esc** cancels active work or
returns to the genome. Files must use new paths and are created with mode `0600`.
Browser settings and export controls provide the same numerical evidence.
Cancellation or rejected replacements preserve accepted evidence; source changes
retire stale work and exports.

Complete JSON retains the source sequences, annotations, settings, attribution,
all numerical fields and content identities. TSV includes baseline GC counts,
window mean/standard deviation, every window and candidate region, all reference
comparisons, actual feature segments, annotation hints, source attribution and
ranges, exclusions and work counts. Replay recomputes every recorded field,
including through captured research workflows or the native dispatcher:

```bash
phage-explorer workflow replay-experiment --input composition-islands.json \
  --format tsv --output verified-composition-islands.tsv
```

Composition deviation and sequence similarity do not establish horizontal
transfer, a donor, transfer direction, mechanism or age. Window z scores are
descriptive scores, not p-values; candidate edges are window unions, not inferred
biological breakpoints. Limits are 30 references, 5,000,000 total supplied bases,
5,000 windows and 50,000,000 scan/comparison operations. Budget exhaustion fails
explicitly without accepting a partial result.

### Reproducible periodicity analysis

**Periodicity Spectrogram** (`Alt+W`) analyzes the selected catalog or imported
genome in a dedicated worker. Set the binary encoding, window length and step,
lag range, minimum resolved-pair count, candidate threshold and summary limits,
then choose **Analyze genome**. You can cancel a running analysis and retry;
editing the controls leaves the previously accepted result and its settings
intact until the replacement succeeds. Selecting another genome clears the
previous genome's evidence.

The score is the positive part of the mean product of paired binary encodings:
GC versus AT, or purines versus pyrimidines. It is an uncentered composition
score. A constant window can score one at many lags, so a high score does not
establish an exact repeat, structural property or biological mechanism. Pairs
touching an ambiguous base are excluded without deleting genome positions.
Cells with too few resolved pairs remain **unavailable**, distinct from an
available score of zero. Every cell includes its resolved and possible pair
counts; top-lag means use available windows only.

Only complete linear windows are sampled, including for circular genomes.
The panel reports the unsampled tail and any gaps between windows. Displayed
positions are 1-based and inclusive; exported coordinates are explicitly
zero-based and half-open. Candidate windows are merged before applying the
summary limit, and the number of omitted regions is reported.

**Export replayable periodicity JSON** retains the exact DNA sequence, source
metadata, effective settings, complete score matrix, coverage and summaries.
**Export all window scores TSV** includes every window–lag cell, with blank
unavailable scores. The summary limits do not truncate the matrix. Reopen the
JSON in the panel to recompute the embedded source and compare the complete
record. This saved-source view is independent of the current explorer selection.
The same experiment can be verified and exported without a browser:

```bash
bun run workflow replay-experiment --input periodicity-analysis.json \
  --output verified-periodicity.json
bun run workflow replay-experiment --input periodicity-analysis.json \
  --format tsv --output all-window-scores.tsv
```

To create a new experiment directly from a local FASTA or annotated genome,
use the same shared importer and numerical method:

```bash
bun run workflow analyze-experiment --input genome.fa --method periodicity \
  --encoding purine --window 2048 --step 512 --min-period 2 --max-period 80 \
  --min-valid-pairs 128 --candidate-threshold 0.65 --max-top-periods 10 \
  --max-candidates 12 --output periodicity-analysis.json
```

For a multi-genome source, run `workflow inspect-genomes --input genomes.fa`
and select one exact content ID with `--record CONTENT_ID`. Add `--format tsv`
to create the complete score table directly. `--max-candidates 0` suppresses
candidate summaries while preserving all matrix cells. Outputs are created as
new private files; existing inputs and outputs are never overwritten.

Inputs are bounded at 1,000,000 DNA bases, 65,536 bases per window, 1,024
distinct lags, 20,000 windows, 200,000 cells and 250,000,000 pair comparisons.
A conservative serialized-size check also keeps portable results within the
10 MiB record limit. Exceeding a limit returns an actionable error before
matrix allocation; no partial genome or matrix is accepted. JSON contains the
source sequence and is not anonymized. Successful replay establishes numerical
reproducibility, not source authenticity or biological significance.

### Fit nonnegative branch lengths on an inferred phylogeny

The aligned-DNA workbench offers **Branch lengths → Fit nonnegative lengths on
the NJ topology**. This explicit option jointly fits all branch lengths to the
observed taxon-pair distance matrix under nonnegative constraints. It keeps the
inferred topology and records the original signed NJ lengths, original and
fitted residual errors, and a numerical optimality check. Negative NJ limbs can
therefore be replaced by a documented constrained estimate before an explicit
rooting decision and downstream ancestral or dated-tree analysis.

```bash
phage-explorer phylogeny infer --alignment aligned.fa \
  --name "Research cohort" --source "Alignment source and homology evidence" \
  --distance jc69 --branch-lengths nonnegative-least-squares --output fitted.json
phage-explorer phylogeny replay --experiment fitted.json
phage-explorer phylogeny export --experiment fitted.json \
  --format branches-tsv --output original-and-fitted-branches.tsv
```

The same option works with `infer-pangenome`. When bootstrap is selected, every
replicate uses the same estimator; a failed fit or exhausted computation budget
withholds the result. Zero branches remain unresolved, and a numerically zero
branch cannot identify a root placement. The fit conditions on the supplied
alignment, distance model and NJ topology: it does not establish homology, choose
a biological root or quantify uncertainty in that topology.

Original and accepted branch TSV is available in the browser and from rooted,
ancestral, temporal and dated descendants, with their parent identities retained.
Saved fitted experiments reconstruct and verify the complete calculation when
reopened. The default `--branch-lengths nj` preserves signed NJ lengths and
existing experiment identities.

### Fit JC69 likelihood branches before reconstructing ancestors

The **Ancestral reconstruction** workbench now offers **Fit JC69 branch lengths**
for an explicitly supplied homologous alignment and rooted phylogram, including
a freshly verified rooted-NJ parent. This fits branch lengths directly to the
selected alignment columns under a one-rate JC69 likelihood. The topology stays
fixed. The earlier nonnegative least-squares option remains a separate method
that fits pairwise distances.

Review the fit before choosing **Reconstruct ancestors from accepted branch fit**.
The result shows original, initialized and fitted lengths; original and fitted
likelihoods; every retained pattern with its exact column multiplicity; original
site coordinates and exclusions; the convergence trace; and zero, upper-bound
and conditionally flat edges. All selected invariant columns contribute. IUPAC
observations constrain tip states, and gaps follow the explicitly recorded
`missing` or `exclude-column` policy. Fully missing columns retain their original
coordinates without contributing information.

JC69 is reversible, so a degree-two root does not identify two independent
root-adjacent lengths. The fitter optimizes their combined unrooted length and
retains the supplied root fraction. Two originally zero limbs use an explicitly
recorded one-half split. A root at a branching vertex stays at that vertex.
Neither case establishes a biological root. The numerical implementation rejects
root fractions or positive fitted limbs that cannot be represented without
silently collapsing the supplied root placement.

The bounded coordinate solver reports a **local conditional fit**. A converged
result must satisfy both the recorded maximum branch-change tolerance and the
log-likelihood improvement per retained column. Reaching an iteration limit or
floating-point resolution is reported separately. The branch upper bound is a
computational bound, not a measured evolutionary length. If the original tree
assigns zero likelihood to the observations, a recorded positive initialization
is used and kept separate from the original tree.

Use an input created by `ancestral prepare`, or a complete rooted phylogeny record:

```bash
phage-explorer ancestral fit-branches ancestral-input.json \
  --params branch-fit-options.json --output branch-fit.json
phage-explorer ancestral replay branch-fit.json \
  --format tsv --output branch-fit-evidence.tsv
phage-explorer ancestral replay branch-fit.json \
  --format newick --output fitted-tree.nwk
phage-explorer ancestral reconstruct-fitted branch-fit.json \
  --output fitted-ancestors.json
phage-explorer workflow replay-experiment --input fitted-ancestors.json \
  --format fasta --output conditional-ancestors.fa

# Alternatively, retain the complete inferred-tree and explicit-root parents:
phage-explorer ancestral fit-rooted rooted-phylogeny.json \
  --license "License or permission for the retained alignment" \
  --params branch-fit-options.json --output rooted-branch-fit.json
```

`branch-fit-options.json` is a partial JSON object with `startColumn`, `endColumn`,
`gapPolicy`, `maxBranchLength`, `maxIterations`, `tolerance` and `positiveStart`.
Coordinates are **one-based and inclusive**. Defaults select the first up to
4,096 columns, use gaps as missing, cap branches at 10 substitutions/site,
allow 50 sweeps, and use tolerance 10⁻⁸ with a positive start of 0.01.
Choose the original-column window explicitly for your alignment. Rooted-NJ
exclusions remain in the parent record; fitting uses its separately declared
window and gap policy. Maximum supported input is 32 tips and 4,096 selected
columns, with at most 200 sweeps and a conservative 200-million-work budget
checked before allocating pattern caches. Large high-diversity requests can
exceed that work budget before reaching the individual size limits.

The complete JSON is the replayable evidence. TSV includes all edges, convergence
rows, patterns, site coordinates, diagnostics and both original and fitted trees.
A standalone Newick or FASTA export omits the parent chain and is labeled as a
projection. Local save/restore and generic experiment replay retain the complete
parent record; imported claims are freshly recomputed and compared canonically.
Refitting starts from the original source, and draft changes never relabel an
accepted fit or its exports.

Fitted reconstruction uses method `jc69-fitted-ancestral`, preserving the full
`jc69-fixed-topology-branch-fit` parent and any original aligned/rooted parents.
It defaults to the fitting window and gap policy; explicitly changing its
reconstruction window does not refit branches. Both new methods use portable
fixed-operation likelihood arithmetic. Existing ancestral method descriptors and
their original numerical paths remain unchanged.

The fitted state probabilities condition on the accepted tree and lengths.
This capability does not search tree topology, fit a molecular clock, infer a
root, estimate HKY/GTR or site-rate mixtures, provide branch confidence intervals,
or propagate fitting uncertainty into ancestral states. The requirement to include
all selected sites, including invariant sites, follows the likelihood principles
described in the [PHYLIP DNA maximum-likelihood documentation](https://phylipweb.github.io/phylip/doc/dnaml.html).
Independent two-tip solutions and exhaustive internal-state enumeration verify
the fitted likelihood, with genuine JavaScriptCore/V8 record replay checks.

### Exclude alignment regions from phylogeny

Phylogeny inference accepts explicit regions to exclude from every pairwise
distance and bootstrap draw. Enter `0:10,25:30` in **Exclude alignment regions
(optional)**, or the corresponding control in the recorded research workflow.
Ranges are zero-based and half-open: `0:10` removes columns 0 through 9.

For already aligned FASTA, positions name the original supplied alignment. For
a saved pangenome, they name the **full reconstructed parent alignment before
reference-backbone projection**. The record retains both parent and backbone
mappings, including exclusions that affect only reference-gap columns.

From a source checkout:

```bash
bun run phylogeny infer --input aligned.fa --alignment provided \
  --name "Selected alignment regions" --reference "My alignment and mask rationale" \
  --distance p-distance --bootstrap 20 --seed 1 \
  --exclude-regions 0:10,25:30 --output masked-phylogeny.json
bun run phylogeny verify --experiment masked-phylogeny.json
bun run phylogeny export --experiment masked-phylogeny.json \
  --format distances-tsv --output masked-distances.tsv
```

The same flag applies to `infer-pangenome`. Overlapping or adjacent intervals
are merged; at most 256 supplied intervals are accepted. Out-of-range regions
and removal of every usable column fail explicitly. Distance and split TSV
exports retain exact interval and original-column metadata.

Rooted, ancestral and temporal replay retain the parent tree's selection.
Ancestral reconstruction still applies its own window and gap policy to the
original alignment; a tree mask does not silently remove ancestral sites.
Unmasked experiments retain their existing identities. Region selection is a
user-supplied hypothesis; automatic recombination detection, mask selection
and selection-uncertainty estimation are not implemented.

### Bootstrap consecutive alignment blocks

The aligned-DNA workbench and both phylogeny command-line entry points accept an
explicit **Bootstrap block size**. The default, `1`, preserves the original
independent-site bootstrap and existing experiment identities. A larger value
selects a stratified circular block bootstrap and requires 20–200 replicates:

```bash
bun run phylogeny infer --input aligned.fa --alignment provided \
  --name "Contiguous-block sensitivity analysis" \
  --reference "My alignment provenance and block-size rationale" \
  --distance p-distance --bootstrap 100 --bootstrap-block-size 50 --seed 1 \
  --output block-phylogeny.json
bun run phylogeny verify --experiment block-phylogeny.json
bun run phylogeny export --experiment block-phylogeny.json \
  --format splits-tsv --output block-splits.tsv
```

Each maximal run of consecutive retained **original alignment columns** keeps
its observed length. Uniformly chosen blocks wrap within that run, with only its
last draw shortened when necessary. Blocks never bridge a user exclusion, a
missing or ambiguous column, or a reference-gap column removed from a pangenome
backbone. The same flag applies to `infer-pangenome`; its runs retain coordinates
from the full parent alignment before projection.

The experiment and TSV exports include the requested and effective block sizes,
exact run boundaries, shortened draws, and sites whose weights stay fixed because
their entire run fits in one block. A design in which every run is fixed is
rejected. Rooting, ancestral analysis, and temporal replay preserve the complete
parent sampling policy. The browser and terminal research-workflow editors also
author and edit the block size and excluded regions, including TN93 distance
correction. Reopening and saving an imported phylogeny step preserves these
scientific settings. Saving an unchanged legacy step keeps omitted defaults
omitted, preserving its command identity; choosing block size `1` or clearing
the region control explicitly removes that optional policy.

The circular sampling convention follows the idea documented by
[PHYLIP Seqboot](https://phylipweb.github.io/phylip/doc/seqboot.html), with explicit
additional conditioning on each retained run and its length. Circular wrapping
does not establish circular genome topology. Block size remains a user-supplied
scientific assumption: the implementation does not select it automatically,
estimate between-run or block-size uncertainty, or detect/correct recombination.

### Analyze local protein coordinates

The **Host Interactions → Protein alignment and structural evidence** workbench
accepts an ordinary mmCIF file plus one protein FASTA or the selected genomic CDS. Under **Analyze your own
mmCIF protein coordinates**, choose the files, declare the label chain, model,
alternate conformer if needed, and protein position corresponding to polymer
label position 1. Review the mapping, then compute C-alpha distances and contacts.
Use **Add partner chain** to supply up to eight additional protein FASTAs and
explicit chain mappings from the same mmCIF file and model. The result reports
query-to-partner contacts, chain coverage and original residue identities.
C-alpha contact analysis does not compare partner-to-partner pairs or generate
biological assembly copies.

Observed amino acids must match the explicitly mapped protein positions. Missing
coordinates keep their original positions; author residue numbers and insertion
codes remain labels. Every protein position appears in the complete residue
export, so unavailable geometry stays distinguishable from zero neighbors.

Optionally attach an already aligned protein FASTA and select its target record
ID. The complete ungapped target must exactly match the supplied coordinate
protein. The alignment retains its own source attribution and citation. The
result maps observed amino-acid counts, gaps, unknown residues and Shannon entropy
in bits onto the same protein positions, including positions without coordinates.
Fewer than two observed residues yields unavailable entropy; zero entropy means
the observed residues agree. Coverage reports the positions with both entropy
and coordinates. This correspondence does not establish biological homology,
functional sites, mutation effects or a genomic CDS identity.

The same workflow is available from the executable:

```bash
phage-explorer protein-structure prepare local.cif \
  --sequence protein.faa --chain A --protein-start 1 \
  --alignment homologs.aligned.faa --alignment-target target_record \
  --alignment-source "My supplied protein alignment" \
  --source "My supplied structure and sequence" --output local-input.json
phage-explorer protein-structure analyze local-input.json \
  --cutoff 8 --separation 3 --output local-geometry.json
phage-explorer protein-structure replay local-geometry.json \
  --format contacts --output local-contacts.tsv
```

Omit the alignment flags for coordinate-only analysis. Use `--alignment-citation`
to retain an independent alignment reference, or `--alignment-demo` for synthetic
teaching rows. To include other chains, add `--partners partners.json` to
`prepare`; the [coordinate workflow guide](data/protein-references/README.md#compare-explicitly-mapped-partner-chains)
shows its explicit protein/chain mapping format. Partner inputs default to
query-to-partner comparisons; `analyze --scope chain` retains the mappings and
restricts computation to the query chain. The browser offers the same controls.

Prepared input JSON and complete experiments move between browser and native
workflows. Replay recomputes geometry and any attached alignment diversity from
the saved source inputs, mapping and settings; generic `workflow replay-experiment`
also accepts these experiments. Local snapshots and portable collection backups
retain all supplied inputs. Single-chain coordinate-only experiments retain
method version 1; adding query-alignment evidence uses version 2. Explicit
partner-chain inputs use version 3, with optional query-alignment evidence.
The coordinate method does not infer binding affinity, docking energy or host range. See the
[coordinate workflow and supported input profile](data/protein-references/README.md#analyze-your-own-mmcif-coordinates).

#### Link the selected genomic CDS to a local structure

Select an annotated CDS in a catalog or private genome, open the local mmCIF
coordinate workbench, and set **Coordinate protein source** to **Selected genomic
CDS**. Supply the mmCIF file, declare its chain/model/polymer offset, then choose
**Review mapping** and **Analyze**. A separate protein FASTA is unnecessary: the
workbench reconstructs the complete selected protein from its retained original
genomic source. Joined features, reverse strands, circular-origin joins, phase,
`codon_start` and supported genetic codes use the shared CDS implementation.
Partial, ambiguous, unsupported or inconsistent translations are unavailable.

Residue rows include the coding-strand codon and its actual genomic segments in
transcript order, including split codons. **Go to genomic codon** rereads the
active genome and selected annotation, verifies them against the experiment,
switches to DNA view and opens the codon's transcript-first base. A changed
source, repository or selected CDS retires pending navigation. Loading a saved
experiment does not by itself authorize a jump into another current genome.

Prepared input JSON and complete experiment JSON retain the original GenBank,
GFF3 or explicit catalog snapshot together with the exact mmCIF, content identity,
selected CDS and settings. Residue TSV retains genomic provenance and codon
segments. Replay reimports the source, reconstructs the protein, requires complete
protein equality and recomputes both geometry and genomic mappings. Optional
supplied MSA, partner-chain comparisons and heavy-atom surface analysis remain
available. These genomic-linked experiments use method version 5; standalone
versions 1–4 keep their identities and replay behavior. Native analysis and replay
accept the same exported prepared input and experiment JSON.

The combined coordinate input, including the original genomic source, must fit
4 MiB; experiment JSON is limited to 10 MiB. Inputs are never truncated to fit.
Sequence correspondence does not establish homology, function, structural
accuracy, binding affinity or host range.

#### Measure solvent-accessible and buried surface area

Select **Calculate solvent-accessible surface area (SASA)** in the local coordinate
workbench, or add `--surface` to native analysis. This opt-in method uses observed
canonical heavy atoms, Bondi C/N/O/S radii, and deterministic Shrake–Rupley sphere
sampling. The default solvent probe radius is 1.4 Å with 960 points per atom.
The source mmCIF, protein mappings, conformer selection, radius and sampling
resolution are retained in a version-4 experiment, or version 5 when linked to a
genomic CDS; earlier coordinate records
retain their identities when surface analysis is omitted.

```bash
phage-explorer protein-structure analyze local-input.json --surface \
  --probe-radius 1.4 --surface-points 960 --output local-surface.json
phage-explorer protein-structure replay local-surface.json \
  --format surface --output local-surface-residues.tsv
```

With mapped partners included, the result reports query-alone SASA, partner-group
SASA, and the complex SASA. **Total buried SASA** is the sum of the two isolated
component areas minus the complex area. **Interface area** is explicitly half
that total. Partner chains remain together as a group when the query is removed,
so their mutual occlusion is retained. Query-chain-only scope leaves intercomponent
burial unavailable. Contact cutoff and sequence separation do not control SASA.

Per-residue results retain chain and author identities, observed and expected
standard heavy-atom counts, missing atom names, and isolated/complex/buried areas
in Å². The surface TSV includes observed query and partner residues; absent
residues are counted separately, and query residue exports retain unavailable
positions. Alternate side chains require an explicit conformer even if the
C-alpha is shared. Fractional positive occupancies select atoms without averaging
conformers or weighting their geometric area; zero-occupancy atoms and hydrogens
are omitted and counted.

Probe radii range from 0–5 Å and resolution from 60–9,600 points per atom. Surface
analysis is bounded by 32,768 heavy atoms, 16 million atom×sample points, and
separate neighbor/work limits; dense or oversized selections fail explicitly.
At the default resolution, the sample budget permits at most 16,666 heavy atoms.
Missing atoms, ligands, waters and unprovided assembly copies are not reconstructed.
These sampled areas describe the supplied model; they do not establish affinity,
mutation effects, an experimental interaction or biological assembly. The shipped
C-alpha-only reference snapshots cannot provide this heavy-atom calculation.

#### Compare two aligned protein structures

The **Compare two aligned protein structures** panel in the same workbench
accepts two exported coordinate inputs and an attributed protein alignment.
Select the reference and mobile alignment rows explicitly; each complete
ungapped row must exactly match its corresponding supplied protein. The same
row can represent two conformations of one protein. Each structure keeps its
own chain, model, conformer, protein offset, original mmCIF and source citation.

The comparison fits one proper rigid rotation and translation from mobile to
reference with equal weights for observed C-alpha pairs and fixed unit scale.
Leave **Fit alignment columns** blank to use every observed pair, or supply
one-based columns such as `1,2,3,4` to fit a selected domain and measure the rest
under that same transform. Results distinguish fit-anchor RMSD, all-matched
RMSD, and each residue's displacement in Å. A residue outside the fit selection
can therefore reveal a conformational difference that fitting every residue
would partly absorb.

```bash
phage-explorer protein-structure prepare-comparison reference-input.json \
  --mobile mobile-input.json --alignment homologs.aligned.faa \
  --reference-row reference --mobile-row mobile \
  --alignment-source "Supplied homolog alignment and its method" \
  --output comparison-input.json
phage-explorer protein-structure compare comparison-input.json \
  --fit-columns 1,2,3,4 --output comparison.json
phage-explorer protein-structure replay comparison.json \
  --format residues --output displacement.tsv
phage-explorer workflow replay-experiment --input comparison.json \
  --output verified-comparison.json
```

At least three noncollinear anchor pairs and a unique proper rotation are
required. Coplanar anchors are supported. Explicitly requested missing anchors,
collinear coordinates, or a nonunique rotation produce an unavailable fit with
coverage and reasons. Gaps and missing atoms remain visible in the full residue
table and TSV. No scale change, reflection, automatic sequence alignment or
outlier trimming is performed. Geometric agreement does not establish binding,
host range or mutation effects.

Save and reopen a complete comparison in the browser, export it, or replay it
through either native command above. Fresh replay recomputes the transform and
every displacement from the original inputs. Inputs are bounded to 4 MiB per
coordinate file, 2 MiB for the alignment, 8 MiB combined, and 10 MiB per complete
saved experiment. The new method is `supplied-protein-rigid-superposition`,
version 1, using the proper-rotation specialization of
[Horn's unit-quaternion least-squares method](https://people.csail.mit.edu/bkph/papers/Absolute_Orientation.pdf).

### Separate adsorption from background phage loss

Open the **Infection kinetics** simulation and choose **Controlled adsorption fit**
to analyze supplied raw plaque counts of separated free phage. The assay uses a
matched host-free control and at least one exposure at an independently measured,
constant host density. It estimates adsorption `k` in **mL/(cell·min)** and shared
background infectious-phage loss `d` in **min⁻¹**. Each run retains its own fitted
free-phage concentration at its earliest sampled time, so different starting
concentrations do not masquerade as different loss rates.

Every run embeds its exact original CSV/TSV with these columns:

```csv
time_min,plaque_count,dilution_fraction,volume_ml
```

Keep independent plates as separate rows, including zero counts. Dilutions are
fractions, not reciprocal labels, and volumes are in mL. Supply the phage batch,
adsorption host, plaque assay host, shared conditions, separation and host-density
measurement methods, source and license. Declare that the samples describe free
extracellular infectious phage before progeny release, with constant host density
and independent plate counts. The form starts empty; synthetic data require an
explicit **Load synthetic adsorption example** action.

For run `j`, the count model is
`N ~ Poisson(dilution × volume × C_reference,j × exp[-(d + k × B_j) × (t − t_reference,j)])`.
The two rates are nonnegative. Concentrations are profiled analytically; the
remaining convex count likelihood uses scaled, bounded score-root searches.
Host-free controls distinguish background loss from host-dependent loss. The
mass-action relation and control rationale are described in the adsorption
section of [Xu et al.](https://doi.org/10.3389/fmicb.2021.698962); the joint raw-count
background-loss model here is a separate conditional analysis, not a reproduction
of that study. The [profile-likelihood approach](https://doi.org/10.1093/bioinformatics/btp358)
reoptimizes nuisance rates and concentrations at each fixed rate.

Accepted results show both rates, independently profiled run concentrations,
observed and fitted free-phage curves, signed Poisson deviance residuals,
likelihood-support endpoints and scaled information diagnostics. All-zero or
single-time controls remain uninformative; an optimum requiring an infinite rate
does not become a finite estimate. Zero boundaries and unresolved numerical
limits are explicit. **The declared support cutoff does not establish calibrated
confidence coverage.** Fixed-density uncertainty, dilution errors, biological
heterogeneity, overdispersion, progeny release and host-specific non-adsorptive
loss are outside this model. Adsorption alone does not establish productive
infection, receptor affinity or host range.

The same workflow works without a catalog or browser:

```bash
phage-explorer adsorption template --output adsorption-example.json
phage-explorer adsorption inspect adsorption-example.json
phage-explorer adsorption fit adsorption-example.json --output adsorption-fit.json
phage-explorer adsorption replay adsorption-fit.json \
  --format tsv --output adsorption-measurements.tsv
phage-explorer workflow replay-experiment --input adsorption-fit.json \
  --output verified-adsorption-fit.json
```

The synthetic template is an independent arithmetic control: at times 0, 10 and
20 minutes, equal-exposure plate counts are `[256,128,64]`, `[256,64,16]` and
`[256,32,4]` at host densities 0, 10⁸ and 2×10⁸ cells/mL. The exact rate solution
is `d = ln(2)/10` and `k = ln(2)/10⁹`; no biological measurement is implied.
Replace every relevant measurement, identity and provenance field for supplied
data and set `provenance.kind` to `user-supplied`.

Local saving, input/evidence JSON and TSV exports retain all plates, source
metadata, reference times, model assumptions and accepted settings. A bounded
diagnostic selection of up to 65 evaluated profile ordinates per rate is retained
and exported. Draft edits do not relabel previously accepted results. Method
`controlled-adsorption` version 2 uses deterministic numerical arithmetic, and
fresh replay compares the complete canonical evidence across JavaScript engines.
The current convergence rule checks scaled parameter steps and score brackets;
it avoids premature stopping when positive-count samples are close together and
a zero-count tail is far away. Existing version-1 evidence replays with its
original descriptor and arithmetic. The browser labels that legacy method and
offers an explicit refit of its original input to create a separate version-2 result.

Input limits are 1,000,000 UTF-8 bytes, 2–16 runs and 2,048 plates in total; saved
evidence is limited to 10 MiB. Positive host densities are bounded to 10⁻¹²–10¹²
cells/mL, times to 0–10⁶ minutes, and distinct times must differ by at least 10⁻⁹
minute. The solver permits 60,000 likelihood evaluations. Exceeding the work
budget rejects the operation without accepting partial evidence. Browser workers
and native workers support cancellation; native input accepts `-` stdin and
output files are created exclusively.

### Fit measured equilibrium binding curves

The **Host Interactions** workbench now accepts supplied soluble 1:1 equilibrium
titrations. Open **Measured protein–receptor binding**, enter the molecular identities
and exact constructs, fixed total receptor concentration, assay conditions and
source, and paste or import the measurement CSV/TSV. Assay identities are
independent of the selected phage; this method fits measurements rather than
predicting affinity from structures or sequence names.

Measurements use these three columns:

```csv
ligand_total_nM,signal,signal_sd
```

Every row is an independent observation with an explicit positive known signal
standard deviation. Replicate concentrations remain separate measurements.
Both concentrations and Kd use **nM**. The receptor total is fixed within the
curve and must describe active receptor concentration. Record the temperature,
buffer, signal units, source of the standard deviations and the basis for
declaring equilibrium and soluble 1:1 binding.

The forward model uses the exact finite-depletion mass-action quadratic for
complex concentration `C`, then predicts
`signal = background + nonnegative amplitude × C / receptor_total`.
Total ligand is not substituted for free ligand. Background and amplitude are
reoptimized analytically at each Kd. A bounded log-Kd scan refines every sampled
local minimum and each detected likelihood-support crossing. This follows the
depletion model and identifiability cautions in
[Jarmoskaite et al.](https://doi.org/10.7554/eLife.57264).

The accepted result includes the fitted signal and error bars, standardized
residuals, complete Kd profile, all detected support components and their
endpoint statuses, local sensitivity diagnostics, reduced chi-square and
search settings. Flat/decreasing signals, rank deficiency, unresolved search
boundaries and multiple supported ranges withhold an identified Kd while
retaining the best point inside the requested bounds for inspection.

**Likelihood support is conditional numerical support, not automatically a
calibrated confidence interval.** The default delta chi-square cutoff is
3.841458820694124, but it does not establish coverage for an individual assay.
The profile assumes independent Gaussian errors with the supplied known SDs;
concentration errors, correlation and estimated-SD uncertainty are outside the
likelihood. A small Kd relative to receptor total can remain unresolved even
with the exact quadratic model. Inspect boundary status, sensitivity and residuals.

To try the independently constructed synthetic example without a database:

```bash
phage-explorer binding template --output binding-example.json
phage-explorer binding inspect binding-example.json
phage-explorer binding fit binding-example.json --output binding-fit.json
phage-explorer binding replay binding-fit.json \
  --format tsv --output binding-profile.tsv
phage-explorer workflow replay-experiment --input binding-fit.json \
  --output verified-binding-fit.json
```

The template explicitly declares synthetic provenance. It uses prescribed
occupancies and inverse mass action with receptor total 20 nM, Kd 5 nM,
background 3 and amplitude 7. Its declared support cutoff gives approximately
4.13984947–5.99055461 nM for the retained noiseless arithmetic observations and
known SDs. This is a numerical control, not a measured molecular affinity.
For actual observations, replace the template's measurements, identities,
constructs, conditions and source, and set `provenance.kind` to `user-supplied`.
The browser form authors the same complete input contract directly.

**Export binding evidence JSON**, **Export all binding measurements and profile TSV**,
and **Export accepted binding input JSON** retain the complete result and its
original input. The browser can locally save
the accepted experiment and freshly replay it. Draft edits leave accepted
exports attached to their original source. New `equilibrium-binding` records use
method **version 2**, with deterministic bounded logarithm/exponential routines
so JavaScript engines produce the same complete numerical evidence. Every record
embeds exact original input text, including its BOM and whitespace. Replay
recomputes and compares the complete canonical result; it does not accept altered
claims through a numeric tolerance. Existing version-1 evidence retains its
original method and replay behavior, which can depend on the originating engine's
transcendental results. Refitting its retained input creates a separate version-2
result without relabeling the old evidence.

Inputs are bounded to **1,000,000 UTF-8 bytes**, **512 observations** and
**65–1,025 grid points**, with at most **20,000 profile evaluations**. Saved
evidence is limited to 10 MiB. Exceeding an evaluation budget fails without
accepting a partial fit. The finite grid can miss extremely narrow unsampled
features; both bounds and resolution are retained in the result. Native input
may come from a file or `-` stdin; output files are created exclusively.

The observation model requires increasing signal proportional to receptor
occupancy. It does not model multivalent avidity, ligand competition, aggregation,
nonequilibrium kinetics, mutation effects or host range. Experimental model
declarations and source attribution remain supplied evidence, not independent
validation by the application.

### Parsimonious host-model flux

The sourced host-model workbench accepts an explicitly attributed COBRA JSON
model and medium. Enable **Compute minimum-total-flux solutions (pFBA)** to
minimize the equally weighted sum of absolute reaction fluxes while retaining
the primary objective within the reported numerical tolerance.

The original FBA solution, ordinary flux-variability ranges and the pFBA solution
are retained separately. The pFBA report includes its own solver status, signed
fluxes, total absolute flux, achieved primary objective, objective floor,
feasibility tolerance and residual certificates. The **allowed objective loss**
setting applies to FVA; it does not relax the pFBA primary optimum.

For the native command, save `{"parsimonious":true}` as `parameters.json`, then:

```bash
phage-explorer host-metabolism analyze host-model.json \
  --params parameters.json --require-optimal --output new-result.json
```

The complete JSON export retains the supplied model, medium and settings for
fresh replay. `--require-optimal` also reports a failed requested pFBA solve;
the complete failure record is still written. Omitted or false pFBA preserves
existing version-1 records; enabled pFBA uses version 2.

This is a model-dependent L1 selection, not measured enzyme allocation.
Equivalent minimum-flux solutions and forced cycles can remain; pFBA does not
establish loopless or thermodynamic feasibility. Reaction representation and
scaling affect the selected sum.

### Screen pairwise model-gene interactions

The sourced host-model workbench can calculate the baseline, every selected
single-gene deletion, and every distinct selected gene pair in one experiment.
In **Model-gene knockout experiments**, choose **Screen all selected gene pairs**,
select exact model gene IDs, and supply the deletion assumption and relative
objective-loss threshold. Optional flux ranges use the same model and medium.

For baseline objective `z0` and optimal deletion objectives `zA`, `zB`, and
`zAB`, the reported nonscaled interaction is:

```text
wA = zA / z0; wB = zB / z0; wAB = zAB / z0
expected pair ratio = wA × wB
interaction = wAB − wA × wB
```

The calculation uses the multiplicative comparison described by
[Segrè et al.](https://doi.org/10.1038/ng1489). It reports a conditional model
objective contrast. It does not apply that paper's scaled classification or
infer measured fitness, statistical significance or biological synthetic lethality.
The exact host model, medium, complete Boolean GPRs and selected genes remain
part of the exported evidence.

The pair table can be ordered by interaction, objective ratio or gene IDs.
Inspect a pair to see both component singles, disabled reactions, original and
overridden bounds, fluxes, requested FVA ranges and solver certificates. All
component singles remain accessible. Changes to draft settings leave accepted
results and exports tied to the experiment that actually ran.

For the published E. coli core reference, save these settings as
`gene-pair-settings.json`:

```json
{
  "genes": ["b2465", "b2935"],
  "reference": "Explicit deletion of two model genes under the supplied medium",
  "lossThreshold": 0.01,
  "variability": [],
  "objectiveLoss": 0
}
```

```bash
phage-explorer host-metabolism reference e-coli-core --output e-coli-core.json
phage-explorer host-metabolism interactions e-coli-core.json \
  --params gene-pair-settings.json --require-optimal --output gene-pairs.json
phage-explorer host-metabolism replay gene-pairs.json \
  --require-optimal --output verified-gene-pairs.json
phage-explorer workflow replay-experiment --input gene-pairs.json \
  --format tsv --output gene-pairs.tsv
```

The reference command explicitly downloads the checksum-pinned model; subsequent
analysis and replay use its captured source offline. The optional verification
script checks all five single and ten pair outcomes from the
[official COBRApy textbook example](https://cobrapy.readthedocs.io/en/latest/deletions.html).
That control includes `b2465` and `b2935`: both single objectives are approximately
0.8739, while their pair has an optimal objective approximately zero.

Select **2–22 genes**, with a complete uncached budget of at most **256 LP solves**.
For `n` genes and `r` requested FVA reactions, the bound is
`(1 + n + n(n−1)/2) × (1 + 2r)`. Identical inactive-reaction sets reuse a stored
scenario; caching never permits a larger otherwise unsupported request. No pairs
or requested flux ranges are silently dropped. Retained scenario evidence is
also bounded to 4 MiB.

A conditional objective-loss pair requires both single ratios to exceed the
explicit threshold plus reported numerical tolerance and the pair ratio to be
at or below that cutoff. The tolerance accounts for solver roundoff, including
a zero threshold; it is not a confidence interval. Raw signed objectives and
contrasts remain available. Nonoptimal solves, insufficient baseline objective,
materially negative objectives and missing gene associations have explicit
unavailable classifications. Infeasibility is never converted to zero growth.
Deleting a reaction with forced flux can raise the objective, so ratios are not
clipped to one. FVA ranges describe alternative constrained optima.

**Export accepted host experiment**, **Export accepted gene pair TSV**, and the
host-model saved library retain the complete experiment. Fresh replay recomputes
every unique scenario and compares the entire canonical record. The new method
is `host-gene-interactions` version 1; existing single/joint deletion records keep
their original method and replay identity.

### Map GenBank enzyme annotations into conditional host scenarios

The sourced host-model workbench can connect imported GenBank CDS annotations to
the model's reaction annotations. Load a COBRA host model, then use **Map supplied
CDS annotations to host reactions** to import original GenBank DNA records and
their source reference and license. The candidate table retains every qualifier,
including repeated values, and shows the exact genome and model identities.

Matching uses complete [INSDC `/EC_number` identifiers](https://www.insdc.org/submitting-standards/feature-table/)
and the COBRA reaction `annotation["ec-code"]` namespace. A selectable candidate
requires a complete reconstructable CDS, one explicit locus tag, one complete EC
activity and one matching reaction. Partial or unsupported CDS, incomplete EC
values, multiple activities/reactions and conflicting duplicate annotations stay
unresolved. Gene features and duplicate CDS locations cannot multiply a capacity
effect. An absent match describes limited annotation coverage, not absent activity.

Choose a supported candidate, enter absolute signed bounds and explain the
capacity hypothesis. **Run annotation-backed host scenario** recomputes the
mapping before comparing baseline and simultaneous bounds, with optional FVA and
pFBA. Identifier agreement nominates a reaction; it does not establish enzyme
activity, substrate specificity, host compatibility or a capacity magnitude.
The resulting flux change remains a conditional model result.

The same workflow is available without a catalog or terminal UI. Save annotation
source metadata such as `{"reference":"Private lab annotations, version 1","license":"Private research use"}`
as `annotation-source.json`, then inspect candidates:

```bash
phage-explorer host-metabolism map-annotations host-model.json \
  --genbank phage.gb --annotation-source annotation-source.json \
  --output candidate-mappings.json
```

Copy an exact returned `mappingId` and its unique `reactionId` into a new parameter
file. For example, `{"choices":[{"mappingId":"<exact returned mappingId>","reactionId":"<returned reactionId>","lowerBound":0,"upperBound":5,"assumption":"Explicit hypothetical capacity; no kinetic measurement"}],"variability":[],"objectiveLoss":0}`.
The numbers here are illustrative; supply bounds appropriate to the model's units
and your stated hypothesis. Then compute and verify:

```bash
phage-explorer host-metabolism annotation-scenario host-model.json \
  --genbank phage.gb --annotation-source annotation-source.json \
  --params hypotheses.json --require-optimal --output annotation-result.json
phage-explorer host-metabolism replay annotation-result.json \
  --require-optimal --output verified-annotation-result.json
```

The `host-annotation-flux` export contains the original GenBank text, all source
qualifiers, source/license, exact host model and medium, candidate report, selected
hypotheses and solver results. Browser and terminal replay re-import, remap and
solve before accepting the saved identity. Changed model/medium or genome
annotations invalidate previously selected mapping IDs. Inputs stay local;
limits are 24 records, 1 million bases, 2,000 CDS and 2 MiB of GenBank text.

### Open pangenome loci in original genomes

In **Sequence Pangenome & Variants**, choose genomes already imported into the
explorer, build the graph, and select a variant card to highlight its supporting
sequence node. **Open reference locus in explorer** opens that variant's reference
position. **Open original span [start, end) in explorer** opens a selected node on
its highlighted input path.

Navigation opens the exact original genome in DNA view and retains ordinary Back
history. Original spans use zero-based, half-open coordinates. Strand and circular
origin mappings remain explicit; wrapped nodes offer separate span buttons. An
insertion at the reference's end opens the final real base. Variant highlighting
follows the surviving allele's alignment columns, including alleles whose reported
reference boundary moved during prefix or suffix trimming.

Saved analyses require their exact original local inputs. Reimport the original
file or local genome bundle when a source is missing; a matching accession alone
does not replace it. Missing or changed inputs preserve the current explorer view.
**Cancel locus navigation**, or closing the panel during source verification,
cancels the handoff. Reopening retains the accepted graph and allows another
navigation attempt.

### Detect exact inversion-compatible blocks

**Sequence Pangenome & Variants** can scan a graph built with **Use provided
alignment** for query blocks that equal the reverse complement of the corresponding
reference block. In **Exact inversion-compatible blocks**, choose a minimum block
length, an exact flank length on each side, and a minimum number of changed bases.
The defaults are 20, 10 and 2 bases, respectively. The scan requires resolved A/C/G/T
bases throughout each block and its unchanged flanks; gaps and ambiguity break
support. It reports the largest supported differing core at each alignment center,
including a supported inner core when a larger tract lacks flanking evidence.
Shorter alternatives at the same center are not enumerated.

Results include the query identifier, alignment interval, original ungapped
reference and query intervals, block length, changed bases, and the extent of
equivalent unchanged-end extensions. All intervals are zero-based and half-open.
The table shows up to 100 blocks per page; TSV export includes every accepted
block. Edited settings remain drafts until submitted, so displayed results and
exports keep their original settings.

The same analysis runs without a database from the terminal:

```bash
phage-explorer pangenome build --input supplied-alignment.fasta \
  --reference reference-id --alignment provided --output aligned-experiment.json
phage-explorer pangenome inversions --experiment aligned-experiment.json \
  --minimum-length 20 --flank-length 10 --minimum-changed-bases 2 \
  --output inversions.json
phage-explorer pangenome verify --experiment inversions.json \
  --output verified-inversions.json
phage-explorer pangenome export --experiment inversions.json \
  --format inversions-tsv --output inversions.tsv
```

The inversion JSON retains the complete original parent experiment, including its
text formatting, plus the exact search settings. Browser import, terminal verify,
and generic captured-experiment replay recompute both parent and child before
accepting the result. Browser **Save snapshot locally** retains the inversion
experiment together with its embedded parent. Rebuilding the graph clears the
previous inversion result; a failed or cancelled scan preserves the last accepted
experiment. Existing terminal output files are never overwritten.

These are alignment-conditional sequence signatures. Supplied correspondence and
matching flanks do not establish biological homology, a rearrangement mechanism,
direction, date, unique breakpoints, or statistical significance. Flanks need not
be unique; repeats or separate substitutions can produce the same signature.
Computed collinear alignments are refused as inputs to this scan. Approximate
inversions, gaps within a block and circular boundary crossings are outside its
scope, and zero candidates do not exclude inversions. Input limits remain 24
sequences and 250,000 alignment columns; flank length is limited to 256 bases and
portable experiments to 10 MiB. More than 5,000 supported candidates fails the
whole scan with guidance to restrict the input or raise thresholds.

### Run command plans in the browser

The browser can create, edit and compute portable command plans. A
`phage-explorer-command-plan` contains exact private inputs and requested actions,
without recorded output expectations. Plans remain compatible with the terminal
workflow editor and native workflow commands.

1. Open **Local genomes: import or export** and find **Saved research workflows**
   → **Edit and run a command plan**. Choose **New plan from local genomes**,
   import a plan with **Review command plan JSON**, or choose **Make editable copy
   of loaded workflow**. Forking retains the recording's inputs and parameters
   while omitting its expected outputs. The original recording stays available
   for replay with its original expectations. If the captured genomes are not
   already loaded, choose **Prepare plan genomes for import**, then **Add workflow
   genomes** below. This restores the plan's own inputs for form editing through
   the existing accession-collision controls.
2. Use the scientific forms below the plan and choose **Add … to plan** to
   append a saved view or an analysis with explicit settings. These controls
   cover exact repeats, CDS analysis, dot plots, genome comparison, annotation
   synteny, restriction digests, mosaic similarity, spacer comparison, RNA pairing,
   non-B DNA, GC skew, reference-backed CDS analysis, pangenomes and linked
   phylogeny. Reference files stay embedded in their requested parameters.
   Adding a step validates the draft without running a command.
3. Rename the plan, edit, duplicate, remove or reorder its steps as needed. The
   JSON step editor remains available for exact parameter edits. Every accepted
   change validates the complete plan against the command adapters and its
   current captured genome bundle. Every selected source must belong to that
   bundle, including comparison genomes and nested annotation/phylogeny inputs.
   Apply or discard an unfinished edit before continuing. Replacing an existing
   draft requires reviewing the proposed replacement in the panel.
4. Choose **Export editable command plan** to keep the unexecuted draft, or
   **Compute command plan** to run it. The run uses the plan's embedded inputs and
   the same numerical producers as native recording. Saved views are recorded
   without moving the explorer.
5. Use **Export computed workflow** for the replayable command tape and
   **Export all computed results** for every numerical record, including results
   preceding a final navigation command. These are newly computed baselines;
   they have not yet passed replay verification.
6. Choose **Load computed workflow for replay**, add any captured genomes needed
   by genome-bound steps, and choose **Replay and verify loaded complete results**.
   Experiment-only plans with `context.bundle: null` can run and replay directly.
   This recomputes the recorded outputs through the existing browser workflow.

To extend a saved plan with another sample or reference, import the additional
genomes into the explorer and choose **Add imported genomes to editable plan**.
The terminal draft editor offers the same action with **L**; use **A** to choose
whether distinct genomes may retain matching accessions, then Enter to add them.
Exact duplicates are skipped. Matching accessions with different content require
an explicit choice, and existing genomes are never replaced. The complete merged
original sources are reparsed and bounded before the revised plan is accepted.
Use **Reuse these commands with different genomes** to apply the recipe to the
new sample. Enter a different plan name, choose explicit source replacements,
and select **Review new source bindings**. Review every affected step, then use
**Use recipe with new genomes** to accept an unexecuted draft. Source mappings
apply simultaneously, including ordered comparisons, pangenome references and
nested phylogenies. Selected CDS IDs, RNA intervals and nondefault saved-view
coordinates require explicit editing before their sources can be replaced.
Adding inputs or accepting a source mapping preserves earlier recordings and
their completed results. Compute the new draft to produce a fresh baseline.

The same operation is available without the browser:

```bash
phage-explorer workflow rebind-plan --input captured-plan.json \
  --name "New cohort analysis" --bindings source-map.json --output new-plan.json
```

Each mapping in `source-map.json` contains `fromContentId` and `toContentId` as
complete content IDs already captured in the plan. Mappings must preserve distinct
recipe sources, and outputs must be new files. See
[terminal recipe reuse](docs/TERMINAL_RESEARCH_REPLAY.md#reuse-an-analysis-recipe-with-new-samples)
for the mapping format and constraints.

Plans are limited to 10 MiB and 128 commands; complete-result archives are limited
to 32 MiB. Empty command lists can be saved as drafts and need a command before
computation. **Cancel current work** stops validation or computation. A rejected
edit, cancellation or failed run preserves the accepted draft and preceding
completed output. After an accepted edit, earlier outputs remain labeled with
the plan that produced them until the edited plan completes. Downloads include
the embedded private genome and reference inputs; this workflow does not upload
them or automatically save them to browser storage.

### Compose captured experiments into a research workflow

Saved analysis records can be composed into a command plan or recording without
selecting or importing a genome. Each step carries the full original
`phage-explorer-analysis` JSON and recomputes its supported method. For example,
combine a protein-guided codon comparison with annotated-CDS codon bias, retaining
each experiment's own sequences, annotations, parameters and evidence.

Captured steps also support selected-region genome comparisons, conditional
coalescent skylines, and mechanistic growth fits and likelihood profiles. Region
replay reparses both full original sources and preserves interval strands and
source-coordinate maps. Skyline replay recomputes its complete dating parent;
growth-profile replay recomputes both the baseline fit and the requested profile,
retaining censoring, declared initial infected cohorts and unavailable uncertainty.
Region and skyline records offer TSV through `workflow replay-experiment`;
mechanistic growth fits and profiles retain complete JSON. These methods can share
one browser/native tape and complete results archive without a selected genome.

### Measure diversity in an aligned haploid cohort

In the dated-tree workspace, open **Measure diversity in an aligned cohort**.
Supply an aligned DNA FASTA, its source and alignment-method attribution, and
an explicit description of the sampled haploid genomes. Each row represents
one sampled genome; identical haplotypes remain separate observations. This
analysis accepts 2–64 samples and does not require a dated tree. The browser can
also open prepared input JSON or freshly replay a complete saved experiment.

Whole-interval and original-coordinate window results include:

- Mean pairwise nucleotide differences and per-retained-site diversity, π.
- Segregating-site count, Watterson's θ = S/a₁, and θ per retained site.
- A folded biallelic site-frequency spectrum, with minor-allele copy-count bins
  that include singletons and retain the actual number of sampled genomes.
- Conditional Tajima's D, its sample-size coefficients and an explicit status
  whenever D is unavailable.

A gap or ambiguous base in any sample removes that entire column from every
statistic, keeping a constant sample size across retained sites. Complete
invariant sites remain in the per-site denominators. The default policy keeps
complete multiallelic sites in descriptive π, S and θ, omits them from the
biallelic folded spectrum, and withholds D for affected intervals. The explicit
**exclude** policy removes those columns from every statistic and reports the
resulting ascertainment limitation. The full original-column mask is retained.

```bash
phage-explorer alignment-diversity prepare sampled.aligned.fasta \
  --name "Sampled phage cohort" --source-kind local \
  --source-reference "Sampling study and original sequences" --source-version 1 \
  --alignment-method "Declared aligner and version" \
  --alignment-reference "Alignment procedure and parameters" \
  --homologous --haploid --sampling "One haploid genome per sampled isolate" \
  --output cohort-input.json
phage-explorer alignment-diversity analyze cohort-input.json \
  --window-columns 1000 --step-columns 500 --output diversity.json
phage-explorer alignment-diversity replay diversity.json \
  --format tsv --output diversity-windows.tsv
phage-explorer alignment-diversity replay diversity.json \
  --format sfs --output folded-spectrum.tsv
phage-explorer alignment-diversity replay diversity.json \
  --format sites --output original-columns.tsv
phage-explorer workflow replay-experiment --input diversity.json \
  --output verified-diversity.json
```

Native `--start` and `--end` select a zero-based, half-open original alignment
interval. Browser labels and TSV endpoints are one-based and inclusive. Windows
start at regular steps and stop when the first window reaches the selected end;
that final window is truncated if necessary. Whole-interval estimates pool site
counts; they do not average overlapping window estimates. Use
`--multiallelic exclude` only when that explicit site policy is appropriate.
`--format alignment-fasta` recovers the original supplied FASTA text.

Save accepted experiments locally, export complete JSON and tables, or reopen
them in either interface. Every replay recomputes the statistics from the
retained original alignment, source declaration and selected settings. Limits
are 2 MiB for input including attribution, 500,000 alignment columns, 1,024
windows, and 10 MiB per saved record. Native text exports allow up to 32 MiB so
the complete original-column table remains available for long alignments;
selections exceeding the work budget fail explicitly.

Tajima's D requires at least four sampled genomes, retained sites, segregating
sites and an eligible site policy. An invariant interval has zero descriptive
diversity but unavailable D. D uses the conditional variance of the neutral
constant-size, randomly sampled single-population, infinite-sites model without
recombination. Those assumptions are not established by the supplied alignment.
The implementation assigns no p-value, selection category or demographic
history. Population structure, recombination and site ascertainment remain
relevant to interpretation. See
[Tajima's original method](https://pmc.ncbi.nlm.nih.gov/articles/PMC1203831/).

### Compare differentiation between two sampled populations

In the dated-tree workspace, open **Compare diversity between two sampled
populations**. Supply an attributed aligned DNA FASTA, describe the haploid
sampling scheme, and assign every exact sample ID to one of two named
populations. Each population needs at least two samples. Identical haplotypes
remain separate sampled genomes. This workflow does not require a tree or dates.

The whole interval and every requested original-coordinate window report both
within-population nucleotide diversities, between-population **Dxy**, and
**Hudson F_ST**. Within-population mean differences use unordered distinct
sample pairs; between-population differences use all cross-population pairs.
Each population contributes equally to the within-population mean, even when
sample sizes differ. The finite-sample estimator follows
[Bhatia et al., equations 9–10](https://doi.org/10.1101/gr.154831.113).

F_ST pools the between-minus-mean-within numerator and between-population
denominator across sites before division. It does **not** average site or
window ratios. For example, a shared A/C polymorphism in two two-genome groups
has a finite-sample estimate of −1, while a fixed A-versus-C difference has an
estimate of 1. Together their pooled estimate is 1/3, rather than the average
of their separate ratios. Negative estimates remain negative. An invariant
interval has zero descriptive diversity and unavailable F_ST because its
between-population denominator is zero.

All reported statistics share the same retained columns: any gap or ambiguous
call in either population excludes the whole column, as does a complete column
with more than two observed alleles. Complete invariant columns remain in the
per-site denominators. The results retain exact pair counts, numerator and
denominator components, original-coordinate masks and every requested window.

Prepare a dataset using IDs that occur in the supplied FASTA:

```bash
phage-explorer population-differentiation prepare sampled.aligned.fasta \
  --name "Two sampled populations" --source-kind local \
  --source-reference "Sampling study and original sequences" --source-version 1 \
  --alignment-method "Declared aligner and version" \
  --alignment-reference "Alignment procedure and parameters" \
  --homologous --haploid --sampling "One haploid genome per sampled isolate" \
  --population-a A --population-a-description "First sampling population" \
  --samples-a a1,a2 \
  --population-b B --population-b-description "Second sampling population" \
  --samples-b b1,b2 --output population-input.json
phage-explorer population-differentiation analyze population-input.json \
  --window-columns 1000 --step-columns 500 --output differentiation.json
phage-explorer population-differentiation replay differentiation.json \
  --format tsv --output differentiation-windows.tsv
phage-explorer population-differentiation replay differentiation.json \
  --format sites --output differentiation-sites.tsv
phage-explorer population-differentiation replay differentiation.json \
  --format assignments --output population-assignments.tsv
phage-explorer workflow replay-experiment --input differentiation.json \
  --output verified-differentiation.json
```

The browser plots either F_ST or Dxy, retaining negative values and breaking the
line for unavailable intervals. The complete window table, assignments and
scientific limitations remain inspectable. Import prepared input JSON or
freshly replay saved evidence; accepted experiments support local saving and
JSON, statistics, site, assignment and original-FASTA exports. Draft assignment
or setting changes cancel pending work and cannot relabel an accepted result.

Native interval endpoints are zero-based and half-open; browser labels and TSV
endpoints are one-based and inclusive. Windows stop when the first reaches the
selected end, with a truncated final window if needed. Input is limited to
**64 total samples, 500,000 columns and 2 MiB including metadata**, with at most
**1,024 windows** and an explicit computation budget. Saved records allow
10 MiB; complete native text exports allow 128 MiB and never truncate rows.
`--format alignment-fasta` restores the exact original FASTA text.

The new method is `aligned-dna-population-differentiation` version 1. Replay
recomputes from the embedded alignment and exact population assignments before
accepting the complete record. Sampling, group membership and homology are
supplied declarations. Missingness, ascertainment and alignment quality affect
interpretation. Linked sites and overlapping windows are not independent
replicates; this method does not estimate confidence intervals, p-values,
migration rates, ancestry, divergence dates or selection. Complete site-level
components are available for a separately justified uncertainty analysis.

### Compute a conditional coalescent skyline in the browser

In **Dated Phylogeny** (`Ctrl+Shift+Y`), fit a strict clock in the local research
workbench, then use **Conditional coalescent skyline from the accepted dated
tree**. The parent must be a certified, converged fit with a fully bifurcating
tree of 2–128 tips. Choose the number of coalescent events per group, accept the
displayed model assumptions, and choose **Compute conditional skyline**. The
optional likelihood-support cutoff defaults to 2 in the browser and accepts
values from 0.01 to 100. This
replays the complete dated-tree experiment before computing the skyline; when
present, its alignment, rooting and temporal-diagnostic parents are also verified.

The graph and table report **Ne × generation time in years**, conditional on the
fixed genealogy and a haploid Kingman model. They do not infer generation time,
population counts, case counts or confidence intervals. Equal-date coalescences
stay together; sampling events change lineage exposure without becoming
coalescences. Groups with zero exposure remain unavailable in the table, graph
and TSV. Review the assumptions about neutral, unstructured, nonrecombining
ancestry and the warnings beside each result.

With likelihood support enabled, the shaded regions and table show the lower
and upper population-scale values whose likelihood is at least `exp(-D/2)` of
the group's maximum, where `D` is the selected deviance cutoff. These are
individual-group support sets conditional on the accepted dated tree and event
grouping. They are not calibrated confidence or Bayesian credible intervals,
simultaneous bands, or propagation of uncertainty in sequences, topology, rooting
and collection dates. Unsupported numerical endpoints remain explicitly
unavailable. JSON and TSV retain the cutoff, likelihood floor, event counts,
lineage-pair exposure, bounds, availability and complete parent identities.

The native command accepts the same explicit setting:

```bash
phage-explorer phylogeny skyline --experiment fitted-dating.json \
  --events-per-group 2 --support-deviance 2 --output skyline.json
```

Requests with a cutoff produce method version 2.0.0. Omitting it preserves the
original version 1.0.0 point-only experiment and its replay identity.

Use **Export complete skyline experiment JSON** for full parent-preserving
replay, **Export skyline groups TSV** for the numerical table, or the skyline
section of **Saved research** for an explicit browser-local snapshot. Import the
JSON through the dated workbench to recompute and verify it. Draft settings do
not alter the accepted result or its exports. Replacing its dated-tree parent
clears the previous skyline; cancellation and rejected work preserve the last
accepted experiment.

### Record and replay captured experiments

In **Saved research workflows**, use **Open standalone experiment JSON** to open
a producer's exported result. For a recording, choose **Start workflow recording**,
then **Run and record captured experiment**. Open and record further experiments
as needed, then choose **Stop workflow recording** and **Export research workflow**.
Each recorded action verifies the saved numerical evidence before it is accepted.

For an editable plan, choose **New experiment-only plan** when no local genomes
are loaded, or **New plan from local genomes** for a plan with captured genomes.
Open an experiment and choose **Add captured experiment to plan**, repeating for
each desired method. Adding a step validates the captured record without running
the analysis. **Compute command plan** performs the explicit run; **Export
computed workflow**, **Export all computed results** and **Load computed workflow
for replay** retain the accepted tape and complete results.

To author the same plan from files, first export full analysis records as
`codon-comparison.json` and `cds-bias.json`. The projected-codon dataset alone is
not an analysis record. Save this as `compose-coding-plan.ts`:

```ts
import { readFileSync, writeFileSync } from 'node:fs';

const plan = {
  format: 'phage-explorer-command-plan',
  version: 1,
  name: 'Captured coding evidence',
  context: { bundle: null },
  commands: ['codon-comparison.json', 'cds-bias.json'].map(path => ({
    actionId: 'research.replayExperiment',
    parameters: { recordJson: readFileSync(path, 'utf8') },
  })),
};
writeFileSync('coding-plan.json', JSON.stringify(plan, null, 2), {
  flag: 'wx',
  mode: 0o600,
});
```

```bash
bun compose-coding-plan.ts
bun run workflow record --input coding-plan.json --output coding-workflow.json
bun run workflow replay --input coding-workflow.json --repetitions 2 --results --output verified-coding-results.json
bun run workflow replay-results --input verified-coding-results.json
```

`recordJson` is the original complete JSON **string**, including its whitespace
and any byte-order mark. It is not a filename, URL or parsed object. File reads
occur only in the authoring example above. An experiment-only plan uses
`context: { bundle: null }`; mixed plans still capture the exact genome bundle
required by their genome-bound steps.

Each step must reproduce the complete original canonical record. Changed outputs
and unsupported methods fail verification; the workflow does not silently replace
saved evidence with a new baseline. Cancellation and rejected edits preserve
accepted plans and results. Numerical agreement verifies reproducibility, not
source authenticity, homology or biological validity.

Individual experiments are limited to **10 MiB**; plans and recordings have an
aggregate **10 MiB / 128-command** limit, including embedded record text.
Complete-result archives are limited to **32 MiB**. Exports contain the private
source data captured by their experiments and remain local.

### Preserve and reopen a complete genomic signature PCA

**Genomic Signature PCA** (**Alt+P**) now captures the original genome sequences,
normalized k-mer vectors, fitted axes, explained variance, projections and complete
neighbor rankings in one portable experiment. Export the complete JSON, full
neighbor or feature TSV, or original DNA FASTA. **Saved genomic signature PCA
experiments on this device** preserves immutable local snapshots and includes
them in collection backups.

**Reopen complete PCA experiment JSON** recomputes the vectors, fit and distances
before restoring the plot, loadings and source labels. It works without the
original repository or imported-genome session. Failed or cancelled reopening
preserves the accepted experiment, and the current explorer selection does not
relabel restored sources. The same record can be verified with
`phage-explorer workflow replay-experiment --input genomic-signature-pca.json`.

The method accepts 3–256 source records, k from 1–6, 4 MiB of inputs and a 10 MiB
complete record, subject to numerical work limits. Genomes without counted k-mers
remain visible in exports and are excluded from fitting. Neighbors are ranked in
the full frequency space; projected proximity does not establish biological
similarity. See [the complete PCA workflow](docs/GENOMIC_SIGNATURE_PCA_WORKFLOW.md)
for controls, exports and the deterministic numerical contract.

### Save and reopen an editable command plan

In **Edit and run a command plan**, apply or discard any pending edits. Open
**Saved editable command plans on this device** and choose **Save snapshot
locally**. The snapshot contains the accepted plan, captured inputs and requested
steps. Opening it reviews the plan without executing a command. If a different
draft is already open, choose **Replace editable plan** or **Keep current plan**.

A terminal user can package a draft for this same panel:

```bash
phage-explorer collection pack draft.json --kind command-plan --name "Field study" --output transfer.json
```

### Transfer a saved research collection between browser and terminal

Export a research collection from **Saved research on this device** in a browser
research panel. List its snapshots to find the identifier of the record you want.
Extraction writes that record's original UTF-8 JSON to a new file.

```bash
phage-explorer collection list browser-backup.json
phage-explorer collection extract browser-backup.json --id SNAPSHOT_ID --output original.json
```

To bring native exports into the browser, package a snapshot with its panel kind.
Use `collection kinds` to see the supported kinds. Use `--base` to carry the
snapshots in an existing collection into a new collection along with another export.

```bash
phage-explorer collection pack experiment.json --kind experiment --name "Run 1" --output first.json
phage-explorer collection pack views.json --kind views --name "Named views" --base first.json --output transfer.json
```

In the browser's saved-research panel, preview and import the collection, then
open the snapshot from its panel. List and extract validate the entire collection,
including each snapshot's byte count, panel kind, content checksum and the
collection manifest. Numerical verification is a separate action when opening a
supported experiment. All commands operate on local files. Output paths must be
new. The browser and terminal share the 64-snapshot / 64 MiB collection limits.

### Open standalone experiments in the browser

In **Local genomes: import or export** → **Saved research workflows**, use
**Open a standalone experiment** to load a `phage-explorer-analysis` JSON file
exported by a browser research panel or native command. The file contains its
captured inputs, method, parameters and result fields; it does not require a
catalog lookup, genome admission or a command tape.

Opening checks content integrity and exposes the original record for inspection.
Choose a result field, captured input, method parameters or reference description
in **Inspect experiment content**. **Experiment inputs and evidence** shows the
source declarations, coverage, units, assumptions and limitations. The preview
is bounded to 20,000 characters; the original JSON export retains the full file.

Choose **Verify standalone experiment** to recompute the saved method from its
exact captured inputs in a cancellable worker. A successful replay must match the
complete saved record before verified JSON or supported TSV/FASTA exports become
available. Genome comparisons, alignment pangenomes (including annotated graphs),
aligned-DNA phylogenies (including pangenome-backed and masked versions), explicit
outgroup rooting, temporal diagnostics, strict-clock dating, ancestral reconstruction
and Non-B DNA motifs use the same shared replay engine as the terminal, alongside
the existing supported assays, sequence analyses and reference comparisons.
Linked downstream records recompute their captured parent experiments; a dating
record retains its clock result and complete lineage instead of exporting its
temporal parent. Unavailable diagnostics and boundary fits remain unavailable.

| Experiment | Generic verified exports |
|---|---|
| Complete genome comparison | JSON |
| Alignment pangenome | JSON |
| Supplied-alignment inversion signatures | JSON and complete block-coordinate TSV |
| Aligned-DNA neighbor-joining or explicitly rooted phylogeny | JSON |
| Temporal diagnostics and strict-clock dating, direct or linked | JSON |
| Ancestral reconstruction, JC69/reversible or linked | JSON |
| Fixed-topology JC69 branch fitting | JSON and complete numerical TSV |
| Ancestral reconstruction from a verified branch fit | JSON and conditional ancestral FASTA |
| Non-B DNA motifs | JSON and candidate-coordinate TSV |
| Attachment integration or prophage excision | JSON and reconstructed-product FASTA |
| Annotated CDS export and aligned coding consequences | JSON and complete CDS/consequence TSV |
| Annotated CDS codon bias | JSON and complete codon/coverage TSV |
| Sourced host flux, gene knockouts and annotation-linked flux scenarios | JSON |
| Environmental observations and deposited host interactions | JSON and evidence TSV |
| Controlled adsorption and measured equilibrium binding | JSON and complete measured-data/profile TSV |
| Seeded resistance/cocktail simulations | JSON and trajectory TSV |

Other methods expose only their implemented projections. An unsupported method
can still be inspected and exported as its original JSON, but cannot be labeled
numerically verified. Verification checks reproducibility; it does not authenticate
source declarations or establish biological validity.

**Export original experiment JSON** preserves the original UTF-8 text, including
whitespace and a byte-order mark when present. A failed or cancelled operation
preserves the preceding accepted experiment and verified output. Standalone work
retains the explorer selection, workflow recordings, drafts and complete results.

Select **Original experiment JSON** or **Verified experiment JSON** under
**Snapshot content**, then use **Saved standalone experiments on this device** →
**Save snapshot locally** to keep a local copy. Snapshots also travel in exported
research collections. Reopening performs integrity inspection and requires
explicit verification again. Each experiment is limited to 10 MiB; snapshots share
the existing 64 MiB / 64-snapshot quota. Opening, replay and local saving do not
upload or sync the file.

### Inspect and save complete workflow-result archives

In **Saved research workflows** → **Complete workflow results**, load a
`phage-explorer-workflow-results` JSON file, or use **Load computed workflow for
replay** after computing a command plan. The browser checks the archive's
integrity and embedded sources, then keeps its original bytes and every retained
analysis available for inspection.

Choose **Inspect loaded workflow execution** to inspect an earlier command or a
particular repetition. Choose a result field to see its captured value, coverage,
units and provenance. Navigation commands have no analysis result. Inspection
does not run a command, add genomes or move the explorer. Loaded values are
explicitly labeled **numerical results not recomputed**; an integrity check does
not establish that a claimed result is correct.

**Export loaded execution analysis JSON** exports the selected analysis record;
**Export loaded original results JSON** preserves the complete original archive
exactly. To check its calculations, add the bundled genomes and choose **Replay
and verify loaded complete results**. The loaded original and the accepted
recomputed run remain separate. Failed or cancelled verification does not replace
the preceding accepted complete run or alter the loaded original.

Under **Save complete workflow results**, select the loaded original or the
verified run and choose **Save snapshot locally**. Reopen it from **Saved complete
workflow results on this device**, or transfer it through an exported research
collection. Reopening always starts with integrity/source review; numerical
verification must be requested again. Complete-result snapshots allow 32 MiB
each, other snapshot kinds retain their 10 MiB limit, and all kinds share the
existing 64 MiB / 64-snapshot quota. Archives include private inputs and full
results. Saving is local to the browser profile and does not upload or sync them.

### Compare measured sample communities

The **Abundance Associations & Niche Factors** workspace includes **Compare
sample communities**. Import your taxa-by-sample abundance table, attach metadata
by `sampleId`, and compute full sample-relative Bray–Curtis and Hellinger distance
matrices. Selecting a metadata grouping field adds a one-way Hellinger PERMANOVA
with sums of squares, degrees of freedom, pseudo-F, R² and a permutation p-value.
Distances can also be calculated without a grouping hypothesis.

The method uses complete, nonempty samples and requires at least two samples in
each of at least two groups for inference. It records every exclusion, retains
observed zeros, and does not impute missing abundance. Hellinger uses square-root
relative abundances with distance range 0 to √2; Bray–Curtis is descriptive and
uses sample-relative abundances. These distances do not measure absolute abundance.

Put the comparison design in a JSON file such as `community-parameters.json`:

```json
{ "groupField": "habitat", "permutationBlock": null, "permutations": 199, "seed": 42 }
```

```bash
phage-explorer abundance compare counts.tsv --metadata samples.tsv \
  --params community-parameters.json --output community-comparison.json
phage-explorer abundance replay community-comparison.json \
  --output verified-community.json
phage-explorer workflow replay-experiment --input community-comparison.json \
  --format tsv --output complete-community-evidence.tsv
```

Set `permutationBlock` to a metadata field only when group labels are exchangeable
within those declared blocks. Each block keeps its group counts. Small designs
enumerate all distinct label assignments; larger designs use seeded sampling
with the observed-assignment correction. Missing selected group/block metadata
is rejected. No variation, no residual variation, or no distinct permitted
assignment produces an unavailable test rather than a misleading p-value.
Differences in group dispersion can influence PERMANOVA; centroid-distance
summaries accompany the result, and the test does not establish a causal effect.

The browser offers paginated distance tables, complete JSON/TSV exports and
verified local abundance snapshots. In `phage-explorer abundance view`, press
**g** to enter community parameters and **4** to inspect comparisons. Standalone
research replay recomputes the full source-bound result. TSV retains both full
distance matrices, original observations, group/block assignments, metadata,
attribution and exclusions. Existing CLR/NMF analysis remains separately available.

#### Plot the sample communities with Hellinger ordination

In **Compare sample communities**, request two or three Hellinger axes before
computing the comparison. The accepted result includes a sample plot, labeled
axis pairs and a complete coordinate table. Changing the draft controls does
not relabel an accepted plot or alter its exports. Reopening a saved comparison
restores its captured settings and recomputes the geometry.

For native analysis, add both declarations to the comparison parameter file:

```json
{
  "groupField": "habitat",
  "permutationBlock": null,
  "permutations": 199,
  "seed": 42,
  "ordinationMetric": "hellinger",
  "ordinationDimensions": 3
}
```

Use the same `abundance compare` and `abundance replay` commands shown above.
The interactive terminal comparison view includes axis summaries and every
sample coordinate. Omitting both ordination declarations preserves the exact
version-1 comparison; requesting them produces version 2. Both versions remain
supported by standalone replay and complete TSV export.

The ordination uses the exact retained samples and taxa from the distance
calculation. It centers square-root sample-relative abundances, uses sample
covariance with denominator n−1, and does not standardize taxa. Records retain
every requested coordinate, loading, mean and covariance eigenvalue, along with
the sample/taxon order and solver settings. Inertia fractions use total
variation across all dimensions; residual inertia reports variation omitted
by the requested axes. A plot showing two axes can omit further variation even
when three axes were computed.

Lower-rank data receive explicit zero axes. When the samples have no compositional
variation, all coordinates and inertia are zero and explained fractions are
unavailable. The plot represents Hellinger geometry; the Bray–Curtis matrix stays
a separate descriptive output. Ordination does not change the optional group
test, and visual separation alone does not establish a group effect or ecological
interaction. Complete JSON and TSV preserve the geometry together with the
original observations, metadata and exclusions.

### Analyze abundance within declared study blocks

The **Abundance Associations & Niche Factors** workspace can restrict association
permutations to groups supplied in sample metadata. Import an abundance dataset,
attach metadata keyed by `sampleId`, choose a field in **Permutation blocks
(sample metadata)**, and select **Run abundance analysis**. For example, a
`batch` field can define the groups within which the user considers pairings
exchangeable.

Every retained sample must have a value for the selected field. Numeric and text
labels remain distinct; singleton blocks stay fixed, and a design with no movable
samples is rejected. Samples excluded for incomplete or empty abundance data do
not enter the permutation design. The accepted result shows each block's retained
sample IDs, the movable/fixed coverage and the exact number of possible pairings.

The conditional null shuffles one taxon's CLR trajectory only within these blocks.
The statistic remains the global Pearson correlation. Selecting a metadata field
does not establish exchangeability, regress out covariates or model time order;
this option does not generally make longitudinal or repeated-measures inference
valid. The result records that assumption beside the original exploratory
association limitations.

When the product of block-size factorials fits within the requested permutation
count, the method enumerates the complete group, including identity. Otherwise it
draws seeded, uniform within-block permutations and uses the existing conservative
Monte Carlo correction. The NMF random stream remains separate. Omitting the field
or selecting **All retained samples (unrestricted)** preserves the previous method
and replay identities; a blocked design uses analysis method version 3.

Native commands use the same option, stored in a JSON **file**, for example
`abundance-parameters.json`:

```json
{ "permutationBlock": "batch", "permutations": 199, "seed": 42 }
```

```bash
phage-explorer abundance analyze abundance.tsv \
  --metadata samples.tsv --params abundance-parameters.json \
  --output blocked-abundance.json
phage-explorer abundance replay blocked-abundance.json \
  --output verified-blocked-abundance.json
```

In `phage-explorer abundance view`, press **p** to enter the same partial JSON
object, then **Enter** or **a** to apply it. The source/coverage tab (**3**) lists
the accepted block design. Enter `{"permutationBlock":null}` to clear the draft
selection; exports keep the preceding accepted result until the new run finishes.

The exported record retains the selected field, typed block labels, original
metadata, diagnostics and analysis parameters. Browser and native replay
recompute and compare that evidence; editing a draft never changes a previously
accepted export.

### Composable UI Primitives

Overlays share 12+ reusable components:
- `OverlaySection` / `OverlaySectionHeader` — Consistent section styling
- `OverlayGrid` / `OverlayRow` — Responsive layouts
- `OverlayStatCard` / `OverlayStatGrid` — Metric displays
- `OverlayKeyValue` / `OverlayBadge` — Data presentation
- `OverlayLegend` — Color key explanations

---

## State Management

Zustand powers all UI state, shared between TUI and web platforms.

### Store Structure

The `PhageExplorerStore` manages ~170 state properties:

| Domain | Properties |
|--------|------------|
| **Navigation** | Current phage, scroll position, zoom level |
| **View** | DNA/AA mode, reading frame, active theme |
| **Overlays** | Overlay stack (max 3), overlay-specific data |
| **Simulations** | Active simulation, parameters, history |
| **User** | Experience level, completed tours, preferences |

### Key Patterns

**Overlay stack limit:**
```typescript
overlays: [...filtered, newOverlay].slice(-3) // Max 3 active
```

**View mode scroll preservation:**
- DNA→AA: `scrollPosition / 3` (codons are 3bp)
- AA→DNA: `scrollPosition * 3`

**LocalStorage persistence:** Beginner mode, tour completion, theme preference

---

## Data Pipeline

### NCBI Integration

The data pipeline fetches sequences from NCBI's Entrez API:

1. **ESearch** — Query nucleotide database with filters
2. **ESummary** — Batch metadata retrieval (50 items/request)
3. **EFetch** — Full GenBank records with gene annotations

**Filters applied:**
- `viruses[filter] OR phage[Title]`
- Sequence length constraints
- Collection date for temporal analysis

### Transformations

| Step | Input | Output |
|------|-------|--------|
| **Normalization** | Raw FASTA | Uppercase, N-padded |
| **Chunking** | Full sequence | 10kb segments |
| **Translation** | DNA chunks | 6-frame amino acids |
| **Annotation** | GenBank features | Structured gene records |
| **Domain scan** | Protein sequences | Pfam-A hits via local PyHMMER scan; InterPro/SMART remain optional |
| **Embedding** | Protein sequences | ESM2 320-dimensional vectors plus k-mer hash fallback |

### NCBI source cohorts for local research

Open **Dated Phylogeny** (`Ctrl+Shift+Y`) with a catalog genome selected, then
expand **Existing catalog search and method scope** and choose the NCBI search.
Discovery retrieves a source cohort that can be exported for local analysis.
Set **Maximum NCBI records** to a whole number from 1 to 100 and choose
**Search real dated sequences** to apply it. The initial limit is 30 records.
If the complete FASTA response exceeds 10 MiB, lower the limit and search again;
no partial response or truncated sequence is accepted. Cancel stops the current
request, and a new selection, retry or close retires its results and export controls.
Private imported genome names and sequences are not sent by this view.

Every accepted sequence matches the requested accession and, when specified,
its exact version. Missing, duplicate, unexpected or version-mismatched records
and metadata/sequence length disagreements fail the entire cohort. "Complete"
means the complete fetched sequence record; it does not establish that a record
is a complete genome. The source archive retains the original FASTA text,
retrieval URLs and times, metadata, accession versions and SHA-256 identities
for both the original response and each normalized sequence.

The panel offers five exports:

| Export | Content and use |
|--------|-----------------|
| **Complete FASTA for local tools** | Full uppercase DNA with accession.version headers; works with the local-genome importer and preserves IDs for subsequent alignment. |
| **Dates for local workbench** | `sampleId`, `collectionDate`, `dateSource` and `accession` TSV columns accepted by the temporal workbench. Calendar year, month and day precision are retained. |
| **Full metadata TSV** | Every record, original collection-date text, stated precision and bounds, exclusion reasons, source metadata and sequence identity. |
| **Source cohort JSON** | The complete fetched-source archive, including original FASTA and metadata; it is a source archive rather than a replayed phylogeny. |
| **Original NCBI FASTA** | The original response text, including headers, case and wrapping. |

Partial, missing and invalid dates remain in the cohort and its source exports.
The dates table leaves ranges, timestamps, unsupported formats and years outside
the temporal parser's 1000–3000 range blank, with the original report or an
explicit reference to the full metadata in `dateSource`. It does not substitute
a midpoint or invent a collection day. The metadata and JSON retain supported
calendar or timestamp bounds and the original text.

For local phylogeny, export the source files, prepare an explicitly justified
homologous alignment while preserving accession IDs, and choose **Return to
local research workbench**. Select **Infer an unrooted tree from aligned DNA**,
supply the alignment and homology evidence, then choose and justify a root
before attaching the dates table. Returning only navigates; export before
leaving. Local import and analysis limits are separate from retrieval limits,
so a large cohort may require an explicitly chosen subset. Discovery membership
does not establish homology, representative sampling or date-independent
selection, alignment and rooting.

An optional similarity preview requires at least five records with a resolved
collection day and usable MinHash sketches. It clusters complete unaligned
sequences using Mash distances and UPGMA; dates label samples only. Records
excluded from the preview remain exportable, and a preview failure preserves
the accepted source cohort. This preview does not estimate a molecular clock,
ancestral dates, population skyline or selection. Legacy synthetic displays
remain available through the explicit illustration button.

---

## Use Cases

### Research Workflows

**Comparative genomics:**
1. Load two phages (e.g., Lambda and P22)
2. Toggle Diff mode (`D`) to highlight sequence differences
3. Use Dot Plot overlay to visualize synteny
4. Identify conserved vs. variable regions

**Gene function prediction:**
1. Navigate to gene of interest with `[`/`]`
2. Inspect gene product and qualifiers from the NCBI GenBank record
3. Use the Fold Viewer overlay to compare ESM2 protein embeddings
4. Cross-reference local Pfam-A domain hits and conservative AMG-to-KEGG ortholog predictions

**Exploring host interaction hypotheses:**
1. Inspect receptor candidates and their evidence in Host Tropism
2. Inspect defense annotations in Defense Arms Race
3. Explore the assumptions in Cocktail Compatibility and Resistance Evolution
4. Treat these outputs as hypotheses requiring experimental validation

### Educational Use

**Teaching the genetic code:**
- Toggle reading frames (`F`) to show frameshift effects
- Compare DNA vs. amino acid views (`N`/`C`)
- Run Ribosome Traffic simulation to visualize translation

**Demonstrating phage biology:**
- Lysogeny Decision Circuit shows Lambda switch mechanics
- Plaque Growth Automata visualizes infection spread
- Packaging Motor demonstrates DNA condensation physics

---

## Comparison with Other Tools

| Feature | Phage Explorer | NCBI Viewer | Geneious | SnapGene |
|---------|---------------|-------------|----------|----------|
| **Startup time** | ~0.15s to first paint, ~0.6s to sequence view | 5-10s | 30s+ | 10s |
| **3D structures** | Live from RCSB (web); procedural models (TUI) | None | Plugin | None |
| **Analysis tools** | 30+ built-in | 3-5 | 20+ (paid) | 10+ |
| **Offline** | Full | No | Yes | Yes |
| **Mobile** | Full touch UI | Limited | No | No |
| **Simulations** | 7 interactive | None | None | None |
| **Price** | Free | Free | $2,500/yr | $695 |
| **Open source** | Yes | No | No | No |

**Best for:** Rapid exploration, education, phage therapy research
**Not ideal for:** High-throughput pipelines (use command-line tools), primer design (use SnapGene)

---

## License

MIT License (with OpenAI/Anthropic Rider) — see [LICENSE](LICENSE) for details.

---

## Acknowledgments

- Sequence data from [NCBI GenBank/RefSeq](https://www.ncbi.nlm.nih.gov/)
- TUI framework: [Ink](https://github.com/vadimdemedes/ink) (React for CLIs)
- Database: [Drizzle ORM](https://orm.drizzle.team/) + SQLite
- Runtime: [Bun](https://bun.sh/)
