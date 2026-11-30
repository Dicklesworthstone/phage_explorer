import proteinReferenceSnapshot from '../../../../data/protein-references/lambda-lamb-v1.json';
import { parseProteinReferenceBundle, proteinReferenceContentHash, type ProteinReferenceBundle, parseProteinAlignmentFasta, prepareProteinCoordinateInput } from '../protein-reference';
import { analysisJson, createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';
import { describe, expect, it } from 'bun:test';
import type { PhageFull, GeneInfo } from '../types';
import {
  isTailFiberCandidate,
  calculatePositionEntropy,
  generateFiberHomologColumns,
  detectFiberDomainBoundaries,
  calculateResidueEpitopeMetrics,
  simulateResidueMutation,
  analyzeTailFiberStructure,
  analyzeTailFiberSequence,
  BACTERIAL_SURFACE_RECEPTORS,
  PROTEIN_STRUCTURE_METHOD, PROTEIN_STRUCTURE_LIMITS,
  resolveProteinStructureOptions, createProteinStructureExperiment, replayProteinStructureExperiment,
  proteinStructureResultFromRecord, exportProteinStructureTsv, type ProteinStructureOptions,
  PROTEIN_ALIGNMENT_METHOD, createProteinAlignmentExperiment, replayProteinAlignmentExperiment,
  resolveProteinAlignmentOptions, exportProteinAlignmentTsv,
  createProteinCoordinateExperiment, replayProteinCoordinateExperiment, exportProteinCoordinateTsv, PROTEIN_COORDINATE_METHOD,
  ALIGNED_PROTEIN_COORDINATE_METHOD, PARTNER_PROTEIN_COORDINATE_METHOD,
} from './tail-fiber-structure';

function createMockPhage(overrides: Partial<PhageFull> = {}): PhageFull {
  return {
    id: 42,
    slug: 'enterobacteria-phage-t4',
    name: 'Enterobacteria phage T4',
    accession: 'NC_000866',
    family: 'Myoviridae',
    host: 'Escherichia coli',
    genomeLength: 168903,
    gcContent: 34.5,
    morphology: 'myovirus',
    lifecycle: 'virulent',
    description: null,
    baltimoreGroup: null,
    genomeType: 'dsDNA',
    pdbIds: [],
    genes: [
      {
        id: 1,
        name: 'gp23',
        locusTag: 'T4_001',
        startPos: 100,
        endPos: 1500,
        strand: '+',
        product: 'major capsid protein',
        type: 'CDS',
      },
      {
        id: 2,
        name: 'gp37',
        locusTag: 'T4_037',
        startPos: 2000,
        endPos: 5060,
        strand: '+',
        product: 'long tail fiber distal subunit',
        domains: ['PF06605'],
        type: 'CDS',
      },
      {
        id: 3,
        name: 'gp38',
        locusTag: 'T4_038',
        startPos: 5100,
        endPos: 5700,
        strand: '+',
        product: 'tail fiber adhesin receptor-binding protein',
        domains: ['PF13885'],
        type: 'CDS',
      },
    ],
    codonUsage: null,
    hasModel: false,
    ...overrides,
  };
}

describe('Tail fiber sequence analysis and illustrative structural model', () => {
  it.each([undefined, '', 'MAEKLL', 'M'.repeat(200)])('does not infer structural quantities from sequence %p by default', sequence => {
    const phage = createMockPhage();
    expect(analyzeTailFiberStructure(phage, phage.genes[1], sequence)).toBeNull();
  });

  it('computes hydropathy directly without replacing short or ambiguous proteins', () => {
    const phage = createMockPhage();
    const known = analyzeTailFiberSequence(phage, phage.genes[1], 'MKR*');
    expect(known?.sequence).toBe('MKR');
    expect(known?.residues.map(r => r.hydropathy)).toEqual([1.9, -3.9, -4.5]);
    expect(known?.meanHydropathy).toBeCloseTo(-6.5 / 3, 12);
    const ambiguous = analyzeTailFiberSequence(phage, phage.genes[1], 'MX');
    expect(ambiguous?.residues[1].hydropathy).toBeNull();
    expect(ambiguous?.meanHydropathy).toBeNull();
    expect(analyzeTailFiberSequence(phage, phage.genes[1], 'M*R')).toBeNull();
    expect(analyzeTailFiberSequence(phage, phage.genes[1], '')).toBeNull();
  });
  describe('Tail fiber detection', () => {
    it('identifies tail fiber genes by name, product, or Pfam domains', () => {
      const g1: GeneInfo = {
        id: 1,
        name: 'gp37',
        locusTag: null,
        startPos: 0,
        endPos: 1000,
        strand: '+',
        product: 'long tail fiber protein',
        type: 'CDS',
      };
      expect(isTailFiberCandidate(g1)).toBe(true);

      const g2: GeneInfo = {
        id: 2,
        name: 'rbp',
        locusTag: null,
        startPos: 0,
        endPos: 1000,
        strand: '+',
        product: 'receptor binding protein',
        type: 'CDS',
      };
      expect(isTailFiberCandidate(g2)).toBe(true);

      const g3: GeneInfo = {
        id: 3,
        name: 'orf12',
        locusTag: null,
        startPos: 0,
        endPos: 1000,
        strand: '+',
        product: 'hypothetical protein',
        domains: ['PF09404'], // Tailspike Pfam
        type: 'CDS',
      };
      expect(isTailFiberCandidate(g3)).toBe(true);

      const nonFiber: GeneInfo = {
        id: 4,
        name: 'polA',
        locusTag: null,
        startPos: 0,
        endPos: 1000,
        strand: '+',
        product: 'DNA polymerase I',
        type: 'CDS',
      };
      expect(isTailFiberCandidate(nonFiber)).toBe(false);
    });
  });

  describe('Shannon entropy per-position variability', () => {
    it('returns 0 for completely conserved columns', () => {
      const col = ['A', 'A', 'A', 'A', 'A', 'A', 'A', 'A'];
      expect(calculatePositionEntropy(col)).toBe(0.0);
    });

    it('returns positive entropy for variable alignment columns', () => {
      const col = ['A', 'A', 'S', 'T', 'N', 'D', 'E', 'K'];
      const entropy = calculatePositionEntropy(col);
      expect(entropy).toBeGreaterThan(1.5);
      expect(entropy).toBeLessThanOrEqual(4.32);
    });

    it('generates homolog columns with low entropy at anchor and high entropy at distal tip', () => {
      const testSeq = 'M'.repeat(40) + 'A'.repeat(80) + 'S'.repeat(60);
      const cols = generateFiberHomologColumns(testSeq);
      expect(cols.length).toBe(testSeq.length);

      const anchorCol = cols[10];
      const rbdCol = cols[160];

      const anchorEntropy = calculatePositionEntropy(anchorCol);
      const rbdEntropy = calculatePositionEntropy(rbdCol);

      expect(rbdEntropy).toBeGreaterThan(anchorEntropy);
    });
  });

  describe('Modular domain boundary detection', () => {
    it('segments fiber sequence into N-anchor, shaft, and distal RBD domains', () => {
      const seqLen = 300;
      // Mock smoothed entropy: low at anchor (<1.0), medium at shaft (1.5), high at RBD (>2.5)
      const smoothedEntropy = [
        ...Array(60).fill(0.6),
        ...Array(140).fill(1.5),
        ...Array(100).fill(2.8),
      ];
      const hydropathy = Array(seqLen).fill(0);

      const domains = detectFiberDomainBoundaries(seqLen, smoothedEntropy, hydropathy);
      expect(domains.length).toBe(3);

      expect(domains[0].type).toBe('n_anchor');
      expect(domains[0].startResidue).toBe(1);
      expect(domains[0].endResidue).toBeGreaterThan(20);

      expect(domains[1].type).toBe('shaft');
      expect(domains[1].startResidue).toBe(domains[0].endResidue + 1);

      expect(domains[2].type).toBe('distal_rbd');
      expect(domains[2].startResidue).toBe(domains[1].endResidue + 1);
      expect(domains[2].endResidue).toBe(seqLen);

      // Distal RBD has highest mean entropy
      expect(domains[2].meanEntropy).toBeGreaterThan(domains[0].meanEntropy);
    });
  });

  describe('Residue biophysical metrics & structural risk', () => {
    it('computes SASA, Delta-Delta-G Ala scan, charges, and risk classifications', () => {
      const testSeq = 'MAEKLLNWAKAGYQYNDWGFV';
      const domains = [
        {
          type: 'n_anchor' as const,
          name: 'N-Anchor',
          startResidue: 1,
          endResidue: 5,
          length: 5,
          meanEntropy: 0.5,
          meanSasa: 20,
          meanDdg: 3.5,
          structuralClass: 'Anchor',
          description: 'Baseplate anchor',
        },
        {
          type: 'shaft' as const,
          name: 'Shaft',
          startResidue: 6,
          endResidue: 12,
          length: 7,
          meanEntropy: 1.2,
          meanSasa: 40,
          meanDdg: 2.0,
          structuralClass: 'Shaft',
          description: 'Shaft repeat',
        },
        {
          type: 'distal_rbd' as const,
          name: 'Distal RBD',
          startResidue: 13,
          endResidue: 21,
          length: 9,
          meanEntropy: 2.9,
          meanSasa: 75,
          meanDdg: 1.0,
          structuralClass: 'RBD',
          description: 'Tip',
        },
      ];
      const entropies = [
        0.2, 0.3, 0.4, 0.2, 0.3,
        1.1, 1.2, 1.3, 1.0, 1.2, 1.4, 1.1,
        2.5, 2.7, 3.1, 2.9, 3.2, 2.8, 3.0, 2.9, 2.8,
      ];

      const metrics = calculateResidueEpitopeMetrics(testSeq, domains, entropies);
      expect(metrics.length).toBe(testSeq.length);

      // Check first residue (Methionine in anchor)
      expect(metrics[0].domain).toBe('n_anchor');
      expect(metrics[0].ddgAlaScan).toBeGreaterThan(2.0);

      // Check Lysine at pos 4 (charged)
      expect(metrics[3].charge).toBe(1.0);

      // Check Aspartate at pos 17 (charged negative)
      expect(metrics[16].charge).toBe(-1.0);

      // Check hypervariable residues in RBD
      const rbdMetrics = metrics.filter((m) => m.domain === 'distal_rbd');
      expect(rbdMetrics.some((m) => m.isHypervariableEpitope)).toBe(true);
    });
  });

  describe('Receptor binding scoring & host range inference', () => {
    it('scores canonical bacterial surface receptors', () => {
      const mockPhage = createMockPhage();
      const analysis = analyzeTailFiberStructure(mockPhage, null, null, { demonstration: true });
      expect(analysis).not.toBeNull();
      expect(analysis?.source).toBe('demonstration');
      expect(analysis?.assumptions).toContain('synthetic model outputs');
      expect(analysis!.receptorScores.length).toBe(BACTERIAL_SURFACE_RECEPTORS.length);

      const topReceptor = analysis!.receptorScores[0];
      expect(topReceptor.affinityScore).toBeGreaterThanOrEqual(10);
      expect(topReceptor.affinityScore).toBeLessThanOrEqual(100);
      expect(topReceptor.compatibilityRank).toBe(1);

      // Predicted hosts list
      expect(analysis!.predictedHosts.length).toBeGreaterThan(0);
      expect(analysis!.predictedHosts[0].confidence).toBeGreaterThan(0);
    });
  });

  describe('In-silico point mutation simulation', () => {
    it('computes stability perturbation and clash risk for core mutations vs surface mutations', () => {
      const mockPhage = createMockPhage();
      const analysis = analyzeTailFiberStructure(mockPhage, null, null, { demonstration: true });
      expect(analysis).not.toBeNull();

      // Simulate a bulky mutation (e.g., Trp) at position 1 (anchor core)
      const res1 = simulateResidueMutation(analysis!, 1, 'W');
      expect(res1.position).toBe(1);
      expect(res1.mutant).toBe('W');
      expect(res1.predictedHostImpact).toBeDefined();

      // Simulate a mutation to basic Arginine in RBD (should alter OmpC / LPS affinity)
      const rbdPos = analysis!.domains.find((d) => d.type === 'distal_rbd')?.startResidue ?? 50;
      const resRbd = simulateResidueMutation(analysis!, rbdPos, 'R');
      expect(resRbd.mutant).toBe('R');
      expect(typeof resRbd.affinityDeltas.ompc).toBe('number');
    });
  });

  describe('Modular chimera engineering suggestions', () => {
    it('retains example chimera scenarios in the explicitly selected demonstration', () => {
      const mockPhage = createMockPhage();
      const analysis = analyzeTailFiberStructure(mockPhage, null, null, { demonstration: true });
      expect(analysis).not.toBeNull();

      expect(analysis!.chimeraSuggestions.length).toBeGreaterThan(0);
      const chimera = analysis!.chimeraSuggestions[0];
      expect(chimera.donorPhage).toBeDefined();
      expect(chimera.donorProtein).toBeDefined();
      expect(chimera.junctionResidue).toBeGreaterThan(0);
      expect(chimera.feasibilityScore).toBeGreaterThan(50);
      expect(chimera.targetReceptor).toBeDefined();
      expect(chimera.predictedHost).toBeDefined();
    });
  });

  describe('Phage without tail fiber gene', () => {
    it('returns null safely when phage contains no tail fiber candidates', () => {
      const nonFiberPhage = createMockPhage({
        genes: [
          {
            id: 99,
            name: 'rep',
            locusTag: 'REP_01',
            startPos: 100,
            endPos: 800,
            strand: '+',
            product: 'replication initiator protein',
            type: 'CDS',
          },
        ],
      });
      const analysis = analyzeTailFiberStructure(nonFiberPhage, null, null, { demonstration: true });
      expect(analysis).toBeNull();
    });
  });
});

describe('Observed diversity from supplied aligned protein FASTA', () => {
  const fasta = '>target complete protein\nA-CXG\n>h1\nA-CYG\n>h2\nC--ZX\n>h3\nXTC-W\n';
  const input = () => parseProteinAlignmentFasta(fasta, 'homologs.faa', {
    kind: 'local', description: 'Four supplied protein records', reference: 'Private alignment notebook',
  });

  it('matches independent column counts and entropy with gaps, unknowns and exact target positions', async () => {
    const experiment = await createProteinAlignmentExperiment(input());
    const { result, record } = experiment;
    expect(result.protein).toEqual({ id: 'target', description: 'complete protein', sequence: 'ACXG', length: 4 });
    expect(result.residues.map(row => [row.position, row.column, row.aminoAcid])).toEqual([[1, 1, 'A'], [2, 3, 'C'], [3, 4, 'X'], [4, 5, 'G']]);
    expect(result.residues[0].counts).toEqual({ A: 2, C: 1 });
    expect(result.residues[0].entropyBits).toBeCloseTo(0.9182958340544896, 14);
    expect(result.residues[0]).toMatchObject({ observed: 3, total: 4, gaps: 0, unknown: 1 });
    expect(result.residues[1]).toMatchObject({ observed: 3, gaps: 1, unknown: 0, counts: { C: 3 }, entropyBits: 0 });
    expect(result.residues[2]).toMatchObject({ observed: 1, gaps: 1, unknown: 2, counts: { Y: 1 }, entropyBits: null });
    expect(result.residues[3].entropyBits).toBeCloseTo(0.9182958340544896, 14);
    expect(result.coverage).toEqual({ targetResidues: 4, entropyResidues: 3, insufficientObservationResidues: 1, unknownTargetResidues: 1 });
    expect(record.method).toEqual(PROTEIN_ALIGNMENT_METHOD);
    expect(record.inputs[0].source).toBe('local');
    expect(record.inputs[0].accession).toBeNull();
    expect(record.inputs[0].data as unknown).toEqual(input());
    expect(record.fields.geometry.kind).toBe('unavailable');
    expect(record.fields.geometry.value).toBeNull();
    expect('chains' in result || 'contacts' in result || 'hostRange' in result).toBe(false);
  });

  it('maps the selected source row without truncating long proteins or treating absent evidence as zero', async () => {
    const selected = await createProteinAlignmentExperiment(input(), { proteinId: 'h3' });
    expect(selected.result.protein.sequence).toBe('XTCW');
    expect(selected.result.residues[1]).toMatchObject({ position: 2, column: 2, aminoAcid: 'T', observed: 1, gaps: 3, entropyBits: null });
    const long = parseProteinAlignmentFasta('>long\n' + 'A'.repeat(1201) + '\n>unknown\n' + 'X'.repeat(1201), 'long.faa');
    const result = (await createProteinAlignmentExperiment(long)).result;
    expect(result.protein.length).toBe(1201);
    expect(result.coverage.entropyResidues).toBe(0);
    expect(result.residues[1200]).toMatchObject({ position: 1201, observed: 1, unknown: 1, entropyBits: null });
    expect(() => resolveProteinAlignmentOptions(input(), { proteinId: 'not-present' })).toThrow('target protein');
    await expect(createProteinAlignmentExperiment(input(), { chainLabelAsymId: 'D' } as never)).rejects.toThrow('Unsupported');
  });

  it('recomputes exported evidence and rejects rehashed invented entropy or source claims', async () => {
    const first = await createProteinAlignmentExperiment(input());
    const replay = await replayProteinAlignmentExperiment(serializeAnalysisRecord(first.record));
    expect(replay.record.resultId).toBe(first.record.resultId);
    expect(replay.result).toEqual(first.result);
    const forged = structuredClone(first.record);
    (forged.fields.diversity.value as unknown as { residues: Array<{ entropyBits: number }> }).residues[0].entropyBits = 99;
    await expect(replayProteinAlignmentExperiment(serializeAnalysisRecord(await createAnalysisRecord(forged)))).rejects.toThrow('Fresh protein alignment');
    const relabeled = structuredClone(first.record);
    relabeled.inputs[0].source = 'external';
    await expect(replayProteinAlignmentExperiment(serializeAnalysisRecord(await createAnalysisRecord(relabeled)))).rejects.toThrow('source evidence differs');
    const omitted = structuredClone(first.record); omitted.parameters = {};
    await expect(replayProteinAlignmentExperiment(serializeAnalysisRecord(await createAnalysisRecord(omitted)))).rejects.toThrow('settings must be explicit');
  });

  it('binds identity to supplied metadata and rows, keeps demo labels, and exports all counts', async () => {
    const first = await createProteinAlignmentExperiment(input());
    const revised = input(); revised.source.reference = 'Updated notebook version';
    const changed = await createProteinAlignmentExperiment(revised);
    expect(changed.result).toEqual(first.result);
    expect(changed.record.resultId).not.toBe(first.record.resultId);
    const demo = input(); demo.source.kind = 'demo';
    const demonstration = await createProteinAlignmentExperiment(demo);
    expect(demonstration.record.inputs[0].source).toBe('demo');
    expect(demonstration.record.fields.diversity.kind).toBe('demo');
    const tsv = exportProteinAlignmentTsv(first.record);
    expect(tsv).toContain('source_attribution=');
    expect(tsv).toContain('unknown_rows');
    const rows = tsv.trimEnd().split('\n').filter(line => !line.startsWith('#'));
    expect(rows).toHaveLength(5);
    expect(rows[3].split('\t').slice(0, 8)).toEqual(['target', '3', 'X', '4', '1', '4', '1', '2']);
    expect(rows[3].endsWith('\t')).toBe(true);
    const hostile = parseProteinAlignmentFasta('>=SUM(A1)\nAA\n>other\nAC', 'literal.faa');
    expect(exportProteinAlignmentTsv((await createProteinAlignmentExperiment(hostile)).record)).toContain("'=SUM(A1)\t");
  });

  it('captures exact inputs and cancels before work or after hashing yields', async () => {
    const value = input(), options = { proteinId: 'target' };
    const work = createProteinAlignmentExperiment(value, options);
    value.rows[0].alignedSequence = 'CCCCC'; options.proteinId = 'h1';
    const result = await work;
    expect(result.result.protein.sequence).toBe('ACXG');
    expect(result.options.proteinId).toBe('target');
    const stopped = new AbortController(); stopped.abort();
    await expect(createProteinAlignmentExperiment(input(), {}, stopped.signal)).rejects.toThrow('cancelled');
    const pending = new AbortController();
    const computation = createProteinAlignmentExperiment(input(), {}, pending.signal); pending.abort();
    await expect(computation).rejects.toThrow('cancelled');
    await expect(replayProteinAlignmentExperiment('{}', stopped.signal)).rejects.toThrow('cancelled');
  });
});

/** These analytic controls replace coordinates explicitly. They are mathematical
 * fixtures, not biological measurements or newly sourced structures.
 */
async function structureFixture(edit: (reference: ProteinReferenceBundle) => void = () => {}): Promise<ProteinReferenceBundle> {
  const reference = structuredClone(proteinReferenceSnapshot) as ProteinReferenceBundle;
  const chain = reference.chains[0], host = reference.chains[1];
  reference.id = 'synthetic-3-4-5-geometry-control';
  chain.coordinates = [1, 4, 7].map((labelSeqId, index) => ({
    labelSeqId, authSeqId: index === 0 ? -4 : index + 6, insertionCode: index === 0 ? 'A' : '',
    aminoAcid: chain.sequence[labelSeqId - 1], x: index * 3, y: index * 4, z: 0,
  }));
  host.coordinates = [1, 4].map((labelSeqId, index) => ({
    labelSeqId, authSeqId: index + 100, insertionCode: '', aminoAcid: host.sequence[labelSeqId - 1],
    x: index * 100, y: index * 100, z: index === 0 ? 5 : 100,
  }));
  edit(reference);
  const { bundleSha256: _oldHash, ...payload } = reference;
  reference.bundleSha256 = await proteinReferenceContentHash(payload);
  return reference;
}
async function changedStructureReference(edit: (reference: ProteinReferenceBundle) => void): Promise<ProteinReferenceBundle> {
  const reference = structuredClone(proteinReferenceSnapshot) as ProteinReferenceBundle;
  edit(reference);
  const { bundleSha256: _oldHash, ...payload } = reference;
  reference.bundleSha256 = await proteinReferenceContentHash(payload);
  return reference;
}
function renamedProtein(reference: ProteinReferenceBundle, oldId: string, newId: string): void {
  for (const protein of reference.proteins) if (protein.id === oldId) protein.id = newId;
  for (const chain of reference.chains) if (chain.proteinId === oldId) chain.proteinId = newId;
  for (const row of reference.alignment.rows) if (row.proteinId === oldId) row.proteinId = newId;
  for (const embedding of reference.embeddings) if (embedding.proteinId === oldId) embedding.proteinId = newId;
  if (reference.cds.proteinId === oldId) reference.cds.proteinId = newId;
  if (reference.evidence.phageProteinId === oldId) reference.evidence.phageProteinId = newId;
  if (reference.evidence.hostProteinId === oldId) reference.evidence.hostProteinId = newId;
  for (const interaction of reference.domainInteractions) {
    if (interaction.phageProteinId === oldId) interaction.phageProteinId = newId;
    if (interaction.hostProteinId === oldId) interaction.hostProteinId = newId;
  }
}
async function rehashedStructureRecord(record: AnalysisRecord): Promise<AnalysisRecord> {
  return createAnalysisRecord({ method: record.method, seed: record.seed,
    parameters: record.parameters, references: record.references, fields: record.fields,
    inputs: record.inputs.map(({ sha256: _oldHash, ...input }) => input) });
}

describe('Mapped reference protein evidence, independent of illustrative structural scores', () => {
  it('retains full real protein coverage and exact alignment columns without synthetic homologs', async () => {
    const experiment = await createProteinStructureExperiment(proteinReferenceSnapshot);
    const { result, record, reference, options } = experiment;
    expect(options).toEqual({ proteinId: 'lambda-j', chainLabelAsymId: 'D', contactScope: 'assembly',
      contactCutoffAngstrom: 8, minSequenceSeparation: 3 });
    expect(result.protein).toEqual({ id: 'lambda-j', accession: 'P03749', length: 1132 });
    expect(result.residues).toHaveLength(1132);
    expect(result.coverage).toEqual({ proteinResidues: 1132, alignmentResidues: 1132, entropyResidues: 1096,
      insufficientAlignmentResidues: 36, coordinateResidues: 420, unmappedResidues: 712, intrachainContacts: 958, interchainContacts: 0 });
    // Independently enumerated raw two-row columns: M/M at column 5,
    // S/K at column 14 and P/gap at column 42. H=0,1,unavailable respectively.
    expect(result.residues[0].alignment).toEqual({ column: 5, observed: 2, total: 2, gaps: 0, entropyBits: 0 });
    expect(result.residues[5].alignment).toEqual({ column: 14, observed: 2, total: 2, gaps: 0, entropyBits: 1 });
    expect(result.residues[33].alignment).toEqual({ column: 42, observed: 1, total: 2, gaps: 1, entropyBits: null });
    expect(result.residues.filter(row => row.alignment?.entropyBits === 0)).toHaveLength(374);
    expect(result.residues.filter(row => row.alignment?.entropyBits === 1)).toHaveLength(722);
    expect(result.residues[711].coordinate).toBeNull();
    expect(result.residues[712].coordinate).toEqual(reference.chains[0].coordinates[0]);
    expect(result.residues[1131].coordinate?.labelSeqId).toBe(420);
    expect(result.contacts[0]).toMatchObject({ kind: 'intrachain', query: { proteinPosition: 713, labelSeqId: 1, authSeqId: 713, labelAsymId: 'D', authAsymId: 'Z' },
      partner: { proteinPosition: 795 } });
    expect(result.contacts[0].distanceAngstrom).toBeCloseTo(5.831259040721811, 12);
    const closest = [...result.contacts].sort((a, b) => a.distanceAngstrom - b.distanceAngstrom)[0];
    expect([closest.query.proteinPosition, closest.partner.proteinPosition]).toEqual([1103, 1110]);
    expect(closest.distanceAngstrom).toBeCloseTo(3.8222645120399497, 12);
    expect(record.method).toEqual(PROTEIN_STRUCTURE_METHOD);
    expect(record.inputs).toHaveLength(1);
    expect(record.inputs[0]).toMatchObject({ id: 'reference', source: 'external', accession: 'P03749', data: reference });
    expect(record.fields.structure.kind).toBe('sequence-score');
    expect(JSON.stringify(result)).not.toMatch(/"sasa"|"ddg"|"affinityScore"|"predictedHosts"/);
  });

  it('computes three-row Shannon entropy from observed counts and excludes gaps from the denominator', async () => {
    const reference = await structureFixture(bundle => {
      const homolog = structuredClone(bundle.proteins[2]);
      homolog.id = 'synthetic-duplicate-homolog-control';
      bundle.proteins.push(homolog);
      bundle.alignment.rows.push({ proteinId: homolog.id, alignedSequence: bundle.alignment.rows[1].alignedSequence });
    });
    const { result } = await createProteinStructureExperiment(reference, { chainLabelAsymId: null });
    // S,K,K gives -(1/3)log2(1/3)-(2/3)log2(2/3); P,gap,gap
    // is still only one observation and must never become a low entropy score.
    expect(result.residues[5].alignment).toMatchObject({ observed: 3, total: 3, gaps: 0 });
    expect(result.residues[5].alignment!.entropyBits).toBeCloseTo(0.9182958340544896, 14);
    expect(result.residues[33].alignment).toEqual({ column: 42, observed: 1, total: 3, gaps: 2, entropyBits: null });
  });

  it('finds the independently checked one retained interchain pair at 15 Angstroms', async () => {
    const { result } = await createProteinStructureExperiment(proteinReferenceSnapshot, { contactCutoffAngstrom: 15 });
    expect(result.coverage.intrachainContacts).toBe(6622);
    const cross = result.contacts.filter(contact => contact.kind === 'interchain');
    expect(cross).toHaveLength(1);
    expect([cross[0].query.proteinPosition, cross[0].partner.proteinPosition]).toEqual([1050, 101]);
    expect(cross[0].distanceAngstrom).toBeCloseTo(14.8488165858428, 12);
    expect(cross[0].partner).toMatchObject({ proteinId: 'shigella-lamb', labelAsymId: 'A', authAsymId: 'A' });
    expect(result.residues.reduce((sum, row) => sum + (row.interchainNeighbors ?? 0), 0)).toBe(1);
  });

  it('uses inclusive 3-4-5 distances, unordered within-chain pairs and distinct source numbering', async () => {
    const fixture = await structureFixture();
    const { result } = await createProteinStructureExperiment(fixture, { contactCutoffAngstrom: 5 });
    expect(result.coverage.coordinateResidues).toBe(3);
    expect(result.coverage.unmappedResidues).toBe(1129);
    expect(result.contacts.map(pair => [pair.kind, pair.query.proteinPosition, pair.partner.proteinPosition, pair.distanceAngstrom])).toEqual([
      ['intrachain', 713, 716, 5], ['interchain', 713, 25, 5], ['intrachain', 716, 719, 5],
    ]);
    expect(result.contacts[0].query).toMatchObject({ labelSeqId: 1, proteinPosition: 713, authSeqId: -4, insertionCode: 'A' });
    expect(result.residues.filter(row => row.coordinate).map(row => [row.intrachainNeighbors, row.interchainNeighbors, row.comparedResidues, row.nearestNonlocalDistanceAngstrom]))
      .toEqual([[1, 1, 4, 5], [2, 0, 4, 5], [1, 0, 4, 5]]);
    expect(result.residues[713].intrachainNeighbors).toBeNull();
    expect(result.residues[713].nearestNonlocalDistanceAngstrom).toBeNull();
    const justBelow = await createProteinStructureExperiment(fixture, { contactCutoffAngstrom: 4.999 });
    expect(justBelow.result.contacts).toHaveLength(0);
    expect(justBelow.result.residues[712].nearestNonlocalDistanceAngstrom).toBe(5);
  });

  it('applies separation only within chains and distinguishes unexamined cross-chain geometry', async () => {
    const fixture = await structureFixture();
    const distant = await createProteinStructureExperiment(fixture, { minSequenceSeparation: 4, contactCutoffAngstrom: 5 });
    expect(distant.result.contacts.map(contact => contact.kind)).toEqual(['interchain']);
    const chainOnly = await createProteinStructureExperiment(fixture, { contactScope: 'chain', contactCutoffAngstrom: 5 });
    expect(chainOnly.result.contacts).toHaveLength(2);
    expect(chainOnly.result.residues.filter(row => row.coordinate).map(row => row.interchainNeighbors)).toEqual([null, null, null]);
    expect(chainOnly.result.residues[712].comparedResidues).toBe(2);
    expect(chainOnly.result.limitations.join(' ')).toContain('does not mean other chains were compared');
    const noneEligible = await createProteinStructureExperiment(fixture, { contactScope: 'chain', minSequenceSeparation: 10000 });
    expect(noneEligible.result.residues[712]).toMatchObject({ comparedResidues: 0, intrachainNeighbors: 0, nearestNonlocalDistanceAngstrom: null });
  });

  it('keeps absent structure and absent alignment unavailable without losing real sequence length', async () => {
    const aligned = await createProteinStructureExperiment(proteinReferenceSnapshot, { chainLabelAsymId: null });
    expect(aligned.result.chain).toBeNull();
    expect(aligned.result.contacts).toEqual([]);
    expect(aligned.result.coverage).toMatchObject({ coordinateResidues: 0, unmappedResidues: 1132, entropyResidues: 1096 });
    expect(aligned.result.residues.every(row => row.coordinate === null && row.intrachainNeighbors === null && row.interchainNeighbors === null)).toBe(true);
    const receptor = await createProteinStructureExperiment(proteinReferenceSnapshot, { proteinId: 'shigella-lamb', contactScope: 'chain' });
    expect(receptor.result.protein.length).toBe(446);
    expect(receptor.result.alignment.targetPresent).toBe(false);
    expect(receptor.result.residues.every(row => row.alignment === null)).toBe(true);
    expect(receptor.result.coverage.entropyResidues).toBe(0);
    const homolog = await createProteinStructureExperiment(proteinReferenceSnapshot, { proteinId: 'secphi27-j' });
    expect(homolog.result.protein.length).toBe(1192);
    expect(homolog.result.chain).toBeNull();
    expect(homolog.result.coverage.coordinateResidues).toBe(0);
  });

  it('requires an explicit chain choice when several structural copies map to one protein', async () => {
    const reference = await changedStructureReference(bundle => {
      bundle.chains.push({ ...structuredClone(bundle.chains[0]), labelAsymId: 'E', authAsymId: 'Y' });
    });
    await expect(createProteinStructureExperiment(reference)).rejects.toThrow('Several mapped chains');
    const experiment = await createProteinStructureExperiment(reference, { chainLabelAsymId: 'E', contactScope: 'chain' });
    expect(experiment.result.chain?.labelAsymId).toBe('E');
    expect(experiment.result.coverage.intrachainContacts).toBe(958);
    await expect(createProteinStructureExperiment(reference, { chainLabelAsymId: 'A' })).rejects.toThrow('selected source protein');
  });

  it('snapshots asynchronous inputs and returns independent extracted records', async () => {
    const reference = await structureFixture(), options: ProteinStructureOptions = { contactCutoffAngstrom: 5 };
    const pending = createProteinStructureExperiment(reference, options);
    reference.chains[0].coordinates[0].x = 900;
    options.contactCutoffAngstrom = 1;
    const experiment = await pending;
    expect(experiment.options.contactCutoffAngstrom).toBe(5);
    expect(experiment.reference.chains[0].coordinates[0].x).toBe(0);
    expect(experiment.result.contacts).toHaveLength(3);
    const extracted = proteinStructureResultFromRecord(experiment.record);
    extracted.residues[0].aminoAcid = 'W';
    expect(proteinStructureResultFromRecord(experiment.record).residues[0].aminoAcid).toBe('M');
  });

  it('replays complete portable records and rejects recalculated checksums over forged evidence', async () => {
    const original = await createProteinStructureExperiment(await structureFixture(), { contactCutoffAngstrom: 5 });
    const serialized = serializeAnalysisRecord(original.record);
    const replayed = await replayProteinStructureExperiment(serialized);
    expect(serializeAnalysisRecord(replayed.record)).toBe(serialized);
    expect(replayed.result).toEqual(original.result);
    const forged = structuredClone(original.record);
    const result = proteinStructureResultFromRecord(forged);
    result.contacts[0].distanceAngstrom = 0.125;
    forged.fields.structure.value = analysisJson(result);
    const validHashes = await rehashedStructureRecord(forged);
    await expect(parseAnalysisRecord(serializeAnalysisRecord(validHashes))).resolves.toBeDefined();
    await expect(replayProteinStructureExperiment(serializeAnalysisRecord(validHashes))).rejects.toThrow('Fresh protein structure');
    const relabeled = structuredClone(original.record);
    relabeled.fields.structure.limitations = ['Unjustified replacement claim.'];
    await expect(replayProteinStructureExperiment(serializeAnalysisRecord(await rehashedStructureRecord(relabeled)))).rejects.toThrow('Fresh protein structure');
    const changedSource = structuredClone(original.record);
    changedSource.inputs[0].source = 'catalog';
    await expect(replayProteinStructureExperiment(serializeAnalysisRecord(await rehashedStructureRecord(changedSource)))).rejects.toThrow('source evidence differs');
  });

  it('requires method, seed and complete effective settings during fresh replay', async () => {
    const original = await createProteinStructureExperiment(await structureFixture());
    const method = structuredClone(original.record);
    method.method.implementation += ' changed';
    await expect(replayProteinStructureExperiment(serializeAnalysisRecord(await rehashedStructureRecord(method)))).rejects.toThrow('contract differs');
    const seed = structuredClone(original.record);
    seed.seed = 1;
    await expect(replayProteinStructureExperiment(serializeAnalysisRecord(await rehashedStructureRecord(seed)))).rejects.toThrow('contract differs');
    const omitted = structuredClone(original.record);
    omitted.parameters = { proteinId: original.options.proteinId };
    await expect(replayProteinStructureExperiment(serializeAnalysisRecord(await rehashedStructureRecord(omitted)))).rejects.toThrow('settings must be explicit');
  });

  it('changes identity for coordinates, source attribution and effective settings even when contacts are unchanged', async () => {
    const initial = await createProteinStructureExperiment(await structureFixture(), { contactCutoffAngstrom: 5 });
    const changedCoordinate = await createProteinStructureExperiment(await structureFixture(reference => { reference.chains[1].coordinates[1].x++; }), { contactCutoffAngstrom: 5 });
    const changedSource = await createProteinStructureExperiment(await structureFixture(reference => { reference.sources[0].version += '-metadata'; }), { contactCutoffAngstrom: 5 });
    const changedOption = await createProteinStructureExperiment(initial.reference, { contactCutoffAngstrom: 5.001 });
    expect(changedCoordinate.result.contacts).toEqual(initial.result.contacts);
    expect(changedSource.result.contacts).toEqual(initial.result.contacts);
    expect(changedOption.result.contacts).toEqual(initial.result.contacts);
    for (const changed of [changedCoordinate, changedSource, changedOption]) expect(changed.record.cacheKey).not.toBe(initial.record.cacheKey);
  });

  it('exports complete residue/contact tables with unavailable cells, distinct numbering and inert text', async () => {
    const reference = await structureFixture(bundle => {
      renamedProtein(bundle, bundle.cds.proteinId, '=synthetic-query');
      bundle.chains[0].authAsymId = '-author-chain';
    });
    const { record, result } = await createProteinStructureExperiment(reference, { contactCutoffAngstrom: 5 });
    const residues = exportProteinStructureTsv(record, 'residues');
    const contacts = exportProteinStructureTsv(record, 'contacts');
    expect(residues).toContain('including negative numbers');
    expect(residues).toContain('source_attribution=');
    expect(residues).not.toContain(reference.proteins[0].sequence);
    const residueRows = residues.split('\n').filter(line => line && !line.startsWith('#'));
    expect(residueRows).toHaveLength(1133);
    const row = residueRows[713].split('\t');
    expect([row[0], row[7], row[8], row[9]]).toEqual(['713', '1', '-4', 'A']);
    expect(residueRows[714].split('\t').slice(7)).toEqual(Array(10).fill(''));
    const contactRows = contacts.split('\n').filter(line => line && !line.startsWith('#'));
    expect(contactRows).toHaveLength(result.contacts.length + 1);
    expect(contactRows[1].split('\t')[1]).toBe("'=synthetic-query");
    expect(contactRows[1].split('\t')[3]).toBe("'-author-chain");
    expect(contactRows[1].split('\t')[6]).toBe('-4');
    expect(() => exportProteinStructureTsv(record, 'unknown' as 'residues')).toThrow('Choose residues or contacts');
  });

  it('refuses invalid, unknown and excessive settings before accepting an experiment', async () => {
    const reference = await parseProteinReferenceBundle(proteinReferenceSnapshot);
    for (const options of [{ contactCutoffAngstrom: 0 }, { contactCutoffAngstrom: NaN }, { contactCutoffAngstrom: 30.01 },
      { minSequenceSeparation: 0 }, { minSequenceSeparation: 1.5 }, { minSequenceSeparation: 10001 },
      { proteinId: 'missing' }, { chainLabelAsymId: 'Z' }, { contactScope: 'other' }, { obsolete: undefined }]) {
      expect(() => resolveProteinStructureOptions(reference, options as ProteinStructureOptions)).toThrow();
      await expect(createProteinStructureExperiment(reference, options as ProteinStructureOptions)).rejects.toThrow();
    }
    await expect(createProteinStructureExperiment(null)).rejects.toThrow('Invalid protein reference');
    await expect(createProteinStructureExperiment({ description: 'x'.repeat(PROTEIN_STRUCTURE_LIMITS.referenceBytes + 1) })).rejects.toThrow('limit');
  });

  it('refuses large results without silently truncating or fabricating an empty contact list', async () => {
    // Independent full distance matrix at 30 A contains 22,403 intrachain and
    // 605 interchain pairs: this deliberately exceeds the 20,000 contact cap.
    await expect(createProteinStructureExperiment(proteinReferenceSnapshot, { contactCutoffAngstrom: 30 })).rejects.toThrow('20,000 contacts');
    const longIds = await changedStructureReference(reference => renamedProtein(reference, reference.cds.proteinId, 'protein-' + 'x'.repeat(8192)));
    await expect(parseProteinReferenceBundle(longIds)).resolves.toBeDefined();
    await expect(createProteinStructureExperiment(longIds)).rejects.toThrow('10240 KiB');
    const overflow = await structureFixture(reference => {
      reference.chains[0].coordinates[0].x = 1e308;
      reference.chains[0].coordinates[1].x = -1e308;
    });
    await expect(createProteinStructureExperiment(overflow)).rejects.toThrow('nonfinite C-alpha');
  });

  it('cancels before work and during asynchronous reference validation', async () => {
    const stopped = new AbortController();
    stopped.abort();
    await expect(createProteinStructureExperiment(proteinReferenceSnapshot, {}, stopped.signal)).rejects.toThrow('cancelled');
    const pending = new AbortController();
    const work = createProteinStructureExperiment(proteinReferenceSnapshot, {}, pending.signal);
    pending.abort();
    await expect(work).rejects.toThrow('cancelled');
    await expect(replayProteinStructureExperiment('{}', stopped.signal)).rejects.toThrow('cancelled');
  });
});


describe('local mmCIF geometry, exact exports and replay', () => {
  const content = 'data_literal\nloop_\n' + ['group_PDB', 'type_symbol', 'label_atom_id', 'label_alt_id', 'label_comp_id', 'label_asym_id',
    'label_seq_id', 'auth_asym_id', 'auth_seq_id', 'pdbx_PDB_ins_code', 'Cartn_x', 'Cartn_y', 'Cartn_z', 'occupancy', 'pdbx_PDB_model_num']
    .map(name => '_atom_site.' + name).join('\n') + '\n' + [
      'ATOM C CA . ALA A 1 Z -2 ? 0 0 0 1 1',
      'ATOM C CA . ASP A 3 Z 10 A 3 4 0 1 1',
      'ATOM C CA . GLY A 6 Z 10 B 0 0 12 1 1',
    ].join('\n') + '\n#\n';
  const input = () => prepareProteinCoordinateInput(content, '>target private sequence\nMKACDEFGH\n', 'literal.cif',
    { labelAsymId: 'A', proteinStart: 3 }, { kind: 'local', description: 'Literal coordinate control, not a biological structure', reference: null });

  it('agrees with independently enumerated 5/12/13-Angstrom pairs and preserves missing residues', async () => {
    const experiment = await createProteinCoordinateExperiment(input(), { contactCutoffAngstrom: 12, minSequenceSeparation: 3 });
    const { result, record } = experiment;
    expect(result.coverage).toEqual({ proteinResidues: 9, coordinateResidues: 3, unmappedResidues: 6, intrachainContacts: 1 });
    expect(result.contacts.map(row => [row.query.proteinPosition, row.partner.proteinPosition, row.distanceAngstrom])).toEqual([[3, 8, 12]]);
    expect(result.residues.filter(row => row.coordinate).map(row =>
      [row.position, row.intrachainNeighbors, row.comparedResidues, row.nearestNonlocalDistanceAngstrom])).toEqual([
      [3, 1, 1, 12], [5, 0, 1, 13], [8, 1, 2, 12],
    ]);
    expect(result.residues[3]).toEqual({ position: 4, aminoAcid: 'C', alignment: null, coordinate: null,
      intrachainNeighbors: null, interchainNeighbors: null, comparedResidues: null, nearestNonlocalDistanceAngstrom: null });
    expect(result.residues.every(row => row.alignment === null && row.interchainNeighbors === null)).toBe(true);
    expect(record.method).toEqual(PROTEIN_COORDINATE_METHOD);
    expect(record.inputs[0].source).toBe('local');
    expect(record.inputs[0].accession).toBeNull();
    expect(record.fields.alignment.kind).toBe('unavailable');
    expect(record.inputs[0].data).toEqual(analysisJson(input()));
  });

  it('uses inclusive cutoff and polymer separation, with zero neighbors distinct from missing geometry', async () => {
    const tight = await createProteinCoordinateExperiment(input(), { contactCutoffAngstrom: 5, minSequenceSeparation: 1 });
    expect(tight.result.contacts.map(row => [row.query.proteinPosition, row.partner.proteinPosition, row.distanceAngstrom])).toEqual([[3, 5, 5]]);
    expect(tight.result.residues[7].intrachainNeighbors).toBe(0);
    expect(tight.result.residues[7].nearestNonlocalDistanceAngstrom).toBe(12);
    const noEligible = await createProteinCoordinateExperiment(input(), { minSequenceSeparation: 10 });
    expect(noEligible.result.residues[2].intrachainNeighbors).toBe(0);
    expect(noEligible.result.residues[2].comparedResidues).toBe(0);
    expect(noEligible.result.residues[2].nearestNonlocalDistanceAngstrom).toBeNull();
    await expect(createProteinCoordinateExperiment(input(), { contactScope: 'assembly' })).rejects.toThrow(/assembly/);
    await expect(createProteinCoordinateExperiment(input(), { chainLabelAsymId: null })).rejects.toThrow(/explicitly/);
  });

  const alignedInput = () => ({ ...input(), alignment: { proteinId: 'msa-target', input: parseProteinAlignmentFasta(
    '>msa-target\n-MKACD-EFGH-\n>row2\n-MK-CN-EF-H-\n>row3\nAMX-CXYEYGXT\n>row4\n--KXC--EFGX-\n',
    'observed-alignment.faa', { kind: 'local', description: 'Independent supplied MSA', reference: 'Alignment notebook' }) } });

  it('joins exact alignment columns with partial geometry without treating missing data as zero', async () => {
    const experiment = await createProteinCoordinateExperiment(alignedInput(), { contactCutoffAngstrom: 12, minSequenceSeparation: 3 });
    const { result, record } = experiment;
    expect(record.method).toEqual(ALIGNED_PROTEIN_COORDINATE_METHOD);
    expect(result.alignment).toEqual({ proteinId: 'msa-target', rows: 4, columns: 12 });
    expect(result.residues.map(row => row.alignment!.column)).toEqual([2, 3, 4, 5, 6, 8, 9, 10, 11]);
    expect(result.residues[2].alignment).toEqual({ column: 4, observed: 1, total: 4, gaps: 2, unknown: 1, counts: { A: 1 }, entropyBits: null });
    expect(result.residues[4].alignment).toEqual({ column: 6, observed: 2, total: 4, gaps: 1, unknown: 1, counts: { D: 1, N: 1 }, entropyBits: 1 });
    expect(result.residues[6].alignment!.entropyBits).toBeCloseTo(0.8112781244591328, 14);
    expect(result.residues[3].alignment!.entropyBits).toBe(0);
    expect(result.residues[3].coordinate).toBeNull();
    expect(result.residues[2].coordinate!.authSeqId).toBe(-2);
    expect(result.residues[7].coordinate!.insertionCode).toBe('B');
    expect(result.coverage).toEqual({ proteinResidues: 9, coordinateResidues: 3, unmappedResidues: 6, intrachainContacts: 1,
      alignmentResidues: 9, entropyResidues: 8, insufficientAlignmentResidues: 1, coordinateAndEntropyResidues: 2 });
    const geometry = await createProteinCoordinateExperiment(input(), experiment.options);
    expect(result.contacts).toEqual(geometry.result.contacts);
    expect(result.residues.map(({ alignment: _alignment, ...row }) => row))
      .toEqual(geometry.result.residues.map(({ alignment: _alignment, ...row }) => row));
    expect(record.fields.alignment.kind).toBe('sequence-score');
    expect(record.fields.alignment.coverage).toEqual({ available: 8, total: 9, unit: 'residues' });
  });

  it('replays and exports attached evidence, refuses forged diversity, and identifies both supplied sources', async () => {
    const experiment = await createProteinCoordinateExperiment(alignedInput());
    const saved = serializeAnalysisRecord(experiment.record);
    const replay = await replayProteinCoordinateExperiment(saved);
    expect(serializeAnalysisRecord(replay.record)).toBe(saved);
    const table = exportProteinCoordinateTsv(replay.record);
    expect(table).toContain('alignment_source_attribution=');
    expect(table).toContain('Alignment notebook');
    const rows = table.split('\n').filter(line => line && !line.startsWith('#'));
    expect(rows[0].split('\t').slice(-7)).toEqual(['alignment_column_1based', 'observed_rows', 'total_rows', 'gaps', 'unknown_rows', 'amino_acid_counts', 'entropy_bits']);
    expect(rows[3].split('\t').slice(-7)).toEqual(['4', '1', '4', '2', '1', '"{""A"":1}"', '']);
    expect(rows[5].split('\t').slice(-7)).toEqual(['6', '2', '4', '1', '1', '"{""D"":1,""N"":1}"', '1']);
    const changed = alignedInput(); changed.alignment.input.source.reference = 'Revised attribution';
    expect((await createProteinCoordinateExperiment(changed)).record.resultId).not.toBe(experiment.record.resultId);
    const changedFields = structuredClone(experiment.record.fields);
    (changedFields.geometry.value as any).residues[4].alignment.entropyBits = 0;
    const forged = await createAnalysisRecord({ ...experiment.record, fields: changedFields });
    await expect(replayProteinCoordinateExperiment(serializeAnalysisRecord(forged))).rejects.toThrow(/differs/);
    const wrongVersion = await createAnalysisRecord({ ...experiment.record, method: PROTEIN_COORDINATE_METHOD });
    await expect(replayProteinCoordinateExperiment(serializeAnalysisRecord(wrongVersion))).rejects.toThrow(/method/);
    const demo = alignedInput(); demo.alignment.input.source.kind = 'demo';
    const teaching = await createProteinCoordinateExperiment(demo);
    expect(teaching.record.fields.geometry.kind).toBe('demo');
    expect(teaching.record.fields.alignment.kind).toBe('demo');
    expect(teaching.input.source.kind).toBe('local');
  });

  it('exports every mapped and missing residue and recomputes the complete source identity', async () => {
    const first = await createProteinCoordinateExperiment(input(), { contactCutoffAngstrom: 12, minSequenceSeparation: 3 });
    const text = serializeAnalysisRecord(first.record);
    const replay = await replayProteinCoordinateExperiment(text);
    expect(serializeAnalysisRecord(replay.record)).toBe(text);
    const residues = exportProteinCoordinateTsv(replay.record).split('\n').filter(line => line && !line.startsWith('#'));
    expect(residues).toHaveLength(10);
    expect(residues[3]).toBe('3\tA\tA\tZ\t1\t-2\t\t0\t0\t0\t1\t1\t12');
    expect(residues[4]).toBe('4\tC\tA\tZ\t\t\t\t\t\t\t\t\t');
    const contacts = exportProteinCoordinateTsv(replay.record, 'contacts').split('\n').filter(line => line && !line.startsWith('#'));
    expect(contacts).toHaveLength(2);
    expect(contacts[1]).toBe('target\tA\tZ\t3\t1\t-2\t\tA\ttarget\tA\tZ\t8\t6\t10\tB\tG\t12');
    const changed = input(); changed.structure.content += '# changed supplied text\n';
    expect((await createProteinCoordinateExperiment(changed, first.options)).record.resultId).not.toBe(first.record.resultId);
  });

  it('rejects a rehashed forged distance and preserves an explicitly declared demonstration', async () => {
    const original = await createProteinCoordinateExperiment(input(), { contactCutoffAngstrom: 12, minSequenceSeparation: 3 });
    const forgedFields = structuredClone(original.record.fields);
    (forgedFields.geometry.value as any).contacts[0].distanceAngstrom = 9;
    const forged = await createAnalysisRecord({ ...original.record, fields: forgedFields });
    await expect(replayProteinCoordinateExperiment(serializeAnalysisRecord(forged))).rejects.toThrow(/differs/);
    const demo = input(); demo.source.kind = 'demo';
    expect((await createProteinCoordinateExperiment(demo)).record.fields.geometry.kind).toBe('demo');
  });

  it('uses the same distances as the retained real Lambda chain without requiring receptor/embedding metadata', async () => {
    const reference = await parseProteinReferenceBundle(proteinReferenceSnapshot);
    const target = reference.proteins.find(row => row.id === reference.cds.proteinId)!;
    const chain = reference.chains.find(row => row.proteinId === target.id)!;
    const aa3: Record<string, string> = { A:'ALA', R:'ARG', N:'ASN', D:'ASP', C:'CYS', Q:'GLN', E:'GLU', G:'GLY', H:'HIS',
      I:'ILE', L:'LEU', K:'LYS', M:'MET', F:'PHE', P:'PRO', S:'SER', T:'THR', W:'TRP', Y:'TYR', V:'VAL' };
    // This is a transparent mmCIF re-encoding of retained CC0 observed coordinates,
    // not an assertion that this generated text is the original downloaded file.
    const realCif = content.slice(0, content.indexOf('\nATOM')) + '\n' + chain.coordinates.map(atom => [
      'ATOM', 'C', 'CA', '.', aa3[atom.aminoAcid], chain.labelAsymId, atom.labelSeqId, chain.authAsymId,
      atom.authSeqId, atom.insertionCode || '?', atom.x, atom.y, atom.z, 1, 1,
    ].join(' ')).join('\n') + '\n#\n';
    const local = prepareProteinCoordinateInput(realCif, '>' + target.id + '\n' + target.sequence, 'Retained 8XCJ chain coordinates',
      { labelAsymId: chain.labelAsymId, proteinStart: chain.start },
      { kind: 'local', description: 'C-alpha records re-encoded from the pinned Lambda reference bundle', reference: reference.bundleSha256 });
    const supplied = await createProteinCoordinateExperiment(local);
    const deposited = await createProteinStructureExperiment(reference, { contactScope: 'chain' });
    expect(supplied.result.contacts).toEqual(deposited.result.contacts);
    expect(supplied.result.residues.map(row => row.coordinate)).toEqual(deposited.result.residues.map(row => row.coordinate));
    expect(supplied.result.coverage.coordinateResidues).toBe(420);
  });

  const partnerInput = () => ({ ...input(),
    structure: { ...input().structure, content: content.replace('\n#\n', '\n' + [
      'ATOM C CA . GLY B 1 Y -8 A 0 0 4 1 1',
      'ATOM C CA . THR B 3 Y -8 B 3 0 0 1 1',
      'ATOM C CA . ALA C 1 W 1 ? 0 0 0 1 1', // Unselected chain cannot enter geometry.
    ].join('\n') + '\n#\n') },
    partners: [{ protein: { id: 'partner', description: 'Literal partner protein', sequence: 'MGAT' },
      labelAsymId: 'B', proteinStart: 2, alternateLocation: null }] });

  it('computes independent query-to-partner distances with exact chain, protein and author identities', async () => {
    const experiment = await createProteinCoordinateExperiment(partnerInput(), { contactCutoffAngstrom: 5, minSequenceSeparation: 1 });
    const { result, record } = experiment;
    expect(record.method).toEqual(PARTNER_PROTEIN_COORDINATE_METHOD);
    expect(experiment.options.contactScope).toBe('assembly');
    expect(result.contacts.map(row => [row.kind, row.query.proteinPosition, row.partner.proteinPosition, row.distanceAngstrom])).toEqual([
      ['intrachain', 3, 5, 5], ['interchain', 3, 2, 4], ['interchain', 3, 4, 3], ['interchain', 5, 4, 4],
    ]);
    expect(result.contacts[1].partner).toEqual({ proteinId: 'partner', labelAsymId: 'B', authAsymId: 'Y',
      proteinPosition: 2, labelSeqId: 1, authSeqId: -8, insertionCode: 'A', aminoAcid: 'G' });
    expect(result.residues.filter(row => row.coordinate).map(row => [row.interchainNeighbors, row.comparedResidues, row.nearestNonlocalDistanceAngstrom]))
      .toEqual([[2, 4, 3], [1, 4, 4], [0, 4, 8]]);
    expect(result.residues[3].interchainNeighbors).toBeNull();
    expect(result.coverage).toEqual({ proteinResidues: 9, coordinateResidues: 3, unmappedResidues: 6,
      intrachainContacts: 1, partnerChains: 1, partnerCoordinateResidues: 2, interchainContacts: 3 });
    expect(result.partners![0]).toMatchObject({ protein: { id: 'partner', length: 4 }, coordinateResidues: 2,
      unmappedResidues: 2, compared: true, contacts: 3, structure: { labelAsymId: 'B', authAsymId: 'Y', model: 1, proteinStart: 2 } });
    const tsv = exportProteinCoordinateTsv(record, 'contacts').split('\n').filter(line => line && !line.startsWith('#'));
    expect(tsv[0].split('\t')[0]).toBe('kind');
    expect(tsv[2]).toBe('interchain\ttarget\tA\tZ\t3\t1\t-2\t\tA\tpartner\tB\tY\t2\t1\t-8\tA\tG\t4');
    expect(exportProteinCoordinateTsv(record)).toContain('interchain_neighbors');
    expect(exportProteinCoordinateTsv(record)).toContain('partner_coverage=');
  });

  it('applies sequence separation only within chains and distinguishes uncomputed partner contacts from zero', async () => {
    const experiment = await createProteinCoordinateExperiment(partnerInput(), { contactCutoffAngstrom: 3, minSequenceSeparation: 10000 });
    expect(experiment.result.contacts.map(row => [row.kind, row.query.proteinPosition, row.partner.proteinPosition, row.distanceAngstrom]))
      .toEqual([['interchain', 3, 4, 3]]);
    const tighter = await createProteinCoordinateExperiment(partnerInput(), { contactCutoffAngstrom: 2.999, minSequenceSeparation: 10000 });
    expect(tighter.result.coverage.interchainContacts).toBe(0);
    expect(tighter.result.partners![0].contacts).toBe(0);
    const chainOnly = await createProteinCoordinateExperiment(partnerInput(), { contactScope: 'chain', contactCutoffAngstrom: 5, minSequenceSeparation: 1 });
    expect(chainOnly.result.coverage.interchainContacts).toBeNull();
    expect(chainOnly.result.partners![0].compared).toBe(false);
    expect(chainOnly.result.partners![0].contacts).toBeNull();
    expect(chainOnly.result.residues.every(row => row.interchainNeighbors === null)).toBe(true);
    expect(chainOnly.result.contacts.map(row => row.kind)).toEqual(['intrachain']);
  });

  it('replays partner evidence and rejects rehashed source, coverage, geometry and method substitutions', async () => {
    const original = await createProteinCoordinateExperiment(partnerInput(), { contactCutoffAngstrom: 5, minSequenceSeparation: 1 });
    const saved = serializeAnalysisRecord(original.record);
    const replay = await replayProteinCoordinateExperiment(saved);
    expect(serializeAnalysisRecord(replay.record)).toBe(saved);
    expect(exportProteinCoordinateTsv(replay.record, 'contacts')).toBe(exportProteinCoordinateTsv(original.record, 'contacts'));
    const edits: Array<(record: AnalysisRecord) => void> = [
      record => { (record.fields.geometry.value as any).contacts[1].distanceAngstrom = 2; },
      record => { (record.fields.geometry.value as any).partners[0].coordinateResidues = 4; },
      record => { (record.inputs[0].data as any).partners[0].protein.sequence = 'MGAA'; },
      record => { (record.inputs[0].data as any).structure.content = (record.inputs[0].data as any).structure.content.replace(
        'ATOM C CA . GLY B 1 Y -8 A 0 0 4 1 1', 'ATOM C CA . GLY B 1 Y -8 A 0 0 2 1 1'); },
      record => { record.inputs[0].description = 'A different source identity'; },
      record => { record.method = ALIGNED_PROTEIN_COORDINATE_METHOD; },
    ];
    for (const edit of edits) {
      const changed = structuredClone(original.record); edit(changed);
      const forged = await createAnalysisRecord(changed);
      await expect(replayProteinCoordinateExperiment(serializeAnalysisRecord(forged))).rejects.toThrow();
    }
    const aligned = { ...partnerInput(), alignment: alignedInput().alignment };
    const combined = await createProteinCoordinateExperiment(aligned, original.options);
    expect(combined.record.method.version).toBe('3');
    expect(combined.result.contacts).toEqual(original.result.contacts);
    expect(combined.result.residues[4].alignment!.entropyBits).toBe(1);
    expect(serializeAnalysisRecord((await replayProteinCoordinateExperiment(serializeAnalysisRecord(combined.record))).record))
      .toBe(serializeAnalysisRecord(combined.record));
    expect(exportProteinCoordinateTsv(combined.record)).toContain('alignment_column_1based');
  });

  it('binds exact source bytes while allowing a rehashed comment-only source with a new identity', async () => {
    const original = await createProteinCoordinateExperiment(partnerInput(), { contactCutoffAngstrom: 5, minSequenceSeparation: 1 });
    const changed = structuredClone(original.record);
    (changed.inputs[0].data as any).structure.content += '# changed source bytes\n';
    // The original hashes cannot vouch for even a numerically irrelevant edit.
    await expect(replayProteinCoordinateExperiment(serializeAnalysisRecord(changed))).rejects.toThrow();
    const identified = await createAnalysisRecord(changed);
    const replay = await replayProteinCoordinateExperiment(serializeAnalysisRecord(identified));
    expect(replay.record.inputs[0].sha256).not.toBe(original.record.inputs[0].sha256);
    expect(replay.record.cacheKey).not.toBe(original.record.cacheKey);
    expect(replay.record.resultId).not.toBe(original.record.resultId);
    expect(replay.result).toEqual(original.result);
    expect(replay.input.structure.content).toBe((changed.inputs[0].data as any).structure.content);
    expect(serializeAnalysisRecord(replay.record)).toBe(serializeAnalysisRecord(identified));
  });

  it('keeps numerical geometry independent of atom row ordering without discarding raw input identity', async () => {
    const original = partnerInput(), reversed = structuredClone(original);
    reversed.structure.content = original.structure.content.replace(
      'ATOM C CA . GLY B 1 Y -8 A 0 0 4 1 1\nATOM C CA . THR B 3 Y -8 B 3 0 0 1 1',
      'ATOM C CA . THR B 3 Y -8 B 3 0 0 1 1\nATOM C CA . GLY B 1 Y -8 A 0 0 4 1 1');
    const first = await createProteinCoordinateExperiment(original), second = await createProteinCoordinateExperiment(reversed);
    expect(first.result).toEqual(second.result);
    expect(first.record.resultId).not.toBe(second.record.resultId);
  });

  it('honors cancellation and refuses budgets without returning partial geometry', async () => {
    const controller = new AbortController(); controller.abort();
    await expect(createProteinCoordinateExperiment(input(), {}, controller.signal)).rejects.toThrow(/cancelled/);
    await expect(createProteinCoordinateExperiment(input(), { contactCutoffAngstrom: Infinity })).rejects.toThrow(/cutoff/);
    await expect(createProteinCoordinateExperiment(input(), { contactCutoffAngstrom: null as unknown as number })).rejects.toThrow(/cutoff/);
    await expect(createProteinCoordinateExperiment(input(), { minSequenceSeparation: null as unknown as number })).rejects.toThrow(/separation/);
  });
});
