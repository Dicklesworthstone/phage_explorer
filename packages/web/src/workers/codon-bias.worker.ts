import { executeAnnotatedCodonBiasRequest, replayAnnotatedCodonBiasRecord } from '../../../core/src/analysis/codon-bias';
import type { AnnotatedCodonBiasWorkerRequest, AnnotatedCodonBiasWorkerMessage } from './CodonBiasSession';

export function executeAnnotatedCodonBiasWorkerRequest(message: AnnotatedCodonBiasWorkerRequest) {
  if (message?.type === 'analyze') return executeAnnotatedCodonBiasRequest(message.request);
  if (message?.type === 'replay') return replayAnnotatedCodonBiasRecord(message.content);
  return Promise.reject(new Error('Unsupported annotated codon worker request.'));
}
if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  self.onmessage = (event: MessageEvent<AnnotatedCodonBiasWorkerRequest>) => {
    void executeAnnotatedCodonBiasWorkerRequest(event.data)
      .then(result => self.postMessage({ kind: 'result', result } satisfies AnnotatedCodonBiasWorkerMessage))
      .catch((cause: unknown) => self.postMessage({ kind: 'error',
        message: cause instanceof Error ? cause.message : 'Annotated codon analysis failed.' } satisfies AnnotatedCodonBiasWorkerMessage));
  };
}
