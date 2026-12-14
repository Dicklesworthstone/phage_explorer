/** Interactive terminal access to the same private abundance experiments as the browser. */
import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Box, Text, render, useInput, useApp, useStdout } from 'ink';
import TextInput from 'ink-text-input';
import { TerminalSizeGate, useOverlayWidth, readTerminalSize, MIN_COLUMNS, MIN_ROWS } from './terminal-size';
import { AbundanceWorkspace, abundanceTerminalLabel } from '../commands/abundance';
import { describeAbundanceMissingness, type AbundanceAnalysis, type AbundanceAssociation } from '../../../core/src/analysis/abundance';
import { ABUNDANCE_COMPARISON_METHOD, type AbundanceComparisonResult } from '../../../core/src/analysis/abundance-comparison';

type Prompt = 'open' | 'metadata' | 'parameters' | 'comparison' | 'export dataset' | 'export analysis';
const PROMPT_KEYS = new Map<string, Prompt>([['o', 'open'], ['m', 'metadata'], ['p', 'parameters'], ['g', 'comparison'], ['e', 'export analysis'], ['d', 'export dataset']]);
const PROMPTS: Record<Prompt, string> = {
  open: 'Dataset or saved-analysis file', metadata: 'Sample metadata file', parameters: 'Parameter JSON (partial object allowed)',
  'export dataset': 'New dataset export file', 'export analysis': 'New analysis export file',
  comparison: 'Community parameters JSON: groupField for a group test; {"ordinationMetric":"hellinger","ordinationDimensions":2} for ordination',
};

