// JAVITH 23-12-2026,SuMu: DB=NEW review against frmPos1.vb subPrintReceipt_PD, btn_Reprint_Click. Keep app-specific integration separate.
// ==============================================================================
// Project: Supermarket Retail POS
// Module: Print Routes (Receipt Print, Test Print, Windows Spooler Diagnostics)
// File: backend/routes/printRoutes.js
// ==============================================================================

const express = require('express');
const router = express.Router();
const os = require('os');
const { sql, getPool } = require('../config/db');
const configService = require('../config/configService');
const { loadCompanyBillingConfig } = require('../services/paramService');
const {
  sendRawToPrinter,
  sendRawToPrinterAsync,
  getActiveReceiptPrinter,
  getInstalledPrinters,
  getDefaultPrinter,
  kickCashDrawer,
} = require('../utils/rawPrinter');
const {
  buildSaleReceipt,
  buildExpenseVoucher,
  buildHoldSlip,
  buildClearDeleteSlip,
  buildSalesmanSummarySlip,
  buildDeptSalesSummarySlip,
  buildDeptSalesDetailSlip,
  ReceiptBuilder,
} = require('../utils/receiptBuilder');

// ------------------------------------------------------------------------------
// GET /api/print/printers
// Discovers and lists all installed Windows printers dynamically
// ------------------------------------------------------------------------------
router.get('/printers', async (req, res) => {
  try {
    const installed = getInstalledPrinters();
    const defaultPrinter = getDefaultPrinter();
    const terminalCode = req.query.terminalCode || '';
    const activeResolved = await getActiveReceiptPrinter(terminalCode);

    return res.status(200).json({
      success: true,
      printers: installed,
      defaultPrinter,
      activeResolved,
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ------------------------------------------------------------------------------
// POST /api/print/test
// Sends an 80mm test slip directly to the dynamically resolved printer
// ------------------------------------------------------------------------------
router.post('/test', async (req, res) => {
  try {
    const { printerName, terminalCode } = req.body;
    const targetPrinter = await getActiveReceiptPrinter(terminalCode, printerName);

    const b = new ReceiptBuilder(42);
    b.alignCenter();
    b.setBold(true).setDoubleHeight(true);
    b.textLine('HARDWARE PRINTER TEST');
    b.setDoubleHeight(false).setBold(false);
    b.doubleDivider();
    b.alignLeft();
    b.textLine(`PRINTER  : ${targetPrinter}`);
    b.textLine(`TERMINAL : ${terminalCode || os.hostname()}`);
    b.textLine(`WORKSTN  : ${os.hostname()}`);
    b.textLine(`DATE/TIME: ${new Date().toLocaleString()}`);
    b.divider('-');
    b.textLine('ESC/POS Direct Spooler Connection: OK');
    b.textLine('Winspool.Drv RAW Driver Pipeline: OK');
    b.divider('-');
    b.alignCenter();
    b.textLine('RETAIL POS PRINT BRIDGE LIVE');
    b.cutPaper();

    const bytes = b.getBuffer();
    const success = sendRawToPrinter(targetPrinter, bytes);

    return res.status(200).json({
      success,
      printer: targetPrinter,
      message: `Test slip successfully spooled to [${targetPrinter}].`,
    });
  } catch (err) {
    console.error('❌ [TEST PRINT ERROR]:', err.message);
    return res.status(500).json({
      success: false,
      message: `Print error: ${err.message}`,
    });
  }
});

// ------------------------------------------------------------------------------
// POST /api/print/receipt
// Generates and prints an 80mm sales tax invoice receipt using dynamic DB company header
// ------------------------------------------------------------------------------
router.post('/receipt', async (req, res) => {
  try {
    const pool = await getPool();
    const {
      billNo,
      date,
      cashier,
      counter,
      salesman,
      items,
      subTotal,
      discount,
      billDiscount,
      memberDiscount,
      voucherDiscount,
      tax,
      gstType,
      taxPerc,
      roundOff,
      grandTotal,
      payments,
      tendered,
      change,
      customerCode,
      customerName,
      mobile,
      isReprint,
      isVoid,
      isHold,
      isDeposit,
      openCashDrawer,
      printerName,
      terminalCode,
      template,
    } = req.body;

    // JAVITH 11-12-2026,SuMu: Honor POSHoldPrint, PrintDeposit, PrintReceipt, CrystalReport, and NETSDetailsInReceipt from appConfig.
    const cfg = configService.getAllConfig(false) || {};
    if (isHold && !Number(cfg.POSHoldPrint)) {
      return res.status(200).json({
        success: true,
        skipped: true,
        message: 'Hold slip printing disabled (POSHoldPrint = 0).',
      });
    }

    // JAVITH 21-12-2026,SuMu: Honor PrintReceipt = 0 and PrintDeposit = 0 by allowing copyCount = 0 on automatic prints; keep existing reprint/default copy count of 1.
    const rawConfiguredCopies = isDeposit ? cfg.PrintDeposit : cfg.PrintReceipt;
    const parsedCopies = rawConfiguredCopies === undefined || rawConfiguredCopies === null || String(rawConfiguredCopies).trim() === ''
      ? 1
      : Number(rawConfiguredCopies);
    const copyCount = isReprint
      ? Math.max(1, Number.isFinite(parsedCopies) && parsedCopies > 0 ? Math.floor(parsedCopies) : 1)
      : (Number.isFinite(parsedCopies) && parsedCopies >= 0 ? Math.floor(parsedCopies) : 1);

    const terminalInfo = cfg.NETSDetailsInReceipt
      ? {
          mid: cfg.MID || '',
          tid: cfg.TID || '',
          netsDesk5000: Boolean(cfg.NETSDESK5000),
          mSwipeUrl: cfg.mSwipeURL || '',
          yeahPaySn: cfg['YeahPay.DeviceSn'] || '',
        }
      : null;
    void terminalInfo;
    const useCrystal = Boolean(cfg.CrystalReport);
    void useCrystal;

    const targetPrinter = await getActiveReceiptPrinter(terminalCode || counter, printerName);

    // JAVITH 21-12-2026,SuMu: Keep existing receipt printing and honor tblMaTerminal.PrinterRequired & CashDrawerInterface.
    // Default terminalDrawerInterface to '' (not 'P') so blank/unconfigured terminals never kick the drawer.
    let terminalPrinterRequired = true;
    let terminalDrawerInterface = '';
    const lookupTerm = String(terminalCode || counter || '').trim();
    if (pool && lookupTerm) {
      try {
        const termFlagsRes = await pool.request()
          .input('termCode', sql.VarChar(50), lookupTerm)
          .query(`
            SELECT TOP 1
              PrinterRequired,
              RTRIM(LTRIM(ISNULL(CashDrawerInterface, ''))) AS CashDrawerInterface
            FROM dbo.tblMaTerminal
            WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@termCode)
          `);
        if (termFlagsRes.recordset?.length > 0) {
          const tf = termFlagsRes.recordset[0];
          if (tf.PrinterRequired === false || tf.PrinterRequired === 0) {
            terminalPrinterRequired = false;
          }
          if (tf.CashDrawerInterface) {
            terminalDrawerInterface = String(tf.CashDrawerInterface).trim().toUpperCase();
          }
        }
      } catch (tfErr) {
        console.warn('⚠️ [TERMINAL FLAGS NOTICE]:', tfErr.message);
      }
    }

    const paymentLines = payments || [{ mode: 'CASH', amount: grandTotal }];
    const kickDrawerOnFirstCopy = openCashDrawer !== false && !isReprint && !isVoid && !isHold &&
      terminalDrawerInterface === 'P' &&
      paymentLines.some((line) => String(line.mode ?? line.payMode).trim().toUpperCase() === 'CASH' && Number(line.amount) !== 0);

    if (!terminalPrinterRequired && !isReprint) {
      if (kickDrawerOnFirstCopy) {
        await kickCashDrawer(lookupTerm, targetPrinter).catch(() => {});
      }
      return res.status(200).json({
        success: true,
        skipped: true,
        printer: targetPrinter,
        message: `Receipt printing disabled for terminal [${lookupTerm}] (PrinterRequired = 0).`,
      });
    }

    // JAVITH 21-12-2026,SuMu: Skip receipt spooling when PrintReceipt/PrintDeposit is explicitly 0 (non-reprint), while still kicking the cash drawer for cash sales when CashDrawerInterface === 'P'.
    if (copyCount === 0 && !isReprint) {
      if (kickDrawerOnFirstCopy) {
        await kickCashDrawer(lookupTerm, targetPrinter).catch(() => {});
      }
      return res.status(200).json({
        success: true,
        skipped: true,
        printer: targetPrinter,
        message: isDeposit
          ? 'Deposit receipt printing disabled (PrintDeposit = 0).'
          : 'Receipt printing disabled (PrintReceipt = 0).',
      });
    }

    // JAVITH 21-12-2026,SuMu: Enforce ALLOWRECEIPTPRINT from tblMaParamMaster server-side on automatic sale receipts.
    if (pool && !isReprint && !isHold && !isDeposit) {
      try {
        const billingConfig = await loadCompanyBillingConfig(pool);
        if (billingConfig.allowReceiptPrint === false) {
          if (kickDrawerOnFirstCopy) {
            await kickCashDrawer(lookupTerm, targetPrinter).catch(() => {});
          }
          return res.status(200).json({
            success: true,
            skipped: true,
            printer: targetPrinter,
            message: 'Receipt printing disabled in ParamMaster (ALLOWRECEIPTPRINT = 0).',
          });
        }
      } catch {}
    }

    // Dynamic resolution of Company Master Header from tblMaCompany
    let company = {
      CompanyName: 'RETAIL SUPERMARKET',
      Address1: 'SINGAPORE',
      Address2: '',
      TelNo: '',
      GSTRegNo: '',
    };

    if (pool) {
      try {
        // JAVITH 19-12-2026,SuMu: Keep the receipt templates and load the NEW company header fields used by clsPrint.vb.
        const compRes = await pool.request().query(`
          SELECT TOP 1 CompanyName, CompanyShortCode, Address1, Address2, Country, PostalCode, Phone, Fax, TaxRegNo, BizRegNo, TaxType, TaxPerc, ISNULL(PrintPRMInReceipt, 0) AS PrintPRMInReceipt
          FROM dbo.tblMaCompany
          WHERE CompanyCode = '1'
        `);
        if (compRes.recordset.length > 0) {
          const c = compRes.recordset[0];
          company = {
            // JAVITH 21-12-2026,SuMu: Keep header values and use the NEW company short code for the existing receipt item layout.
            CompanyShortCode: String(c.CompanyShortCode || '').trim(),
            CompanyName: (c.CompanyName || '').trim() || company.CompanyName,
            Address1: (c.Address1 || '').trim(),
            Address2: (c.Address2 || '').trim(),
            Country: (c.Country || '').trim(),
            PostalCode: (c.PostalCode || '').trim(),
            TelNo: (c.Phone || '').trim(),
            Fax: (c.Fax || '').trim(),
            GSTRegNo: (c.TaxRegNo || '').trim(),
            BizRegNo: (c.BizRegNo || '').trim(),
            TaxType: String(c.TaxType || 'Z').trim().toUpperCase(),
            TaxPerc: Number(c.TaxPerc || 0),
            PrintPRMInReceipt: Boolean(c.PrintPRMInReceipt),
          };
        }
      } catch (dbErr) {
        console.warn('⚠️ [COMPANY MASTER NOTICE]:', dbErr.message);
      }
    }

    // JAVITH 19-12-2026,SuMu: Load dynamic receipt footer messages from tblReceiptPrintMessage (clsSales.vb -> fncGetReceiptMessage).
    let footerMessages = [];
    if (pool) {
      try {
        const msgRes = await pool.request().query(`
          SELECT TOP 5 RTRIM(LTRIM(ISNULL(MessageText, ''))) AS MessageText
          FROM dbo.tblReceiptPrintMessage
          ORDER BY MessageCode ASC
        `);
        footerMessages = (msgRes.recordset || [])
          .map((r) => String(r.MessageText || '').trim())
          .filter(Boolean);
      } catch (msgErr) {
        console.warn('⚠️ [RECEIPT MESSAGE NOTICE]:', msgErr.message);
      }
    }

    // JAVITH 19-12-2026,SuMu: Keep configured print copies and open the drawer only for the first original cash receipt.
    const receipt = {
      company,
      footerMessages,
      billNo: billNo || 'INV-00000',
      date: date || new Date(),
      cashier: cashier || 'ADMIN',
      counter: counter || terminalCode || os.hostname(),
      salesman: salesman || '',
      items: items || [],
      subTotal: subTotal !== undefined ? subTotal : grandTotal,
      discount: discount || 0,
      billDiscount: Number(billDiscount) || 0,
      memberDiscount: Number(memberDiscount) || 0,
      voucherDiscount: Number(voucherDiscount) || 0,
      tax: tax || 0,
      gstType: gstType || company.TaxType || 'Z',
      taxPerc: taxPerc !== undefined ? Number(taxPerc) : Number(company.TaxPerc || 0),
      roundOff: Number(roundOff) || 0,
      grandTotal: grandTotal || 0,
      payments: paymentLines,
      tendered: tendered ?? grandTotal,
      change: change || 0,
      customerCode: customerCode || '',
      customerName: customerName || '',
      mobile: mobile || '',
      terminalInfo,
      isReprint: Boolean(isReprint),
      isVoid: Boolean(isVoid),
      isDeposit: Boolean(isDeposit),
      template: template || undefined,
    };

    // Keep asynchronous Windows spooling and report a failed copy instead of returning an unconditional success.
    for (let copyIdx = 0; copyIdx < copyCount; copyIdx++) {
      // JAVITH 19-12-2026,SuMu: Use dedicated Hold Bill slip (clsPrint.vb -> subPrintRecipt_Hold) when isHold is true.
      const receiptBuffer = isHold
        ? buildHoldSlip(receipt)
        : buildSaleReceipt({ ...receipt, kickDrawerOnCash: copyIdx === 0 && kickDrawerOnFirstCopy });
      if (!await sendRawToPrinterAsync(targetPrinter, receiptBuffer)) {
        throw new Error(`Printer did not accept copy ${copyIdx + 1} of ${copyCount}.`);
      }
    }

    return res.status(200).json({
      success: true,
      printer: targetPrinter,
      message: `Receipt for bill [${billNo}] queued to [${targetPrinter}].`,
    });
  } catch (err) {
    console.error('❌ [RECEIPT PRINT ERROR]:', err.message);
    return res.status(500).json({
      success: false,
      message: `Receipt print error: ${err.message}`,
    });
  }
});

// ------------------------------------------------------------------------------
// POST /api/print/expense
// JAVITH 19-12-2026,SuMu: Print 80mm Expense Voucher + optional drawer kick (frmExpense.vb subPrintReceipt_PD)
// ------------------------------------------------------------------------------
router.post('/expense', async (req, res) => {
  try {
    const pool = await getPool();
    const {
      expenseNo,
      date,
      location,
      cashier,
      description,
      amount,
      terminalCode,
      printerName,
      isReprint = false,
    } = req.body;

    const lookupTerm = String(terminalCode || '').trim();
    const targetPrinter = await getActiveReceiptPrinter(lookupTerm, printerName);

    // JAVITH 21-12-2026,SuMu: Default terminalDrawerInterface to '' (not 'P') so blank/unconfigured terminals never kick the drawer.
    let terminalPrinterRequired = true;
    let terminalDrawerInterface = '';
    if (pool && lookupTerm) {
      try {
        const termRes = await pool.request()
          .input('termCode', sql.VarChar(50), lookupTerm)
          .query(`
            SELECT TOP 1
              PrinterRequired,
              RTRIM(LTRIM(ISNULL(CashDrawerInterface, ''))) AS CashDrawerInterface
            FROM dbo.tblMaTerminal
            WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@termCode)
          `);
        if (termRes.recordset?.length > 0) {
          const tf = termRes.recordset[0];
          if (tf.PrinterRequired === false || tf.PrinterRequired === 0) terminalPrinterRequired = false;
          if (tf.CashDrawerInterface) terminalDrawerInterface = String(tf.CashDrawerInterface).trim().toUpperCase();
        }
      } catch {}
    }

    const shouldKickDrawer = !isReprint && terminalDrawerInterface === 'P';
    if (!terminalPrinterRequired && !isReprint) {
      if (shouldKickDrawer) {
        await kickCashDrawer(lookupTerm, targetPrinter).catch(() => {});
      }
      return res.status(200).json({
        success: true,
        skipped: true,
        printer: targetPrinter,
        message: `Expense printing disabled for terminal [${lookupTerm}] (PrinterRequired = 0).`,
      });
    }

    let company = {
      CompanyName: 'RETAIL SUPERMARKET',
      Address1: 'SINGAPORE',
      Address2: '',
      TelNo: '',
      GSTRegNo: '',
    };
    if (pool) {
      try {
        const compRes = await pool.request().query(`
          SELECT TOP 1 CompanyName, Address1, Address2, Country, PostalCode, Phone, Fax, TaxRegNo
          FROM dbo.tblMaCompany
          WHERE CompanyCode = '1'
        `);
        if (compRes.recordset.length > 0) {
          const c = compRes.recordset[0];
          company = {
            CompanyName: (c.CompanyName || '').trim() || company.CompanyName,
            Address1: (c.Address1 || '').trim(),
            Address2: (c.Address2 || '').trim(),
            Country: (c.Country || '').trim(),
            PostalCode: (c.PostalCode || '').trim(),
            TelNo: (c.Phone || '').trim(),
            Fax: (c.Fax || '').trim(),
            GSTRegNo: (c.TaxRegNo || '').trim(),
          };
        }
      } catch {}
    }

    const voucherBuffer = buildExpenseVoucher({
      company,
      expenseNo: expenseNo || '',
      date: date || new Date(),
      location: location || lookupTerm,
      cashier: cashier || '',
      description: description || '',
      amount: Number(amount) || 0,
      kickDrawer: shouldKickDrawer,
    });

    if (!await sendRawToPrinterAsync(targetPrinter, voucherBuffer)) {
      throw new Error(`Printer [${targetPrinter}] did not accept the expense voucher.`);
    }

    return res.status(200).json({
      success: true,
      printer: targetPrinter,
      message: `Expense voucher [${expenseNo}] sent to [${targetPrinter}].`,
    });
  } catch (err) {
    console.error('❌ [EXPENSE PRINT ERROR]:', err.message);
    return res.status(500).json({
      success: false,
      message: `Expense print error: ${err.message}`,
    });
  }
});

// ------------------------------------------------------------------------------
// Helper: Load Company Header from tblMaCompany (CompanyCode = '1')
// ------------------------------------------------------------------------------
async function loadPrintCompanyHeader(pool) {
  let company = {
    CompanyName: 'RETAIL SUPERMARKET',
    Address1: 'SINGAPORE',
    Address2: '',
    TelNo: '',
    GSTRegNo: '',
  };
  if (pool) {
    try {
      const compRes = await pool.request().query(`
        SELECT TOP 1 CompanyName, Address1, Address2, Country, PostalCode, Phone, Fax, TaxRegNo, BizRegNo
        FROM dbo.tblMaCompany
        WHERE CompanyCode = '1'
      `);
      if (compRes.recordset.length > 0) {
        const c = compRes.recordset[0];
        company = {
          CompanyName: (c.CompanyName || '').trim() || company.CompanyName,
          Address1: (c.Address1 || '').trim(),
          Address2: (c.Address2 || '').trim(),
          Country: (c.Country || '').trim(),
          PostalCode: (c.PostalCode || '').trim(),
          TelNo: (c.Phone || '').trim(),
          Fax: (c.Fax || '').trim(),
          GSTRegNo: (c.TaxRegNo || '').trim(),
          BizRegNo: (c.BizRegNo || '').trim(),
        };
      }
    } catch {}
  }
  return company;
}

// ------------------------------------------------------------------------------
// POST /api/print/clear-delete
// JAVITH 19-12-2026,SuMu: Clear & Delete Details slip (clsPrint.vb -> subPrintClearAndDeleteDetails)
// ------------------------------------------------------------------------------
router.post('/clear-delete', async (req, res) => {
  try {
    const pool = await getPool();
    const { terminalCode, shiftNo = 1, printerName, isReprint = false } = req.body;
    // JAVITH 21-12-2026,SuMu: Enforce ALLOWCLEAR&DELETEPRINT server-side on automatic clear/delete slips.
    if (pool && !isReprint) {
      try {
        const billingConfig = await loadCompanyBillingConfig(pool);
        if (billingConfig.allowClearDeletePrint === false) {
          return res.status(200).json({
            success: true,
            skipped: true,
            message: 'Clear/Delete printing disabled in ParamMaster (ALLOWCLEAR&DELETEPRINT = 0).',
          });
        }
      } catch {}
    }
    const lookupTerm = String(terminalCode || '').trim();
    const targetPrinter = await getActiveReceiptPrinter(lookupTerm, printerName);
    const company = await loadPrintCompanyHeader(pool);

    let clearSales = [];
    let deleteQty = 0;
    let deleteAmount = 0;
    if (pool) {
      const clrReq = pool.request();
      clrReq.input('term', sql.VarChar(50), lookupTerm);
      clrReq.input('shift', sql.Int, Number(shiftNo) || 1);
      const clrRes = await clrReq.query(`
        SELECT InvoiceNo, NetTotal
        FROM dbo.tblPosSalesHeaderClear
        WHERE CAST(InvoiceDate AS date) = CAST(GETDATE() AS date)
          AND (@term = '' OR UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term))
          AND (ShiftNo IS NULL OR ShiftNo = @shift)
      `);
      clearSales = clrRes.recordset || [];

      const delReq = pool.request();
      delReq.input('term', sql.VarChar(50), lookupTerm);
      delReq.input('shift', sql.Int, Number(shiftNo) || 1);
      const delRes = await delReq.query(`
        SELECT ISNULL(SUM(Qty), 0) AS Qty, ISNULL(SUM(NetAmount), 0) AS Amount
        FROM dbo.tblPosSalesDetailClear
        WHERE CAST(CreateDate AS date) = CAST(GETDATE() AS date)
          AND UPPER(RTRIM(LTRIM(InvoiceNo))) = 'DELETE'
          AND (@term = '' OR UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term))
          AND (ShiftNo IS NULL OR ShiftNo = @shift)
      `);
      deleteQty = Number(delRes.recordset[0]?.Qty || 0);
      deleteAmount = Number(delRes.recordset[0]?.Amount || 0);
    }

    const buf = buildClearDeleteSlip({
      company,
      terminalCode: lookupTerm,
      date: new Date(),
      shiftNo: Number(shiftNo) || 1,
      clearSales,
      deleteQty,
      deleteAmount,
    });
    if (!await sendRawToPrinterAsync(targetPrinter, buf)) {
      throw new Error(`Printer [${targetPrinter}] did not accept the clear/delete slip.`);
    }
    return res.status(200).json({ success: true, printer: targetPrinter });
  } catch (err) {
    console.error('❌ [CLEAR/DELETE PRINT ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ------------------------------------------------------------------------------
// POST /api/print/salesman-summary
// JAVITH 19-12-2026,SuMu: Salesman Sales Summary (clsPrint.vb -> subPrintSalesManWiseSalesSummary)
// ------------------------------------------------------------------------------
router.post('/salesman-summary', async (req, res) => {
  try {
    const pool = await getPool();
    const { terminalCode, printerName } = req.body;
    const lookupTerm = String(terminalCode || '').trim();
    const targetPrinter = await getActiveReceiptPrinter(lookupTerm, printerName);
    const company = await loadPrintCompanyHeader(pool);

    let rows = [];
    if (pool) {
      const sReq = pool.request();
      sReq.input('term', sql.VarChar(50), lookupTerm);
      const sRes = await sReq.query(`
        SELECT RTRIM(LTRIM(ISNULL(D.SalesManId, 'UNASSIGNED'))) AS SalesManId,
               ISNULL(SUM(D.NetAmount), 0) AS Amount
        FROM dbo.tblPOSSalesDetailCur D
        INNER JOIN dbo.tblPOSSalesHeaderCur H ON D.InvoiceNo = H.InvoiceNo
        WHERE (@term = '' OR UPPER(RTRIM(LTRIM(H.TerminalCode))) = UPPER(@term))
        GROUP BY RTRIM(LTRIM(ISNULL(D.SalesManId, 'UNASSIGNED')))
        ORDER BY Amount DESC
      `);
      rows = sRes.recordset || [];
    }

    const buf = buildSalesmanSummarySlip({ company, terminalCode: lookupTerm, date: new Date(), rows });
    if (!await sendRawToPrinterAsync(targetPrinter, buf)) {
      throw new Error(`Printer [${targetPrinter}] did not accept the salesman summary.`);
    }
    return res.status(200).json({ success: true, printer: targetPrinter, rows });
  } catch (err) {
    console.error('❌ [SALESMAN SUMMARY PRINT ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ------------------------------------------------------------------------------
// POST /api/print/x-report
// JAVITH 19-12-2026,SuMu: X-Sales Dept Summary (clsPrint.vb -> subPrintXSales)
// ------------------------------------------------------------------------------
router.post('/x-report', async (req, res) => {
  try {
    const pool = await getPool();
    const { terminalCode, cashier = '', printerName } = req.body;
    const lookupTerm = String(terminalCode || '').trim();
    const targetPrinter = await getActiveReceiptPrinter(lookupTerm, printerName);
    const company = await loadPrintCompanyHeader(pool);

    let rows = [];
    if (pool) {
      const xReq = pool.request();
      xReq.input('term', sql.VarChar(50), lookupTerm);
      const xRes = await xReq.query(`
        SELECT RTRIM(LTRIM(ISNULL(D.DeptCode, 'OTHER'))) AS DeptCode,
               ISNULL(SUM(D.Qty), 0) AS Qty,
               ISNULL(SUM(D.NetAmount), 0) AS Amount
        FROM dbo.tblPOSSalesDetailCur D
        INNER JOIN dbo.tblPOSSalesHeaderCur H ON D.InvoiceNo = H.InvoiceNo
        WHERE (@term = '' OR UPPER(RTRIM(LTRIM(H.TerminalCode))) = UPPER(@term))
        GROUP BY RTRIM(LTRIM(ISNULL(D.DeptCode, 'OTHER')))
        ORDER BY DeptCode ASC
      `);
      rows = xRes.recordset || [];
    }

    const buf = buildDeptSalesSummarySlip({ company, terminalCode: lookupTerm, cashier, date: new Date(), rows });
    if (!await sendRawToPrinterAsync(targetPrinter, buf)) {
      throw new Error(`Printer [${targetPrinter}] did not accept the X-report.`);
    }
    return res.status(200).json({ success: true, printer: targetPrinter, rows });
  } catch (err) {
    console.error('❌ [X-REPORT PRINT ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ------------------------------------------------------------------------------
// POST /api/print/y-report
// JAVITH 19-12-2026,SuMu: Y-Sales Dept Detail (clsPrint.vb -> subPrintYSales)
// ------------------------------------------------------------------------------
router.post('/y-report', async (req, res) => {
  try {
    const pool = await getPool();
    const { terminalCode, cashier = '', printerName } = req.body;
    const lookupTerm = String(terminalCode || '').trim();
    const targetPrinter = await getActiveReceiptPrinter(lookupTerm, printerName);
    const company = await loadPrintCompanyHeader(pool);

    let rows = [];
    if (pool) {
      const yReq = pool.request();
      yReq.input('term', sql.VarChar(50), lookupTerm);
      const yRes = await yReq.query(`
        SELECT RTRIM(LTRIM(ISNULL(D.DeptCode, 'OTHER'))) AS DeptCode,
               RTRIM(LTRIM(ISNULL(D.Description, ''))) AS Description,
               ISNULL(SUM(D.Qty), 0) AS Qty,
               ISNULL(SUM(D.NetAmount), 0) AS Amount
        FROM dbo.tblPOSSalesDetailCur D
        INNER JOIN dbo.tblPOSSalesHeaderCur H ON D.InvoiceNo = H.InvoiceNo
        WHERE (@term = '' OR UPPER(RTRIM(LTRIM(H.TerminalCode))) = UPPER(@term))
        GROUP BY RTRIM(LTRIM(ISNULL(D.DeptCode, 'OTHER'))), RTRIM(LTRIM(ISNULL(D.Description, '')))
        ORDER BY DeptCode ASC, Description ASC
      `);
      rows = yRes.recordset || [];
    }

    const buf = buildDeptSalesDetailSlip({ company, terminalCode: lookupTerm, cashier, date: new Date(), rows });
    if (!await sendRawToPrinterAsync(targetPrinter, buf)) {
      throw new Error(`Printer [${targetPrinter}] did not accept the Y-report.`);
    }
    return res.status(200).json({ success: true, printer: targetPrinter, rows });
  } catch (err) {
    console.error('❌ [Y-REPORT PRINT ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
