import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, readFile, stat, lstat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { EventEmitter } from 'node:events';
import { createDotPlotExperiment, exportDotPlotExperimentTsv } from '../../core/src/analysis/dot-plot';
import { createRestrictionDigestRecord, exportRestrictionDigestTsv } from '../../core/src/analysis/restriction-digest';
import { createCompatibilityExperiment, exportCompatibilityPairsTsv, type CompatibilityInput, type CompatibilityResult } from '../../core/src/analysis/alignment-compatibility';
import { createSpacerRecord, searchSpacerReferences, type SpacerGenome, type SpacerLibrary, type ReferenceSpacerHit } from '../../core/src/analysis/spacer-reference';
import { exportAttachmentProductsFasta, replayAttachmentExperiment, replayProphageExcisionRecord,
  type AttachmentReconstructionInput, type ProphageExcisionInput } from '../../core/src/analysis/prophage-excision';
import { createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../../core/src/analysis-result';
import { analyzeCodonSelection, createCodonSelectionRecord, type CodonAlignmentInput, type CodonSelectionResult } from '../../core/src/analysis/codon-selection';
import { analyzeAbundanceDataset, createAbundanceAnalysisRecord, type AbundanceDataset, type AbundanceAssociation } from '../../core/src/analysis/abundance';
import { createEpistasisAssayExperiment, type EpistasisAssayDataset, type EpistasisAssayResult } from '../../core/src/analysis/epistasis-evidence';
import { parseWorkflowCommand, researchWorkflowMain, runTerminalResearchWorker,
  type TerminalWorker, type WorkflowRuntime } from '../../../scripts/research-workflow';
import { executeTerminalResearchRequest, validateTerminalResearchRequest,
  type TerminalResearchRequest, type TerminalResearchResult } from './research-replay.worker';

import { replayAnalysisRecord } from '../../core/src/analysis-replay';
import { importLocalGenomes } from '../../core/src/genome-import';
import { createReferenceCodonExperiment, referenceGenomeFromPhage } from '../../core/src/analysis/codon-reference';
import { createCodonReferenceCorpus } from '../../core/src/analysis/codon-reference-corpus';
import { createGenomeComparisonExperiment, type ComparisonGenomeInput } from '../../comparison/src/comparison-experiment';
import { buildAlignmentPangenome, createAlignmentPangenomeRecord, type PangenomeInput, type AlignmentPangenome } from '../../core/src/analysis/alignment-pangenome';
import { createAlignedPhylogenyExperiment, createPangenomePhylogenyExperiment } from '../../core/src/analysis/aligned-phylogeny';
import { executeNonBDNARequest, DEFAULT_NON_B_DNA_OPTIONS, exportNonBDNATsv } from '../../core/src/analysis/non-b-dna';
import { executePeriodicityRequest, resolvePeriodicityOptions, exportPeriodicityTsv,
  type PeriodicityAnalysis } from '../../core/src/analysis/periodicity';

const signal = () => new AbortController().signal;
async function fixtures() {
  const dot = (await createDotPlotExperiment({ sequence: 'anNt', accession: 'PRIVATE.1', source: 'local' }, { bins: 2, window: 2 })).record;
  // One circular EcoRI cut wraps the full-length molecule: [1,8) then [0,1).
  const digest = await createRestrictionDigestRecord('GAATTCAA', { enzymes: ['EcoRI'], topology: 'circular' }, { accession: 'CIRCLE.1', source: 'local' });
  return [dot, digest];
}
async function resign(record: AnalysisRecord, change: (copy: AnalysisRecord) => void) {
  const copy = structuredClone(record); change(copy);
  return serializeAnalysisRecord(await createAnalysisRecord({
    method: copy.method, parameters: copy.parameters, seed: copy.seed, references: copy.references, fields: copy.fields,
    inputs: copy.inputs.map(({ sha256: _sha, ...input }) => input),
  }));
}
async function invoke(args: string[], runtime: WorkflowRuntime = {}) {
  let output = '', error = '';
  const code = await researchWorkflowMain(args, value => { output += value; }, value => { error += value; }, runtime, 'phage-explorer workflow');
  return { code, output, error };
}
async function workspace() { return mkdtemp(join(tmpdir(), 'phage-experiment-test-')); }
async function absent(path: string) {
  await assert.rejects(lstat(path), (cause: NodeJS.ErrnoException) => cause.code === 'ENOENT');
}

describe('standalone periodicity experiments', () => {
  async function periodicityFixture() {
    return executePeriodicityRequest({ sequence: 'AT'.repeat(32) + 'N'.repeat(64),
      source: { name: '=Private periodicity source', accession: 'PRIVATE.PERIOD.1', source: 'local' },
      options: resolvePeriodicityOptions({ encoding: 'purine', windowSize: 64, stepSize: 64,
        minPeriod: 1, maxPeriod: 4, minValidPairs: 1, candidateThreshold: 0.75,
        maxTopPeriods: 4, maxCandidates: 10 }) });
  }

  it('recomputes missing cells and resolved-pair coverage in shared and native workers', async () => {
    const experiment = await periodicityFixture();
    assert.deepEqual(experiment.analysis.spectrum.values, [0, null, 1, null, 0, null, 1, null]);
    assert.deepEqual(experiment.analysis.spectrum.validPairs, [63, 0, 62, 0, 61, 0, 60, 0]);
    const content = '\uFEFF\n' + JSON.stringify(experiment.record) + '\n';
    const shared = await replayAnalysisRecord(content);
    const native = await runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'json' }, signal());
    assert(native.type === 'experiment-replayed');
    assert.deepEqual(shared.record, experiment.record);
    assert.equal(native.exportText, shared.exportText);
    assert.equal(native.report.inputRecordSha256, createHash('sha256').update(content).digest('hex'));
    assert.equal(native.report.resultId, experiment.record.resultId);
    assert.equal(native.report.verified, true);
    assert.deepEqual(shared.formats, ['json', 'tsv']);
    assert.equal((await replayAnalysisRecord(content, 'none')).exportText, null);
    assert(!JSON.stringify(native.report).includes('Private periodicity source'));
    assert(!JSON.stringify(native.report).includes(experiment.request.sequence));
  });

  it('exports every lag/window through the CLI, preserves missing cells, and never overwrites evidence', async () => {
    const experiment = await periodicityFixture(), dir = await workspace();
    const input = join(dir, 'periodicity.json'), output = join(dir, 'all-periodicity.tsv');
    const content = '\uFEFF\n' + JSON.stringify(experiment.record) + '\n';
    await writeFile(input, content);
    const replay = await invoke(['replay-experiment', '--input', input, '--format', 'tsv', '--output', output]);
    assert.equal(replay.code, 0, replay.error);
    assert.equal(JSON.parse(replay.output).verified, true);
    const table = await readFile(output, 'utf8');
    assert.equal(table, exportPeriodicityTsv(experiment.record));
    const lines = table.split('\n').filter(line => line && !line.startsWith('#'));
    assert.equal(lines.length, 9);
    assert.equal(lines[1], '0\t64\t1\t63\t63\t0');
    assert.equal(lines[2], '64\t128\t1\t0\t63\t');
    assert.equal(lines[8], '64\t128\t4\t0\t60\t');
    assert.equal((await stat(output)).mode & 0o777, 0o600);
    assert(!replay.output.includes('Private periodicity source'));
    assert(!replay.output.includes(experiment.request.sequence));
    assert.notEqual((await invoke(['replay-experiment', '--input', input, '--format', 'tsv', '--output', output])).code, 0);
    assert.notEqual((await invoke(['replay-experiment', '--input', input, '--output', input])).code, 0);
    assert.equal(await readFile(input, 'utf8'), content);
    assert.equal(await readFile(output, 'utf8'), table);

    const rejectedOutput = join(dir, 'unsupported.fasta');
    const rejected = await invoke(['replay-experiment', '--input', input, '--format', 'fasta', '--output', rejectedOutput]);
    assert.equal(rejected.code, 1); assert.match(rejected.error, /FASTA output is defined only/);
    await absent(rejectedOutput);
  });

  it('rejects a validly rehashed false score without creating a verified output', async () => {
    const experiment = await periodicityFixture();
    const content = await resign(experiment.record, copy => {
      const analysis = copy.fields.analysis.value as unknown as PeriodicityAnalysis;
      // Changing a clipped lag-1 score leaves the winning lag and candidate
      // unchanged, so integrity alone must never count as numerical replay.
      analysis.spectrum.values[0] = 0.25;
      const lag = analysis.topPeriods.find(row => row.period === 1)!;
      lag.meanScore = 0.25; lag.maxScore = 0.25;
    });
    await parseAnalysisRecord(content);
    await assert.rejects(replayAnalysisRecord(content));
    await assert.rejects(runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'json' }, signal()));
    const dir = await workspace(), input = join(dir, 'false-periodicity.json'), output = join(dir, 'must-not-exist.tsv');
    await writeFile(input, content);
    const rejected = await invoke(['replay-experiment', '--input', input, '--format', 'tsv', '--output', output]);
    assert.equal(rejected.code, 1); assert.equal(rejected.output, '');
    await absent(output); assert.equal(await readFile(input, 'utf8'), content);
  });
});

async function measuredAssayRecord(): Promise<AnalysisRecord> {
  const dataset: EpistasisAssayDataset = {
    format: 'phage-explorer-epistasis-assay', version: 1, name: 'Independent four-genotype control',
    source: { kind: 'demo', description: 'Hand-derived arithmetic, not biological measurements', reference: null, license: 'CC0-1.0' },
    protein: { id: 'Private peptide source sentinel', accession: null, sequence: 'ACD' },
    assay: { name: 'Declared synthetic response', units: 'response units', conditions: 'Two independent observations per genotype',
      scale: 'identity', replicateDesign: 'independent' },
    observations: ['WT', 'A1V', 'C2S', 'A1V:C2S'].flatMap((variant, index) => [-1, 1].map((delta, replicate) => ({
      variant, replicateId: 'rep-' + replicate, value: [10, 12, 13, 18][index] + delta,
    }))),
  };
  return (await createEpistasisAssayExperiment(dataset, { bootstrapSamples: 200, seed: 17 })).record;
}



