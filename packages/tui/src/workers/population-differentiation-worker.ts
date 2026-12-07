import { parentPort } from 'node:worker_threads';
import { executePopulationDifferentiationJob, type PopulationDifferentiationJob } from '../commands/population-differentiation';
if (!parentPort) throw new Error('population-differentiation-worker must be run as a worker');
parentPort.on('message', async (job: PopulationDifferentiationJob) => {
  try { parentPort?.postMessage({ kind: 'result', result: await executePopulationDifferentiationJob(job) }); }
  catch (cause) { parentPort?.postMessage({ kind: 'error', message: cause instanceof Error ? cause.message : String(cause) }); }
});
