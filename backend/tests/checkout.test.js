// JAVITH 23-12-2026,SuMu: DB=NEW review against frmPos1.vb subSave, subPrintReceipt_PD. Keep app-specific integration separate.
// JAVITH 19-12-2026,SuMu: Verify DB=NEW checkout and refund behavior using mocked SQL. This suite never opens a database connection.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const Module = require('node:module');
const jwt = require('jsonwebtoken');
const { reconcileCheckoutTender, reconcileCashRefundTender } = require('../services/checkoutTender');
const { allocateCheckoutLineAmounts } = require('../services/checkoutLineAmounts');
const { checkoutAttempt, formatCheckoutRemarks, stripCheckoutMarker } = require('../services/checkoutAttempt');
const { validateCheckoutVouchers, validateVoucherSettlement } = require('../services/checkoutVouchers');
const { buildSaleReceipt } = require('../utils/receiptBuilder');

const cashier = { isCashier: true, userCode: 'TILLUSER', terminalCode: 'TILL01', locationCode: 'SHOP01' };
const sessionSecret = 'test-secret-only';
const signedCashier = `Bearer ${jwt.sign(cashier, sessionSecret)}`;
const checkoutTime = new Date('2026-12-19T00:04:00.000Z');
const cash = (amount) => ({ payMode: 'CASH', amount });
const nets = (amount, slipNo = 'OK1234') => ({ payMode: 'NETS', amount, slipNo });
const sale = (price = 100) => ({ code: 'STOCK1', description: 'Stock item', qty: 1, price, amount: price });
const base = {
  cashierId: cashier.userCode, terminalCode: cashier.terminalCode, locationCode: cashier.locationCode,
  items: [sale()], netTotal: 100, totalValue: 100, payments: [cash(100)], tenderAmount: 100, balance: 0,
};

