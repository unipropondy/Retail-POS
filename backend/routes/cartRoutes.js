// ==============================================================================
// Project: Supermarket Retail POS
// Module: Temporary Sales Cart (tblTempSales)
// File: routes/cartRoutes.js
// Description: Manages uncommitted live cart sessions isolated dynamically by TerminalCode.
//              Provides zero data loss on refresh, hold, or reconnect.
//              Also manages the exact VB.NET Delete Item workflow (subVoidItem):
//              - Disallows deletion of BCRS DEPOSIT
//              - Saves deleted item details into tblPosSalesDetailCLEAR via sp_SalesDetailClear
//              - Deletes the item from tblTempSales
//              - Deletes the item from tblDisplaySales (Dual Display)
//              - Recalculates and refreshes tblTempSalesSummary
//              - Executed inside a single ACID SQL Transaction
// ==============================================================================

const express = require('express');
const router = express.Router();
const { sql, getPool } = require('../config/db');
const { resolveSalesmanValue } = require('../services/salesmanService');
const { loadCompanyBillingConfig } = require('../services/paramService');
const {
  computePosSummary,
  resolveItemGstPrec,
  calculateLineGst,
} = require('../services/billingCalcService');
const posItemService = require('../services/posItemService');
const {
  fetchRawTempSalesCart,
  fetchTempSalesSummary,
  syncBcrsDepositForParent,
  saveTempSalesSummary,
  recalculateAndSyncTempCart,
} = require('../services/tempCartSyncService');

// Helper to normalize terminal code passed from the client session
const getCleanTerminalCode = (code) => {
  if (!code || typeof code !== 'string') return '';
  return code.trim();
};

// ------------------------------------------------------------------------------
// GET /api/cart/temp-sales
// Fetches active cart for a specific terminal from tblTempSales
// ------------------------------------------------------------------------------
router.get('/temp-sales', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) {
      return res.status(503).json({
        success: false,
        message: 'Database is currently unreachable.',
      });
    }

    const terminalCode = getCleanTerminalCode(req.query.terminalCode);
    if (!terminalCode) {
      return res.status(400).json({ success: false, message: 'terminalCode query parameter is required' });
    }

    const billingConfig = await loadCompanyBillingConfig(pool);
    const cartItems = await fetchRawTempSalesCart(pool, terminalCode, billingConfig);
    let summary = await fetchTempSalesSummary(pool, terminalCode);
    if (!summary && cartItems.length > 0) {
      summary = computePosSummary(cartItems, 0, billingConfig);
    }

    return res.status(200).json({
      success: true,
      terminalCode,
      count: cartItems.length,
      items: cartItems,
      summary,
      billingConfig,
    });
  } catch (error) {
    console.error('❌ [CART ERROR] Failed to fetch tblTempSales:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch cart: ' + error.message,
    });
  }
});

