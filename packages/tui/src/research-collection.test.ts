import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { runCollectionCommand } from './commands/research-collection';
import { parseResearchCollection } from '../../core/src/research-collection';

const hash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const format = 'phage-explorer-research-collection';
const id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const content = '\uFEFF { "version": 1, "format": "phage-explorer-analysis", "note": "Δ" }\r\n';

// Freeze the v1 wire contract independently of the new shared writer.
function backup() {
  const info = { id, version: 1, kind: 'experiment', name: 'Archived file', createdAt: 123,
    bytes: Buffer.byteLength(content), sha256: hash('experiment\n' + content) };
  return { format, version: 1, snapshots: [{ ...info, content }],
    manifestSha256: hash(JSON.stringify({ format, version: 1, snapshots: [info] })) };
}
async function run(args: string[]) {
  let out = '';
  await runCollectionCommand(args, text => { out += text; });
  return JSON.parse(out);
}

test('native launcher lists a browser backup, and extraction preserves its exact bytes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'research-collection-'));
  const source = join(dir, 'browser.json'), dest = join(dir, 'original.json');
  await writeFile(source, JSON.stringify(backup()));
  const launcher = resolve(import.meta.dir, 'index.tsx');
  const child = Bun.spawn([process.execPath, launcher, 'collection', 'list', source], {
    cwd: dir, stdout: 'pipe', stderr: 'pipe',
    env: { ...process.env, PHAGE_EXPLORER_DB_PATH: join(dir, 'missing-catalog') },
  });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
  const list = JSON.parse(stdout);
  expect(list.manifestSha256).toBe(backup().manifestSha256);
  expect(list.snapshots.map((entry: { id: string }) => entry.id)).toEqual([id]);
  expect(list.snapshots[0]).not.toHaveProperty('content');
  await run(['extract', source, '--id', id, '--output', dest]);
  expect(await readFile(dest)).toEqual(Buffer.from(content));
  await expect(run(['extract', source, '--id', id, '--output', dest])).rejects.toThrow();
  expect(await readFile(dest)).toEqual(Buffer.from(content));
});

test('pack writes a browser-compatible collection and preserves every base snapshot', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'research-pack-'));
  const source = join(dir, 'draft.json'), base = join(dir, 'base.json'), dest = join(dir, 'transfer.json');
  const body = '{ "format": "phage-explorer-command-plan", "version": 1, "name": "Draft", "context": { "bundle": null }, "commands": [] }\n';
  await writeFile(source, body);
  const first = await run(['pack', source, '--kind', 'command-plan', '--name', 'My draft', '--output', base]);
  const firstText = await readFile(base, 'utf8');
  await writeFile(source, content);
  const next = await run(['pack', source, '--kind', 'experiment', '--name', 'Saved original', '--base', base, '--output', dest]);
  const restored = await parseResearchCollection(await readFile(dest, 'utf8'));
  expect(restored.snapshots).toHaveLength(2);
  expect(restored.snapshots.find(entry => entry.id === first.id)).toEqual({ ...first, content: body });
  expect(restored.snapshots.find(entry => entry.id === next.id)).toEqual({ ...next, content });
  expect(await readFile(base, 'utf8')).toBe(firstText);
});

test('an invalid collection, wrong panel or existing output cannot publish an extraction or a replacement', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'research-damaged-'));
  const source = join(dir, 'browser.json'), dest = join(dir, 'saved.json');
  const tampered = backup();
  tampered.snapshots[0].content = tampered.snapshots[0].content.replace('Δ', 'Ψ');
  await writeFile(source, JSON.stringify(tampered));
  await expect(run(['extract', source, '--id', id, '--output', dest])).rejects.toThrow(/checksum/);
  await expect(stat(dest)).rejects.toThrow();
  await writeFile(source, content);
  await expect(run(['pack', source, '--kind', 'genomes', '--name', 'wrong', '--output', dest])).rejects.toThrow();
  await expect(stat(dest)).rejects.toThrow();
  await writeFile(dest, 'original output');
  await expect(run(['pack', source, '--kind', 'experiment', '--name', 'valid', '--output', dest])).rejects.toThrow();
  expect(await readFile(dest, 'utf8')).toBe('original output');
});
