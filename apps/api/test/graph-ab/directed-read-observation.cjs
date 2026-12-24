async function observeDirectedRead(observation, signal, read) {
  if (!observation) return read();
  const onAbort = () => {
    observation.failure = 'timeout';
    observation.timeoutSource = 'route-budget';
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();
  try {
    const items = await read();
    if (!signal?.aborted) observation.proved = items;
    return items;
  } catch (error) {
    if (!observation.failure) {
      const neo4jTimeout = /TransactionTimedOut/u.test(error?.code);
      const timedOut =
        neo4jTimeout || /timeout|timed out|deadline/iu.test(error?.message);
      observation.failure = timedOut ? 'timeout' : 'read-failed';
      if (timedOut)
        observation.timeoutSource = neo4jTimeout ? 'neo4j-query' : 'dependency';
    }
    throw error;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

module.exports = { observeDirectedRead };
