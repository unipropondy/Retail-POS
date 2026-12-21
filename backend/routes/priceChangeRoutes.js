// ==============================================================================
// Project: Supermarket Retail POS
// Module: Price Change Feature (Exact VB.NET btn_PriceChange_Click & subPriceChange)
// File: backend/routes/priceChangeRoutes.js
// ==============================================================================

const express = require('express');
const router = express.Router();
const { sql, getPool } = require('../config/db');
const jwt = require('jsonwebtoken');
const { getCashierSession } = require('../services/cashRefundAccess');
const { loadCashierLimits } = require('../services/cashierLimits');
const { loadCompanyBillingConfig } = require('../services/paramService');

// ------------------------------------------------------------------------------
// GET /api/price-change/check-permission
// Mirrors fncGetCashierPermission(gsConn, gsCashierGroup, "F11")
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

    // 2. Query tblPOSPermission for F11 or requested functionCode
    const functionCode = (req.query.functionCode || 'F11').trim().toUpperCase();
    const cashierGroup = (user.CashierGroupCode || user.UserGroupCode || '').trim();
    const permReq = pool.request();
    permReq.input('grp', sql.VarChar(50), cashierGroup);
    permReq.input('fcode', sql.VarChar(50), functionCode);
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
    console.error('❌ [PRICE CHANGE PERMISSION ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ------------------------------------------------------------------------------
// POST /api/price-change/verify-admin
// Mirrors frmAdminPassword.ShowDialog()
// ------------------------------------------------------------------------------
router.post('/verify-admin', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'Database unreachable' });

    const { username, password, authorizeCashRefund } = req.body;
    // JAVITH 19-12-2026,SuMu: Keep manager credential verification and scope refund approval to the authenticated cashier and terminal.
    const cashier = authorizeCashRefund === true ? getCashierSession(req) : null;
    if (authorizeCashRefund === true && !cashier) {
      return res.status(401).json({ success: false, message: 'Sign in again before authorizing a cash refund.' });
    }
    if (!username || !password) {
      return res.status(400).json({ success: false, message: 'Username and password required' });
    }

    const reqAuth = pool.request();
    reqAuth.input('user', sql.VarChar(50), String(username).trim());
    reqAuth.input('pwd', sql.VarChar(50), String(password).trim());

    const result = await reqAuth.query(`
      SELECT UserName, UserGroupCode, IsAdmin
      FROM tblMausermaster
      WHERE UPPER(RTRIM(LTRIM(UserName))) = UPPER(@user)
        AND (Password = @pwd OR LTRIM(RTRIM(Password)) = @pwd)
        AND (IsAdmin = 1 OR UPPER(RTRIM(LTRIM(UserGroupCode))) = 'ADMIN')
    `);

    if (result.recordset.length > 0) {
      const refundApproval = cashier && jwt.sign({
        purpose: 'cash-refund', userCode: cashier.userCode, terminalCode: cashier.terminalCode,
      }, req.app.locals.posSessionSecret, { expiresIn: '5m' });
      return res.status(200).json({
        success: true,
        authorized: true,
        adminUser: result.recordset[0].UserName.trim(),
        ...(refundApproval ? { refundApproval } : {}),
      });
    } else {
      return res.status(401).json({
        success: false,
        authorized: false,
        message: 'Invalid Admin credentials or insufficient privileges',
      });
    }
  } catch (err) {
    console.error('❌ [PRICE CHANGE ADMIN VERIFY ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ------------------------------------------------------------------------------
// GET /api/price-change/limits
// JAVITH 19-12-2026,SuMu: Keep the limits response and resolve it for the signed cashier's NEW group.
// ------------------------------------------------------------------------------
router.get('/limits', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'Database unreachable' });

    const limits = await loadCashierLimits(pool, req);
    if (!limits) return res.status(401).json({ success: false, message: 'Sign in to load cashier limits.' });
    // JAVITH 21-12-2026,SuMu: Expose POSPRICECHANGEMODE from ParamMaster alongside cashier limits.
    const billingConfig = await loadCompanyBillingConfig(pool);
    return res.json({ success: true, ...limits, posPriceChangeMode: Number(billingConfig.posPriceChangeMode || 0) });
  } catch (err) {
    console.error('❌ [PRICE CHANGE LIMITS ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;

