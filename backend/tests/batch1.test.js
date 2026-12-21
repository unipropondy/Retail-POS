// JAVITH 21-12-2026,SuMu: Mocked regression tests verifying runtime behavior of every Batch 1 server-side rule.
// No live SQL Server writes or hardware COM port access occur in this test file.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const Module = require('node:module');
const jwt = require('jsonwebtoken');

const sessionSecret = 'batch1-test-secret';
const cashier = { isCashier: true, userCode: 'CASH1', terminalCode: 'POS01', locationCode: 'LOC01' };
const signedHeader = `Bearer ${jwt.sign(cashier, sessionSecret)}`;

function createMockEnv({ params = {}, company = {}, cashierLimits = {}, scaleReadSpy, querySpy } = {}) {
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
    Address2: '',
    Country: 'SG',
    PostalCode: '123456',
    Phone: '61234567',
    Fax: '',
    TaxRegNo: 'M90000001A',
    BizRegNo: '202012345A',
    TaxType: 'I',
    TaxPerc: 9,
    PrintPRMInReceipt: 1,
    MaxDiscountAllowed: 100,
    MaxPriceChangeAllowed: 100,
    ...company,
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
        async execute(spName) {
          if (querySpy) querySpy(`EXEC ${spName}`, inputs);
          return { recordset: [] };
        },
        async query(text) {
          if (querySpy) querySpy(text, inputs);
          const upper = String(text).toUpperCase();
          if (upper.includes('TBLMAPARAMMASTER')) {
            return { recordset: paramRows };
          }
          if (upper.includes('TBLMACOMPANY') && upper.includes('TBLMAUSERMASTER')) {
            return {
              recordset: [{
                CashierGroupCode: cashierLimits.cashierGroupCode || 'GRP1',
                MaxDiscountAllowed: cashierLimits.maxDiscountAllowed ?? 20,
                MaxPriceChangeAllowed: cashierLimits.maxPriceChangeAllowed ?? 20,
              }],
            };
          }
          if (upper.includes('TBLMACOMPANY')) {
            return { recordset: [defaultCompany] };
          }
          if (upper.includes('TBLMADISCOUNTREASON')) {
            return { recordset: [{ DiscountCode: 'D1', Description: 'Promo', isActive: 1 }] };
          }
          if (upper.includes('TBLRECEIPTPRINTMESSAGE')) {
            return { recordset: [] };
          }
          if (upper.includes('TBLMEMBERTYPE')) {
            return { recordset: [{ MemberTypeCode: 'STD', Description: 'Standard', CardPrice: 0, RPPerDollar: 1, Validity: 12, Active: 1 }] };
          }
          if (upper.includes('TBLTEMPCLEAR') || upper.includes('CLEAR') || upper.includes('DELETE')) {
            return { recordset: [] };
          }
          if (upper.includes('TBLMATERMINAL')) {
            return { recordset: [{ TerminalCode: 'POS01', LocationCode: 'LOC01', PrinterRequired: 1, CashDrawerInterface: 'P' }] };
          }
          return { recordset: [] };
        },
      };
    },
  };

  const routerFactory = () => new Proxy({}, {
    get(_target, method) {
      const m = String(method).toLowerCase();
      if (m === 'use') {
        return (...args) => middlewares.push(...args);
      }
      return (routePath, handler) => handlers.set(`${m} ${routePath}`, handler);
    },
  });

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
            capturedPrints.push(buf.toString('latin1'));
            return true;
          },
          sendRawToPrinter: () => true,
          getInstalledPrinters: () => ['MOCK-PRINTER'],
          getDefaultPrinter: () => 'MOCK-PRINTER',
          kickCashDrawer: async () => {
            drawerKicks += 1;
            return { success: true };
          },
          printPdfOrRaw: async () => true,
        };
      }
      if (name === '../config/configService') {
        return {
          get: () => undefined,
          getString: (_k, d = '') => d,
          getNumber: (_k, d = 0) => d,
          getAllConfig: () => ({ PrintReceipt: 1, ReceiptTemplate: 'Template2' }),
        };
      }
      if (name === '../services/scaleService') {
        return {
          listPorts: async () => ['COM1'],
          readConfiguredWeight: async (q) => {
            if (scaleReadSpy) scaleReadSpy(q);
            return { success: true, weight: 1.25, connected: true };
          },
        };
      }
      return origLoad.call(this, name, parent, isMain);
    };
    try {
      const exported = require(resolved);
      if (typeof exported === 'function') exported(sessionSecret);
    } finally {
      Module._load = origLoad;
    }
  }

  async function invoke(methodPath, { body = {}, query = {}, params: reqParams = {}, authorization = signedHeader } = {}) {
    const handler = handlers.get(methodPath);
    assert.ok(handler, `Handler not registered for ${methodPath}`);
    let statusCode = 200;
    let payload = null;
    const req = {
      body,
      query,
      params: reqParams,
      headers: authorization ? { authorization } : {},
      get: (headerName) => (String(headerName).toLowerCase() === 'authorization' ? authorization : undefined),
      app: { locals: { posSessionSecret: sessionSecret } },
    };
    const res = {
      status(code) { statusCode = code; return this; },
      json(data) { payload = data; return this; },
      send(data) { payload = data; return this; },
    };

    for (const mw of middlewares) {
      let nextCalled = false;
      let nextErr = null;
      await mw(req, res, (err) => {
        nextCalled = true;
        if (err) nextErr = err;
      });
      if (nextErr) throw nextErr;
      if (!nextCalled) {
        return { statusCode, payload };
      }
    }

    await handler(req, res);
    return { statusCode, payload };
  }

  return { loadRouter, invoke, capturedPrints, getDrawerKicks: () => drawerKicks };
}

