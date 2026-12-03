import { executePeriodicityRequest, replayPeriodicityRecord, type PeriodicityWorkResult } from '../../../core/src/analysis/periodicity';
import type { PeriodicityWorkerRequest, PeriodicityWorkerMessage } from './PeriodicitySession';

export function executePeriodicityWorkerRequest(request: PeriodicityWorkerRequest): Promise<PeriodicityWorkResult> {
  return request?.type === 'analyze' ? executePeriodicityRequest(request.request)
    : request?.type === 'replay' ? replayPeriodicityRecord(request.content)
    : Promise.reject(new Error('Unsupported periodicity worker operation.'));
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof document === 'undefined') {
  self.onmessage = (event: MessageEvent<PeriodicityWorkerRequest>) => {
    void executePeriodicityWorkerRequest(event.data)
      .then(result => self.postMessage({ kind: 'result', result } satisfies PeriodicityWorkerMessage))
      .catch((cause: unknown) => self.postMessage({ kind: 'error', message: cause instanceof Error ? cause.message : 'Periodicity analysis failed.' } satisfies PeriodicityWorkerMessage));
  };
}
