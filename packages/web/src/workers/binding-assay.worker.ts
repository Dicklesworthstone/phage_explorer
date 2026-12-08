import { executeBindingRequest, type BindingRequest, type BindingResponse } from './BindingAssaySession';

const scope = globalThis as unknown as {
  document?: unknown; postMessage?: (response: BindingResponse) => void;
  onmessage?: ((event: { data: BindingRequest }) => void) | null;
};
if (scope.document === undefined && typeof scope.postMessage === 'function') {
  const post = scope.postMessage.bind(scope);
  scope.onmessage = event => {
    void executeBindingRequest(event.data).then(record => post({ type: 'result', record }))
      .catch((cause: unknown) => post({ type: 'error', message: cause instanceof Error ? cause.message : 'Binding computation failed.' }));
  };
}
