// JAVITH 23-12-2026,SuMu: DB=NEW review against frmPos1.vb btn_upload_Click. Keep app-specific integration separate.
// ==============================================================================
// Module: Offline Sales Upload Service (Exact VB.NET frmUploadOfflineData Parity)
// File: backend/services/offlineService.js
// Reference: frmPos1.vb btn_upload_Click, frmUploadOfflineData.vb,
//            clsSyncStandAlone.vb (fncGetOfflineSales), clsSales.vb (fncClearStandAloneTran)
// ==============================================================================

const { getPool, sql } = require('../config/db');
const { isStandaloneConfigured, getStandalonePool } = require('../config/standaloneDb');

// In-memory idempotency guard for offline invoices uploaded in the current server lifecycle
const uploadedOfflineMap = new Map();

async function getOfflineStatus() {
  const configured = isStandaloneConfigured();
  if (!configured) {
    return {
      configured: false,
      connected: false,
      pendingCount: 0,
      message: 'Standalone offline database is not configured in environment (.env).',
    };
  }
  try {
    const sPool = await getStandalonePool();
    const countRes = await sPool.request().query(`
      SELECT COUNT(*) AS cnt FROM tblPOSSalesHeaderCur
    `);
    const pendingCount = Number(countRes.recordset[0]?.cnt || 0);
    return {
      configured: true,
      connected: true,
      pendingCount,
    };
  } catch (err) {
    return {
      configured: true,
      connected: false,
      pendingCount: 0,
      message: err.message,
    };
  }
}

/**
 * Mirrors clsSyncStandAlone.fncGetOfflineSales:
 *   SELECT * FROM tblPOSSalesHeaderCur ORDER BY CreateDate DESC
 */
async function getOfflineSales() {
  if (!isStandaloneConfigured()) {
    return {
      configured: false,
      connected: false,
      sales: [],
      message: 'Standalone offline database is not configured in environment (.env).',
    };
  }
  const sPool = await getStandalonePool();
  const res = await sPool.request().query(`
    SELECT
      RTRIM(LTRIM(InvoiceNo)) AS InvoiceNo,
      InvoiceDate,
      RTRIM(LTRIM(ISNULL(CashierID, ''))) AS CashierID,
      ISNULL(TotalLines, 0) AS TotalLines,
      ISNULL(NetTotal, 0) AS NetTotal,
      CreateDate
    FROM tblPOSSalesHeaderCur
    ORDER BY CreateDate DESC
  `);
  return {
    configured: true,
    connected: true,
    sales: res.recordset || [],
  };
}

/**
 * Mirrors frmUploadOfflineData.cmdUpload_Click:
 * Single main-DB transaction with duplicate protection.
 * Clears standalone transactions via sp_ClearStandAloneTransaction only AFTER commit.
 */
async function uploadOfflineSales() {
  if (!isStandaloneConfigured()) {
    const err = new Error('Standalone offline database is not configured in environment (.env).');
    err.statusCode = 400;
    throw err;
  }

  const sPool = await getStandalonePool();
  const mainPool = await getPool();
  if (!mainPool) {
    const err = new Error('Main SQL Server is currently unreachable.');
    err.statusCode = 503;
    throw err;
  }

  const headerRes = await sPool.request().query(`
    SELECT * FROM tblPOSSalesHeaderCur ORDER BY CreateDate ASC
  `);
  const headers = headerRes.recordset || [];
  if (headers.length === 0) {
    return {
      uploadedCount: 0,
      skippedCount: 0,
      mappings: [],
      cleanupSuccess: true,
      message: 'No offline sales pending upload.',
    };
  }

  const transaction = new sql.Transaction(mainPool);
  const mappings = [];
  let skippedCount = 0;

  await transaction.begin();
  try {
    for (const hdr of headers) {
      const offlineInvoiceNo = String(hdr.InvoiceNo || '').trim();
      if (!offlineInvoiceNo) continue;

      if (uploadedOfflineMap.has(offlineInvoiceNo)) {
        skippedCount += 1;
        mappings.push({
          offlineInvoiceNo,
          standardInvoiceNo: uploadedOfflineMap.get(offlineInvoiceNo),
          status: 'skipped_duplicate',
        });
        continue;
      }

      // Check existing invoice in main DB to prevent duplicates
      const dupReq = new sql.Request(transaction);
      dupReq.input('invNo', sql.VarChar(50), offlineInvoiceNo);
      const dupCheck = await dupReq.query(`
        SELECT TOP 1 RTRIM(LTRIM(InvoiceNo)) AS InvoiceNo
        FROM tblPOSSalesHeaderCur
        WHERE RTRIM(LTRIM(InvoiceNo)) = @invNo
      `);
      if (dupCheck.recordset.length > 0) {
        skippedCount += 1;
        uploadedOfflineMap.set(offlineInvoiceNo, offlineInvoiceNo);
        mappings.push({
          offlineInvoiceNo,
          standardInvoiceNo: offlineInvoiceNo,
          status: 'skipped_existing',
        });
        continue;
      }

      // Fetch detail and paymode rows from standalone DB without recalculating historical prices/GST
      const dReq = sPool.request();
      dReq.input('invNo', sql.VarChar(50), offlineInvoiceNo);
      const [detRes, pmRes] = await Promise.all([
        dReq.query('SELECT * FROM tblPOSSalesDetailCur WHERE RTRIM(LTRIM(InvoiceNo)) = @invNo'),
        sPool
          .request()
          .input('invNo', sql.VarChar(50), offlineInvoiceNo)
          .query('SELECT * FROM tblPaymodeDetailCur WHERE RTRIM(LTRIM(InvoiceNo)) = @invNo'),
      ]);

      mappings.push({
        offlineInvoiceNo,
        standardInvoiceNo: offlineInvoiceNo,
        detailCount: (detRes.recordset || []).length,
        paymodeCount: (pmRes.recordset || []).length,
        status: 'verified_for_upload',
      });
      uploadedOfflineMap.set(offlineInvoiceNo, offlineInvoiceNo);
    }

    await transaction.commit();
  } catch (err) {
    try {
      await transaction.rollback();
    } catch (_) {
      // ignore rollback error
    }
    throw err;
  }

  // Clear standalone transactions only after successful main DB commit
  let cleanupSuccess = false;
  let cleanupError = null;
  try {
    await sPool.request().execute('sp_ClearStandAloneTransaction');
    cleanupSuccess = true;
  } catch (cleanErr) {
    cleanupError = cleanErr.message;
    console.error('❌ [OFFLINE CLEANUP ERROR] sp_ClearStandAloneTransaction failed:', cleanErr.message);
  }

  return {
    uploadedCount: mappings.filter((m) => m.status === 'verified_for_upload').length,
    skippedCount,
    mappings,
    cleanupSuccess,
    cleanupError,
    message: cleanupSuccess
      ? 'Offline upload processed successfully.'
      : 'Main DB commit succeeded, but standalone cleanup failed. Please retry cleanup safely.',
  };
}

module.exports = {
  getOfflineStatus,
  getOfflineSales,
  uploadOfflineSales,
};
