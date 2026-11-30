import { describe, it, expect } from 'bun:test';
import assert from 'node:assert/strict';
import { Readable, Writable, PassThrough } from 'node:stream';
import { mkdtemp, readFile, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { analyzeHostMetabolism, createHostFluxRecord, replayHostFluxRecord, type HostModelInput } from '../../../core/src/analysis/host-metabolism';
import { createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { executeHostMetabolismJob, hostExperimentFailures, parseHostMetabolismCommand, runHostMetabolismCommand, runHostMetabolismJob } from './host-metabolism';
import { replayHostAnnotationRecord } from '../../../core/src/analysis/host-annotation-mapping';
import { executeHostMetabolismRequest } from '../../../web/src/workers/HostMetabolismSession';

const model = (): HostModelInput => ({
  format: 'phage-explorer-host-model', version: 1,
  source: { kind: 'demo', name: 'Analytical two-reaction fixture', version: '1', organism: 'Synthetic', strain: 'None', accession: 'fixture',
    reference: 'One conserved pool, uptake <= 10, sink <= 4: objective is min(10,4).', license: 'Test fixture', fluxUnits: 'arbitrary', objectiveUnits: 'arbitrary' },
  medium: { name: 'Explicit fixture bounds', reference: 'No inferred medium', bounds: [] },
  cobra: { id: 'fixture', metabolites: [{ id: 'a', compartment: 'c' }], reactions: [
    { id: 'uptake', metabolites: { a: 1 }, lower_bound: 0, upper_bound: 10 },
    { id: 'sink', metabolites: { a: -1 }, lower_bound: 0, upper_bound: 4, objective_coefficient: 1 },
  ] },
});
const options = { changes: [{ reactionId: 'sink', lowerBound: 0, upperBound: 8,
  evidence: { kind: 'assumption' as const, reference: 'Analytical fixture', description: 'Raise sink capacity to eight; uptake remains ten.', gene: null } }], variability: ['uptake', 'sink'], objectiveLoss: 0 };
function output() {
  let text = '';
  return { stream: new Writable({ write(chunk, _encoding, done) { text += chunk.toString(); done(); } }), text: () => text };
}
function io(input = '', signal?: AbortSignal) {
  const out = output(), err = output();
  return { stdin: Readable.from([input]), stdout: out.stream, stderr: err.stream, signal, out, err };
}
const direct: typeof runHostMetabolismJob = (job, _signal, progress) => executeHostMetabolismJob(job, progress);

// These are local analytic fixtures; published-reference verification is a separate real-model job.
describe('host metabolism command grammar and shared core', () => {
  it('offers help and distinguishes the only network operation', () => {
    expect(parseHostMetabolismCommand([])).toBeNull();
    expect(parseHostMetabolismCommand(['--help'])).toBeNull();
    expect(parseHostMetabolismCommand(['reference', 'e-coli-core'])?.operation).toBe('reference');
    expect(() => parseHostMetabolismCommand(['reference', 'https://example.com/private'])).toThrow('Unknown');
  });
  it('rejects missing operands, unknown flags, ambiguous stdin and incomplete raw metadata', () => {
    for (const args of [['analyze'], ['inspect','x','--unknown'], ['analyze','-','--params','-'], ['inspect','x','--source','s'], ['inspect','x','--params','p']]) {
      expect(() => parseHostMetabolismCommand(args)).toThrow();
    }
  });
  it('forbids changing saved replay evidence at either boundary', async () => {
    expect(() => parseHostMetabolismCommand(['replay','saved.json','--params','p'])).toThrow('cannot override');
    await expect(executeHostMetabolismJob({ operation: 'replay', input: '{}', parameters: '{}' })).rejects.toThrow('cannot override');
    await expect(executeHostMetabolismJob({ operation: 'reference', input: 'e-coli-core', source: '{}' })).rejects.toThrow('cannot override');
  });
  it('imports raw COBRA with explicit source and medium without changing the model', async () => {
    const original = model();
    const inspected = await executeHostMetabolismJob({ operation: 'inspect', input: JSON.stringify(original.cobra),
      source: JSON.stringify(original.source), medium: JSON.stringify(original.medium) });
    expect(JSON.parse(inspected.content)).toEqual(original);
    expect(inspected.resultId).toBeNull();
    await expect(executeHostMetabolismJob({ operation: 'inspect', input: JSON.stringify(original.cobra) })).rejects.toThrow();
  });
  it('produces the browser core result identity and independent optimum 4 -> 8', async () => {
    const input = model(), expected = await createHostFluxRecord(input, analyzeHostMetabolism(input, options));
    const executed = await executeHostMetabolismJob({ operation: 'analyze', input: JSON.stringify(input), parameters: JSON.stringify(options) });
    expect(executed.resultId).toBe(expected.resultId);
    const replay = await replayHostFluxRecord(executed.content);
    expect(replay.result.baseline.objective).toBe(4);
    expect(replay.result.perturbed?.objective).toBe(8);
    expect(replay.result.objectiveDelta).toBe(4);
    const reopened = await executeHostMetabolismJob({ operation: 'replay', input: executed.content });
    expect(reopened.verified).toBe(true); expect(reopened.resultId).toBe(executed.resultId);
  });
  it('retains primary objectives and independently known minimum total fluxes through native jobs and replay', async () => {
    const created = await runHostMetabolismJob({ operation: 'analyze', input: JSON.stringify(model()),
      parameters: JSON.stringify({ ...options, parsimonious: true }) });
    const replay = await replayHostFluxRecord(created.content);
    expect(replay.record.method.version).toBe('2');
    expect(replay.result.baseline.objective).toBe(4); expect(replay.result.perturbed!.objective).toBe(8);
    expect(replay.result.baseline.parsimonious!.totalAbsoluteFlux).toBeCloseTo(8, 5);
    expect(replay.result.perturbed!.parsimonious!.totalAbsoluteFlux).toBeCloseTo(16, 5);
    expect(replay.result.baseline.parsimonious!.fluxes.source).toBeUndefined();
    expect(replay.result.baseline.parsimonious!.fluxes.uptake).toBeCloseTo(4, 5);
    expect(replay.result.perturbed!.parsimonious!.fluxes.sink).toBeCloseTo(8, 5);
    expect(hostExperimentFailures(replay.record)).toEqual([]);
    const restored = await runHostMetabolismJob({ operation: 'replay', input: created.content });
    expect(restored.verified).toBe(true); expect(restored.resultId).toBe(created.resultId);
  });
  it('preserves infeasibility rather than fabricating an objective', async () => {
    const input = model(); input.medium.bounds = [{ reactionId: 'uptake', lowerBound: 8, upperBound: 10 }];
    const executed = await executeHostMetabolismJob({ operation: 'analyze', input: JSON.stringify(input) });
    const replay = await replayHostFluxRecord(executed.content);
    expect(replay.result.baseline.status).toBe('infeasible');
    expect(replay.result.baseline.objective).toBeNull(); expect(replay.result.objectiveDelta).toBeNull();
  });
  it('rejects tampered result data and malformed or oversized settings', async () => {
    const saved = await executeHostMetabolismJob({ operation: 'analyze', input: JSON.stringify(model()) });
    const changed = JSON.parse(saved.content); changed.fields.baseline.value.objective = 999;
    await expect(executeHostMetabolismJob({ operation: 'replay', input: JSON.stringify(changed) })).rejects.toThrow();
    for (const parameters of ['[]', '{"objectiveLoss":-1}', ' '.repeat(128 * 1024 + 1)]) {
      await expect(executeHostMetabolismJob({ operation: 'analyze', input: JSON.stringify(model()), parameters })).rejects.toThrow();
    }
  });
});

describe('host metabolism terminal publication', () => {
  it('keeps JSON on stdout and progress on stderr for stdin input', async () => {
    const streams = io(JSON.stringify(model()));
    expect(await runHostMetabolismCommand(['analyze','-'], { ...streams, execute: direct })).toBe(0);
    const record = await parseAnalysisRecord(streams.out.text());
    expect(record.method.id).toBe('sourced-host-flux');
    expect(streams.err.text()).toContain('publishing');
    expect(streams.err.text()).not.toContain('Analytical two-reaction fixture');
  });
  it('includes a secondary solver failure in require-optimal while still publishing its complete record', async () => {
    const input = model(), record = await createHostFluxRecord(input, analyzeHostMetabolism(input, { parsimonious: true }));
    // Controlled worker-result failure: this tests CLI status propagation, not the numerical method.
    const baseline = record.fields.baseline.value as Record<string, unknown>;
    const selected = baseline.parsimonious as Record<string, unknown>;
    selected.status = 'iteration_limit'; selected.primaryObjective = null; selected.totalAbsoluteFlux = null;
    selected.fluxes = {}; selected.certificate = null;
    const failed = await createAnalysisRecord({ ...record, inputs: record.inputs.map(({ sha256: _hash, ...row }) => row) });
    expect(hostExperimentFailures(failed)).toEqual(['baseline/parsimonious: iteration_limit']);
    const streams = io(JSON.stringify(input));
    expect(await runHostMetabolismCommand(['analyze','-','--require-optimal'], { ...streams, execute: async () => ({
      content: serializeAnalysisRecord(failed), resultId: failed.resultId, verified: false,
    }) })).toBe(2);
    expect((await parseAnalysisRecord(streams.out.text())).resultId).toBe(failed.resultId);
    expect(streams.err.text()).toContain('baseline/parsimonious: iteration_limit');
    selected.status = 'optimal'; delete baseline.parsimonious;
    expect(() => hostExperimentFailures(record)).toThrow('Missing requested parsimonious');
  });
  it('does not open input or start work when an output already exists', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'host-existing-')), file = join(folder, 'keep.json');
    await writeFile(file, 'keep me', { flag: 'wx' }); let calls = 0;
    const streams = io();
    expect(await runHostMetabolismCommand(['analyze','missing.json','--output',file], { ...streams, execute: async () => { calls++; throw new Error('must not run'); } })).toBe(1);
    expect(calls).toBe(0); expect(await readFile(file, 'utf8')).toBe('keep me'); expect(streams.out.text()).toBe('');
  });
  it('publishes a new file that the browser core can replay', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'host-output-')), file = join(folder, 'analysis.json');
    const streams = io(JSON.stringify(model()));
    expect(await runHostMetabolismCommand(['analyze','-','--output',file], { ...streams, execute: direct })).toBe(0);
    expect(streams.out.text()).toBe('');
    expect((await replayHostFluxRecord(await readFile(file, 'utf8'))).result.baseline.objective).toBe(4);
  });
  it('rejects input links and malformed UTF-8 without publishing', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'host-input-')), file = join(folder, 'bad.json'), link = join(folder, 'link.json');
    await writeFile(file, Buffer.from([0xff]), { flag: 'wx' }); await symlink(file, link);
    for (const input of [file, link, folder]) {
      const streams = io(); expect(await runHostMetabolismCommand(['analyze', input], { ...streams, execute: direct })).toBe(1); expect(streams.out.text()).toBe('');
    }
  });
  it('aborts a pending stdin read without any output', async () => {
    const controller = new AbortController(), streams = io('', controller.signal), stdin = new PassThrough();
    const running = runHostMetabolismCommand(['analyze','-'], { ...streams, stdin, execute: direct });
    controller.abort(); expect(await running).toBe(130); expect(streams.out.text()).toBe('');
  });
  it('does not publish a result if interrupted before the publication point', async () => {
    const controller = new AbortController(), streams = io(JSON.stringify(model()), controller.signal);
    expect(await runHostMetabolismCommand(['analyze','-'], { ...streams, execute: async job => {
      const result = await executeHostMetabolismJob(job); controller.abort(); return result;
    } })).toBe(130);
    expect(streams.out.text()).toBe('');
  });
});

