/**
 * GenomicSignaturePCAOverlay - Genomic Signature PCA
 *
 * Visualizes genomic signatures using PCA of k-mer frequencies (optionally
 * including reverse complements).
 * Projects phages into 2D for visualization, while ranking neighbors in the
 * complete normalized frequency space.
 */

import React, { useMemo, useState, useCallback, useEffect, useRef } from 'react';
import type { PhageFull, PhageSummary } from '@phage-explorer/core';
import type { PhageRepository } from '../../db';
import { useTheme } from '../../hooks/useTheme';
import { useHotkey } from '../../hooks';
import { ActionIds } from '../../keyboard';
import { Overlay } from './Overlay';
import { useOverlay, useIsTopOverlay } from './OverlayProvider';
import { AnalysisPanelSkeleton } from '../ui/Skeleton';
import { ScatterCanvas } from './primitives/ScatterCanvas';
import {
  OverlayLoadingState,
  OverlayEmptyState,
  OverlayErrorState,
} from './primitives';
import {
  computeSignatureNeighborhood,
  createSignatureNeighborhoodRecord,
  getTopLoadings,
  serializeAnalysisRecord,
} from '@phage-explorer/core';
import type { PCAResult, KmerVector, PCAProjection, SignatureSource } from '@phage-explorer/core';
import type { ScatterPoint, ScatterHover } from './primitives/types';
import { ComputeOrchestrator } from '../../workers/ComputeOrchestrator';
import { sha256Bytes } from '../../db/progressive-manifest';
import { downloadString } from '../../utils/export';

// Color scale for GC content (blue=low, red=high)
function gcColor(gcContent: number): string {
  const hue = (1 - gcContent) * 240;
  return `hsl(${hue}, 70%, 50%)`;
}

// Color scale for genome length (short=green, long=purple)
function lengthColor(length: number, minLen: number, maxLen: number): string {
  const range = maxLen - minLen || 1;
  const normalized = (length - minLen) / range;
  const hue = 120 - normalized * 180; // green to purple
  return `hsl(${hue}, 60%, 50%)`;
}

function categoricalColor(label: string): string {
  let hash = 0;
  for (let i = 0; i < label.length; i++) {
    hash = (hash * 31 + label.charCodeAt(i)) >>> 0;
  }
  const hue = hash % 360;
  return `hsl(${hue}, 65%, 55%)`;
}

interface GenomicSignaturePCAOverlayProps {
  repository: PhageRepository | null;
  currentPhage: PhageFull | null;
}

interface SignatureInput {
  repository: PhageRepository;
  kmerSize: number;
  includeReverseComplement: boolean;
}

interface SignatureRun {
  input: SignatureInput;
  stage: 'frequencies' | 'pca' | 'ready' | 'error';
  progress: number;
  phages: PhageSummary[];
  vectors: KmerVector[];
  sources: SignatureSource[];
  result: PCAResult | null;
  error: string | null;
}

// Tooltip component
function TooltipContent({
  projection,
  meta,
  colors,
}: {
  projection: PCAProjection;
  meta: PhageSummary | null;
  colors: { textMuted: string; textDim: string };
}): React.ReactElement {
  return (
    <>
      <div style={{ fontWeight: 'bold', marginBottom: '0.25rem' }}>
        {projection.name}
      </div>
      <div style={{ color: colors.textMuted, fontSize: '0.7rem' }}>
        PC1: {projection.pc1.toFixed(4)}
      </div>
      <div style={{ color: colors.textMuted, fontSize: '0.7rem' }}>
        PC2: {projection.pc2.toFixed(4)}
      </div>
      <div style={{ marginTop: '0.25rem', color: colors.textDim }}>
        GC: {(projection.gcContent * 100).toFixed(1)}%
      </div>
      <div style={{ color: colors.textDim }}>
        Length: {projection.genomeLength.toLocaleString()} bp
      </div>
      {meta && (
        <div style={{ marginTop: '0.25rem', color: colors.textDim }}>
          <div>Accession: {meta.accession}</div>
          {meta.host ? <div>Host: {meta.host}</div> : null}
          {meta.family ? <div>Family: {meta.family}</div> : null}
        </div>
      )}
    </>
  );
}

