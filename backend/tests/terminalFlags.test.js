const assert = require('node:assert/strict');
const { test } = require('node:test');
const { terminalFlag } = require('../services/terminalFlags');

test('NEW terminal flags accept SQL bits and trimmed legacy text', () => {
  for (const value of [1, true, '1 ', 'True', ' y ']) assert.equal(terminalFlag(value), true);
  for (const value of [0, false, '0 ', 'False', 'N', '', null, undefined]) assert.equal(terminalFlag(value), false);
});
