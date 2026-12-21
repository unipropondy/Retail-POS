// ==============================================================================
// Author: JAVITH, BAVANI 11-11-2026
// Project: Supermarket Retail POS
// File: backend/services/paramService.js
// Description: Loads NEW database tblMaParamMaster and Cash Customer Member Code
//              directly during the Cashier Login sequence, matching clsCompany.vb:
//              - SubGetTerminal()
//              - objComp.fncLoadParamMaster()
//              - gsCashCustomerCode = fncGetCashMemberCode()
// ==============================================================================

/**
 * Loads all parameter records from the NEW database tblMaParamMaster table
 * and maps every ParamCode to an application setting dictionary with
 * typed conversion (boolean / numeric / string).
 *
 * @param {object} pool - Active MSSQL connection pool
 * @returns {Promise<object>} Map of ParamCode -> parsed value and raw dictionary
 */
async function loadParamMaster(pool) {
  if (!pool) {
    console.warn("⚠️ [PARAM MASTER] Pool is not connected. Returning empty params.");
    return {
      raw: {},
      params: {},
      loaded: false,
      count: 0,
    };
  }

  try {
    const query = `
      SELECT 
        RTRIM(LTRIM(ISNULL(ParamGroup, ''))) AS ParamGroup,
        RTRIM(LTRIM(ParamCode)) AS ParamCode,
        RTRIM(LTRIM(ISNULL(Description, ''))) AS Description,
        RTRIM(LTRIM(ISNULL(Value, ''))) AS Value
      FROM tblMaParamMaster
    `;

    const result = await pool.request().query(query);
    const records = result.recordset || [];

    const raw = {};
    const params = {};

    for (const record of records) {
      const code = record.ParamCode;
      if (!code) continue;

      const rawVal = record.Value;
      raw[code] = rawVal;

      // Type-aware conversion logic preserving original VB.NET behaviour
      const upper = rawVal.toUpperCase();
      let parsedVal;

      if (upper === "1" || upper === "TRUE" || upper === "Y" || upper === "YES") {
        parsedVal = true;
      } else if (upper === "0" || upper === "FALSE" || upper === "N" || upper === "NO") {
        parsedVal = false;
      } else if (/^-?\d+$/.test(rawVal)) {
        // Integer number
        parsedVal = parseInt(rawVal, 10);
      } else if (/^-?\d+\.\d+$/.test(rawVal)) {
        // Decimal number
        parsedVal = parseFloat(rawVal);
      } else {
        // Text / String value
        parsedVal = rawVal;
      }

      params[code] = parsedVal;
    }

    console.log(`✅ [PARAM MASTER] Successfully loaded ${records.length} parameters from tblMaParamMaster.`);

    return {
      raw,
      params,
      loaded: true,
      count: records.length,
    };
  } catch (err) {
    console.error("❌ [PARAM MASTER ERROR] Failed to load tblMaParamMaster:", err.message);
    return {
      raw: {},
      params: {},
      loaded: false,
      count: 0,
      error: err.message,
    };
  }
}

/**
 * Retrieves the Cash Customer member code matching VB.NET fncGetCashMemberCode():
 * SELECT MemberCode FROM tblMember WHERE UPPER(NRICNo) = 'CASH' OR UPPER(MemberCode) = 'CASH'
 *
 * @param {object} pool - Active MSSQL connection pool
 * @returns {Promise<string>} Cash Customer Code (e.g. 'CASH')
 */
async function fncGetCashMemberCode(pool) {
  if (!pool) return "CASH";

  try {
    const result = await pool.request().query(`
      SELECT TOP 1 
        RTRIM(LTRIM(MemberCode)) AS MemberCode,
        RTRIM(LTRIM(MemberName)) AS MemberName
      FROM tblMember
      WHERE UPPER(RTRIM(LTRIM(NRICNo))) = 'CASH' 
         OR UPPER(RTRIM(LTRIM(MemberCode))) = 'CASH'
    `);

    if (result.recordset && result.recordset.length > 0) {
      return result.recordset[0].MemberCode || "CASH";
    }

    console.warn("⚠️ [CASH MEMBER] CASH customer not found in tblMember. Defaulting to 'CASH'.");
    return "CASH";
  } catch (err) {
    console.warn("⚠️ [CASH MEMBER ERROR] Could not query tblMember for CASH:", err.message);
    return "CASH";
  }
}

