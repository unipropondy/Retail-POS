// JAVITH 22-12-2026,SuMu: Cover touch and explicit lookup prices without opening a live till.
import backend from '../../backend/services/billingCalcService.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { touchRate, nextEntryQty, tenderBlock, fncGetFivCentsRndOf, computePosSummary, priceAfterPercent, priceChangeBase } from '../src/utils/posCalc.ts';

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

// JAVITH 23-12-2026,SuMu: frmPos1.vb subCalcTotal keeps detail savings separate from the bill discount.
test('F11 and bill discounts each reduce the grid once, leaving original retail intact', () => {
  const row = { qty: 1, price: 88, disc: 4.40, amount: 83.60 };
  const sum = computePosSummary([row], 1, { gstType: 'Z' });
  assert.equal(sum.totalValue, 88);
  assert.equal(sum.grossLineTotal, 83.60);
  assert.equal(sum.billDiscount, 1);
  assert.equal(sum.subTotal, 82.60);
  assert.equal(sum.grandTotal, 82.60);
});

// JAVITH 23-12-2026,SuMu: frmPos1.vb 3436-3501, including the signed -6 through -9 refund cases.
test('all cent endings agree with the VB tables for sales and refunds', () => {
  const cases = [
    // Each row holds the expected cents relative to a whole dollar for digits 0 through 9.
    [false, false, false, [0,0,0,5,5,5,5,5,10,10], [0,0,0,-5,-5,-5,-5,-5,-10,-10]],
    [true, false, false, [0,0,0,0,0,0,10,10,10,10], [0,0,0,0,0,0,10,10,10,10]],
    [false, true, false, [0,0,0,0,0,5,5,5,5,5], [0,-5,-5,-5,-5,-5,-10,-10,-10,-10]],
    [true, true, false, [0,0,0,0,0,0,0,0,0,0], [0,-10,-10,-10,-10,-10,-10,-10,-10,-10]],
    [false, false, true, [0,0,0,0,0,5,5,5,5,5], [0,0,0,0,0,-5,-5,-5,-5,-5]],
    [true, false, true, [0,0,0,0,0,0,0,0,0,0], [0,0,0,0,0,0,-6,0,0,0]],
  ];
  for (const [tenCents, roundDown, roundOffAbsorb, sale, refund] of cases) {
    for (let cents = 0; cents < 100; cents++) {
      for (const sign of [1, -1]) {
        const amount = sign * (10600 + cents) / 100;
        const base = sign * (10600 + cents - cents % 10);
        const expected = (base + (sign > 0 ? sale : refund)[cents % 10]) / 100;
        const config = { tenCents, roundDown, roundOffAbsorb, posNetTotRndOff: true };
        for (const round of [fncGetFivCentsRndOf, backend.fncGetFivCentsRndOf]) {
          assert.equal(round(amount, config), expected);
          assert.equal(round(amount, { ...config, posNetTotRndOff: false }), amount);
        }
      }
    }
  }
});

// JAVITH 23-12-2026,SuMu: Preserve the original rate and bill controls outside the selected mode.
test('ordinary touch rates switch for delivery but cartons and chilled specials retain their price', () => {
  const item = { RetailPrice: 88, SellingPrice: 5.50 };
  assert.equal(touchRate(item, false), 88);
  assert.equal(touchRate(item, true), 5.50);
  assert.equal(touchRate({ ...item, CartonBarcode: "CTN" }, true), 88);
  assert.equal(touchRate({ ...item, Chilled: true, ChilledPrice: 75 }, true), 88);
  assert.equal(touchRate({ ...item, SellingPrice: 0 }, true), 88);
});
test('refund continues, exchange resets and tender guards apply to keyboard and direct payment', () => {
  assert.equal(nextEntryQty(true), '-1');
  assert.equal(nextEntryQty(false), '1');
  for (const direct of [true, false]) {
    assert.ok(tenderBlock(10, false, '123', direct));
    assert.ok(tenderBlock(-10, false, '', direct));
    assert.equal(tenderBlock(-10, true, '', direct), '');
    assert.equal(tenderBlock(10, false, '', direct), '');
  }
  assert.ok(tenderBlock(0, false, '', true));
  assert.equal(tenderBlock(0, false, '', false), '');
});
