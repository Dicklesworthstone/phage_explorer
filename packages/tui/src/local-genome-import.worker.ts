import { parentPort, workerData } from 'node:worker_threads';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename } from 'node:path';
import { createGff3GenomeInput, decodeGenomeFile, importLocalGenomes, GENOME_IMPORT_LIMITS, type GenomeInput, type GenomeImportResult } from '../../core/src/genome-import';

/** No shell expansion or catalog access. A growing file cannot exceed the byte limit. */
async function readTerminalGenomeSource(path: string): Promise<GenomeInput> {
  if (typeof path !== 'string' || !path || /[\u0000-\u001f\u007f-\u009f]/.test(path)) throw new Error('Provide a local file path without control characters.');
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  let input: GenomeInput;
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error('Genome input must be a regular file, not a directory, pipe or device.');
    if (stat.size > GENOME_IMPORT_LIMITS.bytes) throw new Error('Genome input exceeds 10 MiB.');
    const bytes = Buffer.alloc(GENOME_IMPORT_LIMITS.bytes + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > GENOME_IMPORT_LIMITS.bytes) throw new Error('Genome input exceeds 10 MiB.');
    input = await decodeGenomeFile(bytes.subarray(0, offset), basename(path));
  } finally { await file.close(); }
  return input;
}

export async function readTerminalGenomeFile(path: string): Promise<GenomeImportResult> {
  return importLocalGenomes(await readTerminalGenomeSource(path));
}

/** Read only the two explicitly supplied paths; GFF3 directives never fetch files. */
export async function readTerminalGenomePair(annotationPath: string, sequencePath: string): Promise<GenomeImportResult> {
  const annotation = await readTerminalGenomeSource(annotationPath);
  const sequence = await readTerminalGenomeSource(sequencePath);
  return importLocalGenomes(createGff3GenomeInput(annotation, sequence));
}

/** Workflow sources are already in memory; never interpret them as file paths. */
export async function readTerminalGenomeBundle(content: string): Promise<GenomeImportResult> {
  if (typeof content !== 'string' || content.length > GENOME_IMPORT_LIMITS.bytes
    || new TextEncoder().encode(content).length > GENOME_IMPORT_LIMITS.bytes) throw new Error('Genome bundle exceeds 10 MiB.');
  const envelope: unknown = JSON.parse(content);
  if (!envelope || typeof envelope !== 'object' || !('format' in envelope)
    || envelope.format !== 'phage-explorer-local-genomes') throw new Error('Expected a portable local genome bundle.');
  return importLocalGenomes({ name: 'workflow-genomes.json', text: content });
}

if (parentPort) {
  const port = parentPort;
  const fromBundle = workerData && typeof workerData === 'object' && Object.keys(workerData).join('|') === 'content';
  const fromPair = workerData && typeof workerData === 'object' && Object.keys(workerData).sort().join('|') === 'annotationPath|sequencePath';
  void (fromBundle ? readTerminalGenomeBundle(workerData.content)
    : fromPair ? readTerminalGenomePair(workerData.annotationPath, workerData.sequencePath) : readTerminalGenomeFile(workerData?.path))
    .then(result => port.postMessage({ kind: 'result', result }))
    .catch((cause: unknown) => port.postMessage({ kind: 'error', message: cause instanceof Error ? cause.message : 'Genome import failed.' }));
}
