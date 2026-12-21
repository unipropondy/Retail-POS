// ==============================================================================
// Author: JAVITH 04-12-2026,SuMu
// Project: Supermarket Retail POS
// File: backend/services/displayService.js
// Description: Dual Display (DisplayNew.vb) & Serial Pole VFD Customer Display
//              (modMain.vb / clsCustomerDisplay.vb) service.
//              - Maintains live per-terminal Customer Display state (IDLE, CART,
//                PAYMENT, PAYNOW_QR, COMPLETED) with SQL fallback hydration from
//                tblTempSales / tblTempSalesSummary / tblMaCompany.
//              - Keeps tblDisplaySales / tblDisplayPay clean on clear/reset.
//              - Non-blocking RS-232 / USB Virtual COM Pole Display output
//                matching RetailPOS_SG protocols ('P', 'T', 'R', default ESC/POS).
// ==============================================================================

const { sql } = require('../config/db');
const { terminalFlag } = require('./terminalFlags');

let SerialPortClass = null;
try {
  SerialPortClass = require('serialport').SerialPort;
} catch (e) {
  // Optional hardware module; software dual display works without serialport
}

const displayStates = new Map();
const openPorts = new Map();
const cameraWrites = new Map();
const cameraSettings = new Map();

// JAVITH 19-12-2026,SuMu: Keep pole display and billing independent of camera I/O.
// modMain.subCameraDisplayMsg uses plain CRLF text over 9600 8N1.
async function updateCamera(pool, state, previous) {
  let lines;
  const item = state.items.findLast((entry) => !previous?.items.some(old =>
    old.id === entry.id && old.qty === entry.qty && old.price === entry.price && old.amount === entry.amount));
  if (state.status === 'COMPLETED' && previous?.status !== state.status) {
    lines = [`Tender => ${state.payment.tenderAmount.toFixed(2)}`, `Change => ${state.payment.balanceAmount.toFixed(2)}`];
  } else if (state.status === 'PAYMENT' && previous?.status !== state.status) {
    lines = [`TOTAL : ${state.summary.netTotal.toFixed(2)}`];
  } else if (item && state.status === 'CART') {
    lines = [item.description.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 20),
      `${item.qty}x$${item.price.toFixed(2)} T $${state.summary.netTotal.toFixed(2)}`];
  } else {
    return;
  }
  const term = state.terminalCode;
  const write = (cameraWrites.get(term) || Promise.resolve()).catch(() => {}).then(async () => {
    let settings = cameraSettings.get(term);
    if (!settings || settings.expires < Date.now()) {
      const { recordset } = await pool.request().input('term', sql.VarChar(50), term).query(
        'SELECT TOP 1 CameraAttached, CameraPortNo FROM dbo.tblMaTerminal WHERE TerminalCode = @term'
      );
      const row = recordset[0];
      settings = { port: terminalFlag(row?.CameraAttached) ? normalizeComPort(row.CameraPortNo) : '',
        expires: Date.now() + 30_000 };
      cameraSettings.set(term, settings);
    }
    if (!settings.port) return;
    const result = await writeToPolePort(settings.port, Buffer.from(lines.join('\r\n') + '\r\n', 'ascii'));
    if (!result.sent) console.warn('[CAMERA SERIAL]', term, result.reason);
  });
  cameraWrites.set(term, write);
  try {
    await write;
  } finally {
    if (cameraWrites.get(term) === write) cameraWrites.delete(term);
  }
}

function normalizeTerminal(terminalCode) {
  return String(terminalCode || '').trim().toUpperCase();
}

function createEmptyDisplayState(terminalCode, companyInfo = {}) {
  return {
    terminalCode: normalizeTerminal(terminalCode),
    companyName: String(companyInfo.companyName || '').trim(),
    // JAVITH 04-12-2026,SuMu: Load DisplayMessage1 / DisplayMessage2 from tblMaCompany
    // matching frmSignOn.vb L305-306 (gsDisplayMsg1 / gsDisplayMsg2).
    displayMessage1: String(companyInfo.displayMessage1 || '').trim(),
    displayMessage2: String(companyInfo.displayMessage2 || '').trim(),
    status: 'IDLE',
    items: [],
    summary: {
      subTotal: 0,
      discount: 0,
      tax: 0,
      roundOff: 0,
      netTotal: 0,
      totalQty: 0,
    },
    payment: {
      payMode: '',
      tenderAmount: 0,
      balanceAmount: 0,
      qrCodeData: '',
    },
    member: null,
    updatedAt: new Date().toISOString(),
  };
}

