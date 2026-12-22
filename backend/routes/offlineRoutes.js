// ==============================================================================
// Module: Offline Sales Upload Routes
// File: backend/routes/offlineRoutes.js
// JAVITH 22-12-2026,SuMu: Implements GET /status, GET /sales, POST /upload matching VB.NET frmUploadOfflineData.vb
// ==============================================================================

const express = require('express');
const router = express.Router();
const {
  getOfflineStatus,
  getOfflineSales,
  uploadOfflineSales,
} = require('../services/offlineService');

// GET /api/offline/status
router.get('/status', async (req, res) => {
  try {
    const status = await getOfflineStatus();
    return res.status(200).json({ success: true, ...status });
  } catch (err) {
    console.error('❌ [OFFLINE STATUS ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// GET /api/offline/sales
router.get('/sales', async (req, res) => {
  try {
    const data = await getOfflineSales();
    return res.status(200).json({ success: true, count: data.sales.length, ...data });
  } catch (err) {
    console.error('❌ [OFFLINE SALES ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// POST /api/offline/upload
router.post('/upload', async (req, res) => {
  try {
    const result = await uploadOfflineSales();
    return res.status(200).json({ success: true, ...result });
  } catch (err) {
    console.error('❌ [OFFLINE UPLOAD ERROR]:', err.message);
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
});

module.exports = router;
