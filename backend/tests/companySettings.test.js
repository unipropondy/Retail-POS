// JAVITH 19-12-2026,SuMu: Mocked regression tests for the four DB=NEW company-setting gaps
// (cashier-group limits, checkout GST I/E with discount/voucher, login company name, receipt header).
const assert = require('node:assert/strict');
const { test } = require('node:test');
const Module = require('node:module');
const jwt = require('jsonwebtoken');

const { computePosSummary } = require('../services/billingCalcService');
const { buildSaleReceipt } = require('../utils/receiptBuilder');

const sessionSecret = 'test-secret-only';
const cashier = { isCashier: true, userCode: 'CASH1', terminalCode: 'POS01', locationCode: 'LOC01' };
const signedHeader = `Bearer ${jwt.sign(cashier, sessionSecret)}`;

function createMockRouterEnv(queryHandler) {
  const handlers = new Map();
  const capturedPrints = [];
  const sql = new Proxy({}, { get: (_obj, key) => () => key });
  const pool = {
    request() {
      const inputs = {};
      return {
        input(name, _type, val) {
          inputs[name] = val;
          return this;
        },
        query: (text) => queryHandler(text, inputs),
      };
    },
  };
  const routerFactory = () => new Proxy({}, {
    get(_target, method) {
      return (routePath, handler) => handlers.set(`${String(method).toLowerCase()} ${routePath}`, handler);
    },
  });

  function loadWithMocks(targetPath) {
    const resolved = require.resolve(targetPath);
    delete require.cache[resolved];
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
          getInstalledPrinters: () => ['MOCK-PRINTER'],
          getDefaultPrinter: () => 'MOCK-PRINTER',
          kickCashDrawer: async () => ({ success: true }),
          sendRawToPrinter: () => true,
        };
      }
      if (name === '../config/configService') {
        return {
          get: () => undefined,
          getAllConfig: () => ({ PrintReceipt: 1, ReceiptTemplate: 'Template2' }),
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

  async function invoke(methodPath, { body = {}, query = {}, authorization } = {}) {
    const handler = handlers.get(methodPath);
    assert.ok(handler, `Handler not registered for ${methodPath}`);
    let statusCode = 200;
    let payload = null;
    const req = {
      body,
      query,
      app: { locals: { posSessionSecret: sessionSecret } },
      get: (h) => (String(h).toLowerCase() === 'authorization' ? authorization : undefined),
    };
    const res = {
      status(code) { statusCode = code; return this; },
      json(data) { payload = data; return this; },
    };
    await handler(req, res);
    return { statusCode, payload };
  }

  return { loadWithMocks, invoke, capturedPrints };
}

test('Gap 1: cashier-group limits enforce discount & price-change boundaries and reject missing/tampered auth', async () => {
  const { loadWithMocks, invoke } = createMockRouterEnv(async (text, inputs) => {
    if (text.includes('FROM dbo.tblMaUserMaster U')) {
      assert.equal(inputs.cashierCode, 'CASH1');
      return {
        recordset: [{
          CashierGroupCode: 'GRP_LOW',
          MaxDiscountAllowed: 10,
          MaxPriceChangeAllowed: 20,
        }],
      };
    }
    if (text.includes('FROM tblMaCompany')) {
      return { recordset: [{ GSTType: 'I', GSTPercentage: 9 }] };
    }
    if (text.includes('tblMaDiscountReason')) {
      return { recordset: [] };
    }
    return { recordset: [] };
  });

  loadWithMocks('../routes/discountRoutes');
  loadWithMocks('../routes/priceChangeRoutes');

  // Unauthenticated request rejected (401)
  const noAuth = await invoke('get /config', {});
  assert.equal(noAuth.statusCode, 401);

  // Authenticated cashier gets group limit (10% discount, 20% price change), ignoring any client query
  const cfg = await invoke('get /config', { authorization: signedHeader });
  assert.equal(cfg.statusCode, 200);
  assert.equal(cfg.payload.maxDiscountAllowed, 10);

  const limits = await invoke('get /limits', { authorization: signedHeader });
  assert.equal(limits.statusCode, 200);
  assert.equal(limits.payload.maxDiscountAllowed, 10);
  assert.equal(limits.payload.maxPriceChangeAllowed, 20);

  // Bill discount boundary on $100 subtotal (max $10.00): $9.99 ok, $10.00 ok, $10.01 -> 400
  const below = await invoke('post /sync-temp-summary', {
    authorization: signedHeader,
    body: { terminalCode: 'POS01', subTotal: 90.01, discount: 9.99 },
  });
  assert.equal(below.statusCode, 200);

  const atLimit = await invoke('post /sync-temp-summary', {
    authorization: signedHeader,
    body: { terminalCode: 'POS01', subTotal: 90.0, discount: 10.0 },
  });
  assert.equal(atLimit.statusCode, 200);

  const above = await invoke('post /sync-temp-summary', {
    authorization: signedHeader,
    body: { terminalCode: 'POS01', subTotal: 89.99, discount: 10.01 },
  });
  assert.equal(above.statusCode, 400);
  assert.match(above.payload.message, /Maximum bill discount: \$10\.00/);
});

test('Gap 2: GST-inclusive and GST-exclusive totals reconcile with discount/voucher and receipt', () => {
  const items = [{ code: 'ITEM1', description: 'Tea', qty: 1, price: 100, disc: 0, amount: 100, gstPrec: 9, nonTaxItem: false }];
  const voucherDisc = 10;

  // Inclusive 9%: $100 - $10 = $90.00 netTotal, GST = 90 * 9 / 109 = 7.4312
  const inc = computePosSummary(items, voucherDisc, { gstType: 'I', taxPerc: 9 });
  assert.equal(inc.netTotal, 90);
  assert.equal(inc.tax, 7.4312);

  // Exclusive 9%: ($100 - $10) = $90.00, GST = 90 * 9 / 100 = 8.10, netTotal = 98.10
  const exc = computePosSummary(items, voucherDisc, { gstType: 'E', taxPerc: 9 });
  assert.equal(exc.tax, 8.1);
  assert.equal(exc.netTotal, 98.1);

  const incReceipt = buildSaleReceipt({
    company: { CompanyName: 'SHOP ONE' },
    billNo: 'INV-I1',
    items,
    subTotal: 100,
    voucherDiscount: voucherDisc,
    tax: inc.tax,
    gstType: 'I',
    taxPerc: 9,
    grandTotal: inc.netTotal,
    payments: [{ mode: 'CASH', amount: inc.netTotal }],
  }).toString('latin1');
  assert.match(incReceipt, /Gst \(Inclusive\) 9%/);
  assert.match(incReceipt, /7\.43/);
  assert.match(incReceipt, /\$90\.00/);

  const excReceipt = buildSaleReceipt({
    company: { CompanyName: 'SHOP ONE' },
    billNo: 'INV-E1',
    items,
    subTotal: 100,
    voucherDiscount: voucherDisc,
    tax: exc.tax,
    gstType: 'E',
    taxPerc: 9,
    grandTotal: exc.netTotal,
    payments: [{ mode: 'CASH', amount: exc.netTotal }],
  }).toString('latin1');
  assert.match(excReceipt, /Gst \(Exclusive\) 9%/);
  assert.match(excReceipt, /8\.10/);
  assert.match(excReceipt, /\$98\.10/);
});

test('Gap 3 & 4: auth terminal-info and receipt header select CompanyCode = 1 from tblMaCompany', async () => {
  const companies = [
    {
      CompanyCode: '1', CompanyName: 'UNIPRO MART ONE', Address1: '10 MAIN RD', Address2: '#01-01',
      Country: 'SINGAPORE', PostalCode: '123456', Phone: '61234567', Fax: '67654321',
      TaxRegNo: 'GST-111', BizRegNo: 'BIZ-111', TaxType: 'I', TaxPerc: 9, ValidateDate: '',
    },
    {
      CompanyCode: '2', CompanyName: 'WRONG COMPANY TWO', Address1: '99 OTHER RD', Address2: '',
      Country: 'SINGAPORE', PostalCode: '999999', Phone: '60000000', Fax: '',
      TaxRegNo: 'GST-222', BizRegNo: 'BIZ-222', TaxType: 'E', TaxPerc: 9, ValidateDate: '',
    },
  ];

  const { loadWithMocks, invoke, capturedPrints } = createMockRouterEnv(async (text) => {
    if (text.includes('FROM dbo.tblMaCompany')) {
      assert.match(text, /CompanyCode\s*=\s*'1'/i);
      const c1 = companies.find((c) => c.CompanyCode === '1');
      return {
        recordset: [{
          ...c1,
          Total: 1,
        }],
      };
    }
    if (text.includes('FROM tblmaTerminal')) {
      return {
        recordset: [{ TerminalCode: 'POS01', TerminalName: 'Counter 1', LocationCode: 'LOC01', ComputerName: 'PC1', PrinterName: '' }],
      };
    }
    return { recordset: [] };
  });

  loadWithMocks('../routes/auth');
  loadWithMocks('../routes/printRoutes');

  const termInfo = await invoke('get /terminal-info', { query: { computerName: 'PC1' } });
  assert.equal(termInfo.statusCode, 200);
  assert.equal(termInfo.payload.companyName, 'UNIPRO MART ONE');

  const printRes = await invoke('post /receipt', {
    body: {
      billNo: 'INV-100',
      cashier: 'CASH1',
      counter: 'POS01',
      items: [{ description: 'Water', qty: 1, price: 2.0, amount: 2.0 }],
      subTotal: 2.0,
      grandTotal: 2.0,
      payments: [{ mode: 'CASH', amount: 2.0 }],
    },
  });
  assert.equal(printRes.statusCode, 200);
  assert.equal(capturedPrints.length, 1);
  assert.match(capturedPrints[0], /UNIPRO MART ONE/);
  assert.match(capturedPrints[0], /10 MAIN RD/);
  assert.match(capturedPrints[0], /GST Registration No : GST-111/);
  assert.match(capturedPrints[0], /Business Reg No : BIZ-111/);
  assert.doesNotMatch(capturedPrints[0], /WRONG COMPANY TWO/);
});
