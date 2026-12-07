/** Optional size/charge shortlist, kept separate from sourced spacer evidence. */
import { analyzeAcrShortlist, type AcrCandidate } from '../../../core/src/crispr';
import { validateSpacerGenome, type SpacerGenome } from '../../../core/src/analysis/spacer-reference';
import type { GeneInfo } from '../../../core/src/types';

export interface TerminalAcrRequest { kind: 'acr'; genome: SpacerGenome; genes: GeneInfo[] }
export interface TerminalAcrResult {
  genome: Omit<SpacerGenome, 'sequence'> & { length: number };
  submittedGenes: number;
  eligibleGenes: number;
  skipped: Record<string, number>;
  candidates: Array<{ geneId: number; geneName: string | null; score: number;
    start: number; end: number; strand: string; translatedCodons: number;
    geneticCode: number; codonStart: number; segments: AcrCandidate['segments'] }>;
}
export type TerminalAcrMessage = { kind: 'progress'; phase: string }
  | { kind: 'acr-result'; value: TerminalAcrResult } | { kind: 'error'; message: string };

/** Use the same exact-transcript admission and scorer as the browser. */
export function executeTerminalAcrHeuristic(request: TerminalAcrRequest): TerminalAcrResult {
  const genome = validateSpacerGenome(request.genome);
  if (!Array.isArray(request.genes) || request.genes.length > 10000) {
    throw new Error('The Acr heuristic accepts at most 10,000 annotated genes.');
  }
  const analysis = analyzeAcrShortlist(request.genes, genome.sequence);
  const byId = new Map(request.genes.map(gene => [gene.id, gene]));
  const candidates = analysis.candidates.map(candidate => {
    const gene = byId.get(candidate.geneId)!;
    return { geneId: candidate.geneId, geneName: candidate.geneName, score: candidate.score,
      start: gene.startPos, end: gene.endPos, strand: gene.strand!,
      translatedCodons: candidate.proteinLength, geneticCode: candidate.geneticCode,
      codonStart: candidate.codonStart, segments: candidate.segments };
  });
  const { sequence, ...identity } = genome;
  return { genome: { ...identity, length: sequence.length }, submittedGenes: request.genes.length,
    eligibleGenes: analysis.eligibleGenes, skipped: analysis.skipped, candidates };
}