async function resolveCompanyInfo(pool) {
  if (!pool) return { companyName: '', displayMessage1: '', displayMessage2: '' };
  try {
    // JAVITH 21-12-2026,SuMu: Keep DisplayMessage1/2 lookup; add WHERE CompanyCode = '1' matching clsCompany.vb:8.
    const res = await pool.request().query(`
      SELECT TOP 1
        RTRIM(LTRIM(ISNULL(CompanyName, ''))) AS CompanyName,
        RTRIM(LTRIM(ISNULL(DisplayMessage1, ''))) AS DisplayMessage1,
        RTRIM(LTRIM(ISNULL(DisplayMessage2, ''))) AS DisplayMessage2
      FROM tblMaCompany
      WHERE CompanyCode = '1'
    `);
    if (res.recordset && res.recordset.length > 0) {
      const row = res.recordset[0];
      return {
        companyName: String(row.CompanyName || '').trim(),
        displayMessage1: String(row.DisplayMessage1 || '').trim(),
        displayMessage2: String(row.DisplayMessage2 || '').trim(),
      };
    }
  } catch (err) {
    // Non-fatal
  }
  return { companyName: '', displayMessage1: '', displayMessage2: '' };
}

function pad20(str) {
  return String(str || '').trim().slice(0, 20).padEnd(20, ' ');
}

function normalizeComPort(portInput) {
  const raw = String(portInput || '').trim().toUpperCase();
  if (!raw) return '';
  if (/^COM\d+$/.test(raw)) return raw;
  if (/^\d+$/.test(raw)) return `COM${raw}`;
  return raw;
}

/**
 * Builds 2-line pole display byte sequence matching RetailPOS_SG modMain.vb:
 * SubClearCustomerDisplayLine, SubSetCustomerDisplayPosition, subCustomerDisplayMsg.
 */
function buildPoleBuffer(line1, line2, dispType = '') {
  const t = String(dispType || '').trim().toUpperCase();
  const l1 = pad20(line1);
  const l2 = pad20(line2);

  if (t === 'P') {
    const EOT = '\x04';
    const SOH = '\x01';
    const ETB = '\x17';
    const clearAll = `${EOT}${SOH}C1X${ETB}`;
    const pos1 = `${EOT}${SOH}P1${ETB}`;
    const pos2 = `${EOT}${SOH}PE${ETB}`;
    return Buffer.from(`${clearAll}${pos1}${l1}${pos2}${l2}`, 'ascii');
  }

  if (t === 'T') {
    const clear = `!#1 \r`;
    const msg1 = `!#1${l1}\r`;
    const msg2 = `!#2${l2}\r`;
    return Buffer.from(`${clear}${msg1}${msg2}`, 'ascii');
  }

  if (t === 'R') {
    const clear = '\x0c';
    const msg1 = `\x1bQA${l1}\r`;
    const msg2 = `\x1bQB${l2}\r`;
    return Buffer.from(`${clear}${msg1}${msg2}`, 'ascii');
  }

  // Default ESC/POS 2x20 VFD pole display
  return Buffer.from(`\x0c${l1}${l2}`, 'ascii');
}

async function writeToPolePort(comPort, buffer) {
  if (!SerialPortClass || !comPort) {
    return { sent: false, reason: !SerialPortClass ? 'serialport_unavailable' : 'no_port' };
  }

  const normalized = normalizeComPort(comPort);
  if (!normalized) return { sent: false, reason: 'invalid_port' };

  return new Promise((resolve) => {
    try {
      let port = openPorts.get(normalized);
      const writeBuf = (targetPort) => {
        targetPort.write(buffer, (writeErr) => {
          if (writeErr) {
            resolve({ sent: false, reason: writeErr.message });
          } else {
            resolve({ sent: true, port: normalized });
          }
        });
      };

      if (port && port.isOpen) {
        writeBuf(port);
        return;
      }

      port = new SerialPortClass({
        path: normalized,
        baudRate: 9600,
        dataBits: 8,
        stopBits: 1,
        parity: 'none',
        autoOpen: false,
      });

      port.on('error', () => {
        openPorts.delete(normalized);
      });

      port.open((openErr) => {
        if (openErr) {
          resolve({ sent: false, reason: openErr.message });
          return;
        }
        openPorts.set(normalized, port);
        writeBuf(port);
      });
    } catch (err) {
      resolve({ sent: false, reason: err.message });
    }
  });
}