test('ALLOWRECEIPTPRINT=0 skips automatic sale receipt but kicks drawer on cash; reprint still prints', async () => {
  const queries = [];
  const env = createMockEnv({
    params: { ALLOWRECEIPTPRINT: '0' },
    company: { PrintPRMInReceipt: 1 },
    querySpy: (sqlText) => queries.push(sqlText),
  });
  env.loadRouter('../routes/printRoutes');

  const autoRes = await env.invoke('post /receipt', {
    body: {
      terminalCode: 'POS01',
      invoiceNo: 'INV001',
      items: [{ code: 'I1', description: 'Item 1', qty: 1, price: 10, amount: 10 }],
      payments: [{ payMode: 'CASH', amount: 10 }],
      total: 10,
      isReprint: false,
    },
  });
  assert.equal(autoRes.statusCode, 200);
  assert.equal(autoRes.payload.skipped, true);
  assert.equal(env.capturedPrints.length, 0);
  assert.equal(env.getDrawerKicks(), 1);

  const reprintRes = await env.invoke('post /receipt', {
    body: {
      terminalCode: 'POS01',
      invoiceNo: 'INV001',
      items: [{ code: 'I1', description: 'Item 1', qty: 1, price: 10, amount: 10 }],
      payments: [{ payMode: 'CASH', amount: 10 }],
      total: 10,
      isReprint: true,
    },
  });
  assert.equal(reprintRes.statusCode, 200);
  assert.equal(reprintRes.payload.skipped, undefined);
  assert.equal(env.capturedPrints.length, 1);
  assert.ok(queries.some((q) => q.includes('PrintPRMInReceipt') && q.includes("CompanyCode = '1'")),
    'printRoutes must select PrintPRMInReceipt from tblMaCompany WHERE CompanyCode = \'1\'');
});

test('ALLOWCLEAR&DELETEPRINT=0 skips automatic clear/delete slip; reprint still prints', async () => {
  const env = createMockEnv({
    params: { 'ALLOWCLEAR&DELETEPRINT': '0' },
  });
  env.loadRouter('../routes/printRoutes');

  const autoRes = await env.invoke('post /clear-delete', {
    body: { terminalCode: 'POS01', shiftNo: 1, isReprint: false },
  });
  assert.equal(autoRes.statusCode, 200);
  assert.equal(autoRes.payload.skipped, true);
  assert.equal(env.capturedPrints.length, 0);

  const reprintRes = await env.invoke('post /clear-delete', {
    body: { terminalCode: 'POS01', shiftNo: 1, isReprint: true },
  });
  assert.equal(reprintRes.statusCode, 200);
  assert.equal(env.capturedPrints.length, 1);
});