async function standaloneReferenceCodonRecords(): Promise<AnalysisRecord[]> {
  const records: AnalysisRecord[] = [];
  for (const geneticCode of [11, 4] as const) {
    const genbank = (id: string, sequence: string) => ({ name: id + '.gb', text:
      `LOCUS       ${id} ${sequence.length} bp DNA linear\nACCESSION   ${id}\nFEATURES             Location/Qualifiers\n`
      + `     CDS             1..${sequence.length}\n                     /transl_table=${geneticCode}\nORIGIN\n        1 ${sequence}\n//\n` });
    // Standard code: AAA/AAG encode Lys. Table 4: TGG/TGA both encode Trp.
    const querySequence = geneticCode === 11 ? 'ATGAAAAAGTAA' : 'ATGTGGTGATAA';
    const sourceSequence = geneticCode === 11 ? 'ATGAAAAAAAAAAAGTAA' : 'ATGTGGTGGTGGTGATAA';
    const query = (await importLocalGenomes(genbank('QUERY', querySequence))).genomes[0];
    const reference = JSON.stringify({ format: 'phage-explorer-codon-reference', version: 1,
      name: 'Hand-counted supplied reference', organism: 'Synthetic', geneticCode,
      source: { citation: 'Eight major and two minor synonymous codons, not measured expression', version: '1' },
      counts: geneticCode === 11 ? { AAA: 8, AAG: 2 } : { TGG: 8, TGA: 2 } });
    const counts = await createReferenceCodonExperiment(referenceGenomeFromPhage(query.phage), query.sequence, reference);
    assert.equal(counts.analysis.summary.cai, 0.5); // sqrt(1 * 2/8), with Met and the terminal stop excluded.
    const corpus = await createCodonReferenceCorpus(genbank('SOURCE', sourceSequence), {
      name: 'Recounted source reference', organism: 'Synthetic', geneticCode, version: '1',
      citation: 'Three major and one minor synonymous codons, independently counted',
    });
    const sourced = await createReferenceCodonExperiment(referenceGenomeFromPhage(query.phage), query.sequence, serializeAnalysisRecord(corpus.record));
    assert(Math.abs(sourced.analysis.summary.cai! - Math.sqrt(1 / 3)) < 1e-12);
    records.push(counts.record, sourced.record);
  }
  return records;
}

describe('reference-codon standalone replay', () => {
  it('recomputes count and source-corpus references under standard and recoded genetic codes in shared and native workers', async () => {
    const records = await standaloneReferenceCodonRecords();
    assert.deepEqual(records.map(record => record.method.version), ['1', '2', '3', '4']);
    for (const record of records) {
      const content = '\uFEFF\n' + JSON.stringify(record) + '\n';
      const shared = await replayAnalysisRecord(content);
      const replay = await runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'json' }, signal());
      assert(replay.type === 'experiment-replayed');
      assert.equal(shared.exportText, serializeAnalysisRecord(record)); assert.equal(replay.exportText, shared.exportText);
      assert.deepEqual(shared.record, record); assert.deepEqual(shared.formats, ['json']);
      const hash = createHash('sha256').update(content).digest('hex');
      assert.equal(shared.inputSha256, hash); assert.equal(replay.report.inputRecordSha256, hash);
      assert.equal(replay.report.resultId, record.resultId); assert.equal(replay.report.cacheKey, record.cacheKey);
      assert.deepEqual(replay.report.method, record.method);
      assert.deepEqual(replay.report.inputs, record.inputs.map(({ id, accession, source, sha256 }) => ({ id, accession, source, sha256 })));
      assert.equal(replay.report.verified, true); assert.equal(replay.report.headless, true);
      assert(!JSON.stringify(replay.report).includes('ATGAAAAAGTAA'));
      assert.equal((await replayAnalysisRecord(content, 'none')).exportText, null);
    }
  });

  it('rejects validly rehashed scores, source envelopes, reference counts and unsupported method versions', async () => {
    const records = await standaloneReferenceCodonRecords();
    for (const record of records) {
      for (const change of [
        (copy: AnalysisRecord) => { copy.fields.pooledCai.value = 0.75; },
        (copy: AnalysisRecord) => { copy.inputs[0].description += ' substituted source'; },
        (copy: AnalysisRecord) => { copy.method.version = 'unsupported-test-version'; },
      ]) {
        const content = await resign(record, change);
        await parseAnalysisRecord(content); // Valid checksums do not establish a correct source-relative score.
        await assert.rejects(replayAnalysisRecord(content));
        await assert.rejects(runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'json' }, signal()));
      }
    }
    for (const change of [
      (copy: AnalysisRecord) => { copy.inputs[0].data = 'ATGAAGAAGTAA'; },
      (copy: AnalysisRecord) => {
        const reference = JSON.parse(copy.inputs.find(input => input.id === 'reference')!.data as string);
        reference.counts.AAG = 8;
        copy.inputs.find(input => input.id === 'reference')!.data = JSON.stringify(reference);
      },
    ]) {
      const content = await resign(records[0], change);
      await parseAnalysisRecord(content);
      await assert.rejects(runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'json' }, signal()));
    }
  });

  it('exports the complete verified codon experiment through the CLI and preserves its original source bytes', async () => {
    const record = (await standaloneReferenceCodonRecords())[0], dir = await workspace();
    const input = join(dir, 'reference-codons.json'), output = join(dir, 'verified-codons.json');
    const content = '\uFEFF\n' + JSON.stringify(record) + '\n'; await writeFile(input, content);
    const replay = await invoke(['replay-experiment', '--input', input, '--output', output]);
    assert.equal(replay.code, 0, replay.error); assert.equal(JSON.parse(replay.output).verified, true);
    assert.equal(await readFile(output, 'utf8'), serializeAnalysisRecord(record));
    assert.equal((await stat(output)).mode & 0o777, 0o600);
    assert(!replay.output.includes('ATGAAAAAGTAA')); assert(!replay.output.includes('Hand-counted supplied reference'));
    assert.notEqual((await invoke(['replay-experiment', '--input', input, '--output', output])).code, 0);
    assert.notEqual((await invoke(['replay-experiment', '--input', input, '--output', input])).code, 0);
    assert.equal(await readFile(input, 'utf8'), content); assert.equal(await readFile(output, 'utf8'), serializeAnalysisRecord(record));
    for (const format of ['tsv', 'fasta']) {
      const destination = join(dir, 'not-created.' + format);
      const result = await invoke(['replay-experiment', '--input', input, '--format', format, '--output', destination]);
      assert.notEqual(result.code, 0); assert.match(result.error, format === 'tsv' ? /TSV export is not defined/ : /FASTA output is defined only/);
      await absent(destination);
    }
  });
});

describe('native annotated-genome and host-model experiment replay', () => {
  async function cdsFixture() {
    const { createGenomeCdsExperiment } = await import('../../core/src/genome-cds-export');
    return createGenomeCdsExperiment({ name: 'private native source.gb', text: '\uFEFF' + [
      'LOCUS       PRIVATE 9 bp DNA linear', 'VERSION     PRIVATE.1', 'FEATURES             Location/Qualifiers',
      ...Array.from({ length: 65 }, (_, index) => '     CDS             1..9\r\n                     /locus_tag="cds-'
        + (index + 1) + '"\r\n                     /transl_table=11'),
      'ORIGIN', '        1 atgaaataa', '//', '',
    ].join('\r\n') });
  }

  it('recomputes all annotated CDS in the native worker and writes a complete non-overwriting TSV through the CLI', async () => {
    const experiment = await cdsFixture(), canonical = serializeAnalysisRecord(experiment.record);
    const content = '\uFEFF \r\n' + canonical + '\r\n ';
    const replay = await runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'json' }, signal());
    assert(replay.type === 'experiment-replayed');
    assert.equal(replay.exportText, canonical); assert.equal(replay.report.verified, true);
    assert.equal(replay.report.inputRecordSha256, createHash('sha256').update(content).digest('hex'));
    assert.equal(replay.report.resultId, experiment.record.resultId);
    const result = (await parseAnalysisRecord(replay.exportText!)).fields.cds.value as unknown as typeof experiment.result;
    assert.equal(result.rows.length, 65); assert(result.rows.every(row => row.cds === 'ATGAAATAA' && row.protein === 'MK*'));
    assert(!JSON.stringify(replay.report).includes('atgaaataa'));

    const dir = await workspace(), input = join(dir, 'cds.json'), output = join(dir, 'all-cds.tsv');
    await writeFile(input, content);
    const exported = await invoke(['replay-experiment', '--input', input, '--format', 'tsv', '--output', output]);
    assert.equal(exported.code, 0, exported.error); assert.equal(JSON.parse(exported.output).verified, true);
    const table = await readFile(output, 'utf8'), rows = table.split('\n').filter(line => line && !line.startsWith('#'));
    assert.equal(rows.length, 66);
    const header = rows[0].split('\t'), last = rows.at(-1)!.split('\t');
    assert.equal(last[header.indexOf('locus_tag')], '"cds-65"');
    assert.equal(last[header.indexOf('cds_bases')], '9');
    assert.equal(last[header.indexOf('protein_symbols')], '3');
    assert.equal((await stat(output)).mode & 0o777, 0o600);
    assert.notEqual((await invoke(['replay-experiment', '--input', input, '--format', 'tsv', '--output', output])).code, 0);
    assert.notEqual((await invoke(['replay-experiment', '--input', input, '--output', input])).code, 0);
    assert.equal(await readFile(input, 'utf8'), content); assert.equal(await readFile(output, 'utf8'), table);

    const badInput = join(dir, 'false-protein.json'), rejectedOutput = join(dir, 'must-not-exist.tsv');
    const forged = await resign(experiment.record, copy => {
      (copy.fields.cds.value as unknown as typeof experiment.result).rows[64].protein = 'MP*';
    });
    await parseAnalysisRecord(forged); await writeFile(badInput, forged);
    const rejected = await invoke(['replay-experiment', '--input', badInput, '--format', 'tsv', '--output', rejectedOutput]);
    assert.equal(rejected.code, 1); assert.equal(rejected.output, ''); assert.match(rejected.error, /differ/);
    await absent(rejectedOutput);
  }, 30000);

  it('cancels an allocated host-model replay, preserves its source, and can retry the exact parsimonious experiment', async () => {
    const { validateHostModelInput, analyzeHostMetabolism, createHostFluxRecord } = await import('../../core/src/analysis/host-metabolism');
    // UP = R = BIO with UP <= 7: the exact primary optimum is 7 and
    // the secondary L1 sum is three times its selected primary objective.
    const inputModel = validateHostModelInput({ format: 'phage-explorer-host-model', version: 1,
      source: { kind: 'demo', name: 'Native private hypothetical host', version: '1', organism: 'Synthetic', strain: 'None',
        accession: 'synthetic', reference: 'Independent conservation control', license: 'CC0', fluxUnits: 'arbitrary', objectiveUnits: 'arbitrary' },
      medium: { name: 'Seven units', reference: 'Exact supply bound', bounds: [] },
      cobra: { id: 'native-route', metabolites: [{ id: 'S', compartment: 'c' }, { id: 'P', compartment: 'c' }], reactions: [
        { id: 'UP', metabolites: { S: 1 }, lower_bound: 0, upper_bound: 7 },
        { id: 'R', metabolites: { S: -1, P: 1 }, lower_bound: 0, upper_bound: 10 },
        { id: 'BIO', metabolites: { P: -1 }, lower_bound: 0, upper_bound: 10, objective_coefficient: 1 },
      ] } });
    const result = analyzeHostMetabolism(inputModel, { parsimonious: true });
    const record = await createHostFluxRecord(inputModel, result), content = serializeAnalysisRecord(record);
    const dir = await workspace(), input = join(dir, 'host.json'), cancelledOutput = join(dir, 'cancelled.json');
    await writeFile(input, content);
    const controller = new AbortController(); let exited: Promise<number> | null = null;
    const cancelled = await invoke(['replay-experiment', '--input', input, '--output', cancelledOutput], {
      signal: controller.signal, createWorker: () => {
        const worker = new Worker(new URL('./research-replay.worker.ts', import.meta.url));
        exited = new Promise(resolve => worker.once('exit', resolve));
        const post = worker.postMessage.bind(worker);
        worker.postMessage = message => { post(message); controller.abort(new DOMException('Stop host replay', 'AbortError')); };
        return worker;
      },
    });
    assert.equal(cancelled.code, 130); assert.equal(cancelled.output, ''); await absent(cancelledOutput); assert(exited); await exited;
    const output = join(dir, 'verified-host.json');
    const successful = await invoke(['replay-experiment', '--input', input, '--output', output]);
    assert.equal(successful.code, 0, successful.error); assert.equal(JSON.parse(successful.output).verified, true);
    assert.equal(await readFile(output, 'utf8'), content); assert.equal(await readFile(input, 'utf8'), content);
    const fresh = await parseAnalysisRecord(await readFile(output, 'utf8'));
    const baseline = fresh.fields.baseline.value as unknown as typeof result.baseline;
    assert.equal(fresh.method.version, '2'); assert.equal(fresh.fields.baseline.kind, 'demo');
    assert.equal(baseline.objective, 7);
    const selected = baseline.parsimonious!;
    assert.equal(selected.status, 'optimal'); assert.equal(baseline.objectiveSlack, 7e-7);
    assert.equal(selected.objectiveFloorTolerance, 7e-7);
    assert(selected.primaryObjective! >= 7 - 1.4e-6 && selected.primaryObjective! <= 7 + 7e-7);
    assert(Math.abs(selected.totalAbsoluteFlux! - 3 * selected.primaryObjective!) < 1e-9);
    assert(selected.certificate!.maxBalanceResidual < 1e-9);
    assert(!successful.output.includes('Native private hypothetical host'));
    const unsupported = join(dir, 'unsupported.tsv');
    const refused = await invoke(['replay-experiment', '--input', input, '--format', 'tsv', '--output', unsupported]);
    assert.equal(refused.code, 1); assert.match(refused.error, /TSV export is not defined/); await absent(unsupported);
  }, 30000);
});

