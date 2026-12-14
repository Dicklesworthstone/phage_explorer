# Save private research on this device

Private imports and analysis panels remain session-only by default. A named
local snapshot is written only when you choose **Save snapshot locally** inside
**Saved … on this device**. Saving again creates another immutable snapshot,
even with the same name. Nothing is replaced or automatically evicted to make
room. Unsaved changes are not included in an earlier snapshot.

## Supported workflows

| Panel | Snapshot contents | What Open does |
|---|---|---|
| Local genomes | Original FASTA/GenBank files and the selected local DNA/AA view, using the existing local bundle format | Reparse in the local worker and show the usual review/add step. No records are automatically added or selected. |
| Annotated CDS and protein exports | Exact supplied genome source, selected mapped CDS, conceptual protein sequences, source identities and every unavailable reason | Reparse the embedded source and recompute every selected CDS and protein before accepting the saved result. No genome needs to be imported or selected first. |
| Saved research workflows | The stopped command tape, its embedded genome bundle, expected outputs and parameters | Load and validate for review. Add bundled genomes and choose Replay separately; opening never executes commands. |
| Reference-backed codon adaptation | Complete reference experiment with original sequence, annotations, reference counts and parameters | Rerun the existing reference-experiment verification before displaying scores. |
| Explicit coding-alignment dN/dS | Complete accepted aligned CDS sequences, declared genetic code and homology evidence, effective comparison/window settings, counts, distances and result identity | Recompute the original codon comparison before accepting the saved result. Failed or cancelled reopening preserves the preceding accepted experiment. |
| Mapped protein evidence | Complete versioned protein reference, observed alignment and coordinates, chain/assembly mapping, distance cutoff, sequence separation and every residue/contact result | Recompute the exact reference experiment. Reopened evidence is standalone and does not assert a match to the current genome or selected CDS. |
| Supplied protein alignment | Exact aligned protein rows and source attribution, target record, observed counts, missingness and diversity | Recompute diversity from the embedded alignment and verify the full saved result identity. The selected genome does not supply or replace any rows. |
| Local mmCIF geometry | Original mmCIF text, complete supplied protein sequence, source attribution, explicit chain/model/alternate-location mapping, polymer offset and geometry settings; optional separately attributed protein alignment and exact target record | Reparse the exact mapping and recompute every observed distance/contact and any attached alignment diversity before accepting the saved experiment. Missing coordinates and insufficient alignment observations remain unavailable. |
| [RNA pairing](RNA_STRUCTURE_WORKFLOW.md) | Exact analyzed nucleotide interval, source coordinate system, strand/CDS identity, every resolved model setting and complete window/motif/synonymous results | Recompute the original interval and compare every saved field before accepting a separate reopened result. Choose the current explorer interval or verified reopened interval explicitly when saving. |
| [Annotation-order synteny](SYNTENY_WORKFLOW.md) | Both ordered annotation sets, source metadata, every similarity-matrix cell, blocks and numerical evidence | Recompute and verify the complete annotation comparison without using or changing the current catalog selection. |
| [Complete genome comparison](GENOME_COMPARISON_WORKFLOW.md) | Both complete genomes, original annotations, supplied codon counts, applied settings, every metric and exact diff or its unavailable reason | Recompute through the shared browser/native producer and restore all seven comparison tabs independently of the current repository. |
| [Genomic signature PCA](GENOMIC_SIGNATURE_PCA_WORKFLOW.md) | Complete original genome sequences and source labels, resolved k-mer/PCA settings, frequency vectors, decomposition, projections, neighbors and exclusions | Recompute every vector, fitted component and neighbor distance before restoring the standalone scatter plot and source metadata, including without the original repository. |
| [Aligned DNA site compatibility](ALIGNMENT_COMPATIBILITY_WORKFLOW.md) | Exact aligned FASTA, source and homology declarations, original-column interval, exclusions, allele assignments and every paired haplotype count | Recompute all eligible site pairs from the embedded alignment before accepting a saved result; the current catalog selection is independent. |
| Sequence Pangenome & Variants | Complete accepted graph experiment, including input sequences and normalization parameters | Rebuild through the existing pangenome replay worker and compare the result identity. Draft control edits are not part of an accepted result. |
| Raw plaque-count growth | Complete accepted plate-count experiment, including dilution/exposure data, censoring bounds when supplied, fit settings and result identity | Replay with the original count model and compare the recomputed experiment. |
| Corrected PFU/mL growth | Complete accepted corrected-concentration experiment and fitted result | Replay the corrected-PFU model before restoring its input draft and displaying the accepted result. This is separate from the raw-count model. |
| Measured virion inactivation | Complete accepted preparation, conditions, plate counts, dilution/exposure data and fit settings | Refit and verify the original versioned experiment before restoring it. |
| Measured mutant assays | Complete accepted assay dataset, protein background, observations, contrast settings and numerical evidence | Recompute the measured contrasts and verify the saved record before restoring the draft. |
| Abundance network | Complete accepted local abundance dataset, missingness, analysis parameters and numerical evidence | Import through the abundance worker and freshly verify the result and identity. |
| Environmental sample evidence | Complete accepted observations, source metadata, missingness and numerical evidence | Import through the environmental worker and independently recompute the result. |
| Sourced host-model scenarios and gene knockouts | Complete accepted COBRA model, host/source/license, explicit medium, reaction edits or gene-deletion rules, flux-range settings and solver evidence | Recompute the original experiment in the host-model worker and verify its complete result identity before restoring it. Both experiment types share the host-model saved list. |
| Supplied attachment reconstruction | Complete host and phage bases, source declarations, oriented attB/attP cores, topology/circularization assumptions, exact product and coordinate map | Recompute and verify the self-contained reconstruction; the current catalog selection does not replace its saved sources. |

