/**
 * ProteinDomainOverlay - Protein Domain Annotations
 *
 * Visualizes Pfam-A domain annotations for genes in the current phage, scanned
 * with PyHMMER by packages/data-pipeline/src/generate-pfam-domains.py. Shows
 * domain architecture and functional predictions.
 *
 * The tool and release are read from `annotation_meta` rather than hardcoded.
 * This overlay used to credit InterProScan, which was never involved.
 */

import React, { useMemo, useState, useEffect, useCallback } from 'react';
import type { PhageFull, GeneInfo, PhageSummary } from '@phage-explorer/core';
import type { PhageRepository, ProteinDomain } from '../../db';
import { useTheme } from '../../hooks/useTheme';
import { useHotkey } from '../../hooks';
import { ActionIds } from '../../keyboard';
import { getOverlayContext, useBeginnerMode } from '../../education';
import { Overlay } from './Overlay';
import { useOverlay } from './OverlayProvider';
import { AnalysisPanelSkeleton } from '../ui/Skeleton';
import { InfoButton } from '../ui';
import {
  OverlayLoadingState,
  OverlayEmptyState,
  OverlayErrorState,
  HowDoIKnowThis,
} from './primitives';
import { HeatmapCanvas } from '../primitives/HeatmapCanvas';
import type { ColorScale } from '../primitives/types';
import { GenomeTrack } from './primitives/GenomeTrack';
import type { GenomeTrackSegment } from './primitives/types';

// Domain type color mapping
const DOMAIN_COLORS: Record<string, string> = {
  Pfam: '#3b82f6',      // Blue
  TIGRFAM: '#8b5cf6',   // Purple
  SUPERFAMILY: '#ec4899', // Pink
  Gene3D: '#f97316',    // Orange
  CDD: '#22c55e',       // Green
  SMART: '#14b8a6',     // Teal
  PANTHER: '#eab308',   // Yellow
  default: '#6b7280',   // Gray
};

function getDomainColor(domainType: string | null): string {
  if (!domainType) return DOMAIN_COLORS.default;
  return DOMAIN_COLORS[domainType] ?? DOMAIN_COLORS.default;
}

// Format E-value for display
function formatEValue(eValue: number | null): string {
  if (eValue === null) return 'N/A';
  if (eValue === 0) return '0';
  if (eValue < 1e-100) return '<1e-100';
  if (eValue < 0.001) return eValue.toExponential(1);
  return eValue.toFixed(3);
}

type ProteinDomainViewMode = 'phage' | 'chord';
type DomainChordMetric = 'weightedJaccard' | 'jaccard';

interface DomainMeta {
  key: string;
  domainId: string;
  domainType: string;
  domainName: string;
}

interface DomainChordLink {
  i: number;
  j: number;
  weight: number; // 0..1 similarity
  shared: number; // shared distinct domains (presence)
}

function domainKey(domain: ProteinDomain): string {
  const type = domain.domainType ?? 'Unknown';
  return `${type}:${domain.domainId}`;
}

function phageColor(index: number, total: number): string {
  const n = Math.max(1, total);
  const hue = Math.round((index / n) * 360);
  return `hsl(${hue} 70% 55%)`;
}

function normalizePair(i: number, j: number): { i: number; j: number } {
  if (i <= j) return { i, j };
  return { i: j, j: i };
}

const similarityColorScale: ColorScale = (value: number): string => {
  const v = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  if (v >= 0.8) return '#22c55e'; // green
  if (v >= 0.6) return '#84cc16'; // lime
  if (v >= 0.4) return '#eab308'; // yellow
  if (v >= 0.25) return '#f59e0b'; // orange
  if (v >= 0.12) return '#3b82f6'; // blue
  return '#0b1220';
};

