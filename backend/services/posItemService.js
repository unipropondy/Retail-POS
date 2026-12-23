// JAVITH 23-12-2026,SuMu: DB=NEW review against frmPos1.vb subGetBarcode, subGetCartonBarcode, subGetinventory, subCalcAmount. Keep app-specific integration separate.
// ==============================================================================
// Author: JAVITH, BAVANI
// Project: Supermarket Retail POS
// Module: POS Item Entry Pipeline Service (POS application)
// File: services/posItemService.js
// ==============================================================================

const { sql, getPool } = require('../config/db');
const configService = require('../config/configService');

/**
 * 1. Parse SKU code for quantity prefix (e.g. "5*8888001" -> qty: 5, code: "8888001")
 */
function parseQtyPrefix(rawInput, currentQty = 1) {
  if (!rawInput || typeof rawInput !== 'string') return { code: '', qty: currentQty };
  const trimmed = rawInput.trim();
  const starIdx = trimmed.indexOf('*');
  if (starIdx > 0 && starIdx < trimmed.length - 1) {
    const prefixVal = parseFloat(trimmed.slice(0, starIdx));
    const extractedCode = trimmed.slice(starIdx + 1).trim();
    if (!isNaN(prefixVal) && prefixVal !== 0 && extractedCode.length > 0) {
      return {
        code: extractedCode,
        qty: parseFloat((prefixVal * (parseFloat(currentQty) || 1)).toFixed(4)),
      };
    }
  }
  return { code: trimmed, qty: parseFloat(currentQty) || 1 };
}

/**
 * 2. Parse Weighing Scale Barcodes (VB.NET lines 1435-1505)
 * Format 1: 18 digits starting with '20' (20 + 5-digit SKU + 5-digit Price/100 + 5-digit Grams/1000)
 * Format 2: 13 digits starting with '20' (20 + 5-digit SKU + 5-digit Price/100 + 1-digit check)
 * Format 3: 14 digits starting with '20' (20 + 6-digit SKU + 5-digit Price/100 + 1-digit check)
 */
function parseWeighingScaleBarcode(code, allowWeighInScale = true) {
  if (!allowWeighInScale || !code || typeof code !== 'string') {
    return { isScale: false, code };
  }
  const clean = code.trim();
  if (!clean.startsWith('20')) {
    return { isScale: false, code: clean };
  }

  // 18 digits scale format
  if (clean.length === 18) {
    const skuCode = clean.substring(2, 7);
    const price = parseFloat((parseInt(clean.substring(7, 12), 10) / 100).toFixed(2));
    const weightKg = parseFloat((parseInt(clean.substring(12, 17), 10) / 1000).toFixed(3));
    return {
      isScale: true,
      scaleFormat: '18_DIGITS',
      code: skuCode,
      weightKg: isNaN(weightKg) ? 1 : weightKg,
      encodedPrice: isNaN(price) ? 0 : price,
      lockQty: true,
    };
  }

  // 13 digits scale format
  if (clean.length === 13) {
    const skuCode = clean.substring(2, 7);
    const price = parseFloat((parseInt(clean.substring(7, 12), 10) / 100).toFixed(2));
    return {
      isScale: true,
      scaleFormat: '13_DIGITS',
      code: skuCode,
      encodedPrice: isNaN(price) ? 0 : price,
      lockQty: true,
    };
  }

  // 14 digits scale format
  if (clean.length === 14) {
    const skuCode = clean.substring(2, 8);
    const price = parseFloat((parseInt(clean.substring(8, 13), 10) / 100).toFixed(2));
    return {
      isScale: true,
      scaleFormat: '14_DIGITS',
      code: skuCode,
      encodedPrice: isNaN(price) ? 0 : price,
      lockQty: true,
    };
  }

  return { isScale: false, code: clean };
}

/**
 * 3. Multi-level SKU / Barcode / Carton Barcode Resolver
 */