describe('complete standalone motif projections', () => {
  it('exports all non-B candidates through the CLI without overwriting evidence or truncating the table', async () => {
    const experiment = await executeNonBDNARequest({ sequence: 'GGGGGN'.repeat(65),
      source: { name: '=Private motif source', accession: null, source: 'local' },
      options: { ...DEFAULT_NON_B_DNA_OPTIONS, g4Window: 5 } });
    assert.deepEqual(experiment.analysis.structures.map(row => [row.type, row.start, row.end, row.score]),
      Array.from({ length: 65 }, (_, i) => ['G4', i * 6, i * 6 + 4, 4]));
    const dir = await workspace(), input = join(dir, 'non-b.json'), output = join(dir, 'all-motifs.tsv');
    const content = JSON.stringify(experiment.record) + '\n'; await writeFile(input, content);
    const replay = await invoke(['replay-experiment', '--input', input, '--format', 'tsv', '--output', output]);
    assert.equal(replay.code, 0, replay.error); assert.equal(JSON.parse(replay.output).verified, true);
    const table = await readFile(output, 'utf8'); assert.equal(table, exportNonBDNATsv(experiment.record));
    const lines = table.trimEnd().split('\n'); assert.equal(lines.length, 66);
    const header = lines[0].split('\t'), last = lines.at(-1)!.split('\t');
    assert.equal(last[header.indexOf('start_0based_inclusive')], '384');
    assert.equal(last[header.indexOf('end_0based_inclusive')], '388');
    assert.equal(last[header.indexOf('source')], "'=Private motif source");
    assert.equal(last[header.indexOf('result_id')], experiment.record.resultId);
    assert.equal((await stat(output)).mode & 0o777, 0o600);
    assert(!replay.output.includes('GGGGGN')); assert(!replay.output.includes('Private motif source'));
    assert.notEqual((await invoke(['replay-experiment', '--input', input, '--format', 'tsv', '--output', output])).code, 0);
    assert.notEqual((await invoke(['replay-experiment', '--input', input, '--output', input])).code, 0);
    assert.equal(await readFile(input, 'utf8'), content); assert.equal(await readFile(output, 'utf8'), table);
  });
});

describe('shared standalone scientific replay', () => {
  async function replayBoth(record: AnalysisRecord, content = serializeAnalysisRecord(record)): Promise<AnalysisRecord> {
    const shared = await replayAnalysisRecord(content);
    const native = await runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'json' }, signal());
    assert(native.type === 'experiment-replayed');
    assert.equal(shared.exportText, serializeAnalysisRecord(record));
    assert.equal(native.exportText, shared.exportText);
    assert.equal(shared.inputSha256, createHash('sha256').update(content, 'utf8').digest('hex'));
    assert.equal(native.report.inputRecordSha256, shared.inputSha256);
    assert.deepEqual(shared.record, record);
    return shared.record;
  }

  it('opens complete ordered comparisons through the generic worker and preserves raw input identity', async () => {
    const genome = (sequence: string, name: string): ComparisonGenomeInput => ({
      phage: { id: -1, name, accession: name }, source: 'local', sequence, genes: [], codonUsage: null,
    });
    const experiment = await createGenomeComparisonExperiment(genome('AAAACCCC', 'reference'), genome('AAAAGCCCC', 'inserted'),
      { kmerSizes: [2], maxEditDistanceLength: 100, editDistanceWindowSize: 2, editDistanceWindowCount: 2 });
    const content = '\uFEFF\n' + JSON.stringify(experiment.record) + '\n ';
    const fresh = await replayBoth(experiment.record, content);
    const result = fresh.fields.comparison.value as unknown as typeof experiment.result;
    assert.equal(result.biological.lengthA, 8); assert.equal(result.biological.lengthB, 9);
    assert.equal(result.biological.gcContentA, 50);
    assert.equal(result.sequenceDiff?.status, 'complete');
    if (result.sequenceDiff?.status !== 'complete') throw new Error('Exact alignment was not produced.');
    assert.deepEqual(result.sequenceDiff.runs.filter(run => run.operation === 'insertion'),
      [{ operation: 'insertion', startA: 4, endA: 4, startB: 4, endB: 5 }]);
    const canonical = await replayAnalysisRecord(serializeAnalysisRecord(experiment.record));
    assert.notEqual(canonical.inputSha256, createHash('sha256').update(content).digest('hex'));
    assert.equal(canonical.exportText, serializeAnalysisRecord(fresh));

    const dir = await workspace(), input = join(dir, 'comparison.json'), output = join(dir, 'comparison.tsv');
    await writeFile(input, content);
    const unsupported = await invoke(['replay-experiment', '--input', input, '--format', 'tsv', '--output', output]);
    assert.equal(unsupported.code, 1); await absent(output);
    assert.equal(await readFile(input, 'utf8'), content);
  });

  it('reconstructs each original pangenome path and the literal insertion through generic replay', async () => {
    const input: PangenomeInput = { format: 'phage-explorer-pangenome', version: 1, name: 'Literal inserted base',
      source: 'demo', sequences: [
        { id: 'reference', description: 'Synthetic reference', sequence: 'AAAACCCC' },
        { id: 'inserted', description: 'One synthetic G insertion', sequence: 'AAAAGCCCC' },
      ] };
    const graph = buildAlignmentPangenome(input, { referenceId: 'reference', alignment: 'wavefront', terminalGaps: 'alleles' });
    const record = await createAlignmentPangenomeRecord(input, graph);
    const fresh = await replayBoth(record);
    const actual = fresh.fields.graph.value as unknown as Pick<AlignmentPangenome, 'nodes' | 'edges' | 'paths'>;
    for (const path of actual.paths) {
      const sequence = path.nodes.map(id => actual.nodes.find(node => node.id === id)!.sequence).join('');
      assert.equal(sequence, input.sequences.find(row => row.id === path.sequenceId)!.sequence);
    }
    const variants = fresh.fields.variants.value as unknown as AlignmentPangenome['variants'];
    assert.deepEqual(variants.map(({ type, referenceStart, referenceEnd, reference, alternate }) =>
      ({ type, referenceStart, referenceEnd, reference, alternate })),
    [{ type: 'insertion', referenceStart: 4, referenceEnd: 4, reference: '', alternate: 'G' }]);
    const forged = await resign(record, copy => {
      (copy.fields.variants.value as unknown as AlignmentPangenome['variants'])[0].alternate = 'T';
    });
    await parseAnalysisRecord(forged);
    await assert.rejects(replayAnalysisRecord(forged));
  });

  it('verifies both supplied alignments and linked pangenome phylogenies using the declared source columns', async () => {
    const sequences = [
      { id: 'A', description: 'Synthetic A', sequence: 'AAAAAAAA' },
      { id: 'B', description: 'Synthetic B', sequence: 'CAAAAAAA' },
      { id: 'C', description: 'Synthetic C', sequence: 'GAAAAAAA' },
      { id: 'D', description: 'Synthetic D', sequence: 'GAAAAAAA' },
    ];
    const source = { name: 'Explicit synthetic alignment', kind: 'demo' as const,
      fasta: sequences.map(row => '>' + row.id + '\n' + row.sequence).join('\n'),
      reference: 'Hand-specified homologous columns for arithmetic only.' };
    const direct = await createAlignedPhylogenyExperiment(source, { distance: 'p-distance', bootstrap: 0, seed: 7 });
    const input: PangenomeInput = { format: 'phage-explorer-pangenome', version: 1,
      name: source.name, source: 'demo', sequences };
    const parent = await createAlignmentPangenomeRecord(input, buildAlignmentPangenome(input,
      { referenceId: 'A', alignment: 'provided', terminalGaps: 'missing' }));
    const linked = await createPangenomePhylogenyExperiment({
      name: source.name, reference: source.reference, experiment: serializeAnalysisRecord(parent),
    }, { distance: 'p-distance', bootstrap: 0, seed: 7 });
    assert.equal(linked.record.method.version, '2.0.0');
    for (const experiment of [direct, linked]) {
      const fresh = await replayBoth(experiment.record);
      const result = fresh.fields.phylogeny.value as unknown as typeof experiment.result;
      assert.equal(result.usedSites, 8); assert.equal(result.variableSites, 1);
      assert.deepEqual(result.distances, [
        [0, 1 / 8, 1 / 8, 1 / 8],
        [1 / 8, 0, 1 / 8, 1 / 8],
        [1 / 8, 1 / 8, 0, 0],
        [1 / 8, 1 / 8, 0, 0],
      ]);
      const forged = await resign(experiment.record, copy => {
        (copy.fields.phylogeny.value as unknown as typeof experiment.result).distances[0][1] = 0;
      });
      await parseAnalysisRecord(forged);
      await assert.rejects(replayAnalysisRecord(forged));
    }
    assert.equal((linked.record.fields.pangenome.value as { parentResultId: string }).parentResultId, parent.resultId);
  });

  it('replays Non-B motif candidates and exposes exact inclusive coordinates in TSV', async () => {
    const experiment = await executeNonBDNARequest({
      sequence: 'G'.repeat(30), source: { name: 'motif', accession: 'MOTIF.1', source: 'local' },
      options: { ...DEFAULT_NON_B_DNA_OPTIONS },
    });
    const fresh = await replayBoth(experiment.record);
    const result = fresh.fields.analysis.value as unknown as typeof experiment.analysis;
    assert.deepEqual(result.structures, [{
      type: 'G4', start: 0, end: 29, strand: '+', score: 4, sequence: 'G'.repeat(30),
    }]);
    assert.deepEqual(result.windows.g4, { total: 6, valid: 6 });
    const content = serializeAnalysisRecord(fresh);
    const shared = await replayAnalysisRecord(content, 'tsv');
    const native = await runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'tsv' }, signal());
    assert(native.type === 'experiment-replayed');
    assert.deepEqual(shared.formats, ['json', 'tsv']);
    assert.equal(shared.exportText, exportNonBDNATsv(fresh));
    assert.equal(native.exportText, shared.exportText);
    assert.match(shared.exportText!, /\nmotif\tMOTIF\.1\tG4\t0\t29\t\+\t4\t/);
  });

  it('does not certify unrecognized content or unsupported methods even with valid checksums', async () => {
    const record = (await fixtures())[1];
    const extra = JSON.stringify({ ...record, unverifiedClaim: 'An arbitrary extra property is not replay evidence.' });
    await parseAnalysisRecord(extra);
    await assert.rejects(replayAnalysisRecord(extra), /complete record/);
    const unknown = await resign(record, copy => { copy.method.id = 'unknown-future-experiment'; });
    await parseAnalysisRecord(unknown);
    await assert.rejects(replayAnalysisRecord(unknown), /Unsupported experiment method/);
    await assert.rejects(replayAnalysisRecord(serializeAnalysisRecord(record), 'fasta'), /FASTA output/);
  });

  it('rejects a worker projection that retains valid report identities but changes complete JSON', async () => {
    const content = serializeAnalysisRecord((await fixtures())[1]);
    const valid = await executeTerminalResearchRequest({ type: 'replay-experiment', content, outputFormat: 'json' });
    assert(valid.type === 'experiment-replayed');
    const altered = JSON.parse(valid.exportText!);
    altered.inputs[0].description = 'Unrequested replacement source label';
    const worker = new EventEmitter() as EventEmitter & TerminalWorker;
    worker.postMessage = () => { queueMicrotask(() => worker.emit('message', { ...valid, exportText: JSON.stringify(altered) })); };
    worker.terminate = async () => 0;
    await assert.rejects(runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'json' },
      signal(), undefined, () => worker), /complete verified experiment/);
  });
});