// JAVITH 02-12-2026,SuMu: Kept explicit session LocationCode preference when supplied; added shared
// dynamic terminal/company LocationCode resolver (tblMaTerminal -> tblMaCompany) for multi-shop safety.
async function resolveDynamicLocation(poolOrTx, requestedLocationCode = '', terminalCode = '') {
  const explicitLoc = String(requestedLocationCode || '').trim();
  if (explicitLoc) return explicitLoc;
  if (!poolOrTx) return '';

  try {
    const cleanTerm = String(terminalCode || '').trim();
    const locReq = poolOrTx.request();
    locReq.input('term', sql.VarChar(20), cleanTerm);
    const locRes = await locReq.query(`
      SELECT TOP 1
        NULLIF(RTRIM(LTRIM(term.LocationCode)), '') AS TerminalLocationCode,
        NULLIF(RTRIM(LTRIM(comp.LocationCode)), '') AS CompanyLocationCode
      FROM tblMaCompany comp
      LEFT JOIN tblMaTerminal term ON UPPER(RTRIM(LTRIM(term.TerminalCode))) = UPPER(@term)
    `);
    const row = locRes.recordset?.[0];
    return String(row?.TerminalLocationCode || row?.CompanyLocationCode || '').trim();
  } catch (err) {
    console.warn('⚠️ [DYNAMIC LOCATION RESOLVE WARN]:', err.message);
    return '';
  }
}

// JAVITH 21-12-2026,SuMu: Kept existing tblMaCompany + tblMaParamMaster loading and requireCompany validation;
// added a per-pool WeakMap in-memory cache (60s TTL) so repeated /api/cart/temp-sales/add taps avoid
// re-querying company and param tables on every scan without sharing state across pool objects.
const BILLING_CONFIG_CACHE_TTL_MS = 60 * 1000;
const billingConfigCache = new WeakMap();

function invalidateBillingConfigCache(pool) {
  if (pool !== null && (typeof pool === 'object' || typeof pool === 'function')) {
    billingConfigCache.delete(pool);
  }
}

