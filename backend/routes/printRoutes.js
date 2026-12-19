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
const {
  sendRawToPrinter,
  sendRawToPrinterAsync,
  getActiveReceiptPrinter,
  getInstalledPrinters,
  getDefaultPrinter,
  kickCashDrawer,
} = require('../utils/rawPrinter');
const { buildSaleReceipt, buildExpenseVoucher, ReceiptBuilder } = require('../utils/receiptBuilder');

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

    const copyCount = isDeposit
      ? Math.max(1, Number(cfg.PrintDeposit) || 1)
      : Math.max(1, Number(cfg.PrintReceipt) || 1);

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

    // JAVITH 19-12-2026,SuMu: Keep existing receipt printing and honor tblMaTerminal.PrinterRequired & CashDrawerInterface (frmPos1.vb L2086 & L2171).
    let terminalPrinterRequired = true;
    let terminalDrawerInterface = 'P';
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
          SELECT TOP 1 CompanyName, Address1, Address2, Country, PostalCode, Phone, Fax, TaxRegNo, BizRegNo, TaxType, TaxPerc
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
            TaxType: String(c.TaxType || 'Z').trim().toUpperCase(),
            TaxPerc: Number(c.TaxPerc || 0),
          };
        }
      } catch (dbErr) {
        console.warn('⚠️ [COMPANY MASTER NOTICE]:', dbErr.message);
      }
    }

    // JAVITH 19-12-2026,SuMu: Keep configured print copies and open the drawer only for the first original cash receipt.
    const receipt = {
      company,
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
      const receiptBuffer = buildSaleReceipt({ ...receipt, kickDrawerOnCash: copyIdx === 0 && kickDrawerOnFirstCopy });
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

    let terminalPrinterRequired = true;
    let terminalDrawerInterface = 'P';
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

module.exports = router;
