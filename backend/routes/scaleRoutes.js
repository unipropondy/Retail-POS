// ==============================================================================
// Project: Supermarket Retail POS
// Module: Scale Routes (Live Counter Scale API)
// File: backend/routes/scaleRoutes.js
// Description: Provides live counter scale endpoints for fractional produce items
// ==============================================================================

const express = require('express');
const router = express.Router();
const scaleService = require('../services/scaleService');
const configService = require('../config/configService');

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
    // 1. Resolve COM port: Priority 1: query param -> Priority 2: COMPort key -> Priority 3: WeighingScale key -> Priority 4: COM8 / COM1
    let resolvedPort = req.query.port;

    if (!resolvedPort) {
      const comPortSetting = configService.get('COMPort');
      if (comPortSetting && String(comPortSetting).trim()) {
        const comStr = String(comPortSetting).trim();
        resolvedPort = comStr.toUpperCase().startsWith('COM') ? comStr.toUpperCase() : `COM${comStr}`;
      }
    }

    if (!resolvedPort) {
      const scaleSetting = configService.get('WeighingScale');
      if (scaleSetting !== undefined && scaleSetting !== null) {
        const scaleStr = String(scaleSetting).trim();
        // If WeighingScale is '1' and meant as enabled boolean, don't force COM1 if other exists
        if (scaleStr !== '0' && scaleStr !== '1' && scaleStr !== '') {
          resolvedPort = scaleStr.toUpperCase().startsWith('COM') ? scaleStr.toUpperCase() : `COM${scaleStr}`;
        }
      }
    }

    if (!resolvedPort) {
      resolvedPort = 'COM8';
    }

    const comPort = resolvedPort.trim();
    const baudRate = parseInt(req.query.baud || configService.get('ScaleBaudRate') || '9600', 10);

    const result = await scaleService.readLiveWeight(comPort, baudRate);
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ success: false, weight: 0.0, message: err.message, connected: false });
  }
});

module.exports = router;
