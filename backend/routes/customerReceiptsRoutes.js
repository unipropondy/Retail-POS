// ==============================================================================
// Author: JAVITH, BAVANI
// Project: Supermarket Retail POS
// Module: Customer Receipts & Settlement (frmCustomerReceipts.vb & frmCustomerReceiveEntry.vb)
// File: backend/routes/customerReceiptsRoutes.js
// Description: Implements complete VB.NET Customer Receipt workflow:
//              1. GET /api/customer-receipts/list - sp_search_CustomerReceipt_POS & sp_load_CustomerReceiptHeader
//              2. GET /api/customer-receipts/next-number - sp_ReceiptNumber / sp_NextReceiptNumber
//              3. GET /api/customer-receipts/invoices/:customerCode - sp_GetCustomerReceiptDetail
//              4. GET /api/customer-receipts/paymodes-banks - tblInvPaymode & sp_load_BankCode
//              5. POST /api/customer-receipts/save - subSave() with sp_insert_AccountsReceiptHeader,
//                 sp_insert_tblAccountsReceiptDetail, sp_update_AccountsReceivable & sp_UpdateReceiptNo
//              6. POST /api/customer-receipts/reprint - Thermal receipt reprinting
// ==============================================================================

const express = require('express');
const router = express.Router();
const sql = require('mssql');
const { getPool } = require('../config/db');
const { sendRawToPrinter, getActiveReceiptPrinter } = require('../utils/rawPrinter');
const { buildCustomerReceivableReceipt } = require('../utils/receiptBuilder');