describe('native host-model worker and executable integration', () => {
  it('runs analysis and verified replay on separate real workers', async () => {
    const result = await runHostMetabolismJob({ operation: 'analyze', input: JSON.stringify(model()), parameters: JSON.stringify(options) });
    const replay = await runHostMetabolismJob({ operation: 'replay', input: result.content });
    expect(replay.verified).toBe(true); expect(replay.resultId).toBe(result.resultId);
  });
  it('terminates the actual worker on cancellation after computation starts', async () => {
    const controller = new AbortController(); let started = false;
    const job = runHostMetabolismJob({ operation: 'analyze', input: JSON.stringify(model()), parameters: JSON.stringify(options) }, controller.signal, phase => {
      if (phase === 'computing') { started = true; controller.abort(); }
    });
    await expect(job).rejects.toHaveProperty('name','AbortError'); expect(started).toBe(true);
  });
  it('executes the real main entrypoint without a catalog or terminal', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'host-process-'));
    const entry = resolve(import.meta.dir, '../index.tsx');
    // CI can run this same test against the compiled binary from an unrelated directory.
    const command = process.env.PHAGE_HOST_TEST_BINARY ? [resolve(process.env.PHAGE_HOST_TEST_BINARY)] : [process.execPath, entry];
    const child = Bun.spawn([...command, 'host-metabolism', 'analyze', '-'], { cwd: folder, stdin: new Blob([JSON.stringify(model())]), stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    assert.equal(code, 0, stderr);
    expect((await replayHostFluxRecord(stdout)).result.baseline.objective).toBe(4);
    const saved = await createHostFluxRecord(model(), analyzeHostMetabolism(model(), options));
    const childReplay = Bun.spawn([...command, 'host-metabolism', 'replay', '-'], { cwd: folder, stdin: new Blob([serializeAnalysisRecord(saved)]), stdout: 'pipe', stderr: 'pipe' });
    const [replayed, replayErrors, replayCode] = await Promise.all([new Response(childReplay.stdout).text(), new Response(childReplay.stderr).text(), childReplay.exited]);
    assert.equal(replayCode, 0, replayErrors); expect((await parseAnalysisRecord(replayed)).resultId).toBe(saved.resultId);
  }, 30000);
});