function mockCheckout() {
  const calls = [];
  const settings = { refundMode: true, refundAllowed: true };
  const handlers = new Map();
  class Transaction {
    request() { return new Request(); }
    async begin() { calls.push({ name: 'begin' }); }
    async commit() { calls.push({ name: 'commit' }); }
    async rollback() { calls.push({ name: 'rollback' }); }
  }
  class Request {
    constructor() { this.inputs = {}; }
    input(name, _type, value) { this.inputs[name] = value; return this; }
    async execute(name) {
      calls.push({ name, inputs: { ...this.inputs } });
      if (name === settings.failProcedure) throw new Error('Simulated procedure failure.');
      if (name === 'Sp_GetUpdateDepositNo') return { recordset: [{ NextDepositNo: 'DEP01' }] };
      return { recordset: name === 'sp_POS_GetNextPosInvoiceNo' ? [{ NextInvoiceNo: 'INV001' }] : [] };
    }
    async query(text) {
      calls.push({ name: 'query', text, inputs: { ...this.inputs } });
      if (text.includes('LEFT(Remarks, LEN(@markerPrefix))')) return { recordset: settings.saved ? [settings.saved] : [] };
      if (text.includes('AS CheckoutTime')) return { recordset: [{ CheckoutTime: checkoutTime, BusinessDate: '2026-12-19' }] };
      if (text.includes('RefundAllowed')) {
        // JAVITH 23-12-2026,SuMu: Keep signed cashier tests and verify END is independent of F11.
        assert.ok(text.includes("= 'END'"));
        return { recordset: [{ RefundAllowed: settings.refundAllowed }] };
      }
      if (text.includes('ALLOWNEGATIVESTOCK')) return { recordset: [{ Value: '1' }] };
      if (text.includes('FROM tblDepositHeaderCur H WITH')) {
        const header = settings.deposit ? [{ InvoiceCreated: 0, CancelFlag: 'N' }] : [];
        return { recordset: header, recordsets: [header, settings.deposit || []] };
      }
      if (text.includes('FROM tblDepositHeaderCur WITH')) return { recordset: settings.openDeposit ? [{ DepositNo: 'DEP01' }] : [] };
      if (text.includes('FROM tblInvCustomer')) return { recordset: [{ CustomerName: 'Credit Customer', CreditLimit: 60, Outstanding: 20 }] };
      if (text.includes('AS RPPerDollar')) return { recordset: [{ RPPerDollar: 2 }] };
      // JAVITH 21-12-2026,SuMu: Return masters out of order to verify mapping by input ordinal.
      if (text.includes('SELECT inputCodes.Ordinal')) return { recordset: Object.values(this.inputs)
        .map((code, Ordinal) => ({ Ordinal, code, DepartmentCode: 'FOOD', OutputTax: 9 }))
        .filter(row => row.code !== 'MISSING').reverse() };
      if (text.includes('tblInvCashierGroup')) return { recordset: [{
        CashierGroupCode: 'TILL', MaxDiscountAllowed: settings.limit ?? 100, MaxPriceChangeAllowed: 0,
      }] };
      return { recordset: [] };
    }
  }
  const sql = new Proxy({ Transaction, Request }, { get: (object, key) => object[key] ?? (() => key) });
  const pool = { request: () => new Request() };
  const route = require.resolve('../routes/cartRoutes');
  const access = require.resolve('../services/cashRefundAccess');
  const originalLoad = Module._load;
  Module._load = function (name, parent, isMain) {
    if ([route, access].includes(parent?.filename) && name === '../config/db') return { sql, getPool: async () => pool };
    if (parent?.filename === route) {
      if (name === 'express') return { Router: () => new Proxy({}, {
        get(_target, method) { return (path, handler) => handlers.set(`${method} ${path}`, handler); },
      }) };
      if (name === '../services/paramService') return { loadCompanyBillingConfig: async () => ({
        refundMode: settings.refundMode, gstType: settings.gstType || 'Z', taxPerc: 9,
      }) };
      if (['../services/tempCartSyncService', '../services/salesmanService'].includes(name)) return {};
    }
    return originalLoad.call(this, name, parent, isMain);
  };
  try {
    delete require.cache[route];
    delete require.cache[access];
    require(route);
  } finally {
    Module._load = originalLoad;
  }
  async function invoke(path, body, params, authorization) {
    const res = { code: 200, status(code) { this.code = code; return this; }, json(data) { this.body = data; } };
    await handlers.get(path)({ app: { locals: { posSessionSecret: sessionSecret } }, body, params, get: () => authorization }, res);
    return res;
  }
  return {
    settings, calls,
    find(name) { return calls.find((call) => call.name === name)?.inputs; },
    async submit(values = {}, authorization = signedCashier) {
      return invoke('post /checkout', { ...base, ...values }, {}, authorization);
    },
    invoiceStatus: (checkoutId, authorization = signedCashier) => invoke('get /checkout-attempt/:checkoutId', {}, { checkoutId }, authorization),
    submitDeposit: (body) => invoke('post /deposit', body, {}, signedCashier),
    cancelDeposit: (depositNo) => invoke('post /deposits/:depositNo/cancel', {}, { depositNo }, signedCashier),
  };
}

test('cash, split tender, missing terminal reference and wrong change reconcile exactly', () => {
  assert.equal(reconcileCheckoutTender({ payments: [cash(120)], tenderAmount: 120, balance: 20, netTotal: 100 }).finalBalance, 20);
  assert.equal(reconcileCheckoutTender({ payments: [cash(60), nets(60)], netTotal: 100 }).finalBalance, 20);
  assert.throws(() => reconcileCheckoutTender({ payments: [nets(100, '')], netTotal: 100 }), /approval reference/);
  assert.throws(() => reconcileCheckoutTender({ payments: [cash(120)], netTotal: 100, balance: 19 }), /Change due/);
  assert.throws(() => reconcileCashRefundTender({ payments: [nets(-25)], netTotal: -25, tenderAmount: -25, balance: 0, computedNetTotal: -25 }), /cash payout/);
});