// ------------------------------------------------------------------------------
// 1. GET /api/customer-receipts/list?search=
// Equivalent to VB.NET:
//   - If search text: sp_search_CustomerReceipt_POS @searchtext
//   - If empty: sp_load_CustomerReceiptHeader
// Returns:
//   Table 0: Uncleared records (Customer-wise outstanding BalanceAmt, TranAmt)
//   Table 1: Cleared records (ReceiptNo, ChequeNo, ChequeAmt, ClearedDate, etc.)
// ------------------------------------------------------------------------------
router.get('/list', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'Database unreachable' });

    const search = String(req.query.search || '').trim();
    let result;

    if (search) {
      // Execute flexible search matching CustomerCode, CustomerName, TranNo or ReceiptNo
      const request = pool.request();
      request.input('searchtext', sql.VarChar(50), search);
      result = await request.query(`
        SELECT 
          CustomerCode, CustomerName, '' as ChequeNo, '' as ChequeDate, '' as ChequeAmt,
          '' as ReceiptNo, '' as ClearedDate,
          ISNULL(SUM(Case TranType when 'ARIN' then BalanceAmt When 'ARSR' then -1* BalanceAmt When 'ARDN' then BalanceAmt when 'ARCN' then -1* BalanceAmt when 'ARRE' then 0 End),0) as BalanceAmt,
          IsNull(SUM(Case Trantype when 'ARIN' then (TranAmt-PaidAmt) When 'ARSR' then -1* (TranAmt-PaidAmt) When 'ARDN' then (TranAmt-PaidAmt) when 'ARCN' then -1* (TranAmt-PaidAmt) when 'ARRE' then 0 End),0) as TranAmt
        FROM tblAccountsReceivable AR WITH (NOLOCK)
        WHERE (
          AR.CustomerCode LIKE '%' + @searchtext + '%' OR 
          AR.CustomerName LIKE '%' + @searchtext + '%' OR
          AR.TranNo LIKE '%' + @searchtext + '%'
        )
          AND AR.BalanceAmt <> 0
        GROUP BY AR.CustomerCode, AR.CustomerName
        ORDER BY AR.CustomerCode;

        SELECT 
          ARH.CustomerCode, ARH.CustomerName, ARH.ReceiptNo, ARH.ChequeNo,
          convert(varchar(10), ARH.ChequeDate, 103) as ChequeDate,
          convert(decimal(12,2), ARH.ChequeAmt) as ChequeAmt,
          convert(varchar(10), ARH.ChequeDate, 103) as ClearedDate,
          ChequeStatus
        FROM tblAccountsReceiptHeader ARH WITH (NOLOCK)
        WHERE (
          ARH.CustomerCode LIKE '%' + @searchtext + '%' OR 
          ARH.CustomerName LIKE '%' + @searchtext + '%' OR
          ARH.ReceiptNo LIKE '%' + @searchtext + '%' OR
          ARH.ChequeNo LIKE '%' + @searchtext + '%'
        )
        ORDER BY ARH.CreateDate DESC;
      `);
    } else {
      result = await pool.request().execute('sp_load_CustomerReceiptHeader');
    }

    const uncleared = (result.recordsets && result.recordsets[0]) ? result.recordsets[0].map(row => ({
      CustomerCode: String(row.CustomerCode || '').trim(),
      CustomerName: String(row.CustomerName || '').trim(),
      BalanceAmt: Number(row.BalanceAmt) || 0,
      TranAmt: Number(row.TranAmt) || 0,
      ChequeNo: String(row.ChequeNo || '').trim(),
      ChequeAmt: Number(row.ChequeAmt) || 0,
      ChequeDate: String(row.ChequeDate || '').trim(),
      ReceiptNo: String(row.ReceiptNo || '').trim(),
      ClearedDate: String(row.ClearedDate || '').trim(),
    })) : [];

    const cleared = (result.recordsets && result.recordsets[1]) ? result.recordsets[1].map(row => ({
      CustomerCode: String(row.CustomerCode || '').trim(),
      CustomerName: String(row.CustomerName || '').trim(),
      ReceiptNo: String(row.ReceiptNo || '').trim(),
      ChequeNo: String(row.ChequeNo || '').trim(),
      ChequeAmt: Number(row.ChequeAmt) || 0,
      ChequeDate: String(row.ChequeDate || '').trim(),
      ClearedDate: String(row.ClearedDate || '').trim(),
      ChequeStatus: String(row.ChequeStatus || '').trim(),
    })) : [];

    return res.json({
      success: true,
      uncleared,
      cleared,
    });
  } catch (err) {
    console.error('❌ [CUSTOMER RECEIPTS LIST ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ------------------------------------------------------------------------------
// 2. GET /api/customer-receipts/next-number
// Auto-generates next receipt number using sp_ReceiptNumber / sp_NextReceiptNumber
// ------------------------------------------------------------------------------
router.get('/next-number', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'Database unreachable' });

    let nextReceiptNo = '';
    try {
      const q = await pool.request().query('DECLARE @out varchar(20); EXEC sp_ReceiptNumber @out OUTPUT; SELECT @out AS outVal;');
      nextReceiptNo = String(q.recordset[0]?.outVal || '').trim();
    } catch (spErr) {
      console.warn('⚠️ [SP_RECEIPTNUMBER WARN]:', spErr.message);
    }

    if (!nextReceiptNo) {
      // JAVITH 21-12-2026,SuMu: Keep existing NextReceiptNo fallback lookup and scope tblMaCompany to CompanyCode = '1'.
      const compRes = await pool.request().query("SELECT TOP 1 LocationCode, ISNULL(NextReceiptNo, 1) AS NextReceiptNo FROM tblMaCompany WHERE CompanyCode = '1'");
      const loc = String(compRes.recordset[0]?.LocationCode || '').trim().slice(0, 2);
      const nextNum = parseInt(compRes.recordset[0]?.NextReceiptNo || 1, 10);
      nextReceiptNo = `${loc}${18000000 + nextNum}`;
    }

    return res.json({
      success: true,
      receiptNo: nextReceiptNo,
    });
  } catch (err) {
    console.error('❌ [GET NEXT RECEIPT NUMBER ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ------------------------------------------------------------------------------
// 3. GET /api/customer-receipts/invoices/:customerCode
// Equivalent to VB.NET:
//   frmCustomerReceiveEntry.vb -> fncGetCustomerReceiptData() -> sp_GetCustomerReceiptDetail @customerCode
// Returns:
//   Table 0: List of outstanding credit invoices for the customer (TranNo, TranDate, TranType, ReferenceNo, TAmt, PAmt, BAmt, etc.)
//   Table 1: Historical receipts settled for this customer
// ------------------------------------------------------------------------------
router.get('/invoices/:customerCode', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'Database unreachable' });

    const customerCode = String(req.params.customerCode || '').trim();
    if (!customerCode) {
      return res.status(400).json({ success: false, message: 'Customer code is required' });
    }

    const request = pool.request();
    request.input('customerCode', sql.VarChar(100), customerCode);
    const result = await request.execute('sp_GetCustomerReceiptDetail');

    const rawInvoices = (result.recordsets && result.recordsets[0]) ? result.recordsets[0] : [];
    const rawHistory = (result.recordsets && result.recordsets[1]) ? result.recordsets[1] : [];

    const invoices = rawInvoices.map(row => ({
      TranNo: String(row.TranNo || '').trim(),
      TranDate: Array.isArray(row.TranDate) ? row.TranDate[0] : String(row.TranDate || '').trim(),
      TranType: String(row.TranType || 'ARIN').trim(),
      ReferenceNo: String(row.ReferenceNo || '').trim(),
      ReferenceDate: Array.isArray(row.ReferenceDate) ? row.ReferenceDate[0] : String(row.ReferenceDate || '').trim(),
      CustomerCode: String(row.CustomerCode || '').trim(),
      CustomerName: String(row.CustomerName || '').trim(),
      TAmt: Number(row.TAmt) || 0,
      PAmt: Number(row.PAmt) || 0,
      BAmt: Number(row.BAmt) || 0,
      STranAmt: Number(row.STranAmt) || 0,
      AmtToPay: 0.00,
      Remarks: String(row.Remarks || '').trim(),
      CurrCode: String(row.CurrCode || 'SGD').trim(),
      CurrRate: Number(row.CurrRate) || 1,
      FTranAmt: Number(row.FTranAmt) || Number(row.TAmt) || 0,
    }));

    const history = rawHistory.map(row => ({
      ReceiptNo: String(row.ReceiptNo || '').trim(),
      TranDate: String(row.TranDate || '').trim(),
      TranType: String(row.TranType || '').trim(),
      ReferenceNo: String(row.ReferenceNo || '').trim(),
      TAmt: Number(row.TAmt) || 0,
      PAmt: Number(row.PAmt) || 0,
      BAmt: Number(row.BAmt) || 0,
      Remarks: String(row.Remarks || '').trim(),
    }));

    return res.json({
      success: true,
      customerCode,
      invoices,
      history,
    });
  } catch (err) {
    console.error('❌ [CUSTOMER RECEIPT DETAIL ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ------------------------------------------------------------------------------
// 4. GET /api/customer-receipts/paymodes-banks
// Loads active Paymodes from tblInvPaymode and Bank list from sp_load_BankCode / tblMaBank
// Matches frmCustomerReceiveEntry.vb LoadPaymode() and LoadBankCode()
// ------------------------------------------------------------------------------
router.get('/paymodes-banks', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'Database unreachable' });

    // Load active payment modes
    const paymodesRes = await pool.request().query(`
      SELECT 
        RTRIM(LTRIM(PayMode)) AS PayMode,
        RTRIM(LTRIM(Description)) AS Description
      FROM tblInvPaymode WITH (NOLOCK)
      WHERE Active = 1
      ORDER BY Position ASC
    `);

    // Load banks from sp_load_BankCode / tblMaBank
    let banks = [];
    try {
      const bankSpRes = await pool.request().execute('sp_load_BankCode');
      if (bankSpRes.recordset && bankSpRes.recordset.length > 0) {
        banks = bankSpRes.recordset.map(row => ({
          BankCode: String(row.BankCode || '').trim(),
          Description: String(row.Description || '').trim(),
        }));
      }
    } catch (bErr) {
      console.warn('⚠️ [BANK SP WARN]:', bErr.message);
    }

    if (banks.length === 0) {
      try {
        const banksRes = await pool.request().query(`
          SELECT 
            RTRIM(LTRIM(BankCode)) AS BankCode,
            RTRIM(LTRIM(Description)) AS Description
          FROM tblMaBank WITH (NOLOCK)
          ORDER BY BankCode ASC
        `);
        banks = (banksRes.recordset || []).map(row => ({
          BankCode: String(row.BankCode || '').trim(),
          Description: String(row.Description || '').trim(),
        }));
      } catch (tblErr) {}
    }

    // Default fallback bank list if tblMaBank table is empty in current store DB
    if (banks.length === 0) {
      banks = [
        { BankCode: 'CASH', Description: 'CASH ACCOUNT' },
        { BankCode: 'DBS', Description: 'DBS BANK' },
        { BankCode: 'OCBC', Description: 'OCBC BANK' },
        { BankCode: 'UOB', Description: 'UNITED OVERSEAS BANK' },
      ];
    }

    return res.json({
      success: true,
      paymodes: paymodesRes.recordset || [],
      banks,
    });
  } catch (err) {
    console.error('❌ [PAYMODES/BANKS LOAD ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

function normalizeToSqlDate(val) {
  if (!val) return new Date().toISOString().slice(0, 10);
  if (Array.isArray(val)) val = val[0];
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  const str = String(val).trim();
  const dmyMatch = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (dmyMatch) {
    const day = dmyMatch[1].padStart(2, '0');
    const month = dmyMatch[2].padStart(2, '0');
    const year = dmyMatch[3];
    return `${year}-${month}-${day}`;
  }
  const ymdMatch = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (ymdMatch) {
    return `${ymdMatch[1]}-${ymdMatch[2].padStart(2, '0')}-${ymdMatch[3].padStart(2, '0')}`;
  }
  return str;
}

// ------------------------------------------------------------------------------
// 5. POST /api/customer-receipts/save
// Equivalent to VB.NET: frmCustomerReceiveEntry.vb -> subSave()
// Complete Transaction Flow:
//   1. Open connection & BeginTransaction
//   2. Generate Next Receipt No via sp_ReceiptNumber
//   3. sp_insert_AccountsReceiptHeader
//   4. Loop items where amountToPay > 0:
//        - sp_insert_tblAccountsReceiptDetail
//        - sp_update_AccountsReceivable (update BalanceAmt, PaidAmt)
//   5. sp_UpdateReceiptNo (increments tblMaCompany.NextReceiptNo and binds receipt number)
//   6. CommitTransaction
//   7. Auto-spool official receipt to active thermal printer
// ------------------------------------------------------------------------------
router.post('/save', async (req, res) => {
  const pool = await getPool();
  if (!pool) return res.status(503).json({ success: false, message: 'Database unreachable' });

  const transaction = new sql.Transaction(pool);
  try {
    const {
      customerCode,
      customerName,
      receiptDate, // format YYYY-MM-DD or DD/MM/YYYY
      payMode, // e.g., 'CASH', 'CHQ', 'NETS'
      bankCode,
      bankName,
      chequeNo,
      chequeDate,
      totalAmount, // total receipt collection amount
      refBillNo,
      remarks,
      items, // array of { tranNo, tranDate, tranType, referenceNo, referenceDate, tranAmt, paidAmt, amountToPay, balanceAmt, currCode, currRate, fTranAmt }
      cashierId,
      terminalCode,
      printerName,
    } = req.body;

    const nTotalAmount = parseFloat(Number(totalAmount || 0).toFixed(2));
    if (nTotalAmount <= 0) {
      return res.status(400).json({ success: false, message: 'Receipt amount must be greater than zero.' });
    }

    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, message: 'No invoices selected to settle.' });
    }

    const payModeVal = String(payMode || 'CASH').trim();
    const bankCodeVal = String(bankCode || (payModeVal === 'CASH' ? 'CASH' : '')).trim();
    const bankNameVal = String(bankName || (payModeVal === 'CASH' ? 'CASH ACCOUNT' : '')).trim();
    const chequeNoVal = String(chequeNo || (payModeVal === 'CASH' ? 'CASH' : '')).trim();
    // JAVITH 02-12-2026,SuMu: Kept receipt save logic; removed hardcoded 'UPS' and 'HQ-POS-01' fallbacks.
    const userId = String(cashierId || '').trim().slice(0, 10);
    const termCode = String(terminalCode || '').trim();
    if (!userId || !termCode) {
      return res.status(400).json({ success: false, code: 'SESSION_REQUIRED', message: 'cashierId and terminalCode are required.' });
    }
    const sReceiptDate = normalizeToSqlDate(receiptDate);
    const sChequeDate = normalizeToSqlDate(chequeDate || sReceiptDate);

    await transaction.begin();

    // 1. Generate Next Receipt No via sp_ReceiptNumber (or fallback to company calculation)
    let generatedReceiptNo = '';
    try {
      const qNum = new sql.Request(transaction);
      const resNum = await qNum.query('DECLARE @out varchar(20); EXEC sp_ReceiptNumber @out OUTPUT; SELECT @out AS outVal;');
      generatedReceiptNo = String(resNum.recordset[0]?.outVal || '').trim();
    } catch (numErr) {
      console.warn('⚠️ [RECEIPT NUMBER SP WARN]:', numErr.message);
    }

    if (!generatedReceiptNo) {
      const compReq = new sql.Request(transaction);
      // JAVITH 21-12-2026,SuMu: Keep existing NextReceiptNo fallback lookup and scope tblMaCompany to CompanyCode = '1'.
      const compRes = await compReq.query("SELECT TOP 1 LocationCode, ISNULL(NextReceiptNo, 1) AS NextReceiptNo FROM tblMaCompany WHERE CompanyCode = '1'");
      const loc = String(compRes.recordset[0]?.LocationCode || '').trim().slice(0, 2);
      const nextNum = parseInt(compRes.recordset[0]?.NextReceiptNo || 1, 10);
      generatedReceiptNo = `${loc}${18000000 + nextNum}`;
    }

    console.log(`🧾 [RECEIPT PROCESSING]: Generated ReceiptNo ${generatedReceiptNo} for Customer ${customerCode} ($${nTotalAmount})`);

    // 2. Insert into tblAccountsReceiptHeader via sp_insert_AccountsReceiptHeader
    const hdrReq = new sql.Request(transaction);
    hdrReq.input('receiptNo', sql.VarChar(20), generatedReceiptNo);
    hdrReq.input('receiptDate', sql.VarChar(20), sReceiptDate);
    hdrReq.input('voucherRef', sql.VarChar(20), String(refBillNo || '').slice(0, 20));
    hdrReq.input('customerCode', sql.VarChar(20), String(customerCode).trim().slice(0, 20));
    hdrReq.input('customerName', sql.VarChar(50), String(customerName || '').trim().slice(0, 50));
    hdrReq.input('receiptType', sql.VarChar(20), payModeVal.slice(0, 20));
    hdrReq.input('chequeNo', sql.VarChar(20), chequeNoVal.slice(0, 20));
    hdrReq.input('chequeDate', sql.VarChar(20), sChequeDate);
    hdrReq.input('chequeAmt', sql.Decimal(18, 4), nTotalAmount);
    hdrReq.input('bankCode', sql.VarChar(20), bankCodeVal.slice(0, 20));
    hdrReq.input('bankName', sql.VarChar(50), bankNameVal.slice(0, 50));
    hdrReq.input('chequeStatus', sql.VarChar(20), payModeVal === 'CASH' ? 'CLEARED' : 'PENDING');
    hdrReq.input('remarks', sql.VarChar(100), String(remarks || '').slice(0, 100));
    hdrReq.input('createUser', sql.VarChar(20), userId);
    await hdrReq.execute('sp_insert_AccountsReceiptHeader');

    // Update terminalCode on the receipt header
    const updTerm = new sql.Request(transaction);
    updTerm.input('rNo', sql.VarChar(20), generatedReceiptNo);
    updTerm.input('term', sql.VarChar(20), termCode);
    await updTerm.query('UPDATE tblAccountsReceiptHeader SET TerminalCode = @term WHERE ReceiptNo = @rNo');

    // 3. Process each line item
    let settledItemsCount = 0;
    const settledReceiptItems = [];
    for (const item of items) {
      const amtToPay = parseFloat(Number(item.amountToPay || 0).toFixed(2));
      if (amtToPay > 0) {
        settledItemsCount++;
        const tranNo = String(item.tranNo).trim();
        const tranDate = normalizeToSqlDate(item.tranDate || sReceiptDate);
        const refDate = normalizeToSqlDate(item.referenceDate || tranDate);
        const tranType = String(item.tranType || 'ARIN').trim();
        const refNo = String(item.referenceNo || '').trim();
        const tranAmt = Number(item.tranAmt) || amtToPay;
        const currentPaid = Number(item.paidAmt) || 0;
        const newPaidAmt = parseFloat((currentPaid + amtToPay).toFixed(2));
        const newBalanceAmt = Math.max(0, parseFloat((tranAmt - newPaidAmt).toFixed(2)));

        // 3a. Insert detail record via sp_insert_tblAccountsReceiptDetail
        const dtlReq = new sql.Request(transaction);
        dtlReq.input('receiptNo', sql.VarChar(20), generatedReceiptNo);
        dtlReq.input('tranNo', sql.VarChar(20), tranNo.slice(0, 20));
        dtlReq.input('tranDate', sql.VarChar(20), tranDate);
        dtlReq.input('trantype', sql.VarChar(20), tranType.slice(0, 20));
        dtlReq.input('referenceNo', sql.VarChar(20), refNo.slice(0, 20));
        dtlReq.input('payMode', sql.VarChar(1), payModeVal.slice(0, 1));
        dtlReq.input('tranAmt', sql.Decimal(18, 4), tranAmt);
        dtlReq.input('paidUp', sql.Decimal(18, 4), amtToPay);
        dtlReq.input('balanceAmt', sql.Decimal(18, 4), newBalanceAmt);
        dtlReq.input('createUser', sql.VarChar(20), userId);
        await dtlReq.execute('sp_insert_tblAccountsReceiptDetail');

        // 3b. Update Accounts Receivable balance via sp_update_AccountsReceivable
        const arReq = new sql.Request(transaction);
        arReq.input('tranNo', sql.VarChar(20), tranNo.slice(0, 20));
        arReq.input('tranDate', sql.VarChar(20), tranDate);
        arReq.input('trantype', sql.VarChar(20), tranType.slice(0, 20));
        arReq.input('referenceNo', sql.VarChar(20), refNo.slice(0, 20));
        arReq.input('referenceDate', sql.VarChar(20), refDate);
        arReq.input('customerCode', sql.VarChar(20), String(customerCode).trim().slice(0, 20));
        arReq.input('customerName', sql.VarChar(50), String(customerName || '').trim().slice(0, 50));
        arReq.input('tranAmt', sql.Decimal(18, 4), tranAmt);
        arReq.input('debitAmt', sql.Decimal(18, 4), 0);
        arReq.input('creditAmt', sql.Decimal(18, 4), 0);
        arReq.input('balanceAmt', sql.Decimal(18, 4), newBalanceAmt);
        arReq.input('paidAmt', sql.Decimal(18, 4), newPaidAmt);
        arReq.input('remarks', sql.VarChar(100), String(remarks || '').slice(0, 100));
        arReq.input('currCode', sql.VarChar(20), String(item.currCode || 'SGD').slice(0, 20));
        arReq.input('currRate', sql.Money, Number(item.currRate) || 1);
        arReq.input('ftranAmt', sql.Decimal(18, 4), Number(item.fTranAmt) || tranAmt);
        arReq.input('createUser', sql.VarChar(20), userId);
        await arReq.execute('sp_update_AccountsReceivable');

        settledReceiptItems.push({
          tranNo,
          tranDate,
          refNo,
          paidUp: amtToPay,
          balanceAmt: newBalanceAmt,
        });

        console.log(`✅ [AR SETTLED]: ${tranNo} Paid: +$${amtToPay} (Total Paid: $${newPaidAmt}, Balance: $${newBalanceAmt})`);
      }
    }

    if (settledItemsCount === 0) {
      await transaction.rollback();
      return res.status(400).json({ success: false, message: 'Please specify Amount To Pay greater than zero for at least one invoice.' });
    }

    // 4. Increment Company NextReceiptNo via sp_UpdateReceiptNo
    try {
      const updReq = new sql.Request(transaction);
      updReq.input('ReceiptNo', sql.VarChar(20), generatedReceiptNo);
      await updReq.execute('sp_UpdateReceiptNo');
    } catch (updErr) {
      console.warn('⚠️ [SP_UPDATERECEIPTNO WARN]:', updErr.message);
      const compUpd = new sql.Request(transaction);
      await compUpd.query('UPDATE tblMaCompany SET NextReceiptNo = ISNULL(NextReceiptNo, 0) + 1');
    }

    // 5. Commit Transaction
    await transaction.commit();
    console.log(`🎉 [RECEIPT SAVED SUCCESSFULLY]: ${generatedReceiptNo} committed for $${nTotalAmount}`);

    // 6. Optional auto-spool to receipt printer
    let printed = false;
    try {
      let company = { CompanyName: 'RETAIL SUPERMARKET', Address1: 'SINGAPORE', GSTRegNo: '' };
      // JAVITH 21-12-2026,SuMu: Keep existing auto-print company lookup and scope tblMaCompany to CompanyCode = '1'.
      const compRes = await pool.request().query("SELECT TOP 1 * FROM tblMaCompany WHERE CompanyCode = '1'");
      if (compRes.recordset.length > 0) {
        const c = compRes.recordset[0];
        company = {
          CompanyName: (c.CompanyName || c.Company_Name || '').trim() || company.CompanyName,
          Address1: (c.Address1 || '').trim(),
          Address2: (c.Address2 || '').trim(),
          TelNo: (c.Phone || c.TelNo || '').trim(),
          GSTRegNo: (c.TaxRegNo || c.BizRegNo || c.GSTNo || '').trim(),
        };
      }

      const targetPrinter = await getActiveReceiptPrinter(termCode, printerName);
      const receiptBuf = buildCustomerReceivableReceipt({
        company,
        receiptNo: generatedReceiptNo,
        receiptDate: sReceiptDate,
        customerCode,
        customerName,
        payMode: payModeVal,
        bankCode: bankCodeVal,
        bankName: bankNameVal,
        chequeNo: chequeNoVal,
        chequeDate: sChequeDate,
        remarks,
        items: settledReceiptItems,
        totalAmount: nTotalAmount,
        isReprint: false,
        cashier: userId,
        counter: termCode,
      });
      printed = await sendRawToPrinter(targetPrinter, receiptBuf);
    } catch (prnErr) {
      console.warn('⚠️ [AUTO PRINT RECEIPT NOTICE]:', prnErr.message);
    }

    return res.status(200).json({
      success: true,
      message: 'Customer Receipt saved successfully.',
      receiptNo: generatedReceiptNo,
      totalAmount: nTotalAmount,
      settledInvoices: settledItemsCount,
      printed,
    });
  } catch (error) {
    console.error('❌ [CUSTOMER RECEIPT SAVE ERROR]:', error.message);
    try {
      await transaction.rollback();
    } catch (rbErr) {}
    return res.status(500).json({ success: false, message: error.message });
  }
});

