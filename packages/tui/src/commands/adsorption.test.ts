import { describe, expect, it } from 'bun:test';
import { mkdtemp, readFile, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable, Writable } from 'node:stream';
import { createAdsorptionRecord, createAdsorptionTemplate, type AdsorptionFit } from '../../../core/src/analysis/adsorption-assay';
import { createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { executeAdsorptionJob, parseAdsorptionCommand, runAdsorptionCommand, runAdsorptionJob } from './adsorption';

function capture() { let value = ''; const stream = new Writable({ write(chunk, _encoding, done) { value += chunk.toString(); done(); } }); return { stream, value: () => value }; }
function io(input = '') { const out = capture(), err = capture(); return { stdin: Readable.from([Buffer.from(input)]), stdout: out.stream, stderr: err.stream, output: out.value, errors: err.value }; }
const source = () => '\uFEFF' + JSON.stringify(createAdsorptionTemplate(), null, 2) + '\r\n';

describe('native controlled-adsorption command', () => {
  it('requires explicit supported operations and refuses ignored flags or formats', () => {
    expect(parseAdsorptionCommand([])).toBeNull();
    expect(parseAdsorptionCommand(['fit', '-', '--format', 'tsv', '--output', '-'])).toEqual({ operation: 'fit', input: '-', format: 'tsv', output: undefined });
    for (const args of [['template', 'extra'], ['inspect', '-', '--format', 'tsv'], ['fit'], ['fit', '-', '--seed', '2'],
      ['other', '-'], ['replay', '-', '--format', 'csv'], ['fit', '-', '--output', '']]) expect(() => parseAdsorptionCommand(args)).toThrow();
  });

  it('emits an explicit synthetic template and validates a complete assay without fitting', async () => {
    const template = io(); expect(await runAdsorptionCommand(['template'], template)).toBe(0);
    expect(JSON.parse(template.output())).toEqual(createAdsorptionTemplate());
    const inspect = io(source()); expect(await runAdsorptionCommand(['inspect', '-'], inspect)).toBe(0);
    expect(JSON.parse(inspect.output()).provenance.kind).toBe('synthetic'); expect(inspect.output()).not.toContain('devianceResidual');
  });

  it('fits and replays exact source through actual workers, sharing numerical evidence with core', async () => {
    const streams = io(source()); expect(await runAdsorptionCommand(['fit', '-'], streams)).toBe(0); expect(streams.errors()).toBe('');
    const record = await parseAnalysisRecord(streams.output()), expected = await createAdsorptionRecord(source());
    expect(record.inputs[0].data).toBe(source()); expect(serializeAnalysisRecord(record)).toBe(serializeAnalysisRecord(expected));
    const fit = record.fields.fit.value as unknown as AdsorptionFit;
    expect(Math.abs(fit.backgroundLossPerMin! - Math.LN2 / 10)).toBeLessThan(1e-11);
    expect(Math.abs(fit.adsorptionRateMlPerCellMin! - Math.LN2 / 1e9)).toBeLessThan(1e-19);
    const replay = io(streams.output()); expect(await runAdsorptionCommand(['replay', '-'], replay)).toBe(0);
    expect((await parseAnalysisRecord(replay.output())).resultId).toBe(record.resultId);
    const table = io(streams.output()); expect(await runAdsorptionCommand(['replay', '-', '--format', 'tsv'], table)).toBe(0);
    expect(table.output()).toContain('host_cells_per_mL'); expect(table.output()).toContain('nuisance_rate');
    expect(table.output().split('\n').filter(line => line && !line.startsWith('#'))).toHaveLength(fit.fitted.length + fit.profile.length + 2);
  });

  it('keeps legacy v1 evidence distinct from a corrected v2 refit of the same source', async () => {
    const original = await Bun.file(new URL('../../../core/src/analysis/fixtures/controlled-adsorption-v1.json', import.meta.url)).text();
    const saved = await parseAnalysisRecord(original), replay = io(original);
    expect(await runAdsorptionCommand(['replay', '-'], replay)).toBe(0);
    expect((await parseAnalysisRecord(replay.output())).resultId).toBe(saved.resultId);
    const refit = io(saved.inputs[0].data as string); expect(await runAdsorptionCommand(['fit', '-'], refit)).toBe(0);
    const current = await parseAnalysisRecord(refit.output()); expect(current.method.version).toBe('2');
    expect(current.inputs).toEqual(saved.inputs); expect(current.resultId).not.toBe(saved.resultId);
  });

  it('creates private new output files and never overwrites earlier evidence', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'phage-adsorption-native-')), input = join(folder, 'input.json'), output = join(folder, 'evidence.json');
    await writeFile(input, source());
    const streams = io(); expect(await runAdsorptionCommand(['fit', input, '--output', output], streams)).toBe(0);
    const saved = await readFile(output, 'utf8'); expect((await parseAnalysisRecord(saved)).inputs[0].data).toBe(source());
    expect((await stat(output)).mode & 0o777).toBe(0o600);
    const again = io(); expect(await runAdsorptionCommand(['fit', input, '--output', output], again)).toBe(1);
    expect(again.errors()).toContain('never overwritten'); expect(await readFile(output, 'utf8')).toBe(saved);
  });

  it('rejects malformed measurements, oversized inputs and rehashed false fits without partial output', async () => {
    const original = await createAdsorptionRecord(source());
    (original.fields.fit.value as unknown as AdsorptionFit).backgroundLossPerMin = 7;
    const forged = await createAnalysisRecord({ method: original.method, parameters: original.parameters, fields: original.fields,
      references: original.references, seed: original.seed, inputs: original.inputs.map(({ sha256: _hash, ...input }) => input) });
    const replay = io(serializeAnalysisRecord(forged)); expect(await runAdsorptionCommand(['replay', '-'], replay)).toBe(1); expect(replay.output()).toBe('');
    for (const value of ['{', JSON.stringify({ ...createAdsorptionTemplate(), preReplicationDeclared: false }), 'x'.repeat(1000001)]) {
      const streams = io(value); expect(await runAdsorptionCommand(['fit', '-'], streams)).toBe(1); expect(streams.output()).toBe('');
    }
    const args = io(); expect(await runAdsorptionCommand(['fit', '-', '--format', 'csv'], args)).toBe(2);
    await expect(executeAdsorptionJob({ operation: 'fit', content: source(), ignored: true } as never)).rejects.toThrow('Unsupported');
  });

  it('cancels blocked input and active numerical workers without publishing output', async () => {
    const streams = io(), stdin = new PassThrough(), controller = new AbortController();
    const pending = runAdsorptionCommand(['fit', '-'], { ...streams, stdin, signal: controller.signal });
    await new Promise(resolve => setTimeout(resolve, 0)); controller.abort();
    expect(await pending).toBe(130); expect(streams.output()).toBe(''); expect(stdin.listenerCount('data')).toBe(0);
    const active = new AbortController(), job = runAdsorptionJob({ operation: 'fit', content: source() }, active.signal);
    active.abort(); await expect(job).rejects.toThrow('cancelled');
    await expect(runAdsorptionJob({ operation: 'fit', content: source() }, active.signal)).rejects.toThrow('cancelled');
  });
});