describe('native measured epistasis experiment replay', () => {
  it('replays third-order assays and exports both measured orders, including missing subsets', async () => {
    const source = (await measuredAssayRecord()).inputs[0].data as unknown as EpistasisAssayDataset;
    const means: Record<string, number> = { WT: 10, A1V: 12, C2S: 13, D3N: 15,
      'A1V:C2S': 20, 'A1V:D3N': 24, 'C2S:D3N': 30, 'A1V:C2S:D3N': 50 };
    for (const missing of [false, true]) {
      const dataset = structuredClone(source);
      dataset.observations = Object.entries(means).filter(([variant]) => !missing || variant !== 'C2S:D3N')
        .flatMap(([variant, mean]) => [-1, 0, 1].map((delta, replicate) => ({
          variant, replicateId: 'rep-' + replicate, value: mean + delta,
        })));
      const experiment = await createEpistasisAssayExperiment(dataset, { bootstrapSamples: 200, seed: 17 });
      const content = serializeAnalysisRecord(experiment.record);
      const replay = await runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'json' }, signal());
      assert(replay.type === 'experiment-replayed');
      assert.equal(replay.exportText, content); assert.equal(replay.report.method.version, '2');
      const result = (await parseAnalysisRecord(replay.exportText!)).fields.result.value as unknown as EpistasisAssayResult;
      const triple = result.triples![0];
      assert.equal(triple.status, missing ? 'unavailable' : 'estimated');
      // Eight independently declared group means give 50-20-24-30+12+13+15-10 = 6.
      assert.equal(triple.contrast, missing ? null : 6); assert.equal(triple.expectedTriple, missing ? null : 44);
      assert.deepEqual(triple.missingVariants, missing ? ['C2S:D3N'] : []);
      if (!missing) assert(Math.abs(triple.standardError! - Math.sqrt(8 / 3)) < 1e-12);
      const table = await runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'tsv' }, signal());
      assert(table.type === 'experiment-replayed');
      const lines = table.exportText!.trimEnd().split('\n').filter(line => !line.startsWith('#'));
      const header = lines[0].split('\t'), rows = lines.slice(1).map(line => line.split('\t'));
      assert.deepEqual(rows.map(row => row[header.indexOf('order')]), missing ? ['2', '2', '3'] : ['2', '2', '2', '3']);
      const third = rows.find(row => row[header.indexOf('order')] === '3')!;
      assert.equal(third[header.indexOf('variant')], 'A1V:C2S:D3N');
      assert.equal(third[header.indexOf('interaction_contrast')], missing ? 'NA' : '6');
      assert.equal(third[header.indexOf('zero_highest_order_null')], missing ? 'NA' : '44');
    }
  });

  it('recomputes supplied assay contrasts in the owned worker with exact source and sampling identities', async () => {
    const record = await measuredAssayRecord(), content = serializeAnalysisRecord(record);
    const replay = await runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'json' }, signal());
    assert(replay.type === 'experiment-replayed');
    assert.equal(replay.exportText, content); assert.equal(replay.report.verified, true);
    assert.equal(replay.report.method.id, 'measured-epistasis-assay'); assert.equal(replay.report.method.version, '1');
    assert.equal(replay.report.inputRecordSha256, createHash('sha256').update(content).digest('hex'));
    const restored = await parseAnalysisRecord(replay.exportText!);
    const result = restored.fields.result.value as unknown as EpistasisAssayResult;
    // Independently specified arithmetic: 18 - 12 - 13 + 10 = 3. Each mean
    // has variance 1 from two observations at mean +/- 1, giving SE sqrt(4).
    assert.equal(result.pairs.length, 1); assert.equal(result.pairs[0].contrast, 3);
    assert.equal(result.pairs[0].standardError, 2); assert.equal(result.pairs[0].expectedDouble, 15);
    assert.equal(result.options.bootstrapSamples, 200); assert.equal(result.options.seed, 17);
    assert.equal(result.pairs[0].interval95, null); // Two units cannot support the method's bootstrap interval.
    assert.deepEqual(restored.inputs, record.inputs); assert.deepEqual(restored.references, record.references);
    assert(!JSON.stringify(replay.report).includes('Private peptide source sentinel'));
  });

  it('exports useful TSV through the CLI without overwriting inputs or existing results', async () => {
    const dir = await workspace(), input = join(dir, 'assay.json'), output = join(dir, 'assay.tsv');
    const content = serializeAnalysisRecord(await measuredAssayRecord()); await writeFile(input, content);
    const replay = await invoke(['replay-experiment', '--input', input, '--format', 'tsv', '--output', output]);
    assert.equal(replay.code, 0, replay.error); assert.equal(JSON.parse(replay.output).verified, true);
    const table = await readFile(output, 'utf8');
    assert.match(table, /# scale=identity; replicate_design=independent; contrast_units="response units"/);
    const lines = table.trimEnd().split('\n').filter(line => !line.startsWith('#'));
    const columns = lines[0].split('\t'), row = lines[1].split('\t');
    assert.equal(row[columns.indexOf('double_variant')], 'A1V:C2S');
    assert.equal(row[columns.indexOf('interaction_contrast')], '3');
    assert.equal(row[columns.indexOf('standard_error')], '2');
    const duplicate = await invoke(['replay-experiment', '--input', input, '--format', 'tsv', '--output', output]);
    assert.equal(duplicate.code, 1); assert.equal(duplicate.output, ''); assert.equal(await readFile(output, 'utf8'), table);
    const fasta = join(dir, 'assay.fasta');
    const unsupported = await invoke(['replay-experiment', '--input', input, '--format', 'fasta', '--output', fasta]);
    assert.equal(unsupported.code, 1); assert.equal(unsupported.output, ''); await absent(fasta);
    assert.equal(await readFile(input, 'utf8'), content);
  });

  it('rejects rehashed false contrasts, sampling intervals, references and source labels', async () => {
    const record = await measuredAssayRecord();
    for (const change of [
      (copy: AnalysisRecord) => { (copy.fields.result.value as unknown as EpistasisAssayResult).pairs[0].contrast = 0; },
      (copy: AnalysisRecord) => { (copy.fields.result.value as unknown as EpistasisAssayResult).pairs[0].interval95 = [3, 3]; },
      (copy: AnalysisRecord) => { copy.references[0].version = 'changed'; },
      (copy: AnalysisRecord) => { copy.inputs[0].source = 'local'; },
      (copy: AnalysisRecord) => { copy.method.version = '999'; },
    ]) {
      const content = await resign(record, change);
      await parseAnalysisRecord(content); // A valid self-consistent hash is insufficient.
      await assert.rejects(runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'json' }, signal()));
    }
  });
});

async function codonRecord(): Promise<AnalysisRecord> {
  const input: CodonAlignmentInput = {
    format: 'phage-explorer-codon-alignment', version: 1, name: 'Three aligned alanine codons',
    source: { kind: 'demo', description: 'Hand-derived synonymous-change control', reference: 'Synthetic coding columns', license: 'CC0-1.0' },
    alignment: { fasta: '>left\nGCTGCTGCT\n>right\nGCTGCCGCT\n', homologousCodons: true,
      orientation: 'coding-5to3', frame: 0, geneticCode: 11, method: 'Explicitly aligned fixture', reference: 'Synthetic shared codon positions' },
  };
  return createCodonSelectionRecord(input, analyzeCodonSelection(input, { windowCodons: 2 }));
}

async function abundanceRecord(version: 1 | 2): Promise<AnalysisRecord> {
  // Independent CLR coordinates are x, x, -2x. Of all 5! sample pairings,
  // identity and reversal alone have |r| = 1, so each exact p-value is 1/60.
  const x = [-2, -1, 0, 1, 2];
  const counts: Array<Array<number | null>> = [x.map(Math.exp), x.map(Math.exp), x.map(value => Math.exp(-2 * value))];
  if (version === 2) counts.forEach((row, index) => row.unshift(index === 0 ? null : 0));
  const input: AbundanceDataset = {
    format: 'phage-explorer-abundance', version, name: 'Hand-derived CLR control', units: 'counts',
    source: { kind: 'local', description: 'Mathematical fixture, not an empirical community', reference: null,
      ...(version === 2 ? { study: 'Complete-sample control', version: 'test-1', license: 'CC0-1.0' } : {}) },
    table: { taxa: ['A', 'B', 'C'], samples: [...(version === 2 ? ['missing'] : []), 's1', 's2', 's3', 's4', 's5'], counts },
    metadata: [{ sampleId: 's1', habitat: 'synthetic' }],
  };
  return createAbundanceAnalysisRecord(input, analyzeAbundanceDataset(input, { pseudocount: 0, permutations: 199, numNiches: 2, seed: 7 }));
}

