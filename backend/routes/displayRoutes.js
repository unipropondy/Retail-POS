// ==============================================================================
// Author: JAVITH 04-12-2026,SuMu
// Project: Supermarket Retail POS
// File: backend/routes/displayRoutes.js
// Description: Customer Display & Dual Display API Routes.
//              - GET  /api/display/:terminalCode  -> Fetch live display state
//              - POST /api/display/sync           -> Push cart/payment/QR state
//              - POST /api/display/clear          -> Reset display to IDLE
//              - POST /api/display/pole-test      -> Test RS-232 VFD pole display
// ==============================================================================

const express = require('express');
const fs = require('fs');
const path = require('path');
const router = express.Router();
const { getPool } = require('../config/db');
const configService = require('../config/configService');
const displayService = require('../services/displayService');

// JAVITH 04-12-2026,SuMu: Resolve ImagePath folder for Idle promo slideshow (DisplayNew.vb Timer2_Tick parity)
function resolvePromoImageDir() {
  const rawPath = String(configService.config?.ImagePath || './images').trim();
  const baseDir = path.isAbsolute(rawPath)
    ? rawPath
    : path.resolve(__dirname, '..', rawPath);
  const displaySubDir = path.join(baseDir, 'Display');
  if (fs.existsSync(displaySubDir) && fs.statSync(displaySubDir).isDirectory()) {
    return displaySubDir;
  }
  return baseDir;
}

// GET /api/display/promo-images/list
router.get('/promo-images/list', (req, res) => {
  try {
    const dir = resolvePromoImageDir();
    const intervalSeconds = Math.max(2, configService.getNumber('TimerInterval', 5));
    if (!fs.existsSync(dir)) {
      return res.status(200).json({ success: true, intervalSeconds, images: [], directory: dir });
    }
    const allowed = /\.(png|jpe?g|gif|webp|bmp)$/i;
    const files = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && allowed.test(e.name))
      .map((e) => `/api/display/promo-images/file/${encodeURIComponent(e.name)}`);
    return res.status(200).json({ success: true, intervalSeconds, images: files, directory: dir });
  } catch (err) {
    return res.status(200).json({ success: true, intervalSeconds: 5, images: [] });
  }
});

// GET /api/display/promo-images/file/:filename
router.get('/promo-images/file/:filename', (req, res) => {
  try {
    const safeName = path.basename(String(req.params.filename || ''));
    if (!safeName) return res.status(400).end();
    const filePath = path.join(resolvePromoImageDir(), safeName);
    if (!fs.existsSync(filePath)) return res.status(404).end();
    return res.sendFile(filePath);
  } catch {
    return res.status(404).end();
  }
});

// GET /api/display/:terminalCode
router.get('/:terminalCode', async (req, res) => {
  try {
    const terminalCode = String(req.params.terminalCode || '').trim();
    if (!terminalCode) {
      return res.status(400).json({ success: false, message: 'terminalCode is required.' });
    }
    const pool = await getPool();
    const state = await displayService.getDisplayState(pool, terminalCode);
    return res.status(200).json({ success: true, display: state });
  } catch (err) {
    console.error('❌ [DISPLAY GET ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// POST /api/display/sync
router.post('/sync', async (req, res) => {
  try {
    const body = req.body || {};
    if (!body.terminalCode || !String(body.terminalCode).trim()) {
      return res.status(400).json({ success: false, message: 'terminalCode is required.' });
    }
    const pool = await getPool();
    const state = await displayService.syncDisplayState(pool, body);
    return res.status(200).json({ success: true, display: state });
  } catch (err) {
    console.error('❌ [DISPLAY SYNC ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// POST /api/display/clear
router.post('/clear', async (req, res) => {
  try {
    const { terminalCode, poleConfig } = req.body || {};
    if (!terminalCode || !String(terminalCode).trim()) {
      return res.status(400).json({ success: false, message: 'terminalCode is required.' });
    }
    const pool = await getPool();
    const state = await displayService.clearDisplayState(pool, terminalCode, poleConfig || null);
    return res.status(200).json({ success: true, display: state });
  } catch (err) {
    console.error('❌ [DISPLAY CLEAR ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// POST /api/display/pole-test
router.post('/pole-test', async (req, res) => {
  try {
    const { comPort, customerDisplayType, line1 = 'RETAIL POS', line2 = 'CUSTOMER DISPLAY OK' } = req.body || {};
    if (!comPort) {
      return res.status(400).json({ success: false, message: 'comPort is required.' });
    }
    const buf = displayService.buildPoleBuffer(line1, line2, customerDisplayType);
    const result = await displayService.writeToPolePort(comPort, buf);
    return res.status(200).json({ success: result.sent, ...result });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
