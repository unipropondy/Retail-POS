// JAVITH 23-12-2026,SuMu: DB=NEW review against frmPos1.vb subGetinventory, txtInventoryCode_Leave. Keep app-specific integration separate.
// ==============================================================================
// Project: Supermarket Retail POS
// Module: Touch Screen Inventory (Groups & Items)
// File: routes/inventory.js
//
// Change History:
//   - 28-10-2026 | JAVITH | Initial creation of touch screen inventory endpoints
//                          linking TBLinventorytsgroup, tblInventoryTSList, and tblInventory
//   - 31-10-2026 | JAVITH | Added hasImage flag to touch-items query
//                           Added GET /image/:inventoryCode streaming endpoint
//                           Supports POSDB=NEW (SQL BLOB) and POSDB=OLD (folder)
// ==============================================================================

const fs = require('fs');
const path = require('path');
const express = require('express');
const router = express.Router();
const { sql, getPool } = require('../config/db');
const configService = require('../config/configService');
const { resolveSalesmanValue } = require('../services/salesmanService');
const { getDbLocationCode } = require('../services/locationService');
const { loadCompanyBillingConfig } = require('../services/paramService');
const { resolveItemGstPrec, calculateLineGst } = require('../services/billingCalcService');
const scaleService = require('../services/scaleService');
const { loadCashierLimits, minimumPrice } = require('../services/cashierLimits');
const { syncBcrsDepositForParent, recalculateAndSyncTempCart } = require('../services/tempCartSyncService');

// JAVITH 19-12-2026,SuMu: Keep printed weights, cartons and supplied quantities on their existing paths.
async function readInventoryWeight(requested, item, inputCode, unprefixedCode, resolved, barcode) {
  if (requested !== true || inputCode !== unprefixedCode || resolved.isCarton || barcode.isScale ||
      String(item.UOM || '').trim().toUpperCase() !== 'KG') return null;

  const setting = String(configService.get('WeighingScale') ?? '').trim().toUpperCase();
  if (!/^(?:TRUE|Y|[1-9]\d*|COM\d+)$/.test(setting)) return { message: '' };

  const reading = await scaleService.readConfiguredWeight();
  const weight = Number(reading.weight);
  if (reading.success && Number.isFinite(weight) && weight > 0) return { weight };
  return { message: reading.success ? 'Place the item on the scale for a positive reading.' : reading.message };
}

function pendingWeightResponse(item, description, price, stock, message) {
  return {
    success: true,
    requiresWeightInput: true,
    message,
    item: {
      InventoryCode: item.InventoryCode,
      Description: description,
      RetailPrice: price,
      SellingPrice: price,
      Price: price,
      UOM: item.UOM,
      Stock: stock,
      IsFixedPrice: Boolean(item.IsFixedPrice),
      AllowZeroPrice: Boolean(item.AllowZeroPrice),
      OpenItem: Boolean(item.OpenItem),
    },
  };
}
const posItemService = require('../services/posItemService');

// ------------------------------------------------------------------------------
// GET /api/inventory/touch-groups
// [JAVITH - 28-10-2026]: Fetches all active touch screen categories from TBLinventorytsgroup
// ------------------------------------------------------------------------------
router.get('/touch-groups', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) {
      return res.status(503).json({
        success: false,
        message: 'Database is currently unreachable. Please check network/VPN.',
      });
    }

    // Query active touch groups ordered by SortCode
    const result = await pool.request().query(`
      SELECT
        RTRIM(LTRIM(GroupCode)) AS GroupCode,
        SortCode
      FROM TBLinventorytsgroup
      WHERE IsActive = 1
      ORDER BY SortCode, GroupCode
    `);

    return res.status(200).json({
      success: true,
      count: result.recordset.length,
      groups: result.recordset,
    });
  } catch (error) {
    console.error('❌ [INVENTORY ERROR] Failed to fetch touch groups:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch touch groups: ' + error.message,
    });
  }
});

// ------------------------------------------------------------------------------
// GET /api/inventory/touch-items
// [JAVITH - 28-10-2026]: Fetches touch screen items by joining tblInventoryTSList with tblInventory
// [JAVITH - 31-10-2026]: hasImage always 1 — image endpoint returns 404 if missing (OLD=folder, NEW=BLOB)
// Query Params:
//   - groupCode (optional): filters items by specific group (e.g. ?groupCode=BEERS)
// ------------------------------------------------------------------------------
router.get('/touch-items', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) {
      return res.status(503).json({
        success: false,
        message: 'Database is currently unreachable. Please check network/VPN.',
      });
    }

    const { groupCode, locationCode, terminalCode, maxData } = req.query;
    const loc = await getDbLocationCode(pool, terminalCode, locationCode, { preferTerminal: true });
    if (!loc) return res.status(400).json({ success: false, message: 'Stock location could not be resolved.' });
    const parsedMaxData = maxData ? parseInt(maxData, 10) : NaN;
    // If maxData is explicitly passed as 0 or 'all', do not limit. Otherwise use parsed or App.config setting.
    const maxItems = (!isNaN(parsedMaxData) && parsedMaxData > 0)
      ? parsedMaxData
      : (maxData === '0' || maxData === 'all')
        ? null
        : configService.getNumber('itemListMaxData', 0);

    const topClause = (maxItems && maxItems > 0) ? `TOP (${maxItems})` : '';

    // JAVITH 21-12-2026,SuMu: Keep branch stock and eligibility unchanged. Supply tax metadata for the till's provisional total.
    let query = `
      SELECT ${topClause}
        RTRIM(LTRIM(ts.GroupCode)) AS GroupCode,
        RTRIM(LTRIM(ts.InventoryCode)) AS InventoryCode,
        ts.SortOrder,
        RTRIM(LTRIM(inv.Description)) AS Description,
        ISNULL(inv.SellingPrice, 0) AS SellingPrice,
        ISNULL(inv.RetailPrice, 0) AS RetailPrice,
        RTRIM(LTRIM(ISNULL(inv.UOM, 'PCS'))) AS UOM,
        ISNULL(inv.AllowZeroPrice, 0) AS AllowZeroPrice,
        ISNULL(inv.OpenItem, 0) AS OpenItem,
        ISNULL(inv.IsFixedPrice, 0) AS IsFixedPrice,
        ISNULL(inv.NonTaxItem, 0) AS NonTaxItem,
        ISNULL(inv.OutputTax, 0) AS OutputTax,
        ISNULL((
          SELECT SUM(s.QtyOnHand)
          FROM tblInventoryStock s WITH (NOLOCK)
          WHERE s.InventoryCode = inv.InventoryCode
            AND s.LocationCode = @loc
        ), 0) AS Stock,
        1 AS hasImage
      FROM tblInventoryTSList ts WITH (NOLOCK)
      INNER JOIN tblInventory inv WITH (NOLOCK) ON ts.InventoryCode = inv.InventoryCode
      WHERE ts.IsActive = 1
        AND ISNULL(inv.InActive, 0) = 0 AND ISNULL(inv.Discontinued, 0) = 0
        AND UPPER(RTRIM(LTRIM(inv.Description))) <> 'BCRS DEPOSIT'
    `;

    const request = pool.request();
    request.input('loc', sql.VarChar(20), loc.toUpperCase());

    if (groupCode) {
      query += ` AND ts.GroupCode = @groupCode`;
      request.input('groupCode', sql.VarChar(50), String(groupCode).trim());
    }

    query += ` ORDER BY ts.GroupCode, ts.SortOrder, inv.Description`;

    const result = await request.query(query);

    return res.status(200).json({
      success: true,
      count: result.recordset.length,
      items: result.recordset,
    });
  } catch (error) {
    console.error('❌ [INVENTORY ERROR] Failed to fetch touch items:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch touch items: ' + error.message,
    });
  }
});

