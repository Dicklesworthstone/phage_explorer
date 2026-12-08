import { executeAdsorptionRequest, type AdsorptionRequest, type AdsorptionResponse } from './AdsorptionAssaySession';

const scope = globalThis as unknown as {
  document?: unknown; postMessage?: (response: AdsorptionResponse) => void;
  onmessage?: ((event: { data: AdsorptionRequest }) => void) | null;
};
if (scope.document === undefined && typeof scope.postMessage === 'function') {
  const post = scope.postMessage.bind(scope);
  scope.onmessage = event => {
    void executeAdsorptionRequest(event.data).then(record => post({ type: 'result', record }))
      .catch((cause: unknown) => post({ type: 'error', message: cause instanceof Error ? cause.message : 'Adsorption computation failed.' }));
  };
}
