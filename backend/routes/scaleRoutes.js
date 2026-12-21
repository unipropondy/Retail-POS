// ==============================================================================
// Project: Supermarket Retail POS
// Module: Scale Routes (Live Counter Scale API)
// File: backend/routes/scaleRoutes.js
// Description: Provides live counter scale endpoints for fractional produce items
// ==============================================================================

const express = require('express');
const router = express.Router();
const scaleService = require('../services/scaleService');
const { getPool } = require('../config/db');
const { loadCompanyBillingConfig } = require('../services/paramService');

// GET /api/scale/ports
// Lists all available hardware COM ports on this machine
router.get('/ports', async (req, res) => {
  try {
    const ports = await scaleService.listPorts();
    return res.json({ success: true, ports });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// GET /api/scale/read?port=COM1&baud=9600
// Reads live weight from the physical scale connected to the counter
router.get('/read', async (req, res) => {
  try {
    // JAVITH 21-12-2026,SuMu: Enforce ALLOWWEIGHINSCALE from tblMaParamMaster server-side before polling COM port.
    const pool = await getPool();
    if (pool) {
      const billingConfig = await loadCompanyBillingConfig(pool);
      if (billingConfig.allowWeighInScale === false) {
        return res.status(400).json({
          success: false,
          weight: 0.0,
          connected: false,
          message: 'Weighing scale disabled in ParamMaster (ALLOWWEIGHINSCALE = 0).',
        });
      }
    }
    // JAVITH 19-12-2026,SuMu: Keep query overrides and share serial settings with SKU entry.
    const result = await scaleService.readConfiguredWeight(req.query);
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ success: false, weight: 0.0, message: err.message, connected: false });
  }
});

module.exports = router;