export function AbundanceView({ workspace, initialPath }: { workspace: AbundanceWorkspace; initialPath?: string }): React.ReactElement {
  const snapshot = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot, workspace.getSnapshot);
  const { accepted, options, busy, publishing, phase, error, notice } = snapshot;
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [input, setInput] = useState('');
  const [page, setPage] = useState(0);
  const [taxon, setTaxon] = useState(0);
  const [tab, setTab] = useState<'pairs' | 'profiles' | 'coverage' | 'comparison'>('pairs');
  const { exit } = useApp(), { stdout } = useStdout();
  const width = useOverlayWidth(110);
  const pageSize = Math.max(2, Math.min(12, (readTerminalSize(stdout).rows ?? 24) - 17));
  const record = accepted?.record;
  const pairs = (record?.fields.associations?.value ?? []) as unknown as AbundanceAssociation[];
  const factors = record?.fields.factors?.value as unknown as { profiles: AbundanceAnalysis['profiles']; nmf: AbundanceAnalysis['nmfResult'] } | undefined;
  const coverage = record?.fields.coverage?.value as unknown as { taxa: string[]; samples: string[]; diagnostics: AbundanceAnalysis['diagnostics'] } | undefined;
  const comparison = record?.method.id === ABUNDANCE_COMPARISON_METHOD.id ? record.fields.comparison.value as unknown as AbundanceComparisonResult : null;
  const profile = factors?.profiles[taxon];
  const permutationDesign = coverage?.diagnostics.permutationDesign;
  const observations = accepted ? describeAbundanceMissingness(accepted.dataset) : null;
  const sourceLines = accepted && observations ? [
    'Study: ' + (accepted.dataset.source.study ?? 'not supplied'),
    'Source: ' + accepted.dataset.source.description,
    'Reference: ' + (accepted.dataset.source.reference ?? 'not supplied'),
    'Version: ' + (accepted.dataset.source.version ?? 'not supplied'),
    'License: ' + (accepted.dataset.source.license ?? 'not supplied'),
    'Normalization: ' + (accepted.dataset.normalization?.description ?? 'not declared'),
    'Policy: use complete samples; missing cells are never imputed.',
    ...(permutationDesign ? [
      'Pairing design: within blocks of ' + permutationDesign.metadataField,
      permutationDesign.blocks.length + ' blocks; ' + permutationDesign.movableSamples + ' movable samples; ' +
        permutationDesign.fixedSamples.length + ' fixed singleton samples.',
      permutationDesign.permutationsPossible + ' possible index pairings, including identity; tied values can repeat statistics.',
      'Declared within-block exchangeability; no covariate adjustment or model for time order.',
      ...permutationDesign.blocks.map(block => 'Block ' + String(block.value) + ' (' + typeof block.value + '): ' + block.samples.join(', ')),
    ] : []),
    observations.observedCells + ' observed cells; ' + observations.missingCells + ' missing cells.',
    ...observations.incompleteSamples.map(id => 'Incomplete sample excluded: ' + id),
    ...observations.allMissingTaxa.map(id => 'Entirely unobserved taxon: ' + id),
    ...observations.observedZeroTaxa.map(id => 'Taxon with only observed zeros: ' + id),
    ...observations.excludedCompleteSamples.map(id => 'Complete but empty sample excluded: ' + id),
  ] : [];
  const number = (value: number | null) => value === null ? 'unavailable' : value.toPrecision(6);
  const comparisonLines = comparison ? [
    `Sample-relative composition: ${comparison.samples.length} samples, ${comparison.taxa.length} taxa; no imputation or pseudocount.`,
    `Hellinger PERMANOVA: ${comparison.test.status}. ${comparison.test.reason ?? ''}`,
    `Grouping=${comparison.options.groupField ?? 'none'}; block=${comparison.options.permutationBlock ?? 'unrestricted'}; seed=${comparison.options.seed}`,
    `SS total=${number(comparison.test.totalSS)}; within=${number(comparison.test.withinSS)}; between=${number(comparison.test.betweenSS)}`,
    `df between=${comparison.test.betweenDf ?? 'unavailable'}; within=${comparison.test.withinDf ?? 'unavailable'}`,
    `Pseudo-F=${number(comparison.test.pseudoF)}; R2=${number(comparison.test.rSquared)}; p=${number(comparison.test.pvalue)}`,
    ...(comparison.permutation ? [`${comparison.permutation.mode}: ${comparison.permutation.used} evaluated / ${comparison.permutation.assignmentsPossible} possible distinct label assignments.`] : []),
    ...(comparison.ordination ? [
      `Hellinger ordination: ${comparison.ordination.status}; ${comparison.ordination.positiveAxes} positive / ${comparison.ordination.dimensions} requested axes.`,
      `Centered square-root relative abundances; no taxon scaling. Total inertia=${number(comparison.ordination.totalInertia)}; residual=${number(comparison.ordination.residualInertia)}.`,
      'Axes describe Hellinger distances; they do not represent Bray-Curtis geometry or test group separation.',
      ...comparison.ordination.eigenvalues.map((value, axis) => `H${axis + 1}: covariance eigenvalue=${number(value)}; explained inertia=${number(comparison.ordination!.explainedInertia[axis])}`),
      ...comparison.ordination.sampleOrder.map((sample, index) => `Ordination ${sample}: ${comparison.ordination!.coordinates[index].map((value, axis) => `H${axis + 1}=${number(value)}`).join('; ')}`),
    ] : []),
    'Group dispersion can affect inference. Centroid distances are descriptive, not a PERMDISP test.',
    ...comparison.groups.map(group => `Group ${JSON.stringify(group.value)}: n=${group.samples.length}; mean centroid distance=${number(group.meanDistanceToCentroid)}`),
    ...comparison.assignments.map(row => `${row.sample}: group=${JSON.stringify(row.group)}; block=${JSON.stringify(row.block)}; centroid distance=${number(row.distanceToCentroid)}`),
    ...comparison.exclusions.samples.map(row => `Excluded ${row.id}: ${row.reason}`),
    ...comparison.warnings,
    'Sample pairs: Bray-Curtis(relative) and Hellinger. Full matrices are in the saved record.',
  ] : [];
  const comparisonLength = comparisonLines.length + (comparison ? comparison.samples.length * (comparison.samples.length - 1) / 2 : 0);
  const comparisonLine = (index: number): string => {
    if (index < comparisonLines.length) return comparisonLines[index];
    if (!comparison) return '';
    let pair = index - comparisonLines.length, i = 0;
    while (pair >= comparison.samples.length - i - 1) { pair -= comparison.samples.length - i - 1; i++; }
    const j = i + 1 + pair;
    return `${comparison.samples[i]} / ${comparison.samples[j]}: Bray-Curtis=${number(comparison.distances.brayCurtis[i][j])}; Hellinger=${number(comparison.distances.hellinger[i][j])}`;
  };
  const pageCount = Math.max(1, Math.ceil((tab === 'coverage' ? sourceLines.length : tab === 'comparison' ? comparisonLength : pairs.length) / pageSize));
  const currentPage = Math.min(page, pageCount - 1);
  const safe = abundanceTerminalLabel;

  useEffect(() => {
    workspace.activate();
    if (initialPath && !workspace.getSnapshot().accepted) void workspace.load(initialPath);
    return workspace.deactivate;
  }, [workspace, initialPath]);
  useEffect(() => { setPage(0); setTaxon(0); setTab(accepted?.record?.method.id === ABUNDANCE_COMPARISON_METHOD.id ? 'comparison' : 'pairs'); }, [accepted]);
  useEffect(() => { setPage(0); }, [tab]);
  useInput((key, info) => {
    if (publishing) return; // Do not truncate an already-authorized export.
    if (info.escape || info.ctrl && key === 'c') {
      if (prompt) { setPrompt(null); setInput(''); }
      else if (busy) workspace.cancel();
      else exit();
      return;
    }
    // Printable shortcut letters belong exclusively to the active text editor.
    if (prompt) return;
    if (key === 'q') { workspace.deactivate(); exit(); return; }
    if (key === 'c') { workspace.cancel(); return; }
    if (busy) return;
    if (info.return || key === 'a') { void workspace.analyze(); return; }
    const nextPrompt = PROMPT_KEYS.get(key);
    if (nextPrompt) { setInput(''); setPrompt(nextPrompt); return; }
    if (key === '1') setTab('pairs');
    if (key === '2') setTab('profiles');
    if (key === '3') setTab('coverage');
    if (key === '4') setTab('comparison');
    if (info.rightArrow || key === 'l') setPage(Math.min(currentPage + 1, pageCount - 1));
    if (info.leftArrow || key === 'h') setPage(Math.max(0, currentPage - 1));
    if (info.downArrow || key === 'j') setTaxon(Math.min(taxon + 1, (factors?.profiles.length ?? 1) - 1));
    if (info.upArrow || key === 'k') setTaxon(Math.max(0, taxon - 1));
  });
  const submit = (value: string) => {
    const action = prompt;
    setPrompt(null); setInput('');
    if (!action) return;
    if (action === 'parameters') workspace.setParameters(value);
    else if (action === 'comparison') void workspace.compare(value);
    else if (action === 'open') void workspace.load(value);
    else if (action === 'metadata') void workspace.attachMetadata(value);
    else void workspace.save(value, action === 'export dataset' ? 'dataset' : 'analysis');
  };
  const changed = !comparison && record && options && (Object.entries(options).some(([key, value]) => record.parameters[key] !== value) ||
    Object.keys(record.parameters).some(key => !Object.hasOwn(options, key)));
  const title = useMemo(() => accepted ? safe(accepted.dataset.name) : 'No dataset loaded', [accepted]);

  return <Box flexDirection="column" width={width} borderStyle="round" paddingX={1}>
    <Text bold>LOCAL ABUNDANCE WORKSPACE</Text>
    <Text wrap="truncate-end">{title}</Text>
    <Text wrap="truncate-end">{accepted ? `${accepted.dataset.table.taxa.length} taxa × ${accepted.dataset.table.samples.length} samples · ${accepted.dataset.units} · ${accepted.dataset.metadata.length} metadata records · ${accepted.dataset.source.kind === 'demo' ? 'SYNTHETIC EXAMPLE' : 'USER-SUPPLIED DATA'}` : 'Open a CSV/TSV, dataset JSON or saved analysis. No catalog required.'}</Text>
    <Text wrap="truncate-end" color={error ? 'red' : busy ? 'yellow' : undefined}>{safe(error ?? (busy ? phase : notice ?? 'Ready'))}</Text>
    <Text wrap="truncate-end">{record ? `Accepted result: ${record.resultId}` : 'No accepted analysis yet.'}</Text>
    <Text wrap="truncate-end">{options ? `Draft: seed=${options.seed}, pseudocount=${options.pseudocount}, factors=${options.numNiches}, permutations=${options.permutations}, block=${safe(options.permutationBlock ?? 'unrestricted')}` : 'Parameters become available after loading.'}</Text>
    <Text color={changed ? 'yellow' : undefined}>{changed ? 'Unsubmitted parameter edits. Exports still contain the previous accepted result.' : comparison ? 'Accepted community comparison. CLR parameter draft above is separate; exports retain this comparison.' : 'Exploratory CLR associations and NMF factors, not ecological interactions.'}</Text>
    {prompt ? <Box flexDirection="column"><Text>{PROMPTS[prompt]} (Enter accepts, Esc cancels)</Text>
      <TextInput value={input} onChange={value => setInput(safe(value).slice(0, 8192))} onSubmit={submit} />
    </Box> : <>
      <Text>[o] Open/verify  [m] Metadata  [p] CLR parameters  [Enter/a] CLR/NMF  [g] Compare communities</Text>
      <Text>[e] Export result  [d] Export dataset  [c] Cancel  [q] Quit</Text>
    </>}
    <Text>[1] Pair statistics  [2] Taxon factors/habitats  [3] Source/coverage  [4] Communities</Text>
    {tab === 'pairs' ? <>
      <Text>Pairs {pairs.length ? currentPage + 1 : 0}/{pairs.length ? pageCount : 0} · ←/→ or h/l</Text>
      {pairs.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map((pair, i) => <Text key={i} wrap="truncate-end">
        {safe(pair.source)} / {safe(pair.target)} · r={pair.correlation.toPrecision(4)} p={pair.pvalue.toPrecision(4)} BH={pair.qvalue.toPrecision(4)}
      </Text>)}
      {!pairs.length && <Text>No tested nonconstant pairs. Load data and run an analysis.</Text>}
    </> : tab === 'profiles' ? <>
      <Text wrap="truncate-end">Taxon {profile ? taxon + 1 : 0}/{factors?.profiles.length ?? 0} · ↑/↓ or j/k · {profile ? safe(profile.taxon) : 'No analysis'}</Text>
      <Text wrap="truncate-end">{profile ? profile.factorWeights.map((x, i) => `F${i + 1}=${(x * 100).toFixed(2)}%`).join(' ') : 'No factor memberships available.'}</Text>
      <Text wrap="truncate-end">Descriptive memberships, not probabilities. Residual: {factors?.nmf.error.toPrecision(6) ?? '—'}</Text>
      {profile?.habitats.slice(0, pageSize).map(h => <Text key={h.habitat} wrap="truncate-end">{safe(h.habitat)} · n={h.samples} · mean={(100 * h.meanRelativeAbundance).toFixed(4)}%</Text>)}
      {!!profile && profile.habitats.length === 0 && <Text>No matching habitat metadata.</Text>}
      {!!profile && profile.habitats.length > pageSize && <Text>More habitat groups are available in the complete exported record.</Text>}
    </> : tab === 'comparison' ? <>
      <Text>Community comparison {currentPage + 1}/{pageCount} · ←/→ or h/l</Text>
      {Array.from({ length: Math.max(0, Math.min(pageSize, comparisonLength - currentPage * pageSize)) }, (_, i) =>
        <Text key={i} wrap="truncate-end">{safe(comparisonLine(currentPage * pageSize + i))}</Text>)}
      {!comparison && <Text>Press g to compare communities or open a saved community comparison.</Text>}
    </> : <>
      <Text>Source/coverage {currentPage + 1}/{pageCount} · ←/→ or h/l</Text>
      {sourceLines.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map((line, i) =>
        <Text key={i} wrap="truncate-end">{safe(line)}</Text>)}
      {!accepted && <Text>Load a dataset to inspect its source and observation coverage.</Text>}
    </>}
    {coverage && <Text wrap="truncate-end">Retained {coverage.taxa.length} taxa/{coverage.samples.length} samples; {coverage.diagnostics.permutationMode} test; {coverage.diagnostics.constantTaxa.length} constant trajectories excluded.</Text>}
  </Box>;
}

