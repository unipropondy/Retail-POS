// JAVITH 19-12-2026,SuMu: Exercise DB=NEW inventory routes with mocked SQL. No database or device connection is opened.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const Module = require('node:module');

function inventoryFixture(options = {}) {
  const master = {
    InventoryCode: 'SKU1', Description: 'Canned drink', UOM: 'PCS', RetailPrice: 2,
    Department: 'FOOD', Category: 'DRINK', Brand: 'DRINK', OutputTax: 0, NonTaxItem: true,
    InActive: false, Discontinued: false, AllowNegativeStock: false, ...options.master,
  };
  const requests = [];
  const handlers = new Map();
  const inventoryRoute = require.resolve('../routes/inventory');
  const cartRoute = require.resolve('../routes/cartRoutes');
  const posItem = require.resolve('../services/posItemService');
  const location = require.resolve('../services/locationService');
  const promotion = require.resolve('../services/promotionService');
  const scoped = [inventoryRoute, cartRoute, posItem, location, promotion];
  const pool = { request: () => new Request() };
  const sql = new Proxy({}, { get: (_obj, name) => () => name });

  class Request {
    constructor() { this.values = {}; }
    input(name, _type, value) { this.values[name] = value; return this; }
    async execute(name) { requests.push({ name, values: { ...this.values } }); return { recordset: [] }; }
    async query(text) {
      requests.push({ text, values: { ...this.values } });
      let rows = [];
      if (/FROM tblmaTerminal/i.test(text)) rows = [{ LocationCode: 'BRANCH2' }];
      else if (/FROM tblInventoryTSList/i.test(text)) rows = [];
      else if (/FROM tblInventoryCartonBarcode/i.test(text) && this.values.inputCode === 'CARTON6') {
        rows = [{ InventoryCode: 'SKU1', CartonBarcode: 'CARTON6', CartonUOM: 'CTN', CartonRetailPrice: 10,
          CartonQty: options.missingConversion ? null : 6 }];
      } else if (/FROM tblInventoryBarcode/i.test(text) && this.values.inputCode === 'BAR1') rows = [master];
      else if (/FROM tblInventoryStock/i.test(text)) rows = [{ QtyOnHand: this.values.loc === 'BRANCH2' ? (options.stock ?? 30) : 1000 }];
      else if (/AS InCartQty/i.test(text)) rows = [{ InCartQty: options.inCartQty || 0 }];
      else if (/SELECT TOP 1\s+ts.TempID/i.test(text) && options.row) rows = [options.row];
      else if (/FROM tblInventory\s/i.test(text) && (this.values.code || this.values.inputCode)?.toUpperCase() === master.InventoryCode) rows = [master];
      else if (/INSERT INTO tblTempSales/i.test(text)) rows = [{ TempID: 42 }];
      // JAVITH 21-12-2026,SuMu: Model separate SQL result sets for voucher and line matching.
      if (/AS IsVoucherItem\s+FROM tblTempSales/i.test(text)) {
        rows = options.voucher ? [{ IsVoucherItem: true }] : [];
        return { recordset: rows, recordsets: [rows, options.match ? [options.match] : []] };
      }
      // JAVITH 21-12-2026,SuMu: Direct misses yield an empty first result before the barcode or carton rows.
      if (this.values.inputCode) return { recordsets: this.values.inputCode === master.InventoryCode ? [rows] : [[], rows] };
      return { recordset: rows };
    }
  }

  const original = Module._load;
  Module._load = function (name, parent, isMain) {
    if (scoped.includes(parent?.filename) && name === '../config/db') return { sql, getPool: async () => pool };
    if ([inventoryRoute, cartRoute].includes(parent?.filename)) {
      if (name === 'express') return { Router: () => new Proxy({}, {
        get(_target, method) { return (path, handler) => handlers.set(`${method} ${path}`, handler); },
      }) };
      if (name === '../config/configService') return {
        get: (key) => key === 'WeighingScale' ? options.weighingScale : undefined,
        getNumber: () => 0,
      };
      if (name === '../services/scaleService') return {
        readConfiguredWeight: async () => {
          requests.push({ name: 'read-scale' });
          return options.scaleReading || { success: false, message: 'Scale disconnected.' };
        },
      };
      if (name === '../services/paramService') return { loadCompanyBillingConfig: async () => ({ gstType: 'Z', locationCode: 'COMPANY', allowNegativeStock: false }) };
      // JAVITH 22-12-2026,SuMu: Supply a signed-in cashier limit for the mock F11 sale only.
      if (name === '../services/cashierLimits' && options.priceLimit) return {
        ...original.call(this, name, parent, isMain),
        loadCashierLimits: async () => ({ maxPriceChangeAllowed: options.priceLimit }),
      };
      if (name === '../services/salesmanService') return { resolveSalesmanValue: async () => ({ salesman: 'CASH01' }) };
      if (name === '../services/tempCartSyncService') return {
        writeAndReadCart: async (req, statement) => ({ result: await req.query(statement) }),
        recalculateAndSyncTempCart: async (_pool, term, extras) => {
          requests.push({ name: 'recalculate', values: { term, ...extras } });
          return { cartItems: [], summary: {} };
        },
      };
    }
    return original.call(this, name, parent, isMain);
  };
  let posItemService;
  try {
    for (const file of scoped) delete require.cache[file];
    posItemService = require(posItem);
    require(inventoryRoute);
    require(cartRoute);
  } finally {
    Module._load = original;
  }
  const session = { terminalCode: 'TILL2', locationCode: 'STALE', salesman: 'CASH01', salesmanCode: 'CASH01' };
  return {
    requests, pool, posItemService,
    async call(path, body = {}, method = 'post') {
      const res = { code: 200, status(code) { this.code = code; return this; }, json(data) { this.body = data; } };
      await handlers.get(`${method} ${path}`)({ body: { ...session, ...body }, query: { ...session, ...body } }, res);
      return res;
    },
  };
}