describe('native aligned-codon and abundance evidence replay', () => {
  it('recomputes aligned-codon counts, windows and JC69 estimates in the production worker', async () => {
    const record = await codonRecord(), content = serializeAnalysisRecord(record);
    const replay = await runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'json' }, signal());
    assert(replay.type === 'experiment-replayed');
    assert.equal(replay.exportText, content); assert.equal(replay.report.verified, true);
    const restored = await parseAnalysisRecord(replay.exportText!);
    const result = restored.fields.comparisons.value as unknown as CodonSelectionResult;
    assert.equal(result.geneticCode, 11); assert.equal(result.pairs.length, 1);
    const pair = result.pairs[0];
    assert.equal(pair.overall.retained, 3); assert.equal(pair.overall.synonymousSites, 3);
    assert.equal(pair.overall.nonsynonymousSites, 6); assert.equal(pair.overall.synonymousDifferences, 1);
    assert.equal(pair.overall.nonsynonymousDifferences, 0); assert.equal(pair.overall.dN.value, 0);
    assert(Math.abs(pair.overall.dS.value! - (-.75 * Math.log(5 / 9))) < 1e-12);
    assert.equal(pair.overall.omega, 0);
    assert.deepEqual(pair.windows.map(window => [window.startCodon, window.endCodon, window.retained]), [[0, 2, 2], [2, 3, 1]]);
    assert.equal(pair.windows[1].omega, null); // No synonymous differences does not establish a finite ratio.
    assert.deepEqual(restored.inputs, record.inputs); assert.deepEqual(restored.references, record.references);
    assert(!JSON.stringify(replay.report).includes('GCTGCTGCT'));
  });

  it('replays both abundance method versions with exact permutation evidence and complete-sample missingness', async () => {
    for (const version of [1, 2] as const) {
      const record = await abundanceRecord(version), content = serializeAnalysisRecord(record);
      const replay = await runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'json' }, signal());
      assert(replay.type === 'experiment-replayed');
      assert.equal(replay.exportText, content); assert.equal(replay.report.method.version, String(version));
      const restored = await parseAnalysisRecord(replay.exportText!);
      const associations = restored.fields.associations.value as unknown as AbundanceAssociation[];
      assert.equal(associations.length, 3);
      assert.deepEqual(associations.map(pair => [pair.source, pair.target]), [['A', 'B'], ['A', 'C'], ['B', 'C']]);
      associations.forEach((pair, index) => {
        assert(Math.abs(pair.correlation - (index === 0 ? 1 : -1)) < 1e-12);
        assert(Math.abs(pair.pvalue - 1 / 60) < 1e-12); assert(Math.abs(pair.qvalue - 1 / 60) < 1e-12);
      });
      const coverage = restored.fields.coverage.value as unknown as {
        samples: string[]; diagnostics: { permutationMode: string; permutationsUsed: number;
          missingness?: { missingCells: number; incompleteSamples: string[] } };
      };
      assert.deepEqual(coverage.samples, ['s1', 's2', 's3', 's4', 's5']);
      assert.equal(coverage.diagnostics.permutationMode, 'exact'); assert.equal(coverage.diagnostics.permutationsUsed, 120);
      if (version === 1) assert.equal(coverage.diagnostics.missingness, undefined);
      else {
        assert.equal(coverage.diagnostics.missingness?.missingCells, 1);
        assert.deepEqual(coverage.diagnostics.missingness?.incompleteSamples, ['missing']);
        assert.equal((restored.inputs[0].data as unknown as AbundanceDataset).table.counts[0][0], null);
      }
      assert.deepEqual(restored.inputs, record.inputs); assert.equal(restored.seed, 7);
    }
  });

  it('rejects rehashed codon/abundance outputs, incompatible versions, references and source labels', async () => {
    for (const record of [await codonRecord(), await abundanceRecord(2)]) {
      for (const change of [
        (copy: AnalysisRecord) => {
          if (copy.method.id === 'aligned-codon-dnds') (copy.fields.comparisons.value as unknown as CodonSelectionResult).pairs[0].overall.synonymousDifferences = 0;
          else (copy.fields.associations.value as unknown as AbundanceAssociation[])[0].pvalue = 0;
        },
        (copy: AnalysisRecord) => { copy.method.version = '999'; },
        (copy: AnalysisRecord) => { copy.references[0].version = 'changed'; },
        (copy: AnalysisRecord) => { copy.inputs[0].source = copy.inputs[0].source === 'demo' ? 'local' : 'external'; },
      ]) {
        const content = await resign(record, change);
        await parseAnalysisRecord(content);
        await assert.rejects(runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'json' }, signal()));
      }
    }
  });

  it('enforces original bounded-method limits inside the replay worker', async () => {
    const codons = await resign(await codonRecord(), copy => {
      const input = copy.inputs[0].data as unknown as CodonAlignmentInput;
      input.alignment.fasta = Array.from({ length: 32 }, (_, index) => '>record' + index + '\nGCTGCTGCT').join('\n');
      copy.parameters.comparison = 'all-pairs'; copy.parameters.referenceId = null;
    });
    await assert.rejects(runTerminalResearchWorker({ type: 'replay-experiment', content: codons, outputFormat: 'json' }, signal()), /128-pair/);
    const abundance = await resign(await abundanceRecord(1), copy => {
      const input = copy.inputs[0].data as unknown as AbundanceDataset;
      input.table = { taxa: Array.from({ length: 100 }, (_, i) => 't' + i), samples: Array.from({ length: 500 }, (_, i) => 's' + i),
        counts: Array.from({ length: 100 }, () => Array.from({ length: 500 }, (_, i) => i + 1)) };
      input.metadata = []; copy.parameters.permutations = 999;
    });
    await assert.rejects(runTerminalResearchWorker({ type: 'replay-experiment', content: abundance, outputFormat: 'json' }, signal()), /workload exceeds/);
  });

  it('exclusively saves verified JSON and refuses unsupported tabular exports without partial files', async () => {
    const dir = await workspace();
    for (const record of [await codonRecord(), await abundanceRecord(2)]) {
      const input = join(dir, record.method.id + '.json'), output = join(dir, record.method.id + '-verified.json');
      const content = serializeAnalysisRecord(record); await writeFile(input, content);
      const replay = await invoke(['replay-experiment', '--input', input, '--output', output]);
      assert.equal(replay.code, 0, replay.error); assert.equal(JSON.parse(replay.output).verified, true);
      assert.equal(await readFile(output, 'utf8'), content);
      if (process.platform !== 'win32') assert.equal((await stat(output)).mode & 0o777, 0o600);
      const duplicate = await invoke(['replay-experiment', '--input', input, '--output', output]);
      assert.equal(duplicate.code, 1); assert.equal(duplicate.output, ''); assert.equal(await readFile(output, 'utf8'), content);
      const table = join(dir, record.method.id + '.tsv');
      const unsupported = await invoke(['replay-experiment', '--input', input, '--format', 'tsv', '--output', table]);
      assert.equal(unsupported.code, 1); assert.equal(unsupported.output, ''); assert.match(unsupported.error, /TSV export is not defined/);
      await absent(table); assert.equal(await readFile(input, 'utf8'), content);
    }
  });

  it('cancels an allocated native abundance replay without publishing output and can retry', async () => {
    const dir = await workspace(), input = join(dir, 'abundance.json'), output = join(dir, 'verified.json');
    const content = serializeAnalysisRecord(await abundanceRecord(2)); await writeFile(input, content);
    const controller = new AbortController(); let exited: Promise<number> | null = null;
    const cancelled = await invoke(['replay-experiment', '--input', input, '--output', output], {
      signal: controller.signal, createWorker: () => {
        const worker = new Worker(new URL('./research-replay.worker.ts', import.meta.url));
        exited = new Promise(resolve => worker.once('exit', resolve));
        const post = worker.postMessage.bind(worker);
        worker.postMessage = message => { post(message); controller.abort(new DOMException('Stop abundance replay', 'AbortError')); };
        return worker;
      },
    });
    assert.equal(cancelled.code, 130); assert.equal(cancelled.output, ''); await absent(output); assert(exited); await exited;
    const replay = await invoke(['replay-experiment', '--input', input, '--output', output]);
    assert.equal(replay.code, 0, replay.error); assert.equal(await readFile(output, 'utf8'), content);
  });
});

/** Lifecycle-only transport fixture. Numerical tests below use the real worker. */
class ReplyWorker extends EventEmitter {
  terminations = 0;
  constructor(private readonly reply: (request: TerminalResearchRequest) => unknown) { super(); }
  postMessage(request: TerminalResearchRequest) {
    queueMicrotask(() => this.emit('message', this.reply(request)));
  }
  terminate() { this.terminations++; return Promise.resolve(0); }
}

