import { RecallUnavailable } from '../rag/recall-unavailable';

const RECALL_TIMEOUT_MS = 5000;

export async function withRecallDeadline<T>(
  recall: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const failure = new RecallUnavailable(new Error('Recall timed out'));
      reject(failure);
      controller.abort(failure);
    }, RECALL_TIMEOUT_MS);
  });
  try {
    return await Promise.race([deadline, recall(controller.signal)]);
  } finally {
    clearTimeout(timer);
  }
}
