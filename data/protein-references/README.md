# Lambda J / LamB reference inputs

`lambda-lamb-v1.json` is a public, source-attributed input snapshot consumed by
`loadProteinReferenceInputs`, the web Host Interactions panel and the portable
protein-structure workflow. The workflow computes finite-sample alignment
diversity and observed C-alpha distances from this exact snapshot. It does not
provide a host-range prediction, calibrated affinity, docking energy,
solvent-accessible surface area or mutation-effect estimate.

The snapshot contains:

- Complete UniProt P03749 (Lambda J), Q3YUU9 (LamB sequence reference), and
  P0DXX7 (a real J homolog), with source sequence digests.
- An exact catalog CDS mapping for NC_001416.1 / NP_040600.1. The service checks
  the actual genomic translation through the existing repository before
  reporting availability; names and locus aliases do not establish identity.
- PDB **8XCJ, revision 1.3, biological assembly 1**: J label chain D / author chain Z,
  residues 713–1132, and LamB label/author chain A, residues 25–446. The snapshot
  retains 420 and 422 observed C-alpha coordinates respectively, not inferred
  atoms or a full-length J structure. Label and author numbering are distinct.
- A deterministic two-source, full-protein Needleman–Wunsch alignment, with
  explicit gaps (match 2, mismatch −1, gap −2). Two homolog sequences do not establish
  population conservation or calibrated evolutionary constraint.
- Two actual 320-feature, L2-normalized ESM2 vectors for those exact structural
  intervals. Both use `facebook/esm2_t6_8M_UR50D` at revision
  `c731040fcd8d73dceaa04b0a8e6329b345b0f5df`, CPU/fp32,
  Transformers 4.57.1 / Torch 2.8.0+cpu. Attention-mask mean pooling includes BOS/EOS;
  there is no sequence truncation or masked-token-logit substitution.
- Published domain/loop interaction assignments for this complex, linked to
  Ge and Wang 2024, Results and Figure 2. These are experimental context,
  not a general Pfam-pair interaction probability.

The experimental receptor is **Shigella sonnei 3070**. Q3YUU9 is a sequence
reference from strain Ss046 whose mapped interval exactly matches the deposited
chain. A sequence match does not equate the strains or transfer host-range claims.

## Attribution and integrity

Each source retains its URI, version, retrieval time, license and raw-file SHA256.
UniProt data are CC-BY-4.0; RCSB archive/API data are CC0-1.0; the publication is
CC-BY-4.0; the pinned ESM2 checkpoint is MIT. The JSON contains per-source
attribution links. The validator checks content identity and cross-record
consistency; checksums do not authenticate a source or validate an inference.