// ------------------------------------------------------------------------------
// GET /api/inventory/image/:inventoryCode
// [JAVITH - 31-10-2026]: Streams item image from DB BLOB or Windows folder
//
// Behavior:
//   POSDB = "NEW" (default) → reads tblInventory.Image BLOB column
//   POSDB = "OLD"           → reads file from {ImagePath}/Inventory/{code}.{ext}
//                             Supports jpg, jpeg, png, webp
//
// Returns 404 if image is missing/empty so frontend falls back to icon placeholder.
// Sets Cache-Control: 7 days so repeated tile loads don't re-hit the server.
// ------------------------------------------------------------------------------
router.get('/image/:inventoryCode', async (req, res) => {
  try {
    const { inventoryCode } = req.params;
    if (!inventoryCode || !inventoryCode.trim()) {
      return res.status(400).json({ success: false, message: 'InventoryCode is required' });
    }
    const code = inventoryCode.trim();

    const posDb = (configService.get('POSDB') || 'NEW').toUpperCase();
    const imagePath = configService.get('ImagePath') || '';

    // ------------------------------------------------------------------
    // OLD mode: serve image file from folder
    // Folder: {ImagePath}/Inventory/{InventoryCode}.{ext}
    // ImagePath can be absolute (e.g. D:\Images) or relative (e.g. ./images)
    // Relative paths resolve from the backend directory (__dirname/../)
    // ------------------------------------------------------------------
    if (posDb === 'OLD') {
      // Resolve relative path from backend root if needed
      const backendDir = path.resolve(__dirname, '..');
      const resolvedImagePath = imagePath
        ? path.resolve(backendDir, imagePath)
        : path.join(backendDir, 'images');
      const inventoryFolder = path.join(resolvedImagePath, 'Inventory');
      const extensions = ['jpg', 'jpeg', 'png', 'webp'];

      for (const ext of extensions) {
        const filePath = path.join(inventoryFolder, code + '.' + ext);
        if (fs.existsSync(filePath)) {
          res.setHeader('Cache-Control', 'public, max-age=604800');
          return res.sendFile(filePath);
        }
      }

      // JAVITH 21-12-2026,SuMu: Avoid ERR_BLOCKED_BY_ORB console noise on cross-origin <img> missing files.
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader('Cache-Control', 'public, max-age=300');
      return res.status(204).end();
    }

    // ------------------------------------------------------------------
    // NEW mode (default): serve image BLOB from tblInventory.Image
    // ------------------------------------------------------------------
    const pool = await getPool();
    if (!pool) {
      return res.status(503).json({ success: false, message: 'Database unavailable' });
    }

    const request = pool.request();
    request.input('code', sql.VarChar(50), code);

    const result = await request.query(`
      SELECT TOP 1 Image FROM tblInventory WITH (NOLOCK)
      WHERE InventoryCode = @code
    `);

    if (!result.recordset.length) {
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader('Cache-Control', 'public, max-age=300');
      return res.status(204).end();
    }

    const imgBuffer = result.recordset[0].Image;

    // Guard: SQL Server image type returns null or 2-byte stub when empty
    if (!imgBuffer || imgBuffer.length <= 4) {
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader('Cache-Control', 'public, max-age=300');
      return res.status(204).end();
    }

    // Detect image format from magic bytes for correct Content-Type
    let contentType = 'image/jpeg'; // default
    if (imgBuffer[0] === 0x89 && imgBuffer[1] === 0x50) contentType = 'image/png';
    else if (imgBuffer[0] === 0x47 && imgBuffer[1] === 0x49) contentType = 'image/gif';
    else if (imgBuffer[0] === 0x52 && imgBuffer[1] === 0x49) contentType = 'image/webp';

    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=604800');
    res.setHeader('Content-Length', imgBuffer.length);
    return res.send(imgBuffer);

  } catch (err) {
    console.error('❌ [IMAGE ERROR]', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ------------------------------------------------------------------------------
// POST /api/inventory/lookup
// Complete VB.NET item pipeline:
// Parses Qty prefix (*), Weighing scale barcodes (20...), resolves Barcode/Carton,
// validates InActive/Discontinued/Voucher/ZeroPrice/QOH stock, and returns item package.
// ------------------------------------------------------------------------------
// JAVITH 23-12-2026,SuMu: frmPos1.vb subGetinventory 1694-1711. Keep sticker, carton and chilled item pricing.
function deliveryRate(body, item, resolved, scale) {
  const rate = Number(item.SellingPrice);
  return body.deliveryPrice === true && !resolved.isCarton && !scale.isScale &&
    !(item.Chilled && Number(item.ChilledPrice) > 0) && rate > 0 && Number.isFinite(rate) ? rate : undefined;
}

router.post('/lookup', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'Database unavailable' });

    const { rawCode, rawInput, currentQty, locationCode, terminalCode } = req.body;
    const inputCode = String(rawCode || rawInput || '').trim();
    if (!inputCode) {
      return res.status(400).json({ success: false, message: 'Item code is required' });
    }

    const effectiveLoc = await getDbLocationCode(pool, terminalCode, locationCode, { preferTerminal: true });
    if (!effectiveLoc) return res.status(400).json({ success: false, message: 'Stock location could not be resolved.' });

    const posItemService = require('../services/posItemService');

    // 1. Check quantity prefix (e.g. 5*8888001)
    const { code: unprefixCode, qty: parsedQty } = posItemService.parseQtyPrefix(inputCode, currentQty);

    // 2. Check weighing scale barcodes (20...)
    const allowScale = configService.get('ALLOWWEIGHINSCALE') !== '0';
    const scaleRes = posItemService.parseWeighingScaleBarcode(unprefixCode, allowScale);
    const searchCode = scaleRes.code;

    // 3. Resolve SKU / Barcode / Carton Barcode
    const resolveRes = await posItemService.resolveInventoryCode(pool, searchCode);
    if (resolveRes.errorCode) return res.status(400).json({ success: false, ...resolveRes });
    if (!resolveRes.resolvedCode) {
      return res.status(404).json({
        success: false,
        message: 'Inventory code not found.',
        errorCode: 'ITEM_NOT_FOUND',
      });
    }

    // 4. Retrieve complete master inventory record
    // JAVITH 21-12-2026,SuMu: Reuse this request's master. Cartons keep the existing post-conversion master lookup.
    const item = resolveRes.master ?? await posItemService.getInventoryMaster(pool, resolveRes.resolvedCode);
    // JAVITH 19-12-2026,SuMu: Keep barcode resolution and share the eligibility gate with touch adds.
    const eligibility = posItemService.getItemEligibilityError(item);
    if (eligibility) return res.status(eligibility.status).json({ success: false, ...eligibility });

    const billingConfig = await loadCompanyBillingConfig(pool);
    const displayDesc = posItemService.resolveEffectiveDisplayDesc(item, billingConfig);
    const effectiveGstPrec = resolveItemGstPrec(item, billingConfig);

    // Check D: Pricing determination (Carton -> Weighing Scale -> Normal RetailPrice)
    let rawBasePrice = deliveryRate(req.body, item, resolveRes, scaleRes) ?? Number(item.RetailPrice || item.SellingPrice || 0);
    if (resolveRes.isCarton) {
      rawBasePrice = resolveRes.unitPriceFromCarton;
    }

    // JAVITH 19-12-2026,SuMu: Keep branch stock validation and run it against the measured quantity.
    const liveWeight = await readInventoryWeight(req.body.readScale, item, inputCode, unprefixCode, resolveRes, scaleRes);
    const qoh = await posItemService.getItemStock(pool, item.InventoryCode, effectiveLoc);
    if (liveWeight && !liveWeight.weight) {
      return res.json(pendingWeightResponse(item, displayDesc, rawBasePrice, qoh, liveWeight.message));
    }

    const rawQty = resolveRes.isCarton
      ? parsedQty * resolveRes.cartonQty
      : (liveWeight?.weight ? liveWeight.weight * Math.sign(parsedQty) : parsedQty);
    const scaleCalc = posItemService.computeScalePricing(scaleRes, rawQty, rawBasePrice);
    const uomNorm = posItemService.normalizeQuantityByUOM(scaleCalc.qty, item.UOM || 'PCS');
    if (uomNorm.decimalRejected || (resolveRes.isCarton && Math.abs(rawQty - uomNorm.qty) > 0.00005)) {
      return res.status(400).json({ success: false, errorCode: 'DECIMAL_QTY_NOT_ALLOWED', message: 'The quantity does not fit the item stock unit.' });
    }

    let price = scaleRes.isScale ? scaleCalc.unitPrice : rawBasePrice;
    const effectiveQty = scaleRes.isScale ? scaleCalc.qty : uomNorm.qty;

    // Check E: Zero Price allowance
    const allowZero = Boolean(item.AllowZeroPrice);
    if ((price <= 0 && !allowZero) || item.OpenItem) {
      if (item.OpenItem || resolveRes.isCarton || String(item.UOM || '').trim().toUpperCase() !== 'KG') {
        return res.status(200).json({
          success: true,
          requiresPricePrompt: true,
          item: {
            InventoryCode: item.InventoryCode,
            Description: displayDesc,
            ShortDescription: item.ShortDescription,
            SellingPrice: 0,
            RetailPrice: 0,
            Price: 0,
            UOM: item.UOM || 'PCS',
            Qty: effectiveQty,
            CartonBarcode: resolveRes.cartonBarcode,
            OpenItem: Boolean(item.OpenItem),
            AllowZeroPrice: allowZero,
            Stock: qoh !== undefined ? qoh : 0,
            QOH: qoh !== undefined ? qoh : 0,
            NonTaxItem: Boolean(item.NonTaxItem),
            OutputTax: effectiveGstPrec,
            WebInfo: Boolean(item.WebInfo),
            Chilled: Boolean(item.Chilled),
            ChilledPrice: Number(item.ChilledPrice || 0),
          },
          message: 'Please set the price. Zero price item requires quantity and price.',
        });
      }
    }

    // Negative stock check (when ALLOWNEGATIVESTOCK = 0 and item AllowNegativeStock = 0)
    if (!billingConfig.allowNegativeStock && !Boolean(item.AllowNegativeStock) && effectiveQty > 0) {
      const inCart = terminalCode ? await posItemService.getCartItemQuantity(pool, terminalCode, item.InventoryCode) : 0;
      if (inCart + effectiveQty > qoh) {
        return res.status(400).json({ success: false, errorCode: 'NEGATIVE_STOCK_NOT_ALLOWED',
          message: `Negative stock not allowed for ${displayDesc}. Available stock: ${qoh}` });
      }
    }

    const allowFraction = uomNorm.allowFraction;

    // 8. Determine Salesman value:
    // If an explicit salesman was passed in request, use it directly.
    // Otherwise compute based on the 4 conditions:
    const explicitSalesmanParam = (req.body.salesmanCode && String(req.body.salesmanCode).trim()) || '';
    let finalSalesmanCode = explicitSalesmanParam;

    // Resolve terminal location code from DB if not passed
    let termLoc = (locationCode && String(locationCode).trim()) || '';
    if (!termLoc && req.body.terminalCode) {
      const tReq = pool.request();
      tReq.input('tCode', sql.VarChar(20), String(req.body.terminalCode).trim());
      const tRes = await tReq.query('SELECT TOP 1 RTRIM(LTRIM(LocationCode)) AS LocationCode FROM tblmaTerminal WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@tCode)');
      termLoc = tRes.recordset[0]?.LocationCode || '';
    }

    if (!finalSalesmanCode || (termLoc && finalSalesmanCode.toUpperCase() === termLoc.toUpperCase())) {
      const salesmanResolution = await resolveSalesmanValue(pool, {
        inventoryCode: item.InventoryCode,
        departmentCode: item.DepartmentCode,
        itemSalesmanRequired: item.SalesmanRequired,
        cashierId: req.body.cashierId || '',
        locationCode: termLoc,
      });
      finalSalesmanCode = salesmanResolution.salesman;
    }

    return res.status(200).json({
      success: true,
      requiresSalesman: false, // Never open popup, auto-assigned
      salesman: finalSalesmanCode,
      salesmanCode: finalSalesmanCode,
      price,
      quantity: effectiveQty,
      stock: qoh,
      isWeighingScale: scaleRes.isScale,
      isLiveWeight: Boolean(liveWeight?.weight),
      itemType: scaleCalc.itemType,
      fixedAmount: scaleCalc.fixedAmount,
      item: {
        InventoryCode: item.InventoryCode,
        Description: displayDesc,
        FullDescription: item.Description,
        ShortDescription: item.ShortDescription,
        RetailPrice: Number(item.RetailPrice),
        SellingPrice: Number(item.SellingPrice),
        Price: price,
        UOM: item.UOM,
        AllowFraction: allowFraction,
        IsScale: scaleRes.isScale,
        LockQty: scaleRes.lockQty || false,
        Qty: effectiveQty,
        ItemType: scaleCalc.itemType,
        FixedAmount: scaleCalc.fixedAmount,
        IsCarton: resolveRes.isCarton,
        CartonQty: resolveRes.cartonQty || 1,
        CartonBarcode: resolveRes.cartonBarcode,
        CartonPrice: resolveRes.cartonPrice || 0,
        DepartmentCode: item.DepartmentCode,
        CategoryCode: item.CategoryCode,
        BrandCode: item.BrandCode,
        AverageCost: Number(item.AverageCost),
        AllowNegativeStock: Boolean(item.AllowNegativeStock),
        SalesmanRequired: Boolean(item.SalesmanRequired),
        OpenItem: Boolean(item.OpenItem),
        ChangeDescription: Boolean(item.ChangeDescription),
        IsFixedPrice: Boolean(item.IsFixedPrice),
        AllowZeroPrice: allowZero,
        AllowMemberPrice: Boolean(item.AllowMemberPrice),
        NonTaxItem: Boolean(item.NonTaxItem),
        OutputTax: effectiveGstPrec,
        WebInfo: Boolean(item.WebInfo),
        Chilled: Boolean(item.Chilled),
        ChilledPrice: Number(item.ChilledPrice || 0),
        IsVoucherItem: Boolean(item.IsVoucherItem),
        Stock: qoh,
        QOH: qoh,
        // JAVITH 10-12-2026,SuMu: Include active item promotion OR multi-buy promotion details for Price Check & Stock popup.
        ...(await (async () => {
          try {
            const promoService = require('../services/promotionService');
            const promo = await promoService.getItemPromotionPrice(pool, item.InventoryCode);
            if (promo) {
              return {
                PromoName: promo.PromotionName || promo.EventDesc || '',
                PromotionName: promo.PromotionName || '',
                EventDesc: promo.EventDesc || '',
                PromoPrice: Number(promo.PromoPrice || promo.PromotionPrice || 0),
                FromDate: promo.FromDate || null,
                ToDate: promo.ToDate || null,
              };
            }
            const multiBuys = await promoService.getMultiBuyPromotions(pool, [item.InventoryCode], effectiveLoc);
            if (Array.isArray(multiBuys) && multiBuys.length > 0) {
              const mb = multiBuys[0];
              return {
                PromoName: `${mb.Description || 'Multi-Buy'} (Buy ${mb.RequiredQty} for $${Number(mb.BundlePrice || 0).toFixed(2)})`,
                PromotionName: mb.Description || 'Multi-Buy',
                EventDesc: `Buy ${mb.RequiredQty} for $${Number(mb.BundlePrice || 0).toFixed(2)}`,
                PromoPrice: Number(mb.BundlePrice || 0),
                FromDate: mb.ValidFrom ? new Date(mb.ValidFrom).toISOString().split('T')[0] : null,
                ToDate: mb.ValidTo ? new Date(mb.ValidTo).toISOString().split('T')[0] : null,
              };
            }
          } catch (_) {}
          return {};
        })()),
      },
    });
  } catch (err) {
    console.error('❌ [INVENTORY LOOKUP ERROR]:', err.message);
    return res.status(500).json({ success: false, message: 'Lookup error: ' + err.message });
  }
});

