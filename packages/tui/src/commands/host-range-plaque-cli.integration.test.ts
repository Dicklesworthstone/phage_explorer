import { it } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, copyFile, rename, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { executableBuildOptions, executableCompileArgs } from '../../../../scripts/build';
import { parseAnalysisRecord, serializeAnalysisRecord } from '../../../core/src/analysis-result';
import { createPlaqueEopTemplate } from '../../../core/src/analysis/host-range-evidence';
import { executeHostRangePlaqueRequest } from '../../../web/src/workers/HostRangePlaqueSession';

const directory = () => mkdtemp(join(tmpdir(), 'phage-plaque-eop-entry-'));
async function run(args: string[], cwd: string, input = '', isolated = false) {
  const child = Bun.spawn(args, { cwd, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
    ...(isolated ? { env: { ...process.env, PATH: cwd, NODE_PATH: '', NODE_OPTIONS: '' } } : {}) });
  const timer = setTimeout(() => child.kill('SIGKILL'), 90000);
  try {
    child.stdin.write(input); child.stdin.end();
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { code, stdout, stderr };
  } finally { clearTimeout(timer); }
}

it('routes native EOP before catalog or terminal initialization from an unrelated directory', async () => {
  const cwd = await directory(), entry = fileURLToPath(new URL('../index.tsx', import.meta.url));
  const first = await run([process.execPath, entry, 'host-range', 'eop', 'analyze', '-'], cwd, JSON.stringify(createPlaqueEopTemplate()));
  assert.equal(first.code, 0, first.stderr); await parseAnalysisRecord(first.stdout);
  const replay = await run([process.execPath, entry, 'host-range', 'eop', 'replay', '-'], cwd, first.stdout);
  assert.equal(replay.code, 0, replay.stderr); assert.equal(replay.stdout, first.stdout);
  const invalid = await run([process.execPath, entry, 'host-range', 'eop', 'replay', '-', '--metadata', 'override.json'], cwd);
  assert.equal(invalid.code, 2); assert.equal(invalid.stdout, '');
  assert(!invalid.stderr.includes('database not found')); assert(!invalid.stderr.includes('raw mode'));
}, 30000);

it('retains quantitative host-range workers, source identity and complete TSV in a relocated production executable', async () => {
  const staging = await directory(), cwd = await directory(), retained = await directory();
  const bundled = await Bun.build(executableBuildOptions(staging));
  assert.equal(bundled.success, true, bundled.logs.map(String).join('\n'));
  const name = process.platform === 'win32' ? 'phage-explorer.exe' : 'phage-explorer';
  const compiled = await run([process.execPath, ...executableCompileArgs(staging, join(staging, name)).slice(1)], staging);
  assert.equal(compiled.code, 0, compiled.stderr);
  const binary = join(cwd, name); await copyFile(join(staging, name), binary);
  await rename(staging, join(retained, 'build-artifacts'));
  const help = await run([binary, 'host-range', 'eop', '--help'], cwd, '', true);
  assert.equal(help.code, 0, help.stderr); assert.match(help.stdout, /--metadata METADATA_JSON/);
  const input = createPlaqueEopTemplate();
  const analysis = await run([binary, 'host-range', 'eop', 'analyze', '-'], cwd, JSON.stringify(input), true);
  assert.equal(analysis.code, 0, analysis.stderr);
  const record = await parseAnalysisRecord(analysis.stdout);
  assert.equal(record.method.id, 'plaque-count-eop'); assert.equal(record.fields.eop.kind, 'demo');
  const browser = await executeHostRangePlaqueRequest({ kind: 'analyze', input });
  assert.equal(serializeAnalysisRecord(record), serializeAnalysisRecord(browser.record!));
  const replay = await run([binary, 'host-range', 'eop', 'replay', '-'], cwd, analysis.stdout, true);
  assert.equal(replay.code, 0, replay.stderr); assert.equal(replay.stdout, analysis.stdout);
  for (const section of ['comparisons', 'plates'] as const) {
    const tsv = await run([binary, 'host-range', 'eop', 'replay', '-', '--format', 'tsv', '--section', section], cwd, analysis.stdout, true);
    assert.equal(tsv.code, 0, tsv.stderr); assert.equal(tsv.stdout, browser.tables![section]);
  }
  assert.deepEqual(await readdir(cwd), [name]);
}, 120000);
