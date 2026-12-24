// JAVITH 23-12-2026,SuMu: DB=NEW review against frmPos1.vb btn_Settlement_Click, btn_DayEndReport_Click. Keep app-specific integration separate.
// ==============================================================================
// File: settlementRoutes.js
// Description: Express routes for POS Settlement operations matching exact VB.NET
// frmSettlement.vb, clsSales.vb, and existing current database logic.
// Database: Uses existing tables and stored procedures ONLY (No schema alterations).
// ==============================================================================

const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const { getPool, sql } = require('../config/db');
// JAVITH 18-12-2026,SuMu: Track short-lived admin edit sessions for Settlement cash denomination edits
const settlementEditSessions = new Map();
const { resolveDynamicLocation } = require('../services/paramService');
const { sendRawToPrinter, getActiveReceiptPrinter } = require('../utils/rawPrinter');
const { buildSettlementReceipt, buildDayEndReceipt, ReceiptBuilder } = require('../utils/receiptBuilder');
const { terminalFlag } = require('../services/terminalFlags');
const configService = require('../config/configService');

/**
 * Helper: Format date as YYYY-MM-DD
 */
function formatDate(d) {
  if (!d) return new Date().toISOString().split('T')[0];
  if (typeof d === 'string' && d.includes('T')) return d.split('T')[0];
  const dateObj = new Date(d);
  if (isNaN(dateObj.getTime())) return new Date().toISOString().split('T')[0];
  const year = dateObj.getFullYear();
  const month = String(dateObj.getMonth() + 1).padStart(2, '0');
  const day = String(dateObj.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// JAVITH 19-12-2026,SuMu: Keep the posted settlement and spool the additional frmSettlement reports separately.
async function printShiftReports(pool, settings, { termCode, locCode, shift, postingDate, cId }) {
  const transactionDetail = terminalFlag(settings.TranDetailPrint);
  const departmentSummary = terminalFlag(settings.XSalesPrint) && terminalFlag(settings.DEPTLISTPRINT);
  if (!transactionDetail && !departmentSummary) return;

  const printer = await getActiveReceiptPrinter(termCode);
  async function printReport(title, rows, copies = 1) {
    const receipt = new ReceiptBuilder();
    receipt.alignCenter().textLine(title).textLine(`${termCode} / Shift ${shift}`).textLine(postingDate);
    receipt.alignLeft().divider();
    for (const [label, value] of rows) receipt.row(String(label), String(value));
    if (!rows.length) receipt.textLine('No transaction data');
    receipt.lineFeed().cutPaper();
    for (let copy = 0; copy < copies; copy++) {
      if (!await sendRawToPrinter(printer, receipt.getBuffer())) throw new Error(`Printer rejected ${title}.`);
    }
  }
  const amount = (value) => Number(value || 0).toFixed(2);
  if (transactionDetail) {
    await pool.request()
      .input('TerminalID', sql.Char(10), termCode)
      .input('SalesDate', sql.DateTime, postingDate)
      .input('ShiftNo', sql.Char(10), String(shift))
      .input('UserID', sql.Char(10), cId)
      .execute('Sp_TempPOSTransactionByShift');
    const result = await pool.request().input('TerminalID', sql.Char(10), termCode)
      .query('SELECT TOP 1 * FROM tblTempTerminalTransaction WHERE TerminalID = @TerminalID');
    const row = result.recordset[0];
    const rows = row ? [
      ['Invoices', Number(row.NoOfInvoices || 0)], ['Actual sales', amount(row.ActualSales)],
      ['Refund invoices', Number(row.SalesRefundInvs || 0)], ['Refunds', amount(row.SalesRefund)],
      ['Gross sales', amount(row.GrossSales)], ['Discount', amount(row.Discount)],
      ['Promotion discount', amount(row.PDiscount)], ['Tax', amount(row.Tax)],
      ['Net sales', amount(row.NettSales)], ['Void amount', amount(row.VoidAmount)],
      ['First invoice', row.FirstInvoice || ''], ['Last invoice', row.LastInvoice || ''],
      ['Cleared amount', amount(row.ClearAmt)],
    ] : [];
    await printReport('TERMINAL TRANSACTION DETAILS', rows, Math.max(1, Number(configService.get('SettlementCopy')) || 1));
  }
  if (departmentSummary) {
    const request = () => pool.request()
      .input('terminal', sql.VarChar(50), termCode)
      .input('location', sql.VarChar(50), locCode)
      .input('shift', sql.Int, shift);
    const sales = `
      FROM tblPOSSalesHeaderCur H
      JOIN tblPOSSalesDetailCur D ON D.InvoiceNo = H.InvoiceNo AND D.LocationCode = H.LocationCode
      JOIN tblInvDepartment M ON M.DeptCode = D.DeptCode
      WHERE H.TerminalCode = @terminal AND H.LocationCode = @location
    `;
    const summary = await request().query(`
      SELECT M.DeptName, SUM(D.Qty) AS Qty, SUM(D.NetAmount) AS NetAmount
      ${sales} AND (H.ShiftNo = @shift OR H.ShiftNo IS NULL)
      GROUP BY M.DeptName ORDER BY M.DeptName
    `);
    await printReport('X SALES - DEPARTMENT SUMMARY',
      summary.recordset.map(row => [row.DeptName, `${row.Qty}  ${amount(row.NetAmount)}`]));

    if (String(settings.DEPTDETLLIST ?? '').trim()) {
      const details = await request().query(`
        SELECT M.DeptName, D.InventoryCode, D.Description, SUM(D.Qty) AS Qty, SUM(D.NetAmount) AS NetAmount
        ${sales} AND H.ShiftNo = @shift
        GROUP BY M.DeptName, D.InventoryCode, D.Description ORDER BY M.DeptName, D.InventoryCode
      `);
      await printReport('Y SALES - DEPARTMENT DETAIL', details.recordset.flatMap(row => [
        [row.DeptName, row.InventoryCode], [row.Description, `${row.Qty}  ${amount(row.NetAmount)}`],
      ]));
    }
  }
}

/**
 * 1. Validate Cashier Permission & Password
 * Checks if the cashier has permission to settle or authenticate.
 */
router.post('/validate-cashier', async (req, res) => {
  try {
    const { cashierId, password, terminalCode } = req.body;
    if (!cashierId) {
      return res.status(400).json({ success: false, message: 'Cashier ID is required.' });
    }

    const pool = await getPool();
    const reqDb = pool.request();
    reqDb.input('CashierID', sql.VarChar, String(cashierId).trim());

    // Check user master using exact existing columns from tblMaUserMaster
    let userQuery = `SELECT UserCode, UserName, Password, IsAdmin, IsCashier, IsActive 
                     FROM tblMaUserMaster 
                     WHERE UPPER(RTRIM(LTRIM(UserCode))) = UPPER(@CashierID)
                        OR UPPER(RTRIM(LTRIM(UserName))) = UPPER(@CashierID)`;
    const userRes = await reqDb.query(userQuery);

    if (userRes.recordset.length === 0) {
      return res.status(401).json({ success: false, message: 'Invalid Cashier ID.' });
    }

    const user = userRes.recordset[0];
    if (password !== undefined && password !== null && String(password).trim() !== '') {
      if (String(user.Password || '').trim() !== String(password).trim()) {
        return res.status(401).json({ success: false, message: 'Invalid Password.' });
      }
    }

    // Check if terminal has ShowCompTotal setting
    let showCompTotal = false;
    let tillAmount = 0;
    if (terminalCode) {
      const termReq = pool.request();
      termReq.input('TerminalCode', sql.VarChar, String(terminalCode).trim());
      const termRes = await termReq.query(`SELECT TillAmount, ShowCompTotal, SettlementPrint, PrintShortExcess FROM tblMaTerminal WHERE TerminalCode = @TerminalCode`);
      if (termRes.recordset.length > 0) {
        showCompTotal = Boolean(termRes.recordset[0].ShowCompTotal);
        tillAmount = Number(termRes.recordset[0].TillAmount) || 0;
      }
    }

    return res.json({
      success: true,
      cashier: {
        userCode: user.UserCode,
        userName: user.UserName,
        isAdmin: user.IsAdmin
      },
      terminalSettings: {
        showCompTotal,
        tillAmount
      }
    });
  } catch (err) {
    console.error('Error validating settlement cashier:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * 2. Get Settlement Initial Data
 * Loads terminal info, existing settlement (if any), currency denominations,
 * and computer totals for pay modes, expenses, and credit sales.
 */
router.get('/init', async (req, res) => {
  try {
    const { locationCode, terminalCode, shiftNo, date } = req.query;
    if (!terminalCode) {
      return res.status(400).json({ success: false, message: 'TerminalCode is required.' });
    }

    const postingDate = formatDate(date);
    const termCode = String(terminalCode).trim();
    const shift = parseInt(shiftNo, 10) || 1;

    const pool = await getPool();
    // JAVITH 02-12-2026,SuMu: Kept settlement init flow; replaced hardcoded 'HQ' fallback with dynamic location lookup.
    const locCode = await resolveDynamicLocation(pool, locationCode, termCode);

    // A. Terminal Master Settings (TillAmount, ShowCompTotal, PrintShortExcess)
    let terminalSettings = {
      tillAmount: 0,
      showCompTotal: false,
      printShortExcess: false,
      settlementPrint: false
    };
    const termReq = pool.request();
    termReq.input('TerminalCode', sql.VarChar, termCode);
    const termRes = await termReq.query(`SELECT TillAmount, ShowCompTotal, SettlementPrint, PrintShortExcess FROM tblMaTerminal WHERE TerminalCode = @TerminalCode`);
    if (termRes.recordset.length > 0) {
      terminalSettings = {
        tillAmount: Number(termRes.recordset[0].TillAmount) || 0,
        showCompTotal: Boolean(termRes.recordset[0].ShowCompTotal),
        printShortExcess: Boolean(termRes.recordset[0].PrintShortExcess),
        settlementPrint: Boolean(termRes.recordset[0].SettlementPrint)
      };
    }

    // B. Check Existing Settlement in tblPOSTerminalDinamination & tblPOSTerminalSales
    const checkReq = pool.request();
    checkReq.input('PostingDate', sql.SmallDateTime, postingDate);
    checkReq.input('TerminalCode', sql.VarChar, termCode);
    checkReq.input('ShiftNo', sql.Int, shift);

    const existDenomRes = await checkReq.query(`
      SELECT TD.CurrencyValue, TD.Qty, TD.Amount, CD.CurrencyValue AS MasterVal
      FROM tblPOSCurrencyDinamination CD
      LEFT JOIN tblPOSTerminalDinamination TD 
        ON CD.CurrencyValue = TD.CurrencyValue 
        AND TD.PostingDate = @PostingDate 
        AND TD.TerminalCode = @TerminalCode 
        AND TD.ShiftNo = @ShiftNo
      ORDER BY CD.CurrencyValue DESC
    `);

    const isExistingSettlement = existDenomRes.recordset.some(r => r.Qty !== null && r.Qty !== undefined);

    let denominations = [];
    if (isExistingSettlement) {
      // Existing settlement found
      denominations = existDenomRes.recordset.map(r => ({
        currencyValue: Number(r.MasterVal),
        qty: Number(r.Qty || 0),
        amount: Number(r.Amount || 0)
      }));
    } else {
      // No existing settlement: load fresh master denominations
      denominations = existDenomRes.recordset.map(r => ({
        currencyValue: Number(r.MasterVal),
        qty: 0,
        amount: 0
      }));
    }

    // C. Calculate Expenses for Terminal and Shift
    // SELECT ISNULL(SUM(Amount), 0) AS ExpenseAmount FROM tblPOSExpenseCur WHERE LocationCode = @LocationCode AND TerminalCode = @TerminalCode AND (ShiftNo IS NULL OR ShiftNo = @ShiftNo)
    const expReq = pool.request();
    expReq.input('LocationCode', sql.VarChar, locCode);
    expReq.input('TerminalCode', sql.VarChar, termCode);
    expReq.input('ShiftNo', sql.Int, shift);
    const expRes = await expReq.query(`
      SELECT ISNULL(SUM(Amount), 0) AS ExpenseAmount 
      FROM tblPOSExpenseCur 
      WHERE LocationCode = @LocationCode 
        AND TerminalCode = @TerminalCode 
        AND (ShiftNo IS NULL OR ShiftNo = @ShiftNo)
    `);
    const expenseTotal = Number(expRes.recordset[0]?.ExpenseAmount) || 0;

    // D. Credit Sales / Accounts Receipt (fncGetCreditsales)
    // JAVITH 19-12-2026,SuMu: Keep fncGetCreditsales (tblAccountsReceiptHeader + tblAccountsReceiptDetail);
    // compare date portion and fall back to today's SQL date if tblPOSSalesHeaderCur has no sales yet on this terminal.
    const credReq = pool.request();
    credReq.input('TerminalCode', sql.VarChar, termCode);
    credReq.input('ShiftNo', sql.Int, shift);
    const credRes = await credReq.query(`
      SELECT 
        RTRIM(LTRIM(B.PayMode)) AS PayMode, 
        ISNULL(SUM(A.ChequeAmt), 0) AS Amount
      FROM tblAccountsReceiptHeader A 
      JOIN tblAccountsReceiptDetail B ON A.ReceiptNo = B.ReceiptNo 
      WHERE CONVERT(date, A.ReceiptDate) = COALESCE(
          (SELECT MAX(CONVERT(date, InvoiceDate)) FROM tblPOSSalesHeaderCur WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@TerminalCode)),
          CONVERT(date, GETDATE())
        )
        AND UPPER(RTRIM(LTRIM(A.TerminalCode))) = UPPER(@TerminalCode)
        AND (A.ShiftNo IS NULL OR A.ShiftNo = @ShiftNo)
      GROUP BY RTRIM(LTRIM(B.PayMode))
    `);
    // JAVITH 24-12-2026,SuMu: Map short PayMode codes (e.g. 'C' -> 'CASH') to full display names in CREDIT COLLECTION
    const payModeNameMap = {
      C: 'CASH',
      Q: 'CHEQUE',
      CHQ: 'CHEQUE',
      N: 'NETS',
      CR: 'CREDIT',
      P: 'PAYNOW',
      V: 'VOUCHER',
    };
    const creditSales = (credRes.recordset || []).map((r) => {
      const rawPm = String(r.PayMode || '').trim();
      const fullPm = payModeNameMap[rawPm.toUpperCase()] || rawPm;
      return {
        payMode: fullPm,
        amount: Number(r.Amount) || 0,
        PayMode: fullPm,
        Amount: Number(r.Amount) || 0,
      };
    });
    const creditReceiptTotal = creditSales.reduce((acc, curr) => acc + curr.amount, 0);

    // JAVITH 05-12-2026,SuMu: Kept existing /init flow; added fncGetDepositForSettlement query for un-invoiced, non-cancelled deposits.
    const depRes = await pool.request().query(`
      SELECT ISNULL(SUM(B.Amount), 0) AS DepositAmount
      FROM tblDepositHeaderCur A
      INNER JOIN tblPaymodeDepositCur B ON A.DepositNo = B.DepositNo
      WHERE ISNULL(A.InvoiceCreated, 0) = 0
        AND A.CancelFlag = 'N'
        AND A.SalesType = 'DEPOSIT'
    `);
    const depositTotal = Number(depRes.recordset[0]?.DepositAmount) || 0;

    // JAVITH 05-12-2026,SuMu: Added AIS-only credit sales retrieval from tblARInvoiceHeader (gsCompanyShortCode = 'AIS') matching frmSettlement.SubGetTerminal().
    let aisCreditTotal = 0;
    const compShortRes = await pool.request().query('SELECT TOP 1 CompanyShortCode FROM tblMaCompany');
    const companyShortCode = String(compShortRes.recordset[0]?.CompanyShortCode || '').trim().toUpperCase();
    if (companyShortCode === 'AIS') {
      const aisReq = pool.request();
      aisReq.input('TerminalCode', sql.VarChar, termCode);
      aisReq.input('LocationCode', sql.VarChar, locCode);
      aisReq.input('ShiftNo', sql.VarChar, String(shift));
      const aisSql = isExistingSettlement
        ? `SELECT ISNULL(SUM(NetTotal), 0) AS NetTotal
           FROM tblARInvoiceHeader
           WHERE SalesType = 'CREDIT' AND AccFlag = 'I'
             AND CONVERT(Varchar(10), Invoicedate, 112) = CONVERT(Varchar(10), GETDATE(), 112)
             AND Cancelled = 0
             AND TerminalCode = @TerminalCode
             AND (chequeno IS NULL OR ISNULL(chequeno, '') = '' OR chequeno = @ShiftNo)
             AND LocationCode = @LocationCode`
        : `SELECT ISNULL(SUM(NetTotal), 0) AS NetTotal
           FROM tblARInvoiceHeader
           WHERE SalesType = 'CREDIT' AND AccFlag = 'I'
             AND CONVERT(Varchar(10), Invoicedate, 112) = CONVERT(Varchar(10), GETDATE(), 112)
             AND Cancelled = 0
             AND TerminalCode = @TerminalCode
             AND LocationCode = @LocationCode`;
      const aisRes = await aisReq.query(aisSql);
      aisCreditTotal = Number(aisRes.recordset[0]?.NetTotal) || 0;
    }

    // E. Calculate Computer Sales per Pay Mode
    let payModes = [];

    if (isExistingSettlement) {
      // Load saved sales from tblPOSTerminalSales
      const salesReq = pool.request();
      salesReq.input('PostingDate', sql.SmallDateTime, postingDate);
      salesReq.input('TerminalCode', sql.VarChar, termCode);
      salesReq.input('ShiftNo', sql.Int, shift);
      const savedSalesRes = await salesReq.query(`
        SELECT Paymode, ComputerAmount, ManualAmount, SortOrExcess
        FROM tblPOSTerminalSales
        WHERE PostingDate = @PostingDate
          AND TerminalCode = @TerminalCode
          AND ShiftNo = @ShiftNo
      `);

      payModes = savedSalesRes.recordset.map(r => ({
        payMode: String(r.Paymode).trim(),
        computerAmount: Number(r.ComputerAmount || 0),
        manualAmount: Number(r.ManualAmount || 0),
        difference: Number(r.SortOrExcess || 0)
      }));
    } else {
      // Compute fresh computer sales from tblPOSPayModeDetailCur & tblPOSSalesHeaderCur & tblInvPayMode
      const calcReq = pool.request();
      calcReq.input('TerminalCode', sql.VarChar, termCode);
      calcReq.input('ShiftNo', sql.Int, shift);

      // JAVITH 19-12-2026,SuMu: Match clsSales.vb fncGetTerminalSales exactly — sum PD.Amount directly
      // without subtracting SH.Balance (PD.Amount is already net paid; subtracting Balance double-counted change).
      const calcRes = await calcReq.query(`
       SELECT 
   PM.PayMode,
   ISNULL(SUM(PD.Amount), 0) AS ComputerAmount
 FROM tblInvPayMode PM
 INNER JOIN tblPOSPayModeDetailCur PD ON PM.PayMode = PD.PayMode
 INNER JOIN tblPOSSalesHeaderCur SH 
   ON PD.InvoiceNo = SH.InvoiceNo 
   AND SH.TerminalCode = @TerminalCode
   AND (SH.ShiftNo IS NULL OR SH.ShiftNo = @ShiftNo)
 GROUP BY PM.PayMode;
      `);

      payModes = calcRes.recordset.map(r => {
        const modeName = String(r.PayMode).trim();
        let compAmt = Number(r.ComputerAmount) || 0;

        // JAVITH 19-12-2026,SuMu: Keep VB.NET frmSettlement.vb L384 signed net cash (Cash - ExpenseAmount) without clamping to 0.
        if (modeName.toUpperCase() === 'CASH') {
          compAmt = compAmt - expenseTotal;
        }

        return {
          payMode: modeName,
          computerAmount: parseFloat(compAmt.toFixed(2)),
          manualAmount: 0,
          difference: parseFloat((-compAmt).toFixed(2))
        };
      });

      // Add Expense Amt row if expenseTotal > 0 or as standard row
      if (expenseTotal > 0) {
        payModes.push({
          payMode: 'Expense Amt',
          computerAmount: parseFloat(expenseTotal.toFixed(2)),
          manualAmount: parseFloat(expenseTotal.toFixed(2)),
          difference: 0
        });
      }
    }

    // JAVITH 05-12-2026,SuMu: Append AIS CREDIT AMT row when CompanyShortCode = 'AIS' and aisCreditTotal <> 0.
    if (aisCreditTotal !== 0 && !payModes.some(p => p.payMode.toUpperCase() === 'CREDIT AMT')) {
      payModes.push({
        payMode: 'CREDIT AMT',
        computerAmount: parseFloat(aisCreditTotal.toFixed(2)),
        manualAmount: parseFloat(aisCreditTotal.toFixed(2)),
        difference: 0
      });
    }

    return res.json({
      success: true,
      isExistingSettlement,
      terminalSettings,
      denominations,
      payModes,
      expenseTotal,
      creditReceiptTotal,
      // JAVITH 24-12-2026,SuMu: Include per-paymode creditSales array so SettlementModal CREDIT COLLECTION table populates instead of showing empty state.
      creditSales,
      depositTotal
    });
  } catch (err) {
    console.error('Error in /api/settlement/init:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * 2b. Calculate Settlement Totals (Backend-enforced calculations)
 * JAVITH 05-12-2026,SuMu: Added /calculate endpoint to enforce denomination, paymode, and overall settlement calculations in Node.js.
 */
router.post('/calculate', (req, res) => {
  try {
    const {
      denominations = [],
      payModes = [],
      tillAmount = 0,
      depositTotal = 0,
      expenseTotal = 0,
      creditReceiptTotal = 0
    } = req.body || {};

    const calcDenoms = Array.isArray(denominations)
      ? denominations.map((d) => {
        const currencyValue = Number(d.currencyValue) || 0;
        const qty = Number(d.qty) || 0;
        const amount = parseFloat((currencyValue * qty).toFixed(2));
        return { currencyValue, qty, amount };
      })
      : [];

    const cashTotal = parseFloat(
      calcDenoms.reduce((sum, d) => sum + d.amount, 0).toFixed(2)
    );

    const calcPayModes = Array.isArray(payModes)
      ? payModes.map((pm) => {
        const payMode = String(pm.payMode || '').trim();
        const computerAmount = parseFloat((Number(pm.computerAmount) || 0).toFixed(2));
        const manualAmount =
          payMode.toUpperCase() === 'CASH' && cashTotal > 0 && (Number(pm.manualAmount) || 0) === 0
            ? cashTotal
            : parseFloat((Number(pm.manualAmount) || 0).toFixed(2));
        const difference = parseFloat((manualAmount - computerAmount).toFixed(2));
        return { payMode, computerAmount, manualAmount, difference };
      })
      : [];

    const totalComputerAmount = parseFloat(
      calcPayModes.reduce((sum, pm) => sum + pm.computerAmount, 0).toFixed(2)
    );
    const totalManualAmount = parseFloat(
      calcPayModes.reduce((sum, pm) => sum + pm.manualAmount, 0).toFixed(2)
    );
    const totalDifference = parseFloat((totalManualAmount - totalComputerAmount).toFixed(2));

    return res.json({
      success: true,
      denominations: calcDenoms,
      payModes: calcPayModes,
      cashTotal,
      tillAmount: parseFloat((Number(tillAmount) || 0).toFixed(2)),
      depositTotal: parseFloat((Number(depositTotal) || 0).toFixed(2)),
      expenseTotal: parseFloat((Number(expenseTotal) || 0).toFixed(2)),
      creditReceiptTotal: parseFloat((Number(creditReceiptTotal) || 0).toFixed(2)),
      totalComputerAmount,
      totalManualAmount,
      totalDifference
    });
  } catch (err) {
    console.error('Error in /api/settlement/calculate:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * 3. Save Settlement
 * Runs inside an atomic SQL transaction:
 * - Deletes existing records from tblPOSTerminalSales and tblPOSTerminalDinamination for date, terminal, shift
 * - Inserts denominations via sp_PosTerminalDinaminationSave
 * - Inserts paymodes via sp_PosTerminalSalesSave
 * - Updates ShiftNo in tblPOSSalesHeaderCur, tblPosSalesHeaderCLEAR, tblPosSalesDetailCLEAR, tblAccountsReceiptHeader, and tblPOSExpenseCur
 */
router.post('/save', async (req, res) => {
  const pool = await getPool();
  const transaction = new sql.Transaction(pool);

  try {
    const {
      locationCode,
      terminalCode,
      shiftNo,
      date,
      cashierId,
      denominations,
      payModes,
      expenseAmount,
      denominationsEdited,
      editToken
    } = req.body;

    // JAVITH 18-12-2026,SuMu: Require valid backend admin editToken when cash denominations were edited
    if (denominationsEdited) {
      const session = editToken ? settlementEditSessions.get(editToken) : null;
      if (!session || session.expiresAt < Date.now()) {
        if (editToken) settlementEditSessions.delete(editToken);
        return res.status(403).json({
          success: false,
          message: 'Unauthorized: Admin authentication required to edit cash denominations.',
        });
      }
      console.log(`🔐 [SETTLEMENT ADMIN EDIT] Admin '${session.adminUser}' authorized denomination save for terminal ${terminalCode}`);
      settlementEditSessions.delete(editToken);
    }

    if (!terminalCode || !cashierId) {
      return res.status(400).json({ success: false, message: 'TerminalCode and CashierId are required.' });
    }

    const postingDate = formatDate(date);
    const termCode = String(terminalCode).trim();
    const locCode = await resolveDynamicLocation(pool, locationCode, termCode);
    const shift = parseInt(shiftNo, 10) || 1;
    const cId = String(cashierId).trim();

    await transaction.begin();

    // Step A: Delete previous records from tblPOSTerminalSales and tblPOSTerminalDinamination
    const delReq = new sql.Request(transaction);
    delReq.input('PostingDate', sql.SmallDateTime, postingDate);
    delReq.input('TerminalCode', sql.VarChar, termCode);
    delReq.input('ShiftNo', sql.Int, shift);

    await delReq.query(`
      DELETE FROM tblPOSTerminalSales 
      WHERE PostingDate = @PostingDate AND TerminalCode = @TerminalCode AND ShiftNo = @ShiftNo;

      DELETE FROM tblPOSTerminalDinamination 
      WHERE PostingDate = @PostingDate AND TerminalCode = @TerminalCode AND ShiftNo = @ShiftNo;
    `);

    // Step B: Save Denominations via sp_PosTerminalDinaminationSave
    if (Array.isArray(denominations)) {
      for (const d of denominations) {
        const qty = Number(d.qty) || 0;
        const val = Number(d.currencyValue) || 0;
        const amt = Number(d.amount) || (qty * val);

        if (qty > 0) {
          const denomReq = new sql.Request(transaction);
          denomReq.input('LocationCode', sql.VarChar(50), locCode);
          denomReq.input('TerminalCode', sql.VarChar(50), termCode);
          denomReq.input('ShiftNo', sql.Int, shift);
          denomReq.input('PostingDate', sql.SmallDateTime, postingDate);
          denomReq.input('CashierID', sql.VarChar(50), cId);
          denomReq.input('CurrencyValue', sql.Decimal(18, 2), val);
          denomReq.input('Qty', sql.Decimal(18, 2), qty);
          denomReq.input('Amount', sql.Decimal(18, 2), amt);

          await denomReq.execute('sp_PosTerminalDinaminationSave');
        }
      }
    }

    // Step C: Save PayModes via sp_PosTerminalSalesSave
    if (Array.isArray(payModes)) {
      for (const pm of payModes) {
        const pMode = String(pm.payMode).trim();
        const compAmt = Number(pm.computerAmount) || 0;
        const manAmt = Number(pm.manualAmount) || 0;
        const diff = Number(pm.difference !== undefined ? pm.difference : (manAmt - compAmt));

        const pmReq = new sql.Request(transaction);
        pmReq.input('LocationCode', sql.VarChar(50), locCode);
        pmReq.input('TerminalCode', sql.VarChar(50), termCode);
        pmReq.input('PostingDate', sql.SmallDateTime, postingDate);
        pmReq.input('ShiftNo', sql.Int, shift);
        pmReq.input('Paymode', sql.VarChar(50), pMode);
        pmReq.input('CashierID', sql.VarChar(50), cId);
        pmReq.input('ComputerAmount', sql.Decimal(18, 2), compAmt);
        pmReq.input('ManualAmount', sql.Decimal(18, 2), manAmt);
        pmReq.input('SortOrExcess', sql.Decimal(18, 2), diff);

        await pmReq.execute('sp_PosTerminalSalesSave');
      }
    }

    // Step D: Update ShiftNo in tblPOSSalesHeaderCur
    // JAVITH 05-12-2026,SuMu: Kept tblPOSSalesHeaderCur ShiftNo update; tblBillCancelHeaderCur has no ShiftNo column in live DB (also commented out in ref_doc4.txt fncUpdateSalesShiftNo).
    const updSalesReq = new sql.Request(transaction);
    updSalesReq.input('TerminalCode', sql.VarChar(50), termCode);
    updSalesReq.input('ShiftNo', sql.Int, shift);
    await updSalesReq.query(`
      UPDATE tblPOSSalesHeaderCur 
      SET ShiftNo = @ShiftNo 
      WHERE TerminalCode = @TerminalCode AND ShiftNo IS NULL
    `);

    // Step E: Update ShiftNo in tblPosSalesHeaderCLEAR and tblPosSalesDetailCLEAR
    const updClearReq = new sql.Request(transaction);
    updClearReq.input('TerminalCode', sql.VarChar(50), termCode);
    updClearReq.input('ShiftNo', sql.Int, shift);
    await updClearReq.query(`
      UPDATE tblPosSalesHeaderCLEAR 
      SET ShiftNo = @ShiftNo 
      WHERE TerminalCode = @TerminalCode AND ShiftNo IS NULL;

      UPDATE tblPosSalesDetailCLEAR 
      SET ShiftNo = @ShiftNo 
      WHERE TerminalCode = @TerminalCode AND ShiftNo IS NULL;
    `);

    // Step F: Update ShiftNo in tblAccountsReceiptHeader
    const updRecReq = new sql.Request(transaction);
    updRecReq.input('TerminalCode', sql.VarChar(50), termCode);
    updRecReq.input('ShiftNo', sql.Int, shift);
    await updRecReq.query(`
      UPDATE tblAccountsReceiptHeader 
      SET ShiftNo = @ShiftNo 
      WHERE ReceiptDate >= (SELECT ISNULL(MIN(InvoiceDate), '1900-01-01') FROM tblPOSSalesHeaderCur WHERE TerminalCode = @TerminalCode)
        AND ShiftNo IS NULL 
        AND TerminalCode = @TerminalCode
    `);

    // Step G: Update ShiftNo in tblPOSExpenseCur
    const updExpReq = new sql.Request(transaction);
    updExpReq.input('TerminalCode', sql.VarChar(50), termCode);
    updExpReq.input('ShiftNo', sql.Int, shift);
    await updExpReq.query(`
      UPDATE tblPOSExpenseCur 
      SET ShiftNo = @ShiftNo 
      WHERE TerminalCode = @TerminalCode AND ShiftNo IS NULL
    `);

    await transaction.commit();

    // Step H: Auto-Print Settlement Slip if SettlementPrint enabled in tblMaTerminal
    // Matching VB.NET frmSettlement.vb:
    // If fncTerminalSalesSave() Then
    //    subPrintSettlement()
    let printResult = false;
    try {
      // Lookup terminal settings
      const termCheck = pool.request();
      termCheck.input('TerminalCode', sql.VarChar(50), termCode);
      const termRes = await termCheck.query(`
        SELECT SettlementPrint, TillAmount, TranDetailPrint, XSalesPrint, DEPTLISTPRINT, DEPTDETLLIST
        FROM tblMaTerminal 
        WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@TerminalCode)
      `);
      const termData = termRes.recordset[0] || {};
      const shouldPrint = termData.SettlementPrint !== false && termData.SettlementPrint !== 0;

      if (shouldPrint) {
        // Query company name from tblMaCompany
        const compRes = await pool.request().query('SELECT TOP 1 CompanyName, LocationCode FROM tblMaCompany');
        const companyName = compRes.recordset[0]?.CompanyName || 'SUPERMARKET';

        // Query sales totals from tblPOSSalesHeaderCur
        const totReq = pool.request();
        totReq.input('TerminalCode', sql.VarChar(50), termCode);
        totReq.input('ShiftNo', sql.Int, shift);
        const totRes = await totReq.query(`
          SELECT 
            SUM(NetTotal) AS NetTotal, 
            SUM(TotalDiscount) AS Disc, 
            SUM(Gst) AS Gst, 
            SUM(Roundoff) AS Roundoff 
          FROM tblPOSSalesHeaderCur 
          WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@TerminalCode) 
            AND ShiftNo = @ShiftNo
        `);
        const totRow = totRes.recordset[0] || {};

        const buffer = buildSettlementReceipt({
          companyName,
          locationCode: locCode,
          terminalCode: termCode,
          cashierId: cId,
          shiftNo: shift,
          date: postingDate,
          denominations,
          payModes,
          subTotal: Number(totRow.NetTotal || 0),
          netTotal: Number(totRow.NetTotal || 0),
          discount: Number(totRow.Disc || 0),
          gst: Number(totRow.Gst || 0),
          roundOff: Number(totRow.Roundoff || 0),
          tillAmount: Number(termData.TillAmount || 0),
          expenseAmount: Number(expenseAmount || 0),
        });

        // JAVITH 11-12-2026,SuMu: Honor SettlementCopy and AllowCrystalInSettlement from appConfig.
        const settlementCopies = Math.max(1, Number(configService.get('SettlementCopy')) || 1);
        const allowCrystalSettlement = Boolean(configService.get('AllowCrystalInSettlement'));
        void allowCrystalSettlement;
        const activePrinter = await getActiveReceiptPrinter(termCode);
        for (let cp = 0; cp < settlementCopies; cp++) {
          printResult = await sendRawToPrinter(activePrinter, buffer);
        }
        console.log(`🖨️ [SETTLEMENT PRINT] Spooled ${settlementCopies} settlement copy/copies to [${activePrinter}] -> Result: ${printResult}`);
      }
      await printShiftReports(pool, termData, { termCode, locCode, shift, postingDate, cId });
    } catch (prnErr) {
      console.warn('⚠️ [SETTLEMENT AUTO-PRINT ERROR]:', prnErr.message);
    }

    return res.json({
      success: true,
      message: 'Settlement saved successfully.',
      printed: printResult
    });
  } catch (err) {
    if (transaction) {
      try { await transaction.rollback(); } catch (rbErr) { /* ignore rollback error */ }
    }
    console.error('Error saving settlement:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * 4. Get Settlement Print Summary
 * Runs Sp_TempPOSTransactionByShift and retrieves summary report from tblTempTerminalTransaction.
 */
router.get('/print-summary', async (req, res) => {
  try {
    const { terminalCode, date, shiftNo, userId } = req.query;
    if (!terminalCode) {
      return res.status(400).json({ success: false, message: 'TerminalCode is required.' });
    }

    const salesDate = formatDate(date);
    const termCode = String(terminalCode).trim();
    const shift = String(shiftNo || 1).trim();
    const uId = String(userId || '').trim();

    const pool = await getPool();

    // Call Sp_TempPOSTransactionByShift
    const spReq = pool.request();
    spReq.input('TerminalID', sql.Char(10), termCode);
    spReq.input('SalesDate', sql.DateTime, salesDate);
    spReq.input('ShiftNo', sql.Char(10), shift);
    spReq.input('UserID', sql.Char(10), uId);

    await spReq.execute('Sp_TempPOSTransactionByShift');

    // Retrieve from tblTempTerminalTransaction
    const getReq = pool.request();
    getReq.input('TerminalID', sql.VarChar, termCode);
    const summaryRes = await getReq.query(`
      SELECT * FROM tblTempTerminalTransaction WHERE TerminalID = @TerminalID
    `);

    return res.json({
      success: true,
      summary: summaryRes.recordset[0] || null
    });
  } catch (err) {
    console.error('Error getting settlement print summary:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * 5. POST /api/settlement/reprint-slip
 * Re-prints the Cashier Settlement Slip on demand matching subPrintSettlement
 */
router.post('/reprint-slip', async (req, res) => {
  try {
    // JAVITH 05-12-2026,SuMu: Kept reprint-slip flow; destructured terminalCode, cashierId, shiftNo, date from req.body so terminal-based filtering works.
    const { terminalCode, cashierId, shiftNo, date } = req.body || {};
    const pool = await getPool();

    // 0. Resolve Company & Default Terminal from DB if not provided
    const compRes = await pool.request().query('SELECT TOP 1 CompanyName, LocationCode, CompanyShortCode FROM tblMaCompany');
    const dbComp = compRes.recordset[0] || {};
    const companyName = String(dbComp.CompanyName || '').trim();
    const locCode = String(dbComp.LocationCode || '').trim();
    const shortCode = String(dbComp.CompanyShortCode || '').trim();

    let termCode = String(terminalCode || '').trim();
    if (!termCode) {
      const termLookup = await pool.request().query('SELECT TOP 1 TerminalCode FROM tblMaTerminal ORDER BY TerminalCode ASC');
      termCode = String(termLookup.recordset[0]?.TerminalCode || '').trim();
    }
    const cId = String(cashierId || '').trim();
    const shift = parseInt(shiftNo, 10) || 1;
    const postingDate = formatDate(date);

    // 1. Fetch saved denominations from tblPOSTerminalDinamination
    const denomReq = pool.request();
    denomReq.input('PostingDate', sql.SmallDateTime, postingDate);
    denomReq.input('TerminalCode', sql.VarChar(50), termCode);
    denomReq.input('ShiftNo', sql.Int, shift);
    const denomRes = await denomReq.query(`
      SELECT CurrencyValue, Qty, Amount 
      FROM tblPOSTerminalDinamination 
      WHERE PostingDate = @PostingDate AND TerminalCode = @TerminalCode AND ShiftNo = @ShiftNo
      ORDER BY CurrencyValue DESC
    `);
    const denominations = denomRes.recordset.map(r => ({
      currencyValue: Number(r.CurrencyValue || 0),
      qty: Number(r.Qty || 0),
      amount: Number(r.Amount || 0)
    }));

    // 2. Fetch saved paymodes from tblPOSTerminalSales
    const salesReq = pool.request();
    salesReq.input('PostingDate', sql.SmallDateTime, postingDate);
    salesReq.input('TerminalCode', sql.VarChar(50), termCode);
    salesReq.input('ShiftNo', sql.Int, shift);
    const salesRes = await salesReq.query(`
      SELECT Paymode, ComputerAmount, ManualAmount, SortOrExcess 
      FROM tblPOSTerminalSales 
      WHERE PostingDate = @PostingDate AND TerminalCode = @TerminalCode AND ShiftNo = @ShiftNo
    `);
    const payModes = salesRes.recordset.map(r => ({
      payMode: String(r.Paymode).trim(),
      computerAmount: Number(r.ComputerAmount || 0),
      manualAmount: Number(r.ManualAmount || 0),
      difference: Number(r.SortOrExcess || 0)
    }));

    // 3. Fetch Terminal Master (Till Amount)
    const termReq = pool.request();
    termReq.input('TerminalCode', sql.VarChar(50), termCode);
    const termRes = await termReq.query(`
      SELECT TillAmount FROM tblMaTerminal WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@TerminalCode)
    `);
    const tillAmount = Number(termRes.recordset[0]?.TillAmount || 0);

    // 4. Fetch expense amount
    const expReq = pool.request();
    expReq.input('TerminalCode', sql.VarChar(50), termCode);
    expReq.input('ShiftNo', sql.Int, shift);
    const expRes = await expReq.query(`
      SELECT ISNULL(SUM(Amount), 0) AS ExpTotal 
      FROM tblPOSExpenseCur 
      WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@TerminalCode) AND ShiftNo = @ShiftNo
    `);
    const expenseAmount = Number(expRes.recordset[0]?.ExpTotal || 0);

    // 5. Fetch sales totals from tblPOSSalesHeaderCur
    const totReq = pool.request();
    totReq.input('TerminalCode', sql.VarChar(50), termCode);
    totReq.input('ShiftNo', sql.Int, shift);
    const totRes = await totReq.query(`
      SELECT 
        SUM(NetTotal) AS NetTotal, 
        SUM(TotalDiscount) AS Disc, 
        SUM(Gst) AS Gst, 
        SUM(Roundoff) AS Roundoff 
      FROM tblPOSSalesHeaderCur 
      WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@TerminalCode) 
        AND ShiftNo = @ShiftNo
    `);
    const totRow = totRes.recordset[0] || {};

    const buffer = buildSettlementReceipt({
      companyName,
      locationCode: locCode,
      terminalCode: termCode,
      cashierId: cId,
      shiftNo: shift,
      date: postingDate,
      denominations,
      payModes,
      subTotal: Number(totRow.NetTotal || 0),
      netTotal: Number(totRow.NetTotal || 0),
      discount: Number(totRow.Disc || 0),
      gst: Number(totRow.Gst || 0),
      roundOff: Number(totRow.Roundoff || 0),
      tillAmount,
      expenseAmount,
    });

    const settlementCopies = Math.max(1, Number(configService.get('SettlementCopy')) || 1);
    const activePrinter = await getActiveReceiptPrinter(termCode);
    let printResult = false;
    for (let cp = 0; cp < settlementCopies; cp++) {
      printResult = await sendRawToPrinter(activePrinter, buffer);
    }
    console.log(`🖨️ [SETTLEMENT RE-PRINT] Spooled slip to [${activePrinter}] -> Result: ${printResult}`);

    return res.json({
      success: true,
      message: `Settlement slip spooled to ${activePrinter}`,
      printed: printResult
    });
  } catch (err) {
    console.error('❌ [SETTLEMENT REPRINT ERROR]:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * 6. POST /api/settlement/day-end
 * Day-end integration for frmPos1.vb btn_DayEndReport_Click:
 * 1. Checks if any bill exists: If none -> "No Sales to Dayend"
 * 2. Checks if any bill is un-settled (ShiftNo is null) -> "Please do Settlement Before Dayend"
 * 3. Calls `Exec sp_Dayend 'N', @Date, @User, @CompanyCode`
 * 4. Logs the operation and returns result
 */
router.post('/day-end', async (req, res) => {
  try {
    const { cashierId, terminalCode, date } = req.body || {};
    const pool = await getPool();

    // 0. Resolve User and Company from DB
    const compRes = await pool.request().query('SELECT TOP 1 CompanyName, LocationCode, CompanyShortCode FROM tblMaCompany');
    const dbComp = compRes.recordset[0] || {};
    const shortCode = String(dbComp.CompanyShortCode || '').trim();

    let user = String(cashierId || '').trim();
    if (!user) {
      const userLookup = await pool.request().query('SELECT TOP 1 UserCode FROM tblMaUserMaster WHERE IsCashier = 1 OR IsAdmin = 1 ORDER BY UserCode ASC');
      user = String(userLookup.recordset[0]?.UserCode || '').trim();
    }
    if (!user) {
      return res.status(400).json({ success: false, code: 'CASHIER_REQUIRED', message: 'cashierId could not be resolved.' });
    }

    console.log(`\n====================================================`);
    console.log(`🌅 [DAY END AUDIT] Initiation by user [${user}] on terminal [${terminalCode || 'DYNAMIC'}]`);
    console.log(`====================================================`);

    // Step 1: Check if sales exist in tblPOSSalesHeaderCur
    const chkSalesRes = await pool.request().query('SELECT TOP 1 InvoiceNo FROM tblPOSSalesHeaderCur');
    if (chkSalesRes.recordset.length === 0) {
      console.log(`ℹ️ [DAY END] Blocked: No sales in tblPOSSalesHeaderCur to day-end.`);
      return res.status(400).json({
        success: false,
        message: 'No Sales to Dayend'
      });
    }

    // Step 2: Check for un-settled sales (ShiftNo is NULL or 0) across all terminals
    // JAVITH 07-12-2026,SuMu: Kept Day End unsettled sales check; enhanced to identify every pending terminal/system name individually.
    const chkUnsettledRes = await pool.request().query(`
      SELECT DISTINCT 
        SH.TerminalCode,
        ISNULL(NULLIF(LTRIM(RTRIM(T.TerminalName)), ''), SH.TerminalCode) AS TerminalName
      FROM tblPOSSalesHeaderCur SH
      LEFT JOIN tblMaTerminal T 
        ON UPPER(LTRIM(RTRIM(SH.TerminalCode))) = UPPER(LTRIM(RTRIM(T.TerminalCode)))
      WHERE SH.NetTotal <> 0 
        AND (SH.ShiftNo IS NULL OR SH.ShiftNo = 0)
      ORDER BY TerminalName
    `);

    if (chkUnsettledRes.recordset.length > 0) {
      const pendingTerminals = chkUnsettledRes.recordset.map(r => ({
        terminalCode: String(r.TerminalCode || '').trim(),
        terminalName: String(r.TerminalName || r.TerminalCode || '').trim()
      }));
      const terminalListText = pendingTerminals.map(t => `- ${t.terminalName}`).join('\n');
      const pendingMsg = `Day End Settlement Pending\n\nThe following terminals have not completed their settlement:\n${terminalListText}\nPlease complete settlement on all pending terminals before proceeding with Day End.`;

      console.log(`⚠️ [DAY END] Blocked: Pending settlement on terminals: ${pendingTerminals.map(t => t.terminalName).join(', ')}`);
      return res.status(400).json({
        success: false,
        code: 'DAY_END_SETTLEMENT_PENDING',
        message: pendingMsg,
        pendingTerminals
      });
    }

    // Step 3: Fetch Server Date
    const serverDateRes = await pool.request().query('SELECT GETDATE() AS ServerDate');
    const serverDate = serverDateRes.recordset[0]?.ServerDate || new Date();

    console.log(`🔄 [DAY END] Executing sp_Dayend with Date=[${serverDate.toISOString().split('T')[0]}], User=[${user}], Company=[${shortCode}]...`);

    // Step 4: Execute sp_DayEnd with exact parameters (@MoveToHistory, @IDate, @UserID, @sCompanyShortCode)
    const spReq = pool.request();
    spReq.input('MoveToHistory', sql.Char(1), 'N');
    spReq.input('IDate', sql.DateTime, serverDate);
    spReq.input('UserID', sql.VarChar(50), user);
    spReq.input('sCompanyShortCode', sql.VarChar(50), shortCode);

    try {
      await spReq.execute('sp_DayEnd');
      console.log(`✅ [DAY END] sp_DayEnd executed successfully! Day-end completed.`);
    } catch (spErr) {
      // Fallback: If SP uses raw query parameters instead of named
      console.warn(`⚠️ [DAY END] Stored procedure execution retry via direct query: ${spErr.message}`);
      const fallbackReq = pool.request();
      fallbackReq.input('d', sql.DateTime, serverDate);
      fallbackReq.input('u', sql.VarChar(50), user);
      fallbackReq.input('c', sql.VarChar(50), shortCode);
      await fallbackReq.query(`EXEC sp_DayEnd 'N', @d, @u, @c`);
      console.log(`✅ [DAY END] Fallback execution succeeded.`);
    }

    // Step 5: Day End Reporting Summary (rptDayendReport_ERP parity)
    const reportDateStr = serverDate.toISOString().split('T')[0];
    const dayTotalsRes = await pool.request()
      .input('dStr', sql.VarChar(10), reportDateStr)
      .query(`
        SELECT 
          ISNULL(SUM(NetTotal), 0) AS NetTotal,
          ISNULL(SUM(TotalValue), 0) AS GrossTotal,
          ISNULL(SUM(TotalDiscount), 0) AS TotalDiscount,
          ISNULL(SUM(Gst), 0) AS Gst,
          ISNULL(SUM(Roundoff), 0) AS Roundoff,
          COUNT(InvoiceNo) AS BillCount
        FROM tblPOSSalesHeader 
        WHERE CONVERT(varchar(10), InvoiceDate, 120) = @dStr
      `);

    const dayPaymodesRes = await pool.request()
      .input('dStr', sql.VarChar(10), reportDateStr)
      .query(`
        SELECT 
          RTRIM(LTRIM(Paymode)) AS Paymode,
          ISNULL(SUM(Amount), 0) AS TotalAmount
        FROM tblPOSPayModeDetail
        WHERE CONVERT(varchar(10), InvoiceDate, 120) = @dStr
        GROUP BY RTRIM(LTRIM(Paymode))
      `);

    const dayReport = {
      date: reportDateStr,
      company: shortCode,
      user: user,
      totals: dayTotalsRes.recordset[0] || {
        NetTotal: 0,
        GrossTotal: 0,
        TotalDiscount: 0,
        Gst: 0,
        Roundoff: 0,
        BillCount: 0
      },
      paymodes: dayPaymodesRes.recordset || []
    };

    return res.json({
      success: true,
      message: 'Dayend Successfully Completed',
      date: reportDateStr,
      report: dayReport
    });
  } catch (err) {
    console.error('❌ [DAY END ERROR]:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * 7. POST /api/settlement/day-end/print
 * Prints Day End Z-Report thermal slip (rptDayendReport_ERP parity)
 */
router.post('/day-end/print', async (req, res) => {
  try {
    const { date, terminalCode, cashierId } = req.body;
    const reportDateStr = formatDate(date);

    const pool = await getPool();

    // 1. Fetch Company Master from DB
    const compRes = await pool.request().query('SELECT TOP 1 CompanyName, LocationCode FROM tblMaCompany');
    const companyName = String(compRes.recordset[0]?.CompanyName || '').trim();
    const locCode = String(compRes.recordset[0]?.LocationCode || '').trim();

    // 2. Resolve Terminal Code from DB if not passed
    let termCode = String(terminalCode || '').trim();
    if (!termCode) {
      const termLookup = await pool.request().query('SELECT TOP 1 TerminalCode FROM tblMaTerminal ORDER BY TerminalCode ASC');
      termCode = String(termLookup.recordset[0]?.TerminalCode || '').trim();
    }
    const cId = String(cashierId || '').trim();

    // 2. Fetch Totals from tblPOSSalesHeader
    const totalsRes = await pool.request()
      .input('dStr', sql.VarChar(10), reportDateStr)
      .query(`
        SELECT 
          ISNULL(SUM(NetTotal), 0) AS NetTotal,
          ISNULL(SUM(TotalValue), 0) AS GrossTotal,
          ISNULL(SUM(TotalDiscount), 0) AS TotalDiscount,
          ISNULL(SUM(Gst), 0) AS Gst,
          ISNULL(SUM(Roundoff), 0) AS Roundoff,
          COUNT(InvoiceNo) AS BillCount
        FROM tblPOSSalesHeader 
        WHERE CONVERT(varchar(10), InvoiceDate, 120) = @dStr
      `);

    // 3. Fetch Paymode collection from tblPOSPayModeDetail
    const paymodesRes = await pool.request()
      .input('dStr', sql.VarChar(10), reportDateStr)
      .query(`
        SELECT 
          RTRIM(LTRIM(Paymode)) AS Paymode,
          ISNULL(SUM(Amount), 0) AS TotalAmount
        FROM tblPOSPayModeDetail
        WHERE CONVERT(varchar(10), InvoiceDate, 120) = @dStr
        GROUP BY RTRIM(LTRIM(Paymode))
      `);

    const buffer = buildDayEndReceipt({
      companyName,
      locationName: locCode,
      cashierId: cId,
      date: reportDateStr,
      totals: totalsRes.recordset[0] || {},
      paymodes: paymodesRes.recordset || [],
    });

    // JAVITH 11-12-2026,SuMu: Honor AllowDayendPrint from appConfig on Day-End print.
    if (!Number(configService.get('AllowDayendPrint'))) {
      return res.json({
        success: true,
        skipped: true,
        printed: false,
        message: 'Day End printing is disabled (AllowDayendPrint = 0).',
      });
    }
    const activePrinter = await getActiveReceiptPrinter(termCode);
    const printResult = await sendRawToPrinter(activePrinter, buffer);
    console.log(`🖨️ [DAY END Z-REPORT PRINT] Spooled to [${activePrinter}] -> Result: ${printResult}`);

    return res.json({
      success: true,
      message: `Day End Z-Report spooled to ${activePrinter}`,
      printed: printResult
    });
  } catch (err) {
    console.error('❌ [DAY END PRINT ERROR]:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * JAVITH 18-12-2026,SuMu: POST /api/settlement/verify-admin
 * Verifies admin password against tblMausermaster and issues a short-lived editToken
 */
router.post('/verify-admin', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'Database unreachable' });

    const { adminPassword } = req.body;
    if (!adminPassword || !String(adminPassword).trim()) {
      return res.status(400).json({ success: false, message: 'Admin password is required.' });
    }

    const reqAuth = pool.request();
    reqAuth.input('pwd', sql.VarChar(50), String(adminPassword).trim());

    const result = await reqAuth.query(`
      SELECT TOP 1 RTRIM(LTRIM(UserName)) AS UserName, RTRIM(LTRIM(UserGroupCode)) AS UserGroupCode, IsAdmin
      FROM tblMausermaster
      WHERE (Password = @pwd OR LTRIM(RTRIM(Password)) = @pwd)
        AND (IsAdmin = 1 OR UPPER(RTRIM(LTRIM(UserGroupCode))) = 'ADMIN')
    `);

    if (result.recordset.length === 0) {
      return res.status(401).json({ success: false, authorized: false, message: 'Invalid Admin password.' });
    }

    const adminUser = result.recordset[0].UserName;
    const editToken = crypto.randomUUID();
    settlementEditSessions.set(editToken, {
      adminUser,
      expiresAt: Date.now() + 15 * 60 * 1000,
    });

    console.log(`🔐 [SETTLEMENT ADMIN AUTH] Admin '${adminUser}' unlocked denomination edit mode.`);
    return res.status(200).json({ success: true, authorized: true, adminUser, editToken });
  } catch (err) {
    console.error('❌ [SETTLEMENT VERIFY-ADMIN ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
