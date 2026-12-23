// JAVITH 23-12-2026,SuMu: DB=NEW review against frmPos1.vb fncGetFivCentsRndOf, fncGetCashierPermission. Keep app-specific integration separate.
// ==============================================================================
// JAVITH 21-12-2026,SuMu: Mocked unit & integration tests for POS behavior
// parity fixes from #39, #40, #41. Uses Module._load mocking like batch1.test.js
// so zero live DB connections or hardware printer calls ever occur.
// ==============================================================================
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const { fncGetFivCentsRndOf } = require('../services/billingCalcService');
const { buildCustomerReceivableReceipt, buildSaleReceipt } = require('../utils/receiptBuilder');

const ESC_DRAWER_KICK = Buffer.from([0x1b, 0x70, 0x00, 0x19, 0x32]);

function createMockEnv({ hold, permissions = {}, params = {}, company = {}, terminal = {} } = {}) {
  const handlers = new Map();
  const middlewares = [];
  const capturedPrints = [];
  let drawerKicks = 0;

  const paramRows = Object.entries(params).map(([ParamCode, Value]) => ({
    ParamCode,
    Value: String(Value),
  }));

  const defaultCompany = {
    CompanyCode: '1',
    CompanyName: 'TEST MART',
    Address1: '1 Main St',
    TaxType: 'I',
    TaxPerc: 9,
    MaxDiscountAllowed: 100,
    MaxPriceChangeAllowed: 100,
    ...company,
  };

  const defaultTerminal = {
    TerminalCode: 'TILL01',
    LocationCode: 'LOC01',
    PrinterRequired: 1,
    CashDrawerInterface: '',
    ...terminal,
  };

  // JAVITH 23-12-2026,SuMu: Record F7 transaction boundaries, with no live inventory or invoice writes.
  const sql = new Proxy({}, { get: (_obj, key) => {
    if (key === 'Transaction' && hold) return class {
      async begin() { hold.events.push('begin'); }
      async commit() { hold.events.push('commit'); }
      async rollback() { hold.events.push('rollback'); }
    };
    if (key === 'Request' && hold) return function () { return pool.request(); };
    return () => key;
  } });
  const pool = {
    request() {
      const inputs = {};
      return {
        input(name, _type, val) {
          inputs[name] = val;
          return this;
        },
        async execute(name) {
          if (hold) hold.events.push(name);
          return { recordset: [] };
        },
        async query(text) {
          const upper = String(text).toUpperCase();
          if (hold) {
            if (upper.includes('FROM TBLPOSSALESHOLDHEADER')) {
              assert.match(upper, /UPDLOCK,HOLDLOCK/);
              return { recordset: [{ HoldNo: 1 }] };
            }
            if (upper.includes('FROM TBLPOSSALESHOLDDETAIL')) {
              return { recordset: Array.from({ length: hold.count }, () => ({
                InventoryCode: 'TEST', Description: 'Hold row', Price: 10, Qty: 1, NetAmount: 10,
              })) };
            }
            if (upper.includes('FROM TBLTEMPSALES')) {
              assert.match(upper, /SELECT TOP 1 TEMPID FROM TBLTEMPSALES WITH \(UPDLOCK,HOLDLOCK\)/);
              hold.events.push('check');
              return { recordset: hold.occupied ? [{ TempID: 42 }] : [] };
            }
            if (upper.includes('INSERT INTO TBLTEMPSALES')) {
              assert.ok(Object.keys(inputs).length < 2100);
              hold.events.push('insert');
              if (hold.fail) throw new Error('simulated insert failure');
            }
          }
          // JAVITH 23-12-2026,SuMu: Exercise NEW function codes and missing permissions with no database writes.
          if (upper.includes('TBLMAUSERMASTER')) return { recordset: [{ CashierGroupCode: 'TEST' }] };
          if (upper.includes('TBLPOSPERMISSION')) {
            const code = inputs.code || inputs.fcode || (upper.includes("'F2'") ? "F2" : "");
            return { recordset: Object.hasOwn(permissions, code) ? [{ Status: permissions[code] }] : [] };
          }
          if (upper.includes('TBLMAPARAMMASTER')) return { recordset: paramRows };
          if (upper.includes('TBLMATERMINAL')) return { recordset: [defaultTerminal] };
          if (upper.includes('TBLMACOMPANY')) return { recordset: [defaultCompany] };
          if (upper.includes('TBLRECEIPTPRINTMESSAGE')) return { recordset: [] };
          return { recordset: [] };
        },
      };
    },
  };

  const routerFactory = () =>
    new Proxy(
      {},
      {
        get(_target, method) {
          const m = String(method).toLowerCase();
          if (m === 'use') {
            return (...args) => middlewares.push(...args);
          }
          return (routePath, handler) => handlers.set(`${m} ${routePath}`, handler);
        },
      },
    );

  function loadRouter(targetPath) {
    middlewares.length = 0;
    handlers.clear();
    const resolved = require.resolve(targetPath);
    delete require.cache[resolved];
    const paramServicePath = require.resolve('../services/paramService');
    delete require.cache[paramServicePath];

    const origLoad = Module._load;
    Module._load = function (name, parent, isMain) {
      // JAVITH 23-12-2026,SuMu: Simulate the committed cart read with the same active F7 transaction.
      if (hold && name === '../services/tempCartSyncService') return {
        recalculateAndSyncTempCart: async (_pool, term, options) => {
          assert.ok(options.cartExecutor);
          assert.equal(term, 'TEST');
          hold.events.push('summary');
          return { cartItems: Array.from({ length: hold.count }, (_, i) => ({ id: String(i + 1) })) };
        },
      };
      if (name === 'express') return { Router: routerFactory };
      if (name === '../config/db' || name === './db') return { sql, getPool: async () => pool };
      if (name === '../utils/rawPrinter') {
        return {
          getActiveReceiptPrinter: async () => 'MOCK-PRINTER',
          sendRawToPrinterAsync: async (_printer, buf) => {
            capturedPrints.push(Buffer.from(buf));
            return true;
          },
          sendRawToPrinter: () => true,
          getInstalledPrinters: () => ['MOCK-PRINTER'],
          getDefaultPrinter: () => 'MOCK-PRINTER',
          kickCashDrawer: async () => {
            drawerKicks += 1;
            return { success: true };
          },
        };
      }
      if (name === '../config/configService') {
        return {
          get: () => undefined,
          getString: (_k, d = '') => d,
          getNumber: (_k, d = 0) => d,
          getBoolean: (_k, d = false) => d,
          getAllConfig: () => ({ PrintReceipt: 1, ReceiptTemplate: 'Template2' }),
        };
      }
      return origLoad.call(this, name, parent, isMain);
    };

    try {
      require(resolved);
    } finally {
      Module._load = origLoad;
    }
  }

  async function invoke(methodPath, { body = {}, query = {}, params: reqParams = {} } = {}) {
    const handler = handlers.get(methodPath);
    assert.ok(handler, `Handler not registered for ${methodPath}`);
    let statusCode = 200;
    let payload = null;
    const req = {
      body,
      query,
      params: reqParams,
      headers: {},
      get: () => undefined,
      app: { locals: {} },
    };
    const res = {
      status(code) {
        statusCode = code;
        return this;
      },
      json(data) {
        payload = data;
        return this;
      },
    };
    for (const mw of middlewares) {
      let calledNext = false;
      await mw(req, res, () => {
        calledNext = true;
      });
      if (!calledNext) return { statusCode, payload };
    }
    await handler(req, res);
    return { statusCode, payload };
  }

  return {
    loadRouter,
    invoke,
    capturedPrints,
    getDrawerKicks: () => drawerKicks,
  };
}

