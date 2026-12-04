import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Box, Text, useInput, useStdout } from 'ink';
import TextInput from 'ink-text-input';
import { usePhageStore } from '@phage-explorer/state';
import { parseAnalysisRecord, serializeAnalysisRecord, resolveGenomeTopology, type AnalysisRecord,
  type SelectedCdsSource } from '@phage-explorer/core';
import { EXACT_REPEAT_METHOD, resolveExactRepeatOptions, validateExactRepeatSourceTopology,
  exactRepeatArmSegments, exportExactRepeatPairsTsv, type ExactRepeatOptions, type ExactRepeatScan } from '../../../core/src/analysis/exact-repeat-pairs';
import { runTerminalResearchWorker, readInput, writeNewOutput } from '../../../../scripts/research-workflow';
import type { TerminalExactRepeatSource } from '../research-replay.worker';
import { terminalGenomeLabel, terminalGenomePath } from '../local-genome-session';
import { readTerminalSize } from './terminal-size';

type Settings = Required<ExactRepeatOptions>;
type Form = 'armLength' | 'maxGap' | 'maxPairs' | 'json' | 'tsv' | 'import';
interface Accepted { source: SelectedCdsSource; record: AnalysisRecord; scan: ExactRepeatScan }
const tabs = ['Pairs', 'Coverage', 'Identity'] as const;
const defaults = (source: SelectedCdsSource | null): Settings => ({
  armLength: 8, maxGap: 5000, maxPairs: 2000,
  topology: source && resolveGenomeTopology(source.phage) === 'circular' ? 'circular' : 'linear',
});
const settingsFor = (record: AnalysisRecord): Settings => {
  const options = resolveExactRepeatOptions(record.parameters as ExactRepeatOptions);
  return { ...options, topology: options.topology ?? 'linear' };
};
const sameSettings = (a: Settings, b: Settings) => a.armLength === b.armLength && a.maxGap === b.maxGap
  && a.maxPairs === b.maxPairs && a.topology === b.topology;

/** Capture the loader's complete sequence, including its private fingerprint.
 * Viewport bases and old numeric genome IDs never stand in for this source. */
export async function captureRepeatSource(source: SelectedCdsSource, signal: AbortSignal): Promise<TerminalExactRepeatSource> {
  signal.throwIfAborted();
  if (!source.sequence.length || source.sequence.length !== source.phage.genomeLength
    || source.sequence.length > 5000000 || /[^ACGTRYSWKMBDHVN]/i.test(source.sequence)) {
    throw new Error('Exact repeats require the complete accepted 1–5,000,000-base IUPAC DNA genome.');
  }
  const sequence = source.sequence, phage = source.phage;
  if (phage.localGenome) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sequence.toUpperCase()));
    const digest = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
    signal.throwIfAborted();
    if (phage.localGenome.sequenceSha256 !== digest) throw new Error('The local genome fingerprint differs from its accepted sequence.');
  }
  return { sequence, accession: phage.accession, source: phage.localGenome ? 'local' : 'catalog', topology: resolveGenomeTopology(phage) };
}
function acceptedRecord(source: SelectedCdsSource, record: AnalysisRecord): Accepted {
  const input = record.inputs[0];
  if (record.method.id !== EXACT_REPEAT_METHOD.id || !['1', '2'].includes(record.method.version)
    || record.inputs.length !== 1 || input.id !== 'sequence' || input.data !== source.sequence
    || input.accession !== source.phage.accession || input.source !== (source.phage.localGenome ? 'local' : 'catalog')) {
    throw new Error('Saved repeat evidence does not match the complete selected genome and source identity.');
  }
  validateExactRepeatSourceTopology(resolveGenomeTopology(source.phage), settingsFor(record));
  return { source, record, scan: { pairs: record.fields.pairs.value as unknown as ExactRepeatScan['pairs'],
    search: record.fields.search.value as unknown as ExactRepeatScan['search'] } };
}
function wrap(values: string[], width: number): string[] {
  return values.flatMap(value => {
    const text = terminalGenomeLabel(value), points = Array.from(text);
    const count = /[^ -~]/.test(text) ? Math.max(1, Math.floor(width / 2)) : width;
    return Array.from({ length: Math.max(1, Math.ceil(points.length / count)) }, (_, i) => points.slice(i * count, (i + 1) * count).join(''));
  });
}
const armLabel = (n: number, start: number, end: number) => exactRepeatArmSegments(n, start, end)
  .map(span => String(span.start + 1) + '-' + span.end).join(' + ');
const armSequence = (sequence: string, start: number, end: number) => exactRepeatArmSegments(sequence.length, start, end)
  .map(span => sequence.slice(span.start, span.end)).join('');
