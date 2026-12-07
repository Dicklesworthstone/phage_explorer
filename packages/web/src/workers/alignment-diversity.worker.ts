import { executeAlignmentDiversityRequest, type AlignmentDiversityRequest, type AlignmentDiversityMessage } from './AlignmentDiversitySession';
const scope = self as unknown as { onmessage: ((event: MessageEvent<AlignmentDiversityRequest>) => void) | null; postMessage: (message: AlignmentDiversityMessage) => void };
scope.onmessage = event => {
  void executeAlignmentDiversityRequest(event.data, phase => scope.postMessage({ kind: 'progress', phase })).then(
    value => scope.postMessage({ kind: 'result', value }),
    cause => scope.postMessage({ kind: 'error', message: cause instanceof Error ? cause.message : 'Aligned diversity failed.' }),
  );
};