describe('terminal portable experiment replay', () => {
  it('replays browser alignment-compatibility evidence with exact original-column pairs and retained provenance', async () => {
    const input: CompatibilityInput = {
      format: 'phage-explorer-alignment-compatibility', version: 1, name: 'Independent four-haplotype control',
      source: { kind: 'demo', reference: 'Hand-constructed four-taxon alignment', version: '1', license: 'CC0' },
      alignment: { fasta: '>a\nAAA\n>b\nAAC\n>c\nACA\n>d\nACC\n', homologous: true,
        method: 'Explicit synthetic columns', reference: 'Columns 2 and 3 contain AA, AC, CA and CC once each.' },
    };
    const experiment = await createCompatibilityExperiment(input, { start: 1, end: 3 });
    assert.deepEqual(experiment.result.sites.map(site => site.column), [1, 2]);
    assert.deepEqual(experiment.result.pairs, [[0, 1, 1, 1, 1, 1]]);
    const content = serializeAnalysisRecord(experiment.record);
    const result = await runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'json' }, signal());
    assert(result.type === 'experiment-replayed');
    assert.deepEqual(await parseAnalysisRecord(result.exportText!), experiment.record);
    assert.equal(result.report.resultId, experiment.record.resultId);
    assert.equal(result.report.verified, true);
    assert(!JSON.stringify(result.report).includes(input.alignment.fasta));
    const table = await runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'tsv' }, signal());
    assert(table.type === 'experiment-replayed');
    assert.equal(table.exportText, exportCompatibilityPairsTsv(experiment));
    assert.equal(table.exportText!.trimEnd().split('\n').at(-1), '2\t3\tA\tC\tA\tC\t1\t1\t1\t1\tyes');

    // A fresh checksum does not turn false counts or altered provenance into
    // evidence. Recompute the embedded source before accepting any output.
    for (const change of [
      (r: AnalysisRecord) => { (r.fields.compatibility.value as unknown as CompatibilityResult).pairs[0][2] = 2; },
      (r: AnalysisRecord) => { r.parameters.start = 0; },
      (r: AnalysisRecord) => { (r.inputs[0].data as unknown as CompatibilityInput).alignment.fasta = '>a\nAAA\n>b\nAAA\n>c\nACC\n>d\nACC\n'; },
      (r: AnalysisRecord) => { r.inputs[0].source = 'local'; },
      (r: AnalysisRecord) => { r.method.version = '999'; },
    ]) {
      const altered = await resign(experiment.record, change);
      await parseAnalysisRecord(altered);
      await assert.rejects(runTerminalResearchWorker({ type: 'replay-experiment', content: altered, outputFormat: 'tsv' }, signal()));
    }

    const dir = await workspace(), source = join(dir, 'alignment.json'), output = join(dir, 'pairs.tsv');
    await writeFile(source, content);
    const invoked = await invoke(['replay-experiment', '--input', source, '--output', output, '--format', 'tsv']);
    assert.equal(invoked.code, 0, invoked.error);
    assert.equal(await readFile(output, 'utf8'), exportCompatibilityPairsTsv(experiment));
    assert.equal((await stat(output)).mode & 0o777, 0o600);
    assert.equal((await invoke(['replay-experiment', '--input', source, '--output', output, '--format', 'tsv'])).code, 1);
  });

  it('replays a standalone spacer experiment from embedded sources and exports all wrapped hit coordinates', async () => {
    const genome: SpacerGenome = { name: 'Synthetic circular native control', accession: null, source: 'local',
      topology: 'circular', sequence: 'ACCTAGTGCAAGGTTTTACGATTCGGT' };
    const library: SpacerLibrary = { format: 'phage-explorer-spacer-library', version: 1, name: 'Synthetic native library',
      source: { kind: 'demo', reference: 'Independent 20-base sequence fixture', version: '1', license: 'CC0', scope: 'Synthetic host only' },
      hosts: [{ id: 'host', name: 'Test', strain: 'one', accession: 'synthetic:host' }],
      spacers: [{ id: 'spacer', hostId: 'host', arrayAccession: 'synthetic:array', sequence: 'ACGATTCGGTACCTAGTGCA',
        target: 'DNA', orientation: 'guide-equivalent', system: null, seed: null,
        pam: { side: '3prime', motif: 'NGG', reference: 'Explicit synthetic rule' } }] };
    const record = await createSpacerRecord(genome, library, searchSpacerReferences(genome, library, { hostId: 'host', maxMismatches: 0 }));
    const content = serializeAnalysisRecord(record);
    const replay = await runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'json' }, signal());
    assert(replay.type === 'experiment-replayed'); assert.deepEqual(await parseAnalysisRecord(replay.exportText!), record);
    const table = await runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'tsv' }, signal());
    assert(table.type === 'experiment-replayed');
    const lines = table.exportText!.trimEnd().split('\n'), hit = lines[2].split('\t');
    assert.equal(lines.length, 3); assert.deepEqual(hit.slice(2, 6), ['17', '37', '+', 'true']);
    assert.equal(hit[7], library.spacers[0].sequence); assert.equal(hit[10], 'matched'); assert.equal(hit[11], 'AGG');
    assert.deepEqual(JSON.parse(hit[6]), [{ start: 17, end: 27 }, { start: 0, end: 10 }]);
    assert.equal(JSON.parse(lines[0].slice(2)).status, 'sequence-matches');
    assert(!JSON.stringify(table.report).includes(genome.sequence));

    // All mutations have recomputed valid hashes. Numerical replay must still
    // reject old findings tied to altered inputs, rules, settings or coordinates.
    for (const change of [
      (r: AnalysisRecord) => { (r.fields.matches.value as unknown as ReferenceSpacerHit[])[0].start = 16; },
      (r: AnalysisRecord) => { r.parameters.hostId = 'absent-host'; },
      (r: AnalysisRecord) => { (r.inputs[0].data as unknown as SpacerGenome).sequence = 'C'.repeat(27); },
      (r: AnalysisRecord) => { (r.inputs[1].data as unknown as SpacerLibrary).spacers[0].pam!.motif = 'NAA'; },
      (r: AnalysisRecord) => { r.references[0].version = 'changed'; },
      (r: AnalysisRecord) => { r.method.version = '999'; },
    ]) {
      const altered = await resign(record, change);
      await parseAnalysisRecord(altered);
      await assert.rejects(runTerminalResearchWorker({ type: 'replay-experiment', content: altered, outputFormat: 'tsv' }, signal()));
    }
  });

  it('parses the experiment subcommand without changing tape flags or allowing ambient settings', () => {
    assert.deepEqual(parseWorkflowCommand(['replay-experiment', '--input', 'source.json']), {
      type: 'replay-experiment', input: 'source.json', timeoutMs: 300000, outputFormat: 'json',
    });
    assert.deepEqual(parseWorkflowCommand(['replay-experiment', '--input', 'source.json', '--output', 'matrix.tsv', '--format', 'tsv', '--timeout-ms', '5000']), {
      type: 'replay-experiment', input: 'source.json', output: 'matrix.tsv', outputFormat: 'tsv', timeoutMs: 5000,
    });
    assert.deepEqual(parseWorkflowCommand(['replay', '--input', 'tape.json', '--repetitions', '2', '--progress']), {
      type: 'replay', input: 'tape.json', timeoutMs: 300000, repetitions: 2, progress: true,
    });
    for (const rest of [['--format', 'tsv'], ['--repetitions', '2'], ['--progress'], ['--format', 'csv', '--output', 'x'],
      ['--timeout-ms', '0'], ['--timeout-ms', 'Infinity'], ['--output', 'x', '--output', 'y'], ['--window', '2']]) {
      assert.throws(() => parseWorkflowCommand(['replay-experiment', '--input', 'x', ...rest]));
    }
    assert.throws(() => parseWorkflowCommand(['inspect', '--input', 'x', '--format', 'tsv']));
    assert.throws(() => parseWorkflowCommand(['replay', '--input', 'x', '--format', 'tsv']));
  });

  it('requires exact request fields, bounded UTF-8 and an explicit supported output format', () => {
    const request = { type: 'replay-experiment', content: '{}', outputFormat: 'none' };
    validateTerminalResearchRequest(request);
    for (const value of [{ ...request, outputFormat: 'csv' }, { ...request, filename: '/private/file' },
      { ...request, content: 0 }, { ...request, content: 'α'.repeat(5 * 1024 * 1024 + 1) },
      { type: 'replay-experiment', content: '{}' }, { ...request, repetitions: 1 }]) {
      assert.throws(() => validateTerminalResearchRequest(value));
    }
    validateTerminalResearchRequest({ type: 'inspect', content: '{}' });
    validateTerminalResearchRequest({ type: 'replay', content: '{}', repetitions: 1, exportAnalysis: false });
  });

  it('recomputes browser-exported dot plot and circular digest through actual native workers', async () => {
    for (const record of await fixtures()) {
      const content = serializeAnalysisRecord(record);
      const result = await runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'json' }, signal());
      assert.equal(result.type, 'experiment-replayed');
      if (result.type !== 'experiment-replayed') throw new Error('Expected experiment replay');
      assert.equal(result.report.verified, true);
      assert.equal(result.report.headless, true);
      assert.equal(result.report.inputRecordSha256, createHash('sha256').update(content).digest('hex'));
      assert.equal(result.report.resultId, record.resultId);
      assert.equal(result.report.cacheKey, record.cacheKey);
      assert.deepEqual(result.report.method, record.method);
      assert.deepEqual(await parseAnalysisRecord(result.exportText!), record);
      const fresh = JSON.parse(result.exportText!) as AnalysisRecord;
      if (record.method.id === 'sequence-dot-plot') {
        assert.deepEqual(fresh.fields.direct.value, [0.5, 0, 0, 0.5]);
        assert.deepEqual(fresh.fields.inverted.value, [0, 0.5, 0.5, 0]);
      } else {
        assert.deepEqual(fresh.fields.cutSites.value, [1]);
        assert.deepEqual(fresh.fields.fragments.value, [{ start: 1, end: 1, length: 8, wrapsOrigin: true }]);
      }
      assert.equal(JSON.stringify(result.report).includes(String(record.inputs[0].data)), false);
    }
  });

  it('exports the same TSV as the browser and omits unrequested output', async () => {
    for (const record of await fixtures()) {
      const content = serializeAnalysisRecord(record);
      const table = await runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'tsv' }, signal());
      assert.equal(table.type, 'experiment-replayed');
      if (table.type !== 'experiment-replayed') throw new Error('Expected experiment');
      assert.equal(table.exportText, record.method.id === 'sequence-dot-plot' ? exportDotPlotExperimentTsv(record) : exportRestrictionDigestTsv(record));
      assert.equal(table.exportText!.includes(String(record.inputs[0].data)), false);
      const check = await executeTerminalResearchRequest({ type: 'replay-experiment', content, outputFormat: 'none' });
      assert.equal(check.type, 'experiment-replayed');
      if (check.type === 'experiment-replayed') assert.equal(check.exportText, null);
    }
  });

  it('refuses rehashed false scores and cut products rather than trusting valid checksums', async () => {
    for (const record of await fixtures()) {
      const content = await resign(record, copy => {
        if (copy.method.id === 'sequence-dot-plot') copy.fields.inverted.value = [0, 0, 0, 0];
        else copy.fields.cutSites.value = [2];
      });
      await parseAnalysisRecord(content); // This deliberately passes the hash boundary.
      await assert.rejects(runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'json' }, signal()), /Recomputed/);
    }
  });

  it('refuses unsupported method versions, changed references and changed source identity', async () => {
    const [record] = await fixtures();
    for (const change of [
      (r: AnalysisRecord) => { r.method.id = 'arbitrary-code'; },
      (r: AnalysisRecord) => { r.method.version = '999'; },
      (r: AnalysisRecord) => { r.references[0].version = 'changed'; },
      (r: AnalysisRecord) => { r.inputs[0].data = 'AAAA'; },
    ]) await assert.rejects(executeTerminalResearchRequest({ type: 'replay-experiment', content: await resign(record, change), outputFormat: 'none' }));
  });

  it('creates private JSON/TSV files exclusively, reports metadata, and never overwrites an input or output', async () => {
    const dir = await workspace(), [record] = await fixtures(), content = serializeAnalysisRecord(record);
    const input = join(dir, 'input.json'), output = join(dir, 'fresh.json'), tsv = join(dir, 'fresh.tsv');
    await writeFile(input, content);
    const replay = await invoke(['replay-experiment', '--input', input, '--output', output]);
    assert.equal(replay.code, 0, replay.error);
    assert.equal(replay.error, '');
    assert.equal(JSON.parse(replay.output).resultId, record.resultId);
    assert.deepEqual(await parseAnalysisRecord(await readFile(output, 'utf8')), record);
    if (process.platform !== 'win32') assert.equal((await stat(output)).mode & 0o777, 0o600);
    const table = await invoke(['replay-experiment', '--input', input, '--output', tsv, '--format', 'tsv']);
    assert.equal(table.code, 0, table.error);
    assert.equal(await readFile(tsv, 'utf8'), exportDotPlotExperimentTsv(record));
    for (const existing of [input, output, tsv]) {
      const before = await readFile(existing, 'utf8');
      const fail = await invoke(['replay-experiment', '--input', input, '--output', existing]);
      assert.equal(fail.code, 1); assert.equal(fail.output, '');
      assert.equal(await readFile(existing, 'utf8'), before);
    }
  });

  // Windows symlink creation requires an OS privilege absent from normal installs.
  if (process.platform !== 'win32') it('does not create a dangling output symlink target', async () => {
    const dir = await workspace(), [record] = await fixtures();
    const input = join(dir, 'input.json'), link = join(dir, 'output.json'), target = join(dir, 'must-not-exist.json');
    await writeFile(input, serializeAnalysisRecord(record));
    await symlink(target, link, 'file');
    const result = await invoke(['replay-experiment', '--input', input, '--output', link]);
    assert.equal(result.code, 1); assert.equal(result.output, '');
    assert.equal((await lstat(link)).isSymbolicLink(), true); await absent(target);
  });

  it('returns failure with no success report or output file on malformed bytes or false numerical evidence', async () => {
    const dir = await workspace(), [record] = await fixtures();
    const invalid = [Buffer.from([0xff, 0xfe]), Buffer.from('{'),
      Buffer.from(await resign(record, copy => { copy.fields.direct.value = [1, 1, 1, 1]; })),
      Buffer.from(' '.repeat(10 * 1024 * 1024 + 1))];
    for (let i = 0; i < invalid.length; i++) {
      const input = join(dir, `bad-${i}.json`), output = join(dir, `output-${i}.json`);
      await writeFile(input, invalid[i]);
      const result = await invoke(['replay-experiment', '--input', input, '--output', output]);
      assert.equal(result.code, 1); assert.equal(result.output, ''); assert(result.error.length > 0); await absent(output);
    }
    assert.equal((await invoke(['replay-experiment', '--input', dir])).code, 1);
  });

  it('rejects responses for a different file, method, source or export contract and terminates the worker', async () => {
    const [record] = await fixtures(), content = serializeAnalysisRecord(record);
    const valid = await executeTerminalResearchRequest({ type: 'replay-experiment', content, outputFormat: 'none' });
    if (valid.type !== 'experiment-replayed') throw new Error('Expected experiment');
    for (const change of [
      (r: typeof valid) => { r.report.inputRecordSha256 = '0'.repeat(64); },
      (r: typeof valid) => { r.report.resultId = '0'.repeat(64); },
      (r: typeof valid) => { r.report.method.version = 'changed'; },
      (r: typeof valid) => { r.report.inputs[0].sha256 = '0'.repeat(64); },
      (r: typeof valid) => { r.exportText = 'unexpected'; },
    ]) {
      const changed: Extract<TerminalResearchResult, { type: 'experiment-replayed' }> = structuredClone(valid); change(changed);
      const worker: ReplyWorker = new ReplyWorker(() => changed);
      await assert.rejects(runTerminalResearchWorker({ type: 'replay-experiment', content, outputFormat: 'none' }, signal(), undefined,
        () => worker as unknown as TerminalWorker), /Unexpected/);
      assert.equal(worker.terminations, 1);
    }
  });

  it('kills unresponsive CPU workers on timeout or explicit cancellation without writing output', async () => {
    const dir = await workspace(), [record] = await fixtures(), input = join(dir, 'input.json');
    await writeFile(input, serializeAnalysisRecord(record));
    for (const cancel of [false, true]) {
      const controller = new AbortController(), output = join(dir, cancel ? 'cancelled.json' : 'timed-out.json');
      let exited: Promise<number> | undefined;
      const result = await invoke(['replay-experiment', '--input', input, '--output', output, '--timeout-ms', cancel ? '30000' : '1000'], {
        signal: controller.signal,
        createWorker() {
          // Lifecycle probe: synchronous CPU work cannot process a cancel message.
          const worker = new Worker('for (;;) {}', { eval: true });
          exited = new Promise(resolve => worker.once('exit', resolve));
          if (cancel) worker.once('online', () => controller.abort(new DOMException('Stop', 'AbortError')));
          return worker;
        },
      });
      assert.equal(result.code, cancel ? 130 : 124, result.error);
      assert.equal(result.output, ''); await absent(output);
      assert(exited, 'the worker was actually created'); await exited;
    }
  });

  it('rejects pre-cancelled work before starting any worker', async () => {
    const [record] = await fixtures();
    const controller = new AbortController(); controller.abort(new DOMException('Cancelled', 'AbortError'));
    let created = 0;
    await assert.rejects(runTerminalResearchWorker({ type: 'replay-experiment', content: serializeAnalysisRecord(record), outputFormat: 'none' }, controller.signal,
      undefined, () => { created++; throw new Error('Must not create'); }), { name: 'AbortError' });
    assert.equal(created, 0);
  });

  it('keeps the legacy command-tape inspection response boundary intact', async () => {
    const content = JSON.stringify({ format: 'phage-explorer-commands', version: 1, name: 'Existing tape', context: { bundle: '{}' }, commands: [] });
    const inspection: TerminalResearchResult = { type: 'inspection', inspection: {
      format: 'phage-explorer-workflow-inspection', version: 1, name: 'Existing tape', canReplay: false,
      tapeSha256: createHash('sha256').update(content).digest('hex'), steps: [], genomes: [],
    } };
    const worker = new ReplyWorker(() => inspection);
    assert.deepEqual(await runTerminalResearchWorker({ type: 'inspect', content }, signal(), undefined, () => worker as unknown as TerminalWorker), inspection);
    assert.equal(worker.terminations, 1);
  });

  it('documents the integrated native invocation and embedded-source limitation in help', async () => {
    const help = await invoke(['--help']);
    assert.equal(help.code, 0);
    assert.match(help.output, /phage-explorer workflow replay-experiment/);
    assert.match(help.output, /not source authentication or biological validation/);
    assert.match(help.output, /Recorded spacer comparisons use actionId overlay\.crispr/);
    assert.match(help.output, /spacer hits include protospacer\/PAM bases/);
    assert.equal(help.error, '');
  });
});