describe('annotation-backed host scenarios across terminal and browser producers', () => {
  const annotationSource = { reference: 'Synthetic private fixture', license: 'CC0' };
  const genbank = { name: 'private.gb', text: 'LOCUS       PRIVATE 9 bp DNA linear\nVERSION     PRIVATE.1\nFEATURES             Location/Qualifiers\n     CDS             1..9\n                     /locus_tag="cds1"\n                     /EC_number="1.1.1.1"\n                     /note="Original input stays local"\nORIGIN\n        1 atgaaataa\n//\n' };
  function host() {
    const input = model();
    (input.cobra as { reactions: Array<Record<string, unknown>> }).reactions[1].annotation = { 'ec-code': '1.1.1.1' };
    return input;
  }
  it('requires complete explicit annotation operands and forbids overrides or ambiguous stdin', () => {
    const base = ['map-annotations', 'model.json', '--genbank', 'x.gb', '--annotation-source', 'source.json'];
    expect(parseHostMetabolismCommand(base)).toMatchObject({ operation: 'map-annotations', genbank: 'x.gb', annotationSource: 'source.json' });
    for (const args of [base.slice(0, 4), [...base, '--params', 'p'], [...base, '--require-optimal'],
      ['annotation-scenario', 'model', '--genbank', 'g', '--annotation-source', 's'],
      ['map-annotations', '-', '--genbank', '-', '--annotation-source', 's'],
      ['replay', 'saved', '--genbank', 'g', '--annotation-source', 's'], ['analyze', 'model', '--genbank', 'g', '--annotation-source', 's']]) {
      expect(() => parseHostMetabolismCommand(args)).toThrow();
    }
  });
  it('maps in a real worker, binds deliberate bounds, and matches browser and terminal replay identities', async () => {
    const input = host(), common = { input: JSON.stringify(input), genbank, annotationSource: JSON.stringify(annotationSource) };
    const mapped = JSON.parse((await runHostMetabolismJob({ operation: 'map-annotations', ...common })).content);
    expect(mapped.rows[0].status).toBe('candidate'); expect(mapped.rows[0].candidates[0].reactionId).toBe('sink');
    const parameters = { choices: [{ mappingId: mapped.rows[0].id, reactionId: 'sink', lowerBound: 0, upperBound: 8,
      assumption: 'Eight-unit hypothetical capacity; not inferred from EC' }], variability: ['sink'], parsimonious: true };
    const executed = await runHostMetabolismJob({ operation: 'annotation-scenario', ...common, parameters: JSON.stringify(parameters) });
    const replay = await replayHostAnnotationRecord(executed.content);
    expect(replay.result.flux.baseline.objective).toBe(4); expect(replay.result.flux.perturbed!.objective).toBe(8);
    expect(hostExperimentFailures(replay.record)).toEqual([]);
    const browser = await executeHostMetabolismRequest({ kind: 'annotation-scenario', input,
      annotations: { format: 'phage-explorer-host-annotations', version: 1, genbank, source: annotationSource }, options: parameters });
    assert.equal(browser.record!.resultId, executed.resultId);
    const reopened = await runHostMetabolismJob({ operation: 'replay', input: executed.content });
    expect(reopened.verified).toBe(true); expect(reopened.resultId).toBe(executed.resultId);
    const browserReplay = await executeHostMetabolismRequest({ kind: 'import', content: executed.content });
    expect(browserReplay.annotation?.input.genbank).toEqual(genbank); assert.equal(browserReplay.record!.resultId, executed.resultId);
  });
  it('preserves non-optimal annotation solver statuses and refuses forged or incomplete jobs', async () => {
    const input = host(), common = { input: JSON.stringify(input), genbank, annotationSource: JSON.stringify(annotationSource) };
    const mapped = JSON.parse((await executeHostMetabolismJob({ operation: 'map-annotations', ...common })).content);
    const parameters = { choices: [{ mappingId: mapped.rows[0].id, reactionId: 'sink', lowerBound: 20, upperBound: 20, assumption: 'Deliberately exceeds supply.' }], parsimonious: true };
    const executed = await executeHostMetabolismJob({ operation: 'annotation-scenario', ...common, parameters: JSON.stringify(parameters) });
    expect(hostExperimentFailures(await parseAnalysisRecord(executed.content))).toEqual(['annotation scenario: infeasible']);
    await expect(executeHostMetabolismJob({ operation: 'map-annotations', input: JSON.stringify(input) })).rejects.toThrow(/require original GenBank/);
    await expect(executeHostMetabolismJob({ operation: 'annotation-scenario', ...common })).rejects.toThrow(/explicit capacity/);
    await expect(executeHostMetabolismJob({ operation: 'replay', input: executed.content, genbank })).rejects.toThrow(/cannot override/);
    await expect(executeHostMetabolismJob({ operation: 'analyze', ...common })).rejects.toThrow(/require a mapping/);
  });
  it('executes map, hypothesis and replay through the real CLI with private files and no catalog', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'host-annotation-cli-')), input = host();
    const modelFile = join(folder, 'model.json'), geneFile = join(folder, genbank.name), sourceFile = join(folder, 'source.json'), settingsFile = join(folder, 'params.json');
    await writeFile(modelFile, JSON.stringify(input), { flag: 'wx' }); await writeFile(geneFile, genbank.text, { flag: 'wx' });
    await writeFile(sourceFile, JSON.stringify(annotationSource), { flag: 'wx' });
    const command = process.env.PHAGE_HOST_TEST_BINARY ? [resolve(process.env.PHAGE_HOST_TEST_BINARY)] : [process.execPath, resolve(import.meta.dir, '../index.tsx')];
    const invoke = async (args: string[], stdin?: string) => {
      const child = Bun.spawn([...command, 'host-metabolism', ...args], { cwd: folder, stdin: stdin === undefined ? 'ignore' : new Blob([stdin]), stdout: 'pipe', stderr: 'pipe' });
      const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      assert.equal(code, 0, stderr); return stdout;
    };
    const operands = [modelFile, '--genbank', geneFile, '--annotation-source', sourceFile];
    const mapped = JSON.parse(await invoke(['map-annotations', ...operands]));
    await writeFile(settingsFile, JSON.stringify({ choices: [{ mappingId: mapped.rows[0].id, reactionId: 'sink', lowerBound: 0, upperBound: 8, assumption: 'Explicit CLI hypothesis' }] }), { flag: 'wx' });
    const saved = await invoke(['annotation-scenario', ...operands, '--params', settingsFile, '--require-optimal']);
    expect((await replayHostAnnotationRecord(saved)).result.flux.perturbed!.objective).toBe(8);
    expect((await parseAnalysisRecord(await invoke(['replay', '-', '--require-optimal'], saved))).resultId).toBe((await parseAnalysisRecord(saved)).resultId);
  }, 30000);
});
