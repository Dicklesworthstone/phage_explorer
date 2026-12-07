import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useInput, useStdout } from 'ink';
import TextInput from 'ink-text-input';
import { usePhageStore } from '@phage-explorer/state';
import {
  buildGeneStartAlignment, computeSequenceLogo, resolveGenomeTopology,
  GENE_START_LOGO_WINDOW, GENE_START_LOGO_EXCLUSION_LABELS,
  type GeneStartLogoAlignment, type LogoColumn, type SelectedCdsSource,
} from '@phage-explorer/core';
import { writeNewOutput } from '../../../../scripts/research-workflow';
import { terminalGenomeLabel, terminalGenomePath } from '../local-genome-session';
import { readTerminalSize } from './terminal-size';

const bases = ['A', 'C', 'G', 'T'] as const;
const tabs = ['Logo', 'Counts', 'Windows', 'Excluded', 'Identity'] as const;
const { upstream, downstream } = GENE_START_LOGO_WINDOW;
type Counts = Record<(typeof bases)[number], number>;
export interface GeneStartLogoReport {
  source: {
    name: string; accession: string; kind: 'local' | 'catalog'; genomeLength: number;
    genomeSha256: string; annotationsSha256: string; localContentId: string | null;
  };
  alignment: GeneStartLogoAlignment;
  columns: Array<{ offset: number; counts: Counts; resolved: number; unresolved: number; logo: LogoColumn }>;
}

/** Capture the same complete sequence/annotation pair used by the CDS inspector.
 * A viewport, a truncated repository read or a mismatched local source is not an
 * alignment. Clone annotations before the first asynchronous fingerprint read.
 */
export async function prepareGeneStartLogo(source: SelectedCdsSource, signal: AbortSignal): Promise<GeneStartLogoReport> {
  signal.throwIfAborted();
  const sequence = source.sequence.toUpperCase(), phage = source.phage;
  if (!sequence.length || phage.genomeLength !== sequence.length || !/^[ACGTRYSWKMBDHVN]+$/.test(sequence)) {
    throw new Error('A complete matching genome sequence is required for gene-start logos.');
  }
  const genes = structuredClone(phage.genes), topology = resolveGenomeTopology(phage);
  const identity = { name: phage.name, accession: phage.accession, genomeLength: sequence.length,
    kind: phage.localGenome ? 'local' as const : 'catalog' as const, localContentId: phage.localGenome?.contentId ?? null };
  const expectedHash = phage.localGenome?.sequenceSha256;
  const digest = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(text))), byte => byte.toString(16).padStart(2, '0')).join('');
  const [genomeSha256, annotationsSha256] = await Promise.all([digest(sequence), digest(JSON.stringify(genes))]);
  signal.throwIfAborted();
  if (identity.kind === 'local' && expectedHash !== genomeSha256) {
    throw new Error('The local genome fingerprint does not match its accepted sequence.');
  }
  const alignment = buildGeneStartAlignment(sequence, genes, topology);
  const logos = computeSequenceLogo(alignment.windows.map(window => window.sequence), 'dna');
  const columns = logos.map((logo, index) => {
    const counts: Counts = { A: logo.counts.A, C: logo.counts.C, G: logo.counts.G, T: logo.counts.T };
    const resolved = logo.resolved;
    return { offset: index - upstream, counts, resolved, unresolved: alignment.windows.length - resolved, logo };
  });
  signal.throwIfAborted();
  return { source: { ...identity, genomeSha256, annotationsSha256 }, alignment, columns };
}

