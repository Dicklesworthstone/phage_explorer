import { parentPort } from 'node:worker_threads';
import { executeAdsorptionJob, type AdsorptionJob, type AdsorptionJobMessage } from '../commands/adsorption';

if (!parentPort) throw new Error('Adsorption worker requires a parent port.');
const port = parentPort;
port.on('message', (job: AdsorptionJob) => {
  void executeAdsorptionJob(job).then(result => port.postMessage({ kind: 'result', result } satisfies AdsorptionJobMessage))
    .catch((cause: unknown) => port.postMessage({ kind: 'error', message: cause instanceof Error ? cause.message : 'Adsorption worker failed.' } satisfies AdsorptionJobMessage));
});