// JAVITH 22-12-2026,SuMu: Exercise NEW ParamMaster flags through the saved summary calculation without SQL writes.
test('NEW rounding gate and RoundDown follow frmPos1.vb subRoundOffNetTotal', async () => {
  const { loadCompanyBillingConfig } = require('../services/paramService');
  const { computePosSummary } = require('../services/billingCalcService');
  for (const [ten, down] of [[1,1],[1,0],[0,1],[0,0]]) {
    // JAVITH 23-12-2026,SuMu: Keep NEW parameter loading, check both summaries against frmPos1.vb 3417-3505.
    const grid = require('../../frontend/src/utils/posCalc.ts');
    const expected = ten ? (down ? 106.60 : 106.70) : 106.65;
    const expected68 = down ? (ten ? 106.60 : 106.65) : 106.70;
    const flags = { TENCENTROUNDOFF: ten, RoundDown: down, SALESDECIMALROUNDOFF: 1, POSNETTOTROUNDOFF: 0, ROUNDOFFABSORB: 1 };
    const pool = () => ({ request: () => ({ query: async sql => ({ recordset: sql.includes('tblMaParamMaster')
      ? Object.entries(flags).map(([ParamCode, value]) => ({ ParamCode, Value: String(value) }))
      : [{ TaxType: 'Z' }] }) }) });
    const config = await loadCompanyBillingConfig(pool());
    const result = computePosSummary([{ qty: 1, price: 106.67, amount: 106.67, disc: 0 }], 0, config);
    assert.equal(result.netTotal, expected);
    for (const [amount, due] of [[106.67, expected], [106.68, expected68], [106.65, ten ? 106.60 : 106.65]]) {
      const rows = [{ qty: 1, price: amount, amount, disc: 0 }];
      assert.equal(grid.computePosSummary(rows, 0, config).grandTotal, due);
      assert.equal(grid.previewPosSummary(rows, 0, config).grandTotal, due);
      assert.equal(computePosSummary(rows, 0, config).netTotal, due);
    }
    assert.equal(result.roundOff, Number((expected - 106.67).toFixed(2)));
    assert.equal(fncGetFivCentsRndOf(106.61, config), 106.60);
    assert.equal(fncGetFivCentsRndOf(106.68, config), expected68);
    assert.equal(fncGetFivCentsRndOf(106.68, { ...config, companyShortCode: 'PTP' }), expected68);
    assert.equal(fncGetFivCentsRndOf(106.70, config), 106.70);
    assert.equal(fncGetFivCentsRndOf(-106.67, config), down ? -106.70 : (ten ? -106.50 : -106.65));
    delete flags.SALESDECIMALROUNDOFF;
    assert.equal(fncGetFivCentsRndOf(106.67, await loadCompanyBillingConfig(pool())), expected);
    flags.POSNETTOTROUNDOFF = 1;
    flags.SALESDECIMALROUNDOFF = 2;
    assert.equal(fncGetFivCentsRndOf(106.67, await loadCompanyBillingConfig(pool())), 106.67);
  }
});