function AbundanceShell(props: { workspace: AbundanceWorkspace; initialPath?: string }): React.ReactElement {
  const { stdout } = useStdout(), { exit } = useApp();
  const { columns, rows } = readTerminalSize(stdout);
  const small = typeof columns === 'number' && typeof rows === 'number' &&
    (columns < MIN_COLUMNS || rows < MIN_ROWS);
  useInput((input, key) => { if (small && (input === 'q' || key.ctrl && input === 'c')) exit(); });
  return <TerminalSizeGate><AbundanceView {...props} /></TerminalSizeGate>;
}

export async function launchAbundanceView(args: string[]): Promise<void> {
  if (args.length > 1 || args[0]?.startsWith('-') && args[0] !== '--help') throw new Error('Usage: phage-explorer abundance view [INPUT]');
  if (args[0] === '--help') { process.stdout.write('Usage: phage-explorer abundance view [INPUT]\nOpen data or a saved analysis, edit parameters, run, cancel, inspect and export without a catalog.\n'); return; }
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Interactive view requires a terminal. Use abundance inspect/analyze/replay for pipes.');
  const workspace = new AbundanceWorkspace();
  const instance = render(<AbundanceShell workspace={workspace} initialPath={args[0]} />,
    { exitOnCtrlC: false, patchConsole: false });
  const interrupt = () => { if (workspace.getSnapshot().busy) workspace.cancel(); else instance.unmount(); };
  process.on('SIGINT', interrupt);
  try { await instance.waitUntilExit(); }
  finally { process.off('SIGINT', interrupt); workspace.deactivate(); }
}
