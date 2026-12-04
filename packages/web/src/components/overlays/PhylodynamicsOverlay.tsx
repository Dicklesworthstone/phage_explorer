/**
 * PhylodynamicsOverlay
 *
 * Interactive visualization of phylodynamic analysis:
 * - Phylogenetic tree (UPGMA)
 * - Root-to-tip regression (molecular clock)
 * - Coalescent skyline (effective population size Ne(t))
 *
 * Hotkey: Ctrl+Shift+Y (phylod[Y]namics)
 */

import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import type { PhageFull } from '@phage-explorer/core';
import type { PhageRepository } from '../../db';
import { useTheme } from '../../hooks/useTheme';
import type { ThemePalette } from '../../theme/types';
import { Overlay } from './Overlay';
import { useOverlay } from './OverlayProvider';
import { useHotkey } from '../../hooks/useHotkey';
import { ActionIds } from '../../keyboard';
import {
  analyzePhylodynamics,
  computeAlignmentFreeDistanceMatrix,
  generateDemoPhylodynamicsData,
  type PhylodynamicsResult,
  type TreeNode,
  type DatedSequence,
} from '@phage-explorer/core';
import {
  SketchCache,
  estimateJaccard,
  initMinHashWasm,
  MINHASH_DEFAULT_K,
} from '@phage-explorer/comparison';
import { AnalysisPanelSkeleton } from '../ui/Skeleton';
import {
  OverlayLoadingState,
  OverlayEmptyState,
  OverlayErrorState,
} from './primitives';
import {
  fetchDatedPhageSequences,
  fetchSequencesFasta,
  getPhageSearchTerms,
  createNCBISourceCohort,
  exportNCBICohortFasta,
  exportNCBICohortDates,
  exportNCBICohortMetadata,
  NCBI_COHORT_LIMITS,
} from '../../api/ncbi-entrez';
import type { NCBISourceCohort } from '../../api/types';
import { downloadString } from '../../utils/export';

interface PhylodynamicsOverlayProps {
  repository: PhageRepository | null;
  currentPhage: PhageFull | null;
  onReturnToLocal?: () => void;
}

export function PhylodynamicsStats({ result, colors }: {
  result: PhylodynamicsResult;
  colors: ThemePalette;
}): React.ReactElement {
  const value = result.selection?.treeDnDs;
  const treeDnDs = typeof value === 'number' && Number.isFinite(value) ? value : null;
  return (
    <>
      {result.selectionUnavailableReason && <p role="note">{result.selectionUnavailableReason}</p>}
      {treeDnDs === null && result.selection?.treeDnDsUnavailableReason && (
        <p role="note">{result.selection.treeDnDsUnavailableReason}</p>
      )}
      <div style={{
        display: 'flex', justifyContent: 'space-between', padding: '0.5rem',
        backgroundColor: colors.backgroundAlt, borderRadius: '4px',
        fontSize: '0.8rem', fontFamily: 'monospace',
      }}>
        <span style={{ color: colors.textDim }}>
          Leaves: <strong style={{ color: colors.text }}>{result.tree.leafCount}</strong>
        </span>
        <span style={{ color: colors.textDim }}>
          Clock R²:{' '}
          <strong style={{ color: (result.clockRegression?.r2 ?? 0) > 0.7 ? colors.success : colors.warning }}>
            {result.clockRegression?.r2.toFixed(3) ?? 'N/A'}
          </strong>
        </span>
        <span style={{ color: colors.textDim }}>
          dN/dS:{' '}
          <strong style={{ color: treeDnDs === null ? colors.textDim
            : treeDnDs > 1 ? colors.error : treeDnDs < 1 ? colors.primary : colors.text }}>
            {treeDnDs === null ? 'N/A' : treeDnDs.toFixed(3)}
          </strong>
        </span>
      </div>
    </>
  );
}

type ViewMode = 'tree' | 'clock' | 'skyline';
type DataSource = 'loading' | 'real' | 'demo' | 'error';

