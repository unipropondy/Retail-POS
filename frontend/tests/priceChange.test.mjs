// JAVITH 22-12-2026,SuMu: Cover touch and explicit lookup prices without opening a live till.
import test from 'node:test';
import assert from 'node:assert/strict';
import { priceAfterPercent, priceChangeBase } from '../src/utils/posCalc.ts';

test('F11 uses the displayed retail price and rounds half cents once', () => {
  for (const [RetailPrice, expected] of [[86.50, 82.18], [6.60, 6.27], [88, 83.60], [0.70, 0.67]]) {
    const base = priceChangeBase({ RetailPrice, SellingPrice: 5.50 });
    assert.equal(priceAfterPercent(base, 5), expected);
  }
  assert.equal(priceAfterPercent(86.50, 2.5), 84.34);
  assert.equal(priceChangeBase({ RetailPrice: 86.50, SellingPrice: 5.50 }, 80), 80);
  assert.equal(priceChangeBase({ SellingPrice: 5.50 }), 5.50);
  assert.equal(priceChangeBase({ RetailPrice: 0, SellingPrice: 5.50 }), 0);
});