async function loadCompanyBillingConfig(pool, { requireCompany = false } = {}) {
  if (!pool) {
    return {
      gstType: 'Z',
      salesTaxType: 'I',
      taxPerc: 0,
      companyName: '',
      companyShortCode: '',
      maxDiscountAllowed: 100,
      maxPriceChangeAllowed: 100,
      locationCode: '',
      allowShortDesc: false,
      allowItemWiseTax: true,
      allowNegativeStock: true,
      negativeStockValidationInAdd: true,
      allowMemberPrice: false,
      allowMemberDiscount: false,
      posPriceChangeMode: 0,
      salesDecimalRoundOff: 2,
      posNetTotRndOff: false,
      tenCents: false,
      roundOffAbsorb: false,
      roundDown: false,
      allowClearDeletePrint: false,
      cashierExitReport: false,
      salesmanReqInPos: false,
      allowMultipleDiscount: true,
      refundMode: true,
      haveMemberModule: true,
      bonusPointEnabled: false,
      runningNoYear: false,
      allowPaymodeCom: false,
      batchStock: false,
      serialNoRequired: false,
    };
  }

  const canCache = pool !== null && (typeof pool === 'object' || typeof pool === 'function');
  if (canCache) {
    const cached = billingConfigCache.get(pool);
    if (cached && cached.expiresAt > Date.now()) {
      return { ...cached.value };
    }
  }

  try {
    // JAVITH 19-12-2026,SuMu: Keep the NEW company row selected by frmSignOn.vb and the existing sales header procedures.
    const [compRes, paramMaster] = await Promise.all([
      pool.request().query(`
        SELECT TOP 1
          RTRIM(LTRIM(ISNULL(TaxType, 'Z'))) AS TaxType,
          RTRIM(LTRIM(ISNULL(SalesTaxType, 'I'))) AS SalesTaxType,
          ISNULL(TaxPerc, 0) AS TaxPerc,
          RTRIM(LTRIM(ISNULL(CompanyName, ''))) AS CompanyName,
          RTRIM(LTRIM(ISNULL(CompanyShortCode, ''))) AS CompanyShortCode,
          ISNULL(MaxDiscountAllowed, 100) AS MaxDiscountAllowed,
          ISNULL(MaxPriceChangeAllowed, 100) AS MaxPriceChangeAllowed,
          RTRIM(LTRIM(ISNULL(LocationCode, ''))) AS LocationCode
        FROM tblMaCompany
        WHERE CompanyCode = '1'
      `),
      loadParamMaster(pool),
    ]);

    // JAVITH 19-12-2026,SuMu: Keep display defaults but prevent invoice posting with fallback tax settings.
    if (requireCompany && !compRes.recordset?.length) throw new Error('Company billing settings are unavailable.');
    const comp = compRes.recordset?.[0] || {};
    const p = paramMaster.params || {};
    const rawMap = paramMaster.raw || {};
    const getFlag = (keys, fallback = false) => {
      for (const k of keys) {
        const matchKey = Object.keys(p).find((pk) => pk.toUpperCase() === k.toUpperCase());
        if (matchKey !== undefined) return Boolean(p[matchKey]);
      }
      return fallback;
    };
    const getNum = (keys, fallback = 0) => {
      for (const k of keys) {
        const matchKey = Object.keys(p).find((pk) => pk.toUpperCase() === k.toUpperCase());
        if (matchKey !== undefined && !isNaN(Number(p[matchKey]))) return Number(p[matchKey]);
      }
      return fallback;
    };
    // JAVITH 21-12-2026,SuMu: Added case-insensitive raw string lookup so DB=NEW string checks
    // (such as SALESDECIMALROUNDOFF === '1') are not affected by boolean parsing in paramMaster.params.
    const getRaw = (keys) => {
      for (const k of keys) {
        const matchKey = Object.keys(rawMap).find((rk) => rk.toUpperCase() === k.toUpperCase());
        if (matchKey !== undefined) return String(rawMap[matchKey] ?? '').trim();
      }
      return undefined;
    };

    const gstTypeRaw = String(comp.TaxType || 'Z').trim().toUpperCase();
    if (requireCompany && !['I', 'E', 'Z'].includes(gstTypeRaw)) throw new Error('Invalid company tax type.');
    const gstType = ['I', 'E', 'Z'].includes(gstTypeRaw) ? gstTypeRaw : 'Z';

    const config = {
      gstType,
      salesTaxType: String(comp.SalesTaxType || 'I').trim().toUpperCase(),
      taxPerc: Number(comp.TaxPerc || 0),
      // JAVITH 21-12-2026,SuMu: Reuse existing 60s cached tblMaCompany query to expose CompanyName for Electron/browser titlebar.
      companyName: String(comp.CompanyName || '').trim(),
      companyShortCode: String(comp.CompanyShortCode || '').trim(),
      maxDiscountAllowed: Number(comp.MaxDiscountAllowed ?? 100),
      maxPriceChangeAllowed: Number(comp.MaxPriceChangeAllowed ?? 100),
      locationCode: String(comp.LocationCode || '').trim(),
      // JAVITH 21-12-2026,SuMu: Kept ALLOWSHORTDESC fallback while checking DB=NEW ALLOWSHORTDESCRIPTION first.
      allowShortDesc: getFlag(['ALLOWSHORTDESCRIPTION', 'ALLOWSHORTDESC'], false),
      allowItemWiseTax: getFlag(['ALLOWITEMWISETAX'], true),
      allowNegativeStock: getFlag(['ALLOWNEGATIVESTOCK'], true),
      negativeStockValidationInAdd: getFlag(['NEGATIVESTOCKVALIDATIONINADD'], true),
      allowMemberPrice: getFlag(['ALLOW MEMBER PRICE', 'ALLOWMEMBERPRICE'], false),
      allowMemberDiscount: getFlag(['ALLOWMEMBERDISCOUNT', 'MEMBER DISCOUNT ALLO'], false),
      posPriceChangeMode: getNum(['POSPRICECHANGEMODE'], 0),
      salesDecimalRoundOff: getNum(['SALESDECIMALROUNDOFF'], 2),
      // JAVITH 21-12-2026,SuMu: Kept POSNETTOTRNDOFF fallback and numeric salesDecimalRoundOff for backward compatibility;
      // check POSNETTOTROUNDOFF first and also enable posNetTotRndOff when raw SALESDECIMALROUNDOFF === '1' (DB=NEW parity).
      posNetTotRndOff: getFlag(['POSNETTOTROUNDOFF', 'POSNETTOTRNDOFF'], false) || getRaw(['SALESDECIMALROUNDOFF']) === '1',
      tenCents: getFlag(['TENCENTROUNDOFF'], false),
      roundOffAbsorb: getFlag(['ROUNDOFFABSORB'], false),
      roundDown: getFlag(['ROUNDDOWN'], false),
      // JAVITH 11-12-2026,SuMu: Wired remaining tblMaParamMaster operational flags into shared billing config.
      // JAVITH 21-12-2026,SuMu: Added allowReceiptPrint & allowWeighInScale (default true) for server-side enforcement.
      allowReceiptPrint: getFlag(['ALLOWRECEIPTPRINT'], true),
      allowWeighInScale: getFlag(['ALLOWWEIGHINSCALE'], true),
      allowClearDeletePrint: getFlag(['ALLOWCLEAR&DELETEPRINT'], false),
      cashierExitReport: getFlag(['CASHIEREXITREPORT'], false),
      salesmanReqInPos: getFlag(['SALESMANREQINPOS', 'SALESMAN REQUIRED'], false),
      allowMultipleDiscount: getFlag(['ALLOWMULTIPLEDISCOUNT'], true),
      refundMode: getFlag(['REFUNDMODE'], true),
      haveMemberModule: getFlag(['HAVE MEMBER MODULE', 'MEMBER'], true),
      bonusPointEnabled: getFlag(['BONUSPOINT'], false),
      runningNoYear: getFlag(['RUNNINGNOYEAR'], false),
      allowPaymodeCom: getFlag(['ALLOW PAYMODE COM'], false),
      batchStock: getFlag(['BATCH STOCK'], false),
      serialNoRequired: getFlag(['SERIAL NO REQUIRED'], false),
      // JAVITH 21-12-2026,SuMu: Load INVENTORYAUTOMANUAL (with INVENTORYAUTOMANUALINPOS fallback) so POS billing always gets live AUTO/MANUAL mode.
      inventoryAutoManual: getFlag(['INVENTORYAUTOMANUAL', 'INVENTORYAUTOMANUALINPOS'], true),
    };

    // JAVITH 21-12-2026,SuMu: Only cache verified DB loads (company row present, valid GST type, params loaded)
    // so fallback defaults are never cached and requireCompany validation stays strict.
    if (canCache && paramMaster.loaded && compRes.recordset?.length > 0 && ['I', 'E', 'Z'].includes(gstTypeRaw)) {
      billingConfigCache.set(pool, {
        value: config,
        expiresAt: Date.now() + BILLING_CONFIG_CACHE_TTL_MS,
      });
    }

    return { ...config };
  } catch (err) {
    console.warn('⚠️ [COMPANY BILLING CONFIG] Failed to load config:', err.message);
    if (requireCompany) throw err;
    return {
      gstType: 'Z',
      salesTaxType: 'I',
      taxPerc: 0,
      companyName: '',
      companyShortCode: '',
      maxDiscountAllowed: 100,
      maxPriceChangeAllowed: 100,
      locationCode: '',
      allowShortDesc: false,
      allowItemWiseTax: true,
      allowNegativeStock: true,
      negativeStockValidationInAdd: true,
      allowMemberPrice: false,
      allowMemberDiscount: false,
      posPriceChangeMode: 0,
      salesDecimalRoundOff: 2,
      posNetTotRndOff: false,
      tenCents: false,
      roundOffAbsorb: false,
      roundDown: false,
      allowClearDeletePrint: false,
      cashierExitReport: false,
      salesmanReqInPos: false,
      allowMultipleDiscount: true,
      refundMode: true,
      haveMemberModule: true,
      bonusPointEnabled: false,
      runningNoYear: false,
      allowPaymodeCom: false,
      batchStock: false,
      serialNoRequired: false,
    };
  }
}

