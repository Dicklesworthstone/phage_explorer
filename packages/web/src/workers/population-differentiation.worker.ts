import { executePopulationDifferentiationRequest, type PopulationDifferentiationRequest, type PopulationDifferentiationMessage } from './PopulationDifferentiationSession';
const scope = self as unknown as { onmessage: ((event: MessageEvent<PopulationDifferentiationRequest>) => void) | null; postMessage: (message: PopulationDifferentiationMessage) => void };
scope.onmessage = event => {
  void executePopulationDifferentiationRequest(event.data, phase => scope.postMessage({ kind: 'progress', phase })).then(
    value => scope.postMessage({ kind: 'result', value }),
    cause => scope.postMessage({ kind: 'error', message: cause instanceof Error ? cause.message : 'Population comparison failed.' }),
  );
};
