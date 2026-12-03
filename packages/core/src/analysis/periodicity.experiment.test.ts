import { describe, expect, it } from 'bun:test';
import { analysisJson, createAnalysisRecord, serializeAnalysisRecord, type AnalysisRecord } from '../analysis-result';
import { executePeriodicityRequest, exportPeriodicityTsv, parsePeriodicityRecord, replayPeriodicityRecord,
  resolvePeriodicityOptions, validatePeriodicityRequest, type PeriodicityAnalysis, type PeriodicityRequest } from './periodicity';

const request = (): PeriodicityRequest => ({ sequence: 'AaTT', source: { name: '=private α source', accession: null, source: 'local' },
  options: resolvePeriodicityOptions({ encoding: 'purine', windowSize: 4, stepSize: 4,
    minPeriod: 1, maxPeriod: 3, minValidPairs: 2, candidateThreshold: 0 }) });
async function rehash(record: AnalysisRecord): Promise<string> {
  return serializeAnalysisRecord(await createAnalysisRecord({ ...record,
    inputs: record.inputs.map(({ id, accession, source, description, data }) => ({ id, accession, source, description, data })) }));
}

describe('portable periodicity experiments', () => {
  it('retains exact sources, every resolved setting, nulls and complete pair counts', async () => {
    const submitted = request(), result = await executePeriodicityRequest(submitted);
    expect(result.request).toEqual(submitted);
    expect(analysisJson(result.record.parameters)).toEqual(analysisJson(submitted.options));
    expect(result.record.inputs[0]).toMatchObject({ id: 'dnaSequence', accession: null, source: 'local',
      description: '=private α source', data: { sequence: 'AaTT', source: submitted.source } });
    expect(result.record.fields.analysis.coverage).toEqual({ available: 2, total: 3, unit: 'records' });
    expect(result.record.fields.analysis.value).toEqual(analysisJson(result.analysis));
    const saved = serializeAnalysisRecord(result.record);
    expect((await parsePeriodicityRecord(saved)).request).toEqual(submitted);
    const fresh = await replayPeriodicityRecord(saved);
    expect(serializeAnalysisRecord(fresh.record)).toBe(saved);
    expect(fresh.analysis.spectrum.values).toEqual([Math.fround(1 / 3), 0, null]);
    expect(fresh.analysis.spectrum.validPairs).toEqual([3, 2, 1]);
  });

  it('snapshots caller-owned source and settings before asynchronous hashing', async () => {
    const submitted = request(), pending = executePeriodicityRequest(submitted);
    submitted.sequence = 'GGGG'; submitted.source.name = 'replacement'; submitted.options.encoding = 'gc';
    const result = await pending;
    expect(result.request.sequence).toBe('AaTT');
    expect(result.request.source.name).toBe('=private α source');
    expect(result.request.options.encoding).toBe('purine');
    expect(result.analysis.spectrum.values[0]).toBe(Math.fround(1 / 3));
  });

  it('exports every matrix cell with literal coordinates and blank unavailable scores', async () => {
    const result = await executePeriodicityRequest(request()), tsv = exportPeriodicityTsv(result.record);
    expect(tsv).toContain('# source==private α source; accession=; sourceKind=local');
    expect(tsv.split('\n').filter(line => line && !line.startsWith('#'))).toEqual([
      'window_start_0based\twindow_end_exclusive\tperiod_bp\tvalid_pairs\tpossible_pairs\tpositive_association_score',
      '0\t4\t1\t3\t3\t0.3333333432674408',
      '0\t4\t2\t2\t2\t0',
      '0\t4\t3\t1\t1\t',
    ]);
  });

  it('replays no-coverage and no-complete-window experiments without fabricated findings', async () => {
    for (const submitted of [{ ...request(), sequence: 'NNNN' },
      { ...request(), options: resolvePeriodicityOptions({ windowSize: 64 }) }]) {
      const result = await executePeriodicityRequest(submitted);
      const fresh = await replayPeriodicityRecord(serializeAnalysisRecord(result.record));
      expect(fresh.analysis.topPeriods).toEqual([]);
      expect(fresh.analysis.candidates).toEqual([]);
      expect(fresh.record.fields.analysis.coverage.available).toBe(0);
    }
  });

  it('rejects rehashed but false resolved-pair counts on fresh numerical replay', async () => {
    const result = await executePeriodicityRequest(request());
    const forged = structuredClone(result.record);
    const analysis = forged.fields.analysis.value as unknown as PeriodicityAnalysis;
    analysis.spectrum.validPairs[0] = 2; // Plausible coverage, but AATT actually has three lag-1 pairs.
    const content = await rehash(forged);
    await expect(parsePeriodicityRecord(content)).resolves.toBeDefined();
    await expect(replayPeriodicityRecord(content)).rejects.toThrow('fresh computation');
  });

  it('rejects a rehashed internally consistent false score and summaries', async () => {
    const result = await executePeriodicityRequest(request()), forged = structuredClone(result.record);
    const analysis = forged.fields.analysis.value as unknown as PeriodicityAnalysis;
    analysis.spectrum.values[0] = 1;
    analysis.topPeriods[0].meanScore = 1; analysis.topPeriods[0].maxScore = 1;
    analysis.candidates[0].peakScore = 1;
    const content = await rehash(forged);
    await expect(parsePeriodicityRecord(content)).resolves.toBeDefined();
    await expect(replayPeriodicityRecord(content)).rejects.toThrow('fresh computation');
  });

  it('refuses changed embedded sources, incomplete parameters and incompatible methods', async () => {
    const result = await executePeriodicityRequest(request());
    const changed = structuredClone(result.record);
    (changed.inputs[0].data as { sequence: string }).sequence = 'AAAA';
    await expect(replayPeriodicityRecord(await rehash(changed))).rejects.toThrow('fresh computation');
    const incomplete = structuredClone(result.record); delete incomplete.parameters.stepSize;
    await expect(parsePeriodicityRecord(await rehash(incomplete))).rejects.toThrow('parameters');
    const incompatible = structuredClone(result.record); incompatible.method.version = '2';
    await expect(parsePeriodicityRecord(await rehash(incompatible))).rejects.toThrow('incompatible');
    const forgedSource = structuredClone(result.record); forgedSource.inputs[0].accession = 'another-source';
    await expect(parsePeriodicityRecord(await rehash(forgedSource))).rejects.toThrow('source');
  });

  it('validates bounded source metadata and refuses unknown request fields', () => {
    for (const invalid of [null, { ...request(), other: true }, { ...request(), sequence: '' },
      { ...request(), source: { ...request().source, name: 'bad\nsource' } },
      { ...request(), source: { ...request().source, accession: '' } },
      { ...request(), source: { ...request().source, source: 'demo' } },
      { ...request(), source: { ...request().source, name: 'é'.repeat(1001) } }]) {
      expect(() => validatePeriodicityRequest(invalid)).toThrow();
    }
  });

  it('does not publish a result cancelled while its identities are hashing', async () => {
    const controller = new AbortController();
    const pending = executePeriodicityRequest(request(), controller.signal);
    controller.abort();
    await expect(pending).rejects.toHaveProperty('name', 'AbortError');
    await expect(parsePeriodicityRecord('{}', controller.signal)).rejects.toHaveProperty('name', 'AbortError');
  });
});
