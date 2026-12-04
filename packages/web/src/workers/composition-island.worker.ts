import { executeCompositionIslandRequest, type CompositionIslandMessage, type CompositionIslandRequest } from './CompositionIslandSession';
const scope = self as unknown as { onmessage: ((event: MessageEvent<CompositionIslandRequest>) => void) | null; postMessage(message: CompositionIslandMessage): void };
scope.onmessage = event => {
  scope.postMessage({ kind: 'progress', phase: event.data.kind === 'replay' ? 'Recomputing saved composition and reference evidence' : 'Computing exact GC windows and canonical reference comparisons' });
  void executeCompositionIslandRequest(event.data).then(result => scope.postMessage(result))
    .catch(cause => scope.postMessage({ kind: 'error', message: cause instanceof Error ? cause.message : String(cause) }));
};