// ------------------------------------------------------------------------------
// POST /api/cart/temp-sales/add
// Adds an item to tblTempSales or increments quantity if it exists
// ------------------------------------------------------------------------------
router.post('/temp-sales/add', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) {
      return res.status(503).json({
        success: false,
        message: 'Database is currently unreachable.',
      });
    }

    const {
      terminalCode,
      inventoryCode,
      qty = 1,
      disc = 0,
      overridePrice,
      promoName,
      salesman,
      description,
      uom,
      isScale = false,
      fixedAmount = null,
    } = req.body;

    const termCode = getCleanTerminalCode(terminalCode);
    if (!termCode) {
      return res.status(400).json({ success: false, message: 'terminalCode is required' });
    }
    if (!inventoryCode) {
      return res.status(400).json({ success: false, message: 'inventoryCode is required' });
    }

    const invCode = String(inventoryCode).trim();
    const discNum = Number(disc) || 0;
    const effectivePromoName = String(promoName || invCode).trim();
    const billingConfig = await loadCompanyBillingConfig(pool);

    // 1. Fetch item master info from tblInventory
    const itemReq = pool.request();
    itemReq.input('code', sql.VarChar(50), invCode);
    const itemRes = await itemReq.query(`
      SELECT 
        RTRIM(LTRIM(InventoryCode)) AS InventoryCode,
        RTRIM(LTRIM(Description)) AS Description,
        RTRIM(LTRIM(ISNULL(ShortDescription, ''))) AS ShortDescription,
        ISNULL(SellingPrice, 0) AS SellingPrice,
        ISNULL(RetailPrice, 0) AS RetailPrice,
        RTRIM(LTRIM(ISNULL(UOM, 'PCS'))) AS UOM,
        RTRIM(LTRIM(ISNULL(DepartmentCode, ''))) AS Department,
        RTRIM(LTRIM(ISNULL(BrandCode, ''))) AS Brand,
        RTRIM(LTRIM(ISNULL(CategoryCode, ''))) AS Category,
        ISNULL(AverageCost, 0) AS AverageCost,
        ISNULL(OutputTax, 0) AS OutputTax,
        ISNULL(NonTaxItem, 0) AS NonTaxItem,
        ISNULL(WebInfo, 0) AS WebInfo,
        ISNULL(AllowNegativeStock, 0) AS AllowNegativeStock,
        ISNULL(IsVoucherItem, 0) AS IsVoucherItem,
        ISNULL(SalesmanRequired, 0) AS SalesmanRequired
      FROM tblInventory
      WHERE UPPER(RTRIM(LTRIM(InventoryCode))) = UPPER(@code)
    `);

    if (itemRes.recordset.length === 0) {
      return res.status(404).json({ success: false, message: `Item [${invCode}] not found in inventory` });
    }

    const item = itemRes.recordset[0];
    if (String(item.Description || '').toUpperCase() === 'BCRS DEPOSIT') {
      return res.status(400).json({ success: false, message: 'This Item is for BCRS Deposit. Unable to Scan directly.' });
    }

    const effectiveUom = uom || item.UOM || 'PCS';
    const uomNorm = posItemService.normalizeQuantityByUOM(qty, effectiveUom);
    if (uomNorm.decimalRejected) {
      return res.status(400).json({ success: false, message: 'Decimal Quantity Not Allowed For This Item.' });
    }
    const qtyNum = uomNorm.qty;
    const unitPrice = overridePrice !== undefined && overridePrice !== null
      ? Number(overridePrice)
      : Number(item.RetailPrice || item.SellingPrice || 0);
    const displayDesc = (description && String(description).trim())
      || posItemService.resolveEffectiveDisplayDesc(item, billingConfig);
    const gstPerc = resolveItemGstPrec(item, billingConfig);
    const itemTypeFlag = isScale ? '1' : 'NORMAL';

    // Voucher mixing check
    const isVoucher = Boolean(item.IsVoucherItem);
    const vReq = pool.request();
    vReq.input('term', sql.VarChar(20), termCode);
    const vRes = await vReq.query(`
      SELECT TOP 1 ISNULL(inv.IsVoucherItem, 0) AS IsVoucherItem
      FROM tblTempSales ts
      LEFT JOIN tblInventory inv ON UPPER(RTRIM(LTRIM(ts.InventoryCode))) = UPPER(RTRIM(LTRIM(inv.InventoryCode)))
      WHERE UPPER(RTRIM(LTRIM(ts.TerminalCode))) = UPPER(@term)
    `);
    if (vRes.recordset.length > 0 && Boolean(vRes.recordset[0].IsVoucherItem) !== isVoucher) {
      return res.status(400).json({ success: false, message: 'System does not allow to mix Normal item with Voucher item!' });
    }

    // Negative stock validation when ALLOWNEGATIVESTOCK = 0 and item AllowNegativeStock = 0
    if (!billingConfig.allowNegativeStock && !Boolean(item.AllowNegativeStock) && qtyNum > 0) {
      const qoh = await posItemService.getItemStock(pool, item.InventoryCode, billingConfig.locationCode);
      const sReq = pool.request();
      sReq.input('term', sql.VarChar(20), termCode);
      sReq.input('code', sql.VarChar(50), invCode);
      const sRes = await sReq.query(`
        SELECT ISNULL(SUM(Qty), 0) AS InCartQty
        FROM tblTempSales
        WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term)
          AND UPPER(RTRIM(LTRIM(InventoryCode))) = UPPER(@code)
      `);
      const existingQty = Number(sRes.recordset?.[0]?.InCartQty || 0);
      if (existingQty + qtyNum > qoh) {
        return res.status(400).json({ success: false, message: `Negative stock not allowed for ${displayDesc}. Available stock: ${qoh}` });
      }
    }

    // 2. Check if matching row exists (exact code, desc, price, sign, non-scale, non-KG)
    let existing = { recordset: [] };
    if (itemTypeFlag !== '1' && String(effectiveUom).trim().toUpperCase() !== 'KG') {
      const checkReq = pool.request();
      checkReq.input('term', sql.VarChar(20), termCode);
      checkReq.input('code', sql.VarChar(50), invCode);
      checkReq.input('desc', sql.VarChar(200), displayDesc);
      checkReq.input('price', sql.Decimal(18, 2), parseFloat(unitPrice.toFixed(2)));
      checkReq.input('isNegative', sql.Bit, qtyNum < 0 ? 1 : 0);
      existing = await checkReq.query(`
        SELECT TOP 1 TempID, Qty, Discount, Price, Charge, NetDiscount
        FROM tblTempSales
        WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term)
          AND UPPER(RTRIM(LTRIM(InventoryCode))) = UPPER(@code)
          AND UPPER(RTRIM(LTRIM(ISNULL(Description, '')))) = UPPER(@desc)
          AND ABS(ISNULL(Price, 0) - @price) < 0.01
          AND RTRIM(LTRIM(ISNULL(ItemType, 'NORMAL'))) NOT IN ('1', 'BCRS')
          AND ((@isNegative = 1 AND Qty < 0) OR (@isNegative = 0 AND Qty > 0))
        ORDER BY TempID DESC
      `);
    }

    let actionType = 'inserted';
    let targetTempId = null;
    let finalRowQty = qtyNum;
    let finalLineTotal = 0;

    if (existing.recordset.length > 0) {
      actionType = 'incremented';
      const existingRow = existing.recordset[0];
      targetTempId = existingRow.TempID;
      finalRowQty = Number(existingRow.Qty) + qtyNum;

      if (finalRowQty === 0) {
        const delZero = pool.request();
        delZero.input('tempId', sql.Int, existingRow.TempID);
        await delZero.query('DELETE FROM tblTempSales WHERE TempID = @tempId');
        actionType = 'deleted';
      } else {
        const effectivePrice = Number(existingRow.Charge) > 0 ? Number(existingRow.Charge) : (Number(existingRow.Price) || unitPrice);
        const totalDisc = Number(existingRow.Discount) + discNum;
        finalLineTotal = parseFloat((finalRowQty * effectivePrice - totalDisc).toFixed(2));
        const gstAmount = parseFloat(
          calculateLineGst({
            netAmount: finalLineTotal,
            gstPrec: gstPerc,
            gstType: billingConfig.gstType,
            nonTaxItem: Boolean(item.NonTaxItem),
          }).toFixed(2)
        );

        const updateReq = pool.request();
        updateReq.input('tempId', sql.Int, existingRow.TempID);
        updateReq.input('qty', sql.Decimal(18, 4), finalRowQty);
        updateReq.input('disc', sql.Decimal(18, 2), totalDisc);
        updateReq.input('netDisc', sql.Decimal(18, 2), totalDisc);
        updateReq.input('amount', sql.Decimal(18, 2), finalLineTotal);
        updateReq.input('gst', sql.Decimal(18, 2), gstAmount);
        updateReq.input('gstPrec', sql.Decimal(18, 2), gstPerc);
        updateReq.input('promoName', sql.VarChar(100), effectivePromoName.slice(0, 100));
        const updateSalesman = (salesman && String(salesman).trim()) || '';
        updateReq.input('salesman', sql.VarChar(20), updateSalesman);

        await updateReq.query(`
          UPDATE tblTempSales
          SET Qty = @qty,
              Discount = @disc,
              NetDiscount = @netDisc,
              Amount = @amount,
              GST = @gst,
              GstPrec = @gstPrec,
              PromoName = @promoName,
              Salesman = CASE WHEN @salesman <> '' THEN @salesman ELSE Salesman END
          WHERE TempID = @tempId
        `);
      }

      if (Boolean(item.WebInfo)) {
        await syncBcrsDepositForParent(pool, {
          terminalCode: termCode,
          parentCode: invCode,
          parentQty: finalRowQty,
          salesman: salesman || '',
          billingConfig,
        });
      }
    } else {
      const grossLine = (itemTypeFlag === '1' && fixedAmount !== null && fixedAmount !== undefined)
        ? Number(fixedAmount)
        : (qtyNum * unitPrice);
      finalLineTotal = parseFloat((grossLine - discNum).toFixed(2));
      const gstAmount = parseFloat(
        calculateLineGst({
          netAmount: finalLineTotal,
          gstPrec: gstPerc,
          gstType: billingConfig.gstType,
          nonTaxItem: Boolean(item.NonTaxItem),
        }).toFixed(2)
      );
      const chargeCol = (itemTypeFlag === '1' && fixedAmount !== null && fixedAmount !== undefined)
        ? Number(fixedAmount)
        : unitPrice;

      let effectiveSalesman = (salesman && String(salesman).trim()) || '';
      if (!effectiveSalesman) {
        const salesmanResolution = await resolveSalesmanValue(pool, {
          inventoryCode: invCode,
          departmentCode: item.Department,
          itemSalesmanRequired: item.SalesmanRequired,
          cashierId: '',
          terminalCode: termCode,
        });
        effectiveSalesman = salesmanResolution.salesman;
      }

      const insertReq = pool.request();
      insertReq.input('term', sql.VarChar(20), termCode);
      insertReq.input('code', sql.VarChar(50), invCode);
      insertReq.input('desc', sql.VarChar(200), displayDesc.slice(0, 200));
      insertReq.input('qty', sql.Decimal(18, 4), qtyNum);
      insertReq.input('dept', sql.VarChar(50), item.Department);
      insertReq.input('brand', sql.VarChar(50), item.Brand);
      insertReq.input('cat', sql.VarChar(50), item.Category);
      insertReq.input('avgCost', sql.Decimal(18, 2), Number(item.AverageCost || 0));
      insertReq.input('price', sql.Decimal(18, 2), parseFloat(unitPrice.toFixed(2)));
      insertReq.input('charge', sql.Decimal(18, 4), chargeCol);
      insertReq.input('disc', sql.Decimal(18, 2), discNum);
      insertReq.input('netDisc', sql.Decimal(18, 2), discNum);
      insertReq.input('gstPrec', sql.Decimal(18, 2), gstPerc);
      insertReq.input('gst', sql.Decimal(18, 2), gstAmount);
      insertReq.input('amount', sql.Decimal(18, 2), finalLineTotal);
      insertReq.input('salesman', sql.VarChar(20), effectiveSalesman.slice(0, 20));
      insertReq.input('promoName', sql.VarChar(100), effectivePromoName.slice(0, 100));
      insertReq.input('memDisc', sql.Decimal(18, 2), 0);
      insertReq.input('itemType', sql.VarChar(50), itemTypeFlag);
      insertReq.input('memName', sql.VarChar(100), '');

      const insertResult = await insertReq.query(`
        INSERT INTO tblTempSales (
          TerminalCode, InventoryCode, Description, Qty, Department, Brand, Category,
          AverageCost, Price, Charge, Discount, NetDiscount, GstPrec, GST, Amount,
          Salesman, PromoName, MemDiscount, ItemType, MemName
        )
        OUTPUT INSERTED.TempID
        VALUES (
          @term, @code, @desc, @qty, @dept, @brand, @cat,
          @avgCost, @price, @charge, @disc, @netDisc, @gstPrec, @gst, @amount,
          @salesman, @promoName, @memDisc, @itemType, @memName
        )
      `);
      targetTempId = insertResult.recordset[0]?.TempID;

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

    const { cartItems, summary } = await recalculateAndSyncTempCart(pool, termCode);

    return res.status(actionType === 'inserted' ? 201 : 200).json({
      success: true,
      action: actionType,
      tempId: targetTempId,
      qty: finalRowQty,
      amount: finalLineTotal,
      cartItems,
      summary,
      billingConfig,
    });
  } catch (error) {
    console.error('❌ [CART ERROR] Failed to add to tblTempSales:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Failed to add item to cart: ' + error.message,
    });
  }
});

