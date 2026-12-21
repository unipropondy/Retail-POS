// JAVITH 19-12-2026,SuMu: Simulate slow temp-sale responses and verify that every tap is counted once.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createCartMutationQueue, previewTouchRows } = require('../../frontend/src/utils/cartMutationQueue.ts');

test('ten identical touches during one slow write use two requests and preserve all ten units', async () => {
  const queue = createCartMutationQueue();
  const writes = [];
  let finishFirst;
  const firstResponse = new Promise((resolve) => { finishFirst = resolve; });
  const send = async (qty) => {
    writes.push(qty);
    if (writes.length === 1) await firstResponse;
  };
  const requests = [queue.enqueue('juice', send)];
  await Promise.resolve();
  for (let tap = 2; tap <= 10; tap++) requests.push(queue.enqueue('juice', send));
  assert.deepEqual(writes, [1]);
  assert.equal(queue.pending(), 10);
  finishFirst();
  await Promise.all(requests);
  assert.deepEqual(writes, [1, 9]);
  assert.equal(queue.pending(), 0);
});

test('grid preview is immediate, never doubles a confirmed tap and drops rejected quantities', () => {
  const tap = { code: 'JUICE', description: 'Juice', price: 3, uom: 'PCS' };
  const taps = Array(10).fill(tap);
  const first = [{ ...tap, id: '4', itemType: 'NORMAL', qty: 1, disc: 0, amount: 3 }];
  assert.equal(previewTouchRows([], taps)[0].qty, 10);
  assert.equal(previewTouchRows(first, taps.slice(1))[0].qty, 10);
  assert.equal(first[0].qty, 1);
  assert.equal(previewTouchRows(first, [])[0].qty, 1);
  assert.equal(previewTouchRows([{ ...first[0], itemType: 'CARTON' }], [tap]).length, 2);
});

test('different products, scans and separate weighted lines preserve their order across a rejected batch', async () => {
  const queue = createCartMutationQueue();
  const writes = [];
  const append = (key) => queue.enqueue(key, async (count) => {
    writes.push([key, count]);
    if (key === 'low-stock') throw new Error('Insufficient stock');
  });
  const result = await Promise.allSettled(['juice', 'low-stock', 'low-stock', null, null, 'juice'].map(append));
  assert.deepEqual(writes, [['juice', 1], ['low-stock', 2], [null, 1], [null, 1], ['juice', 1]]);
  assert.equal(result.filter((item) => item.status === 'rejected').length, 2);
  assert.equal(queue.pending(), 0);
});