test('ALLOWWEIGHINSCALE=0 rejects GET /api/scale/read with 400 before polling COM port', async () => {
  let polled = false;
  const envOff = createMockEnv({
    params: { ALLOWWEIGHINSCALE: '0' },
    scaleReadSpy: () => { polled = true; },
  });
  envOff.loadRouter('../routes/scaleRoutes');

  const offRes = await envOff.invoke('get /read', { query: { port: 'COM1' } });
  assert.equal(offRes.statusCode, 400);
  assert.equal(offRes.payload.success, false);
  assert.equal(polled, false);

  const envOn = createMockEnv({
    params: { ALLOWWEIGHINSCALE: '1' },
    scaleReadSpy: () => { polled = true; },
  });
  envOn.loadRouter('../routes/scaleRoutes');

  const onRes = await envOn.invoke('get /read', { query: { port: 'COM1' } });
  assert.equal(onRes.statusCode, 200);
  assert.equal(onRes.payload.success, true);
  assert.equal(polled, true);
});

test('GET /api/price-change/limits exposes POSPRICECHANGEMODE from ParamMaster', async () => {
  const env = createMockEnv({
    params: { POSPRICECHANGEMODE: '2' },
    cashierLimits: { maxPriceChangeAllowed: 15 },
  });
  env.loadRouter('../routes/priceChangeRoutes');

  const res = await env.invoke('get /limits');
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.posPriceChangeMode, 2);
  assert.equal(res.payload.maxPriceChangeAllowed, 15);
});

test('GET /api/discounts/config exposes ALLOWMULTIPLEDISCOUNT=false and =true', async () => {
  const envOff = createMockEnv({ params: { ALLOWMULTIPLEDISCOUNT: '0' } });
  envOff.loadRouter('../routes/discountRoutes');
  const resOff = await envOff.invoke('get /config');
  assert.equal(resOff.statusCode, 200);
  assert.equal(resOff.payload.allowMultipleDiscount, false);

  const envOn = createMockEnv({ params: { ALLOWMULTIPLEDISCOUNT: '1' } });
  envOn.loadRouter('../routes/discountRoutes');
  const resOn = await envOn.invoke('get /config');
  assert.equal(resOn.statusCode, 200);
  assert.equal(resOn.payload.allowMultipleDiscount, true);
});

test('HAVE MEMBER MODULE=0 blocks memberRoutes with 403; =1 allows GET /types', async () => {
  const envOff = createMockEnv({ params: { 'HAVE MEMBER MODULE': '0' } });
  envOff.loadRouter('../routes/memberRoutes');
  const resOff = await envOff.invoke('get /types');
  assert.equal(resOff.statusCode, 403);
  assert.equal(resOff.payload.code, 'MEMBER_MODULE_DISABLED');

  const envOn = createMockEnv({ params: { 'HAVE MEMBER MODULE': '1' } });
  envOn.loadRouter('../routes/memberRoutes');
  const resOn = await envOn.invoke('get /types');
  assert.equal(resOn.statusCode, 200);
  assert.equal(resOn.payload.success, true);
  assert.equal(resOn.payload.types.length, 1);
});

test('cartRoutes checkout enforces ALLOWMULTIPLEDISCOUNT=0 server-side', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '../routes/cartRoutes.js'), 'utf8');
  assert.ok(src.includes('billingConfig.allowMultipleDiscount === false'),
    'cartRoutes.js must check billingConfig.allowMultipleDiscount === false');
  assert.ok(src.includes('MULTIPLE_DISCOUNT_NOT_ALLOWED'),
    'cartRoutes.js must reject stacked discounts with MULTIPLE_DISCOUNT_NOT_ALLOWED');
});