test('touch catalog filters inactive, discontinued and protected BCRS items for the configured branch', async () => {
  const fx = inventoryFixture();
  assert.equal((await fx.call('/touch-items', {}, 'get')).code, 200);
  const query = fx.requests.find((r) => /FROM tblInventoryTSList/.test(r.text));
  assert.equal(query.values.loc, 'BRANCH2');
  assert.match(query.text, /ISNULL\(inv\.InActive, 0\) = 0/);
  assert.match(query.text, /ISNULL\(inv\.Discontinued, 0\) = 0/);
  assert.match(query.text, /<> 'BCRS DEPOSIT'/);
});

test('touch, lookup and direct scan reject the same blocked item before any cart write', async () => {
  for (const [master, errorCode] of [[{ InActive: true }, 'ITEM_INACTIVE'],
    [{ Discontinued: true }, 'ITEM_DISCONTINUED'], [{ Description: 'BCRS DEPOSIT' }, 'BCRS_DEPOSIT_DIRECT']]) {
    const fx = inventoryFixture({ master });
    for (const [path, body] of [['/temp-sales/add', { inventoryCode: 'SKU1' }],
      ['/lookup', { rawCode: 'SKU1' }], ['/direct-sku', { skuCode: 'SKU1' }]]) {
      const res = await fx.call(path, body);
      assert.equal(res.code, 400, path);
      assert.equal(res.body.errorCode, errorCode, path);
    }
    assert.ok(!fx.requests.some((r) => /INSERT INTO tblTempSales/i.test(r.text)));
  }
});

test('touch cart checks the configured branch and includes quantities already split across the cart', async () => {
  const fx = inventoryFixture({ stock: 5, inCartQty: 4 });
  const res = await fx.call('/temp-sales/add', { inventoryCode: 'SKU1', qty: 2 });
  assert.equal(res.code, 400);
  assert.match(res.body.message, /Available stock: 5/);
  assert.equal(fx.requests.find((r) => /FROM tblInventoryStock/i.test(r.text)).values.loc, 'BRANCH2');
  assert.ok(!fx.requests.some((r) => /INSERT INTO tblTempSales/i.test(r.text)));
});

