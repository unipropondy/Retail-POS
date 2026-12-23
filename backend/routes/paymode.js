// JAVITH 23-12-2026,SuMu: DB=NEW review against frmPos1.vb AddButtonsToPanel9, fncPaymodeDetailSave. Keep app-specific integration separate.
// ==============================================================================
// Author: JAVITH, BAVANI 28-10-2026
// Project: Supermarket Retail POS
// Module: Payment Modes & Tender Configuration (tblInvPaymode)
// File: routes/paymode.js
//
// Change History:
//   - 28-10-2026 | JAVITH | Dedicated payment mode module separating financial/tender
//                          configuration from inventory management.
// ==============================================================================

const express = require("express");
const router = express.Router();
const { sql, getPool } = require("../config/db");
const configService = require("../config/configService");

// ------------------------------------------------------------------------------
// GET /api/paymode
// [JAVITH - 28-10-2026]: Fetches payment modes configured in [dbo].[tblInvPaymode]
// [AUDIT 2026-11-18]: Includes dynamic paymode3 and paymode4 positions and labels
// Payment mode lookup stays in tblInvPaymode. AddButtonsToPanel9 builds the VB controls.
// Query Parameters:
//   - activeOnly (optional, default: true): Filter only active payment methods
// ------------------------------------------------------------------------------
router.get("/", async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) {
      return res.status(503).json({
        success: false,
        message: "Database is currently unreachable. Please check network/VPN.",
      });
    }

    const activeOnly = req.query.activeOnly !== "false";

    let query = `
      SELECT 
        CAST(Position AS INT) AS Position,
        RTRIM(LTRIM(PayMode)) AS PayMode,
        RTRIM(LTRIM(Description)) AS Description,
        Active,
        ISNULL(Commission, 0) AS Commission,
        ISNULL(isVoucher, 0) AS isVoucher,
        ISNULL(isMember, 0) AS isMember
      FROM [dbo].[tblInvPaymode]
    `;

    // Always fetch all paymodes from tblInvPaymode to properly resolve dynamic paymode3 and paymode4 positions
    const result = await pool.request().query(query + ` ORDER BY Position ASC, PayMode ASC`);
    const allPaymodes = result.recordset || [];

    // Filter active modes for the payment modal grid strictly (Active = 1)
    const paymodes = activeOnly 
      ? allPaymodes.filter(p => p.Active === true)
      : allPaymodes;

    // Resolve dynamic paymode3 & paymode4 from configService (defaults: 14 and 15)
    const paymode3Pos = Number(configService.get("paymode3")) || 14;
    const paymode4Pos = Number(configService.get("paymode4")) || 15;

    const pm3 = allPaymodes.find((p) => Number(p.Position) === paymode3Pos);
    const pm4 = allPaymodes.find((p) => Number(p.Position) === paymode4Pos);

    const paymode3Name = pm3 ? pm3.PayMode : "CREDIT";
    const paymode4Name = pm4 ? pm4.PayMode : "PAYWAY";
    const paymode3Active = pm3 ? Boolean(pm3.Active) : false;
    const paymode4Active = pm4 ? Boolean(pm4.Active) : false;

    return res.status(200).json({
      success: true,
      count: paymodes.length,
      paymodes,
      paymode3: {
        position: paymode3Pos,
        payMode: paymode3Name,
        active: paymode3Active,
      },
      paymode4: {
        position: paymode4Pos,
        payMode: paymode4Name,
        active: paymode4Active,
      },
    });
  } catch (error) {
    console.error(
      "❌ [PAYMODE ERROR] Failed to fetch paymodes:",
      error.message,
    );
    return res.status(500).json({
      success: false,
      message: "Failed to fetch payment modes: " + error.message,
    });
  }
});

// ------------------------------------------------------------------------------
// GET /api/paymode/quick-amounts
// Parity with clsPaymode.vb & frmPayment.vb (tblMaPayAMount)
// Returns active fast cash buttons ($2, $5, $10, $50, $100)
// ------------------------------------------------------------------------------
router.get("/quick-amounts", async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: "Database unreachable" });
    const result = await pool.request().query("SELECT PayAmount, Description, Amount, Active, AmountID FROM tblMaPayAMount WHERE Active = '1' ORDER BY AmountID ASC");
    return res.status(200).json({
      success: true,
      quickAmounts: result.recordset || [],
    });
  } catch (error) {
    console.error("❌ [QUICK AMOUNTS ERROR]:", error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// ------------------------------------------------------------------------------
// GET /api/paymode/vouchers
// Parity with clsPaymode.GetVoucherList() (tblMaVoucherDiscountMaster)
// ------------------------------------------------------------------------------
router.get("/vouchers", async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: "Database unreachable" });
    const result = await pool.request().query("SELECT * FROM tblMaVoucherDiscountMaster ORDER BY VAmount ASC");
    return res.status(200).json({
      success: true,
      vouchers: result.recordset || [],
    });
  } catch (error) {
    console.error("❌ [VOUCHERS ERROR]:", error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// ------------------------------------------------------------------------------
// GET /api/paymode/member-vouchers
// Parity with clsPaymode.GetMemberVoucherList() (tblMemberVoucherMaster)
// ------------------------------------------------------------------------------
router.get("/member-vouchers", async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: "Database unreachable" });
    const memberPoints = Number(req.query.points) || 0;
    const reqQuery = pool.request();
    reqQuery.input("pts", sql.Decimal(18, 2), memberPoints);
    const result = await reqQuery.query("SELECT * FROM tblMemberVoucherMaster WHERE RPUsage <= @pts ORDER BY VAmount ASC");
    return res.status(200).json({
      success: true,
      memberVouchers: result.recordset || [],
    });
  } catch (error) {
    console.error("❌ [MEMBER VOUCHERS ERROR]:", error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// ------------------------------------------------------------------------------
// GET /api/paymode/mswipe/next-invoice
// Parity with clsPaymode.GetMswipeNextInvoiceNo() (Sp_GetMswipeNextInvoiceNo)
// ------------------------------------------------------------------------------
router.get("/mswipe/next-invoice", async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: "Database unreachable" });
    const termCode = String(req.query.terminalCode || "HQPC1").trim();
    const reqSp = pool.request();
    reqSp.input("TerminalCode", sql.VarChar(10), termCode.slice(0, 10));
    const result = await reqSp.execute("Sp_GetMswipeNextInvoiceNo");
    return res.status(200).json({
      success: true,
      invoiceData: result.recordset?.[0] || null,
    });
  } catch (error) {
    console.error("❌ [MSWIPE INVOICE ERROR]:", error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;