const settingsText = (settings: Settings) => 'arm=' + settings.armLength + ' gap<=' + settings.maxGap + ' limit=' + settings.maxPairs + ' ' + settings.topology;

export function RepeatOverlay({ source, isCurrentSource, onClose, execute = runTerminalResearchWorker }: {
  source: SelectedCdsSource | null; isCurrentSource: (source: SelectedCdsSource) => boolean; onClose: () => void;
  execute?: typeof runTerminalResearchWorker;
}): React.ReactElement {
  const colors = usePhageStore(state => state.currentTheme.colors), { stdout } = useStdout();
  const [size, setSize] = useState(() => readTerminalSize(stdout));
  const [draft, setDraft] = useState<Settings>(() => defaults(source));
  const [accepted, setAccepted] = useState<Accepted | null>(null);
  const [busy, setBusy] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState<Form | null>(null), [value, setValue] = useState('');
  const [tab, setTab] = useState(0), [selected, setSelected] = useState(0), [line, setLine] = useState(0), [arm, setArm] = useState(0);
  const operation = useRef<AbortController | null>(null);
  const current = useRef({ source, accepted, isCurrentSource }); current.current = { source, accepted, isCurrentSource };
  const owns = (captured: SelectedCdsSource, result?: Accepted) => current.current.source === captured
    && current.current.isCurrentSource(captured) && (!result || current.current.accepted === result);
  const available = !!source && isCurrentSource(source);
  const result = available && accepted?.source === source ? accepted : null;
  const width = Math.max(20, (size.columns ?? 80) - 4), pageSize = Math.max(1, (size.rows ?? 24) - 14);
  useEffect(() => {
    const resize = () => setSize(readTerminalSize(stdout));
    stdout.on?.('resize', resize); return () => { stdout.off?.('resize', resize); };
  }, [stdout]);

  const run = async (captured: SelectedCdsSource, settings: Settings, savedPath?: string) => {
    operation.current?.abort();
    const controller = new AbortController(); operation.current = controller;
    setBusy(savedPath ? 'Replaying saved experiment in an isolated worker…' : 'Scanning complete genome in an isolated worker…');
    setNotice(null);
    try {
      const capturedSource = await captureRepeatSource(captured, controller.signal);
      if (!owns(captured)) return;
      if (!savedPath) validateExactRepeatSourceTopology(capturedSource.topology, settings);
      const response = savedPath
        ? await execute({ type: 'replay-experiment', content: await readInput(terminalGenomePath(savedPath), controller.signal, 10 * 1024 * 1024, true),
          outputFormat: 'json' }, controller.signal)
        : await execute({ type: 'analyze-exact-repeat-source', content: JSON.stringify(capturedSource), options: settings }, controller.signal);
      const content = response.type === 'exact-repeats-analyzed' ? response.recordJson
        : response.type === 'experiment-replayed' ? response.exportText : null;
      if (!content) throw new Error('Exact repeat worker did not return complete evidence.');
      const record = await parseAnalysisRecord(content), replacement = acceptedRecord(captured, record);
      if (operation.current === controller && !controller.signal.aborted && owns(captured)) {
        setAccepted(replacement); setDraft(settingsFor(record)); setSelected(0); setLine(0); setTab(0);
        setForm(null); setValue('');
        setNotice(savedPath ? 'Saved repeat experiment freshly replayed against the selected source.' : null);
      }
    } catch (cause) {
      if (operation.current === controller && !controller.signal.aborted && owns(captured)) {
        setNotice(terminalGenomeLabel(cause instanceof Error ? cause.message : String(cause)));
      }
    } finally {
      if (operation.current === controller) { operation.current = null; setBusy(null); }
    }
  };
  useLayoutEffect(() => {
    operation.current?.abort(); operation.current = null;
    setAccepted(null); setNotice(null); setBusy(null); setForm(null); setValue(''); setTab(0); setLine(0); setSelected(0); setArm(0);
    const initial = defaults(source); setDraft(initial);
    if (source && isCurrentSource(source)) void run(source, initial);
    return () => { operation.current?.abort(); operation.current = null; };
  // The run closure is owned by these source/executor identities.
  }, [source, isCurrentSource, execute]);

  const submit = async () => {
    if (!form || !source || !owns(source) || operation.current) return;
    if (form === 'import') {
      if (!value.trim()) { setNotice('Enter the saved experiment path.'); return; }
      await run(source, draft, value); return;
    }
    if (form === 'armLength' || form === 'maxGap' || form === 'maxPairs') {
      try {
        if (!/^\d+$/.test(value.trim())) throw new Error('Enter a whole nonnegative number.');
        const next = { ...draft, [form]: Number(value.trim()) }; resolveExactRepeatOptions(next);
        setDraft(next); setForm(null); setValue(''); setNotice('Draft changed. Space runs it; accepted evidence is unchanged.');
      } catch (cause) { setNotice(cause instanceof Error ? cause.message : String(cause)); }
      return;
    }
    if (!result || !owns(source, result)) return;
    const kind = form, path = value, captured = source, capturedResult = result;
    const controller = new AbortController(); operation.current = controller; setBusy('Saving complete accepted repeat evidence…'); setNotice(null);
    try {
      const content = kind === 'json' ? serializeAnalysisRecord(capturedResult.record) + '\n' : exportExactRepeatPairsTsv(capturedResult.record);
      const destination = terminalGenomePath(path);
      if (!owns(captured, capturedResult)) throw new Error('The selected repeat source changed.');
      await writeNewOutput(destination, content, controller.signal);
      if (operation.current === controller && owns(captured, capturedResult)) {
        setForm(null); setValue(''); setNotice('Saved complete repeat ' + kind.toUpperCase() + ': ' + terminalGenomeLabel(path));
      }
    } catch (cause) {
      if (operation.current === controller && owns(captured, capturedResult)) setNotice(terminalGenomeLabel(cause instanceof Error ? cause.message : String(cause)));
    } finally { if (operation.current === controller) { operation.current = null; setBusy(null); } }
  };

  const scan = result?.scan, pair = scan?.pairs[selected];
  const text = result && tab !== 0 ? wrap(tab === 1 ? [
    'Complete means all fixed-length non-overlapping pairs within the accepted gap and topology settings.',
    'Search complete: ' + scan!.search.complete + '; retained pairs: ' + scan!.pairs.length,
    'Resolved bases: ' + scan!.search.resolvedBases + '/' + scan!.search.sequenceLength,
    'Right starts visited: ' + scan!.search.rightStartsVisited + '; stopped at (0-based): ' + (scan!.search.stoppedAtRightStart ?? 'not stopped'),
    'Compared bases: ' + scan!.search.comparedBases + '/' + scan!.search.comparisonBudget,
    ...(pair ? ['Selected left arm: ' + armSequence(source!.sequence, pair.leftStart, pair.leftEnd),
      'Selected right arm (genomic forward): ' + armSequence(source!.sequence, pair.rightStart, pair.rightEnd)] : []),
    ...result.record.fields.search.limitations,
  ] : [
    'Method: ' + result.record.method.id + ' v' + result.record.method.version,
    'Input SHA-256: ' + result.record.inputs[0].sha256, 'Result: ' + result.record.resultId,
    'Source kind: ' + result.record.inputs[0].source + '; accession: ' + result.record.inputs[0].accession,
    'Declared genome topology: ' + resolveGenomeTopology(result.source.phage),
    'Accepted settings: ' + JSON.stringify(settingsFor(result.record)),
    'Genome bases and settings are embedded in JSON. Replay recomputes every pair and coverage field.',
    'TSV exports all retained pairs, coordinates, parameters and completeness, independently of this page.',
  ], width) : [];
  const scroll = Math.max(0, Math.min(line, Math.max(0, text.length - pageSize)));
  const first = Math.floor(selected / Math.max(1, pageSize - 3)) * Math.max(1, pageSize - 3);
  useInput((input, key) => {
    if (operation.current) {
      if (key.escape || input.toLowerCase() === 'x') {
        operation.current.abort(); operation.current = null; setBusy(null);
        setNotice('Operation cancelled. Accepted evidence is unchanged; a partial new export file may remain.');
        if (key.escape) { setForm(null); setValue(''); }
      }
      return;
    }
    if (form) { if (key.escape) { setForm(null); setValue(''); setNotice(null); } return; }
    if (key.escape || input.toLowerCase() === 'r' || input.toLowerCase() === 'q') { onClose(); return; }
    if (!source || !owns(source)) return;
    if (input === ' ') { void run(source, draft); return; }
    if (key.tab) { setTab(old => (old + (key.shift ? tabs.length - 1 : 1)) % tabs.length); setLine(0); return; }
    const lower = input.toLowerCase();
    if (['a', 'g', 'l', 'j', 't', 'i'].includes(lower)) {
      const mode: Form = lower === 'a' ? 'armLength' : lower === 'g' ? 'maxGap' : lower === 'l' ? 'maxPairs'
        : lower === 'j' ? 'json' : lower === 't' ? 'tsv' : 'import';
      if ((mode === 'json' || mode === 'tsv') && !result) return;
      setForm(mode); setValue(''); setNotice(null); return;
    }
    if (lower === 'c') {
      const next = { ...draft, topology: draft.topology === 'linear' ? 'circular' as const : 'linear' as const };
      try { validateExactRepeatSourceTopology(resolveGenomeTopology(source.phage), next); setDraft(next);
        setNotice('Draft topology changed. Space runs it; circular asserts a complete molecule.'); }
      catch (cause) { setNotice(cause instanceof Error ? cause.message : String(cause)); }
      return;
    }
    if (tab === 0 && (key.leftArrow || key.rightArrow)) { setArm(key.leftArrow ? 0 : 1); return; }
    if (key.return && tab === 0 && pair && result && owns(source, result)) {
      const state = usePhageStore.getState(); state.setViewMode('dna');
      state.setScrollPosition(arm === 0 ? pair.leftStart : pair.rightStart); onClose(); return;
    }
    if (key.upArrow || key.downArrow || key.pageUp || key.pageDown) {
      const delta = key.pageUp ? -pageSize : key.pageDown ? pageSize : key.upArrow ? -1 : 1;
      if (tab === 0) setSelected(previous => Math.max(0, Math.min(Math.max(0, (scan?.pairs.length ?? 0) - 1), previous + delta)));
      else setLine(previous => Math.max(0, Math.min(Math.max(0, text.length - pageSize), previous + delta)));
    }
  });
  return <Box flexDirection="column" borderStyle="round" borderColor={colors.borderLight} paddingX={1} width={size.columns ?? 80}>
    <Text bold color={colors.accent}>EXACT DIRECT / INVERTED REPEAT PAIRS</Text>
    <Text wrap="truncate-end">{available ? terminalGenomeLabel(source!.phage.name) + ' · ' + terminalGenomeLabel(source!.phage.accession) + ' · ' + source!.sequence.length + ' bp' : 'Waiting for the complete accepted genome selection.'}</Text>
    <Text wrap="truncate-end">Draft: {settingsText(draft)}</Text>
    {result && <Text wrap="truncate-end">Accepted: {settingsText(settingsFor(result.record))}{sameSettings(draft, settingsFor(result.record)) ? '' : ' (draft not applied)'}</Text>}
    {!available ? <Text>Analysis, navigation and export are unavailable while the source changes.</Text> : busy ? <><Text>{busy}</Text><Text>X or Esc cancels; the last accepted result is preserved.</Text></>
      : form ? <>
        <Text bold>{form === 'import' ? 'Saved repeat JSON path:' : form === 'json' || form === 'tsv' ? 'New repeat ' + form.toUpperCase() + ' destination:' : 'Edit ' + form + ':'}</Text>
        <TextInput value={value} onChange={text => { if (text.length <= 4096) setValue(text); }} onSubmit={() => void submit()} />
        <Text>Enter applies; Esc cancels. Export paths must be new files.</Text>
      </> : <>
        <Text color={colors.accent}>{tabs.map((name, index) => tab === index ? '[' + name + ']' : name).join(' · ')}</Text>
        <Box flexDirection="column" height={pageSize}>
          {!result ? <Text>No accepted scan. Space analyzes the complete selected genome.</Text> : tab === 0 ? <>
            <Text wrap="truncate-end">{scan!.pairs.length} pairs · {scan!.search.complete ? 'COMPLETE for accepted settings' : 'TRUNCATED ordered prefix; more pairs exist'}</Text>
            <Text wrap="truncate-end">1-based inclusive arm segments · selected arm: {arm === 0 ? 'left' : 'right'}</Text>
            {scan!.pairs.slice(first, first + Math.max(1, pageSize - 3)).map((hit, i) => <Text key={first + i} wrap="truncate-end" color={selected === first + i ? colors.accent : colors.text}>
              {selected === first + i ? '> ' : '  '}{first + i + 1}. {hit.type} {armLabel(source!.sequence.length, hit.leftStart, hit.leftEnd)} / {armLabel(source!.sequence.length, hit.rightStart, hit.rightEnd)} gap={hit.gap}
            </Text>)}
            {!scan!.pairs.length && <Text>No resolved pairs satisfy these settings. This is not absence of all repeats.</Text>}
            {pair && <Text wrap="truncate-end">Selected DNA: {armSequence(source!.sequence, arm === 0 ? pair.leftStart : pair.rightStart, arm === 0 ? pair.leftEnd : pair.rightEnd)}</Text>}
          </> : text.slice(scroll, scroll + pageSize).map((row, index) => <Text key={scroll + index} wrap="truncate-end">{row || ' '}</Text>)}
        </Box>
        <Text wrap="truncate-end">A arm · G gap · L limit · C topology · Space analyze · X cancel</Text>
        <Text wrap="truncate-end">Tab views · arrows/PgUp/PgDn browse · Left/Right arm · Enter jump</Text>
        <Text wrap="truncate-end">J JSON · T TSV · I replay saved JSON · Esc/R close</Text>
      </>}
    {notice && wrap([notice], width).slice(0, 3).map((row, index) => <Text key={index} color={colors.warning}>{row}</Text>)}
  </Box>;
}
