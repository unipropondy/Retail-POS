// JAVITH 23-12-2026,SuMu: DB=NEW review against frmPos1.vb txtInventoryCode_Leave, subDisplayHeader. Keep app-specific integration separate.
// JAVITH 21-12-2026,SuMu: frmPos1.vb subDisplayHeader calls fncGetQtyByItem. Preserve branch isolation and distinguish unknown from zero.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { branchOnHand } = require('../../frontend/src/utils/stockDisplay.ts');

const data = { success: true, inventoryCode: ' sku ',
  locations: [{ LocationCode: 'North ', QtyOnHand: -9 }, { LocationCode: 'south', QtyOnHand: 12.5 }] };

test('stock display uses only the selected branch and preserves signed and fractional stock', () => {
  assert.equal(branchOnHand(data, 'SKU', 'north'), -9);
  assert.equal(branchOnHand(data, 'SKU', ' SOUTH'), 12.5);
  assert.equal(branchOnHand(data, 'SKU', 'West'), 0);
  assert.equal(branchOnHand({ ...data, locations: [] }, 'SKU', 'north'), 0);
});

test('stock display rejects another item, missing scope and failed or malformed responses', () => {
  assert.equal(branchOnHand(data, 'different', 'north'), undefined);
  assert.equal(branchOnHand(data, 'SKU', ''), undefined);
  assert.equal(branchOnHand({ ...data, success: false }, 'SKU', 'north'), undefined);
  assert.equal(branchOnHand({ ...data, locations: [{ LocationCode: 'north', QtyOnHand: null }] }, 'SKU', 'north'), undefined);
});