// JAVITH 05-12-2026,SuMu: Kept all existing ParamMaster & billing config loaders; added
// getAllParamMasterRows and transactional updateParamMasterValues for Unipro-locked ParamMaster UI.
const { sql } = require('../config/db');

async function getAllParamMasterRows(pool) {
  if (!pool) return [];
  const res = await pool.request().query(`
    SELECT
      RTRIM(LTRIM(ISNULL(ParamGroup, 'GENERAL'))) AS ParamGroup,
      RTRIM(LTRIM(ParamCode)) AS ParamCode,
      RTRIM(LTRIM(ISNULL(Description, ''))) AS Description,
      RTRIM(LTRIM(ISNULL(Value, ''))) AS Value
    FROM tblMaParamMaster
    ORDER BY ParamGroup ASC, ParamCode ASC
  `);
  return (res.recordset || []).map((r) => ({
    paramGroup: r.ParamGroup || 'GENERAL',
    paramCode: r.ParamCode,
    description: r.Description || '',
    value: r.Value ?? '',
  }));
}

async function updateParamMasterValues(pool, updates = []) {
  if (!pool) {
    throw new Error('Database pool is not connected.');
  }
  if (!Array.isArray(updates) || updates.length === 0) {
    return { updatedCount: 0 };
  }

  const tx = new sql.Transaction(pool);
  await tx.begin();
  let updatedCount = 0;
  try {
    for (const item of updates) {
      const code = String(item?.paramCode || '').trim();
      if (!code) continue;
      const val = String(item?.value ?? '').trim();
      const req = new sql.Request(tx);
      req.input('code', sql.VarChar(100), code);
      req.input('val', sql.VarChar(255), val);
      const result = await req.query(`
        UPDATE tblMaParamMaster
        SET Value = @val
        WHERE RTRIM(LTRIM(ParamCode)) = @code
      `);
      updatedCount += result.rowsAffected?.[0] || 0;
    }
    await tx.commit();
    // JAVITH 21-12-2026,SuMu: Invalidate this pool's cached billing config after committing param updates.
    invalidateBillingConfigCache(pool);
    return { updatedCount };
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

module.exports = {
  loadParamMaster,
  fncGetCashMemberCode,
  loadCompanyBillingConfig,
  invalidateBillingConfigCache,
  resolveDynamicLocation,
  getAllParamMasterRows,
  updateParamMasterValues,
};