test('bill discount and GST reconcile on mixed taxable and zero-rated detail', () => {
  const lines = allocateCheckoutLineAmounts([{ subTotal: 100, gstPrec: 9 }, { subTotal: 20, gstPrec: 0 }],
    { billDiscount: 12, tax: 8.1, gstType: 'E' });
  assert.deepEqual(lines.map(({ netDiscount, gst, netAmount }) => [netDiscount, gst, netAmount]), [[10, 8.1, 90], [2, 0, 18]]);
  assert.equal(allocateCheckoutLineAmounts([{ subTotal: -25, gstPrec: 9 }], { billDiscount: 0, tax: -2.25, gstType: 'E' })[0].gst, -2.25);
});

test('cash checkout saves net cash and the SQL business time', async () => {
  const db = mockCheckout();
  const result = await db.submit({ payments: [cash(120)], tenderAmount: 120, balance: 20 });
  assert.equal(result.code, 200);
  assert.equal(db.find('sp_POS_PayModeDetail').Amount, 100);
  assert.equal(db.find('sp_POS_SalesHeaderSave').sDate, checkoutTime);
  assert.equal(db.calls.at(-1).name, 'commit');
});

test('carton checkout retains exact gross and base-unit quantity despite a rounded unit price', async () => {
  const db = mockCheckout();
  const result = await db.submit({ items: [{ ...sale(1.67), qty: 6, amount: 10, itemType: 'CARTON' }],
    netTotal: 10, totalValue: 10, payments: [cash(10)], tenderAmount: 10 });
  assert.equal(result.code, 200);
  assert.equal(db.find('Sp_POS_SalesDetail').Qty, 6);
  assert.equal(db.find('Sp_POS_SalesDetail').TotalValue, 10);
  assert.equal(db.find('Sp_POS_SalesDetail').NetAmount, 10);
});

// JAVITH 19-12-2026,SuMu: Verify NEW settings against the existing sales and deposit procedures using mocked SQL.
test('company GST overrides client tax and mode on sales and applies to deposits with omitted mode', async () => {
  const db = mockCheckout();
  db.settings.gstType = 'I';
  const bill = { ...base, items: [sale(109)], netTotal: 109, tax: 0, payments: [cash(109)], tenderAmount: 109 };
  assert.equal((await db.submit({ ...bill, gstType: 'Z' })).code, 200);
  assert.equal(db.find('sp_POS_SalesHeaderSave').GstType, 'I');
  assert.equal(db.find('sp_POS_SalesHeaderSave').Gst, 9);
  assert.equal(db.find('Sp_POS_SalesDetail').Gst, 9);
  assert.equal((await db.submitDeposit(bill)).code, 200);
  assert.equal(db.find('sp_SalesDepositHeader').GstType, 'I');
  assert.equal(db.find('sp_SalesDepositDetail').Gst, 9);
});

test('stale exclusive GST totals are rejected before invoice or deposit numbering', async () => {
  const db = mockCheckout();
  db.settings.gstType = 'E';
  assert.equal((await db.submit()).body.code, 'CHECKOUT_TOTAL_CHANGED');
  assert.equal((await db.submitDeposit(base)).body.code, 'CHECKOUT_TOTAL_CHANGED');
  assert.equal(db.find('sp_POS_GetNextPosInvoiceNo'), undefined);
  assert.equal(db.find('Sp_GetUpdateDepositNo'), undefined);
});

test('signed cashier group zero limit blocks sale and deposit discounts, exact cap permits them', async () => {
  const db = mockCheckout();
  db.settings.limit = 0;
  const bill = { ...base, billDiscount: 10, netTotal: 90, payments: [cash(90)], tenderAmount: 90 };
  assert.equal((await db.submit(bill)).body.code, 'CASHIER_DISCOUNT_LIMIT');
  assert.equal((await db.submitDeposit(bill)).body.code, 'CASHIER_DISCOUNT_LIMIT');
  assert.equal(db.find('sp_POS_GetNextPosInvoiceNo'), undefined);
  assert.equal(db.find('Sp_GetUpdateDepositNo'), undefined);
  assert.equal(db.calls.find((c) => c.text?.includes('tblInvCashierGroup')).inputs.cashierCode, cashier.userCode);
  db.settings.limit = 10;
  assert.equal((await db.submit(bill)).code, 200);
  assert.equal((await db.submitDeposit(bill)).code, 200);
  assert.equal(db.find('sp_SalesDepositDetail').NetDiscount, 10);
});