// JAVITH 19-12-2026,SuMu: Retain separate tap acceptance at the stock boundary while keeping manual quantities atomic.
test('only rapid unit taps accept the remaining whole branch stock', async () => {
  const fx = inventoryFixture({ stock: 5, inCartQty: 3 });
  const body = { inventoryCode: 'SKU1', qty: 6 };
  assert.equal((await fx.call('/temp-sales/add', body)).code, 400);
  const added = await fx.call('/temp-sales/add', { ...body, repeatedTaps: true });
  assert.equal(added.code, 201);
  assert.equal(added.body.rejectedTaps, 4);
  assert.equal(added.body.qty, 2);
  assert.equal(fx.requests.find((r) => /INSERT INTO tblTempSales/.test(r.text)).values.qty, 2);
});

test('quantity increase counts other lines for the same item at the till', async () => {
  const fx = inventoryFixture({ stock: 5, inCartQty: 5, row: { TempID: 1, InventoryCode: 'SKU1',
    Description: 'Canned drink', Price: 2, Qty: 2, UOM: 'PCS' } });
  const res = await fx.call('/temp-sales/update-qty', { tempId: 1, exactQty: 3 });
  assert.equal(res.code, 400);
  assert.match(res.body.message, /Available stock: 5/);
  assert.equal(fx.requests.find((r) => /FROM tblInventoryStock/i.test(r.text)).values.loc, 'BRANCH2');
  assert.ok(!fx.requests.some((r) => /UPDATE tblTempSales/i.test(r.text)));
});

// JAVITH 22-12-2026,SuMu: F11 must leave the cart untouched until the cashier confirms the discounted price.
test('F11 preview then 5% off adds one unit once and still checks stock', async () => {
  for (const stock of [1, 0]) {
    const fx = inventoryFixture({ stock, master: { RetailPrice: 88 }, priceLimit: 10 });
    const preview = await fx.call('/direct-sku', { skuCode: 'SKU1', previewPriceChange: true });
    assert.equal(preview.body.requiresPricePrompt, true);
    assert.equal(preview.body.item.Price, 88);
    const writes = () => fx.requests.filter(r => /(?:INSERT INTO|UPDATE|DELETE FROM) tblTempSales/i.test(r.text));
    assert.equal(writes().length, 0);
    const sale = await fx.call('/direct-sku', { skuCode: 'SKU1', overridePrice: 83.60 });
    assert.equal(writes().length, stock);
    if (!stock) assert.equal(sale.body.errorCode, 'NEGATIVE_STOCK_NOT_ALLOWED');
    else {
      assert.equal(sale.code, 200);
      const { qty, disc, amount } = writes()[0].values;
      assert.deepEqual([qty, disc, amount], [1, 4.4, 83.6]);
    }
  }
});

// JAVITH 22-12-2026,SuMu: Manual and direct barcode lookups must agree with the retail-based touch price.
test('F11 uses retail when the selling price differs and posts a balanced 5% line', async () => {
  for (const [retail, charge, discount] of [[86.50, 82.18, 4.32], [6.60, 6.27, 0.33]]) {
    const fx = inventoryFixture({ master: { RetailPrice: retail, SellingPrice: 5.50 }, priceLimit: 10 });
    const manual = await fx.call('/lookup', { rawCode: 'BAR1' });
    assert.equal(manual.body.price, retail);
    for (const skuCode of ['SKU1', 'BAR1']) {
      const preview = await fx.call('/direct-sku', { skuCode, previewPriceChange: true });
      assert.equal(preview.body.item.Price, retail);
    }
    const sale = await fx.call('/direct-sku', { skuCode: 'SKU1', overridePrice: charge });
    assert.equal(sale.code, 200);
    const inserts = fx.requests.filter(r => /INSERT INTO tblTempSales/i.test(r.text));
    assert.equal(inserts.length, 1);
    const row = inserts[0].values;
    assert.deepEqual([row.price, row.charge, row.disc, row.amount], [retail, charge, discount, charge]);
  }
});