// ------------------------------------------------------------------------------
// 6. POST /api/customer-receipts/reprint
// Reprints an existing customer receipt on the thermal receipt printer
// ------------------------------------------------------------------------------
router.post('/reprint', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'Database unreachable' });

    const { receiptNo, terminalCode, printerName } = req.body;
    if (!receiptNo) {
      return res.status(400).json({ success: false, message: 'Receipt number is required for reprinting.' });
    }

    // 1. Fetch receipt header
    const hdrReq = pool.request();
    hdrReq.input('rNo', sql.VarChar(20), String(receiptNo).trim());
    const hdrRes = await hdrReq.query('SELECT TOP 1 * FROM tblAccountsReceiptHeader WHERE ReceiptNo = @rNo');

    if (hdrRes.recordset.length === 0) {
      return res.status(404).json({ success: false, message: `Receipt [${receiptNo}] not found in database.` });
    }
    const hdr = hdrRes.recordset[0];

    // 2. Fetch receipt details
    const dtlReq = pool.request();
    dtlReq.input('rNo', sql.VarChar(20), String(receiptNo).trim());
    const dtlRes = await dtlReq.query('SELECT * FROM tblAccountsReceiptDetail WHERE ReceiptNo = @rNo');
    const items = dtlRes.recordset.map(row => ({
      tranNo: String(row.TranNo || '').trim(),
      tranDate: row.TranDate ? new Date(row.TranDate).toLocaleDateString('en-GB') : '',
      refNo: String(row.ReferenceNo || '').trim(),
      paidUp: Number(row.Paidup || row.PaidUp || 0),
      balanceAmt: Number(row.BalanceAmt || 0),
    }));

    // 3. Fetch Company Master
    let company = { CompanyName: 'RETAIL SUPERMARKET', Address1: 'SINGAPORE', GSTRegNo: '' };
    try {
      // JAVITH 21-12-2026,SuMu: Keep existing reprint company lookup and scope tblMaCompany to CompanyCode = '1'.
      const compRes = await pool.request().query("SELECT TOP 1 * FROM tblMaCompany WHERE CompanyCode = '1'");
      if (compRes.recordset.length > 0) {
        const c = compRes.recordset[0];
        company = {
          CompanyName: (c.CompanyName || c.Company_Name || '').trim() || company.CompanyName,
          Address1: (c.Address1 || '').trim(),
          Address2: (c.Address2 || '').trim(),
          TelNo: (c.Phone || c.TelNo || '').trim(),
          GSTRegNo: (c.TaxRegNo || c.BizRegNo || c.GSTNo || '').trim(),
        };
      }
    } catch (cErr) {}

    const termCode = String(terminalCode || hdr.TerminalCode || '').trim();
    const targetPrinter = await getActiveReceiptPrinter(termCode, printerName);

    const buffer = buildCustomerReceivableReceipt({
      company,
      receiptNo: String(hdr.ReceiptNo || '').trim(),
      receiptDate: hdr.ReceiptDate ? new Date(hdr.ReceiptDate).toLocaleDateString('en-GB') : '',
      customerCode: String(hdr.CustomerCode || '').trim(),
      customerName: String(hdr.CustomerName || '').trim(),
      payMode: String(hdr.ReceiptType || 'CASH').trim(),
      bankCode: String(hdr.BankCode || '').trim(),
      bankName: String(hdr.BankName || '').trim(),
      chequeNo: String(hdr.ChequeNo || '').trim(),
      chequeDate: hdr.ChequeDate ? new Date(hdr.ChequeDate).toLocaleDateString('en-GB') : '',
      remarks: String(hdr.Remarks || '').trim(),
      items,
      totalAmount: Number(hdr.ChequeAmt || 0),
      isReprint: true,
      cashier: String(hdr.CreateUser || 'ADMIN').trim(),
      counter: termCode,
    });

    const printResult = await sendRawToPrinter(targetPrinter, buffer);

    return res.json({
      success: true,
      message: `Receipt [${receiptNo}] reprinted successfully on [${targetPrinter}].`,
      printed: printResult,
      printer: targetPrinter,
    });
  } catch (err) {
    console.error('❌ [CUSTOMER RECEIPT REPRINT ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