test('unconfirmed external payments never allocate an invoice', async () => {
  const db = mockCheckout();
  const result = await db.submit({ payments: [nets(100, '')] });
  assert.equal(result.body.code, 'INVALID_TENDER');
  assert.equal(db.find('sp_POS_GetNextPosInvoiceNo'), undefined);
  assert.equal(db.calls.at(-1).name, 'rollback');
});

test('an existing checkout returns its invoice without invoking the save procedures', async () => {
  const db = mockCheckout();
  const checkoutId = 'checkout-replay-0001';
  const marker = checkoutAttempt({ ...base, checkoutId });
  db.settings.saved = { InvoiceNo: 'SAVED01', NetTotal: 100, TenderAmount: 100, Balance: 0,
    Remarks: formatCheckoutRemarks('Cashier note', marker) };
  const result = await db.submit({ checkoutId });
  assert.equal(result.body.invoiceNo, 'SAVED01');
  assert.equal(result.body.replayed, true);
  assert.equal(db.find('sp_POS_GetNextPosInvoiceNo'), undefined);
  assert.equal(stripCheckoutMarker(db.settings.saved.Remarks), 'Cashier note');
  assert.equal((await db.invoiceStatus(checkoutId)).body.invoiceNo, 'SAVED01');
  assert.equal((await db.invoiceStatus(checkoutId, '')).code, 401);
  assert.equal((await db.submit({ checkoutId, payments: [cash(110)], tenderAmount: 110, balance: 10 })).code, 409);
});

test('deposit retries return the original advance and cancellation requires an open shop deposit', async () => {
  const db = mockCheckout();
  const request = { ...base, checkoutId: 'deposit-replay-0001', tenderAmount: 30, payments: [cash(30)] };
  db.settings.saved = { InvoiceNo: 'DEP01', NetTotal: 100, TenderAmount: 30, Balance: 0,
    Remarks: formatCheckoutRemarks('', checkoutAttempt(request)) };
  const depositResult = await db.submitDeposit(request);
  assert.equal(depositResult.body.depositPaidAmount, 30);
  assert.equal(depositResult.body.replayed, true);
  assert.equal(db.find('Sp_GetUpdateDepositNo'), undefined);
  assert.equal((await db.cancelDeposit('DEP01')).code, 409);
  db.settings.openDeposit = true;
  assert.equal((await db.cancelDeposit('DEP01')).code, 200);
  assert.equal(db.find('sp_SalesDepositBillCancel').Location, cashier.locationCode);
});

test('a converted multi-mode deposit merges the same mode and applies change to new cash only', async () => {
  const db = mockCheckout();
  db.settings.deposit = [cash(10), nets(20)];
  const result = await db.submit({ depositNo: 'DEP01', payments: [cash(80)], tenderAmount: 80, balance: 10 });
  assert.equal(result.code, 200);
  assert.deepEqual(db.calls.filter(({ name }) => name === 'sp_POS_PayModeDetail').map(({ inputs }) => [inputs.PayMode, inputs.Amount]),
    [['CASH', 80], ['NETS', 20]]);
  assert.ok(db.calls.some(({ text }) => text?.includes('SET InvoiceCreated = 1')));
});