async function updatePoleFromState(state, poleConfig = {}) {
  if (!poleConfig || !poleConfig.custDisplayRequired || !poleConfig.cusDisplayPortNo) {
    return { sent: false, reason: 'pole_disabled' };
  }

  let line1 = state.displayMessage1 || state.companyName || 'RETAIL POS';
  let line2 = state.displayMessage2 || 'WELCOME';

  if (state.status === 'COMPLETED' && state.payment) {
    line1 = `Tender => ${Number(state.payment.tenderAmount || 0).toFixed(2)}`;
    line2 = `Change => ${Number(state.payment.balanceAmount || 0).toFixed(2)}`;
  } else if (state.status === 'PAYMENT' || state.status === 'PAYNOW_QR') {
    line1 = 'TOTAL :';
    line2 = `$${Number(state.summary?.netTotal || 0).toFixed(2)}`;
  } else if (state.items && state.items.length > 0) {
    const latest = state.items[state.items.length - 1];
    line1 = latest.description || latest.code || 'ITEM';
    const qtyStr = Number(latest.qty || 0) % 1 === 0
      ? String(Number(latest.qty || 0))
      : Number(latest.qty || 0).toFixed(2);
    const priceStr = Number(latest.price || 0).toFixed(2);
    const totalStr = Number(state.summary?.netTotal || 0).toFixed(2);
    line2 = `${qtyStr}x$${priceStr} T $${totalStr}`;
  }

  const buf = buildPoleBuffer(line1, line2, poleConfig.customerDisplayType);
  return writeToPolePort(poleConfig.cusDisplayPortNo, buf);
}

/**
 * Syncs live state from POS billing screen into memory (and optionally pole display).
 */
async function syncDisplayState(pool, payload = {}) {
  const term = normalizeTerminal(payload.terminalCode);
  if (!term) {
    throw new Error('terminalCode is required for customer display sync.');
  }

  const existing = displayStates.get(term);
  let companyName = String(payload.companyName || existing?.companyName || '').trim();
  let displayMessage1 = String(payload.displayMessage1 || existing?.displayMessage1 || '').trim();
  let displayMessage2 = String(payload.displayMessage2 || existing?.displayMessage2 || '').trim();
  if ((!companyName || (!displayMessage1 && !displayMessage2)) && pool) {
    const compInfo = await resolveCompanyInfo(pool);
    if (!companyName) companyName = compInfo.companyName;
    if (!displayMessage1) displayMessage1 = compInfo.displayMessage1;
    if (!displayMessage2) displayMessage2 = compInfo.displayMessage2;
  }

  const items = Array.isArray(payload.items) ? payload.items : [];
  const rawSummary = payload.summary || {};
  const totalQty = items.reduce((acc, it) => acc + (Number(it.qty) || 0), 0);

  const summary = {
    subTotal: Number(rawSummary.subTotal || 0),
    discount: Number(rawSummary.discount || 0),
    tax: Number(rawSummary.tax || 0),
    roundOff: Number(rawSummary.roundOff || 0),
    netTotal: Number(rawSummary.netTotal || 0),
    totalQty: rawSummary.totalQty !== undefined ? Number(rawSummary.totalQty) : totalQty,
  };

  const status = payload.status
    ? String(payload.status).trim().toUpperCase()
    : items.length > 0
      ? 'CART'
      : 'IDLE';

  const nextState = {
    terminalCode: term,
    companyName,
    displayMessage1,
    displayMessage2,
    status,
    items: items.map((it) => ({
      id: it.id || it.TempID || `${it.code || ''}`,
      code: String(it.code || it.InventoryCode || '').trim(),
      description: String(it.description || it.Description || '').trim(),
      qty: Number(it.qty || it.Qty || 0),
      price: Number(it.price || it.Price || 0),
      amount: Number(it.amount || it.Amount || 0),
      discount: Number(it.disc || it.discount || it.Discount || 0),
      promoName: String(it.promoName || it.PromoName || '').trim(),
    })),
    summary,
    payment: {
      payMode: String(payload.payment?.payMode || '').trim(),
      tenderAmount: Number(payload.payment?.tenderAmount || 0),
      balanceAmount: Number(payload.payment?.balanceAmount || 0),
      qrCodeData: String(payload.payment?.qrCodeData || '').trim(),
    },
    member: payload.member
      ? {
          memberCode: String(payload.member.memberCode || '').trim(),
          memberName: String(payload.member.memberName || '').trim(),
          memberPoints: Number(payload.member.memberPoints || 0),
        }
      : null,
    updatedAt: new Date().toISOString(),
  };

  displayStates.set(term, nextState);
  if (pool && SerialPortClass) {
    void updateCamera(pool, nextState, existing).catch(err => console.warn('[CAMERA SERIAL]', term, err.message));
  }

  if (payload.poleConfig) {
    // Non-blocking serial pole update
    updatePoleFromState(nextState, payload.poleConfig).catch(() => {});
  }

  return nextState;
}

