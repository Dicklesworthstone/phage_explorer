import { describe, expect, it } from 'bun:test';
import { mkdtemp, readFile, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable, Writable } from 'node:stream';
import { createBindingRecord, createBindingTemplate, type BindingFit } from '../../../core/src/analysis/equilibrium-binding';
import { parseAnalysisRecord, serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { readAbundanceFile, readAbundanceStdin } from './abundance';
import { parseBindingCommand, runBindingCommand } from './binding';

function capture() { let value = ''; const stream = new Writable({ write(chunk, _encoding, done) { value += chunk.toString(); done(); } }); return { stream, value: () => value }; }
function io(input = '') { const out = capture(), err = capture(); return { stdin: Readable.from([Buffer.from(input)]),
  stdout: out.stream, stderr: err.stream, output: out.value, errors: err.value }; }
const source = () => '\uFEFF' + JSON.stringify(createBindingTemplate(), null, 2) + '\r\n';

describe('native measured equilibrium-binding command', () => {
  it('parses explicit operations and rejects unsupported or silently ignored arguments', () => {
    expect(parseBindingCommand([])).toBeNull();
    expect(parseBindingCommand(['fit', '-', '--format', 'tsv', '--output', '-'])).toEqual({ operation: 'fit', input: '-', format: 'tsv', output: undefined });
    for (const args of [['template', 'extra'], ['inspect', 'input', '--format', 'tsv'], ['fit'], ['other', '-'], ['fit', '-', '--seed', '1'], ['fit', '-', '--output', '']]) {
      expect(() => parseBindingCommand(args)).toThrow();
    }
  });

  it('emits an explicit synthetic template and validates complete input without fitting', async () => {
    const template = io(); expect(await runBindingCommand(['template'], template)).toBe(0);
    expect(JSON.parse(template.output())).toEqual(createBindingTemplate());
    const inspect = io(source()); expect(await runBindingCommand(['inspect', '-'], inspect)).toBe(0);
    expect(JSON.parse(inspect.output()).provenance.kind).toBe('synthetic'); expect(inspect.output()).not.toContain('bestWithinBounds');
  });

  it('fits stdin, retains BOM and source bytes, and independently agrees with shared core', async () => {
    const streams = io(source()); expect(await runBindingCommand(['fit', '-'], streams)).toBe(0); expect(streams.errors()).toBe('');
    const record = await parseAnalysisRecord(streams.output()), expected = await createBindingRecord(source());
    expect(record.inputs[0].data).toBe(source()); expect(serializeAnalysisRecord(record)).toBe(serializeAnalysisRecord(expected));
    const fit = record.fields.fit.value as unknown as BindingFit; expect(fit.kdNm!).toBeCloseTo(5, 7);
    const replay = io(streams.output()); expect(await runBindingCommand(['replay', '-'], replay)).toBe(0);
    expect((await parseAnalysisRecord(replay.output())).resultId).toBe(record.resultId);
    const table = io(streams.output()); expect(await runBindingCommand(['replay', '-', '--format', 'tsv'], table)).toBe(0);
    expect(table.output()).toContain('profile_Kd_nM'); expect(table.output().includes('"lowerStatus":"crossed"')).toBe(true);
    expect(table.output().split('\n').filter(line => line && !line.startsWith('#')).length).toBe(fit.fitted.length + fit.profile.length + 2);
  });

  it('reads regular files with optional BOM preservation and creates private non-overwriting outputs', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'phage-binding-native-'));
    const input = join(directory, 'input.json'), output = join(directory, 'evidence.json');
    await writeFile(input, source());
    expect(await readAbundanceFile(input, 1000000)).toBe(source().slice(1));
    expect(await readAbundanceFile(input, 1000000, undefined, true)).toBe(source());
    expect(await readAbundanceStdin(Readable.from([Buffer.from(source())]), 1000000)).toBe(source().slice(1));
    const streams = io(); expect(await runBindingCommand(['fit', input, '--output', output], streams)).toBe(0);
    const saved = await readFile(output, 'utf8'); expect((await parseAnalysisRecord(saved)).inputs[0].data).toBe(source());
    expect((await stat(output)).mode & 0o777).toBe(0o600);
    const again = io(); expect(await runBindingCommand(['fit', input, '--output', output], again)).toBe(1);
    expect(again.errors()).toContain('never overwritten'); expect(await readFile(output, 'utf8')).toBe(saved);
  });

  it('fails malformed model and oversized stdin with no partial output', async () => {
    const bad = { ...createBindingTemplate(), concentrationUnits: 'uM' };
    for (const input of [JSON.stringify(bad), '{', 'x'.repeat(1000001)]) {
      const streams = io(input); expect(await runBindingCommand(['fit', '-'], streams)).toBe(1);
      expect(streams.output()).toBe(''); expect(streams.errors().length).toBeGreaterThan(0);
    }
    const args = io(); expect(await runBindingCommand(['fit', '-', '--format', 'csv'], args)).toBe(2);
  });

  it('cancels blocked stdin and returns the interrupt code without publishing output', async () => {
    const streams = io(), stdin = new PassThrough(), controller = new AbortController();
    const pending = runBindingCommand(['fit', '-'], { ...streams, stdin, signal: controller.signal });
    await new Promise(resolve => setTimeout(resolve, 0)); controller.abort();
    expect(await pending).toBe(130); expect(streams.output()).toBe(''); expect(streams.errors()).toContain('cancelled');
    expect(stdin.listenerCount('data')).toBe(0);
  });
});
