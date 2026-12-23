// ==============================================================================
// JAVITH 21-12-2026,SuMu: Mocked unit & source-parity tests verifying frmPos.vb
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

function createMockEnv({ params = {}, company = {}, terminal = {} } = {}) {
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

  const sql = new Proxy({}, { get: (_obj, key) => () => key });
  const pool = {
    request() {
      const inputs = {};
      return {
        input(name, _type, val) {
          inputs[name] = val;
          return this;
        },
        async execute() {
          return { recordset: [] };
        },
        async query(text) {
          const upper = String(text).toUpperCase();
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
test('NEW sales decimal switch controls frmPos rounding independently of RoundDown', async () => {
  const { loadCompanyBillingConfig } = require('../services/paramService');
  const { computePosSummary } = require('../services/billingCalcService');
  for (const [ten, down] of [[1,1],[1,0],[0,1],[0,0]]) {
    const expected = ten ? 106.60 : 106.65;
    const flags = { TENCENTROUNDOFF: ten, RoundDown: down, SALESDECIMALROUNDOFF: 1, POSNETTOTROUNDOFF: 0, ROUNDOFFABSORB: 1 };
    const pool = () => ({ request: () => ({ query: async sql => ({ recordset: sql.includes('tblMaParamMaster')
      ? Object.entries(flags).map(([ParamCode, value]) => ({ ParamCode, Value: String(value) }))
      : [{ TaxType: 'Z' }] }) }) });
    const config = await loadCompanyBillingConfig(pool());
    const result = computePosSummary([{ qty: 1, price: 106.67, amount: 106.67, disc: 0 }], 0, config);
    assert.equal(result.netTotal, expected);
    assert.equal(result.roundOff, Number((expected - 106.67).toFixed(2)));
    assert.equal(fncGetFivCentsRndOf(106.61, config), 106.60);
    assert.equal(fncGetFivCentsRndOf(106.68, config), ten ? 106.60 : 106.70);
    assert.equal(fncGetFivCentsRndOf(106.68, { ...config, companyShortCode: 'PTP' }), ten ? 106.60 : 106.65);
    assert.equal(fncGetFivCentsRndOf(106.70, config), 106.70);
    assert.equal(fncGetFivCentsRndOf(-106.67, config), ten ? -106.70 : -106.65);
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

test('5. receiptBuilder AR drawer kick rules and REFUND banner (frmPos.vb:7053,11868)', () => {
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