test('1. billingCalcService fncGetFivCentsRndOf gates strictly on posNetTotRndOff (frmPos1.vb)', () => {
  assert.equal(fncGetFivCentsRndOf(106.67, { posNetTotRndOff: false, tenCents: true }), 106.67);
  assert.equal(fncGetFivCentsRndOf(106.67, { posNetTotRndOff: false, roundDown: true }), 106.67);
  assert.equal(fncGetFivCentsRndOf(106.67, { posNetTotRndOff: false, roundOffAbsorb: true }), 106.67);
  assert.equal(fncGetFivCentsRndOf(106.67, { posNetTotRndOff: true, tenCents: true, roundDown: false }), 106.7);
  assert.equal(fncGetFivCentsRndOf(106.67, { posNetTotRndOff: true, tenCents: true, roundDown: true }), 106.6);
  assert.equal(fncGetFivCentsRndOf(106.67, { posNetTotRndOff: true, tenCents: false }), 106.65);
  assert.equal(fncGetFivCentsRndOf(106.68, { posNetTotRndOff: true, tenCents: false }), 106.7);
});

test('2. memberRoutes GET /discount-by-brand returns disabled when ALLOWMEMBERDISCOUNT = 0', async () => {
  const env = createMockEnv({ params: { ALLOWMEMBERDISCOUNT: '0' } });
  env.loadRouter('../routes/memberRoutes');
  const { statusCode, payload } = await env.invoke('get /discount-by-brand', {
    query: { memberType: 'VIP', brandCode: 'BR1' },
  });
  assert.equal(statusCode, 200);
  assert.deepEqual(payload, {
    success: true,
    discount: 0,
    discounts: [],
    disabled: true,
    message: 'Member discount disabled (ALLOWMEMBERDISCOUNT = 0).',
  });
});

