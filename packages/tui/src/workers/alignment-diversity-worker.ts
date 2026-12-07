import { parentPort } from 'node:worker_threads';
import { executeAlignmentDiversityJob, type AlignmentDiversityJob } from '../commands/alignment-diversity';
if (!parentPort) throw new Error('alignment-diversity-worker must be run as a worker');
parentPort.on('message', async (job: AlignmentDiversityJob) => {
  try { parentPort?.postMessage({ kind: 'result', result: await executeAlignmentDiversityJob(job) }); }
  catch (cause) { parentPort?.postMessage({ kind: 'error', message: cause instanceof Error ? cause.message : String(cause) }); }
});
