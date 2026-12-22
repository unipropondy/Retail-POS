// JAVITH 22-12-2026,SuMu: Run released items through the real promotion pass with no external SQL.
const test = require('node:test');
const assert = require('node:assert/strict');
const { heldPricing, releasedPricing } = require('../services/holdPricing');
const { recalculateCartPromotions } = require('../services/promotionService');
const pool = { request: () => ({ input() { return this; }, query: async () => ({ recordset: [] }) }) };

test('5% price change survives repeated holds beside the same full-price SKU', async () => {
  for (const qty of [1, 2]) {
    const base = { code: '227003', qty, price: 88, charge: 88, disc: 0 };
    let cart = [base, { ...base, charge: 83.6, isPriceChanged: true, disc: 4.4 * qty }];
    for (let pass = 0; pass < 2; pass++) {
      const restored = cart.map(item => {
        const saved = heldPricing(item, 90);
        return { code: item.code, qty, ...releasedPricing({
          Price: saved.price, RetailPrice: saved.retailPrice, Remarks: saved.remarks,
          Discount: item.disc, TaxPerc: 9,
        }) };
      });
      cart = await recalculateCartPromotions(pool, restored, 'TEST', { gstType: 'I' });
      assert.deepEqual(cart.map(i => [i.price, i.charge, i.disc, i.amount]), [
        [88, 88, 0, 88 * qty], [88, 83.6, 4.4 * qty, 83.6 * qty],
      ]);
    }
  }
});

test('regular promotions remain recalculable and cartons retain exact charge', () => {
  const promo = releasedPricing({ RetailPrice: 88, Price: 80, Discount: 8 });
  assert.equal(promo.isPriceChanged, false);
  assert.equal(promo.manualDisc, undefined);
  const carton = releasedPricing({ Remarks: '[POS:CARTON]', Price: 1.67, TotalValue: 10, Qty: 6, Discount: 1 });
  assert.equal(carton.charge, 10 / 6);
  assert.equal(carton.manualDisc, 1);
});
