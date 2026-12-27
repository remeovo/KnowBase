const assert = require('node:assert/strict');
const { test } = require('node:test');
const { grade } = require('./chart-render-check.cjs');

const expected = {
  month: '2025-06',
  value: 18,
  tolerance: 0.35,
  tail: ['2025-09', '2025-10'],
};
const peak = { month: { month: '2025-06' }, ordinate: { value: 17.8 } };
const tail = {
  from: { month: '2025-09' },
  endpoint: { month: '2025-10' },
  trend: 'approximately-flat',
};

test('scores a complete chart separately from an abstention or a missed fact', () => {
  assert.equal(grade({ status: 'calibrated', peak, tail }, expected), 'match');
  assert.equal(grade({ status: 'partial', peak }, expected), 'missed');
  assert.equal(grade({ status: 'unresolved' }, expected), 'missed');
  assert.equal(grade({ status: 'unresolved' }, null), 'abstained');
});

test('flags any claim on a negative sample or a wrong claim on a positive', () => {
  assert.equal(grade({ status: 'partial', peak }, null), 'wrong');
  assert.equal(grade({ peak, tail }, { ...expected, tail: null }), 'wrong');
  assert.equal(
    grade({ peak, tail }, { ...expected, month: '2025-05' }),
    'wrong',
  );
  assert.equal(grade({ peak, tail }, { ...expected, value: 21 }), 'wrong');
  assert.equal(
    grade({ peak, tail: { ...tail, trend: 'up' } }, expected),
    'wrong',
  );
});
