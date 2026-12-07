/** Interoperable views of a computed phylogeny. Replay untrusted records before exporting. */
import type { AlignedPhylogenyExperiment } from './aligned-phylogeny';

export const PHYLOGENY_EXPORT_FORMATS = ['newick', 'distances-tsv', 'splits-tsv', 'branches-tsv', 'alignment-fasta', 'pangenome-experiment'] as const;
export type PhylogenyExportFormat = typeof PHYLOGENY_EXPORT_FORMATS[number];

/** Use the same unrooted bipartition from either side of an edge. */
function splitKey(side: readonly string[], all: readonly string[]): string {
  const one = [...side].sort(), members = new Set(one), two = all.filter(id => !members.has(id)).sort();
  const a = JSON.stringify(one), b = JSON.stringify(two);
  return one.length < two.length || one.length === two.length && a < b ? a : b;
}

/** Internal node labels are bootstrap percentages, NOT ancestral names or probabilities. */
export function exportSupportedNewick(experiment: AlignedPhylogenyExperiment): string {
  const { tree, taxa, splits, bootstrap } = experiment.result;
  const links = tree.nodes.map(() => [] as Array<{ node: number; length: number }>);
  for (const edge of tree.edges) {
    links[edge.a].push({ node: edge.b, length: edge.length });
    links[edge.b].push({ node: edge.a, length: edge.length });
  }
  const support = new Map(splits.map(split => [splitKey(split.side, taxa), split.support]));
  const render = (id: number, parent: number): { text: string; leaves: string[] } => {
    const label = tree.nodes[id].label;
    if (label !== null) return { text: `'${label.replace(/'/g, "''")}'`, leaves: [label] };
    const leaves: string[] = [];
    const children = links[id].filter(link => link.node !== parent).map(link => {
      const child = render(link.node, id);
      leaves.push(...child.leaves);
      const fraction = tree.nodes[link.node].label === null && bootstrap.supportAvailable
        ? support.get(splitKey(child.leaves, taxa)) : null;
      const annotation = fraction === null || fraction === undefined ? '' : String(Number((100 * fraction).toPrecision(10)));
      return `${child.text}${annotation}:${Object.is(link.length, -0) ? 0 : link.length}`;
    });
    return { text: `(${children.join(',')})`, leaves };
  };
  // Explicitly unrooted: the serialization root is not an inferred ancestor.
  return `[&U]${render(tree.serializationRoot, -1).text};\n`;
}

export function exportPhylogeny(experiment: AlignedPhylogenyExperiment, format: PhylogenyExportFormat): string {
  if (format === 'newick') return exportSupportedNewick(experiment);
  if (format === 'alignment-fasta') return experiment.source.fasta;
  if (format === 'pangenome-experiment') {
    if (!experiment.pangenome) throw new Error('This phylogeny has no retained pangenome parent.');
    return experiment.pangenome.source.experiment;
  }
  const { result, options, record } = experiment;
  const metadata = `# method\t${record.method.id}\n# method_version\t${record.method.version}\n# result_id\t${record.resultId}\n# distance_method\t${options.distance}\n# used_sites\t${result.usedSites}\n`
    + (result.branchFit ? `# branch_lengths\tnonnegative-least-squares\n# branch_fit_weighting\tequal observed taxon-pair weights; fixed NJ topology\n# original_nj_rmse\t${result.branchFit.originalResidualRMSE}\n# fitted_rmse\t${result.branchFit.residualRMSE}\n# original_nj_sse\t${result.branchFit.originalSumSquaredResiduals}\n# fitted_sse\t${result.branchFit.sumSquaredResiduals}\n# fit_iterations\t${result.branchFit.iterations}\n# fit_certificate_json\t${JSON.stringify(result.branchFit.certificate)}\n# bootstrap_branch_fits\t${result.branchFit.bootstrapFits}\n` : '')
    + (result.blockResampling ? `# bootstrap_resampling\tstratified-circular-block\n# bootstrap_block_size\t${result.blockResampling.requestedBlockSize}\n# bootstrap_run_coordinates\toriginal-source-alignment; zero-based; end-exclusive\n# bootstrap_runs_json\t${JSON.stringify(result.blockResampling.runs)}\n# bootstrap_fixed_sites\t${result.blockResampling.fixedSites}\n# bootstrap_blocks_per_replicate\t${result.blockResampling.blocksPerReplicate}\n# bootstrap_truncated_blocks_per_replicate\t${result.blockResampling.truncatedBlocksPerReplicate}\n` : '')
    + (options.distance === 'tn93' ? `# tn93_frequency_policy\tpairwise pooled over retained columns; re-estimated per bootstrap\n# bootstrap_missing_composition\t${result.bootstrap.missingComposition ?? 0}\n` : '')
    + (experiment.pangenome ? `# pangenome_result_id\t${experiment.pangenome.parentResultId}\n# column_policy\t${experiment.pangenome.columnPolicy}\n# pangenome_alignment_sites\t${experiment.pangenome.alignmentColumns}\n# reference_backbone_sites\t${experiment.pangenome.backboneColumns.length}\n# excluded_reference_gap_sites\t${experiment.pangenome.excludedReferenceGapColumns.length}\n` : '');
  const selection = options.excludedRegions ? `# excluded_region_coordinates\t${experiment.pangenome ? 'pangenome-parent-alignment' : 'original-alignment'}; zero-based; end-exclusive\n# excluded_regions_json\t${JSON.stringify(options.excludedRegions)}\n# retained_source_columns_json\t${JSON.stringify(experiment.pangenome?.retainedAlignmentColumns ?? result.columnSelection?.retainedColumns)}\n` : '';
  if (format === 'distances-tsv') {
    return metadata + selection + ['taxon\t' + result.taxa.join('\t'), ...result.taxa.map((id, i) =>
      [id, ...result.distances[i]].join('\t'))].join('\n') + '\n';
  }
  if (format === 'splits-tsv') {
    const header = 'side_json\tother_side_json\tbranch_length\tbootstrap_count\tbootstrap_requested\tbootstrap_completed\tbootstrap_saturated\tsupport_fraction';
    return metadata + selection + [header, ...result.splits.map(split => [JSON.stringify(split.side), JSON.stringify(split.other), split.length,
      split.bootstrapCount ?? '', result.bootstrap.requested, result.bootstrap.completed, result.bootstrap.saturated,
      split.support ?? ''].join('\t'))].join('\n') + '\n';
  }
  if (format === 'branches-tsv') {
    const header = 'first_node\tsecond_node\tfirst_taxon_json\tsecond_taxon_json\toriginal_nj_length\taccepted_length\tlength_change';
    return metadata + selection + '# node_ids\tUnrooted display-node IDs; not ancestral identities. Zero-length branches remain unresolved.\n'
      + [header, ...result.tree.edges.map((edge, i) => {
        const original = result.branchFit?.originalEdges[i].length ?? edge.length;
        return [edge.a, edge.b, JSON.stringify(result.tree.nodes[edge.a].label), JSON.stringify(result.tree.nodes[edge.b].label),
          original, edge.length, edge.length - original].join('\t');
      })].join('\n') + '\n';
  }
  throw new Error('Unsupported phylogeny export format.');
}
