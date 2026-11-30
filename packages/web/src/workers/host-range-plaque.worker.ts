import { executeHostRangePlaqueRequest, type HostRangePlaqueRequest, type HostRangePlaqueMessage } from './HostRangePlaqueSession';

const send = (message: HostRangePlaqueMessage) => self.postMessage(message);
self.onmessage = (event: MessageEvent<HostRangePlaqueRequest>) => {
  void executeHostRangePlaqueRequest(event.data, phase => send({ kind: 'progress', phase }))
    .then(result => send({ kind: 'result', result }))
    .catch((cause: unknown) => send({ kind: 'error', message: cause instanceof Error ? cause.message : 'Plaque EOP analysis failed.' }));
};