export function PhylodynamicsOverlay({
  repository, currentPhage, onReturnToLocal,
}: PhylodynamicsOverlayProps): React.ReactElement | null {
  const { theme } = useTheme();
  const colors = theme.colors;
  const { isOpen, toggle } = useOverlay();

  const treeCanvasRef = useRef<HTMLCanvasElement>(null);
  const clockCanvasRef = useRef<HTMLCanvasElement>(null);
  const skylineCanvasRef = useRef<HTMLCanvasElement>(null);

  const [viewMode, setViewMode] = useState<ViewMode>('tree');
  const [demoSource, setDemoSource] = useState<{ phage: PhageFull | null; repository: PhageRepository | null } | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [recordLimitDraft, setRecordLimitDraft] = useState('30');
  const [recordLimit, setRecordLimit] = useState(30);
  const proposedLimit = Number(recordLimitDraft);
  const validLimit = Number.isSafeInteger(proposedLimit) && proposedLimit >= 1 && proposedLimit <= NCBI_COHORT_LIMITS.records;
  const demonstration = demoSource !== null && demoSource.phage === currentPhage && demoSource.repository === repository;
  const open = isOpen('phylodynamics');
  const input = useMemo(() => ({ phage: currentPhage, repository, open, demonstration, retryCount, recordLimit }),
    [currentPhage, repository, open, demonstration, retryCount, recordLimit]);
  const [snapshot, setSnapshot] = useState<{
    input: typeof input; loading: boolean; result: PhylodynamicsResult | null;
    cohort: NCBISourceCohort | null; source: DataSource; error: string | null; message: string; count: number;
  } | null>(null);
  const current = snapshot?.input === input ? snapshot : null;
  const result = current?.result ?? null, cohort = current?.cohort ?? null;
  const loading = open && (!current || current.loading);
  const error = current?.error ?? null, dataSource = current?.source ?? 'loading';
  const apiMessage = current?.message ?? '', sequenceCount = current?.count ?? 0;
  const requestController = useRef<AbortController | null>(null);
  const [exportError, setExportError] = useState<{ input: typeof input; message: string } | null>(null);

  // Hotkey: Ctrl+Shift+Y (phylod[Y]namics)
  useHotkey(
    ActionIds.OverlayPhylodynamics,
    useCallback(() => toggle('phylodynamics'), [toggle]),
    { modes: ['NORMAL'] }
  );

  // Discovery, exact source records and preview share one owner. Cached legacy
  // analysis-only objects are deliberately not accepted as source cohorts.
  useEffect(() => {
    if (!input.open) return;
    const controller = new AbortController(); requestController.current = controller;
    const signal = controller.signal;
    let state = { input, loading: true, result: null as PhylodynamicsResult | null,
      cohort: null as NCBISourceCohort | null, source: 'loading' as DataSource,
      error: null as string | null, message: '', count: 0 };
    const publish = (next: Partial<typeof state>) => {
      if (signal.aborted) return;
      state = { ...state, ...next }; setSnapshot(state);
    };
    publish({}); setViewMode('tree');
    const runAnalysis = async () => {
      try {
        if (!input.phage) throw new Error('Select a catalog genome before searching NCBI.');
        if (input.phage.localGenome && !input.demonstration) {
          throw new Error('Private imported genome names and sequences are not sent to NCBI. Use the local research workbench.');
        }
        if (input.demonstration) {
          const sequences = generateDemoPhylodynamicsData(15, 300, 5);
          publish({ result: analyzePhylodynamics(sequences), source: 'demo', count: sequences.length,
            message: 'Explicit illustration: 15 synthetic 300-base sequences with generated dates over five years. These are not sampled organisms or reproducible observations.' });
          return;
        }
        for (const term of getPhageSearchTerms(input.phage.name)) {
          publish({ message: `Searching NCBI for ${term} sequence records…` });
          const metadata = await fetchDatedPhageSequences(term, input.recordLimit, signal);
          signal.throwIfAborted();
          if (!metadata.success) {
            if (metadata.error.code === 'NO_SEQUENCES') continue;
            throw new Error(metadata.error.message);
          }
          publish({ message: `Fetching ${metadata.data.sequences.length} complete sequence records…` });
          const fasta = await fetchSequencesFasta(metadata.data.sequences.map(row => row.accession), signal);
          signal.throwIfAborted();
          if (!fasta.success) throw new Error(fasta.error.message);
          const accepted = await createNCBISourceCohort(metadata.data, fasta.data, signal);
          const eligible = accepted.records.filter(row => !row.exactDayExclusion);
          const baseMessage = `${accepted.records.length} complete NCBI records retrieved for “${term}”; ${eligible.length} have a resolved collection day.`;
          publish({ cohort: accepted, source: 'real', count: accepted.records.length, message: baseMessage });
          if (eligible.length < 5) {
            publish({ message: `${baseMessage} The dated similarity preview needs five resolved-day records. All source records remain exportable.` });
            return;
          }
          // Dates here are labels, not clock observations. Partial/range dates
          // are never assigned a representative day; all remain in the cohort.
          const datedSequences: DatedSequence[] = eligible.map(row => {
            const day = new Date(row.metadata.collectionDate.earliest!.slice(0, 10) + 'T00:00:00.000Z');
            const year = day.getUTCFullYear();
            const start = new Date(day); start.setUTCMonth(0, 1);
            const end = new Date(start); end.setUTCFullYear(year + 1);
            return { id: row.accession, date: year + (day.getTime() - start.getTime()) / (end.getTime() - start.getTime()),
              sequence: fasta.data.records.find(record => record.accession === row.accession)!.sequence };
          });
          try {
            await initMinHashWasm(); signal.throwIfAborted();
            const sketches = new SketchCache();
            for (const row of datedSequences) {
              if (!sketches.getOrBuild(row.id, row.sequence)) throw new Error(`No usable MinHash sketch for ${row.id}.`);
            }
            const distances = computeAlignmentFreeDistanceMatrix(datedSequences, (a, b) => {
              const left = sketches.get(a.id), right = sketches.get(b.id);
              if (!left || !right) throw new Error('A required MinHash sketch is unavailable.');
              return estimateJaccard(left.signature, right.signature);
            }, MINHASH_DEFAULT_K);
            publish({ result: analyzePhylodynamics(datedSequences, { distances,
              runClock: false, runSkyline: false, runSelection: false }),
              message: `${baseMessage} Mash/UPGMA similarity preview: ${eligible.length} records. No clock, skyline or selection inference.` });
          } catch (cause) {
            signal.throwIfAborted();
            publish({ message: `${baseMessage} Similarity preview unavailable: ${cause instanceof Error ? cause.message : String(cause)} All source records remain exportable.` });
          }
          return;
        }
        throw new Error('No sequence cohort was returned for the catalog search terms. Retry the search or use local inputs.');
      } catch (err) {
        if (!signal.aborted) publish({ result: null, cohort: null, source: 'error', error: err instanceof Error ? err.message : 'NCBI discovery failed.' });
      } finally {
        publish({ loading: false });
      }
    };
    void runAnalysis();
    return () => { controller.abort(); if (requestController.current === controller) requestController.current = null; };
  }, [input]);

  // Generate pseudo-sequence from accession for analysis
  // This creates a deterministic sequence that can be used for tree building
  // NOTE: generatePseudoSequence used to live here. It turned an accession
  // string into a short run of bases by hashing, and the real-data path fed its
  // output to the tree builder, the molecular clock, the skyline and dN/dS --
  // under a green "REAL DATA" banner. Deleted rather than kept behind a flag:
  // there is no circumstance in which a hash of an identifier should reach an
  // analysis that reports substitutions per site per year.

  // Draw phylogenetic tree
  useEffect(() => {
    if (!isOpen('phylodynamics') || viewMode !== 'tree') return;
    if (!treeCanvasRef.current || !result) return;

    const canvas = treeCanvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;

      canvas.width = width * dpr;
      canvas.height = height * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Clear
      ctx.fillStyle = colors.background;
      ctx.fillRect(0, 0, width, height);

      const { tree } = result;
      const padding = 40;
      const treeWidth = width - padding * 2;
      const treeHeight = height - padding * 2;

      // Collect leaf nodes for positioning
      const leaves: TreeNode[] = [];
      const collectLeaves = (node: TreeNode): void => {
        if (node.isLeaf) leaves.push(node);
        node.children.forEach(collectLeaves);
      };
      collectLeaves(tree.root);

      if (leaves.length === 0) return;

      // Assign y positions to leaves
      const leafSpacing = treeHeight / (leaves.length + 1);
      const leafY = new Map<string, number>();
      leaves.forEach((leaf, i) => {
        leafY.set(leaf.id, padding + (i + 1) * leafSpacing);
      });

      // Calculate internal node y as mean of children
      const nodeY = new Map<string, number>();
      const calcY = (node: TreeNode): number => {
        if (node.isLeaf) {
          const y = leafY.get(node.id) ?? height / 2;
          nodeY.set(node.id, y);
          return y;
        }
        const childYs = node.children.map(calcY);
        const y = childYs.reduce((a, b) => a + b, 0) / childYs.length;
        nodeY.set(node.id, y);
        return y;
      };
      calcY(tree.root);

      // Calculate x from heights (normalized)
      const maxHeight = tree.height || 1;
      const scaleX = (h: number) => padding + (h / maxHeight) * treeWidth;

      // Draw tree edges
      ctx.strokeStyle = colors.primary;
      ctx.lineWidth = 2;

      const drawNode = (node: TreeNode, parentX: number | null, parentY: number | null): void => {
        const x = scaleX(node.height);
        const y = nodeY.get(node.id) ?? height / 2;

        if (parentX !== null && parentY !== null) {
          // Horizontal line from parent
          ctx.beginPath();
          ctx.moveTo(parentX, parentY);
          ctx.lineTo(parentX, y);
          ctx.stroke();

          // Vertical line to node
          ctx.beginPath();
          ctx.moveTo(parentX, y);
          ctx.lineTo(x, y);
          ctx.stroke();
        }

        // Draw children
        node.children.forEach(child => drawNode(child, x, y));

        // Draw leaf labels
        if (node.isLeaf) {
          ctx.fillStyle = colors.accent;
          ctx.font = '10px monospace';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          const label = node.sequence?.id ?? node.id;
          ctx.fillText(label.slice(0, 12), x + 5, y);
        } else {
          // Internal node dot
          ctx.fillStyle = colors.primary;
          ctx.beginPath();
          ctx.arc(x, y, 3, 0, Math.PI * 2);
          ctx.fill();
        }
      };

      drawNode(tree.root, null, null);

      // Time axis
      ctx.strokeStyle = colors.textDim;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padding, height - padding / 2);
      ctx.lineTo(width - padding, height - padding / 2);
      ctx.stroke();

      ctx.fillStyle = colors.textDim;
      ctx.font = '10px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(dataSource === 'real' ? 'Observed sequences' : 'Present (illustration)', padding + 80, height - padding / 2 + 12);
      ctx.fillText(dataSource === 'real' ? 'Greater clustering distance' : 'Past (illustration) →', width - padding - 100, height - padding / 2 + 12);
    };

    draw();

    const resizeObserver = new ResizeObserver(draw);
    resizeObserver.observe(canvas);
    return () => resizeObserver.disconnect();
  }, [isOpen, viewMode, result, colors, dataSource]);

  // Draw root-to-tip regression (molecular clock)
  useEffect(() => {
    if (!isOpen('phylodynamics') || viewMode !== 'clock') return;
    if (!clockCanvasRef.current || !result?.clockRegression) return;

    const canvas = clockCanvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;

      canvas.width = width * dpr;
      canvas.height = height * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      ctx.fillStyle = colors.background;
      ctx.fillRect(0, 0, width, height);

      const { clockRegression } = result;
      if (!clockRegression || clockRegression.residuals.length === 0) {
        ctx.fillStyle = colors.textMuted;
        ctx.textAlign = 'center';
        ctx.font = '14px monospace';
        ctx.fillText('Insufficient data for clock analysis', width / 2, height / 2);
        return;
      }

      const padding = 50;
      const plotWidth = width - padding * 2;
      const plotHeight = height - padding * 2;

      // Root-to-tip regression plots: x = collection date, y = root-to-tip distance.
      // clockRegression.residuals only contains distances, so we pull dates from the tree leaves.
      const leafDateById = new Map<string, number>();
      const collectLeafDates = (node: TreeNode): void => {
        if (node.isLeaf) {
          const date = node.sequence?.date;
          if (typeof date === 'number' && Number.isFinite(date)) {
            leafDateById.set(node.id, date);
          }
          return;
        }
        node.children.forEach(collectLeafDates);
      };
      collectLeafDates(result.tree.root);

	      const points = clockRegression.residuals
	        .map((r) => {
	          const date = leafDateById.get(r.id);
	          if (date === undefined) return null;
	          return { id: r.id, date, distance: r.observed, expected: r.expected };
	        })
	        .filter((p): p is { id: string; date: number; distance: number; expected: number } => p !== null);

      if (points.length < 2) {
        ctx.fillStyle = colors.textMuted;
        ctx.textAlign = 'center';
        ctx.font = '14px monospace';
        ctx.fillText('Insufficient dated sequences for clock analysis', width / 2, height / 2);
        return;
      }

      const dates = points.map((p) => p.date);
      const distances = points.map((p) => p.distance);
      const minDate = Math.min(...dates);
      const maxDate = Math.max(...dates);
      const minDist = 0;
      const maxDist = Math.max(0.001, ...distances) * 1.1;

      const scaleX = (d: number) => padding + ((d - minDate) / (maxDate - minDate || 1)) * plotWidth;
      const scaleY = (v: number) => height - padding - ((v - minDist) / (maxDist - minDist || 1)) * plotHeight;

      const intercept =
        clockRegression.rate > 0 ? -clockRegression.rate * clockRegression.rootAge : points[0].expected;
      const predict = (date: number) => clockRegression.rate * date + intercept;

      // Draw regression line
      ctx.strokeStyle = colors.accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(scaleX(minDate), scaleY(predict(minDate)));
      ctx.lineTo(scaleX(maxDate), scaleY(predict(maxDate)));
      ctx.stroke();

      // Draw data points
      ctx.fillStyle = colors.primary;
      for (const p of points) {
        const x = scaleX(p.date);
        const y = scaleY(p.distance);
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, Math.PI * 2);
        ctx.fill();
      }

      // Axes
      ctx.strokeStyle = colors.textDim;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padding, padding);
      ctx.lineTo(padding, height - padding);
      ctx.lineTo(width - padding, height - padding);
      ctx.stroke();

      // Labels
      ctx.fillStyle = colors.textDim;
      ctx.font = '11px monospace';
      ctx.textAlign = 'center';
      ctx.fillText('Collection Date (Year)', width / 2, height - 10);

      ctx.save();
      ctx.translate(15, height / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText('Root-to-Tip Distance', 0, 0);
      ctx.restore();

      // R² annotation
      ctx.fillStyle = colors.accent;
      ctx.font = 'bold 12px monospace';
      ctx.textAlign = 'right';
      ctx.fillText(`R² = ${clockRegression.r2.toFixed(3)}`, width - padding - 10, padding + 20);
      ctx.fillText(`Rate = ${(clockRegression.rate * 1000).toFixed(3)} ×10⁻³ sub/site/yr`, width - padding - 10, padding + 36);
    };

    draw();

    const resizeObserver = new ResizeObserver(draw);
    resizeObserver.observe(canvas);
    return () => resizeObserver.disconnect();
  }, [isOpen, viewMode, result, colors]);

  // Draw coalescent skyline
  useEffect(() => {
    if (!isOpen('phylodynamics') || viewMode !== 'skyline') return;
    if (!skylineCanvasRef.current || !result?.skyline) return;

    const canvas = skylineCanvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;

      canvas.width = width * dpr;
      canvas.height = height * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      ctx.fillStyle = colors.background;
      ctx.fillRect(0, 0, width, height);

      const { skyline } = result;
      if (!skyline || skyline.intervals.length === 0) {
        ctx.fillStyle = colors.textMuted;
        ctx.textAlign = 'center';
        ctx.font = '14px monospace';
        ctx.fillText('Skyline requires clock-calibrated tree', width / 2, height / 2);
        return;
      }

      const padding = 50;
      const plotWidth = width - padding * 2;
      const plotHeight = height - padding * 2;

      // Data ranges (log scale for Ne)
      const maxTime = skyline.timeSpan || 1;
      const neValues = skyline.intervals.map(i => i.ne).filter(v => v > 0);
      const minNe = Math.max(1, Math.min(...neValues));
      const maxNe = Math.max(...neValues) * 1.2;
      const logMin = Math.log10(minNe);
      const logMax = Math.log10(maxNe);

      const scaleX = (t: number) => padding + (t / maxTime) * plotWidth;
      const scaleY = (ne: number) => {
        const logNe = Math.log10(Math.max(1, ne));
        return height - padding - ((logNe - logMin) / (logMax - logMin || 1)) * plotHeight;
      };

      // Draw skyline as step function
      ctx.strokeStyle = colors.success;
      ctx.lineWidth = 2;
      ctx.beginPath();

      let started = false;
      for (const interval of skyline.intervals) {
        const x1 = scaleX(interval.startTime);
        const x2 = scaleX(interval.endTime);
        const y = scaleY(interval.ne);

        if (!started) {
          ctx.moveTo(x1, y);
          started = true;
        } else {
          ctx.lineTo(x1, y);
        }
        ctx.lineTo(x2, y);
      }
      ctx.stroke();

      // Fill under curve
      ctx.fillStyle = colors.success + '33'; // 20% opacity
      ctx.beginPath();
      started = false;
      for (const interval of skyline.intervals) {
        const x1 = scaleX(interval.startTime);
        const x2 = scaleX(interval.endTime);
        const y = scaleY(interval.ne);

        if (!started) {
          ctx.moveTo(x1, height - padding);
          ctx.lineTo(x1, y);
          started = true;
        } else {
          ctx.lineTo(x1, y);
        }
        ctx.lineTo(x2, y);
      }
      // Close path
      const lastInterval = skyline.intervals[skyline.intervals.length - 1];
      if (lastInterval) {
        ctx.lineTo(scaleX(lastInterval.endTime), height - padding);
      }
      ctx.closePath();
      ctx.fill();

      // Axes
      ctx.strokeStyle = colors.textDim;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padding, padding);
      ctx.lineTo(padding, height - padding);
      ctx.lineTo(width - padding, height - padding);
      ctx.stroke();

      // Labels
      ctx.fillStyle = colors.textDim;
      ctx.font = '11px monospace';
      ctx.textAlign = 'center';
      ctx.fillText('Time (Years Before Present)', width / 2, height - 10);

      ctx.save();
      ctx.translate(15, height / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText('Effective Pop. Size Ne (log)', 0, 0);
      ctx.restore();

      // Lineage count annotation
      ctx.fillStyle = colors.accent;
      ctx.font = '10px monospace';
      ctx.textAlign = 'left';
      for (const interval of skyline.intervals) {
        if (interval.lineages >= 2) {
          const x = scaleX((interval.startTime + interval.endTime) / 2);
          const y = scaleY(interval.ne) - 10;
          ctx.fillText(`k=${interval.lineages}`, x - 10, y);
        }
      }
    };

    draw();

    const resizeObserver = new ResizeObserver(draw);
    resizeObserver.observe(canvas);
    return () => resizeObserver.disconnect();
  }, [isOpen, viewMode, result, colors]);

  if (!open) return null;
  const exportCohort = (kind: 'fasta' | 'original' | 'metadata' | 'dates' | 'json') => {
    if (!cohort) return;
    try {
      const content = kind === 'fasta' ? exportNCBICohortFasta(cohort) : kind === 'original' ? cohort.fasta.text
        : kind === 'metadata' ? exportNCBICohortMetadata(cohort) : kind === 'dates' ? exportNCBICohortDates(cohort)
          : JSON.stringify(cohort, null, 2) + '\n';
      const extension = kind === 'fasta' || kind === 'original' ? 'fasta' : kind === 'json' ? 'json' : 'tsv';
      downloadString(content, `ncbi-cohort-${kind}.${extension}`, kind === 'json' ? 'application/json'
        : extension === 'tsv' ? 'text/tab-separated-values' : 'text/plain');
      setExportError(null);
    } catch (cause) {
      setExportError({ input, message: cause instanceof Error ? cause.message : 'Could not export the current cohort.' });
    }
  };

  return (
    <Overlay id="phylodynamics" title={demonstration ? 'SYNTHETIC PHYLODYNAMICS ILLUSTRATION' : 'NCBI SOURCE COHORT & SIMILARITY'} size="xl">
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', height: '100%' }}>
        <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap' }}>
          <label>Maximum NCBI records{' '}
            <input type="number" aria-label="Maximum NCBI records" min={1} max={NCBI_COHORT_LIMITS.records} step={1}
              value={recordLimitDraft} onChange={event => setRecordLimitDraft(event.target.value)} style={{ width: '5rem' }} />
          </label>
          <button type="button" disabled={!currentPhage || !!currentPhage.localGenome || !validLimit}
            onClick={() => { setRecordLimit(proposedLimit); setDemoSource(null); setRetryCount(n => n + 1); }}>Search real dated sequences</button>
          <button type="button" onClick={() => setDemoSource({ phage: currentPhage, repository })}>Show synthetic phylodynamics illustration</button>
          <button type="button" disabled={!loading} onClick={() => {
            requestController.current?.abort();
            setSnapshot({ input, loading: false, result: null, cohort: null, source: 'error',
              error: 'NCBI work cancelled. Retry to retrieve a new complete cohort.', message: '', count: 0 });
          }}>Cancel NCBI work</button>
          {onReturnToLocal && <button type="button" onClick={onReturnToLocal}>Return to local research workbench</button>}
        </div>
        {!validLimit && <p role="alert">Choose a whole number from 1 to {NCBI_COHORT_LIMITS.records} records.</p>}
        <p>Search applies the chosen record limit. Complete FASTA responses are limited to 10 MiB; lower the limit and search again
          if the response is too large. Local import and analysis have their own limits and may require a smaller subset.</p>
        {/* Data source banner */}
        <div
          style={{
            padding: '0.75rem',
            backgroundColor: dataSource === 'real' ? colors.success + '22' : colors.warning + '22',
            border: `1px solid ${dataSource === 'real' ? colors.success : colors.warning}`,
            borderRadius: '4px',
            color: colors.text,
            fontSize: '0.85rem',
          }}
        >
          {dataSource === 'loading' && (
            <>
              <strong style={{ color: colors.accent }}>LOADING</strong>: {apiMessage || 'Searching NCBI for dated sequences...'}
            </>
          )}
          {dataSource === 'real' && (
            <>
              <strong style={{ color: colors.success }}>REAL DATA</strong>: {apiMessage || `${sequenceCount} source records from NCBI GenBank.`}
            </>
          )}
          {dataSource === 'demo' && (
            <>
              <strong style={{ color: colors.warning }}>DEMO MODE</strong>: {apiMessage || 'Phylodynamics requires dated sequence samples from multiple time points. Using synthetic data to demonstrate the analysis pipeline.'}
            </>
          )}
          {dataSource === 'error' && (
            <>
              <strong style={{ color: colors.error }}>DATA UNAVAILABLE</strong>: No synthetic data was substituted.
            </>
          )}
        </div>

        {cohort && <section aria-label="Retrieved NCBI source cohort" data-testid="ncbi-source-cohort">
          <h3>{cohort.records.length} complete, accession-matched sequence records</h3>
          <p>Query: <strong>{cohort.discovery.query}</strong>. Retrieved {cohort.fasta.retrievedAt}.
            The search reported {cohort.discovery.totalSearchResults} matches; this cohort contains the requested {cohort.records.length} records.
            No sequence is truncated. Records with uncertain or missing dates remain in every source export.</p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.5rem' }}>
            <button type="button" onClick={() => exportCohort('fasta')}>Export complete FASTA for local tools</button>
            <button type="button" onClick={() => exportCohort('dates')}>Export dates for local workbench</button>
            <button type="button" onClick={() => exportCohort('metadata')}>Export full metadata TSV</button>
            <button type="button" onClick={() => exportCohort('json')}>Export source cohort JSON</button>
            <button type="button" onClick={() => exportCohort('original')}>Export original NCBI FASTA</button>
          </div>
          {exportError?.input === input && <p role="alert">{exportError.message}</p>}
          <p>The local-tools FASTA uses accession.version headers and complete uppercase DNA. The original FASTA preserves
            the received headers, case and wrapping; the JSON archive retains it with metadata and SHA-256 identities.</p>
          <details><summary>Use these inputs in the local research workbench</summary>
            <p>Export before leaving this discovery view. The complete FASTA can be opened in the local-genome importer.
              For phylogeny, first prepare a supported homologous alignment while preserving the exported sequence IDs.
              Return to the local workbench, choose “Infer an unrooted tree from aligned DNA”, supply that alignment and its homology evidence,
              then choose and justify a root before attaching the dates table. Returning navigates only; it does not align sequences or confirm study design.</p>
            <p>The compatible dates table preserves calendar years, months and days. Ranges, timestamps and unsupported dates have blank
              date cells with the original report and reason in dateSource. The full metadata and source JSON preserve their stated bounds.
              Missingness and uncertain dates remain explicit; date-independent cohort selection, alignment and rooting require your own justification.</p>
          </details>
          <details><summary>Every record, collection-date precision and preview exclusion</summary>
            <div style={{ overflowX: 'auto' }}><table aria-label="NCBI cohort records and collection dates">
              <thead><tr><th>Accession.version</th><th>Bases</th><th>Reported collection date</th><th>Precision</th><th>Dated preview eligibility</th></tr></thead>
              <tbody>{cohort.records.map(row => <tr key={row.accession}>
                <td><a href={`https://www.ncbi.nlm.nih.gov/nuccore/${row.accession}`} target="_blank" rel="noreferrer">{row.accession}</a></td>
                <td>{row.sequenceLength}</td><td>{row.metadata.collectionDate.raw ?? 'Not supplied'}</td>
                <td>{row.metadata.collectionDate.precision}</td><td>{row.exactDayExclusion ?? 'Resolved collection day'}</td>
              </tr>)}</tbody>
            </table></div>
            <p>Preview inclusion requires five eligible records and usable sketches. Time precision is retained in the archive;
              the similarity preview uses resolved calendar days only as labels.</p>
          </details>
          <details><summary>Source provenance and limitations</summary>
            <p><a href={cohort.discovery.searchUrl} target="_blank" rel="noreferrer">Original NCBI search</a>{' · '}
              <a href={cohort.fasta.url} target="_blank" rel="noreferrer">Versioned FASTA request</a></p>
            <p>Original FASTA SHA-256: <code>{cohort.fasta.sha256}</code></p>
            <ul>{cohort.limitations.map(limitation => <li key={limitation}>{limitation}</li>)}</ul>
          </details>
        </section>}

        {/* Info banner */}
        <div
          style={{
            padding: '0.75rem',
            backgroundColor: colors.backgroundAlt,
            borderRadius: '4px',
            color: colors.textDim,
            fontSize: '0.9rem',
          }}
        >
          {demonstration ? <><strong style={{ color: colors.accent }}>Synthetic illustration</strong>: generated sequences and dates
            demonstrate the legacy UPGMA, regression and skyline displays.</>
            : <><strong style={{ color: colors.accent }}>Alignment-free similarity</strong>: Mash distances and UPGMA cluster fetched
              sequences. This view does not estimate a molecular clock, ancestral dates, population skyline or selection.
              Use the explicit local alignment and dated-tree workflows for supported inference.</>}
        </div>

        {/* View mode tabs */}
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          {((demonstration ? ['tree', 'clock', 'skyline'] : ['tree']) as ViewMode[]).map(mode => (
            <button
              key={mode}
              onClick={() => setViewMode(mode)}
              style={{
                padding: '0.5rem 1rem',
                border: `1px solid ${viewMode === mode ? colors.accent : colors.borderLight}`,
                borderRadius: '4px',
                backgroundColor: viewMode === mode ? colors.accent + '22' : 'transparent',
                color: viewMode === mode ? colors.accent : colors.text,
                cursor: 'pointer',
                fontFamily: 'monospace',
                fontSize: '0.85rem',
                textTransform: 'uppercase',
              }}
            >
              {mode === 'tree' && (demonstration ? '🌳 Tree' : 'Similarity dendrogram')}
              {mode === 'clock' && '⏱ Clock'}
              {mode === 'skyline' && '📈 Skyline'}
            </button>
          ))}
        </div>

        {/* Canvas area */}
        {loading ? (
          <OverlayLoadingState message={apiMessage || 'Searching NCBI for dated sequences...'}>
            <AnalysisPanelSkeleton />
          </OverlayLoadingState>
        ) : error ? (
          <OverlayErrorState
            message="NCBI source cohort unavailable"
            details={error}
          />
        ) : !result ? (
          <OverlayEmptyState
            message={cohort ? 'Similarity preview unavailable; complete source exports are available above' : 'No analysis data available'}
            hint={cohort ? apiMessage : 'Select a catalog phage or return to the local research workbench.'}
          />
        ) : (
          <div
            style={{
              flex: 1,
              minHeight: '300px',
              border: `1px solid ${colors.borderLight}`,
              borderRadius: '4px',
              overflow: 'hidden',
            }}
          >
            <canvas
              ref={treeCanvasRef}
              role="img"
              aria-label={demonstration ? 'Synthetic UPGMA tree illustration' : 'Mash and UPGMA similarity dendrogram of unaligned sequences'}
              style={{
                width: '100%',
                height: '100%',
                display: viewMode === 'tree' ? 'block' : 'none',
              }}
            />
            {demonstration && <canvas
              ref={clockCanvasRef}
              role="img"
              aria-label="Root-to-tip regression plot for molecular clock analysis showing divergence over time"
              style={{
                width: '100%',
                height: '100%',
                display: viewMode === 'clock' ? 'block' : 'none',
              }}
            />}
            {demonstration && <canvas
              ref={skylineCanvasRef}
              role="img"
              aria-label="Coalescent skyline plot showing estimated effective population size over time"
              style={{
                width: '100%',
                height: '100%',
                display: viewMode === 'skyline' ? 'block' : 'none',
              }}
            />}
          </div>
        )}

        {/* Stats footer */}
        {result && demonstration && <PhylodynamicsStats result={result} colors={colors} />}
      </div>
    </Overlay>
  );
}

export default PhylodynamicsOverlay;