test('credit charges only the split credit amount and keeps the separate member on the sale', async () => {
  const db = mockCheckout();
  const result = await db.submit({ payments: [cash(60), { payMode: 'CREDIT', amount: 40 }], customerCode: 'CUST01', memberCode: 'MEM01' });
  assert.equal(result.code, 200);
  assert.equal(db.find('sp_POS_SalesHeaderSave').MemberCode, 'MEM01');
  assert.equal(db.find('sp_POS_SalesHeaderSave').RewardPoint, 200);
  assert.equal(db.find('sp_creditSalesinvoiceHeader').CustomerCode, 'CUST01');
  assert.equal(db.find('sp_creditSalesinvoiceHeader').TenderAmount, 40);
  assert.equal(db.find('sp_insert_AccountsReceiptHeader').receiptDate, '2026-12-19');
  assert.ok(db.find('sp_PostSalesInvoice'));
});

test('duplicate credit item codes are rejected before numbering', async () => {
  const db = mockCheckout();
  const result = await db.submit({ items: [sale(50), sale(50)], payments: [cash(60), { payMode: 'CREDIT', amount: 40 }] });
  assert.equal(result.body.code, 'CREDIT_LINES_UNSUPPORTED');
  assert.equal(db.find('sp_POS_GetNextPosInvoiceNo'), undefined);
});

test('cash refund uses signed stock and money and rolls back if saving payment fails', async () => {
  const db = mockCheckout();
  const refund = { cashRefund: true, items: [{ ...sale(25), qty: -1, amount: -25 }], netTotal: -25,
    totalValue: -25, payments: [cash(-25)], tenderAmount: -25 };
  assert.equal((await db.submit(refund, '')).code, 401);
  assert.equal((await db.submit(refund)).code, 200);
  assert.equal(db.find('Sp_POS_SalesDetail').Qty, -1);
  assert.equal(db.find('sp_POS_PayModeDetail').Amount, -25);
  db.settings.failProcedure = 'sp_POS_PayModeDetail';
  assert.equal((await db.submit(refund)).code, 500);
  assert.equal(db.calls.at(-1).name, 'rollback');
});

test('voucher master determines denomination and points and rejects duplicated face values', async () => {
  const master = { VAmount: 5, RPUsage: 20, ValueCount: 1 };
  const sql = { Request: class { input() {} async query() { return { recordset: [master] }; } }, VarChar: () => null };
  const selection = [{ voucherCode: 'V5', voucherAmount: 5, voucherTotal: 10, denomination: 2, usagePoints: 1 }];
  const member = await validateCheckoutVouchers(sql, {}, selection, true);
  assert.equal(member[0].usagePoints, 40);
  assert.doesNotThrow(() => validateVoucherSettlement([], member, [{ payMode: 'REDEEM', amount: 10 }],
    [{ PayMode: 'REDEEM', isMember: true }], 0, 0));
  assert.throws(() => validateVoucherSettlement([], member, [], [], 5, 10), /does not match/);
  master.ValueCount = 2;
  await assert.rejects(validateCheckoutVouchers(sql, {}, selection, true), /ambiguous/);
});

test('refund and deposit receipts stay distinct across all configured templates', () => {
  for (const template of ['Template1', 'Template2', 'Template3']) {
    const params = { company: { CompanyName: 'Test' }, template, items: [], subTotal: -25, grandTotal: -25,
      tendered: -25, payments: [{ mode: 'CASH', amount: -25 }] };
    assert.match(buildSaleReceipt(params).toString(), /Cash Refund\s*:\s*\$25\.00/);
    assert.match(buildSaleReceipt({ ...params, isDeposit: true, grandTotal: 100, tendered: 25 }).toString(), /DEPOSIT RECEIPT/);
  }
});