/** Quote metadata without stripping tabs, newlines or original feature names. */
const tsvCell = (value: string | number | boolean): string => {
  const text = String(value);
  return /[\t\r\n"]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
};
export function geneStartLogoTsv(report: GeneStartLogoReport): string {
  const { source, alignment, columns } = report;
  const rows: Array<Array<string | number | boolean>> = [
    ['# Gene-start DNA logo; shared buildGeneStartAlignment and computeSequenceLogo'],
    ['# source', source.kind, source.name, source.accession],
    ['# genome_length', source.genomeLength], ['# genome_sha256', source.genomeSha256],
    ['# annotations_sha256', source.annotationsSha256], ['# local_content_id', source.localContentId ?? ''],
    ['# topology', alignment.topology], ['# annotated_cds', alignment.totalCds],
    ['# included_windows', alignment.windows.length], ['# excluded_cds', alignment.excluded.length],
    ['# method', 'Distinct exact CDS starts; strand-oriented genomic context [-20,+10); circular wrapping only for declared circular genomes.'],
    ['# information', 'max(0, 2 - Shannon entropy - 3/(2*ln(2)*resolved_count)); heights = information * base frequency.'],
    ['# limits', 'Ambiguous symbols are excluded per column. An initiation-site motif is not measured expression or cross-genome conservation.'],
    ['relative_position', 'resolved_count', 'unresolved_count', 'A_count', 'C_count', 'G_count', 'T_count',
      'information_bits', 'A_bits', 'C_bits', 'G_bits', 'T_bits'],
    ...columns.map(column => [column.offset, column.resolved, column.unresolved, ...bases.map(base => column.counts[base]),
      column.logo.totalBits ?? '', ...bases.map(base => column.logo.totalBits === null ? '' : column.logo.letters.find(letter => letter.char === base)?.height ?? 0)]),
    [], ['# Included windows; anchor is the first coding base, 1-based on the forward genome'],
    ['gene_id', 'name', 'anchor_1based', 'strand', 'genetic_code', 'start_codon', 'wrapped', 'window_5to3'],
    ...alignment.windows.map(window => [window.geneId, window.name, window.anchor + 1, window.strand,
      window.geneticCode, window.startCodon, window.wrapped, window.sequence]),
    [], ['# Excluded CDS'], ['gene_id', 'name', 'reason', 'description'],
    ...alignment.excluded.map(gene => [gene.geneId, gene.name, gene.reason, GENE_START_LOGO_EXCLUSION_LABELS[gene.reason]]),
  ];
  return rows.map(row => row.map(tsvCell).join('\t')).join('\n') + '\n';
}
export function geneStartLogoFasta(report: GeneStartLogoReport): string {
  if (!report.alignment.windows.length) throw new Error('No eligible gene-start windows are available for FASTA export.');
  return report.alignment.windows.map((window, index) =>
    `>window-${index + 1} gene_id=${window.geneId} name=${encodeURIComponent(window.name)}`
    + ` accession=${encodeURIComponent(report.source.accession)} anchor_1based=${window.anchor + 1} strand=${window.strand}`
    + ` window_relative_0based=[-${upstream},+${downstream}) orientation=coding-5to3 transl_table=${window.geneticCode}`
    + ` start_codon=${window.startCodon} topology=${report.alignment.topology} wrapped=${window.wrapped}`
    + ` genome_sha256=${report.source.genomeSha256} annotations_sha256=${report.source.annotationsSha256}`
    + `\n${window.sequence}\n`).join('');
}

function wrapLines(values: string[], width: number): string[] {
  return values.flatMap(value => {
    const safe = terminalGenomeLabel(value), points = Array.from(safe);
    const count = /[^ -~]/.test(safe) ? Math.max(1, Math.floor(width / 2)) : width;
    if (!points.length) return [''];
    const lines: string[] = [];
    for (let start = 0; start < points.length; start += count) lines.push(points.slice(start, start + count).join(''));
    return lines;
  });
}
const offsetLabel = (value: number) => value > 0 ? `+${value}` : String(value);
function reportLines(report: GeneStartLogoReport, tab: number, width: number): string[] {
  const { source, alignment, columns } = report;
  if (tab === 1) return wrapLines([
    'Position is relative to the first coding base (0). N is resolved A/C/G/T.',
    'Pos     A     C     G     T     N   Ambig     Bits',
    ...columns.map(column => `${offsetLabel(column.offset).padStart(3)} ${bases.map(base => String(column.counts[base]).padStart(5)).join(' ')} ${String(column.resolved).padStart(5)} ${String(column.unresolved).padStart(7)} ${(column.logo.totalBits?.toFixed(6) ?? 'N/A').padStart(9)}`),
    'Ambiguous bases do not contribute to counts or information. TSV preserves unrounded heights for all four bases.',
  ], width);
  if (tab === 2) return wrapLines([
    '30-base genomic windows in coding orientation; anchor is 1-based.',
    ...alignment.windows.flatMap((window, index) => [
      `${index + 1}. ${window.name}; gene ${window.geneId}; anchor ${window.anchor + 1} (${window.strand})`,
      `   code ${window.geneticCode}; start ${window.startCodon}; ${window.wrapped ? 'wraps circular origin' : 'does not wrap'}`,
      `   ${window.sequence.slice(0, upstream)} | ${window.sequence.slice(upstream)}`,
    ]),
  ], width);
  if (tab === 3) {
    const counts = new Map<string, number>();
    for (const gene of alignment.excluded) counts.set(gene.reason, (counts.get(gene.reason) ?? 0) + 1);
    return wrapLines([
      `${alignment.excluded.length} of ${alignment.totalCds} annotated CDS excluded.`,
      ...Array.from(counts, ([reason, count]) => `${reason}: ${count}`),
      ...alignment.excluded.flatMap(gene => [`${gene.name}; gene ${gene.geneId}; ${gene.reason}`,
        `  ${GENE_START_LOGO_EXCLUSION_LABELS[gene.reason]}`]),
      ...(!alignment.totalCds ? ['No CDS annotations were supplied. Import an annotated GenBank or GFF3 source.'] : []),
      ...(!alignment.excluded.length && alignment.totalCds ? ['Every annotated CDS supplied an eligible distinct start.'] : []),
    ], width);
  }
  return wrapLines([
    `Source: ${source.kind} / ${source.accession}; ${source.genomeLength} bp; topology ${alignment.topology}`,
    `Genome SHA-256: ${source.genomeSha256}`, `Annotations SHA-256: ${source.annotationsSha256}`,
    `Local content: ${source.localContentId ?? 'catalog'}`,
    'Shared core methods: buildGeneStartAlignment and computeSequenceLogo (DNA).',
    'Context is [-20,+10) relative to each exact annotated initiation site, in coding orientation. Joined CDS use their first transcript part.',
    'Only explicitly circular genomes wrap at the origin. Partial, unsupported and duplicate starts are excluded with reasons.',
    'Information = max(0, 2 - Shannon entropy - 3/(2*ln(2)*N)), using resolved A/C/G/T per column.',
    'A column without resolved observations has unavailable information (N/A; blank TSV cells), not observed zero information.',
    'This describes initiation-site composition within one genome. It does not measure expression or conservation across genomes.',
    'FASTA contains every accepted oriented window. TSV contains exact counts, information, heights, windows, exclusions and these source fingerprints.',
  ], width);
}

/** Eight display rows are a 0.25-bit approximation; the numerical table and TSV
 * retain the actual values. Largest-remainder allocation preserves stack height.
 */
function quantizedStack(column: LogoColumn): string[] {
  const letters = column.letters.map(letter => ({ ...letter, units: Math.floor(letter.height * 4), remainder: letter.height * 4 % 1 }));
  let missing = Math.round((column.totalBits ?? 0) * 4) - letters.reduce((sum, letter) => sum + letter.units, 0);
  for (const letter of [...letters].sort((a, b) => b.remainder - a.remainder)) {
    if (missing-- <= 0) break;
    letter.units++;
  }
  return letters.flatMap(letter => Array<string>(letter.units).fill(letter.char));
}

interface PreparedLogo { source: SelectedCdsSource; report: GeneStartLogoReport | null; error: string | null }
export function LogoOverlay({ source, isCurrentSource, onClose, prepare = prepareGeneStartLogo }: {
  source: SelectedCdsSource | null; isCurrentSource: (source: SelectedCdsSource) => boolean; onClose: () => void;
  prepare?: typeof prepareGeneStartLogo;
}): React.ReactElement {
  const { stdout } = useStdout();
  const theme = usePhageStore(state => state.currentTheme), colors = theme.colors;
  const [prepared, setPrepared] = useState<PreparedLogo | null>(null);
  const [tab, setTab] = useState(0), [line, setLine] = useState(0), [columnPage, setColumnPage] = useState(0);
  const [retry, setRetry] = useState(0), [kind, setKind] = useState<'fasta' | 'tsv' | null>(null), [path, setPath] = useState('');
  const [notice, setNotice] = useState<string | null>(null), [saving, setSaving] = useState(false);
  const [size, setSize] = useState(() => readTerminalSize(stdout));
  const operation = useRef<AbortController | null>(null);
  const current = useRef({ source, prepared, isCurrentSource });
  current.current = { source, prepared, isCurrentSource };
  const sourceAvailable = source !== null && isCurrentSource(source);
  const owned = sourceAvailable && prepared?.source === source ? prepared : null;
  const report = owned?.report ?? null;
  const owns = (accepted: SelectedCdsSource, value?: GeneStartLogoReport) => {
    const live = current.current;
    return live.source === accepted && live.isCurrentSource(accepted)
      && (value === undefined || live.prepared?.source === accepted && live.prepared.report === value);
  };
  useEffect(() => {
    const resize = () => setSize(readTerminalSize(stdout));
    stdout.on?.('resize', resize);
    return () => { stdout.off?.('resize', resize); };
  }, [stdout]);
  useLayoutEffect(() => {
    const controller = new AbortController();
    operation.current?.abort(); operation.current = null;
    setPrepared(null); setTab(0); setLine(0); setColumnPage(0); setKind(null); setPath(''); setNotice(null); setSaving(false);
    if (source && isCurrentSource(source)) void prepare(source, controller.signal).then(value => {
      if (!controller.signal.aborted && owns(source)) setPrepared({ source, report: value, error: null });
    }).catch(cause => {
      if (!controller.signal.aborted && owns(source)) setPrepared({ source, report: null,
        error: terminalGenomeLabel(cause instanceof Error ? cause.message : String(cause)) });
    });
    return () => { controller.abort(); operation.current?.abort(); operation.current = null; };
  }, [source, isCurrentSource, prepare, retry]);

  const width = Math.max(20, (size.columns ?? 80) - 4), pageSize = Math.max(1, (size.rows ?? 24) - 12);
  const columnsPerPage = Math.max(1, Math.floor((width - 6) / 3));
  const columnStart = Math.min(columnPage * columnsPerPage, Math.floor(Math.max(0, (report?.columns.length ?? 0) - 1) / columnsPerPage) * columnsPerPage);
  const textLines = useMemo(() => report ? reportLines(report, tab, width) : [], [report, tab, width]);
  let lines: React.ReactNode[] = textLines;
  if (report && tab === 0) {
    if (!report.alignment.windows.length) lines = wrapLines([
      report.alignment.totalCds ? 'No eligible gene-start windows; all annotated CDS were excluded.' : 'No CDS annotations were supplied.',
      'A logo cannot be estimated from this source. See Excluded for the precise reasons.',
      'This is an unavailable analysis, not evidence that initiation motifs are absent.',
      'TSV can export the complete exclusion report. FASTA requires an accepted window.',
    ], width);
    else {
      const columns = report.columns.slice(columnStart, columnStart + columnsPerPage);
      const stacks = columns.map(column => quantizedStack(column.logo));
      lines = [
        `Positions ${offsetLabel(columns[0].offset)} to ${offsetLabel(columns[columns.length - 1].offset)}; ${report.columns.length} columns total`,
        ...Array.from({ length: 8 }, (_, row) => <React.Fragment key={row}>
          {`${((8 - row) / 4).toFixed(2)} |`}{stacks.map((stack, index) => {
            const letter = stack[7 - row] ?? ' ';
            const color = letter === 'A' || letter === 'C' || letter === 'G' || letter === 'T' ? theme.nucleotides[letter].fg : colors.text;
            return <Text key={index} color={color}>{` ${letter} `}</Text>;
          })}
        </React.Fragment>),
        '      ' + columns.map(column => offsetLabel(column.offset).padStart(3)).join(''),
        'Bits; letter stacks rounded to 0.25 bits. Counts/TSV retain exact values.',
        '0 marks the first coding base. Small samples can have zero corrected bits.',
      ];
    }
  }
  const start = Math.max(0, Math.min(line, Math.max(0, lines.length - pageSize)));
  const submit = async () => {
    if (!source || !report || !kind || operation.current || !owns(source, report)) return;
    const controller = new AbortController(); operation.current = controller; setSaving(true); setNotice(null);
    try {
      const content = kind === 'fasta' ? geneStartLogoFasta(report) : geneStartLogoTsv(report);
      if (!owns(source, report)) throw new Error('The selected genome changed.');
      await writeNewOutput(terminalGenomePath(path), content, controller.signal);
      if (operation.current === controller && owns(source, report)) {
        setNotice(`Saved complete gene-start ${kind === 'fasta' ? 'FASTA' : 'TSV'}: ${terminalGenomeLabel(path)}`);
        setKind(null); setPath('');
      }
    } catch (cause) {
      if (operation.current === controller && owns(source, report)) setNotice(terminalGenomeLabel(cause instanceof Error ? cause.message : String(cause)));
    } finally { if (operation.current === controller) { operation.current = null; setSaving(false); } }
  };
  useInput((input, key) => {
    if (operation.current) {
      if (key.escape) {
        operation.current.abort(); operation.current = null; setSaving(false); setKind(null);
        setNotice('Export cancelled. A partial new file may remain.');
      }
      return;
    }
    if (kind) { if (key.escape) { setKind(null); setPath(''); setNotice(null); } return; }
    if (key.escape || input === 'q') { onClose(); return; }
    if (!source || !owns(source)) return;
    if (input === 'r' && owned?.error) { setRetry(value => value + 1); return; }
    if (key.tab) { setTab(value => (value + (key.shift ? tabs.length - 1 : 1)) % tabs.length); setLine(0); return; }
    if (tab === 0 && (key.leftArrow || key.rightArrow)) {
      setColumnPage(Math.max(0, Math.min(Math.ceil((report?.columns.length ?? 0) / columnsPerPage) - 1,
        Math.floor(columnStart / columnsPerPage) + (key.rightArrow ? 1 : -1)))); setLine(0); return;
    }
    if (key.upArrow || key.downArrow || key.pageUp || key.pageDown) {
      const delta = key.pageUp ? -pageSize : key.pageDown ? pageSize : key.upArrow ? -1 : 1;
      setLine(Math.max(0, Math.min(Math.max(0, lines.length - pageSize), start + delta))); return;
    }
    if (report && (input === 'f' || input === 't')) {
      if (input === 'f' && !report.alignment.windows.length) { setNotice('FASTA unavailable: no eligible windows. TSV includes every exclusion.'); return; }
      setKind(input === 'f' ? 'fasta' : 'tsv'); setPath(''); setNotice(null);
    }
  });

  return <Box flexDirection="column" borderStyle="round" borderColor={colors.borderLight} paddingX={1} width={size.columns ?? 80}>
    <Text bold color={colors.accent}>GENE-START SEQUENCE LOGO</Text>
    <Text wrap="truncate-end">{sourceAvailable ? `${terminalGenomeLabel(source.phage.name)} · ${terminalGenomeLabel(source.phage.accession)} · ${source.phage.localGenome ? 'private local genome' : 'catalog genome'}` : 'Waiting for the complete accepted genome selection.'}</Text>
    {report && <Text wrap="truncate-end">{report.alignment.windows.length} included / {report.alignment.totalCds} CDS · {report.alignment.excluded.length} excluded · {report.alignment.topology}</Text>}
    {!sourceAvailable ? <><Text>Analysis and exports are unavailable while the selected genome changes.</Text><Text>Esc returns to the explorer.</Text></>
      : saving ? <><Text>Saving the complete gene-start export…</Text><Text>Esc cancels; an interrupted write can leave a partial new file.</Text></>
        : kind ? <>
          <Text bold>New gene-start {kind.toUpperCase()} destination:</Text>
          <TextInput value={path} onChange={value => { if (value.length <= 4096) setPath(value); }} onSubmit={() => void submit()} placeholder={`gene-starts.${kind === 'fasta' ? 'fna' : 'tsv'}`} />
          <Text>Literal path; ~/ is supported. Enter saves; Esc cancels this form.</Text>
          <Text color={colors.textDim}>Existing files are never overwritten. Every accepted window is exported.</Text>
        </> : !report ? <>
          <Text>{owned?.error ?? 'Preparing annotated starts from the complete genome…'}</Text>
          {owned?.error && <Text>[R] Retry analysis</Text>}
          <Text>Esc cancels and returns to the explorer.</Text>
        </> : <>
          <Text color={colors.accent}>{tabs.map((label, index) => index === tab ? `[${label}]` : label).join(' · ')}</Text>
          <Box flexDirection="column" height={pageSize}>
            {lines.slice(start, start + pageSize).map((content, index) => <Text key={start + index} wrap="truncate-end">{content || ' '}</Text>)}
          </Box>
          <Text color={colors.textDim}>Lines {lines.length ? start + 1 : 0}–{Math.min(start + pageSize, lines.length)} of {lines.length}</Text>
          <Text>Tab: section · Up/Down or PgUp/PgDn: scroll · Left/Right: logo columns</Text>
          <Text>[F] Complete windows FASTA · [T] Numerical TSV + exclusions · [Esc] Return</Text>
        </>}
    {notice && <Text wrap="truncate-end" color={colors.accent}>{notice}</Text>}
  </Box>;
}