/**
 * Fetches current display state; hydrates from SQL Server (tblTempSales + tblTempSalesSummary + tblMaCompany)
 * if no in-memory state exists yet for this terminal.
 */
async function getDisplayState(pool, terminalCode) {
  const term = normalizeTerminal(terminalCode);
  if (!term) {
    return createEmptyDisplayState('', '');
  }

  if (displayStates.has(term)) {
    return displayStates.get(term);
  }

  const companyInfo = await resolveCompanyInfo(pool);
  const state = createEmptyDisplayState(term, companyInfo);

  if (pool) {
    try {
      const itemsRes = await pool
        .request()
        .input('term', sql.VarChar(20), term)
        .query(`
          SELECT
            TempID,
            RTRIM(LTRIM(InventoryCode)) AS InventoryCode,
            RTRIM(LTRIM(ISNULL(Description, ''))) AS Description,
            ISNULL(Qty, 0) AS Qty,
            ISNULL(Price, 0) AS Price,
            ISNULL(Amount, 0) AS Amount,
            ISNULL(Discount, 0) AS Discount,
            RTRIM(LTRIM(ISNULL(PromoName, ''))) AS PromoName
          FROM tblTempSales
          WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = @term
          ORDER BY TempID ASC
        `);

      const summaryRes = await pool
        .request()
        .input('term', sql.VarChar(20), term)
        .query(`
          SELECT TOP 1
            ISNULL(SubTotal, 0) AS SubTotal,
            ISNULL(NetDiscount, 0) AS NetDiscount,
            ISNULL(NetTax, 0) AS NetTax,
            ISNULL(RoundOff, 0) AS RoundOff,
            ISNULL(NetTotal, 0) AS NetTotal
          FROM tblTempSalesSummary
          WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = @term
        `);

      const rows = itemsRes.recordset || [];
      if (rows.length > 0) {
        state.status = 'CART';
        state.items = rows.map((r) => ({
          id: String(r.TempID),
          code: r.InventoryCode,
          description: r.Description,
          qty: Number(r.Qty || 0),
          price: Number(r.Price || 0),
          amount: Number(r.Amount || 0),
          discount: Number(r.Discount || 0),
          promoName: r.PromoName || '',
        }));
        const sumRow = summaryRes.recordset && summaryRes.recordset[0];
        if (sumRow) {
          state.summary = {
            subTotal: Number(sumRow.SubTotal || 0),
            discount: Number(sumRow.NetDiscount || 0),
            tax: Number(sumRow.NetTax || 0),
            roundOff: Number(sumRow.RoundOff || 0),
            netTotal: Number(sumRow.NetTotal || 0),
            totalQty: state.items.reduce((acc, it) => acc + it.qty, 0),
          };
        }
      }
    } catch (err) {
      console.warn('⚠️ [DISPLAY HYDRATE]', err.message);
    }
  }

  displayStates.set(term, state);
  return state;
}

/**
 * Clears customer display back to IDLE and cleans tblDisplaySales / tblDisplayPay.
 */
async function clearDisplayState(pool, terminalCode, poleConfig = null) {
  const term = normalizeTerminal(terminalCode);
  if (!term) return createEmptyDisplayState('', '');

  const existing = displayStates.get(term);
  const companyInfo =
    existing?.companyName
      ? {
          companyName: existing.companyName,
          displayMessage1: existing.displayMessage1 || '',
          displayMessage2: existing.displayMessage2 || '',
        }
      : await resolveCompanyInfo(pool);
  const cleared = createEmptyDisplayState(term, companyInfo);
  displayStates.set(term, cleared);

  if (pool) {
    try {
      await pool
        .request()
        .input('term', sql.VarChar(20), term)
        .query(`
          IF OBJECT_ID('tblDisplaySales', 'U') IS NOT NULL
            DELETE FROM tblDisplaySales WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = @term;
          IF OBJECT_ID('tblDisplayPay', 'U') IS NOT NULL
            DELETE FROM tblDisplayPay WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = @term;
        `);
    } catch (err) {
      console.warn('⚠️ [DISPLAY CLEAR SQL]', err.message);
    }
  }

  if (poleConfig) {
    updatePoleFromState(cleared, poleConfig).catch(() => {});
  }

  return cleared;
}

module.exports = {
  syncDisplayState,
  getDisplayState,
  clearDisplayState,
  updatePoleFromState,
  buildPoleBuffer,
  writeToPolePort,
};