// ------------------------------------------------------------------------------
// GET /api/inventory/search-desc
// Live full-text search against tblInventory master for description lookup
// ------------------------------------------------------------------------------
router.get('/search-desc', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'Database unavailable' });

    const q = String(req.query.q || '').trim();
    if (!q || q.length < 1) {
      return res.status(200).json({ success: true, items: [] });
    }

    const request = pool.request();
    request.input('searchTerm', sql.VarChar(100), `%${q}%`);
    request.input('exactTerm', sql.VarChar(50), q);

    const result = await request.query(`
      SELECT TOP 25
        RTRIM(LTRIM(InventoryCode)) AS InventoryCode,
        RTRIM(LTRIM(Description)) AS Description,
        ISNULL(SellingPrice, 0) AS SellingPrice,
        ISNULL(RetailPrice, 0) AS RetailPrice,
        RTRIM(LTRIM(ISNULL(UOM, 'PCS'))) AS UOM,
        RTRIM(LTRIM(ISNULL(DepartmentCode, ''))) AS DepartmentCode,
        ISNULL(OpenItem, 0) AS OpenItem,
        ISNULL(SalesmanRequired, 0) AS SalesmanRequired
      FROM tblInventory
      WHERE InActive = 0 AND Discontinued = 0
        AND (
          Description LIKE @searchTerm 
          OR UPPER(RTRIM(LTRIM(InventoryCode))) = UPPER(@exactTerm)
          OR InventoryCode LIKE @searchTerm
        )
      ORDER BY 
        CASE WHEN UPPER(RTRIM(LTRIM(InventoryCode))) = UPPER(@exactTerm) THEN 0
             WHEN Description LIKE @exactTerm + '%' THEN 1
             ELSE 2 END,
        Description
    `);

    return res.status(200).json({
      success: true,
      count: result.recordset.length,
      items: result.recordset,
    });
  } catch (err) {
    console.error('❌ [DESC SEARCH ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ------------------------------------------------------------------------------
// POST /api/inventory/validate-salesman
// Validates salesman code against tblInvSalesMan and tblMaSalesMan
// ------------------------------------------------------------------------------
router.post('/validate-salesman', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'Database unavailable' });

    const { salesmanCode } = req.body;
    if (!salesmanCode || !String(salesmanCode).trim()) {
      return res.status(400).json({ success: false, message: 'Salesman code required' });
    }

    const posItemService = require('../services/posItemService');
    const sm = await posItemService.validateSalesman(pool, salesmanCode);

    if (sm) {
      return res.status(200).json({
        success: true,
        isValid: true,
        salesman: sm,
      });
    } else {
      return res.status(404).json({
        success: false,
        isValid: false,
        message: 'Please check the sales man code. Not found in master.',
      });
    }
  } catch (err) {
    console.error('❌ [SALESMAN VALIDATE ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});


// ------------------------------------------------------------------------------
// POST /api/inventory/direct-sku
// Direct SKU Code Validation and tblTempSales Insertion (Strict matching against tblInventory)
// Requirements:
// 1. Matches entered SKU against tblInventory.InventoryCode only (no description, no barcode mapping).
// 2. Retrieves complete inventory record (Description, RetailPrice, UOM, DepartmentCode, CategoryCode, BrandCode, etc.).
// 3. Validates InActive, Discontinued, BCRS Deposit, and Zero Price rules.
// 4. Retrieves available stock (QOH) via getItemStock.
// 5. Inserts or increments the item in tblTempSales directly within the database.
// 6. Returns the updated cart items and summary for instant frontend refresh.
// ------------------------------------------------------------------------------
router.post('/direct-sku', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'Database is currently unreachable.' });

    const {
      skuCode,
      terminalCode,
      qty = 1,
      disc = 0,
      overridePrice,
      overrideDesc,
      specialPriceChoice,
      qtyInBaseUnits = false,
      salesmanCode,
      cashierId,
      locationCode = '',
    } = req.body;

    const trimmedSku = String(skuCode || '').trim();
    if (!trimmedSku) {
      return res.status(400).json({ success: false, message: 'SKU Code is required.' });
    }

    const termCode = String(terminalCode || '').trim();
    if (!termCode) {
      return res.status(400).json({ success: false, message: 'TerminalCode is required.' });
    }

    const billingConfig = await loadCompanyBillingConfig(pool);
    const parsedInitialQty = !isNaN(Number(qty)) && Number(qty) !== 0 ? Number(qty) : 1;
    const discNum = Number(disc) >= 0 ? Number(disc) : 0;

    // Step 2: Full VB.NET barcode / qty-prefix / weighing-scale / carton / SKU resolution
    const { code: unprefixCode, qty: prefixedQty } = posItemService.parseQtyPrefix(trimmedSku, parsedInitialQty);
    const allowScale = configService.get('ALLOWWEIGHINSCALE') !== '0';
    const scaleRes = posItemService.parseWeighingScaleBarcode(unprefixCode, allowScale);
    const resolveRes = await posItemService.resolveInventoryCode(pool, scaleRes.code);
    if (resolveRes.errorCode) return res.status(400).json({ success: false, ...resolveRes });

    if (!resolveRes.resolvedCode) {
      return res.status(404).json({
        success: false,
        errorCode: 'ITEM_NOT_FOUND',
        message: 'Invalid SKU Code. Item not found in Inventory.',
      });
    }

    // JAVITH 21-12-2026,SuMu: Reuse this request's master. Cartons keep the existing post-conversion master lookup.
    const item = resolveRes.master ?? await posItemService.getInventoryMaster(pool, resolveRes.resolvedCode);
    // Keep the same inactive, discontinued and BCRS restrictions on direct entry.
    const eligibility = posItemService.getItemEligibilityError(item);
    if (eligibility) return res.status(eligibility.status).json({ success: false, ...eligibility });

    // Resolve terminal LocationCode from DB (tblmaTerminal / tblMaCompany) if not provided
    const loc = await getDbLocationCode(pool, termCode, locationCode, { preferTerminal: true });
    if (!loc) return res.status(400).json({ success: false, message: 'Stock location could not be resolved for this terminal.' });

    // JAVITH 21-12-2026,SuMu: Check voucher vs normal item mixing.
    const isVoucher = Boolean(item.IsVoucherItem);
    const cartCheckReq = pool.request();
    cartCheckReq.input('term', sql.VarChar(20), termCode);
    const existingCartMeta = await cartCheckReq.query(`
      SELECT TOP 1 ISNULL(inv.IsVoucherItem, 0) AS IsVoucherItem
      FROM tblTempSales ts
      LEFT JOIN tblInventory inv ON UPPER(RTRIM(LTRIM(ts.InventoryCode))) = UPPER(RTRIM(LTRIM(inv.InventoryCode)))
      WHERE UPPER(RTRIM(LTRIM(ts.TerminalCode))) = UPPER(@term)
    `);
    if (existingCartMeta.recordset.length > 0) {
      const cartHasVoucher = Boolean(existingCartMeta.recordset[0].IsVoucherItem);
      if (cartHasVoucher !== isVoucher) {
        return res.status(400).json({
          success: false,
          errorCode: 'VOUCHER_MIX_NOT_ALLOWED',
          message: 'System does not allow to mix Normal item with Voucher item!',
        });
      }
    }

    const displayDesc = (overrideDesc && String(overrideDesc).trim())
      || posItemService.resolveEffectiveDisplayDesc(item, billingConfig);

    // Determine effective base price
    let baseUnitPrice = deliveryRate(req.body, item, resolveRes, scaleRes) ?? (Number(item.RetailPrice ?? item.SellingPrice) || 0);
    if (resolveRes.isCarton) {
      baseUnitPrice = resolveRes.unitPriceFromCarton;
    }

    // JAVITH 21-12-2026,SuMu: Chilled / Special item prompt.
    if (overridePrice === undefined && !scaleRes.isScale && !resolveRes.isCarton && Boolean(item.Chilled) && Number(item.ChilledPrice || 0) > 0) {
      if (specialPriceChoice === 'special') {
        baseUnitPrice = Number(item.ChilledPrice);
      } else if (specialPriceChoice === 'original') {
        baseUnitPrice = Number(item.RetailPrice !== null && item.RetailPrice !== undefined ? item.RetailPrice : item.SellingPrice) || 0;
      } else {
        const qohForPrompt = await posItemService.getItemStock(pool, item.InventoryCode, loc);
        return res.status(200).json({
          success: true,
          requiresSpecialPricePrompt: true,
          item: {
            InventoryCode: item.InventoryCode,
            Description: displayDesc,
            RetailPrice: baseUnitPrice,
            ChilledPrice: Number(item.ChilledPrice || 0),
            Price: baseUnitPrice,
            UOM: item.UOM || 'PCS',
            Qty: prefixedQty,
            Stock: qohForPrompt,
            IsFixedPrice: Boolean(item.IsFixedPrice),
          },
          message: `Special Price $${Number(item.ChilledPrice || 0).toFixed(2)} / Original Price $${baseUnitPrice.toFixed(2)}`,
        });
      }
    }

    // JAVITH 19-12-2026,SuMu: Keep sticker pricing and carton conversion. Wait for a live or manual weight before saving KG items.
    const liveWeight = await readInventoryWeight(req.body.readScale, item, trimmedSku, unprefixCode, resolveRes, scaleRes);
    const qoh = await posItemService.getItemStock(pool, item.InventoryCode, loc);
    if (liveWeight && !liveWeight.weight) {
      return res.json(pendingWeightResponse(item, displayDesc, baseUnitPrice, qoh, liveWeight.message));
    }

    const rawQtyBeforeScale = resolveRes.isCarton && !qtyInBaseUnits
      ? prefixedQty * resolveRes.cartonQty
      : (liveWeight?.weight ? liveWeight.weight * Math.sign(prefixedQty) : prefixedQty);
    const scaleCalc = posItemService.computeScalePricing(scaleRes, rawQtyBeforeScale, baseUnitPrice);
    const uomNorm = posItemService.normalizeQuantityByUOM(scaleCalc.qty, item.UOM || 'PCS');

    if (uomNorm.decimalRejected || (resolveRes.isCarton && Math.abs(rawQtyBeforeScale - uomNorm.qty) > 0.00005)) {
      return res.status(400).json({
        success: false,
        errorCode: 'DECIMAL_QTY_NOT_ALLOWED',
        message: 'Decimal Quantity Not Allowed For This Item.',
      });
    }

    const qtyNum = scaleRes.isScale ? scaleCalc.qty : uomNorm.qty;
    // Keep the base-unit stock quantity and identify carton lines separately so a two-decimal display price does not change the carton total.
    const effectiveItemType = resolveRes.isCarton ? 'CARTON' : scaleCalc.itemType;
    const hasOverridePrice = overridePrice !== undefined && overridePrice !== null && Number(overridePrice) > 0;
    const retailPrice = hasOverridePrice
      ? Number(overridePrice)
      : (scaleRes.isScale ? scaleCalc.unitPrice : baseUnitPrice);
    // JAVITH 19-12-2026,SuMu: Keep chilled, carton and sticker pricing. Enforce the cashier limit on manual reductions.
    if (hasOverridePrice && retailPrice < baseUnitPrice) {
      const limits = await loadCashierLimits(pool, req, termCode);
      if (!limits) return res.status(401).json({ success: false, message: 'Sign in at this terminal to change prices.' });
      const floor = minimumPrice(baseUnitPrice, limits.maxPriceChangeAllowed);
      if (retailPrice < floor) {
        return res.status(400).json({ success: false, message: `Cashier price change limit exceeded. Minimum price: $${floor.toFixed(2)}.` });
      }
    }
    // JAVITH 11-12-2026,SuMu: When Price Change (overridePrice) lowers price below baseUnitPrice, record (baseUnitPrice - retailPrice) * qty as Discount without double-subtracting from Amount.
    const isPriceChangeDiscount = hasOverridePrice && baseUnitPrice > retailPrice;
    const effectiveDiscNum = isPriceChangeDiscount
      ? parseFloat(((baseUnitPrice - retailPrice) * qtyNum).toFixed(2))
      : discNum;
    const allowZero = Boolean(item.AllowZeroPrice);

    const isOpenItem = Boolean(item.OpenItem);
    // JAVITH 17-12-2026,SuMu: Prompt for Price (move cursor to Price column) when tblInventory.OpenItem = 1 or retailPrice <= 0.
    // JAVITH 22-12-2026,SuMu: Reuse the open-item prompt for F11. Only the confirmed price goes through stock validation and cart writes.
    if ((retailPrice <= 0 && !allowZero) || ((isOpenItem || req.body.previewPriceChange === true) && !hasOverridePrice)) {
      return res.status(200).json({
        success: true,
        requiresPricePrompt: true,
        item: {
          InventoryCode: item.InventoryCode,
          Description: displayDesc,
          Price: retailPrice,
          SellingPrice: retailPrice,
          RetailPrice: retailPrice,
          Stock: qoh !== undefined ? qoh : 0,
          QOH: qoh !== undefined ? qoh : 0,
          Qty: qtyNum,
          CartonBarcode: resolveRes.cartonBarcode,
          UOM: item.UOM || 'PCS',
          IsFixedPrice: Boolean(item.IsFixedPrice),
        },
        message: 'Please enter quantity and price for this item.',
      });
    }

    // Negative stock validation when ALLOWNEGATIVESTOCK = 0 and item AllowNegativeStock = 0
    if (!billingConfig.allowNegativeStock && !Boolean(item.AllowNegativeStock) && qtyNum > 0) {
      const existingQty = await posItemService.getCartItemQuantity(pool, termCode, item.InventoryCode);
      if (existingQty + qtyNum > qoh) {
        return res.status(400).json({
          success: false,
          errorCode: 'NEGATIVE_STOCK_NOT_ALLOWED',
          message: `Negative stock not allowed for ${displayDesc}. Available stock: ${qoh}`,
        });
      }
    }

    // Determine Salesman column value
    let effectiveSalesman = (salesmanCode && String(salesmanCode).trim()) || '';

    if (!effectiveSalesman || (loc && effectiveSalesman.toUpperCase() === loc.toUpperCase())) {
      const salesmanResolution = await resolveSalesmanValue(pool, {
        inventoryCode: item.InventoryCode,
        departmentCode: item.DepartmentCode,
        itemSalesmanRequired: item.SalesmanRequired,
        cashierId: cashierId || '',
        terminalCode: termCode,
        locationCode: loc,
      });
      effectiveSalesman = salesmanResolution.salesman;
    }

    // Step 4: Insert / update into tblTempSales
    const invCode = String(item.InventoryCode).trim();
    const lineDesc = displayDesc;
    const effectivePromoName = trimmedSku || invCode;
    const gstPerc = resolveItemGstPrec(item, billingConfig);

    // JAVITH 21-12-2026,SuMu: Keep subAddtoGrid merge criteria for the current cart:
    // Merge only when NOT weighing scale (ItemType <> '1' and UOM <> 'KG'), same code, same desc, same price, and same sign
    let existing = { recordset: [] };
    if (effectiveItemType === 'NORMAL' && String(item.UOM || '').trim().toUpperCase() !== 'KG') {
      const checkReq = pool.request();
      checkReq.input('term', sql.VarChar(20), termCode);
      checkReq.input('code', sql.VarChar(50), invCode);
      checkReq.input('desc', sql.VarChar(200), lineDesc);
      checkReq.input('price', sql.Decimal(18, 2), parseFloat(retailPrice.toFixed(2)));
      checkReq.input('isNegative', sql.Bit, qtyNum < 0 ? 1 : 0);
      existing = await checkReq.query(`
        SELECT TOP 1 TempID, Qty, Discount, Price, Charge, NetDiscount
        FROM tblTempSales
        WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term)
          AND UPPER(RTRIM(LTRIM(InventoryCode))) = UPPER(@code)
          AND UPPER(RTRIM(LTRIM(ISNULL(Description, '')))) = UPPER(@desc)
          AND ABS(CASE WHEN ISNULL(Charge, 0) > 0 THEN Charge ELSE ISNULL(Price, 0) END - @price) < 0.01
          AND RTRIM(LTRIM(ISNULL(ItemType, 'NORMAL'))) NOT IN ('1', 'BCRS', 'CARTON')
          AND ((@isNegative = 1 AND Qty < 0) OR (@isNegative = 0 AND Qty > 0))
        ORDER BY TempID DESC
      `);
    }

    if (existing.recordset.length > 0) {
      const existingRow = existing.recordset[0];
      const newQty = Number(existingRow.Qty) + qtyNum;
      if (newQty === 0) {
        const delZeroReq = pool.request();
        delZeroReq.input('tempId', sql.Int, existingRow.TempID);
        await delZeroReq.query('DELETE FROM tblTempSales WHERE TempID = @tempId');
      } else {
        // JAVITH 11-12-2026,SuMu: When Price Change (overridePrice) is active on existing row, update Price/Discount/Amount without double-discounting.
        const effectivePrice = isPriceChangeDiscount
          ? retailPrice
          : (Number(existingRow.Charge) > 0 ? Number(existingRow.Charge) : (Number(existingRow.Price) || retailPrice));
        const totalDisc = isPriceChangeDiscount
          ? parseFloat(((baseUnitPrice - retailPrice) * newQty).toFixed(2))
          : Number(existingRow.Discount) + discNum;
        const lineTotal = isPriceChangeDiscount
          ? parseFloat((newQty * retailPrice).toFixed(2))
          : parseFloat((newQty * effectivePrice - totalDisc).toFixed(2));
        const gstAmount = parseFloat(
          calculateLineGst({
            netAmount: lineTotal,
            gstPrec: gstPerc,
            gstType: billingConfig.gstType,
            nonTaxItem: Boolean(item.NonTaxItem),
          }).toFixed(2)
        );

        const updateReq = pool.request();
        updateReq.input('tempId', sql.Int, existingRow.TempID);
        updateReq.input('qty', sql.Decimal(18, 4), newQty);
        updateReq.input('disc', sql.Decimal(18, 2), totalDisc);
        updateReq.input('netDisc', sql.Decimal(18, 2), totalDisc);
        updateReq.input('amount', sql.Decimal(18, 2), lineTotal);
        updateReq.input('gst', sql.Decimal(18, 2), gstAmount);
        updateReq.input('gstPrec', sql.Decimal(18, 2), gstPerc);
        updateReq.input('promoName', sql.VarChar(100), effectivePromoName.slice(0, 100));

        await updateReq.query(`
          UPDATE tblTempSales
          SET Qty = @qty,
              Discount = @disc,
              NetDiscount = @netDisc,
              Amount = @amount,
              GST = @gst,
              GstPrec = @gstPrec,
              PromoName = @promoName
          WHERE TempID = @tempId
        `);
      }

      if (Boolean(item.WebInfo)) {
        await syncBcrsDepositForParent(pool, {
          terminalCode: termCode,
          parentCode: invCode,
          parentQty: newQty,
          salesman: effectiveSalesman,
          billingConfig,
        });
      }
    } else {
      const grossLine = (effectiveItemType === '1' && scaleCalc.fixedAmount !== null)
        ? scaleCalc.fixedAmount
        : (qtyNum * retailPrice);
      const lineTotal = isPriceChangeDiscount
        ? parseFloat(grossLine.toFixed(2))
        : parseFloat((grossLine - effectiveDiscNum).toFixed(2));
      const gstAmount = parseFloat(
        calculateLineGst({
          netAmount: lineTotal,
          gstPrec: gstPerc,
          gstType: billingConfig.gstType,
          nonTaxItem: Boolean(item.NonTaxItem),
        }).toFixed(2)
      );
      const chargeCol = (effectiveItemType === '1' && scaleCalc.fixedAmount !== null)
        ? scaleCalc.fixedAmount
        : retailPrice;

      const insertReq = pool.request();
      insertReq.input('term', sql.VarChar(20), termCode);
      insertReq.input('code', sql.VarChar(50), invCode);
      insertReq.input('desc', sql.VarChar(200), lineDesc.slice(0, 200));
      insertReq.input('qty', sql.Decimal(18, 4), qtyNum);
      insertReq.input('dept', sql.VarChar(50), String(item.DepartmentCode || '').trim());
      insertReq.input('brand', sql.VarChar(50), String(item.BrandCode || '').trim());
      insertReq.input('cat', sql.VarChar(50), String(item.CategoryCode || '').trim());
      insertReq.input('avgCost', sql.Decimal(18, 2), Number(item.AverageCost || 0));
      // JAVITH 21-12-2026,SuMu: Keep Price Change line semantics (frmPos1.vb subAddtoGrid): when Price Change lowers retailPrice < baseUnitPrice, keep Price = baseUnitPrice, Charge = retailPrice, Discount = (baseUnitPrice - retailPrice) * qty, Amount = retailPrice * qty.
      insertReq.input('price', sql.Decimal(18, 2), parseFloat((isPriceChangeDiscount ? baseUnitPrice : retailPrice).toFixed(2)));
      insertReq.input('charge', sql.Decimal(18, 4), chargeCol);
      insertReq.input('disc', sql.Decimal(18, 2), effectiveDiscNum);
      insertReq.input('netDisc', sql.Decimal(18, 2), effectiveDiscNum);
      insertReq.input('gstPrec', sql.Decimal(18, 2), gstPerc);
      insertReq.input('gst', sql.Decimal(18, 2), gstAmount);
      insertReq.input('amount', sql.Decimal(18, 2), lineTotal);
      insertReq.input('salesman', sql.VarChar(20), effectiveSalesman.slice(0, 20));
      insertReq.input('promoName', sql.VarChar(100), effectivePromoName.slice(0, 100));
      insertReq.input('memDisc', sql.Decimal(18, 2), 0);
      insertReq.input('itemType', sql.VarChar(50), effectiveItemType);
      insertReq.input('memName', sql.VarChar(100), '');

      await insertReq.query(`
        INSERT INTO tblTempSales (
          TerminalCode, InventoryCode, Description, Qty, Department, Brand, Category,
          AverageCost, Price, Charge, Discount, NetDiscount, GstPrec, GST, Amount,
          Salesman, PromoName, MemDiscount, ItemType, MemName
        )
        VALUES (
          @term, @code, @desc, @qty, @dept, @brand, @cat,
          @avgCost, @price, @charge, @disc, @netDisc, @gstPrec, @gst, @amount,
          @salesman, @promoName, @memDisc, @itemType, @memName
        )
      `);

      if (Boolean(item.WebInfo)) {
        await syncBcrsDepositForParent(pool, {
          terminalCode: termCode,
          parentCode: invCode,
          parentQty: qtyNum,
          salesman: effectiveSalesman,
          billingConfig,
        });
      }
    }

    // Step 5: Recalculate promotions & sync tblTempSales + tblTempSalesSummary
    const { cartItems, summary } = await recalculateAndSyncTempCart(pool, termCode, { locationCode: loc });

    return res.status(200).json({
      success: true,
      message: 'Item inserted into tblTempSales successfully.',
      item: {
        InventoryCode: invCode,
        Description: lineDesc,
        RetailPrice: retailPrice,
        SellingPrice: Number(item.SellingPrice) || retailPrice,
        Price: retailPrice,
        UOM: item.UOM || 'PCS',
        Stock: qoh,
        Qty: qtyNum,
        Salesman: effectiveSalesman,
        WebInfo: Boolean(item.WebInfo),
        NonTaxItem: Boolean(item.NonTaxItem),
        OutputTax: gstPerc,
        IsScale: scaleRes.isScale,
        ItemType: effectiveItemType,
        CartonBarcode: resolveRes.cartonBarcode,
      },
      salesman: effectiveSalesman,
      cartItems,
      summary,
      billingConfig,
    });
  } catch (err) {
    console.error('❌ [DIRECT SKU ERROR]:', err.message);
    return res.status(500).json({ success: false, message: 'Direct SKU processing failed: ' + err.message });
  }
});

module.exports = router;