export function GenomicSignaturePCAOverlay({
  repository,
  currentPhage,
}: GenomicSignaturePCAOverlayProps): React.ReactElement | null {
  const { theme } = useTheme();
  const colors = theme.colors;
  const { isOpen, toggle } = useOverlay();

  // A numeric id belongs to its repository. Replacing the dataset must never
  // pair cached frequencies from its predecessor with new names or annotations.
  const vectorCache = useMemo(() => new Map<string, { vector: KmerVector; source: SignatureSource }>(), [repository]);
  const [run, setRun] = useState<SignatureRun | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const exportGeneration = useRef(0);

  // Hover state for tooltip
  const [hoveredPoint, setHoveredPoint] = useState<ScatterHover | null>(null);
  const [selectedPhageId, setSelectedPhageId] = useState<number | null>(null);

  // Analysis parameters
  const [colorBy, setColorBy] = useState<'gc' | 'length' | 'host' | 'family'>('gc');
  const [highlightCurrent, setHighlightCurrent] = useState(true);
  const [kmerSize, setKmerSize] = useState(4);
  const [includeReverseComplement, setIncludeReverseComplement] = useState(true);

  const input = useMemo<SignatureInput | null>(() => repository
    ? { repository, kmerSize, includeReverseComplement }
    : null, [repository, kmerSize, includeReverseComplement]);
  const currentRun = run?.input === input ? run : null;
  const pcaResult = currentRun?.result ?? null;
  const progress = currentRun?.progress ?? 0;
  const error = input ? currentRun?.error ?? null : 'No repository available';

  const overlayOpen = isOpen('genomicSignaturePCA');
  const loading = overlayOpen && input !== null && (!currentRun || currentRun.stage === 'frequencies');
  const pcaLoading = currentRun?.stage === 'pca';
  const isTopmost = useIsTopOverlay('genomicSignaturePCA');
  const kmerDims = 4 ** kmerSize;

  useEffect(() => {
    setExportError(null);
    setExporting(false);
    return () => { exportGeneration.current++; };
  }, [input, selectedPhageId, overlayOpen]);

  // Hotkey to toggle overlay (Alt+P for PCA)
  useHotkey(
    ActionIds.OverlayGenomicSignaturePCA,
    () => toggle('genomicSignaturePCA'),
    { modes: ['NORMAL'] }
  );

  // Overlay-internal hotkey: only active when this overlay is topmost
  useHotkey(
    ActionIds.AnalysisGenomicSignatureRecenter,
    () => {
      if (!overlayOpen || !currentPhage) return;
      setSelectedPhageId(currentPhage.id);
    },
    { modes: ['NORMAL'], enabled: overlayOpen && isTopmost }
  );

  // Reading, vector computation and PCA share one cancellable input snapshot.
  // Do not leave a previous projection visible while the replacement is loading.
  useEffect(() => {
    if (!overlayOpen || !input) {
      setRun(null);
      return;
    }

    const controller = new AbortController();
    const { repository, kmerSize, includeReverseComplement } = input;
    const initial: SignatureRun = { input, stage: 'frequencies', progress: 0, phages: [], vectors: [], sources: [], result: null, error: null };
    setRun(initial);
    setHoveredPoint(null);

    async function loadAndCompute() {
      try {
        const allPhages = await repository.listPhages();
        if (controller.signal.aborted) return;
        const snapshot = { ...initial, phages: allPhages };
        setRun(snapshot);

        const vectors: KmerVector[] = [];
        const sources: SignatureSource[] = [];
        const total = allPhages.length;

        for (let i = 0; i < allPhages.length; i++) {
          if (controller.signal.aborted) return;

          const phage = allPhages[i];
          const cacheKey = `${phage.id}:${kmerSize}:${includeReverseComplement ? 1 : 0}`;
          const cached = vectorCache.get(cacheKey);
          if (cached) {
            vectors.push(cached.vector);
            sources.push(cached.source);
          } else {
            const length = await repository.getFullGenomeLength(phage.id);
            if (controller.signal.aborted) return;
            const sequence = await repository.getSequenceWindow(phage.id, 0, length);
            if (controller.signal.aborted) return;
            const vectorFromWorker = await ComputeOrchestrator.getInstance().computeKmerVectorWithSharedBuffer(
              phage.id,
              phage.name,
              sequence,
              {
                k: kmerSize,
                normalize: true,
                includeReverseComplement,
              },
              controller.signal,
            );
            if (controller.signal.aborted) return;

            const vector: KmerVector = {
              ...vectorFromWorker,
              // Prefer repository-reported length (should match sequence length).
              genomeLength: length,
            };

            const sequenceSha256 = await sha256Bytes(new TextEncoder().encode(sequence));
            if (controller.signal.aborted) return;
            const source: SignatureSource = { phageId: phage.id, accession: phage.accession,
              source: phage.localGenome ? 'local' : 'catalog', sequenceSha256 };
            vectorCache.set(cacheKey, { vector, source });
            vectors.push(vector);
            sources.push(source);
          }

          setRun({ ...snapshot, progress: Math.round(((i + 1) / total) * 100) });
        }

        if (controller.signal.aborted) return;
        setRun({ ...snapshot, stage: 'pca', progress: 100 });
        const result = vectors.length < 3 ? null : await ComputeOrchestrator.getInstance()
          .computeGenomicSignaturePca(vectors, { numComponents: 3 }, controller.signal);
        if (controller.signal.aborted) return;
        // The metadata and projection are published together under the exact
        // same repository and parameters that produced the frequency matrix.
        setRun({ ...snapshot, stage: 'ready', progress: 100, result, vectors, sources });
      } catch (err) {
        if (controller.signal.aborted) return;
        setRun({ ...initial, stage: 'error', error: err instanceof Error ? err.message : 'Failed to compute signatures' });
      }
    }

    void loadAndCompute();

    return () => controller.abort();
  }, [input, overlayOpen, vectorCache]);

  const phageMetaById = useMemo(() => {
    return new Map(currentRun?.phages.map(p => [p.id, p] as const) ?? []);
  }, [currentRun]);

  useEffect(() => {
    if (!overlayOpen) return;
    if (!currentPhage) return;
    setSelectedPhageId(currentPhage.id);
  }, [currentPhage, overlayOpen]);

  // Top loadings for interpretation
  const topLoadings = useMemo(() => {
    if (!pcaResult || pcaResult.loadings.length === 0) return [];
    return getTopLoadings(pcaResult.loadings, kmerSize, 8);
  }, [kmerSize, pcaResult]);

  // Convert to scatter points
  const scatterPoints = useMemo((): ScatterPoint[] => {
    if (!pcaResult) return [];

    const lengths = pcaResult.projections.map(p => p.genomeLength);
    const minLen = Math.min(...lengths);
    const maxLen = Math.max(...lengths);

    return pcaResult.projections.map(proj => {
      let color: string;
      let value: number;

      switch (colorBy) {
        case 'length':
          value = proj.genomeLength;
          color = lengthColor(value, minLen, maxLen);
          break;
        case 'host': {
          const host = phageMetaById.get(proj.phageId)?.host ?? 'Unknown host';
          value = 0;
          color = categoricalColor(host);
          break;
        }
        case 'family': {
          const family = phageMetaById.get(proj.phageId)?.family ?? 'Unknown family';
          value = 0;
          color = categoricalColor(family);
          break;
        }
        case 'gc':
        default:
          value = proj.gcContent;
          color = gcColor(value);
          break;
      }

      // Highlight current phage
      const isCurrent = currentPhage && proj.phageId === currentPhage.id;
      const isSelected = selectedPhageId !== null && proj.phageId === selectedPhageId;
      const size = isCurrent && highlightCurrent ? 8 : isSelected ? 7 : 4;

      return {
        x: proj.pc1,
        y: proj.pc2,
        id: `phage-${proj.phageId}`,
        label: proj.name,
        value,
        color: isCurrent && highlightCurrent ? colors.accent : isSelected ? colors.warning : color,
        size,
        data: { projection: proj, isCurrent },
      };
    });
  }, [pcaResult, colorBy, currentPhage, highlightCurrent, selectedPhageId, colors.accent, colors.warning, phageMetaById]);

  const categoricalLegend = useMemo(() => {
    if (!pcaResult) return [];
    if (colorBy !== 'host' && colorBy !== 'family') return [];

    const keyFn =
      colorBy === 'host'
        ? (p: PCAProjection) => phageMetaById.get(p.phageId)?.host ?? 'Unknown host'
        : (p: PCAProjection) => phageMetaById.get(p.phageId)?.family ?? 'Unknown family';

    const seen = new Set<string>();
    const entries: Array<{ label: string; color: string }> = [];
    for (const p of pcaResult.projections) {
      const label = keyFn(p);
      if (seen.has(label)) continue;
      seen.add(label);
      entries.push({ label, color: categoricalColor(label) });
    }

    entries.sort((a, b) => a.label.localeCompare(b.label));
    return entries;
  }, [colorBy, pcaResult, phageMetaById]);

  // Handle hover
  const handleHover = useCallback((hover: ScatterHover | null) => {
    setHoveredPoint(hover);
  }, []);

  const selectedProjection = useMemo((): PCAProjection | null => {
    if (!pcaResult || selectedPhageId === null) return null;
    return pcaResult.projections.find(p => p.phageId === selectedPhageId) ?? null;
  }, [pcaResult, selectedPhageId]);

  const neighborhood = useMemo(() => {
    if (!pcaResult || !selectedProjection || !currentRun) return null;
    return computeSignatureNeighborhood(currentRun.vectors, selectedProjection.phageId, pcaResult.projections);
  }, [currentRun, pcaResult, selectedProjection]);
  const nearestNeighbors = neighborhood?.neighbors.slice(0, 8) ?? [];

  const exportNeighbors = useCallback(async () => {
    if (!currentRun?.result || currentRun.stage !== 'ready' || selectedPhageId === null) return;
    const generation = ++exportGeneration.current;
    setExportError(null);
    setExporting(true);
    try {
      // Capture vectors, source digests and settings from the accepted run;
      // neither draft controls nor a new repository may relabel this export.
      const record = await createSignatureNeighborhoodRecord(currentRun.vectors, selectedPhageId, currentRun.result.projections,
        { k: currentRun.input.kmerSize, includeReverseComplement: currentRun.input.includeReverseComplement }, currentRun.sources);
      if (generation !== exportGeneration.current) return;
      downloadString(serializeAnalysisRecord(record), 'genomic-signature-neighbors.json', 'application/json');
    } catch (err) {
      if (generation === exportGeneration.current) setExportError(err instanceof Error ? err.message : 'Could not export signature neighbors.');
    } finally {
      if (generation === exportGeneration.current) setExporting(false);
    }
  }, [currentRun, selectedPhageId]);

  const projectionsByName = useMemo(() => {
    if (!pcaResult) return [];
    return pcaResult.projections.slice().sort((a, b) => a.name.localeCompare(b.name));
  }, [pcaResult]);

  // Handle click: select nearest point (or clear selection when clicked outside plot)
  const handleClick = useCallback((hover: ScatterHover | null) => {
    if (!hover?.point?.data) {
      setSelectedPhageId(null);
      return;
    }
    const data = hover.point.data as { projection: PCAProjection };
    setSelectedPhageId(data.projection.phageId);
  }, []);

  if (!overlayOpen) return null;

  const selectedMeta = selectedProjection ? phageMetaById.get(selectedProjection.phageId) ?? null : null;

  return (
    <Overlay
      id="genomicSignaturePCA"
      title={`GENOMIC SIGNATURE PCA (${kmerSize}-mer frequencies)`}
      hotkey="Alt+P"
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
          <strong style={{ color: colors.accent }}>Genomic Signature PCA</strong>:
          Compare sequence composition using normalized {kmerSize}-mer frequencies.
          Each phage is represented by {kmerDims.toLocaleString()} frequency values, reduced to 2D via PCA.
          Neighbors are ranked using all frequency values; the plot can hide differences in discarded dimensions.
          Similar composition alone does not establish function, ancestry or evolutionary distance.
        </div>

        {loading || pcaLoading ? (
          <OverlayLoadingState
            message={loading ? `Computing ${kmerSize}-mer frequencies... ${progress}%` : 'Computing PCA projection...'}
          >
            <AnalysisPanelSkeleton />
          </OverlayLoadingState>
        ) : error ? (
          <OverlayErrorState
            message="Analysis failed"
            details={error}
          />
        ) : !pcaResult ? (
          <OverlayEmptyState
            message="Need at least 3 phages for PCA analysis"
            hint="Genomic signature PCA requires multiple genomes for comparative analysis."
          />
        ) : (
          <>
            {/* Controls */}
            <div
              style={{
                display: 'flex',
                gap: '1rem',
                flexWrap: 'wrap',
                alignItems: 'center',
                fontSize: '0.8rem',
              }}
            >
              <label style={{ color: colors.textMuted }}>
                Color by:
                <select
                  value={colorBy}
                  onChange={e => setColorBy(e.target.value as typeof colorBy)}
                  style={{
                    marginLeft: '0.5rem',
                    padding: '0.25rem',
                    backgroundColor: colors.backgroundAlt,
                    color: colors.text,
                    border: `1px solid ${colors.borderLight}`,
                    borderRadius: '3px',
                  }}
                >
                  <option value="gc">GC Content</option>
                  <option value="length">Genome Length</option>
                  <option value="host">Host</option>
                  <option value="family">Family</option>
                </select>
              </label>

              <label style={{ color: colors.textMuted }}>
                k:
                <select
                  value={kmerSize}
                  onChange={e => setKmerSize(Number(e.target.value))}
                  style={{
                    marginLeft: '0.5rem',
                    padding: '0.25rem',
                    backgroundColor: colors.backgroundAlt,
                    color: colors.text,
                    border: `1px solid ${colors.borderLight}`,
                    borderRadius: '3px',
                  }}
                >
                  <option value={3}>3-mer</option>
                  <option value={4}>4-mer</option>
                  <option value={5}>5-mer</option>
                  <option value={6}>6-mer</option>
                </select>
              </label>

              <label style={{ color: colors.textMuted, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <input
                  type="checkbox"
                  checked={includeReverseComplement}
                  onChange={e => setIncludeReverseComplement(e.target.checked)}
                  style={{ accentColor: colors.accent }}
                />
                Include reverse complement
              </label>

              <label style={{ color: colors.textMuted, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <input
                  type="checkbox"
                  checked={highlightCurrent}
                  onChange={e => setHighlightCurrent(e.target.checked)}
                  style={{ accentColor: colors.accent }}
                />
                Highlight current phage
              </label>

              <label style={{ color: colors.textMuted }}>
                Inspect:
                <select
                  value={selectedPhageId ?? ''}
                  onChange={e => setSelectedPhageId(e.target.value ? Number(e.target.value) : null)}
                  style={{
                    marginLeft: '0.5rem',
                    padding: '0.25rem',
                    backgroundColor: colors.backgroundAlt,
                    color: colors.text,
                    border: `1px solid ${colors.borderLight}`,
                    borderRadius: '3px',
                  }}
                >
                  <option value="">(none)</option>
                  {projectionsByName.map(p => (
                    <option key={p.phageId} value={p.phageId}>
                      {p.name}
                      {phageMetaById.get(p.phageId)?.host ? ` — ${phageMetaById.get(p.phageId)?.host}` : ''}
                    </option>
                  ))}
                </select>
              </label>

              <button
                type="button"
                onClick={() => {
                  if (!currentPhage) return;
                  setSelectedPhageId(currentPhage.id);
                }}
                disabled={!currentPhage}
                style={{
                  padding: '0.25rem 0.5rem',
                  backgroundColor: colors.backgroundAlt,
                  color: colors.text,
                  border: `1px solid ${colors.borderLight}`,
                  borderRadius: '3px',
                  cursor: currentPhage ? 'pointer' : 'not-allowed',
                  opacity: currentPhage ? 1 : 0.6,
                }}
                aria-label="Recenter selection on current phage (Alt+L)"
                title="Recenter selection on current phage (Alt+L)"
              >
                Recenter
              </button>

              <span style={{ color: colors.textMuted }}>
                {pcaResult.projections.length} phages |
                PC1: {(pcaResult.varianceExplained[0] * 100).toFixed(1)}%,
                PC2: {(pcaResult.varianceExplained[1] * 100).toFixed(1)}%
              </span>
            </div>

            {/* Scatter plot */}
            <div
              style={{
                border: `1px solid ${colors.borderLight}`,
                borderRadius: '4px',
                overflow: 'hidden',
                position: 'relative',
              }}
            >
              <ScatterCanvas
                width={600}
                height={400}
                points={scatterPoints}
                backgroundColor={colors.background}
                xLabel="PC1 (k-mer bias)"
                yLabel="PC2"
                pointSize={4}
                onHover={handleHover}
                onClick={handleClick}
                ariaLabel="Genomic signature PCA scatter plot"
              />

              {/* Tooltip */}
              {hoveredPoint &&
                hoveredPoint.point.data !== undefined &&
                hoveredPoint.point.data !== null &&
                (() => {
                  const data = hoveredPoint.point.data as { projection: PCAProjection };
                  // Ensure tooltip stays within bounds (canvas width=600, tooltip width~200)
                  const leftPos = hoveredPoint.canvasX + 10;
                  const adjustedLeft = leftPos + 200 > 600 ? leftPos - 210 : leftPos;

                  return (
                    <div
                      style={{
                        position: 'absolute',
                        left: Math.max(10, adjustedLeft),
                        top: Math.max(hoveredPoint.canvasY - 80, 10),
                        backgroundColor: colors.backgroundAlt,
                        border: `1px solid ${colors.borderLight}`,
                        borderRadius: '4px',
                        padding: '0.5rem',
                        fontSize: '0.75rem',
                        color: colors.text,
                        pointerEvents: 'none',
                        zIndex: 10,
                        maxWidth: '200px',
                      }}
                    >
                      <TooltipContent
                        projection={data.projection}
                        meta={phageMetaById.get(data.projection.phageId) ?? null}
                        colors={colors}
                      />
                    </div>
                  );
                })()}
            </div>

            {/* Selection panel */}
            <div
              style={{
                padding: '0.75rem',
                backgroundColor: colors.backgroundAlt,
                borderRadius: '4px',
                fontSize: '0.8rem',
              }}
            >
              {selectedProjection ? (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
	                  <div>
	                    <div style={{ fontWeight: 'bold', color: colors.text }}>
	                      Selected: {selectedProjection.name}
	                    </div>
	                    <div style={{ color: colors.textMuted, marginTop: '0.25rem' }}>
	                      GC: {(selectedProjection.gcContent * 100).toFixed(1)}% · Length:{' '}
	                      {selectedProjection.genomeLength.toLocaleString()} bp
	                    </div>
	                    {selectedMeta && (
	                      <div style={{ color: colors.textDim, marginTop: '0.25rem' }}>
	                        <div>Accession: {selectedMeta.accession}</div>
	                        {selectedMeta.host ? <div>Host: {selectedMeta.host}</div> : null}
	                        {selectedMeta.family ? <div>Family: {selectedMeta.family}</div> : null}
	                      </div>
	                    )}
	                    <div style={{ color: colors.textDim, marginTop: '0.25rem' }}>
	                      PC1: {selectedProjection.pc1.toFixed(4)} · PC2: {selectedProjection.pc2.toFixed(4)}
	                    </div>
	                  </div>

                  <div>
                    <div style={{ fontWeight: 'bold', color: colors.text, marginBottom: '0.25rem' }}>
                      Nearest signatures (full {neighborhood?.dimensions.toLocaleString()} dimensions)
                    </div>
                    {nearestNeighbors.length === 0 ? (
                      <div style={{ color: colors.textMuted }}>{neighborhood?.unavailableReason ?? 'No neighbors available.'}</div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                        {nearestNeighbors.map(n => (
                          <button
                            key={n.phageId}
                            type="button"
                            onClick={() => setSelectedPhageId(n.phageId)}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: '0.75rem',
                              padding: '0.25rem 0.5rem',
                              backgroundColor: colors.background,
                              border: `1px solid ${colors.borderLight}`,
                              borderRadius: '3px',
                              color: colors.text,
	                              cursor: 'pointer',
	                              textAlign: 'left',
	                            }}
	                            aria-label={`Select neighbor ${n.name}`}
	                          >
	                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
	                              {(() => {
	                                const meta = phageMetaById.get(n.phageId);
	                                return meta?.host ? `${n.name} — ${meta.host}` : n.name;
	                              })()}
	                            </span>
	                            <span style={{ color: colors.textMuted, fontFamily: 'monospace' }}>
	                              full={n.featureDistance.toFixed(4)} · plot={n.projectedDistance?.toFixed(4) ?? 'unavailable'}
	                            </span>
	                          </button>
	                        ))}
	                      </div>
	                    )}
	                    <div style={{ color: colors.textDim, marginTop: '0.5rem' }}>
                      Full distance: Euclidean distance across all normalized frequencies. Plot distance: PC1/PC2 only.
                      {neighborhood && neighborhood.excludedPhageIds.length > 0 && (
                        <> Excluded {neighborhood.excludedPhageIds.length} genome(s) with no counted k-mers.</>
                      )}
                    </div>
                    <button type="button" className="btn" disabled={exporting} onClick={() => void exportNeighbors()} style={{ marginTop: '0.5rem' }}>
                      {exporting ? 'Preparing export…' : 'Export signature neighbors JSON'}
                    </button>
                    <div style={{ color: colors.textDim, marginTop: '0.25rem' }}>
                      Exports all eligible neighbors, accepted frequency vectors, source digests and settings.
                      {' '}Open this JSON in the research workspace to recompute every neighbor distance and export a complete TSV,
                      including excluded genomes. Replay verifies distances from the captured vectors and display coordinates;
                      source sequences, vector extraction and PCA fitting are not included in this export.
                    </div>
                    {exportError && <div role="alert" style={{ color: colors.error }}>{exportError}</div>}
	                  </div>
                </div>
              ) : (
                <div style={{ color: colors.textMuted }}>
                  Click a point (or use “Inspect”) to see neighbors.
                </div>
              )}
            </div>

            {/* Top loadings */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: '0.5rem',
                fontSize: '0.75rem',
              }}
            >
              {topLoadings.slice(0, 2).map((loadings, idx) => (
                <div
                  key={idx}
                  style={{
                    padding: '0.5rem',
                    backgroundColor: colors.backgroundAlt,
                    borderRadius: '4px',
                  }}
                >
                  <div style={{ fontWeight: 'bold', marginBottom: '0.25rem', color: colors.text }}>
                    PC{idx + 1} Top Loadings ({(pcaResult.varianceExplained[idx] * 100).toFixed(1)}%)
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.25rem' }}>
                    {loadings.slice(0, 6).map(({ kmer, loading }) => (
                      <span
                        key={kmer}
                        style={{
                          color: loading > 0 ? '#22c55e' : '#ef4444',
                          fontFamily: 'monospace',
                        }}
                      >
                        {kmer}:{loading > 0 ? '+' : ''}{loading.toFixed(3)}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            {/* Legend */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontSize: '0.75rem',
                color: colors.textMuted,
              }}
            >
              {colorBy === 'gc' ? ( // ubs:ignore — compares a public display mode, not credentials.
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <span style={{ color: '#3b82f6' }}>Low GC</span>
                  <div
                    style={{
                      width: '80px',
                      height: '8px',
                      background: 'linear-gradient(to right, #3b82f6, #22c55e, #eab308, #ef4444)',
                      borderRadius: '2px',
                    }}
                  />
                  <span style={{ color: '#ef4444' }}>High GC</span>
                </div>
              ) : colorBy === 'length' ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <span style={{ color: 'hsl(120, 60%, 50%)' }}>Short</span>
                  <div
                    style={{
                      width: '80px',
                      height: '8px',
                      background: 'linear-gradient(to right, hsl(120, 60%, 50%), hsl(60, 60%, 50%), hsl(-60, 60%, 50%))',
                      borderRadius: '2px',
                    }}
                  />
                  <span style={{ color: 'hsl(-60, 60%, 50%)' }}>Long</span>
                </div>
              ) : (
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem' }}>
                  <span style={{ color: colors.textMuted }}>
                    {colorBy === 'host' ? 'Host colors:' : 'Family colors:'}
                  </span>
                  {categoricalLegend.slice(0, 6).map(entry => (
                    <span key={entry.label} style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                      <span
                        style={{
                          width: '8px',
                          height: '8px',
                          borderRadius: '50%',
                          backgroundColor: entry.color,
                        }}
                      />
                      <span>{entry.label}</span>
                    </span>
                  ))}
                  {categoricalLegend.length > 6 ? (
                    <span style={{ color: colors.textMuted }}>
                      …+{categoricalLegend.length - 6}
                    </span>
                  ) : null}
                </div>
              )}
              {highlightCurrent && currentPhage && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                  <span
                    style={{
                      width: '8px',
                      height: '8px',
                      borderRadius: '50%',
                      backgroundColor: colors.accent,
                    }}
                  />
                  <span>Current: {currentPhage.name}</span>
                </div>
              )}
            </div>

            {/* Interpretation */}
            <div
              style={{
                padding: '0.5rem',
                backgroundColor: colors.backgroundAlt,
                borderRadius: '4px',
                fontSize: '0.75rem',
                color: colors.textDim,
              }}
            >
              <strong>Interpretation:</strong> Phages clustered together share similar
              k-mer usage patterns, suggesting similar evolutionary pressures or host
              codon adaptation. Outliers may represent novel lineages or horizontal gene transfer events.
              PC1 often correlates with GC content; PC2 captures other compositional biases.
            </div>
          </>
        )}
      </div>
    </Overlay>
  );
}

export default GenomicSignaturePCAOverlay;