function attachmentInputs(): { integration: AttachmentReconstructionInput; excision: ProphageExcisionInput } {
  const source = { kind: 'local' as const, reference: 'Private source declaration sentinel; synthetic arithmetic control', version: '1', license: null };
  return {
    integration: { format: 'phage-explorer-attachment-reconstruction', version: 1,
      host: { name: 'Independent host control', accession: null, sequence: 'TTACGG', topology: 'linear', source },
      phage: { name: 'Independent phage control', accession: null, sequence: 'CCACAA', topology: 'circular', source },
      attB: { start: 2, end: 4, strand: '+', evidence: 'Declared synthetic AC core' },
      attP: { start: 2, end: 4, strand: '+', evidence: 'Declared synthetic AC core' }, circularization: 'already-circular' },
    excision: { format: 'phage-explorer-prophage-excision', version: 1,
      locus: { name: 'Independent integrated control', accession: null, sequence: 'CCGACGTTGATTAA', topology: 'linear', source },
      attL: { start: 2, end: 4, strand: '+', evidence: 'Declared synthetic GA core' },
      attR: { start: 8, end: 10, strand: '+', evidence: 'Declared synthetic GA core' } },
  };
}
function fastaProducts(text: string): string[] {
  return text.trimEnd().split(/^>/m).filter(Boolean).map(record => record.split('\n').slice(1).join(''));
}

