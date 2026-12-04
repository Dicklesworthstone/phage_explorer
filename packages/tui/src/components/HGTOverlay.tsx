import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useInput, useStdout } from 'ink';
import TextInput from 'ink-text-input';
import { usePhageStore } from '@phage-explorer/state';
import { parseAnalysisRecord, serializeAnalysisRecord, type SelectedCdsSource, type MosaicDataset } from '@phage-explorer/core';
import { COMPOSITION_ISLAND_METHOD, validateCompositionIslandInput, serializeCompositionIslandInput, resolveHGTOptions,
  exportCompositionIslandsTsv, compositionIslandResultFromRecord, type CompositionIslandInput, type CompositionIslandExperiment, type ResolvedHGTOptions } from '@phage-explorer/comparison';
import { runTerminalResearchWorker, writeNewOutput } from '../../../../scripts/research-workflow';
import { terminalGenomeLabel, terminalGenomePath } from '../local-genome-session';
import { readTerminalSize } from './terminal-size';

/** Capture complete bases and matching annotations; never use the viewport or
 * silently substitute a reference panel that belongs to another selection.
 */
export async function captureCompositionIslandSource(source: SelectedCdsSource, referenceDataset: MosaicDataset | null,
  signal: AbortSignal): Promise<CompositionIslandInput> {
  signal.throwIfAborted();
  const phage = source.phage, sequence = source.sequence;
  if (!sequence.length || phage.genomeLength !== sequence.length || !/^[ACGTRYSWKMBDHVN]+$/i.test(sequence)) throw new Error('A complete matching genome sequence is required for composition-island evidence.');
  const dataset: MosaicDataset = referenceDataset ? structuredClone(referenceDataset) : {
    format: 'phage-explorer-mosaic-dataset', version: 1, name: 'Selected complete genome; no reference panel supplied',
    query: { id: `phage-${phage.id}`, label: `${phage.name || 'Phage'} #${phage.id}`, accession: phage.accession || null,
      sequence, source: phage.localGenome ? 'local' : 'catalog', sourceDescription: phage.localGenome ? 'Private accepted genome in the current repository' : 'Accepted genome in the current catalogue',
      sourceReference: phage.localGenome || !phage.accession ? null : `https://www.ncbi.nlm.nih.gov/nuccore/${encodeURIComponent(phage.accession)}`,
      sourceLicense: null, sourceStart: 0, sourceLength: sequence.length }, references: [], excludedReferences: [],
  };
  if (dataset.query.id !== `phage-${phage.id}` || dataset.query.accession !== (phage.accession || null)
    || dataset.query.sequence !== sequence || dataset.query.sourceStart !== 0 || dataset.query.sourceLength !== sequence.length) {
    throw new Error('Reference panel belongs to a different complete query. Wait for the current selection to finish loading.');
  }
  const input = validateCompositionIslandInput({ format: 'phage-explorer-composition-islands', version: 1, dataset, genes: structuredClone(phage.genes) });
  if (phage.localGenome) {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sequence.toUpperCase()));
    signal.throwIfAborted();
    if (Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('') !== phage.localGenome.sequenceSha256) throw new Error('The private genome fingerprint does not match the accepted sequence.');
  }
  return input;
}
export async function prepareCompositionIslands(source: SelectedCdsSource, referenceDataset: MosaicDataset | null,
  options: ResolvedHGTOptions, signal: AbortSignal): Promise<CompositionIslandExperiment> {
  const input = await captureCompositionIslandSource(source, referenceDataset, signal);
  signal.throwIfAborted();
  const reply = await runTerminalResearchWorker({ type: 'analyze-hgt', content: serializeCompositionIslandInput(input), options }, signal);
  signal.throwIfAborted();
  if (reply.type !== 'hgt-analyzed') throw new Error('Unexpected composition-island worker result.');
  const record = await parseAnalysisRecord(reply.recordJson, { methodId: COMPOSITION_ISLAND_METHOD.id, methodVersion: COMPOSITION_ISLAND_METHOD.version });
  signal.throwIfAborted();
  return { input: validateCompositionIslandInput(record.inputs[0].data), options: resolveHGTOptions(record.parameters), result: compositionIslandResultFromRecord(record), record };
}
const tabs = ['Regions', 'Windows', 'References', 'Features', 'Coverage'] as const;
const format = (value: number | null) => value === null ? 'unavailable' : value.toFixed(6);
function wrap(values: string[], width: number): string[] {
  return values.flatMap(value => {
    const safe = terminalGenomeLabel(value), points = Array.from(safe), step = /[^ -~]/.test(safe) ? Math.max(1, Math.floor(width / 2)) : width;
    if (!points.length) return [''];
    const lines: string[] = []; for (let index = 0; index < points.length; index += step) lines.push(points.slice(index, index + step).join('')); return lines;
  });
}
export function compositionIslandLines(experiment: CompositionIslandExperiment, tab: number, width: number): string[] {
  const { result, input, options, record } = experiment, { dataset } = input;
  if (tab === 1) return wrap([
    'All intervals are 0-based, end-exclusive. GC counts use resolved A/C/G/T only.',
    `Window GC mean=${format(result.diagnostics.meanWindowGC)}%; population SD=${format(result.diagnostics.windowGCStandardDeviation)}`,
    ...result.windows.map((window, index) => `${index}: [${window.start},${window.end}) GC ${window.gcBases}/${window.resolvedBases} = ${format(window.gc)}%; z=${format(window.zScore)}; ${window.aboveThreshold ? 'selected' : 'not selected'}`),
  ], width);
  if (tab === 2) return wrap([
    'Every usable reference comparison, including zeros. Jaccard=shared/union of distinct canonical words.',
    ...result.islands.flatMap((region, index) => [`Region ${index + 1} [${region.start},${region.end})`,
      ...region.referenceMatches.map(reference => `${reference.label}: shared=${reference.sharedKmers}; query=${reference.queryDistinctKmers}; reference=${reference.referenceDistinctKmers}; J=${format(reference.jaccard)}; containment query=${format(reference.queryContainment)} reference=${format(reference.referenceContainment)}`),
      ...(region.referenceMatches.length ? [] : ['No comparable query/reference k-mers.'])]),
  ], width);
  if (tab === 3) return wrap([
    'Actual half-open overlaps of annotation parts; joined gaps are excluded.',
    ...result.islands.flatMap((region, index) => [`Region ${index + 1}: ${region.features.length} overlapping features`,
      ...region.features.map(feature => `${feature.name} (${feature.geneId}): ${feature.product || 'unannotated product'}; ${feature.segments.map(part => `[${part.start},${part.end})`).join(', ')}`),
      `Annotation text hints: ${region.annotationHints.join('; ') || 'none'} (not validated function or mechanism).`]),
    ...result.diagnostics.excludedFeatures.map(feature => `Excluded feature ${feature.geneId}: ${feature.reason}`),
  ], width);
  if (tab === 4) return wrap([
    `Input: ${dataset.name}`, `Method: ${record.method.id}/${record.method.version}`, `Input SHA-256: ${record.inputs[0].sha256}`, `Result: ${record.resultId}`,
    `Settings: window=${options.window}; step=${options.step}; |z|=${options.zThreshold}; resolved>=${options.minValidRatio}; k=${options.k}; J>=${options.minSimilarity}`,
    ...[dataset.query, ...dataset.references].map(source => `${source.label} (${source.source}, ${source.accession || 'no accession'}): [${source.sourceStart},${source.sourceStart + source.sequence.length})/${source.sourceLength}; omitted=${source.sourceLength - source.sequence.length}. ${source.sourceDescription}`),
    ...dataset.excludedReferences.map(reference => `Excluded ${reference.label}: ${reference.reason}`),
    ...result.referencePanel.excluded.map(reference => `Unusable ${reference.label}: ${reference.reason}`),
    ...result.diagnostics.warnings,
  ], width);
  return wrap([
    `Genome GC ${format(result.genomeGC)}% (${result.genomeGCBases}/${result.resolvedBases} resolved bases).`,
    `${result.diagnostics.validWindows}/${result.windows.length} usable windows; ${result.islands.length} candidate regions; ${result.referencePanel.usable}/${result.referencePanel.supplied} usable references.`,
    ...(!result.islands.length ? [result.diagnostics.validWindows ? 'No windows exceeded these thresholds; this does not show that transfer is absent.' : 'GC evidence unavailable: no windows meet the resolved-base requirement.'] : []),
    ...result.islands.flatMap((region, index) => [
      `${index + 1}. [${region.start},${region.end}) ${region.end - region.start} bp; GC=${format(region.gc)}%; delta=${format(region.gcDelta)} percentage points; max|z|=${format(region.maxAbsZ)}`,
      `   Actual union counts ${region.gcBases}/${region.resolvedBases}; ${region.supportingWindows.length} selected windows; ${region.distinctKmers} distinct ${options.k}-mers.`,
      `   ${region.referenceStatus}: ${region.closestReference || (region.tiedReferences.length ? 'equal scores: ' + region.tiedReferences.join(', ') : 'no supported reference assignment')}`,
    ]),
    'Composition and similarity are candidate evidence, not transfer events, donors, direction, mechanism or age.',
  ], width);
}
interface Accepted { source: SelectedCdsSource; referenceDataset: MosaicDataset | null; experiment: CompositionIslandExperiment }
export function HGTOverlay({ source, referenceDataset, isCurrentSource, onClose, prepare = prepareCompositionIslands }: {
  source: SelectedCdsSource | null; referenceDataset: MosaicDataset | null; isCurrentSource: (source: SelectedCdsSource) => boolean;
  onClose: () => void; prepare?: typeof prepareCompositionIslands;
}): React.ReactElement {
  const colors = usePhageStore(state => state.currentTheme.colors), { stdout } = useStdout();
  const [size, setSize] = useState(() => readTerminalSize(stdout)), [accepted, setAccepted] = useState<Accepted | null>(null);
  const [options, setOptions] = useState(() => resolveHGTOptions()), [retry, setRetry] = useState(0), [tab, setTab] = useState(0), [line, setLine] = useState(0);
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState<string | null>(null), [form, setForm] = useState<'json' | 'tsv' | 'input' | 'parameters' | null>(null), [text, setText] = useState('');
  const operation = useRef<AbortController | null>(null), saving = useRef(false);
  const current = useRef({ source, referenceDataset, isCurrentSource, accepted }); current.current = { source, referenceDataset, isCurrentSource, accepted };
  const sourceAvailable = source !== null && isCurrentSource(source);
  const owns = (expected: SelectedCdsSource, panel: MosaicDataset | null, experiment?: CompositionIslandExperiment) => {
    const live = current.current;
    return live.source === expected && live.referenceDataset === panel && live.isCurrentSource(expected)
      && (experiment === undefined || live.accepted?.source === expected && live.accepted.referenceDataset === panel && live.accepted.experiment === experiment);
  };
  const experiment = sourceAvailable && accepted?.source === source && accepted.referenceDataset === referenceDataset ? accepted.experiment : null;
  useEffect(() => { const resize = () => setSize(readTerminalSize(stdout)); stdout.on?.('resize', resize); return () => { stdout.off?.('resize', resize); }; }, [stdout]);
  useLayoutEffect(() => {
    operation.current?.abort(); saving.current = false; setForm(null); setText(''); setNotice(null); setLine(0);
    const controller = new AbortController(); operation.current = controller;
    if (!source || !isCurrentSource(source)) { setAccepted(null); setBusy(false); return () => controller.abort(); }
    setBusy(true);
    void prepare(source, referenceDataset, options, controller.signal).then(value => {
      if (!controller.signal.aborted && owns(source, referenceDataset)) setAccepted({ source, referenceDataset, experiment: value });
    }).catch(cause => { if (!controller.signal.aborted && owns(source, referenceDataset)) setNotice(terminalGenomeLabel(cause instanceof Error ? cause.message : String(cause))); })
      .finally(() => { if (operation.current === controller) { operation.current = null; setBusy(false); } });
    return () => { controller.abort(); operation.current?.abort(); operation.current = null; };
  }, [source, referenceDataset, isCurrentSource, prepare, options, retry]);
  const width = Math.max(16, (size.columns ?? 80) - 4), pageSize = Math.max(1, (size.rows ?? 24) - 10);
  const lines = useMemo(() => experiment ? compositionIslandLines(experiment, tab, width) : [], [experiment, tab, width]);
  const start = Math.max(0, Math.min(line, Math.max(0, lines.length - pageSize)));
  const submit = async () => {
    if (form === 'parameters') {
      try {
        const values = text.trim().split(/\s+/).map(Number);
        if (values.length !== 7) throw new Error('Enter seven numeric settings in the displayed order.');
        const [window, step, zThreshold, minValidRatio, k, minSimilarity, topN] = values;
        setOptions(resolveHGTOptions({ window, step, zThreshold, minValidRatio, k, minSimilarity, topN })); setForm(null); setNotice(null);
      } catch (cause) { setNotice(terminalGenomeLabel(cause instanceof Error ? cause.message : String(cause))); }
      return;
    }
    if (!source || !experiment || !form || operation.current || !owns(source, referenceDataset, experiment)) return;
    const controller = new AbortController(); operation.current = controller; saving.current = true; setBusy(true); setNotice(null);
    try {
      const content = form === 'json' ? serializeAnalysisRecord(experiment.record) : form === 'tsv' ? exportCompositionIslandsTsv(experiment) : serializeCompositionIslandInput(experiment.input);
      await writeNewOutput(terminalGenomePath(text), content, controller.signal);
      if (operation.current === controller && owns(source, referenceDataset, experiment)) { setNotice(`Saved complete composition-island ${form}: ${terminalGenomeLabel(text)}`); setForm(null); setText(''); }
    } catch (cause) { if (operation.current === controller && owns(source, referenceDataset, experiment)) setNotice(terminalGenomeLabel(cause instanceof Error ? cause.message : String(cause))); }
    finally { if (operation.current === controller) { operation.current = null; saving.current = false; setBusy(false); } }
  };
  useInput((input, key) => {
    if (key.escape && operation.current) { operation.current.abort(); operation.current = null; setBusy(false); setForm(null); setNotice(saving.current ? 'Export cancelled; a partial new file may remain.' : 'Calculation cancelled. No partial evidence was accepted.'); saving.current = false; return; }
    if (busy) return;
    if (form) { if (key.escape) { setForm(null); setText(''); setNotice(null); } return; }
    if (key.escape || input === 'q' || input === 'H') { onClose(); return; }
    if (!source || !owns(source, referenceDataset)) return;
    if (input === 'r') { setRetry(value => value + 1); return; }
    if (input === 'p') { setForm('parameters'); setText([options.window, options.step, options.zThreshold, options.minValidRatio, options.k, options.minSimilarity, options.topN].join(' ')); setNotice(null); return; }
    if (key.tab) { setTab(value => (value + (key.shift ? tabs.length - 1 : 1)) % tabs.length); setLine(0); return; }
    if (key.upArrow || key.downArrow || key.pageUp || key.pageDown) { setLine(Math.max(0, Math.min(Math.max(0, lines.length - pageSize), start + (key.pageUp ? -pageSize : key.pageDown ? pageSize : key.upArrow ? -1 : 1)))); return; }
    if (experiment && ['j', 't', 'i'].includes(input)) { setForm(input === 'j' ? 'json' : input === 't' ? 'tsv' : 'input'); setText(''); setNotice(null); }
  });
  return <Box flexDirection="column" borderStyle="round" borderColor={colors.borderLight} paddingX={1} width={size.columns ?? 80}>
    <Text bold color={colors.accent}>COMPOSITION ISLANDS & REFERENCE EVIDENCE</Text>
    <Text wrap="truncate-end">{sourceAvailable ? terminalGenomeLabel(source.phage.name) + ' · ' + terminalGenomeLabel(source.phage.accession) : 'Waiting for the complete accepted genome selection.'}</Text>
    {!sourceAvailable ? <Text>Analysis and exports are unavailable while the genome selection changes.</Text> : busy ? <>
      <Text>{saving.current ? 'Saving complete evidence…' : 'Computing from captured full sequence, annotations and reference panel…'}</Text><Text>Esc cancels. No partial calculation is accepted.</Text>
    </> : form ? <>
      <Text>{form === 'parameters' ? 'Settings: window step |z| min-resolved k min-Jaccard display-topN' : `New composition-island ${form.toUpperCase()} destination:`}</Text>
      <TextInput value={text} onChange={value => { if (value.length <= 4096) setText(value); }} onSubmit={() => void submit()} />
      <Text>{form === 'parameters' ? 'Enter validates and recalculates; Esc cancels.' : 'Literal path; ~/ supported. Enter saves; existing files never overwritten.'}</Text>
    </> : experiment ? <>
      <Text color={colors.accent}>{tabs.map((label, index) => index === tab ? `[${label}]` : label).join(' · ')}</Text>
      <Box flexDirection="column" height={pageSize}>{lines.slice(start, start + pageSize).map((value, index) => <Text key={start + index} wrap="truncate-end">{value || ' '}</Text>)}</Box>
      <Text color={colors.textDim}>Lines {lines.length ? start + 1 : 0}–{Math.min(lines.length, start + pageSize)} / {lines.length}; every row retained in exports.</Text>
    </> : <Text>Evidence unavailable. Review the reason below; R retries, P changes settings.</Text>}
    {notice && <Text wrap="truncate-end" color={colors.warning}>{notice}</Text>}
    {!form && !busy && <><Text wrap="truncate-end">Tab: section · Arrows/PgUp/PgDn: scroll · P: parameters · R: rerun</Text><Text wrap="truncate-end">J: experiment JSON · T: complete TSV · I: input JSON · Esc: return</Text></>}
  </Box>;
}