test('carton lookup and direct sale use base units and keep the exact carton total', async () => {
  const fx = inventoryFixture();
  const lookup = await fx.call('/lookup', { rawCode: '2*CARTON6' });
  assert.equal(lookup.code, 200);
  assert.equal(lookup.body.item.Qty, 12);
  assert.equal(lookup.body.item.CartonQty, 6);
  assert.equal(lookup.body.item.UOM, 'PCS');
  assert.equal(lookup.body.item.Price, 10 / 6);
  const conversion = fx.requests.find((r) => /FROM tblInventoryCartonBarcode/.test(r.text));
  assert.match(conversion.text, /UomCode = C\.UOM AND BaseUomCode = I\.UOM/);
  assert.equal((await fx.call('/direct-sku', { skuCode: '2*CARTON6' })).code, 200);
  const inserted = fx.requests.find((r) => /INSERT INTO tblTempSales/.test(r.text));
  assert.equal(inserted.values.qty, 12);
  assert.equal(inserted.values.price, 1.67);
  assert.equal(inserted.values.amount, 20);
  assert.equal(inserted.values.itemType, 'CARTON');
});

test('manual carton entry retains base-unit quantity and cannot silently accept a missing conversion', async () => {
  const fx = inventoryFixture();
  const added = await fx.call('/temp-sales/add', { inventoryCode: 'SKU1', cartonBarcode: 'CARTON6', qty: 6, overridePrice: 1.67 });
  assert.equal(added.code, 201);
  const inserted = fx.requests.find((r) => /INSERT INTO tblTempSales/.test(r.text));
  assert.equal(inserted.values.qty, 6);
  assert.equal(inserted.values.amount, 10);
  assert.equal(inserted.values.itemType, 'CARTON');
  const missing = inventoryFixture({ missingConversion: true });
  const response = await missing.call('/direct-sku', { skuCode: 'CARTON6' });
  assert.equal(response.code, 400);
  assert.equal(response.body.errorCode, 'CARTON_CONVERSION_REQUIRED');
  assert.ok(!missing.requests.some((r) => /INSERT INTO tblTempSales/i.test(r.text)));
});

test('cart promotion recalculation preserves a precise carton extension after refresh', async () => {
  const fx = inventoryFixture();
  const { recalculateCartPromotions } = require('../services/promotionService');
  const [line] = await recalculateCartPromotions(fx.pool, [{ code: 'SKU1', qty: 6, price: 1.67,
    amount: 10, disc: 0, itemType: 'CARTON' }], 'BRANCH2', { gstType: 'Z' });
  assert.equal(line.qty, 6);
  assert.equal(line.amount, 10);
});

// JAVITH 19-12-2026,SuMu: Keep cross-item promotion updates while avoiding SQL writes to unchanged cart rows.
test('promotion sync skips unchanged lines and still updates another affected SKU', async () => {
  const fx = inventoryFixture();
  const { batchUpdateTempSalesPromotions } = require('../services/promotionService');
  const first = { id: '1', code: 'A', price: 2, disc: 0, amount: 2, gst: 0, gstPrec: 0 };
  const second = { ...first, id: '2', code: 'B' };
  const stored = { Price: 2, Discount: 0, NetDiscount: 0, Amount: 2, GstPrec: 0, GST: 0, DiscountPriceCode: '' };
  const rows = new Map([['1', { ...stored, PromoName: 'A' }], ['2', { ...stored, PromoName: 'B' }]]);
  await batchUpdateTempSalesPromotions(fx.pool, [first, second], rows);
  assert.equal(fx.requests.length, 0);
  await batchUpdateTempSalesPromotions(fx.pool, [first, { ...second, disc: 1, amount: 1 }], rows);
  assert.equal(fx.requests.length, 1);
  assert.equal(fx.requests[0].values.tId_0, 2);
  assert.equal(fx.requests[0].values.tId_1, undefined);
});