test('3. discountRoutes POST /sync-temp-summary blocks multiple discounts when ALLOWMULTIPLEDISCOUNT = 0', async () => {
  const env = createMockEnv({ params: { ALLOWMULTIPLEDISCOUNT: '0' } });
  env.loadRouter('../routes/discountRoutes');
  const { statusCode, payload } = await env.invoke('post /sync-temp-summary', {
    body: {
      terminalCode: 'TILL01',
      subTotal: 50,
      discount: 5,
      hasItemDiscount: true,
    },
  });
  assert.equal(statusCode, 400);
  assert.equal(payload.success, false);
  assert.equal(payload.errorCode, 'MULTIPLE_DISCOUNT_NOT_ALLOWED');
});

test('4. printRoutes /receipt does NOT kick drawer when CashDrawerInterface is blank', async () => {
  const env = createMockEnv({
    params: { ALLOWRECEIPTPRINT: '1' },
    terminal: { PrinterRequired: 1, CashDrawerInterface: '' },
  });
  env.loadRouter('../routes/printRoutes');
  const { statusCode, payload } = await env.invoke('post /receipt', {
    body: {
      terminalCode: 'TILL01',
      billNo: 'INV100',
      isReprint: false,
      payments: [{ mode: 'CASH', amount: 10 }],
      items: [{ description: 'ITEM A', qty: 1, price: 10, total: 10 }],
      subTotal: 10,
      netTotal: 10,
    },
  });
  assert.equal(statusCode, 200);
  assert.equal(payload.success, true);
  assert.equal(env.getDrawerKicks(), 0);
  assert.ok(env.capturedPrints.length === 1);
  assert.equal(env.capturedPrints[0].includes(ESC_DRAWER_KICK), false);
});

test('5. receiptBuilder AR drawer kick rules and REFUND banner', () => {
  const baseParams = {
    company: { CompanyName: 'TEST SHOP' },
    receiptNo: 'RCP001',
    customerCode: 'C001',
    customerName: 'TEST CUSTOMER',
    payMode: 'CASH',
    paidAmount: 20,
    invoices: [],
  };

  const reprintBuf = buildCustomerReceivableReceipt({
    ...baseParams,
    isReprint: true,
    cashDrawerInterface: 'P',
    kickDrawerOnCash: true,
  });
  assert.equal(reprintBuf.includes(ESC_DRAWER_KICK), false);

  const serialBuf = buildCustomerReceivableReceipt({
    ...baseParams,
    isReprint: false,
    cashDrawerInterface: 'S',
  });
  assert.equal(serialBuf.includes(ESC_DRAWER_KICK), false);

  const printerDrawerBuf = buildCustomerReceivableReceipt({
    ...baseParams,
    isReprint: false,
    cashDrawerInterface: 'P',
  });
  assert.equal(printerDrawerBuf.includes(ESC_DRAWER_KICK), true);

  const refundSaleBuf = buildSaleReceipt({
    company: { CompanyName: 'TEST SHOP' },
    billNo: 'INV200',
    isRefund: true,
    isReprint: false,
    items: [{ description: 'ITEM', qty: -1, price: 10, amount: -10 }],
    subTotal: -10,
    netTotal: -10,
    payments: [{ mode: 'CASH', amount: -10 }],
  });
  assert.ok(refundSaleBuf.toString('latin1').includes('*** REFUND ***'));
});

