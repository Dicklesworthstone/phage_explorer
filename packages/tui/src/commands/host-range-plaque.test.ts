import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable, PassThrough } from 'node:stream';
import {
  parseHostRangePlaqueCommand, parseHostRangePlaqueCommandInput, runHostRangePlaqueCommand,
  readHostRangePlaqueInput, type HostRangePlaqueCommandIO,
} from './host-range-plaque';
import { executeHostRangePlaqueRequest } from '../../../web/src/workers/HostRangePlaqueSession';
import { createAnalysisRecord, parseAnalysisRecord, serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { validatePlaqueEopInput, type PlaqueEopInput, type PlaqueEopResult } from '../../../core/src/analysis/host-range-evidence';

function fixture(): PlaqueEopInput {
  return {
    format: 'phage-explorer-plaque-eop-input', version: 1, title: 'PRIVATE_EOP_ARITHMETIC',
    provenance: { kind: 'user-supplied', source: 'Artificial arithmetic fixture', reference: null, license: 'CC0' },
    csv: [
      'plate_id,phage_id,batch_id,condition,host_id,plaque_count,dilution_fraction,volume_ml',
      'r1,P,stock,condition,Reference,30,0.001,0.1',
      'r2,P,stock,condition,Reference,30,0.001,0.1',
      't1,P,stock,condition,Target,15,0.0001,0.1',
      'z1,P,stock,condition,Zero,0,0.001,0.1',
      'c1,P,stock,condition,DeadControl,0,0.001,0.1',
      'other,P,other-stock,condition,Target,1000,0.001,0.1',
    ].join('\n'),
    comparisons: ['Target', 'Zero', 'Missing'].map(hostId => ({
      phageId: 'P', batchId: 'stock', condition: 'condition', hostId, referenceHostId: 'Reference',
    })).concat([{ phageId: 'P', batchId: 'stock', condition: 'condition', hostId: 'Target', referenceHostId: 'DeadControl' }]),
    options: { confidenceLevel: 0.95 },
  };
}

const directory = () => mkdtemp(join(tmpdir(), 'phage-plaque-eop-'));
const missing = async (path: string) => assert.equal(await lstat(path).then(() => false, cause => cause.code === 'ENOENT'), true);
function capture() {
  let result = '';
  const stream = new Writable({ write(chunk, _encoding, done) { result += chunk.toString(); done(); } });
  return { stream, text: () => result };
}
function io(text = JSON.stringify(fixture()), factory?: HostRangePlaqueCommandIO['factory']) {
  const out = capture(), err = capture();
  return { stdin: Readable.from([Buffer.from(text)]), stdout: out.stream, stderr: err.stream,
    output: out.text, errors: err.text, factory };
}

describe('native quantitative host-range command', () => {
  it('requires explicit input and rejects replay, table, timeout and attribution overrides', () => {
    assert.equal(parseHostRangePlaqueCommand([]), null); assert.equal(parseHostRangePlaqueCommand(['--help']), null);
    assert.deepEqual(parseHostRangePlaqueCommand(['analyze', '-', '--output', '-']),
      { operation: 'analyze', input: '-', format: 'json', section: 'comparisons', timeoutMs: 300000 });
    assert.equal(parseHostRangePlaqueCommand(['replay', 'saved.json', '--format', 'tsv', '--section', 'plates'])!.section, 'plates');
    for (const args of [
      ['unknown', 'x'], ['analyze'], ['analyze', 'x', 'extra'], ['analyze', 'x', '--metadata', '-'],
      ['replay', 'x', '--metadata', 'source.json'], ['replay', 'x', '--confidence-level', '0.95'],
      ['inspect', 'x', '--format', 'tsv'], ['analyze', 'x', '--section', 'plates'],
      ['analyze', 'x', '--format', 'csv'], ['analyze', 'x', '--format', 'tsv', '--section', 'partial'],
      ['analyze', 'x', '--timeout-ms', '0'], ['analyze', 'x', '--timeout-ms', '1e3'],
      ['analyze', 'x', '--timeout-ms', '3600001'], ['analyze', 'x', '--output', 'a', '--output', 'b'],
      ['inspect', 'x', '--output', 'bad\npath'],
    ]) assert.throws(() => parseHostRangePlaqueCommand(args), args.join(' '));
  });

  it('inspects complete canonical input without accepting saved output as raw plates', async () => {
    const streams = io();
    assert.equal(await runHostRangePlaqueCommand(['inspect', '-'], streams), 0, streams.errors());
    assert.deepEqual(JSON.parse(streams.output()), validatePlaqueEopInput(fixture()));
    const computed = await executeHostRangePlaqueRequest({ kind: 'analyze', input: fixture() });
    const wrong = io(serializeAnalysisRecord(computed.record!));
    assert.equal(await runHostRangePlaqueCommand(['inspect', '-'], wrong), 1); assert.equal(wrong.output(), '');
  });

  it('matches browser evidence and freshly verifies the same input in real native workers', async () => {
    const streams = io();
    assert.equal(await runHostRangePlaqueCommand(['analyze', '-'], streams), 0, streams.errors());
    const record = await parseAnalysisRecord(streams.output()), result = record.fields.eop.value as unknown as PlaqueEopResult;
    const target = result.comparisons.find(row => row.hostId === 'Target' && row.referenceHostId === 'Reference')!;
    assert(Math.abs(target.eop! - 5) < 1e-12);
    const zero = result.comparisons.find(row => row.hostId === 'Zero')!;
    assert.equal(zero.eop, 0); assert(zero.interval && zero.interval.upper > 0);
    assert.equal(result.comparisons.find(row => row.hostId === 'Missing')!.eop, null);
    assert.equal(result.comparisons.find(row => row.referenceHostId === 'DeadControl')!.eop, null);
    const browser = await executeHostRangePlaqueRequest({ kind: 'analyze', input: fixture() });
    assert.equal(serializeAnalysisRecord(record), serializeAnalysisRecord(browser.record!));
    assert(!streams.errors().includes('PRIVATE_'));
    const replay = io(streams.output());
    assert.equal(await runHostRangePlaqueCommand(['replay', '-'], replay), 0, replay.errors());
    assert.equal(replay.output(), streams.output());
  });

  it('imports ordinary CSV with explicit metadata and exports every comparison and plate', async () => {
    const { csv, ...metadata } = fixture();
    assert.deepEqual(parseHostRangePlaqueCommandInput(csv, JSON.stringify(metadata)), validatePlaqueEopInput(fixture()));
    assert.throws(() => parseHostRangePlaqueCommandInput(csv));
    assert.throws(() => parseHostRangePlaqueCommandInput(csv, JSON.stringify(fixture())), /without a csv field/);
    const dir = await directory(), metadataPath = join(dir, 'metadata.json'); await writeFile(metadataPath, JSON.stringify(metadata));
    for (const [section, count] of [['comparisons', 4], ['plates', 6]] as const) {
      const streams = io(csv);
      assert.equal(await runHostRangePlaqueCommand(['analyze', '-', '--metadata', metadataPath, '--format', 'tsv', '--section', section], streams), 0, streams.errors());
      const lines = streams.output().trimEnd().split('\n').filter(row => !row.startsWith('#'));
      assert.equal(lines.length, count + 1);
      if (section === 'comparisons') { assert(streams.output().includes('missing-target')); assert(streams.output().includes('zero-reference')); }
      else assert(streams.output().includes('other'));
    }
  });

  it('rejects altered evidence before publishing and preserves existing output paths', async () => {
    const first = await executeHostRangePlaqueRequest({ kind: 'analyze', input: fixture() });
    const forged = structuredClone(first.record!);
    (forged.fields.eop.value as unknown as PlaqueEopResult).comparisons[0].eop = 999;
    const changed = await createAnalysisRecord(forged);
    const dir = await directory(), output = join(dir, 'never-published.json'), streams = io(serializeAnalysisRecord(changed));
    assert.equal(await runHostRangePlaqueCommand(['replay', '-', '--output', output], streams), 1);
    assert.equal(streams.output(), ''); await missing(output);
    const existing = join(dir, 'existing.json'); await writeFile(existing, 'KEEP');
    assert.equal(await runHostRangePlaqueCommand(['analyze', '-', '--output', existing], io()), 1);
    assert.equal(await readFile(existing, 'utf8'), 'KEEP');
    const invalid = join(dir, 'invalid.json'); await writeFile(invalid, Buffer.from([0xc3, 0x28]));
    await assert.rejects(readHostRangePlaqueInput(invalid, new AbortController().signal));
    await assert.rejects(readHostRangePlaqueInput(dir, new AbortController().signal), /regular UTF-8/);
    const accepted = join(dir, 'private.json'), good = io();
    assert.equal(await runHostRangePlaqueCommand(['analyze', '-', '--output', accepted], good), 0, good.errors());
    if (process.platform !== 'win32') assert.equal((await lstat(accepted)).mode & 0o777, 0o600);
    await parseAnalysisRecord(await readFile(accepted, 'utf8'));
  });

  it('cancels stalled reads and terminates timed-out owned workers before publication', async () => {
    const input = new PassThrough(), controller = new AbortController(); let started = 0;
    const streams = io(undefined, () => { started++; throw new Error('Must not start'); });
    const pending = runHostRangePlaqueCommand(['analyze', '-'], { ...streams, stdin: input, signal: controller.signal });
    input.write('{'); controller.abort();
    assert.equal(await pending, 130); assert.equal(started, 0); assert.equal(streams.output(), ''); assert.equal(input.listenerCount('data'), 0);
    let terminated = false;
    const stalled = io(undefined, () => ({ onmessage: null, onerror: null, onmessageerror: null,
      postMessage() {}, terminate() { terminated = true; } }));
    const output = join(await directory(), 'timeout.json');
    assert.equal(await runHostRangePlaqueCommand(['analyze', '-', '--timeout-ms', '100', '--output', output], stalled), 124);
    assert(terminated); assert.equal(stalled.output(), ''); await missing(output);
  });

});