// JAVITH 19-12-2026,SuMu: Exercise counter weighing while keeping stock checks and cart writes in the existing routes.
test('SKU lookup and Auto scan use live KG weight for branch stock and cart amount', async () => {
  const fx = inventoryFixture({
    master: { UOM: 'KG', RetailPrice: 8 }, stock: 0.5, weighingScale: 1,
    scaleReading: { success: true, weight: 0.375 },
  });
  const lookup = await fx.call('/lookup', { rawCode: 'SKU1', readScale: true });
  assert.equal(lookup.code, 200);
  assert.equal(lookup.body.item.Qty, 0.375);
  assert.equal(lookup.body.isLiveWeight, true);
  assert.equal(lookup.body.isWeighingScale, false);
  assert.ok(!fx.requests.some((r) => /INSERT INTO tblTempSales/i.test(r.text)));

  const added = await fx.call('/direct-sku', { skuCode: 'SKU1', readScale: true });
  assert.equal(added.code, 200);
  assert.equal(added.body.item.Qty, 0.375);
  const inserted = fx.requests.find((r) => /INSERT INTO tblTempSales/i.test(r.text));
  assert.equal(inserted.values.qty, 0.375);
  assert.equal(inserted.values.amount, 3);
  assert.equal(inserted.values.itemType, 'NORMAL');
});

test('missing, disabled and empty scales require manual KG weight before any cart write', async () => {
  for (const options of [
    { weighingScale: 1 },
    { weighingScale: 1, scaleReading: { success: true, weight: 0 } },
    { weighingScale: 0 },
  ]) {
    const fx = inventoryFixture({ master: { UOM: 'KG', OpenItem: true }, ...options });
    const lookup = await fx.call('/lookup', { rawCode: 'SKU1', readScale: true });
    const scan = await fx.call('/direct-sku', { skuCode: 'SKU1', readScale: true });
    for (const res of [lookup, scan]) {
      assert.equal(res.code, 200);
      assert.equal(res.body.requiresWeightInput, true);
      assert.equal(res.body.item.OpenItem, true);
      assert.equal(res.body.item.Qty, undefined);
    }
    assert.equal(fx.requests.filter((r) => r.name === 'read-scale').length, options.weighingScale ? 2 : 0);
    assert.ok(!fx.requests.some((r) => /INSERT INTO tblTempSales/i.test(r.text)));
  }
});

test('printed scale labels, quantity prefixes and explicit KG quantities bypass serial polling', async () => {
  const fx = inventoryFixture({ master: { InventoryCode: '12345', UOM: 'KG', RetailPrice: 8 }, weighingScale: 1 });
  for (const [body, qty, amount] of [
    [{ skuCode: '20' + '12345' + '00250' + '00300' + '0', readScale: true }, 0.3, 2.5],
    [{ skuCode: '0.5*12345', readScale: true }, 0.5, 4],
    [{ skuCode: '12345', qty: 0.25, readScale: false }, 0.25, 2],
  ]) {
    const sale = await fx.call('/direct-sku', body);
    assert.equal(sale.code, 200);
    assert.equal(sale.body.item.Qty, qty);
    const inserted = fx.requests.filter((r) => /INSERT INTO tblTempSales/i.test(r.text)).at(-1);
    assert.equal(inserted.values.amount, amount);
  }
  assert.ok(!fx.requests.some((r) => r.name === 'read-scale'));
});

// JAVITH 21-12-2026,SuMu: Verify the fast path still rejects mixed vouchers and merges the same normal line.
test('combined reads preserve voucher rejection and the matched line quantity', async () => {
  const master = { AllowNegativeStock: true };
  const blocked = inventoryFixture({ master, voucher: true });
  assert.equal((await blocked.call('/temp-sales/add', { inventoryCode: 'SKU1' })).code, 400);
  assert.ok(!blocked.requests.some(r => /(?:INSERT INTO|UPDATE) tblTempSales/.test(r.text)));
  const fx = inventoryFixture({ master, match: { TempID: 7, Qty: 3, Price: 2 } });
  const result = await fx.call('/temp-sales/add', { inventoryCode: 'SKU1', qty: 5, repeatedTaps: true });
  assert.equal(result.body.qty, 8);
  assert.equal(result.body.tempId, 7);
  assert.ok(fx.requests.some(r => /AS IsVoucherItem[\s\S]*ORDER BY TempID DESC/.test(r.text)));
});

