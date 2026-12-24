const { AsyncLocalStorage } = require('node:async_hooks');

function observeCacheIdentity(artifacts, rag, kg) {
  const scope = new AsyncLocalStorage();
  const observations = [];
  for (const [pipeline, service] of [
    ['rag', rag],
    ['kg', kg],
  ]) {
    const rebuild = service.rebuildDocument.bind(service);
    service.rebuildDocument = (documentId, version, ...rest) =>
      scope.run({ pipeline, documentId, version }, () =>
        rebuild(documentId, version, ...rest),
      );
  }
  const find = artifacts.find.bind(artifacts);
  artifacts.find = async (key) => {
    const build = scope.getStore();
    try {
      const result = await find(key);
      if (build)
        observations.push({ ...build, key, result: result ? 'hit' : 'miss' });
      return result;
    } catch (error) {
      if (build) observations.push({ ...build, key, result: 'failed' });
      throw error;
    }
  };
  return () => observations.slice();
}

module.exports = { observeCacheIdentity };