// ------------------------------------------------------------------------------
// POST /api/cart/temp-sales/update-qty
// Updates quantity (+1 / -1 / specific) for an item by code or TempID
// ------------------------------------------------------------------------------
router.post('/temp-sales/update-qty', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'DB unreachable' });

    const { terminalCode, inventoryCode, delta, exactQty, tempId } = req.body;
    const termCode = getCleanTerminalCode(terminalCode);
    if (!termCode) return res.status(400).json({ success: false, message: 'terminalCode is required' });

    const invCode = String(inventoryCode || '').trim();
    const billingConfig = await loadCompanyBillingConfig(pool);

    const request = pool.request();
    request.input('term', sql.VarChar(20), termCode);

    let findQuery = `
      SELECT TOP 1
        ts.TempID, ts.InventoryCode, ts.Description, ts.Qty, ts.Price, ts.Charge,
        ts.Discount, ts.Amount, ts.GstPrec, ts.Salesman,
        RTRIM(LTRIM(ISNULL(ts.ItemType, 'NORMAL'))) AS ItemType,
        RTRIM(LTRIM(ISNULL(inv.UOM, 'PCS'))) AS UOM,
        ISNULL(inv.NonTaxItem, 0) AS NonTaxItem,
        ISNULL(inv.OutputTax, 0) AS OutputTax,
        ISNULL(inv.WebInfo, 0) AS WebInfo,
        ISNULL(inv.AllowNegativeStock, 0) AS AllowNegativeStock
      FROM tblTempSales ts
      LEFT JOIN tblInventory inv ON UPPER(RTRIM(LTRIM(ts.InventoryCode))) = UPPER(RTRIM(LTRIM(inv.InventoryCode)))
      WHERE UPPER(RTRIM(LTRIM(ts.TerminalCode))) = UPPER(@term)
    `;

    const parsedTempId = tempId !== undefined && tempId !== null ? parseInt(String(tempId), 10) : NaN;
    const isValidDbTempId = !isNaN(parsedTempId) && parsedTempId > 0 && parsedTempId < 2147483647;

    if (isValidDbTempId) {
      request.input('tempId', sql.Int, parsedTempId);
      findQuery += ` AND ts.TempID = @tempId`;
    } else if (invCode) {
      request.input('code', sql.VarChar(50), invCode);
      findQuery += ` AND UPPER(RTRIM(LTRIM(ts.InventoryCode))) = UPPER(@code) ORDER BY ts.TempID DESC`;
    } else {
      return res.status(400).json({ success: false, message: 'inventoryCode or tempId is required' });
    }

    const existing = await request.query(findQuery);

    if (existing.recordset.length === 0) {
      return res.status(404).json({ success: false, message: 'Item not in cart' });
    }

    const row = existing.recordset[0];
    if (String(row.ItemType || '').toUpperCase() === 'BCRS' || String(row.Description || '').trim().toUpperCase() === 'BCRS DEPOSIT') {
      return res.status(400).json({ success: false, message: 'Direct modification of BCRS DEPOSIT is not allowed.' });
    }

    const rawNextQty = exactQty !== undefined && exactQty !== null
      ? Number(exactQty)
      : Number(row.Qty) + Number(delta || 0);

    if (rawNextQty === 0) {
      const delReq = pool.request();
      delReq.input('tempId', sql.Int, row.TempID);
      await delReq.query(`DELETE FROM tblTempSales WHERE TempID = @tempId`);
      if (Boolean(row.WebInfo)) {
        await syncBcrsDepositForParent(pool, {
          terminalCode: termCode,
          parentCode: row.InventoryCode,
          parentQty: 0,
          salesman: row.Salesman || '',
          billingConfig,
        });
      }
      const { cartItems, summary } = await recalculateAndSyncTempCart(pool, termCode);
      return res.status(200).json({ success: true, action: 'deleted', deletedTempId: row.TempID, cartItems, summary, billingConfig });
    }

    const uomNorm = posItemService.normalizeQuantityByUOM(rawNextQty, row.UOM || 'PCS');
    if (uomNorm.decimalRejected) {
      return res.status(400).json({ success: false, message: 'Decimal Quantity Not Allowed For This Item.' });
    }
    const nextQty = uomNorm.qty;

    // Negative stock check on increase
    if (!billingConfig.allowNegativeStock && !Boolean(row.AllowNegativeStock) && nextQty > Number(row.Qty)) {
      const qoh = await posItemService.getItemStock(pool, row.InventoryCode, billingConfig.locationCode);
      if (nextQty > qoh) {
        return res.status(400).json({ success: false, message: `Negative stock not allowed for ${row.Description}. Available stock: ${qoh}` });
      }
    }

    const isScaleRow = String(row.ItemType || '').toUpperCase() === '1';
    const itemPrice = (!isScaleRow && Number(row.Charge) > 0) ? Number(row.Charge) : (Number(row.Price) || 0);
    const itemDisc = Number(row.Discount) || 0;
    const itemGstPrec = resolveItemGstPrec({ NonTaxItem: Boolean(row.NonTaxItem), OutputTax: row.OutputTax || row.GstPrec }, billingConfig);
    const baseAmount = nextQty < 0
      ? parseFloat((nextQty * itemPrice - itemDisc).toFixed(2))
      : Math.max(0, parseFloat((nextQty * itemPrice - itemDisc).toFixed(2)));
    const baseGst = parseFloat(
      calculateLineGst({
        netAmount: baseAmount,
        gstPrec: itemGstPrec,
        gstType: billingConfig.gstType,
        nonTaxItem: Boolean(row.NonTaxItem),
      }).toFixed(2)
    );

    const upReq = pool.request();
    upReq.input('tempId', sql.Int, row.TempID);
    upReq.input('qty', sql.Decimal(18, 4), nextQty);
    upReq.input('amt', sql.Decimal(18, 2), baseAmount);
    upReq.input('gstPrec', sql.Decimal(18, 2), itemGstPrec);
    upReq.input('gst', sql.Decimal(18, 2), baseGst);

    await upReq.query(`
      UPDATE tblTempSales
      SET Qty = @qty,
          Amount = @amt,
          GstPrec = @gstPrec,
          GST = @gst
      WHERE TempID = @tempId
    `);

    if (Boolean(row.WebInfo)) {
      await syncBcrsDepositForParent(pool, {
        terminalCode: termCode,
        parentCode: row.InventoryCode,
        parentQty: nextQty,
        salesman: row.Salesman || '',
        billingConfig,
      });
    }

    const { cartItems, summary } = await recalculateAndSyncTempCart(pool, termCode);

    return res.status(200).json({ success: true, action: 'updated', qty: nextQty, cartItems, summary, billingConfig });
  } catch (error) {
    console.error('❌ [CART ERROR] Failed to update qty in tblTempSales:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// ------------------------------------------------------------------------------
// ------------------------------------------------------------------------------
// POST /api/cart/temp-sales/update-desc
// Updates description for an item by code or TempID in tblTempSales & tblDisplaySales
// ------------------------------------------------------------------------------

// ------------------------------------------------------------------------------
// POST /api/cart/temp-sales/update-discount
// Updates item discount amount or percentage for an item by code in tblTempSales & tblDisplaySales
// ------------------------------------------------------------------------------
router.post('/temp-sales/update-discount', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'DB unreachable' });

    const { terminalCode, inventoryCode, discountAmount, discountPerc } = req.body;
    const termCode = getCleanTerminalCode(terminalCode);
    if (!termCode) return res.status(400).json({ success: false, message: 'terminalCode is required' });

    const invCode = String(inventoryCode || '').trim();
    if (!invCode) return res.status(400).json({ success: false, message: 'inventoryCode is required' });

    const request = pool.request();
    request.input('term', sql.VarChar(20), termCode);
    request.input('code', sql.VarChar(50), invCode);

    const existing = await request.query(`
      SELECT TOP 1 TempID, Qty, Price, Discount, Amount, GstPrec
      FROM tblTempSales
      WHERE RTRIM(LTRIM(TerminalCode)) = @term AND RTRIM(LTRIM(InventoryCode)) = @code
      ORDER BY TempID DESC
    `);

    if (existing.recordset.length === 0) {
      return res.status(404).json({ success: false, message: 'Item not in cart' });
    }

    const row = existing.recordset[0];
    const qty = Number(row.Qty) || 1;
    const price = Number(row.Price) || 0;
    const grossTotal = qty * price;

    let finalDisc = 0;
    if (discountPerc !== undefined && discountPerc !== null && discountPerc !== '') {
      const perc = Number(discountPerc) || 0;
      finalDisc = parseFloat(((grossTotal * perc) / 100).toFixed(2));
    } else if (discountAmount !== undefined && discountAmount !== null && discountAmount !== '') {
      finalDisc = parseFloat(Number(discountAmount).toFixed(2)) || 0;
    }

    if (finalDisc > grossTotal) {
      finalDisc = grossTotal;
    }

    const newAmount = parseFloat((grossTotal - finalDisc).toFixed(2));
    const billingConfig = await loadCompanyBillingConfig(pool);
    const gstPerc = Number(row.GstPrec) || 0;
    const gstAmount = parseFloat(
      calculateLineGst({
        netAmount: newAmount,
        gstPrec: gstPerc,
        gstType: billingConfig.gstType,
        nonTaxItem: gstPerc === 0,
      }).toFixed(2)
    );

    const upReq = pool.request();
    upReq.input('tempId', sql.Int, row.TempID);
    upReq.input('disc', sql.Decimal(18, 2), finalDisc);
    upReq.input('amt', sql.Decimal(18, 2), newAmount);
    upReq.input('gst', sql.Decimal(18, 2), gstAmount);

    await upReq.query(`
      UPDATE tblTempSales
      SET Discount = @disc,
          NetDiscount = @disc,
          Amount = @amt,
          GST = @gst
      WHERE TempID = @tempId
    `);

    const { cartItems, summary } = await recalculateAndSyncTempCart(pool, termCode);

    return res.status(200).json({
      success: true,
      action: 'updated',
      discount: finalDisc,
      amount: newAmount,
      cartItems,
      summary,
    });
  } catch (error) {
    console.error('❌ [CART ERROR] Failed to update discount in tblTempSales:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// ------------------------------------------------------------------------------
// POST /api/cart/temp-sales/update-price
// Updates price for an item by code or TempID in tblTempSales & recalculates promotions
// ------------------------------------------------------------------------------
router.post('/temp-sales/update-price', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'DB unreachable' });

    const { terminalCode, inventoryCode, newPrice, tempId } = req.body;
    const termCode = getCleanTerminalCode(terminalCode);
    if (!termCode) return res.status(400).json({ success: false, message: 'terminalCode is required' });

    const priceNum = parseFloat(newPrice);
    if (isNaN(priceNum) || priceNum < 0) {
      return res.status(400).json({ success: false, message: 'Valid newPrice is required' });
    }

    const request = pool.request();
    request.input('term', sql.VarChar(20), termCode);
    request.input('price', sql.Decimal(18, 2), priceNum);

    let targetTempId = null;
    const parsedPriceTempId = tempId !== undefined && tempId !== null ? parseInt(String(tempId), 10) : NaN;
    if (!isNaN(parsedPriceTempId) && parsedPriceTempId > 0 && parsedPriceTempId < 2147483647) {
      targetTempId = parsedPriceTempId;
    }

    if (!targetTempId) {
      const invCode = String(inventoryCode || '').trim();
      if (!invCode) return res.status(400).json({ success: false, message: 'inventoryCode or tempId is required' });
      request.input('code', sql.VarChar(50), invCode);
      const findRes = await request.query(`
        SELECT TOP 1 TempID, Qty, Discount, GstPrec
        FROM tblTempSales
        WHERE RTRIM(LTRIM(TerminalCode)) = @term AND RTRIM(LTRIM(InventoryCode)) = @code
        ORDER BY TempID DESC
      `);
      if (findRes.recordset.length === 0) {
        return res.status(404).json({ success: false, message: 'Item not in cart' });
      }
      targetTempId = findRes.recordset[0].TempID;
    }

    // Update item price, charge, & amount in tblTempSales
    const upReq = pool.request();
    upReq.input('tempId', sql.Int, targetTempId);
    upReq.input('price', sql.Decimal(18, 2), priceNum);
    upReq.input('charge', sql.Decimal(18, 4), priceNum);
    await upReq.query(`
      UPDATE tblTempSales
      SET Price = @price,
          Charge = @charge,
          Amount = (Qty * @price) - Discount
      WHERE TempID = @tempId
    `);

    const { cartItems, summary } = await recalculateAndSyncTempCart(pool, termCode);

    return res.status(200).json({
      success: true,
      action: 'price_updated',
      newPrice: priceNum,
      cartItems,
      summary,
    });
  } catch (error) {
    console.error('❌ [CART ERROR] Failed to update price in tblTempSales:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
});

