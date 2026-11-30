/** Native transport for the same quantitative plaque EOP producer as the browser. */
import { parentPort } from 'node:worker_threads';
import { executeHostRangePlaqueRequest, type HostRangePlaqueRequest } from '../../../web/src/workers/HostRangePlaqueSession';

if (!parentPort) throw new Error('Plaque EOP worker requires a parent message port.');
const port = parentPort;
port.once('message', (request: HostRangePlaqueRequest) => {
  void executeHostRangePlaqueRequest(request, phase => port.postMessage({ kind: 'progress', phase }))
    .then(result => port.postMessage({ kind: 'result', result }))
    .catch((cause: unknown) => port.postMessage({ kind: 'error', message: cause instanceof Error ? cause.message : 'Plaque EOP computation failed.' }))
    .finally(() => port.close());
});