For these experiment panels, **Save** captures the last accepted result, not
unapplied draft edits. An import failure, numerical mismatch or cancellation
cannot turn into a successful reopen. Competing input controls are disabled while
a saved experiment is opening. Synthetic examples retain their synthetic source
labels when saved and reopened; saving does not turn them into observed data.

Inside **Import local genomes**, open **Export annotated CDS and proteins**.
Choose **Reopen standalone CDS experiment JSON** to reopen a downloaded experiment,
or use **Saved CDS and protein exports on this device** to save and reopen a named
snapshot. Both routes reconstruct the embedded source and verify the complete
saved result before accepting it. They work with no imported genomes and leave
the explorer selection unchanged. The accepted experiment can again export its
analysis JSON, complete TSV, CDS DNA FASTA and available protein FASTA. Unsupported
proteins retain their original unavailable reasons.

The separate **Replay CDS export JSON** control checks the selected imported
genome's content ID. Use standalone reopening for an experiment from another
source. A failed or cancelled reopen preserves the previous accepted export.

The protein workbenches are inside **Host Interactions**. Each input family has
its own saved list, and all three are included in portable collection backups.
A failed or cancelled protein reopen retains the preceding accepted source,
settings and export. A deliberate change of genome, CDS or analysis settings
still invalidates evidence for the old view; select a saved snapshot to reopen
its self-contained inputs independently of the current genome.

Open the corresponding panel after a reload, expand **Saved … on this device**,
select the snapshot and choose **Open saved snapshot**. The catalog and unrelated
current analyses are not restored implicitly. Cancel interrupts a pending open;
closing the panel also cancels its operation. A save that already committed can
remain in the library even when cancellation was requested immediately afterward.
The saved list can be refreshed manually and refreshes when the window regains
focus or another explorer tab changes the library.

**Export saved JSON** writes the exact original saved export format, not a new
wrapper. It checks storage integrity but does not rerun numerical analysis. The
file can be imported by the corresponding existing browser panel or compatible
terminal command. Keep these files as independent backups before clearing browser
data. Removing a snapshot requires a second explicit confirmation for that ID;
other snapshots and the current in-memory explorer inputs are unaffected.

## Privacy and durability boundaries

The library uses a separate IndexedDB database on this site's origin. It does not
write the curated SQLite catalog, send genome payloads over the network, enable
telemetry, or synchronize to an account. Cross-tab messages contain only a change
notification, not names, sequences or checksums. This is not encrypted storage:
other code running on the same origin and people using the same browser profile
may be able to access it. Use exported files and a suitable private environment
for sensitive research.

The library allows up to 64 snapshots and 64 MiB of payload in total, with at most
10 MiB per snapshot. Browser storage quotas may impose a lower limit. A failed
transaction does not commit half a snapshot. Metadata and exact export bytes are
stored together, and opening checks the payload's SHA-256 and expected panel kind
before calling the original importer. A checksum identifies bytes; it does not
validate a biological method or make an unsupported old method version executable.

**Ask browser to retain local data** explicitly requests persistent storage for
this site. The browser may refuse; that does not necessarily prevent ordinary
saving. Even a grant does not protect against the user clearing site data, losing
the browser profile or device failure. Private-browsing persistence is also not
guaranteed. No automatic background saving or startup restore is performed.

If storage is blocked, full or damaged, the current session can still use existing
file exports. Close older tabs when an upgrade is blocked. Export and explicitly
remove unneeded snapshots to free library space. Damaged payloads are refused,
not silently repaired, deleted or displayed as verified research.