// JAVITH 21-12-2026,SuMu: Verify post-write reads keep the inserted ID, summary discount and linked deposit ordering.
test('cart snapshot uses the last two result sets and waits for BCRS on linked items', async () => {
  const { writeAndReadCart } = require('../services/tempCartSyncService');
  const writes = [];
  const req = {
    input(name, type, value) { assert.equal(value, 'TILL2'); },
    async query(text) {
      writes.push(text);
      return { recordsets: [[{ TempID: 7 }], [{ Qty: 8 }], [{ Discount: 2 }]] };
    },
  };
  const saved = await writeAndReadCart(req, 'lineWrite', 'TILL2', false);
  assert.deepEqual(saved.snapshot, { rows: [{ Qty: 8 }], summary: { Discount: 2 } });
  assert.match(writes[0], /^lineWrite;[\s\S]+FROM tblTempSales ts[\s\S]+FROM tblTempSalesSummary/);
  const linked = await writeAndReadCart(req, 'linkedWrite', 'TILL2', true);
  assert.equal(linked.snapshot, undefined);
  assert.equal(writes[1], 'linkedWrite');
});

// JAVITH 21-12-2026,SuMu: Strict branch stock must reject zero availability before any add or quantity edit.
test('zero branch stock rejects single taps, rapid batches, manual adds and exact increases', async () => {
  const fx = inventoryFixture({ stock: 0, row: { TempID: 1, InventoryCode: 'SKU1',
    Description: 'Canned drink', Price: 2, Qty: 1, UOM: 'PCS', ItemType: 'NORMAL' } });
  for (const body of [{ qty: 1 }, { qty: 12, repeatedTaps: true }, { qty: 3 }]) {
    const res = await fx.call('/temp-sales/add', { inventoryCode: 'SKU1', ...body });
    assert.equal(res.code, 400);
    assert.match(res.body.message, /Available stock: 0/);
  }
  const edit = await fx.call('/temp-sales/update-qty', { tempId: 1, exactQty: 4 });
  assert.equal(edit.code, 400);
  assert.match(edit.body.message, /Available stock: 0/);
  assert.ok(!fx.requests.some(r => /(?:INSERT INTO|UPDATE) tblTempSales/i.test(r.text)));
});

// JAVITH 21-12-2026,SuMu: Preserve live branch reads while removing the second standalone master lookup.
test('direct and barcode lookup use one master batch and still check stock', async () => {
  for (const rawCode of ['SKU1', 'BAR1']) {
    const fx = inventoryFixture();
    const result = await fx.call('/lookup', { rawCode });
    assert.equal(result.code, 200);
    assert.equal(result.body.item.InventoryCode, 'SKU1');
    assert.equal(fx.requests.filter(r => /FROM tblInventory\s/i.test(r.text)).length, 1);
    assert.ok(fx.requests.some(r => /FROM tblInventoryStock/i.test(r.text)));
  }
  const missing = await inventoryFixture().call('/lookup', { rawCode: 'UNKNOWN' });
  assert.equal(missing.code, 404);
});

// JAVITH 23-12-2026,SuMu: frmPos1.vb subGetinventory selects the delivery rate only on ordinary lines.
test('Ctrl+D uses the master selling price on manual lookup and automatic barcode entry', async () => {
  for (const [deliveryPrice, SellingPrice, expected] of [[true, 5.5, 5.5], [false, 5.5, 7], [true, 0, 7]]) {
    const fx = inventoryFixture({ master: { RetailPrice: 7, SellingPrice } });
    const manual = await fx.call('/lookup', { rawCode: 'BAR1', deliveryPrice });
    assert.equal(manual.body.price, expected);
    const carton = await fx.call('/lookup', { rawCode: 'CARTON6', deliveryPrice });
    assert.equal(Number(carton.body.price.toFixed(2)), 1.67);
    const auto = await fx.call('/direct-sku', { skuCode: 'BAR1', deliveryPrice });
    assert.equal(auto.code, 200);
    const row = fx.requests.find(r => /INSERT INTO tblTempSales/i.test(r.text)).values;
    assert.equal(row.price, expected);
    assert.equal(row.amount, expected);
  }
});