async function resolveInventoryCode(pool, rawCode) {
  const req = pool.request();
  req.input('inputCode', sql.VarChar(50), rawCode.trim());

  // JAVITH 21-12-2026,SuMu: frmPos1.vb subGetinventory. Keep direct, barcode, carton priority in one NEW lookup.
  // A direct hit skips barcode tables. Return the master in the same batch, without caching eligibility or stock.
  const result = await req.query(`
    DECLARE @code varchar(50) = @inputCode;
    ${inventoryMasterSql};
    IF @@ROWCOUNT = 0
    BEGIN
      SET @code = NULL;
      SELECT TOP 1 @code = RTRIM(LTRIM(InventoryCode))
      FROM tblInventoryBarcode
      WHERE UPPER(RTRIM(LTRIM(BarCode))) = UPPER(@inputCode);
      IF @@ROWCOUNT > 0
      BEGIN
        ${inventoryMasterSql};
      END
      ELSE
      BEGIN
        SELECT TOP 1 RTRIM(LTRIM(C.InventoryCode)) AS InventoryCode,
          RTRIM(LTRIM(C.CartonBarcode)) AS CartonBarcode,
          ISNULL(C.CartonRetailPrice, 0) AS CartonRetailPrice,
          RTRIM(LTRIM(C.UOM)) AS CartonUOM,
          CASE WHEN C.UOM = I.UOM THEN 1 WHEN U.FactorCount = 1 THEN U.Factor END AS CartonQty
        FROM tblInventoryCartonBarcode C
        INNER JOIN tblInventory I ON I.InventoryCode = C.InventoryCode
        OUTER APPLY (
          SELECT COUNT(DISTINCT UomConv) AS FactorCount, MAX(UomConv) AS Factor
          FROM tblInvUOMConvMaster
          WHERE UomCode = C.UOM AND BaseUomCode = I.UOM AND UomConv > 0
        ) U
        WHERE UPPER(RTRIM(LTRIM(C.CartonBarcode))) = UPPER(@inputCode);
      END
    END
  `);
  const row = result.recordsets.at(-1)?.[0];
  if (row && row.CartonBarcode === undefined) {
    return { resolvedCode: row.InventoryCode, isCarton: false, master: row };
  }
  if (row) {
    const cartonPrice = Number(row.CartonRetailPrice) || 0;
    const cartonQty = Number(row.CartonQty);
    if (!Number.isFinite(cartonQty) || cartonQty <= 0) {
      return { errorCode: 'CARTON_CONVERSION_REQUIRED', message: 'This carton barcode needs a valid conversion to the item stock unit.' };
    }
    return {
      resolvedCode: row.InventoryCode,
      isCarton: true,
      cartonQty,
      cartonPrice: cartonPrice,
      unitPriceFromCarton: cartonPrice / cartonQty,
      cartonBarcode: row.CartonBarcode,
      cartonUOM: row.CartonUOM,
    };
  }

  return { resolvedCode: null, isCarton: false };
}

// JAVITH 19-12-2026,SuMu: Keep scan restrictions and apply the same master checks to touch adds and saved bills.
function getItemEligibilityError(item, { allowDeposit = false } = {}) {
  if (!item) return { status: 404, errorCode: 'ITEM_NOT_FOUND', message: 'Inventory code not found.' };
  if (!allowDeposit && String(item.Description || '').trim().toUpperCase() === 'BCRS DEPOSIT') {
    return { status: 400, errorCode: 'BCRS_DEPOSIT_DIRECT', message: 'This Item is for BCRS Deposit. Unable to Scan directly.' };
  }
  if (Boolean(item.Discontinued)) {
    return { status: 400, errorCode: 'ITEM_DISCONTINUED', message: 'Item is Discontinued. Not Allowed to do any Transaction!' };
  }
  if (Boolean(item.InActive)) {
    return { status: 400, errorCode: 'ITEM_INACTIVE', message: 'Item is InActive. Not Allowed to do any Transaction!' };
  }
  return null;
}

// Keep the existing signed stock comparison and count every line for this SKU at the till.
async function getCartItemQuantity(pool, terminalCode, inventoryCode, sign = 0) {
  const request = pool.request();
  request.input('term', sql.VarChar(20), terminalCode);
  request.input('code', sql.VarChar(50), inventoryCode);
  request.input('sign', sql.Int, sign);
  const result = await request.query(`
    SELECT ISNULL(SUM(Qty), 0) AS InCartQty FROM tblTempSales
    WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term)
      AND UPPER(RTRIM(LTRIM(InventoryCode))) = UPPER(@code)
      AND (@sign = 0 OR SIGN(Qty) = @sign)
  `);
  return Number(result.recordset?.[0]?.InCartQty || 0);
}