test('the print route kicks the drawer only on the first cash copy and reports spooler failure', async () => {
  const printRoute = require.resolve('../routes/printRoutes');
  const buffers = [];
  let handler, acceptPrint = true;
  const original = Module._load;
  Module._load = function (name, parent, isMain) {
    if (parent?.filename === printRoute) {
      if (name === 'express') return { Router: () => ({ get() {}, post(path, fn) { if (path === '/receipt') handler = fn; } }) };
      // JAVITH 21-12-2026,SuMu: Keep drawer-pulse assertion (requires explicit tblMaTerminal.CashDrawerInterface = 'P').
      if (name === '../config/db') return {
        sql: { VarChar: () => 'VarChar' },
        getPool: async () => ({
          request: () => ({
            input() { return this; },
            query: async (sqlText) => {
              if (String(sqlText).toUpperCase().includes('TBLMATERMINAL')) {
                return { recordset: [{ TerminalCode: 'TILL01', PrinterRequired: 1, CashDrawerInterface: 'P' }] };
              }
              return { recordset: [{
                CompanyName: 'Test Shop', Country: 'Singapore', PostalCode: '123456', Fax: '88880000',
                TaxRegNo: 'GST123', BizRegNo: 'REG456',
              }] };
            },
          }),
        }),
      };
      if (name === '../config/configService') return { getAllConfig: () => ({ PrintReceipt: 2 }) };
      if (name === '../utils/rawPrinter') return {
        getActiveReceiptPrinter: async () => 'Mock printer',
        sendRawToPrinterAsync: async (_printer, buffer) => { buffers.push(buffer); return acceptPrint; },
      };
    }
    return original.call(this, name, parent, isMain);
  };
  try {
    require(printRoute);
  } finally {
    Module._load = original;
  }
  const print = async (extra) => {
    buffers.length = 0;
    const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
    await handler({ body: { terminalCode: 'TILL01', billNo: 'INV001', template: 'Template1', items: [], grandTotal: 100, ...extra } }, res);
    return res;
  };
  const pulses = () => buffers.map((buffer) => buffer.includes(Buffer.from([0x1b, 0x70, 0, 0x19, 0x32])));
  assert.equal((await print({ payments: [{ mode: 'CASH', amount: 100 }] })).code, 200);
  assert.deepEqual(pulses(), [true, false]);
  assert.match(buffers[0].toString(), /Singapore - 123456/);
  assert.match(buffers[0].toString(), /Fax : 88880000/);
  assert.match(buffers[0].toString(), /GST Registration No : GST123/);
  assert.match(buffers[0].toString(), /Business Reg No : REG456/);
  assert.equal((await print({ payments: [{ mode: 'NETS', amount: 100 }] })).code, 200);
  assert.deepEqual(pulses(), [false, false]);
  assert.equal((await print({ payments: [{ mode: 'CASH', amount: 100 }], isReprint: true })).code, 200);
  assert.deepEqual(pulses(), [false, false]);
  acceptPrint = false;
  assert.equal((await print({})).code, 500);
});

// JAVITH 21-12-2026,SuMu: Fetch each distinct master once without merging sale lines or dropping missing inventory.
test('checkout batches distinct SKUs and preserves repeated sale lines in original order', async () => {
  const db = mockCheckout();
  const items = [sale(20), { ...sale(50), code: 'STOCK2' }, sale(30)];
  const result = await db.submit({ items });
  assert.equal(result.code, 200);
  const reads = db.calls.filter(c => c.text?.includes('SELECT inputCodes.Ordinal'));
  assert.equal(reads.length, 1);
  assert.deepEqual(Object.values(reads[0].inputs), ['STOCK1', 'STOCK2']);
  assert.deepEqual(db.calls.filter(c => c.name === 'Sp_POS_SalesDetail').map(c => [c.inputs.InventoryCode, c.inputs.NetAmount]),
    [['STOCK1',20], ['STOCK2',50], ['STOCK1',30]]);
});

test('a missing item in a checkout batch rolls back before saving a detail', async () => {
  const db = mockCheckout();
  const result = await db.submit({ items: [sale(40), { ...sale(60), code: 'MISSING' }] });
  assert.equal(result.code, 400);
  assert.equal(result.body.code, 'ITEM_NOT_FOUND');
  assert.ok(db.calls.some(c => c.name === 'rollback'));
  assert.ok(!db.calls.some(c => c.name === 'Sp_POS_SalesDetail'));
});