describe('native fresh attachment and excision authoring', () => {
  it('exposes explicit synthetic source templates and strictly validates command options', async () => {
    for (const kind of ['attachment', 'excision'] as const) {
      const result = await invoke([`${kind}-template`]);
      assert.equal(result.code, 0, result.error); assert.match(result.output, /SYNTHETIC/);
      const computed = await executeTerminalResearchRequest({ type: `analyze-${kind}`, content: result.output, options: { flankLength: 2 } });
      assert.equal(computed.type, 'attachment-analyzed');
      assert.deepEqual(parseWorkflowCommand([`analyze-${kind}`, '--input', 'sources.json', '--flank', '0']), {
        type: `analyze-${kind}`, input: 'sources.json', timeoutMs: 300000, options: { flankLength: 0 }, outputFormat: 'json',
      });
      for (const flags of [['--flank', '-1'], ['--flank', '1001'], ['--flank', '1.5'], ['--flank', 'NaN'],
        ['--flank', '2', '--flank', '3'], ['--format', 'fasta'], ['--output', 'x', '--format', 'tsv'], ['--topology', 'linear']]) {
        assert.throws(() => parseWorkflowCommand([`analyze-${kind}`, '--input', 'x', ...flags]));
      }
    }
    const help = await invoke(['--help']);
    assert.match(help.output, /phage-explorer workflow analyze-attachment/);
    assert.match(help.output, /phage-explorer workflow analyze-excision/);
    assert.match(help.output, /zero-based/);
  });

  it('authors exact independent products, preserves their maps and source declarations, and replays both export formats', async () => {
    const { integration, excision } = attachmentInputs(), dir = await workspace();
    for (const [kind, input, expected] of [
      ['attachment', integration, ['TTACAACCACGG']], ['excision', excision, ['GACGTT', 'CCGATTAA']],
    ] as const) {
      const path = join(dir, kind + '-sources.json'), output = join(dir, kind + '-record.json');
      const verified = join(dir, kind + '-verified.json'), fasta = join(dir, kind + '.fasta'), replayFasta = join(dir, kind + '-verified.fasta');
      const content = JSON.stringify(input); await writeFile(path, content);
      const result = await invoke([`analyze-${kind}`, '--input', path, '--flank', '2', '--output', output]);
      assert.equal(result.code, 0, result.error);
      const report = JSON.parse(result.output), record = await parseAnalysisRecord(await readFile(output, 'utf8'));
      assert.equal(report.headless, true); assert.equal(report.verified, undefined);
      assert.equal(report.inputFileSha256, createHash('sha256').update(content).digest('hex'));
      assert.equal(report.resultId, record.resultId); assert.equal(report.summary.conservation.conserved, true);
      assert.deepEqual(report.summary.products.map((p: { bases: number; sha256: string }) => [p.bases, p.sha256]),
        expected.map(sequence => [sequence.length, createHash('sha256').update(sequence).digest('hex')]));
      assert(!result.output.includes('Private source declaration sentinel'));
      for (const sequence of [...expected, integration.host.sequence, excision.locus.sequence]) assert(!result.output.includes(sequence));
      if (kind === 'attachment') {
        const replay = await replayAttachmentExperiment(await readFile(output, 'utf8'));
        assert.deepEqual(replay.input, input); assert.equal(replay.result.integratedSequence, expected[0]);
        assert.deepEqual(replay.result.segments, [
          { source: 'host', sourceStart: 0, sourceEnd: 2, strand: '+', productStart: 0, productEnd: 2 },
          { source: 'phage', sourceStart: 2, sourceEnd: 6, strand: '+', productStart: 2, productEnd: 6 },
          { source: 'phage', sourceStart: 0, sourceEnd: 2, strand: '+', productStart: 6, productEnd: 8 },
          { source: 'host', sourceStart: 2, sourceEnd: 6, strand: '+', productStart: 8, productEnd: 12 },
        ]);
      } else {
        const replay = await replayProphageExcisionRecord(await readFile(output, 'utf8'));
        assert.deepEqual(replay.input, input);
        assert.deepEqual([replay.result.excisedPhage.sequence, replay.result.restoredHost.sequence], expected);
        assert.deepEqual(replay.result.sourceCuts, { start: 2, end: 8, wrapsOrigin: false });
      }
      for (const args of [
        ['replay-experiment', '--input', output, '--output', verified],
        [`analyze-${kind}`, '--input', path, '--flank', '2', '--output', fasta, '--format', 'fasta'],
        ['replay-experiment', '--input', output, '--output', replayFasta, '--format', 'fasta'],
      ]) { const checked = await invoke(args); assert.equal(checked.code, 0, checked.error); }
      assert.equal(await readFile(output, 'utf8'), await readFile(verified, 'utf8'));
      const productText = await readFile(fasta, 'utf8');
      assert.equal(productText, await readFile(replayFasta, 'utf8'));
      assert.deepEqual(fastaProducts(productText), expected);
      assert.match(productText, /conditional_reconstruction=true/); assert(productText.includes(record.resultId));
      if (kind === 'excision') { assert.match(productText, />excised_phage topology=circular/); assert.match(productText, />restored_host topology=linear/); }
      if (process.platform !== 'win32') {
        assert.equal((await stat(output)).mode & 0o777, 0o600); assert.equal((await stat(fasta)).mode & 0o777, 0o600);
      }
      const failure = await invoke([`analyze-${kind}`, '--input', path, '--output', output]);
      assert.equal(failure.code, 1); assert.equal(failure.output, ''); assert.equal(await readFile(output, 'utf8'), await readFile(verified, 'utf8'));
    }
  });

  it('preserves reverse insertion and circular origin-crossing product coordinates through actual workers', async () => {
    const { integration, excision } = attachmentInputs();
    integration.phage.sequence = 'CCGTAA'; integration.attP.strand = '-';
    const reverse = await runTerminalResearchWorker({ type: 'analyze-attachment', content: JSON.stringify(integration), options: { flankLength: 0 } }, signal());
    assert(reverse.type === 'attachment-analyzed');
    const integrationRecord = await parseAnalysisRecord(reverse.recordJson);
    assert.deepEqual(fastaProducts(exportAttachmentProductsFasta(integrationRecord)), ['TTACGGTTACGG']);
    assert.equal((integrationRecord.fields.reconstruction.value as { insertionStrand: string }).insertionStrand, '-');
    excision.locus.sequence = 'TTGATTAACCGACG'; excision.locus.topology = 'circular';
    excision.attL.start = 10; excision.attL.end = 12; excision.attR.start = 2; excision.attR.end = 4;
    const circular = await runTerminalResearchWorker({ type: 'analyze-excision', content: JSON.stringify(excision), options: { flankLength: 2 } }, signal());
    assert(circular.type === 'attachment-analyzed');
    const parsed = await replayProphageExcisionRecord(circular.recordJson);
    assert.deepEqual([parsed.result.excisedPhage.sequence, parsed.result.restoredHost.sequence], ['GACGTT', 'GATTAACC']);
    assert.deepEqual(parsed.result.sourceCuts, { start: 10, end: 2, wrapsOrigin: true });
    assert.deepEqual(parsed.result.excisedPhage.segments, [
      { sourceStart: 10, sourceEnd: 14, strand: '+', productStart: 0, productEnd: 4 },
      { sourceStart: 0, sourceEnd: 2, strand: '+', productStart: 4, productEnd: 6 },
    ]);
    assert.equal(parsed.result.restoredHost.sourceOrigin, 2);
    const fasta = exportAttachmentProductsFasta(parsed.record);
    assert.match(fasta, />restored_host topology=circular.*source_origin_start0=2/);
  });

  it('rejects invalid, oversized, mismatched or ambiguous declarations before allocating a worker or creating outputs', async () => {
    const { integration, excision } = attachmentInputs();
    const invalid = [
      JSON.stringify({ ...integration, host: { ...integration.host, sequence: 'TTANGG' } }),
      JSON.stringify({ ...integration, phage: { ...integration.phage, sequence: 'CCGTAA' } }),
      JSON.stringify({ ...integration, host: { ...integration.host, topology: 'unknown' } }),
      JSON.stringify({ ...integration, phage: { ...integration.phage, topology: 'linear' } }),
      JSON.stringify({ ...integration, attB: { ...integration.attB, start: -1 } }),
      JSON.stringify({ ...integration, filename: '/private/genome.fa' }), JSON.stringify(excision),
      '{"private raw content":', ' '.repeat(4 * 1024 * 1024 + 1),
    ];
    for (const content of invalid) {
      let created = false;
      await assert.rejects(runTerminalResearchWorker({ type: 'analyze-attachment', content, options: { flankLength: 2 } }, signal(), undefined,
        () => { created = true; throw new Error('Unexpected allocation'); }));
      assert.equal(created, false);
    }
    for (const bad of [
      { ...excision, attR: { ...excision.attR, strand: '-' } },
      { ...excision, attR: { ...excision.attR, start: 2, end: 4 } },
    ]) await assert.rejects(executeTerminalResearchRequest({ type: 'analyze-excision', content: JSON.stringify(bad), options: { flankLength: 2 } }));
    for (const options of [{}, { flankLength: 2, invented: true }, { flankLength: Infinity }, { flankLength: -1 }]) {
      assert.throws(() => validateTerminalResearchRequest({ type: 'analyze-attachment', content: '{}', options }));
    }
    const dir = await workspace(), input = join(dir, 'bad.json'), output = join(dir, 'must-not-exist.json');
    await writeFile(input, invalid[0]);
    const result = await invoke(['analyze-attachment', '--input', input, '--output', output]);
    assert.equal(result.code, 1); assert.equal(result.output, ''); await absent(output);
  });

  it('binds worker replies to exact original source metadata, sites, settings and operation', async () => {
    const request = { type: 'analyze-attachment' as const, content: JSON.stringify(attachmentInputs().integration), options: { flankLength: 2 } };
    const actual = await executeTerminalResearchRequest(request); assert(actual.type === 'attachment-analyzed');
    const record = await parseAnalysisRecord(actual.recordJson);
    for (const change of [
      (copy: AnalysisRecord) => { (copy.inputs[0].data as { name: string }).name = 'A different captured source'; },
      (copy: AnalysisRecord) => { (copy.inputs[2].data as { attB: { evidence: string } }).attB.evidence = 'Different supplied evidence'; },
      (copy: AnalysisRecord) => { copy.parameters = { flankLength: 3 }; },
      (copy: AnalysisRecord) => { copy.method.version = '999'; },
    ]) {
      const recordJson = await resign(record, change);
      const changed: ReplyWorker = new ReplyWorker((): TerminalResearchResult => ({ ...actual, recordJson }));
      await assert.rejects(runTerminalResearchWorker(request, signal(), undefined, () => changed as unknown as TerminalWorker), /differs/);
      assert.equal(changed.terminations, 1);
    }
    for (const reply of [{ ...actual, inputFileSha256: '0'.repeat(64) }, { ...actual, requestSha256: '0'.repeat(64) }]) {
      const worker = new ReplyWorker(() => reply);
      await assert.rejects(runTerminalResearchWorker(request, signal(), undefined, () => worker as unknown as TerminalWorker), /Unexpected/);
    }
  });

  it('fails forged numerical replay and refuses FASTA for methods without reconstructed products', async () => {
    const result = await executeTerminalResearchRequest({ type: 'analyze-attachment', content: JSON.stringify(attachmentInputs().integration), options: { flankLength: 2 } });
    assert(result.type === 'attachment-analyzed');
    const record = await parseAnalysisRecord(result.recordJson);
    const forged = await resign(record, copy => { (copy.fields.reconstruction.value as { integratedSequence: string }).integratedSequence = 'A'.repeat(12); });
    await assert.rejects(runTerminalResearchWorker({ type: 'replay-experiment', content: forged, outputFormat: 'fasta' }, signal()), /differs/);
    const [dot] = await fixtures();
    await assert.rejects(runTerminalResearchWorker({ type: 'replay-experiment', content: serializeAnalysisRecord(dot), outputFormat: 'fasta' }, signal()), /FASTA.*only/);
  });

  it('rejects substituted FASTA even when the worker reports the correct verified experiment', async () => {
    const { integration, excision } = attachmentInputs();
    const requests: TerminalResearchRequest[] = [
      { type: 'analyze-attachment', content: JSON.stringify(integration), options: { flankLength: 2 } },
      { type: 'analyze-excision', content: JSON.stringify(excision), options: { flankLength: 2 } },
    ];
    const dir = await workspace();
    for (const request of requests) {
      const fresh = await executeTerminalResearchRequest(request); assert(fresh.type === 'attachment-analyzed');
      const verified = await executeTerminalResearchRequest({ type: 'replay-experiment', content: fresh.recordJson, outputFormat: 'fasta' });
      assert(verified.type === 'experiment-replayed');
      const input = join(dir, request.type + '.json'), output = join(dir, request.type + '.fasta');
      await writeFile(input, fresh.recordJson);
      const worker: ReplyWorker = new ReplyWorker((): TerminalResearchResult => ({ ...verified, exportText: '>wrong\nAAAA\n' }));
      const result = await invoke(['replay-experiment', '--input', input, '--output', output, '--format', 'fasta'], {
        createWorker: () => worker as unknown as TerminalWorker,
      });
      assert.equal(result.code, 1); assert.equal(result.output, '');
      assert.match(result.error, /FASTA output differs/); assert.equal(worker.terminations, 1);
      await absent(output);
    }
  });

  it('cancels an allocated native reconstruction worker without publishing a result and can run again', async () => {
    const dir = await workspace(), input = join(dir, 'sources.json'), output = join(dir, 'cancelled.json');
    await writeFile(input, JSON.stringify(attachmentInputs().integration));
    const controller = new AbortController(); let exited: Promise<number> | null = null;
    const result = await invoke(['analyze-attachment', '--input', input, '--output', output], {
      signal: controller.signal, createWorker: () => {
        const worker = new Worker(new URL('./research-replay.worker.ts', import.meta.url));
        exited = new Promise(resolve => worker.once('exit', resolve));
        const post = worker.postMessage.bind(worker);
        worker.postMessage = message => { post(message); controller.abort(new DOMException('Stop reconstruction', 'AbortError')); };
        return worker;
      },
    });
    assert.equal(result.code, 130); assert.equal(result.output, ''); await absent(output); assert(exited); await exited;
    const successful = await invoke(['analyze-attachment', '--input', input]);
    assert.equal(successful.code, 0, successful.error);
  });
});