/**
 * 4. Retrieve complete master inventory record and validate item eligibility
 */
const inventoryMasterSql = `
    SELECT TOP 1
      RTRIM(LTRIM(InventoryCode)) AS InventoryCode,
      RTRIM(LTRIM(Description)) AS Description,
      RTRIM(LTRIM(ISNULL(ShortDescription, ''))) AS ShortDescription,
      ISNULL(SellingPrice, 0) AS SellingPrice,
      ISNULL(RetailPrice, 0) AS RetailPrice,
      RTRIM(LTRIM(ISNULL(UOM, 'PCS'))) AS UOM,
      ISNULL(IsVoucherItem, 0) AS IsVoucherItem,
      ISNULL(Discontinued, 0) AS Discontinued,
      ISNULL(InActive, 0) AS InActive,
      ISNULL(OpenItem, 0) AS OpenItem,
      ISNULL(ChangeDescription, 0) AS ChangeDescription,
      ISNULL(IsFixedPrice, 0) AS IsFixedPrice,
      ISNULL(AllowZeroPrice, 0) AS AllowZeroPrice,
      ISNULL(AllowMemberPrice, 0) AS AllowMemberPrice,
      ISNULL(SalesmanRequired, 0) AS SalesmanRequired,
      ISNULL(AllowExpireDate, 0) AS AllowExpireDate,
      ISNULL(AllowBatchStock, 0) AS AllowBatchStock,
      ISNULL(SerialNo, 0) AS SerialNo,
      ISNULL(NonTaxItem, 0) AS NonTaxItem,
      ISNULL(OutputTax, 0) AS OutputTax,
      ISNULL(AllowMultipleBin, 0) AS AllowMultipleBin,
      RTRIM(LTRIM(ISNULL(DepartmentCode, ''))) AS DepartmentCode,
      RTRIM(LTRIM(ISNULL(CategoryCode, ''))) AS CategoryCode,
      RTRIM(LTRIM(ISNULL(BrandCode, ''))) AS BrandCode,
      ISNULL(AverageCost, 0) AS AverageCost,
      ISNULL(AllowNegativeStock, 0) AS AllowNegativeStock,
      ISNULL(ChilledPrice, 0) AS ChilledPrice,
      ISNULL(Chilled, 0) AS Chilled,
      ISNULL(AllowPaymodeCommision, 0) AS AllowPaymodeCommision,
      ISNULL(WebInfo, 0) AS WebInfo
    FROM tblInventory
    WHERE UPPER(RTRIM(LTRIM(InventoryCode))) = UPPER(@code)
  `;

async function getInventoryMaster(pool, inventoryCode) {
  const req = pool.request();
  req.input('code', sql.VarChar(50), inventoryCode.trim());
  const res = await req.query(inventoryMasterSql);

  return res.recordset[0] || null;
}

/**
 * 5. Retrieve stock on hand (QOH) from tblInventoryStock dynamically checked with DB
 */
async function getItemStock(pool, inventoryCode, locationCode) {
  const { getDbLocationCode } = require('./locationService');
  const loc = await getDbLocationCode(pool, '', locationCode);
  const req = pool.request();
  req.input('code', sql.VarChar(50), inventoryCode.trim());
  req.input('loc', sql.VarChar(20), (loc || '').trim());

  const res = await req.query(`
    SELECT ISNULL(SUM(QtyOnHand), 0) AS QtyOnHand
    FROM tblInventoryStock
    WHERE UPPER(RTRIM(LTRIM(InventoryCode))) = UPPER(@code)
      AND UPPER(RTRIM(LTRIM(LocationCode))) = UPPER(@loc)
  `);

  return Number(res.recordset[0]?.QtyOnHand || 0);
}

/**
 * 6. Salesman validation against tblInvSalesMan and tblMaSalesMan
 */
