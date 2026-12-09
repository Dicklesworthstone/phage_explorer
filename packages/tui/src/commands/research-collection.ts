/** Transfer portable research snapshots between the browser and native tools. */
import { constants } from 'node:fs';
import { open, link, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  createResearchSnapshot, parseResearchCollection, RESEARCH_COLLECTION_MAX_BYTES, RESEARCH_SNAPSHOT_TYPES,
  researchSnapshotByteLimit, serializeResearchCollection, snapshotMetadata, type ResearchSnapshotKind,
} from '../../../core/src/research-collection';

const usage = `phage-explorer collection list FILE
phage-explorer collection extract FILE --id SNAPSHOT_ID --output NEW_FILE
phage-explorer collection pack SNAPSHOT_JSON --kind KIND --name NAME --output NEW_COLLECTION [--base COLLECTION]
phage-explorer collection kinds

list checks every entry and prints the manifest and snapshot metadata as JSON.
extract writes the exact saved UTF-8 text for one snapshot identifier.
pack creates a browser-importable collection. With --base, it carries every
existing snapshot forward into the new file and adds one new snapshot.
Checks cover file integrity and snapshot format. Open a snapshot in its research
workspace to verify its results. Destinations must be new files.
`;

async function readText(path: string, limit: number): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error('Collection inputs must be regular files.');
    if (info.size > limit) throw new Error('Input exceeds the ' + limit / 1024 / 1024 + ' MiB limit.');
    const bytes = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size) throw new Error('Input size changed while reading. Retry with a stable file.');
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, offset));
  } finally { await file.close(); }
}

// Link a finished private file at the requested path. A failed write or an
// existing destination (including a symlink) cannot publish a partial backup.
async function publish(path: string, content: string): Promise<void> {
  const temp = join(dirname(path), '.phage-collection-' + crypto.randomUUID() + '.tmp');
  const file = await open(temp, 'wx', 0o600);
  try {
    try {
      await file.writeFile(content, 'utf8');
      await file.sync();
    } finally { await file.close(); }
    await link(temp, path);
  } finally { await unlink(temp); }
}

function required(value: string | undefined, key: string): string {
  if (!value) throw new Error('Missing --' + key + '. See collection --help.');
  return value;
}

export async function runCollectionCommand(args: readonly string[], print: (text: string) => void): Promise<void> {
  const [action, ...rest] = args;
  if (!action || action === '--help' || action === '-h') { print(usage); return; }
  if (action === 'kinds' && rest.length === 0) {
    print(JSON.stringify(RESEARCH_SNAPSHOT_TYPES) + '\n');
    return;
  }
  if (action !== 'list' && action !== 'extract' && action !== 'pack') {
    throw new Error('Unknown collection command. See collection --help.');
  }
  const option = { type: 'string' as const };
  const options: Record<string, typeof option> = {
    ...(action === 'extract' ? { id: option } : {}),
    ...(action === 'pack' ? { base: option, kind: option, name: option } : {}),
    ...(action !== 'list' ? { output: option } : {}),
  };
  const { values, positionals, tokens } = parseArgs({ args: rest, allowPositionals: true, tokens: true, options });
  const seen = new Set<string>();
  for (const token of tokens) if (token.kind === 'option') {
    if (seen.has(token.name)) throw new Error('Repeated --' + token.name + '.');
    seen.add(token.name);
  }
  if (positionals.length !== 1 || !positionals[0]) throw new Error('Supply exactly one input file. See collection --help.');
  const input = positionals[0];
  if (action === 'pack') {
    const kind = required(values.kind, 'kind');
    if (!Object.hasOwn(RESEARCH_SNAPSHOT_TYPES, kind)) throw new Error('Unknown snapshot kind. Run collection kinds.');
    const name = required(values.name, 'name'), output = required(values.output, 'output');
    const base = values.base === undefined ? [] :
      (await parseResearchCollection(await readText(required(values.base, 'base'), RESEARCH_COLLECTION_MAX_BYTES))).snapshots;
    const route = kind as ResearchSnapshotKind;
    const snapshot = await createResearchSnapshot(route, name, await readText(input, researchSnapshotByteLimit(route)));
    await publish(output, await serializeResearchCollection([...base, snapshot]));
    print(JSON.stringify(snapshotMetadata(snapshot)) + '\n');
    return;
  }
  const id = action === 'extract' ? required(values.id, 'id') : undefined;
  const output = action === 'extract' ? required(values.output, 'output') : undefined;
  const collection = await parseResearchCollection(await readText(input, RESEARCH_COLLECTION_MAX_BYTES));
  if (action === 'list') {
    print(JSON.stringify({ format: collection.format, version: collection.version, manifestSha256: collection.manifestSha256,
      snapshots: collection.snapshots.map(snapshotMetadata) }) + '\n');
    return;
  }
  const snapshot = collection.snapshots.find(entry => entry.id === id);
  if (!snapshot) throw new Error('No snapshot with that identifier. Run collection list to see snapshot IDs.');
  await publish(output!, snapshot.content);
  print(JSON.stringify(snapshotMetadata(snapshot)) + '\n');
}
