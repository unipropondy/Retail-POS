// ==============================================================================
// Author: JAVITH 05-12-2026,SuMu
// Project: Supermarket Retail POS
// File: backend/routes/paramRoutes.js
// Description: Unipro-locked tblMaParamMaster management routes.
//              Protected by UNIPRO_SETUP_PIN so store cashiers/users cannot
//              access or alter system parameters without Unipro setup access.
// ==============================================================================

const express = require('express');
const router = express.Router();
const { getPool } = require('../config/db');
const {
  loadParamMaster,
  loadCompanyBillingConfig,
  getAllParamMasterRows,
  updateParamMasterValues,
} = require('../services/paramService');

function getSetupPin() {
  return String(process.env.UNIPRO_SETUP_PIN || 'UNIPRO@2026').trim();
}

function isAuthorizedUniproRequest(req) {
  const provided = String(
    req.headers['x-unipro-pin'] || req.body?.setupPin || req.query?.setupPin || ''
  ).trim();
  return Boolean(provided) && provided === getSetupPin();
}

// POST /api/params/verify-access
router.post('/verify-access', (req, res) => {
  const { setupPin = '' } = req.body || {};
  if (!String(setupPin).trim() || String(setupPin).trim() !== getSetupPin()) {
    return res.status(403).json({
      success: false,
      message: 'Invalid Unipro Setup Passcode. Access denied.',
    });
  }
  return res.status(200).json({ success: true });
});

// GET /api/params
router.get('/', async (req, res) => {
  if (!isAuthorizedUniproRequest(req)) {
    return res.status(403).json({
      success: false,
      message: 'Unipro Setup authorization required.',
    });
  }
  try {
    const pool = await getPool();
    if (!pool) {
      return res.status(503).json({ success: false, message: 'Database unreachable.' });
    }
    const rows = await getAllParamMasterRows(pool);
    return res.status(200).json({ success: true, rows });
  } catch (err) {
    console.error('❌ [PARAM MASTER GET ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// PUT /api/params
router.put('/', async (req, res) => {
  if (!isAuthorizedUniproRequest(req)) {
    return res.status(403).json({
      success: false,
      message: 'Unipro Setup authorization required.',
    });
  }
  try {
    const pool = await getPool();
    if (!pool) {
      return res.status(503).json({ success: false, message: 'Database unreachable.' });
    }
    const { updates = [] } = req.body || {};
    if (!Array.isArray(updates) || updates.length === 0) {
      return res.status(400).json({ success: false, message: 'No parameter updates provided.' });
    }
    const { updatedCount } = await updateParamMasterValues(pool, updates);
    const paramMaster = await loadParamMaster(pool);
    const billingConfig = await loadCompanyBillingConfig(pool);
    const rows = await getAllParamMasterRows(pool);

    return res.status(200).json({
      success: true,
      updatedCount,
      rows,
      paramMaster,
      billingConfig,
      message: `Updated ${updatedCount} parameter(s) in tblMaParamMaster.`,
    });
  } catch (err) {
    console.error('❌ [PARAM MASTER UPDATE ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