async function validateSalesman(pool, salesmanCode) {
  if (!salesmanCode || !salesmanCode.trim()) return null;
  const code = salesmanCode.trim().toUpperCase();

  const req = pool.request();
  req.input('code', sql.VarChar(20), code);

  const res = await req.query(`
    SELECT TOP 1 
      RTRIM(LTRIM(SalesManCode)) AS SalesManCode,
      RTRIM(LTRIM(SalesManName)) AS SalesManName
    FROM tblInvSalesMan
    WHERE UPPER(RTRIM(LTRIM(SalesManCode))) = @code

    UNION

    SELECT TOP 1
      RTRIM(LTRIM(SalesManId)) AS SalesManCode,
      RTRIM(LTRIM(SalesManName)) AS SalesManName
    FROM tblMaSalesMan
    WHERE UPPER(RTRIM(LTRIM(SalesManId))) = @code
  `);

  return res.recordset[0] || null;
}

/**
 * Resolve effective display description obeying ALLOWSHORTDESCRIPTION / ALLOWSHORTDESC
 */
// JAVITH 21-12-2026,SuMu: Kept billingConfig.allowShortDesc resolution unchanged; updated comment to reflect
// paramService.js checking ALLOWSHORTDESCRIPTION first with ALLOWSHORTDESC fallback.
function resolveEffectiveDisplayDesc(item, billingConfig = {}) {
  const fullDesc = String(item?.Description || '').trim();
  const shortDesc = String(item?.ShortDescription || '').trim();
  if (billingConfig.allowShortDesc && shortDesc) {
    return shortDesc;
  }
  return fullDesc;
}

/**
 * Truncate quantity for non-fractional UOM items
 */
function normalizeQuantityByUOM(rawQty, uom = 'PCS') {
  const cleanUom = String(uom || 'PCS').trim().toUpperCase();
  const allowFraction = cleanUom === 'KG' || cleanUom === 'MTR';
  const parsed = Number(rawQty);
  if (isNaN(parsed) || parsed === 0) {
    return { allowFraction, qty: 1, decimalRejected: false };
  }
  if (allowFraction) {
    return { allowFraction: true, qty: parseFloat(parsed.toFixed(4)), decimalRejected: false };
  }
  const truncated = Math.trunc(parsed);
  if (truncated === 0) {
    return { allowFraction: false, qty: 0, decimalRejected: true };
  }
  return { allowFraction: false, qty: truncated, decimalRejected: false };
}

/**
 * Computes unit price & exact line amount for weighing scale barcodes
 */
function computeScalePricing(scaleRes, qtyNum, fallbackPrice) {
  if (!scaleRes || !scaleRes.isScale) {
    return {
      qty: qtyNum,
      unitPrice: fallbackPrice,
      fixedAmount: null,
      itemType: 'NORMAL',
    };
  }
  const sign = qtyNum < 0 ? -1 : 1;
  if (scaleRes.weightKg && scaleRes.weightKg > 0) {
    const effectiveQty = parseFloat((sign * Math.abs(scaleRes.weightKg)).toFixed(3));
    const encodedAmt = Number(scaleRes.encodedPrice || 0);
    const unitPrice = encodedAmt > 0
      ? parseFloat((encodedAmt / Math.abs(scaleRes.weightKg)).toFixed(4))
      : fallbackPrice;
    const fixedAmount = encodedAmt > 0
      ? parseFloat((sign * Math.abs(encodedAmt)).toFixed(2))
      : parseFloat((effectiveQty * unitPrice).toFixed(2));
    return {
      qty: effectiveQty,
      unitPrice,
      fixedAmount,
      itemType: '1',
    };
  }
  const encodedUnit = Number(scaleRes.encodedPrice || 0) > 0 ? Number(scaleRes.encodedPrice) : fallbackPrice;
  return {
    qty: qtyNum,
    unitPrice: encodedUnit,
    fixedAmount: parseFloat((qtyNum * encodedUnit).toFixed(2)),
    itemType: '1',
  };
}

module.exports = {
  getItemEligibilityError,
  getCartItemQuantity,
  parseQtyPrefix,
  parseWeighingScaleBarcode,
  resolveInventoryCode,
  getInventoryMaster,
  getItemStock,
  validateSalesman,
  resolveEffectiveDisplayDesc,
  normalizeQuantityByUOM,
  computeScalePricing,
};
