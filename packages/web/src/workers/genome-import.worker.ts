import { createGff3GenomeInput, decodeGenomeFile, importLocalGenomes, type GenomeInput, type GenomeImportResult } from '../../../core/src/genome-import';

export type GenomeImportRequest = { type: 'decode'; name: string; bytes: ArrayBuffer }
  | { type: 'parse'; input: GenomeInput }
  | { type: 'parse-pair'; annotation: GenomeInput; sequence: GenomeInput };
export type GenomeImportResponse = { type: 'decoded'; input: GenomeInput }
  | { type: 'result'; result: GenomeImportResult };
export type GenomeImportMessage = GenomeImportResponse | { type: 'progress'; completed: number; total: number }
  | { type: 'error'; message: string };

/** Decode gzip and UTF-8 away from the UI thread. Decoding only prepares the
 * original text for review; it neither parses records nor adds them to a store.
 */
export async function executeGenomeImportRequest(request: GenomeImportRequest,
  progress?: (completed: number, total: number) => void): Promise<GenomeImportResponse> {
  if (request.type === 'decode') return { type: 'decoded', input: await decodeGenomeFile(new Uint8Array(request.bytes), request.name) };
  if (request.type === 'parse') return { type: 'result', result: await importLocalGenomes(request.input, progress) };
  if (request.type === 'parse-pair') {
    const input = createGff3GenomeInput(request.annotation, request.sequence);
    return { type: 'result', result: await importLocalGenomes(input, progress) };
  }
  throw new Error('Unsupported genome import operation.');
}

const scope = globalThis as unknown as {
  document?: unknown;
  postMessage?: (response: GenomeImportMessage) => void;
  onmessage?: ((event: { data: GenomeImportRequest }) => void) | null;
};
if (scope.document === undefined && typeof scope.postMessage === 'function') {
  const post = scope.postMessage.bind(scope);
  scope.onmessage = event => {
    void executeGenomeImportRequest(event.data, (completed, total) => post({ type: 'progress', completed, total }))
      .then(post)
      .catch((error: unknown) => post({ type: 'error', message: error instanceof Error ? error.message : 'Genome import failed' }));
  };
}