Primary sources: [UniProt J](https://rest.uniprot.org/uniprotkb/P03749.json),
[LamB](https://rest.uniprot.org/uniprotkb/Q3YUU9.json),
[J homolog](https://rest.uniprot.org/uniprotkb/P0DXX7.json),
[8XCJ](https://www.rcsb.org/structure/8XCJ), and
[Ge and Wang 2024](https://www.nature.com/articles/s41467-024-48686-3).

## Rebuild with explicit public inputs

Run from the repository root. Choose a new external output directory; the tools
refuse to overwrite outputs. No catalog DB is opened by the reference embedding
mode. Do not pass private imported genomes to this source-acquisition workflow.

```sh
reference_run="$(mktemp -d /tmp/phage-public-reference.XXXXXX)"
bun -e 'import { writeFile } from "node:fs/promises";
  const bundle = await Bun.file("data/protein-references/lambda-lamb-v1.json").json();
  await writeFile(Bun.argv[1], JSON.stringify(bundle.chains.map(chain => ({
    proteinId: chain.proteinId, start: chain.start, end: chain.end, sequence: chain.sequence
  }))), { flag: "wx" });' "$reference_run/embedding-inputs.json"

uv run --python 3.12 \
  --with 'https://download.pytorch.org/whl/cpu/torch-2.8.0%2Bcpu-cp312-cp312-manylinux_2_28_x86_64.whl' \
  --with 'transformers==4.57.1' \
  python packages/data-pipeline/src/generate-esm2-embeddings.py \
  --model facebook/esm2_t6_8M_UR50D \
  --revision c731040fcd8d73dceaa04b0a8e6329b345b0f5df \
  --reference-input "$reference_run/embedding-inputs.json" \
  --reference-output "$reference_run/vectors.json"

bun packages/data-pipeline/src/build-protein-reference.ts \
  --source-dir "$reference_run" --download \
  --vectors "$reference_run/vectors.json" --output "$reference_run/reference.json"
```

The CPU wheel above targets Linux x86-64 / CPython 3.12. Use the same declared
implementation when checking vector reproducibility. New acquisition timestamps
change bundle identity; compare the sequence, model and vector records separately.
The builder refuses changed upstream bytes: retain original raw sources for an
exact rebuild, or explicitly review a new reference version. It never silently
updates this snapshot. Public API responses and article XML may change even
when their scientific version labels have not changed.

Focused verification:

```sh
bun test packages/core/src/protein-reference.test.ts \
  packages/data-pipeline/src/build-protein-reference.test.ts \
  packages/web/src/components/overlays/protein-reference.test.tsx
```

The browser regression is `packages/web/e2e/protein-reference.e2e.ts`. It uses the
actual catalog and reference bytes, delays their delivery to check cancellation,
exports the complete input record, and verifies that T4 remains unavailable.

## Analyze and replay an exact reference snapshot

The headless commands accept a validated version-1 reference JSON, including
complete source proteins, explicit alignment rows and mapped observed C-alpha
coordinates. These reference-input operations do not fetch external structures,
load the catalog, or check the declared CDS against a currently selected genome.
The separate local mmCIF preparation workflow below accepts ordinary coordinate
files without requiring a deposited-complex reference bundle.
The interactive current-CDS path separately performs the genomic translation
check through `loadProteinReferenceInputs`.

Run from a source checkout; every output path must be new:

```sh
bun run workflow inspect-protein-reference \
  --input data/protein-references/lambda-lamb-v1.json

bun run workflow analyze-protein-structure \
  --input data/protein-references/lambda-lamb-v1.json \
  --protein lambda-j --chain D --cutoff 8 --min-separation 3 \
  --contact-scope assembly --output lambda-reference-evidence.json

bun run workflow replay-experiment \
  --input lambda-reference-evidence.json --output lambda-reference-replayed.json

bun run workflow replay-experiment \
  --input lambda-reference-evidence.json --format tsv --output lambda-residues.tsv

bun run workflow analyze-protein-structure \
  --input data/protein-references/lambda-lamb-v1.json \
  --protein lambda-j --chain D --cutoff 8 --min-separation 3 \
  --contact-scope assembly --format tsv --section contacts \
  --output lambda-contacts.tsv
```

A compiled executable uses the same commands with the prefix
`phage-explorer workflow` in place of `bun run workflow`.
The production executable embeds the existing research worker; these commands
do not start a second Bun process or open the database.

The default protein is the snapshot's declared CDS protein. A chain is selected
automatically only when exactly one supplied chain maps to that protein; use
`--chain LABEL_ID` for an explicit choice, or `--chain none` for alignment-only
analysis. Label chain IDs and author chain IDs are different identifiers: in this
snapshot J is label chain D and author chain Z, so the analysis selector is D.
All five effective settings are retained in the experiment. The default distance
cutoff is 8 Angstroms, minimum sequence separation is 3 residues and contact
scope is `assembly`.

| Output | Meaning and coverage |
| --- | --- |
| Entropy in bits | Unweighted Shannon diversity among non-gap residues in the supplied alignment column; fewer than two observed residues gives an unavailable value. Two sequences do not establish population conservation. |
| Intrachain neighbors | Observed C-alpha pairs within the chosen distance cutoff, excluding pairs closer in sequence than the selected minimum separation. Each contact is stored once. |
| Interchain neighbors | Proximity between the chosen chain and the other supplied chains in the same validated coordinate frame. `--contact-scope chain` leaves this unexamined and unavailable. |
| Missing coordinates | Unavailable geometry; no atoms, missing residues or symmetry copies are reconstructed. |
| Residue TSV | Every source-protein position, alignment column and coverage, deposited label/author numbering, insertion code, coordinates and neighbor counts. |
| Contact TSV | Every retained observed pair with both mapped source identities and its C-alpha distance. |

The finite cutoff is a descriptive geometry parameter. A zero interchain contact
count means no supplied C-alpha pair meets that cutoff; it does not establish
absence of binding or biological interaction. The snapshot contains only two
retained chains, not every biological assembly copy or atom.

JSON exports embed the exact source snapshot once, source attribution, complete
settings, coverage and method identity. `replay-experiment` validates the stored
hashes and reruns the method from embedded inputs, then compares the freshly
computed evidence. A rehashed file containing altered entropy or distances is
not accepted as a successful replay. This verifies computational reproducibility,
not source authenticity or experimental validity.

Reference inputs are limited to 512 KiB of UTF-8 JSON. Computation is bounded by
20 million coordinate-pair checks and 20,000 retained contacts; an exceeded budget
is an error, with no truncated successful result. Portable experiment JSON is
bounded to 10 MiB. Outputs are exclusively created with owner-only permissions;
existing files and symlinks are never replaced. A final interrupted write may
leave a partial new file. `--timeout-ms` covers input, computation and output;
cancellation terminates the owned worker.

Focused native verification:

```sh
bun test packages/tui/src/research-protein.test.ts
```

## Analyze your own mmCIF coordinates

A standalone coordinate input needs one local mmCIF file, one canonical protein
FASTA record and an explicit sequence mapping. It requires no receptor, embeddings,
homolog alignment or publication metadata. This uses a separate
`phage-explorer-protein-coordinates` version-1 input; the complete-reference
validator and its source/CDS requirements remain unchanged.

Prepare the input with the installed executable. Every output path must be new:

```sh
phage-explorer protein-structure prepare local.cif \
  --sequence protein.faa --chain A --protein-start 1 --model 1 \
  --source "My supplied structure and protein sequence" \
  --citation "Notebook or source reference" --output local-input.json

phage-explorer protein-structure inspect local-input.json

phage-explorer protein-structure analyze local-input.json \
  --cutoff 8 --separation 3 --output local-geometry.json

phage-explorer protein-structure analyze local-input.json \
  --cutoff 8 --separation 3 --format contacts --output local-contacts.tsv

phage-explorer protein-structure replay local-geometry.json \
  --format residues --output local-residues.tsv

phage-explorer workflow replay-experiment \
  --input local-geometry.json --output local-geometry-replayed.json
```

`prepare` validates the selected C-alpha residues before emitting portable input
JSON; it does not calculate geometry. `analyze` computes within-chain distances
and, when explicit partner mappings are supplied, query-to-partner distances.
Both native replay commands recompute the saved method. Browser input/experiment
exports use these same formats, so they can move between native and browser
workflows. The exact mmCIF text, protein sequence, declared source, chain, model,
alternate choice, offset and numerical settings are retained in the record.

### Declare the mapping explicitly

`--chain` selects `_atom_site.label_asym_id`, which may differ from the author's
chain name. `--protein-start N` means **polymer label position 1 corresponds to
position N of the supplied protein**, with both positions one-based. Every retained
C-alpha amino acid must match
`proteinStart + label_seq_id - 1`; a mismatch is an error.

Missing coordinates do not renumber the polymer. For example, with
`--protein-start 3`, observed label positions 1 and 3 map to protein positions
3 and 5. Protein position 4 remains without coordinates. Author residue number
10 with insertion code A stays the label `10A`; it never becomes a sequence
offset. Only observed residue identities are checked against the supplied protein.
Matching observed residues cannot independently verify unobserved sequence,
construct boundaries, accession identity or a genomic CDS mapping.

Model 1 is the default; select another model explicitly with `--model`. If the
selected chain/model contains positive-occupancy alternate C-alpha locations,
supply `--alt-location A` (or the actual identifier). The selected conformer and
atoms without alternate locations are included; other alternatives are counted
and excluded. Zero-occupancy C-alpha atoms are counted and excluded. Positive
fractional occupancy is accepted without weighting distances. No average across
models or alternate conformers is formed.

The narrow input profile accepts a single CIF1 data block containing one
`_atom_site` loop, wrapped/reordered loop columns, quoted values, comments and
semicolon text. It requires explicit label/author residue and chain identifiers,
model, alternate location, insertion code, occupancy and Cartesian coordinates.
The selected residues must be canonical `ATOM` amino acids with carbon C-alpha
atoms. Legacy PDB, binary/gzipped CIF, multiple data blocks, ambiguous duplicate
atoms, unknown/modified residues and nonfinite coordinates are rejected with an
error. No assembly expansion, sequence alignment, residue interpolation, modified
residue substitution or automatic chain choice is performed.

These conventions follow the wwPDB
[mmCIF syntax](https://mmcif.wwpdb.org/docs/tutorials/mechanics/pdbx-mmcif-syntax.html)
and [coordinate categories](https://mmcif.wwpdb.org/docs/user-guide/resources/coordinate_section.html).

### Compare explicitly mapped partner chains

Supply each partner's complete canonical protein sequence and its own mapping
to another label chain in the **same original mmCIF file and selected model**.
Each chain keeps its own polymer offset and alternate-location selection.
The query and partner chains must be distinct. Repeated protein IDs may identify
different structural copies only when their supplied sequences are identical.

For native preparation, `--partners partners.json` reads an array in this form
(replace the example protein sequence with the sequence for your chain):

```json
[
  {
    "protein": {
      "id": "partner_protein",
      "description": "My supplied partner sequence",
      "sequence": "ACDEFG"
    },
    "labelAsymId": "B",
    "proteinStart": 1,
    "alternateLocation": null
  }
]
```

```sh
phage-explorer protein-structure prepare complex.cif \
  --sequence query.faa --chain A --protein-start 1 --model 1 \
  --partners partners.json --output complex-input.json
phage-explorer protein-structure analyze complex-input.json \
  --cutoff 8 --separation 3 --output complex-geometry.json
phage-explorer protein-structure replay complex-geometry.json \
  --format contacts --output complex-contacts.tsv
```

The default scope for an input with partners includes the query's eligible
within-chain pairs and every query-to-partner C-alpha pair. The inclusive distance
cutoff applies to both. Minimum sequence separation applies only within the query
chain; it does not discard nearby-numbered residues belonging to different chains.
Partner-to-partner pairs are not evaluated.

Use `analyze --scope chain` to retain and validate partner mappings while
calculating only query-chain geometry. Partner contact counts then remain
unavailable (`null`), as do per-query interchain neighbor counts; zero is reserved
for a performed comparison with no retained contacts.

The browser's **Add partner chain** controls accept one FASTA, label chain,
protein offset and optional alternate location per partner. Review the complete
mapping, then leave **Include query-to-partner contacts** selected to compute
interchain geometry. Imported prepared JSON and replayed experiments retain the
same mappings. Coverage reports observed and missing residues for every partner,
and contact JSON/TSV retains both proteins' chain IDs, polymer positions, author
residue labels and distance. The residue TSV also reports interchain neighbors.

Partners cannot supply independent mmCIF files, models or coordinate transforms.
A close pair in the supplied frame does not establish a biological interaction;
symmetry mates and biological assembly operators are not generated. These inputs
use method version 3, optionally with the existing query-target MSA. No-partner
coordinate-only and MSA-attached inputs retain method versions 1 and 2.

### Results, limits and browser use

Every supplied protein position appears in residue JSON/TSV. Missing geometry is
unavailable (`null`/empty TSV fields). An observed residue with zero neighbors
means none of its eligible compared C-alpha pairs met the cutoff. Distances use
the same Euclidean kernel and inclusive cutoff as the deposited-reference
workflow. Minimum sequence separation uses polymer positions, including missing
residues. Each within-chain contact is retained once with both protein positions,
label/author identifiers, insertion codes and distance. Explicit partner mappings
add query-to-partner comparisons; all other chains and models are unexamined.
Alignment evidence is unavailable unless an explicit exact-target MSA is attached.

The method is `supplied-mmcif-protein-geometry`: version 1 for coordinates alone,
version 2 with a query MSA, or version 3 with explicit partner mappings. Its geometry is
descriptive; imported coordinates may be predicted or experimental and their
declared source is not authenticated. It does not estimate binding, host range,
affinity, docking energy, mutation effects or solvent-accessible area. Use
`--demo` or the browser's **Synthetic teaching coordinates** checkbox for
user-declared teaching inputs; this label is retained through replay.

Limits are 4 MiB for raw mmCIF and the entire prepared input JSON, 128 KiB per
protein FASTA, 20,000 residues and 4,096 selected C-alpha atoms per chain, with
up to eight partners. The
prepared JSON includes the escaped raw text, so its limit can be reached before
the raw-file limit. The existing 20-million-pair, 20,000-contact and 10-MiB
experiment budgets also apply. Exceeding a budget fails the operation without
truncating a successful result. Inputs remain local; downloads retain the supplied
private input bytes.

In **Host Interactions → Protein alignment and structural evidence**, use
**Analyze your own mmCIF protein coordinates**:

1. Choose **Local mmCIF file** and **Coordinate protein FASTA**, enter the label
   chain and protein position corresponding to polymer label 1, and choose the
   model/alternate location when needed.
2. Optionally choose **Add partner chain** for each same-file partner and enter
   its protein FASTA and explicit mapping. Enter source attribution and choose
   **Review local mmCIF mapping**.
3. Set cutoff, minimum sequence separation and partner scope, then **Analyze local mmCIF
   geometry**. Inspect mapped/missing residues and the contact preview.
4. Export prepared input JSON, experiment JSON, complete residue TSV or complete
   contact TSV. **Load prepared coordinate input JSON** imports the native
   preparation output; **Replay local coordinate experiment JSON** recomputes
   and checks an exported experiment.

The workbench is available without a loaded genome or full reference bundle.
File parsing and geometry run in owned workers, and changing source/mapping,
closing the panel, changing view context or cancelling the operation discards
obsolete replies. Standalone local input never claims a verified current CDS.

Focused verification:

```sh
bun test packages/core/src/protein-reference.test.ts \
  packages/core/src/analysis/tail-fiber-structure.test.ts \
  packages/tui/src/commands/protein-structure.test.ts \
  packages/web/src/workers/ProteinEvidenceSession.test.ts \
  packages/web/src/components/overlays/protein-reference.test.tsx
```

## Browser and interactive terminal

In the browser, open **Host Interactions** from the command palette. The
**Protein alignment and structural evidence** workbench supports validated
reference inputs and standalone protein files:

1. For the bundled Lambda reference, choose **Select mapped protein CDS**, then
   **Analyze mapped protein CDS**. The reference loader checks the complete
   deposited translation against the actual genomic CDS. Selecting another gene
   cannot silently reuse this mapping.
2. Use **Load protein reference JSON** for a standalone validated snapshot.
   Choose its protein, mapped label chain, cutoff, sequence separation and
   contact scope, then **Analyze loaded protein reference**. This describes the
   imported reference independently of the genome in the background. The
   existing **Export reference inputs** button emits this same importable format.
3. **Load aligned protein FASTA** computes observed column diversity from a
   supplied alignment independently of a reference complex.
4. **Analyze your own mmCIF protein coordinates** uses the explicit local mapping
   and native/browser exchange workflow described above.

**Replay protein experiment JSON** recomputes an exported experiment from its
embedded sources and settings. It retains the embedded protein identity even
under an unsupported current genome. The result includes a paged residue
inspector, a contact preview, source attribution and full JSON/residue/contact
exports. A protein absent from the supplied alignment has unavailable entropy;
**Alignment only (no geometry)** retains its alignment evidence without
inventing coordinates. Closing the panel, changing the repository or selected
gene, and replacing the operation cancel obsolete work and discard late replies.

In the terminal, open **Tropism** and press **P** for the reference evidence
view. It uses the active repository and the same genomic translation check. If
another gene is selected, **G** explicitly selects the mapped CDS. With no gene
selected, the view identifies the reference CDS it is displaying. The complete
protein remains available through paging, including positions without coordinates.

| Terminal key | Operation |
| --- | --- |
| `+` / `-` | Adjust the C-alpha cutoff by 0.5 Å |
| `[` / `]` | Adjust minimum within-chain sequence separation |
| `S` | Switch between selected-chain and supplied-assembly scope |
| `A` | Switch between mapped geometry and alignment-only analysis |
| `V` | Switch between residue and contact tables |
| Arrow keys / Page Up / Page Down | Page the complete current table |
| Home / End | First or last table page |
| `M` | First observed residue |
| `j` / `t` / `c` | Export replayable JSON / all residue rows / all contact rows |
| `P` | Return to annotation hints |
| `E` / Escape | Close the overlay; Escape first cancels an active export prompt |

Computation uses the owned native research worker. Setting or selection changes
invalidate the accepted result before the next result is shown. Export prompts
create a new private file from the accepted snapshot and never replace an
existing destination. For standalone file analysis and replay outside a current
genome, use the headless commands above.