router.post('/temp-sales/update-desc', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'DB unreachable' });

    const { terminalCode, inventoryCode, description, tempId } = req.body;
    const termCode = getCleanTerminalCode(terminalCode);
    if (!termCode) return res.status(400).json({ success: false, message: 'terminalCode is required' });

    const newDesc = String(description || '').trim();
    if (!newDesc) return res.status(400).json({ success: false, message: 'description is required' });

    const request = pool.request();
    request.input('term', sql.VarChar(20), termCode);
    request.input('desc', sql.VarChar(200), newDesc);

    if (tempId) {
      request.input('tempId', sql.Int, tempId);
      await request.query(`
        UPDATE tblTempSales
        SET Description = @desc
        WHERE TempID = @tempId AND RTRIM(LTRIM(TerminalCode)) = @term;

        UPDATE tblDisplaySales
        SET Description = @desc
        WHERE TempID = @tempId AND RTRIM(LTRIM(TerminalCode)) = @term;
      `);
    } else {
      const invCode = String(inventoryCode || '').trim();
      if (!invCode) return res.status(400).json({ success: false, message: 'inventoryCode or tempId is required' });
      request.input('code', sql.VarChar(50), invCode);

      await request.query(`
        UPDATE tblTempSales
        SET Description = @desc
        WHERE TempID = (
          SELECT TOP 1 TempID FROM tblTempSales
          WHERE RTRIM(LTRIM(TerminalCode)) = @term AND RTRIM(LTRIM(InventoryCode)) = @code
          ORDER BY TempID DESC
        );

        UPDATE tblDisplaySales
        SET Description = @desc
        WHERE TempID = (
          SELECT TOP 1 TempID FROM tblDisplaySales
          WHERE RTRIM(LTRIM(TerminalCode)) = @term AND RTRIM(LTRIM(InventoryCode)) = @code
          ORDER BY TempID DESC
        );
      `);
    }

    return res.status(200).json({ success: true, action: 'updated', description: newDesc });
  } catch (error) {
    console.error('Failed to update description in tblTempSales:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// POST /api/cart/temp-sales/update-salesman
// Updates the assigned Salesman for a specific cart row in tblTempSales
// ------------------------------------------------------------------------------
router.post('/temp-sales/update-salesman', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'DB unreachable' });

    const { terminalCode, inventoryCode, tempId, salesman } = req.body;
    const termCode = getCleanTerminalCode(terminalCode);
    if (!termCode) return res.status(400).json({ success: false, message: 'terminalCode is required' });

    const newSalesman = String(salesman || '').trim();
    if (!newSalesman) return res.status(400).json({ success: false, message: 'salesman is required' });

    const request = pool.request();
    request.input('term', sql.VarChar(20), termCode);
    request.input('salesman', sql.VarChar(20), newSalesman);

    if (tempId) {
      request.input('tempId', sql.Int, tempId);
      await request.query(`
        UPDATE tblTempSales
        SET Salesman = @salesman
        WHERE TempID = @tempId AND UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term);
      `);
    } else {
      const invCode = String(inventoryCode || '').trim();
      if (!invCode) return res.status(400).json({ success: false, message: 'inventoryCode or tempId is required' });
      request.input('code', sql.VarChar(50), invCode);

      await request.query(`
        UPDATE tblTempSales
        SET Salesman = @salesman
        WHERE TempID = (
          SELECT TOP 1 TempID FROM tblTempSales
          WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term) AND UPPER(RTRIM(LTRIM(InventoryCode))) = UPPER(@code)
          ORDER BY TempID DESC
        );
      `);
    }

    return res.status(200).json({ success: true, action: 'salesman_updated', salesman: newSalesman });
  } catch (error) {
    console.error('Failed to update salesman in tblTempSales:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// DELETE /api/cart/temp-sales/item
// Exact VB.NET POS subVoidItem() execution:
// 1. Validates selected item (BCRS DEPOSIT check)
// 2. Executes sp_SalesDetailClear to archive deleted item in tblPosSalesDetailCLEAR
// 3. Deletes item from tblTempSales
// 4. Deletes item from tblDisplaySales (Dual Display)
// 5. Recalculates and refreshes tblTempSalesSummary
// 6. Commits inside single ACID SQL transaction
// ------------------------------------------------------------------------------
router.delete('/temp-sales/item', async (req, res) => {
  const pool = await getPool();
  if (!pool) return res.status(503).json({ success: false, message: 'DB unreachable' });

  const { terminalCode, inventoryCode, cashierId, tempId } = req.body;
  const termCode = getCleanTerminalCode(terminalCode);
  if (!termCode) return res.status(400).json({ success: false, message: 'terminalCode is required' });

  const invCode = String(inventoryCode || '').trim();
  if (!invCode) return res.status(400).json({ success: false, message: 'inventoryCode is required' });

  const cId = (cashierId || 'UPS').trim();

  // Rule 1: BCRS DEPOSIT validation (frmPos1 L6666)
  if (invCode.toUpperCase() === 'BCRS DEPOSIT' || invCode.toUpperCase().includes('BCRS')) {
    return res.status(400).json({
      success: false,
      message: 'Deletion of BCRS DEPOSIT is not allowed.',
    });
  }

  const billingConfig = await loadCompanyBillingConfig(pool);
  const parsedTempId = tempId !== undefined && tempId !== null ? parseInt(String(tempId), 10) : NaN;
  const hasValidTempId = !isNaN(parsedTempId) && parsedTempId > 0 && parsedTempId < 2147483647;

  const transaction = new sql.Transaction(pool);
  try {
    await transaction.begin();

    const initialReq = new sql.Request(transaction);
    initialReq.input('term', sql.VarChar(20), termCode);
    initialReq.input('code', sql.VarChar(50), invCode);
    if (hasValidTempId) initialReq.input('tempId', sql.Int, parsedTempId);

    const itemWhere = hasValidTempId
      ? 'TempID = @tempId AND UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term)'
      : 'UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term) AND UPPER(RTRIM(LTRIM(InventoryCode))) = UPPER(@code)';

    const initialRes = await initialReq.query(`
      SELECT TOP 1 *
      FROM tblTempSales
      WHERE ${itemWhere}
      ORDER BY TempID DESC;

      SELECT TOP 1 
        ISNULL(term.LocationCode, ISNULL(comp.LocationCode, 'HQ')) AS LocationCode
      FROM tblMaCompany comp
      LEFT JOIN tblMaTerminal term ON UPPER(RTRIM(LTRIM(term.TerminalCode))) = UPPER(@term);

      SELECT 
        ISNULL(Description, '') AS Description,
        ISNULL(SellingPrice, 0) AS SellingPrice,
        ISNULL(DepartmentCode, '') AS DeptCode,
        ISNULL(CategoryCode, '') AS CategoryCode,
        ISNULL(BrandCode, '') AS BrandCode,
        ISNULL(AverageCost, 0) AS AverageCost,
        ISNULL(WebInfo, 0) AS WebInfo
      FROM tblInventory
      WHERE UPPER(RTRIM(LTRIM(InventoryCode))) = UPPER(@code);
    `);

    let item = initialRes.recordsets[0]?.[0];
    const locCode = (initialRes.recordsets[1]?.[0]?.LocationCode || 'HQ').trim();
    const invInfo = initialRes.recordsets[2]?.[0];

    if (String(item?.Description || invInfo?.Description || '').trim().toUpperCase() === 'BCRS DEPOSIT') {
      await transaction.rollback();
      return res.status(400).json({
        success: false,
        message: 'Deletion of BCRS DEPOSIT is not allowed.',
      });
    }

    let qtyNum = Number(item?.Qty || 1);
    let priceNum = Number(item?.Price || 0);
    let discNum = Number(item?.Discount || 0);
    let netDiscNum = Number(item?.NetDiscount || 0);
    let lineTotal = parseFloat((qtyNum * priceNum).toFixed(2));
    let lineNet = parseFloat((lineTotal - discNum).toFixed(2));
    let gstNum = Number(item?.GST || 0);
    let salesmanId = (item?.Salesman || '').trim();

    const description = String(item?.Description || invInfo?.Description || invCode).trim();
    if (priceNum === 0 && invInfo?.SellingPrice) {
      priceNum = Number(invInfo.SellingPrice);
      lineTotal = parseFloat((qtyNum * priceNum).toFixed(2));
      lineNet = lineTotal;
    }

    const deptCode = (invInfo?.DeptCode || item?.Department || '').trim();
    const catCode = (invInfo?.CategoryCode || item?.Category || '').trim();
    const brandCode = (invInfo?.BrandCode || item?.Brand || '').trim();

    // 3. Save deleted item history via sp_SalesDetailClear
    const spReq = new sql.Request(transaction);
    spReq.input('InvoiceNo', sql.Char(15), 'DELETE');
    spReq.input('InventoryCode', sql.Char(20), invCode.slice(0, 20));
    spReq.input('Description', sql.Char(50), description.slice(0, 50));
    spReq.input('Qty', sql.Decimal(18, 2), qtyNum);
    spReq.input('Price', sql.Decimal(18, 2), priceNum);
    spReq.input('TotalValue', sql.Decimal(18, 2), lineTotal);
    spReq.input('Discount', sql.Decimal(18, 2), discNum);
    spReq.input('NetDiscount', sql.Decimal(18, 2), netDiscNum);
    spReq.input('NetAmount', sql.Decimal(18, 2), lineNet);
    spReq.input('ActualSales', sql.Decimal(18, 2), lineNet);
    spReq.input('Gst', sql.Decimal(18, 4), gstNum);
    spReq.input('SalesmanId', sql.Char(10), salesmanId.slice(0, 10));
    spReq.input('DeptCode', sql.Char(10), deptCode.slice(0, 10));
    spReq.input('CategoryCode', sql.Char(10), catCode.slice(0, 10));
    spReq.input('BrandCode', sql.Char(10), brandCode.slice(0, 10));
    spReq.input('UserID', sql.Char(10), cId.slice(0, 10));
    spReq.input('LocationCode', sql.Char(10), locCode.slice(0, 10));
    spReq.input('MemberDiscount', sql.Decimal(18, 2), Number(item?.MemDiscount || 0));
    spReq.input('GSTType', sql.Char(10), String(billingConfig.gstType || 'Z').slice(0, 10));

    await spReq.execute('sp_SalesDetailClear');

    // 4 & 5. Delete the item (plus paired child BCRS DEPOSIT row if parent deleted, frmPos1 L6692-6708)
    const delReq = new sql.Request(transaction);
    delReq.input('term', sql.VarChar(20), termCode);
    delReq.input('code', sql.VarChar(50), invCode);
    const signSuffix = qtyNum < 0 ? 'NEG' : 'POS';
    delReq.input('bcrsTag', sql.VarChar(100), `PARENT:${invCode.toUpperCase()}:${signSuffix}`);
    if (hasValidTempId) delReq.input('tempId', sql.Int, parsedTempId);

    const deleteTempSql = hasValidTempId
      ? `DELETE FROM tblTempSales WHERE TempID = @tempId AND UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term);`
      : `DELETE FROM tblTempSales WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term) AND UPPER(RTRIM(LTRIM(InventoryCode))) = UPPER(@code);`;

    await delReq.query(`
      ${deleteTempSql}

      DELETE FROM tblTempSales
      WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term)
        AND RTRIM(LTRIM(ISNULL(MemName, ''))) = @bcrsTag;

      DELETE FROM tblDisplaySales
      WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term) 
        AND UPPER(RTRIM(LTRIM(InventoryCode))) = UPPER(@code);
    `);

    await transaction.commit();

    // 6. Recalculate remaining cart promotions & refresh tblTempSalesSummary
    const existingSum = await fetchTempSalesSummary(pool, termCode);
    const nextBillDisc = existingSum ? Number(existingSum.discount || 0) : 0;
    const { cartItems, summary } = await recalculateAndSyncTempCart(pool, termCode, {
      billDiscount: nextBillDisc,
      locationCode: locCode,
    });

    if (cartItems.length === 0) {
      await saveTempSalesSummary(pool, termCode, null);
    }

    return res.status(200).json({
      success: true,
      message: `Item [${invCode}] deleted successfully`,
      remainingItems: cartItems.length,
      summary,
      cartItems,
      billingConfig,
    });
  } catch (error) {
    try { await transaction.rollback(); } catch {}
    console.error('❌ [CART DELETE ERROR]:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// ------------------------------------------------------------------------------
// DELETE /api/cart/temp-sales/clear
// Clears all items for a specific TerminalCode (Used by Clear, Hold, Settlement)
// ------------------------------------------------------------------------------
router.delete('/temp-sales/clear', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'DB unreachable' });

    const terminalCode = getCleanTerminalCode(req.body.terminalCode || req.query.terminalCode);
    if (!terminalCode) return res.status(400).json({ success: false, message: 'terminalCode is required' });

    const request = pool.request();
    request.input('term', sql.VarChar(20), terminalCode);

    await request.query(`
      DELETE FROM tblTempSales WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term);
      DELETE FROM tblDisplaySales WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term);
      DELETE FROM tblTempSalesSummary WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term);
    `);

    return res.status(200).json({ success: true, message: 'Cart cleared for terminal ' + terminalCode });
  } catch (error) {
    console.error('❌ [CART ERROR] Failed to clear cart:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;

// ------------------------------------------------------------------------------
// POST /api/cart/temp-sales/sync-full
// Synchronizes entire calculated cart into tblTempSales (Exact SaveTempBill from VB.NET)
// ------------------------------------------------------------------------------
router.post('/temp-sales/sync-full', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'Database unreachable' });

    const { terminalCode, items = [], billDiscount = 0 } = req.body;
    const termCode = getCleanTerminalCode(terminalCode);
    if (!termCode) return res.status(400).json({ success: false, message: 'terminalCode is required' });

    const billingConfig = await loadCompanyBillingConfig(pool);
    const transaction = new sql.Transaction(pool);
    await transaction.begin();

    try {
      const delReq = new sql.Request(transaction);
      delReq.input('term', sql.VarChar(20), termCode);
      await delReq.query('DELETE FROM tblTempSales WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term)');

      if (items.length > 0) {
        const insReq = new sql.Request(transaction);
        insReq.input('term', sql.VarChar(20), termCode);

        const valLines = [];
        items.forEach((it, idx) => {
          insReq.input('code_' + idx, sql.VarChar(50), String(it.code || '').trim());
          insReq.input('desc_' + idx, sql.VarChar(200), String(it.description || '').slice(0, 200));
          insReq.input('qty_' + idx, sql.Decimal(18, 4), Number(it.qty) || 1);
          insReq.input('price_' + idx, sql.Decimal(18, 2), Number(it.price) || 0);
          insReq.input('charge_' + idx, sql.Decimal(18, 4), Number(it.charge || it.normalPrice || it.price) || 0);
          insReq.input('disc_' + idx, sql.Decimal(18, 2), Number(it.disc) || 0);
          insReq.input('netDisc_' + idx, sql.Decimal(18, 2), Number(it.disc) || 0);
          insReq.input('gstPrec_' + idx, sql.Decimal(18, 2), Number(it.gstPrec || 0));
          insReq.input('gst_' + idx, sql.Decimal(18, 2), Number(it.gst || 0));
          insReq.input('amt_' + idx, sql.Decimal(18, 2), Number(it.amount || 0));
          insReq.input('dpCode_' + idx, sql.VarChar(50), String(it.discountPriceCode || '').trim());
          insReq.input('salesman_' + idx, sql.VarChar(20), String(it.salesman || '').trim());
          insReq.input('promoName_' + idx, sql.VarChar(100), String(it.promoName || it.code || '').trim().slice(0, 100));
          insReq.input('itemType_' + idx, sql.VarChar(50), String(it.itemType || (it.isScale ? '1' : '0')).trim().slice(0, 50));
          insReq.input('memName_' + idx, sql.VarChar(100), String(it.memName || '').trim().slice(0, 100));

          valLines.push(`(@term, @code_${idx}, @desc_${idx}, @qty_${idx}, '', '', '', 0, @price_${idx}, @charge_${idx}, @disc_${idx}, @netDisc_${idx}, @gstPrec_${idx}, @gst_${idx}, @amt_${idx}, @dpCode_${idx}, @salesman_${idx}, @promoName_${idx}, 0, @itemType_${idx}, @memName_${idx})`);
        });

        await insReq.query('INSERT INTO tblTempSales (TerminalCode, InventoryCode, Description, Qty, Department, Brand, Category, AverageCost, Price, Charge, Discount, NetDiscount, GstPrec, GST, Amount, DiscountPriceCode, Salesman, PromoName, MemDiscount, ItemType, MemName) VALUES ' + valLines.join(',\n'));
      }

      const summary = computePosSummary(items, billDiscount, billingConfig);
      await saveTempSalesSummary(transaction, termCode, summary);

      await transaction.commit();
      return res.status(200).json({ success: true, count: items.length, summary });
    } catch (txErr) {
      await transaction.rollback();
      throw txErr;
    }
  } catch (err) {
    console.error('❌ [SYNC FULL ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ------------------------------------------------------------------------------
// ------------------------------------------------------------------------------
// POST /api/cart/checkout
// Finalizes sale, generates consecutive invoice number via sp_POS_GetNextPosInvoiceNo,
// saves header into tblPOSSalesHeaderCur via sp_POS_SalesHeader,
// persists line items into tblPOSSalesDetailCur via sp_SalesDetail,
// writes payment mode into tblPOSPaymodeDetailCur via sp_POS_PayModeDetail,
// and purges temporary cart items from tblTempSales.
// ------------------------------------------------------------------------------
router.post('/checkout', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'Database unreachable' });

    const {
      terminalCode,
      cashierId = 'UPS',
      locationCode = 'HQ',
      items = [],
      payMode = 'CASH',
      tenderAmount = 0,
      totalValue = 0,
      netTotal = 0,
      detailDiscount = 0,
      billDiscount = 0,
      billDiscPerc = 0,
      tax = 0,
      roundOff = 0,
      balance = 0,
      customerCode = 'CASH',
      customerName = 'CASH',
      salesType = 'CASH',
      gstType = 'Z',
      payments = [],
      remarks = '',
    } = req.body;

    const termCode = getCleanTerminalCode(terminalCode);
    if (!termCode) return res.status(400).json({ success: false, message: 'terminalCode is required' });
    if (!items || items.length === 0) return res.status(400).json({ success: false, message: 'No items in cart to checkout' });

    const billingConfig = await loadCompanyBillingConfig(pool);
    const effectiveGstType = (gstType && ['I', 'E', 'Z'].includes(String(gstType).trim().toUpperCase()))
      ? String(gstType).trim().toUpperCase()
      : billingConfig.gstType;

    const transaction = new sql.Transaction(pool);
    await transaction.begin();

    try {
      // 1. Generate consecutive tax invoice number (e.g. HQ0007416)
      const nextInvReq = new sql.Request(transaction);
      const nextInvRes = await nextInvReq.execute('sp_POS_GetNextPosInvoiceNo');
      let officialInvoiceNo = '';
      if (nextInvRes.recordset && nextInvRes.recordset.length > 0) {
        officialInvoiceNo = String(nextInvRes.recordset[0].NextInvoiceNo || '').trim();
      }
      if (!officialInvoiceNo) {
        throw new Error('Failed to generate consecutive invoice number from sp_POS_GetNextPosInvoiceNo');
      }

      console.log(`🧾 [CHECKOUT] Generated Official InvoiceNo: ${officialInvoiceNo} for Terminal: ${termCode}`);

      // Compute fallback summary strictly matching frmPos1 if frontend didn't supply totals
      const computedSummary = computePosSummary(items, billDiscount || 0, {
        ...billingConfig,
        gstType: effectiveGstType,
      });

      const finalTotalValue = totalValue !== undefined && totalValue !== null ? Number(totalValue) : computedSummary.totalValue;
      const finalDetailDiscount = detailDiscount !== undefined && detailDiscount !== null ? Number(detailDiscount) : computedSummary.detailDiscount;
      const finalBillDiscount = Number(billDiscount) || 0;
      const finalBillDiscPerc = Number(billDiscPerc) || 0;
      const finalNetDiscount = parseFloat((finalDetailDiscount + finalBillDiscount).toFixed(2));
      const finalGst = tax !== undefined && tax !== null ? Number(tax) : computedSummary.tax;
      const finalRoundOff = roundOff !== undefined && roundOff !== null ? Number(roundOff) : computedSummary.roundOff;
      const finalNetTotal = netTotal !== undefined && netTotal !== null ? Number(netTotal) : computedSummary.netTotal;
      const finalTender = Number(tenderAmount) || finalNetTotal;
      const finalBalance = balance !== undefined && balance !== null ? Number(balance) : Math.max(0, parseFloat((finalTender - finalNetTotal).toFixed(2)));

      // 2. Save Header via sp_POS_SalesHeader
      const hdrReq = new sql.Request(transaction);
      hdrReq.input('InvoiceNo', sql.VarChar(20), officialInvoiceNo);
      hdrReq.input('InvoiceDate', sql.SmallDateTime, new Date());
      hdrReq.input('TotalValue', sql.Decimal(18, 2), finalTotalValue);
      hdrReq.input('DetailDiscount', sql.Decimal(18, 2), finalDetailDiscount);
      hdrReq.input('NetDiscountAmount', sql.Decimal(18, 2), finalBillDiscount);
      hdrReq.input('NetDiscountPerc', sql.Decimal(18, 2), finalBillDiscPerc);
      hdrReq.input('MemberDiscount', sql.Decimal(18, 2), 0);
      hdrReq.input('TotalDiscount', sql.Decimal(18, 2), finalNetDiscount);
      hdrReq.input('DiscountType', sql.VarChar(20), '');
      hdrReq.input('Gst', sql.Decimal(18, 2), finalGst);
      hdrReq.input('NetTotal', sql.Decimal(18, 2), finalNetTotal);
      hdrReq.input('CashierID', sql.VarChar(10), String(cashierId || 'UPS').slice(0, 10));
      hdrReq.input('LocationCode', sql.VarChar(10), String(locationCode || 'HQ').slice(0, 10));
      hdrReq.input('TerminalCode', sql.VarChar(10), String(termCode).slice(0, 10));
      hdrReq.input('TotalLines', sql.Int, items.length);
      hdrReq.input('TenderAmount', sql.Decimal(18, 2), finalTender);
      hdrReq.input('Balance', sql.Decimal(18, 2), finalBalance);
      hdrReq.input('SalesType', sql.VarChar(10), String(salesType || payMode || 'CASH').slice(0, 10));
      hdrReq.input('CustomerCode', sql.VarChar(10), String(customerCode || 'CASH').slice(0, 10));
      hdrReq.input('CustomerName', sql.VarChar(50), String(customerName || 'CASH').slice(0, 50));
      hdrReq.input('Address1', sql.VarChar(50), '');
      hdrReq.input('Address2', sql.VarChar(50), '');
      hdrReq.input('Address3', sql.VarChar(50), '');
      hdrReq.input('Phone', sql.VarChar(15), '');
      hdrReq.input('Fax', sql.VarChar(15), '');
      hdrReq.input('GstType', sql.Char(1), String(effectiveGstType || 'Z').slice(0, 1));
      hdrReq.input('RoundOff', sql.Decimal(18, 2), finalRoundOff);
      hdrReq.input('Remarks', sql.NVarChar(400), String(remarks || ''));
      hdrReq.input('UserID', sql.Char(10), String(cashierId || 'UPS').slice(0, 10));

      await hdrReq.execute('sp_POS_SalesHeader');

      // 3. Save Line Items via sp_SalesDetail
      for (const it of items) {
        const invCode = String(it.code || '').trim();
        const qtyNum = Number(it.qty) || 1;
        const priceNum = Number(it.price) || 0;
        const totalVal = parseFloat((qtyNum * priceNum).toFixed(2));
        const discNum = Number(it.disc) || 0;
        const netAmount = qtyNum < 0 
          ? parseFloat((totalVal - discNum).toFixed(2))
          : Math.max(0, parseFloat((totalVal - discNum).toFixed(2)));

        // Fetch attributes from tblInventory
        const itemReq = new sql.Request(transaction);
        itemReq.input('code', sql.VarChar(50), invCode);
        const itemRes = await itemReq.query('SELECT DepartmentCode, CategoryCode, BrandCode, AverageCost, OutputTax, ISNULL(NonTaxItem, 0) AS NonTaxItem FROM tblInventory WHERE UPPER(RTRIM(LTRIM(InventoryCode))) = UPPER(@code)');
        const attr = itemRes.recordset[0] || {};
        const nonTaxItem = Boolean(it.nonTaxItem ?? attr.NonTaxItem);
        const gstPrec = resolveItemGstPrec({ NonTaxItem: nonTaxItem, OutputTax: attr.OutputTax || it.gstPrec }, billingConfig);
        const gst = parseFloat(
          calculateLineGst({
            netAmount,
            gstPrec,
            gstType: effectiveGstType,
            nonTaxItem,
          }).toFixed(4)
        );
        const actualSales = effectiveGstType === 'I'
          ? parseFloat((netAmount - gst).toFixed(2))
          : netAmount;

        const prmFlag = (it.promoCode || it.discountPriceCode || it.promoDisc > 0 || it.pairDisc > 0) ? 'Y' : 'N';
        const promoName = String(it.promoName || invCode).slice(0, 100);

        const spReq = new sql.Request(transaction);
        spReq.input('InvoiceNo', sql.Char(15), officialInvoiceNo.slice(0, 15));
        spReq.input('InventoryCode', sql.Char(20), invCode.slice(0, 20));
        spReq.input('Description', sql.NVarChar(200), String(it.description || '').slice(0, 200));
        spReq.input('Qty', sql.Decimal(18, 2), qtyNum);
        spReq.input('Price', sql.Decimal(18, 2), priceNum);
        spReq.input('TotalValue', sql.Decimal(18, 2), totalVal);
        spReq.input('Discount', sql.Decimal(18, 2), discNum);
        spReq.input('NetDiscount', sql.Decimal(18, 2), discNum);
        spReq.input('NetAmount', sql.Decimal(18, 2), netAmount);
        spReq.input('ActualSales', sql.Decimal(18, 2), actualSales);
        spReq.input('Gst', sql.Decimal(18, 4), gst);
        spReq.input('SalesmanId', sql.Char(10), String(it.salesman || '').trim().slice(0, 10));
        spReq.input('DeptCode', sql.Char(10), String(attr.DepartmentCode || '').trim().slice(0, 10));
        spReq.input('CategoryCode', sql.Char(20), String(attr.CategoryCode || '').trim().slice(0, 10));
        spReq.input('BrandCode', sql.Char(20), String(attr.BrandCode || '').trim().slice(0, 20));
        spReq.input('UserID', sql.Char(10), String(cashierId || 'UPS').trim().slice(0, 10));
        spReq.input('LocationCode', sql.Char(10), String(locationCode || 'HQ').trim().slice(0, 10));
        spReq.input('MemberDiscount', sql.Decimal(18, 2), 0);
        spReq.input('GSTType', sql.Char(10), String(effectiveGstType || 'Z').trim().slice(0, 10));
        spReq.input('PRMFlag', sql.Char(1), prmFlag);
        spReq.input('EventDesc', sql.VarChar(100), promoName);
        spReq.input('FreeItem', sql.Char(10), '');
        spReq.input('MRP', sql.Money, 0);
        spReq.input('TaxPerc', sql.Decimal(18, 2), gstPrec);
        spReq.input('ExpiryDate', sql.Char(8), '');
        spReq.input('BatchNo', sql.NVarChar(50), '');
        spReq.input('BinNo', sql.Char(10), '');
        spReq.input('CardType', sql.Char(10), '');
        spReq.input('CardCommPerc', sql.Decimal(18, 2), 0);
        spReq.input('Remarks', sql.VarChar(120), '');
        spReq.input('SerialNo', sql.VarChar(50), '');
        spReq.input('MXRemarks', sql.VarChar(120), '');

        await spReq.execute('sp_SalesDetail');

        // Also update PromotionCode and PromotionName explicitly on tblPOSSalesDetail
        const upReq = new sql.Request(transaction);
        upReq.input('invNo', sql.VarChar(20), officialInvoiceNo);
        upReq.input('code', sql.VarChar(20), invCode);
        upReq.input('pCode', sql.VarChar(10), String(it.promoCode || '').slice(0, 10));
        upReq.input('pName', sql.VarChar(50), promoName.slice(0, 50));
        await upReq.query('UPDATE tblPOSSalesDetail SET PromotionCode = @pCode, PromotionName = @pName WHERE RTRIM(LTRIM(InvoiceNo)) = @invNo AND RTRIM(LTRIM(InventoryCode)) = @code');
      }

      // 4. Save Payment Mode Detail via sp_POS_PayModeDetail (supports split payments or single mode)
      // Exact parity with frmPos1.vb (Lines 2543-2546):
      // If sPayMode = "CASH", nPayAmount = nPayAmount - Val(lblReturn.Text) (net cash received recorded in DB)
      const payList = (payments && Array.isArray(payments) && payments.length > 0)
        ? payments.filter(p => Number(p.amount) > 0)
        : [{ payMode: payMode || 'CASH', amount: finalNetTotal, slipNo: '' }];

      if (payList.length === 0) {
        payList.push({ payMode: payMode || 'CASH', amount: finalNetTotal, slipNo: '' });
      }

      // Fetch active commission rates from tblInvPaymode
      let paymodeCommissions = {};
      try {
        const commReq = new sql.Request(transaction);
        const commRes = await commReq.query("SELECT RTRIM(LTRIM(UPPER(PayMode))) AS PayMode, ISNULL(Commission, 0) AS Commission FROM tblInvPaymode WHERE Active = 1");
        if (commRes.recordset) {
          commRes.recordset.forEach(c => {
            paymodeCommissions[c.PayMode] = Number(c.Commission) || 0;
          });
        }
      } catch (commErr) {
        console.warn('⚠️ [COMMISSION FETCH WARN]:', commErr.message);
      }

      let hasCreditPaymode = false;
      let remainingChangeToDeduct = finalBalance; // change due

      for (const p of payList) {
        const pMode = String(p.payMode || 'CASH').trim().toUpperCase();
        if (pMode === 'CREDIT') {
          hasCreditPaymode = true;
        }

        // Amount entered for this payment mode
        const pAmt = Number(p.amount) || 0;
        let recordedAmount = pAmt;

        // In VB.NET: If cashier entered the full tendered cash in the CASH row (e.g. $10 on a $4 bill),
        // nPayAmount is reduced by change due so net sale cash is recorded.
        // But if cashier entered the allocated split portion (e.g. $4), pAmt is already the net amount.
        if (pMode === 'CASH' && remainingChangeToDeduct > 0 && pAmt > finalNetTotal) {
          recordedAmount = Math.max(0, pAmt - remainingChangeToDeduct);
          remainingChangeToDeduct = 0;
        }

        // Commission calculation (if configured on paymode)
        const commRate = paymodeCommissions[pMode] || 0;
        const commAmount = commRate > 0 ? parseFloat(((recordedAmount * commRate) / 100).toFixed(2)) : (Number(p.commission) || 0);

        const payReq = new sql.Request(transaction);
        payReq.input('InvoiceNo', sql.VarChar(10), officialInvoiceNo.slice(0, 10));
        payReq.input('sDate', sql.DateTime, new Date());
        payReq.input('PayMode', sql.VarChar(20), pMode.slice(0, 10));
        payReq.input('Amount', sql.Money, recordedAmount);
        payReq.input('Commision', sql.Money, commAmount);
        payReq.input('SlipNo', sql.VarChar(10), String(p.slipNo || '').trim().slice(0, 10));
        payReq.input('UserID', sql.VarChar(10), String(cashierId || 'UPS').trim().slice(0, 10));

        await payReq.execute('sp_POS_PayModeDetail');
      }

      // If sale has CREDIT tender, post to Accounts Receivable ledger (exact parity with frmPos1.vb:2631-2649 & clsSales.vb)
      if (hasCreditPaymode) {
        try {
          const creditPaymentLine = payList.find(p => String(p.payMode).trim().toUpperCase() === 'CREDIT');
          const creditAmount = creditPaymentLine ? Number(creditPaymentLine.amount) || 0 : finalNetTotal;
          const targetCustCode = String(customerCode || 'CASH').trim();

          // Fetch customer or member details if available
          let custName = String(customerName || 'CASH').trim();
          let custAddr1 = '';
          let custAddr2 = '';
          let custPhone = '';
          try {
            const custInfoReq = new sql.Request(transaction);
            custInfoReq.input('cCode', sql.VarChar(50), targetCustCode);
            const custInfoRes = await custInfoReq.query('SELECT TOP 1 CustomerName, Address1, Address2, Phone FROM tblInvCustomer WHERE RTRIM(LTRIM(CustomerCode)) = @cCode');
            if (custInfoRes.recordset && custInfoRes.recordset.length > 0) {
              const cRow = custInfoRes.recordset[0];
              if (cRow.CustomerName) custName = String(cRow.CustomerName).trim();
              if (cRow.Address1) custAddr1 = String(cRow.Address1).trim();
              if (cRow.Address2) custAddr2 = String(cRow.Address2).trim();
              if (cRow.Phone) custPhone = String(cRow.Phone).trim();
            } else {
              // Check tblMember if not in tblInvCustomer
              const memInfoReq = new sql.Request(transaction);
              memInfoReq.input('mCode', sql.VarChar(50), targetCustCode);
              const memInfoRes = await memInfoReq.query("SELECT TOP 1 MemberName, Address1, Address2, COALESCE(NULLIF(Mobile, ''), NULLIF(ResPhone, ''), NULLIF(OffPhone, ''), '') AS Phone FROM tblMember WHERE RTRIM(LTRIM(MemberCode)) = @mCode");
              if (memInfoRes.recordset && memInfoRes.recordset.length > 0) {
                const mRow = memInfoRes.recordset[0];
                if (mRow.MemberName) custName = String(mRow.MemberName).trim();
                if (mRow.Address1) custAddr1 = String(mRow.Address1).trim();
                if (mRow.Address2) custAddr2 = String(mRow.Address2).trim();
                if (mRow.Phone) custPhone = String(mRow.Phone).trim();
              }
            }
          } catch (cErr) {
            console.warn('⚠️ [CUSTOMER/MEMBER INFO FETCH WARN]:', cErr.message);
          }

          // 1. Create/Ensure Header in tblSalesInvoiceHeader via sp_creditSalesinvoiceHeader
          const creditHdrReq = new sql.Request(transaction);
          creditHdrReq.input('InvoiceNo', sql.Char(20), officialInvoiceNo.slice(0, 20));
          creditHdrReq.input('sDate', sql.DateTime, new Date());
          creditHdrReq.input('CustomerCode', sql.Char(20), targetCustCode.slice(0, 20));
          creditHdrReq.input('CustomerName', sql.Char(50), custName.slice(0, 50));
          creditHdrReq.input('TenderAmount', sql.Decimal(18, 3), creditAmount);
          creditHdrReq.input('TotalValue', sql.Decimal(18, 3), finalTotalValue);
          creditHdrReq.input('NetTotal', sql.Decimal(18, 3), finalNetTotal);
          creditHdrReq.input('Address1', sql.Char(50), custAddr1.slice(0, 50));
          creditHdrReq.input('Address2', sql.Char(50), custAddr2.slice(0, 50));
          creditHdrReq.input('Phone', sql.Char(15), custPhone.slice(0, 15));
          creditHdrReq.input('gst', sql.Decimal(18, 3), finalGst);
          creditHdrReq.input('DetailDiscount', sql.Decimal(18, 3), finalDetailDiscount);
          creditHdrReq.input('NetDiscount', sql.Decimal(18, 3), finalBillDiscount);
          creditHdrReq.input('TerminalCode', sql.VarChar(20), termCode.slice(0, 20));
          creditHdrReq.input('UserID', sql.Char(10), String(cashierId || 'UPS').slice(0, 10));
          await creditHdrReq.execute('sp_creditSalesinvoiceHeader');

          // 2. Insert line items into tblSalesInvoiceDetail via sp_creditSalesinvoicedetail
          for (const it of items) {
            const invCode = String(it.code || '').trim();
            const qtyNum = Number(it.qty) || 1;
            const priceNum = Number(it.price) || 0;
            const totalVal = parseFloat((qtyNum * priceNum).toFixed(2));
            const discNum = Number(it.disc) || 0;
            const netAmount = qtyNum < 0 ? parseFloat((totalVal - discNum).toFixed(2)) : Math.max(0, parseFloat((totalVal - discNum).toFixed(2)));
            const gstPrec = Number(it.gstPrec) || 0;
            const gstVal = gstPrec > 0 ? parseFloat(((netAmount * gstPrec) / (100 + gstPrec)).toFixed(2)) : 0;
            const actualSalesVal = parseFloat((netAmount - gstVal).toFixed(2));

            const crDtlReq = new sql.Request(transaction);
            crDtlReq.input('InvoiceNo', sql.Char(20), officialInvoiceNo.slice(0, 20));
            crDtlReq.input('InventoryCode', sql.Char(20), invCode.slice(0, 20));
            crDtlReq.input('Description', sql.NVarChar(200), String(it.description || '').slice(0, 200));
            crDtlReq.input('Qty', sql.Decimal(18, 4), qtyNum);
            crDtlReq.input('Price', sql.Decimal(18, 4), priceNum);
            crDtlReq.input('TotalValue', sql.Decimal(18, 4), totalVal);
            crDtlReq.input('Discount', sql.Decimal(18, 4), discNum);
            crDtlReq.input('NetDiscount', sql.Decimal(18, 4), discNum);
            crDtlReq.input('NetAmount', sql.Decimal(18, 4), netAmount);
            crDtlReq.input('ActualSales', sql.Decimal(18, 4), actualSalesVal);
            crDtlReq.input('Gst', sql.Decimal(18, 4), gstVal);
            crDtlReq.input('TaxPerc', sql.Decimal(18, 4), gstPrec);
            crDtlReq.input('DeptCode', sql.Char(10), 'GENERAL');
            crDtlReq.input('UserID', sql.Char(10), String(cashierId || 'UPS').slice(0, 10));
            crDtlReq.input('PosRemarks', sql.NVarChar(20), '');
            await crDtlReq.execute('sp_creditSalesinvoicedetail');
          }

          // 3. Mark sales invoice as posted (exact parity with fncUpdateIspoted: UPDATE tblSalesInvoiceHeader SET isPosted=1)
          const markPostedReq = new sql.Request(transaction);
          markPostedReq.input('invNo', sql.VarChar(20), officialInvoiceNo);
          markPostedReq.input('uId', sql.VarChar(20), String(cashierId || 'UPS'));
          await markPostedReq.query('UPDATE tblSalesInvoiceHeader SET isPosted = 1, PostedBy = @uId, PostedDate = GETDATE() WHERE RTRIM(LTRIM(SalesInvoiceNo)) = RTRIM(LTRIM(@invNo))');

          // 4. Insert into tblAccountsReceivable via sp_insert_AccountsReceivable (fncAccountsReceivable parity)
          const arInsertReq = new sql.Request(transaction);
          arInsertReq.input('salesInvoiceNo', sql.VarChar(20), officialInvoiceNo);
          arInsertReq.input('createUser', sql.VarChar(20), String(cashierId || 'UPS'));
          await arInsertReq.execute('sp_insert_AccountsReceivable');

          // 5. Update BalanceAmt and PaidAmt if split payment (fncUpdateBalAmt parity: BalanceAmt = creditAmount, PaidAmt = finalNetTotal - creditAmount)
          const nonCreditPaid = Math.max(0, parseFloat((finalNetTotal - creditAmount).toFixed(2)));
          const updateBalReq = new sql.Request(transaction);
          updateBalReq.input('invNo', sql.VarChar(20), officialInvoiceNo);
          updateBalReq.input('balAmt', sql.Decimal(18, 4), creditAmount);
          updateBalReq.input('paidAmt', sql.Decimal(18, 4), nonCreditPaid);
          await updateBalReq.query('UPDATE tblAccountsReceivable SET BalanceAmt = @balAmt, Paidamt = @paidAmt WHERE RTRIM(LTRIM(TranNo)) = RTRIM(LTRIM(@invNo))');

          console.log(`✅ [CREDIT A/R POSTED]: Invoice ${officialInvoiceNo} recorded in tblAccountsReceivable (Balance: $${creditAmount}, Paid: $${nonCreditPaid})`);
        } catch (arErr) {
          console.error('❌ [A/R POSTING ERROR]:', arErr.message);
          throw new Error('Failed to record Credit Sale into Accounts Receivable: ' + arErr.message);
        }
      }

      // 5. Clean temporary sales & summary tables for this terminal (frmPos1 L3087-3088)
      const clearTemp = new sql.Request(transaction);
      clearTemp.input('term', sql.VarChar(20), termCode);
      await clearTemp.query(`
        DELETE FROM tblTempSales WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term);
        DELETE FROM tblTempSalesSummary WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term);
      `);

      await transaction.commit();
      return res.status(200).json({
        success: true,
        invoiceNo: officialInvoiceNo,
        netTotal: finalNetTotal,
        tenderAmount: finalTender,
        balance: finalBalance,
        message: 'Checkout completed successfully',
      });
    } catch (txErr) {
      await transaction.rollback();
      throw txErr;
    }
  } catch (err) {
    console.error('❌ [CHECKOUT ERROR]:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});
