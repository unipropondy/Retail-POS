// JAVITH 23-12-2026,SuMu: DB=NEW review against frmPos1.vb btn_CashDrawer_Click, subCashdrawerLog. Keep app-specific integration separate.
// ==============================================================================
// Project: Supermarket Retail POS
// Module: Cash Drawer Feature (Exact VB.NET btn_CashDrawer_Click & subCashdrawerLog)
// File: backend/routes/cashDrawerRoutes.js
// ==============================================================================

const express = require('express');
const router = express.Router();
const { sql, getPool } = require('../config/db');
const { kickCashDrawer } = require('../utils/rawPrinter');

// ------------------------------------------------------------------------------
// GET /api/cash-drawer/check-permission
// Mirrors fncGetCashierPermission(gsConn, gsCashierGroup, "PgUp")
// ------------------------------------------------------------------------------
router.get('/check-permission', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'Database unreachable' });

    const cashierId = (req.query.cashierId || '').trim();
    if (!cashierId) {
      return res.status(400).json({ success: false, message: 'cashierId is required' });
    }

    // 1. Fetch user master
    const userReq = pool.request();
    userReq.input('user', sql.VarChar(50), cashierId);
    const userRes = await userReq.query(`
      SELECT UserName, UserGroupCode, CashierGroupCode, IsAdmin
      FROM tblMausermaster
      WHERE UPPER(RTRIM(LTRIM(UserName))) = UPPER(@user)
    `);

    if (userRes.recordset.length === 0) {
      return res.status(404).json({ success: false, message: 'User not found in tblMausermaster' });
    }

    const user = userRes.recordset[0];
    const isAdmin = Boolean(user.IsAdmin) || (user.UserGroupCode || '').toUpperCase().includes('ADMIN');

    if (isAdmin) {
      return res.status(200).json({
        success: true,
        allowed: true,
        isAdmin: true,
        requiresAdminAuth: false,
      });
    }

    // 2. Query tblPOSPermission for PgUp (Cash Drawer function code)
    const cashierGroup = (user.CashierGroupCode || user.UserGroupCode || '').trim();
    const permReq = pool.request();
    permReq.input('grp', sql.VarChar(50), cashierGroup);
    permReq.input('fcode', sql.VarChar(50), 'PgUp');
    const permRes = await permReq.query(`
      SELECT Status
      FROM tblPOSPermission
      WHERE UPPER(RTRIM(LTRIM(CashierGroupCode))) = UPPER(@grp)
        AND UPPER(RTRIM(LTRIM(FunctionCode))) = UPPER(@fcode)
    `);

    let allowed = false;
    if (permRes.recordset.length > 0) {
      allowed = Boolean(permRes.recordset[0].Status);
    }

    return res.status(200).json({
      success: true,
      allowed,
      cashierGroup,
      requiresAdminAuth: !allowed,
    });
  } catch (err) {
    console.error('❌ [CASH DRAWER PERMISSION ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ------------------------------------------------------------------------------
// POST /api/cash-drawer/kick
// Direct Physical Hardware Spooling: Sends ESC p 0 25 50 to TD80 Printer / Windows Spooler
// ------------------------------------------------------------------------------
router.post('/kick', async (req, res) => {
  try {
    const pool = await getPool();
    const { cashierId, terminalCode, reason, authorizedBy, printerName } = req.body;

    // JAVITH 02-12-2026,SuMu: Kept drawer kick & audit log; removed silent 'UPS' fallback.
    const activeUser = String(cashierId || '').trim();
    if (!activeUser) {
      return res.status(400).json({ success: false, code: 'CASHIER_REQUIRED', message: 'cashierId is required' });
    }
    const activeTerm = (terminalCode || '').trim();

    // JAVITH 21-12-2026,SuMu: Keep existing printer drawer kick and honor tblMaTerminal.CashDrawerInterface = 'P'.
    // Default drawerInterface to '' (not 'P') so blank/unconfigured terminals never kick the drawer.
    let drawerInterface = '';
    if (pool && activeTerm) {
      try {
        const termRes = await pool.request()
          .input('termCode', sql.VarChar(50), activeTerm)
          .query(`
            SELECT TOP 1 RTRIM(LTRIM(ISNULL(CashDrawerInterface, ''))) AS CashDrawerInterface
            FROM dbo.tblMaTerminal
            WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@termCode)
          `);
        if (termRes.recordset?.length > 0 && termRes.recordset[0].CashDrawerInterface) {
          drawerInterface = String(termRes.recordset[0].CashDrawerInterface).trim().toUpperCase();
        }
      } catch (termErr) {
        console.warn('⚠️ [DRAWER INTERFACE NOTICE]:', termErr.message);
      }
    }

    // 1. Trigger physical drawer kick via rawPrinter helper when CashDrawerInterface is 'P'
    let kickResult = { success: true, printer: printerName || '', skipped: false };
    if (drawerInterface === 'P') {
      kickResult = { success: false, printer: printerName || '', skipped: false };
      try {
        kickResult = await kickCashDrawer(activeTerm, printerName);
      } catch (spoolErr) {
        console.warn('⚠️ [PHYSICAL DRAWER SPOOL ERROR]:', spoolErr.message);
      }
    } else {
      kickResult.skipped = true;
    }

    // 2. Attempt subCashdrawerLog execution (safe fallback if stored proc or table doesn't exist)
    if (pool) {
      try {
        const logReq = pool.request();
        logReq.input('user', sql.VarChar(50), activeUser);
        await logReq.query(`
          IF EXISTS (SELECT 1 FROM sys.procedures WHERE name = 'Sp_CashdrawerLog')
          BEGIN
            EXEC Sp_CashdrawerLog @user
          END
        `);
      } catch (logErr) {
        console.warn('⚠️ [CASH DRAWER LOG NOTICE]:', logErr.message);
      }
    }

    // JAVITH 19-12-2026,SuMu: Keep the existing drawer command and audit, and report the actual spooler result to checkout.
    if (!kickResult.success) {
      return res.status(502).json({ success: false, message: 'The drawer command was not accepted by the printer.' });
    }
    return res.status(200).json({
      success: true,
      message: `Cash drawer kick sent successfully to [${kickResult.printer}].`,
      printer: kickResult.printer,
      details: {
        cashierId: activeUser,
        terminalCode: activeTerm,
        authorizedBy: authorizedBy || activeUser,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    console.error('❌ [CASH DRAWER KICK ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
