const assert = require('node:assert/strict');

function boundedGraph(maxTokens = 768, requestMs = 35000) {
  const usage = {
    maxTokens,
    requestMs,
    complete: 0,
    outputLimit: 0,
    timeout: 0,
  };
  return {
    request(options) {
      const body = JSON.parse(options.body);
      assert.equal(body.model, 'qwen2.5:0.5b');
      const timeout = AbortSignal.timeout(requestMs);
      return {
        ...options,
        body: JSON.stringify({
          ...body,
          options: { ...body.options, num_predict: maxTokens },
        }),
        signal: options.signal
          ? AbortSignal.any([options.signal, timeout])
          : timeout,
      };
    },
    wrap(provider, LimitError) {
      const extract = provider.extract.bind(provider);
      provider.extract = async (chunk) => {
        try {
          const result = await extract(chunk);
          usage.complete++;
          return result;
        } catch (error) {
          if (
            error instanceof LimitError &&
            error.message.includes('output limit')
          )
            usage.outputLimit++;
          else if (
            ['TimeoutError', 'GraphExtractionTimeoutError'].includes(
              error?.name,
            )
          )
            usage.timeout++;
          else throw error;
          return { entities: [], relations: [] };
        }
      };
    },
    snapshot: () => ({ ...usage }),
  };
}

module.exports = { boundedGraph };