function ChordPlot({
  size,
  labels,
  colors,
  links,
  selected,
  onSelect,
  background,
  border,
  text,
}: {
  size: number;
  labels: string[];
  colors: string[];
  links: DomainChordLink[];
  selected: { i: number; j: number } | null;
  onSelect: (pair: { i: number; j: number }) => void;
  background: string;
  border: string;
  text: string;
}): React.ReactElement {
  const n = labels.length;
  const cx = size / 2;
  const cy = size / 2;
  const radius = Math.max(10, size / 2 - 52);
  const labelR = radius + 18;

  const points = useMemo(() => {
    return labels.map((_, idx) => {
      const angle = (Math.PI * 2 * idx) / Math.max(1, n) - Math.PI / 2;
      return {
        angle,
        x: cx + radius * Math.cos(angle),
        y: cy + radius * Math.sin(angle),
        lx: cx + labelR * Math.cos(angle),
        ly: cy + labelR * Math.sin(angle),
        align: Math.cos(angle) >= 0 ? 'start' : 'end',
      } as const;
    });
  }, [cx, cy, labelR, labels, n, radius]);

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label="Protein domain chord plot"
      style={{
        display: 'block',
        background,
        border: `1px solid ${border}`,
        borderRadius: '6px',
      }}
    >
      <circle cx={cx} cy={cy} r={radius} fill="none" stroke={border} strokeWidth={1} />

      {links.map((link, idx) => {
        const a = points[link.i];
        const b = points[link.j];
        if (!a || !b) return null;
        const isSelected =
          selected && ((selected.i === link.i && selected.j === link.j) || (selected.i === link.j && selected.j === link.i));
        const opacity = selected ? (isSelected ? 0.9 : 0.12) : 0.55;
        const width = Math.max(1, 1 + link.weight * 7);
        const stroke = colors[link.i] ?? '#94a3b8';
        const d = `M ${a.x.toFixed(2)} ${a.y.toFixed(2)} Q ${cx.toFixed(2)} ${cy.toFixed(2)} ${b.x.toFixed(2)} ${b.y.toFixed(2)}`;
        return (
          <path
            key={`${link.i}-${link.j}-${idx}`}
            d={d}
            fill="none"
            stroke={stroke}
            strokeWidth={width}
            strokeOpacity={opacity}
            strokeLinecap="round"
            onClick={() => onSelect(normalizePair(link.i, link.j))}
            style={{ cursor: 'pointer' }}
          />
        );
      })}

      {labels.map((label, idx) => {
        const p = points[idx];
        if (!p) return null;
        const isSelected = selected && (selected.i === idx || selected.j === idx);
        const fill = colors[idx] ?? '#0ea5e9';
        return (
          <g key={label}>
            <circle cx={p.x} cy={p.y} r={6} fill={fill} stroke={border} strokeWidth={1} />
            <text
              x={p.lx}
              y={p.ly}
              fill={text}
              fontSize={10}
              textAnchor={p.align}
              dominantBaseline="middle"
              opacity={isSelected ? 1 : 0.85}
            >
              {label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

// Group domains by gene
interface GeneDomains {
  gene: GeneInfo;
  domains: ProteinDomain[];
}

interface ProteinDomainOverlayProps {
  repository: PhageRepository | null;
  currentPhage: PhageFull | null;
}

interface DomainCatalogInput {
  repository: PhageRepository | null;
  active: boolean;
  retry: number;
}

interface DomainCatalogSnapshot {
  input: DomainCatalogInput;
  phages: PhageSummary[];
  domainsByPhageId: Record<number, ProteinDomain[]>;
  error: string | null;
}

interface DomainPairSelection {
  snapshot: DomainCatalogSnapshot;
  aId: number;
  bId: number;
}

const NO_DOMAINS: ProteinDomain[] = [];
const NO_PHAGES: PhageSummary[] = [];
const NO_DOMAIN_CATALOG: Record<number, ProteinDomain[]> = {};

export function ProteinDomainOverlay({
  repository,
  currentPhage,
}: ProteinDomainOverlayProps): React.ReactElement | null {
  const { theme } = useTheme();
  const colors = theme.colors;
  const { isOpen, toggle } = useOverlay();
  const { isEnabled: beginnerModeEnabled, showContextFor } = useBeginnerMode();
  const overlayHelp = getOverlayContext('proteinDomains');

  const [viewMode, setViewMode] = useState<ProteinDomainViewMode>('phage');
  const active = isOpen('proteinDomains');
  const [retry, setRetry] = useState(0);
  const metadataInput = useMemo(() => ({ repository, active, retry }), [repository, active, retry]);
  const domainInput = useMemo(() => ({ repository, phage: currentPhage, active, retry }), [repository, currentPhage, active, retry]);
  const chordInput = useMemo<DomainCatalogInput>(() => ({ repository, active: active && viewMode === 'chord', retry }), [repository, active, viewMode, retry]);

  /**
   * Which tool and which database release produced these rows.
   *
   * Read from `annotation_meta` rather than hardcoded. The previous text
   * credited "InterProScan", which was never involved: the rows come from
   * pyhmmer.hmmer.hmmscan against Pfam-A. Pfam-A gathering thresholds and
   * InterPro's integrated signatures are different things, and a user citing a
   * domain call needs to know which they have.
   */
  const [metadataSnapshot, setMetadataSnapshot] = useState<{
    input: typeof metadataInput;
    release: string | null;
    eValue: number | null;
    error: string | null;
  } | null>(null);
  const metadata = metadataSnapshot?.input === metadataInput ? metadataSnapshot : null;
  const pfamRelease = metadata?.release ?? null;
  const pfamEValue = metadata?.eValue ?? null;

  useEffect(() => {
    const source = metadataInput.repository;
    if (!metadataInput.active || !source) return;
    let cancelled = false;
    void (async () => {
      try {
        const meta = await source.getAnnotationMeta?.('pfam_domains');
        if (cancelled) return;
        setMetadataSnapshot({ input: metadataInput,
          release: typeof meta?.release === 'string' && meta.release.trim() && meta.release !== 'unknown' ? meta.release : null,
          eValue: typeof meta?.eValue === 'number' && Number.isFinite(meta.eValue) && meta.eValue >= 0 ? meta.eValue : null,
          error: null,
        });
      } catch (cause) {
        if (!cancelled) setMetadataSnapshot({ input: metadataInput, release: null, eValue: null,
          error: cause instanceof Error ? cause.message : 'Could not load annotation provenance.' });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [metadataInput]);
  const [domainSnapshot, setDomainSnapshot] = useState<{
    input: typeof domainInput; domains: ProteinDomain[]; error: string | null;
  } | null>(null);
  const currentDomains = domainSnapshot?.input === domainInput ? domainSnapshot : null;
  const domains = currentDomains?.domains ?? NO_DOMAINS;
  const loading = active && Boolean(repository?.getProteinDomains && currentPhage && !currentDomains);
  const domainError = !repository ? 'Genome repository unavailable.'
    : !repository.getProteinDomains ? 'This repository does not provide protein domain annotations.'
    : currentDomains?.error ?? null;
  const [geneSelection, setGeneSelection] = useState<{ input: typeof domainInput; id: number } | null>(null);
  const selectedGeneId = geneSelection?.input === domainInput ? geneSelection.id : null;
  const [filterType, setFilterType] = useState<string>('all');

  // Cross-phage chord plot state
  const [chordSnapshot, setChordSnapshot] = useState<DomainCatalogSnapshot | null>(null);
  const currentChord = chordSnapshot?.input === chordInput ? chordSnapshot : null;
  const allPhages = currentChord?.phages ?? NO_PHAGES;
  const allDomainsByPhageId = currentChord?.domainsByPhageId ?? NO_DOMAIN_CATALOG;
  const loadingChord = chordInput.active && Boolean(repository?.getProteinDomains && !currentChord);
  const chordError = !repository ? 'Genome repository unavailable.'
    : !repository.getProteinDomains ? 'This repository does not provide protein domain annotations.'
    : currentChord?.error ?? null;
  const [chordDomainType, setChordDomainType] = useState<string>('all');
  const [metric, setMetric] = useState<DomainChordMetric>('weightedJaccard');
  const [minLinkStrength, setMinLinkStrength] = useState(0.15);
  const [maxLinks, setMaxLinks] = useState(32);
  const [hoverPair, setHoverPair] = useState<DomainPairSelection | null>(null);
  const [selectedPairIds, setSelectedPairIds] = useState<DomainPairSelection | null>(null);

  // Hotkey (Alt+D for Domains)
  useHotkey(
    ActionIds.OverlayProteinDomains,
    () => toggle('proteinDomains'),
    { modes: ['NORMAL'] }
  );

  // Fetch domains when overlay opens
  useEffect(() => {
    const { repository: source, phage, active: open } = domainInput;
    if (!open || !source?.getProteinDomains || !phage) return;

    let cancelled = false;
    void (async () => {
      try {
        const nextDomains = await source.getProteinDomains!(phage.id);
        if (!cancelled) setDomainSnapshot({ input: domainInput, domains: nextDomains, error: null });
      } catch (cause) {
        if (!cancelled) setDomainSnapshot({ input: domainInput, domains: [],
          error: cause instanceof Error ? cause.message : 'Could not load protein domain annotations.' });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [domainInput]);

  // Publish the catalog and all annotations together. A half-loaded catalog or
  // an earlier repository must never become the input to the similarity matrix.
  useEffect(() => {
    const source = chordInput.repository;
    if (!chordInput.active || !source?.getProteinDomains) return;

    let cancelled = false;
    void (async () => {
      try {
        const phages = await source.listPhages();
        if (cancelled) return;
        const items = await Promise.all(phages.map(async phage => ({
          id: phage.id, domains: await source.getProteinDomains!(phage.id),
        })));
        if (cancelled) return;
        const domainsByPhageId: Record<number, ProteinDomain[]> = {};
        for (const item of items) domainsByPhageId[item.id] = item.domains;
        setChordSnapshot({ input: chordInput, phages, domainsByPhageId, error: null });
      } catch (cause) {
        if (!cancelled) setChordSnapshot({ input: chordInput, phages: [], domainsByPhageId: {},
          error: cause instanceof Error ? cause.message : 'Could not load domain annotations across phages.' });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [chordInput]);

  const chordPhages = useMemo(() => {
    if (allPhages.length === 0) return [];
    const sorted = [...allPhages];
    if (currentPhage) {
      sorted.sort((a, b) => {
        if (a.id === currentPhage.id) return -1;
        if (b.id === currentPhage.id) return 1;
        return a.name.localeCompare(b.name);
      });
    } else {
      sorted.sort((a, b) => a.name.localeCompare(b.name));
    }
    return sorted;
  }, [allPhages, currentPhage]);

  const chordDomainTypes = useMemo(() => {
    const types = new Set<string>();
    for (const domainsList of Object.values(allDomainsByPhageId)) {
      for (const d of domainsList) {
        if (d.domainType) types.add(d.domainType);
      }
    }
    return ['all', ...Array.from(types).sort()] as string[];
  }, [allDomainsByPhageId]);
  const effectiveChordDomainType = chordDomainTypes.includes(chordDomainType) ? chordDomainType : 'all';

  const chordCounts = useMemo(() => {
    const meta = new Map<string, DomainMeta>();
    const countsById = new Map<number, Map<string, number>>();
    for (const phage of chordPhages) {
      const domainsList = allDomainsByPhageId[phage.id] ?? [];
      const counts = new Map<string, number>();
      for (const d of domainsList) {
        const type = d.domainType ?? 'Unknown';
        if (effectiveChordDomainType !== 'all' && type !== effectiveChordDomainType) continue;
        const key = domainKey(d);
        counts.set(key, (counts.get(key) ?? 0) + 1);
        if (!meta.has(key)) {
          meta.set(key, {
            key,
            domainId: d.domainId,
            domainType: type,
            domainName: d.domainName ?? d.domainId,
          });
        }
      }
      countsById.set(phage.id, counts);
    }
    return { countsById, meta };
  }, [allDomainsByPhageId, effectiveChordDomainType, chordPhages]);

  const chordMatrix = useMemo(() => {
    const n = chordPhages.length;
    if (n === 0) return null;
    const values = new Float32Array(n * n);
    const shared = new Uint16Array(n * n);

    const countsByIndex = chordPhages.map((p) => chordCounts.countsById.get(p.id) ?? new Map<string, number>());

    for (let i = 0; i < n; i++) {
      values[i * n + i] = 1;
      for (let j = i + 1; j < n; j++) {
        const a = countsByIndex[i] ?? new Map<string, number>();
        const b = countsByIndex[j] ?? new Map<string, number>();
        let intersectionPresence = 0;
        let unionPresence = 0;
        let sumMin = 0;
        let sumMax = 0;

        // Iterate A keys
        for (const [key, aCount] of a) {
          const bCount = b.get(key) ?? 0;
          if (bCount > 0) intersectionPresence++;
          unionPresence++;
          sumMin += Math.min(aCount, bCount);
          sumMax += Math.max(aCount, bCount);
        }
        // Add B-only keys
        for (const [key, bCount] of b) {
          if (a.has(key)) continue;
          unionPresence++;
          sumMax += bCount;
        }

        const score =
          metric === 'weightedJaccard'
            ? (sumMax > 0 ? sumMin / sumMax : 0)
            : (unionPresence > 0 ? intersectionPresence / unionPresence : 0);

        const idx1 = i * n + j;
        const idx2 = j * n + i;
        values[idx1] = score;
        values[idx2] = score;
        shared[idx1] = Math.min(65535, intersectionPresence);
        shared[idx2] = Math.min(65535, intersectionPresence);
      }
    }

    return { n, values, shared };
  }, [chordCounts.countsById, chordPhages, metric]);

  const chordLinks = useMemo(() => {
    if (!chordMatrix) return [];
    const n = chordMatrix.n;
    const links: DomainChordLink[] = [];
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const idx = i * n + j;
        const weight = chordMatrix.values[idx] ?? 0;
        if (weight < minLinkStrength) continue;
        links.push({
          i,
          j,
          weight,
          shared: chordMatrix.shared[idx] ?? 0,
        });
      }
    }
    links.sort((a, b) => (b.weight - a.weight) || (b.shared - a.shared) || (a.i - b.i));
    return links.slice(0, Math.max(0, maxLinks));
  }, [chordMatrix, maxLinks, minLinkStrength]);

  const chordColors = useMemo(() => {
    return chordPhages.map((_, idx) => phageColor(idx, chordPhages.length));
  }, [chordPhages]);

  // The selected phage is sorted first. Store actual IDs so a reorder cannot
  // silently turn a selected pair into a different biological comparison.
  const pairIndices = useCallback((selection: DomainPairSelection | null) => {
    if (!selection || selection.snapshot !== currentChord) return null;
    const i = chordPhages.findIndex(phage => phage.id === selection.aId);
    const j = chordPhages.findIndex(phage => phage.id === selection.bId);
    return i >= 0 && j >= 0 ? normalizePair(i, j) : null;
  }, [chordPhages, currentChord]);
  const selectedPair = pairIndices(selectedPairIds);
  const pairSelection = (pair: { i: number; j: number } | null): DomainPairSelection | null => {
    if (!currentChord || !pair) return null;
    const a = chordPhages[pair.i], b = chordPhages[pair.j];
    return a && b ? { snapshot: currentChord, aId: a.id, bId: b.id } : null;
  };
  const activePair = useMemo(() => {
    if (!chordMatrix) return null;
    return pairIndices(selectedPairIds) ?? pairIndices(hoverPair);
  }, [chordMatrix, hoverPair, selectedPairIds, pairIndices]);

  const activePairDetails = useMemo(() => {
    if (!chordMatrix || !activePair) return null;
    const n = chordMatrix.n;
    const i = activePair.i;
    const j = activePair.j;
    const aPhage = chordPhages[i];
    const bPhage = chordPhages[j];
    if (!aPhage || !bPhage) return null;

    const idx = i * n + j;
    const score = chordMatrix.values[idx] ?? 0;
    const sharedDistinct = chordMatrix.shared[idx] ?? 0;
    const countsA = chordCounts.countsById.get(aPhage.id) ?? new Map<string, number>();
    const countsB = chordCounts.countsById.get(bPhage.id) ?? new Map<string, number>();

    const sharedDomains: Array<{ meta: DomainMeta; a: number; b: number; shared: number }> = [];
    for (const [key, aCount] of countsA) {
      const bCount = countsB.get(key);
      if (!bCount) continue;
      const meta = chordCounts.meta.get(key) ?? {
        key,
        domainId: key.split(':')[1] ?? key,
        domainType: key.split(':')[0] ?? 'Unknown',
        domainName: key,
      };
      sharedDomains.push({ meta, a: aCount, b: bCount, shared: Math.min(aCount, bCount) });
    }
    sharedDomains.sort((x, y) => (y.shared - x.shared) || (x.meta.domainName.localeCompare(y.meta.domainName)));

    return {
      aPhage,
      bPhage,
      score,
      sharedDistinct,
      sharedDomains: sharedDomains.slice(0, 14),
    };
  }, [activePair, chordCounts.countsById, chordCounts.meta, chordMatrix, chordPhages]);

  // Get unique domain types for filter
  const domainTypes = useMemo(() => {
    const types = new Set(domains.map((d) => d.domainType).filter(Boolean));
    return ['all', ...Array.from(types)] as string[];
  }, [domains]);
  const effectiveFilterType = domainTypes.includes(filterType) ? filterType : 'all';

  // Filter domains by type
  const filteredDomains = useMemo(() => {
    if (effectiveFilterType === 'all') return domains;
    return domains.filter((d) => d.domainType === effectiveFilterType);
  }, [domains, effectiveFilterType]);

  // Group domains by gene
  const geneDomains = useMemo((): GeneDomains[] => {
    if (!currentPhage?.genes) return [];

    const geneMap = new Map<number, ProteinDomain[]>();
    for (const domain of filteredDomains) {
      if (domain.geneId) {
        const existing = geneMap.get(domain.geneId) ?? [];
        existing.push(domain);
        geneMap.set(domain.geneId, existing);
      }
    }

    return currentPhage.genes
      .filter((g) => geneMap.has(g.id))
      .map((gene) => ({
        gene,
        domains: geneMap.get(gene.id) ?? [],
      }))
      .sort((a, b) => a.gene.startPos - b.gene.startPos);
  }, [currentPhage, filteredDomains]);

  // Create genome track segments for domains (only include those with valid gene positions)
  const domainSegments = useMemo((): GenomeTrackSegment[] => {
    return filteredDomains
      .map((domain) => {
        if (!domain.geneId) return null;
        const gene = currentPhage?.genes?.find((g) => g.id === domain.geneId);
        if (!gene) return null;

        return {
          start: gene.startPos,
          end: gene.endPos,
          label: domain.domainName ?? domain.domainId,
          color: getDomainColor(domain.domainType),
          height: 16,
          data: domain,
        } as GenomeTrackSegment;
      })
      .filter((segment): segment is GenomeTrackSegment => segment !== null);
  }, [filteredDomains, currentPhage]);

  // Handle gene click for detail view
  const handleGeneClick = useCallback((gene: GeneInfo) => {
    setGeneSelection(prev => prev?.input === domainInput && prev.id === gene.id ? null : { input: domainInput, id: gene.id });
  }, [domainInput]);

  if (!active) return null;

  return (
    <Overlay
      id="proteinDomains"
      title="PROTEIN DOMAINS"
      hotkey="Alt+D"
      size="lg"
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        {/* Description */}
        <div
          style={{
            padding: '0.75rem',
            backgroundColor: colors.backgroundAlt,
            borderRadius: '4px',
            color: colors.textDim,
            fontSize: '0.85rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <strong style={{ color: colors.accent }}>Protein Domain Annotations</strong>
              {beginnerModeEnabled && (
                <InfoButton
                  size="sm"
                  label="Learn about protein domains"
                  tooltip={overlayHelp?.summary ?? 'Protein domains are conserved functional units that can be identified by sequence similarity.'}
                  onClick={() => showContextFor(overlayHelp?.glossary?.[0] ?? 'protein-domain')}
                />
              )}
            </div>
            {currentPhage && currentDomains && !domainError && (
              <HowDoIKnowThis
                title="Protein Domain Annotations"
                computation="Displays previously computed domain hits from the current dataset. No sequence search runs in this view; domain types, accessions and per-hit values come from the stored annotation records."
                inputs={[
                  { label: 'Phage', value: `${currentPhage.name} (${currentPhage.genomeLength?.toLocaleString() ?? 'N/A'} bp)` },
                  { label: 'Annotated CDS', value: `${currentPhage.genes?.filter(gene => gene.type === 'CDS').length ?? 0} features; scan coverage is not recorded here` },
                  { label: 'Domain Hits', value: `${domains.length} stored hits` },
                ]}
                implementation={{
                  engine: 'Pipeline Database',
                  details: 'Stored domain annotations; generation method and scan coverage are not inferred from hit counts.',
                }}
                annotationRelease={{
                  database: 'Pfam-A metadata (Pfam hits only)',
                  version: pfamRelease ? `Release ${pfamRelease}` : 'Release unavailable',
                  details: pfamEValue !== null ? `E-value threshold ≤ ${pfamEValue.toExponential(0)}` : 'Annotation-wide threshold unavailable; inspect individual hit E-values.',
                }}
                citation={`Protein domain annotations for ${currentPhage.name} were read from the current Phage Explorer dataset. Pfam-A release: ${pfamRelease ?? 'unavailable'}. Annotation-wide E-value threshold: ${pfamEValue !== null ? pfamEValue.toExponential(0) : 'unavailable'}. Per-hit E-values are retained; annotation absence does not establish biological absence.`}
              />
            )}
          </div>
          <div>
            Stored protein domain annotations from the current dataset retain their domain
            types and per-hit E-values. The Phage Explorer <strong>Pfam-A</strong> pipeline uses{' '}
            <strong>PyHMMER</strong> (hmmscan); other annotation sources may use different methods.
            {pfamRelease ? ` Recorded Pfam release: ${pfamRelease}.` : ''}
            {pfamEValue !== null ? ` Recorded Pfam threshold: E ≤ ${pfamEValue.toExponential(0)}.` : ''}
            {' '}Domain matches support functional interpretation; missing hits do not establish
            biological absence.
          </div>
          {metadata?.error && <div role="alert" style={{ marginTop: '0.5rem' }}>
            Annotation provenance could not be loaded: {metadata.error}{' '}
            <button type="button" onClick={() => setRetry(value => value + 1)}>Retry annotation provenance</button>
          </div>}
          <div style={{ marginTop: '0.75rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button
              onClick={() => setViewMode('phage')}
              style={{
                padding: '0.25rem 0.5rem',
                borderRadius: '4px',
                border: `1px solid ${viewMode === 'phage' ? colors.accent : colors.borderLight}`,
                backgroundColor: viewMode === 'phage' ? colors.accent : 'transparent',
                color: viewMode === 'phage' ? colors.background : colors.textMuted,
                cursor: 'pointer',
                fontSize: '0.75rem',
              }}
            >
              Per-gene view
            </button>
            <button
              onClick={() => setViewMode('chord')}
              style={{
                padding: '0.25rem 0.5rem',
                borderRadius: '4px',
                border: `1px solid ${viewMode === 'chord' ? colors.accent : colors.borderLight}`,
                backgroundColor: viewMode === 'chord' ? colors.accent : 'transparent',
                color: viewMode === 'chord' ? colors.background : colors.textMuted,
                cursor: 'pointer',
                fontSize: '0.75rem',
              }}
            >
              Chord plot (cross-phage)
            </button>
          </div>
        </div>

        {viewMode === 'phage' ? (
          loading ? (
            <OverlayLoadingState message="Loading protein domains...">
              <AnalysisPanelSkeleton />
            </OverlayLoadingState>
          ) : domainError && currentPhage ? (
            <OverlayErrorState message="Could not load protein domain annotations" details={domainError}
              onRetry={repository?.getProteinDomains ? () => setRetry(value => value + 1) : undefined} />
          ) : domains.length === 0 ? (
            <OverlayEmptyState
              message={!currentPhage ? 'No phage selected' : 'No protein domain annotations available'}
              hint={
                !currentPhage
                  ? 'Select a phage to analyze.'
                  : 'Domain annotations come from Pfam-A, scanned with PyHMMER.'
              }
            />
          ) : (
            <>
              {/* Stats and filter */}
              <div
                style={{
                  display: 'flex',
                  gap: '1rem',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  fontSize: '0.8rem',
                }}
              >
                <span style={{ color: colors.textMuted }}>
                  {filteredDomains.length} domain{filteredDomains.length !== 1 ? 's' : ''} in{' '}
                  {geneDomains.length} gene{geneDomains.length !== 1 ? 's' : ''}
                </span>

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <label htmlFor="domain-type-filter" style={{ color: colors.textMuted }}>
                    Filter:
                  </label>
                  <select
                    id="domain-type-filter"
                    value={effectiveFilterType}
                    onChange={(e) => setFilterType(e.target.value)}
                    style={{
                      padding: '0.25rem',
                      backgroundColor: colors.backgroundAlt,
                      color: colors.text,
                      border: `1px solid ${colors.borderLight}`,
                      borderRadius: '3px',
                    }}
                  >
                    {domainTypes.map((type) => (
                      <option key={type} value={type}>
                        {type === 'all' ? 'All Types' : type}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Genome track visualization */}
              {currentPhage && currentPhage.genomeLength && (
                <div>
                  <div style={{ fontSize: '0.75rem', color: colors.textMuted, marginBottom: '0.25rem' }}>
                    Domain Distribution
                  </div>
                  <GenomeTrack
                    genomeLength={currentPhage.genomeLength}
                    segments={domainSegments}
                    width={540}
                    height={40}
                    ariaLabel="Protein domain distribution track"
                  />
                </div>
              )}

              {/* Domain list by gene */}
              <div
                style={{
                  maxHeight: '300px',
                  overflowY: 'auto',
                  border: `1px solid ${colors.borderLight}`,
                  borderRadius: '4px',
                }}
              >
                {geneDomains.map(({ gene, domains: geneDoms }) => (
                  <div
                    key={gene.id}
                    style={{
                      borderBottom: `1px solid ${colors.borderLight}`,
                    }}
                  >
                    {/* Gene header */}
                    <button
                      onClick={() => handleGeneClick(gene)}
                      style={{
                        width: '100%',
                        padding: '0.5rem',
                        backgroundColor:
                          selectedGeneId === gene.id ? colors.backgroundAlt : 'transparent',
                        border: 'none',
                        cursor: 'pointer',
                        textAlign: 'left',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                      }}
                    >
                      <span style={{ color: colors.text, fontWeight: 500 }}>
                        {gene.name ?? gene.locusTag ?? `Gene ${gene.id}`}
                      </span>
                      <span style={{ color: colors.textMuted, fontSize: '0.75rem' }}>
                        {gene.startPos.toLocaleString()}-{gene.endPos.toLocaleString()} |{' '}
                        {geneDoms.length} domain{geneDoms.length !== 1 ? 's' : ''}
                      </span>
                    </button>

                    {/* Domain details when expanded */}
                    {selectedGeneId === gene.id && (
                      <div
                        style={{
                          padding: '0.5rem',
                          backgroundColor: colors.backgroundAlt,
                          fontSize: '0.75rem',
                        }}
                      >
                        {geneDoms.map((domain) => (
                          <div
                            key={domain.id}
                            style={{
                              padding: '0.5rem',
                              marginBottom: '0.5rem',
                              borderLeft: `3px solid ${getDomainColor(domain.domainType)}`,
                              paddingLeft: '0.75rem',
                            }}
                          >
                            <div style={{ fontWeight: 500, color: colors.text }}>
                              {domain.domainName ?? domain.domainId}
                            </div>
                            <div style={{ color: colors.textMuted }}>
                              {domain.domainId} ({domain.domainType ?? 'Unknown'})
                            </div>
                            {domain.description && (
                              <div style={{ color: colors.textDim, marginTop: '0.25rem' }}>
                                {domain.description}
                              </div>
                            )}
                            <div style={{ color: colors.textDim, marginTop: '0.25rem' }}>
                              E-value: {formatEValue(domain.eValue)} | Score:{' '}
                              {domain.score?.toFixed(1) ?? 'N/A'}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {/* Legend */}
              <div
                style={{
                  display: 'flex',
                  gap: '1rem',
                  flexWrap: 'wrap',
                  fontSize: '0.75rem',
                }}
              >
                {Object.entries(DOMAIN_COLORS)
                  .filter(([key]) => key !== 'default')
                  .map(([type, color]) => (
                    <div key={type} style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                      <span
                        style={{
                          width: '10px',
                          height: '10px',
                          backgroundColor: color,
                          borderRadius: '2px',
                        }}
                      />
                      <span style={{ color: colors.textMuted }}>{type}</span>
                    </div>
                  ))}
              </div>
            </>
          )
        ) : loadingChord ? (
          <OverlayLoadingState message="Loading domain annotations across phages...">
            <AnalysisPanelSkeleton rows={3} />
          </OverlayLoadingState>
        ) : chordError ? (
          <OverlayErrorState
            message="Failed to load chord plot data"
            details={chordError}
            onRetry={repository?.getProteinDomains ? () => setRetry(value => value + 1) : undefined}
          />
        ) : !chordMatrix || chordPhages.length === 0 ? (
          <OverlayEmptyState
            message="No cross-phage domain data available"
            hint="Chord plot requires protein_domains annotations in the database."
          />
        ) : (
          <>
            {/* Controls */}
            <div
              style={{
                display: 'flex',
                gap: '0.75rem',
                flexWrap: 'wrap',
                alignItems: 'center',
                fontSize: '0.8rem',
              }}
            >
              <div style={{ color: colors.textMuted }}>
                {chordPhages.length} phage{chordPhages.length !== 1 ? 's' : ''} •{' '}
                {chordCounts.meta.size.toLocaleString()} unique domain{chordCounts.meta.size !== 1 ? 's' : ''}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <label htmlFor="chord-domain-type" style={{ color: colors.textMuted }}>
                  Domain type:
                </label>
                <select
                  id="chord-domain-type"
                  value={effectiveChordDomainType}
                  onChange={(e) => {
                    setChordDomainType(e.target.value);
                    setSelectedPairIds(null);
                    setHoverPair(null);
                  }}
                  style={{
                    padding: '0.25rem',
                    backgroundColor: colors.backgroundAlt,
                    color: colors.text,
                    border: `1px solid ${colors.borderLight}`,
                    borderRadius: '3px',
                  }}
                >
                  {chordDomainTypes.map((type) => (
                    <option key={type} value={type}>
                      {type === 'all' ? 'All' : type}
                    </option>
                  ))}
                </select>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <label htmlFor="chord-metric" style={{ color: colors.textMuted }}>
                  Similarity:
                </label>
                <select
                  id="chord-metric"
                  value={metric}
                  onChange={(e) => setMetric(e.target.value as DomainChordMetric)}
                  style={{
                    padding: '0.25rem',
                    backgroundColor: colors.backgroundAlt,
                    color: colors.text,
                    border: `1px solid ${colors.borderLight}`,
                    borderRadius: '3px',
                  }}
                >
                  <option value="weightedJaccard">Weighted Jaccard (copies)</option>
                  <option value="jaccard">Jaccard (presence)</option>
                </select>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <label htmlFor="chord-threshold" style={{ color: colors.textMuted }}>
                  Min link:
                </label>
                <select
                  id="chord-threshold"
                  value={minLinkStrength}
                  onChange={(e) => setMinLinkStrength(Number(e.target.value))}
                  style={{
                    padding: '0.25rem',
                    backgroundColor: colors.backgroundAlt,
                    color: colors.text,
                    border: `1px solid ${colors.borderLight}`,
                    borderRadius: '3px',
                  }}
                >
                  <option value={0.1}>0.10</option>
                  <option value={0.15}>0.15</option>
                  <option value={0.2}>0.20</option>
                  <option value={0.3}>0.30</option>
                </select>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <label htmlFor="chord-maxlinks" style={{ color: colors.textMuted }}>
                  Max links:
                </label>
                <select
                  id="chord-maxlinks"
                  value={maxLinks}
                  onChange={(e) => setMaxLinks(Number(e.target.value))}
                  style={{
                    padding: '0.25rem',
                    backgroundColor: colors.backgroundAlt,
                    color: colors.text,
                    border: `1px solid ${colors.borderLight}`,
                    borderRadius: '3px',
                  }}
                >
                  <option value={16}>16</option>
                  <option value={24}>24</option>
                  <option value={32}>32</option>
                  <option value={48}>48</option>
                </select>
              </div>
            </div>

            {/* Visualizations */}
            <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'flex-start' }}>
              <ChordPlot
                size={420}
                labels={chordPhages.map((p) => p.name)}
                colors={chordColors}
                links={chordLinks}
                selected={selectedPair}
                onSelect={(pair) => setSelectedPairIds(pairSelection(pair))}
                background={colors.background}
                border={colors.borderLight}
                text={colors.text}
              />

              <div>
                <div style={{ fontSize: '0.75rem', color: colors.textMuted, marginBottom: '0.25rem' }}>
                  Pairwise similarity matrix (click a cell)
                </div>
                <HeatmapCanvas
                  width={Math.min(420, Math.max(280, chordMatrix.n * 34))}
                  height={Math.min(420, Math.max(280, chordMatrix.n * 34))}
                  matrix={{
                    rows: chordMatrix.n,
                    cols: chordMatrix.n,
                    values: chordMatrix.values,
                    min: 0,
                    max: 1,
                  }}
                  colorScale={similarityColorScale}
                  onHover={info => setHoverPair(pairSelection(info ? normalizePair(info.row, info.col) : null))}
                  onClick={info => setSelectedPairIds(pairSelection(normalizePair(info.row, info.col)))}
                  ariaLabel="Protein domain similarity matrix"
                />
                <div data-testid="protein-domain-pair-summary" style={{ marginTop: '0.5rem', fontSize: '0.75rem', color: colors.textMuted }}>
                  {activePairDetails ? (
                    <>
                      <span style={{ color: colors.text }}>{activePairDetails.aPhage.name}</span> ↔{' '}
                      <span style={{ color: colors.text }}>{activePairDetails.bPhage.name}</span> • score{' '}
                      <span style={{ color: colors.text }}>{activePairDetails.score.toFixed(3)}</span> • shared{' '}
                      <span style={{ color: colors.text }}>{activePairDetails.sharedDistinct}</span> domains
                    </>
                  ) : (
                    'Hover a cell to see pair details'
                  )}
                </div>
              </div>
            </div>

            {/* Pair details */}
            <div
              style={{
                padding: '0.75rem',
                backgroundColor: colors.backgroundAlt,
                borderRadius: '6px',
                border: `1px solid ${colors.borderLight}`,
              }}
            >
              <div style={{ color: colors.primary, marginBottom: '0.5rem' }}>Shared domains</div>
              {!activePairDetails ? (
                <div style={{ color: colors.textMuted }}>
                  Select a pair from the matrix or chord plot to list shared domains.
                </div>
              ) : activePairDetails.sharedDomains.length === 0 ? (
                <div style={{ color: colors.textMuted }}>No shared domains under current filter.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', fontSize: '0.8rem' }}>
                  {activePairDetails.sharedDomains.map((d) => (
                    <div
                      key={d.meta.key}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: '1rem',
                        alignItems: 'baseline',
                      }}
                    >
                      <div style={{ color: colors.text }}>
                        {d.meta.domainName}{' '}
                        <span style={{ color: colors.textMuted }}>
                          ({d.meta.domainType}:{d.meta.domainId})
                        </span>
                      </div>
                      <div style={{ color: colors.textMuted, fontSize: '0.75rem' }}>
                        {activePairDetails.aPhage.name}: {d.a} • {activePairDetails.bPhage.name}: {d.b} • shared {d.shared}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </Overlay>
  );
}

export default ProteinDomainOverlay;