test('6. source assertions for auth.js, billRoutes.js, customerReceiptsRoutes.js, pos_billing.tsx, DiscountModal.tsx', () => {
  const root = path.resolve(__dirname, '..', '..');
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  const authSrc = read('backend/routes/auth.js');
  assert.match(authSrc, /CashDrawerInterface[\s\S]{0,60}===\s*["']P["']/);
  assert.match(authSrc, /PrinterRequired/);

  const billSrc = read('backend/routes/billRoutes.js');
  assert.match(billSrc, /NextBillCancelNo[\s\S]{0,200}WHERE CompanyCode = '1'/i);

  const arSrc = read('backend/routes/customerReceiptsRoutes.js');
  const nextReceiptMatches = arSrc.match(/NextReceiptNo[\s\S]{0,160}WHERE CompanyCode = '1'/gi) || [];
  assert.ok(
    nextReceiptMatches.length >= 2,
    `Expected >=2 CompanyCode='1' scoped NextReceiptNo queries, found ${nextReceiptMatches.length}`,
  );

  const billingSrc = read('frontend/src/screens/pos_billing.tsx');
  assert.match(billingSrc, /NUMPADADD/);
  assert.match(billingSrc, /subTotal\s*<\s*0/);

  const discountModalSrc = read('frontend/src/components/DiscountModal.tsx');
  assert.match(discountModalSrc, /subTotal\s*<\s*0/);
});

// JAVITH 23-12-2026,SuMu: frmPos1.vb buttons must request the correct permission before continuing.
test('F6 and F7 are independent, missing permissions request approval and explicit denials are retained', async () => {
  const env = createMockEnv({ permissions: { F6: true, F7: false } });
  env.loadRouter('../routes/holdRoutes');
  const check = functionCode => env.invoke('get /check-permission', { query: { cashierId: 'TEST', functionCode } });
  assert.equal((await check('F6')).payload.allowed, true);
  assert.equal((await check('F7')).payload.requiresAdminAuth, true);
  assert.equal((await check('F8')).statusCode, 400);
  const release = createMockEnv({ permissions: { F7: true } });
  release.loadRouter('../routes/holdRoutes');
  assert.equal((await release.invoke('get /check-permission', { query: { cashierId: 'TEST' } })).payload.requiresAdminAuth, true);
  assert.equal((await release.invoke('get /check-permission', { query: { cashierId: 'TEST', functionCode: 'F7' } })).payload.allowed, true);
});

test('AM clear is disabled, other companies require F2 and settlement checks PgDn independently', async () => {
  for (const [company, permissions, status, allowed] of [['AM', { F2: true }, 403, false], ['TEST', {}, 200, false], ['TEST', { F2: true }, 200, true]]) {
    const env = createMockEnv({ company: { CompanyShortCode: company }, permissions });
    env.loadRouter('../routes/posClearRoutes');
    const result = await env.invoke('get /check-permission', { query: { cashierId: 'TEST' } });
    assert.equal(result.statusCode, status);
    assert.equal(Boolean(result.payload.allowed), allowed);
  }
  const env = createMockEnv({ permissions: { PGDN: true } });
  env.loadRouter('../routes/priceChangeRoutes');
  const check = functionCode => env.invoke('get /check-permission', { query: { cashierId: 'TEST', functionCode } });
  assert.equal((await check('PgDn')).payload.allowed, true);
  assert.equal((await check('F11')).payload.allowed, false);
});

// JAVITH 23-12-2026,SuMu: frmPos1.vb btn_Release_Click must leave an occupied till and its holds intact.
test('F7 rejects stale or incomplete requests and consumes a hold only after all batches succeed', async () => {
  for (const [count, occupied, fail, terminalCode, status, expected] of [
    [1, false, false, '', 400, []],
    [0, false, false, 'TEST', 409, ['begin', 'check', 'rollback']],
    [1, true, false, 'TEST', 409, ['begin', 'check', 'rollback']],
    [1, false, true, 'TEST', 500, ['begin', 'check', 'insert', 'rollback']],
    [201, false, false, 'TEST', 200, ['begin', 'check', 'insert', 'insert', 'insert', 'summary', 'sp_POS_DeleteHoldSales', 'commit']],
  ]) {
    const hold = { count, occupied, fail, events: [] };
    const env = createMockEnv({ hold });
    env.loadRouter('../routes/holdRoutes');
    const result = await env.invoke('post /:holdNo/release', { params: { holdNo: 1 }, body: { terminalCode, cashierId: 'TEST' } });
    assert.equal(result.statusCode, status);
    assert.deepEqual(hold.events, expected);
    if (status === 200) assert.equal(result.payload.items.length, count);
  }
});
