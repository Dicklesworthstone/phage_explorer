import { executeNonBDNARequest, replayNonBDNARecord } from '../../../core/src/analysis/non-b-dna';
import type { NonBDNAWorkerRequest, NonBDNAWorkerMessage } from './NonBDNASession';

self.onmessage = (event: MessageEvent<NonBDNAWorkerRequest>) => {
  const request = event.data;
  const operation = request?.type === 'analyze' ? executeNonBDNARequest(request.request)
    : request?.type === 'replay' ? replayNonBDNARecord(request.content)
      : Promise.reject(new Error('Unsupported non-B DNA worker operation.'));
  void operation.then(result => self.postMessage({ kind: 'result', result } satisfies NonBDNAWorkerMessage))
    .catch((cause: unknown) => self.postMessage({ kind: 'error',
      message: cause instanceof Error ? cause.message : 'Non-B DNA analysis failed.' } satisfies NonBDNAWorkerMessage));
};
