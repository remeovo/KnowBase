const assert = require('node:assert/strict');

async function captureNeighborhood(read, query, hops, scope) {
  let captured;
  await read(
    {
      session: () => ({
        run(statement, parameters, options) {
          captured = { statement, parameters, options };
          return { records: [] };
        },
        close() {},
      }),
    },
    query,
    hops,
    scope,
  );
  assert.equal(captured.options.timeout, 900);
  return captured;
}

function operators(plan) {
  return plan ? [plan, ...plan.children.flatMap(operators)] : [];
}

async function profileNeighborhood(driver, captured) {
  const { statement, parameters, options } = captured;
  const session = driver.session({ defaultAccessMode: 'READ' });
  const measure = async (prefix, timeout = options.timeout) => {
    const started = performance.now();
    try {
      const { records, summary } = await session.run(
        prefix + statement,
        parameters,
        { timeout },
      );
      const plan = operators(
        summary.hasProfile() ? summary.profile : summary.plan,
      );
      return {
        ms: Math.round(performance.now() - started),
        firstMs: summary.resultAvailableAfter.toNumber(),
        operators: plan.length,
        expands: plan
          .filter(({ operatorType }) =>
            /Expand|Repeat\(Trail\)/.test(operatorType),
          )
          .map(({ operatorType, dbHits }) => [operatorType, dbHits ?? null]),
        indexes: plan
          .filter(({ operatorType }) => /IndexContainsScan/.test(operatorType))
          .map(({ operatorType, arguments: details, dbHits }) => [
            operatorType,
            details.Details,
            dbHits ?? null,
          ]),
        hits: summary.hasProfile()
          ? plan.reduce((sum, { dbHits }) => sum + dbHits, 0)
          : null,
        rows: records.map((record) => record.toObject()),
      };
    } catch (error) {
      return {
        ms: Math.round(performance.now() - started),
        error: error.code ?? error.name,
      };
    }
  };
  try {
    const cold = await measure('');
    const explain = await measure('EXPLAIN ', 10_000);
    const warm = await measure('');
    const profile = await measure('PROFILE ', 10_000);
    return { cold, explain, warm, profile };
  } finally {
    await session.close();
  }
}

module.exports = { captureNeighborhood, profileNeighborhood };
