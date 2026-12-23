// JAVITH 23-12-2026,SuMu: DB=NEW review against frmPos1.vb SaveTempBill, Savesummarytemp. Keep app-specific integration separate.
// ==============================================================================
// Module: Temporary Sales Cart Sync, BCRS Deposit & Summary Service
// File: backend/services/
// Description: Shared backend orchestration for temporary sales:
//   - LoadTempBill (tblTempSales + tblTempSalesSummary)
//   - BCRS Deposit auto-add / qty sync / parent cascade delete (WebInfo = 1)
//   - Savesummarytemp (tblTempSalesSummary)
// ==============================================================================

const { sql } = require('../config/db');
const { loadCompanyBillingConfig } = require('./paramService');
const { getDbLocationCode } = require('./locationService');
const {
  computePosSummary,
  resolveItemGstPrec,
  calculateLineGst,
} = require('./billingCalcService');
const {
  recalculateCartPromotions,
  batchUpdateTempSalesPromotions,
} = require('./promotionService');

function buildBcrsParentTag(parentCode, isNegative) {
  return `PARENT:${String(parentCode || '').trim().toUpperCase()}:${isNegative ? 'NEG' : 'POS'}`;
}

// JAVITH 21-12-2026,SuMu: Reuse the same cart and discount reads for standalone loads and post-write snapshots.
const cartSql = `
    SELECT
      ts.TempID,
      RTRIM(LTRIM(ts.TerminalCode)) AS TerminalCode,
      RTRIM(LTRIM(ts.InventoryCode)) AS InventoryCode,
      -- JAVITH 16-12-2026,SuMu: Prefer full inv.Description over truncated tblTempSales.Description so cart displays full product name.
      RTRIM(LTRIM(ISNULL(NULLIF(RTRIM(LTRIM(inv.Description)), ''), ts.Description))) AS Description,
      ISNULL(ts.Qty, 1) AS Qty,
      ISNULL(ts.Price, ISNULL(inv.SellingPrice, 0)) AS Price,
      ISNULL(ts.Charge, 0) AS Charge,
      ISNULL(ts.Discount, 0) AS Discount,
      ISNULL(ts.NetDiscount, 0) AS NetDiscount,
      ISNULL(ts.Amount, 0) AS Amount,
      ISNULL(ts.GstPrec, 0) AS GstPrec,
      ISNULL(ts.GST, 0) AS GST,
      RTRIM(LTRIM(ISNULL(ts.DiscountPriceCode, ''))) AS DiscountPriceCode,
      RTRIM(LTRIM(ISNULL(ts.Salesman, ''))) AS Salesman,
      RTRIM(LTRIM(ISNULL(ts.PromoName, ''))) AS PromoName,
      RTRIM(LTRIM(ISNULL(ts.ItemType, 'NORMAL'))) AS ItemType,
      RTRIM(LTRIM(ISNULL(ts.MemName, ''))) AS MemName,
      RTRIM(LTRIM(ISNULL(inv.UOM, 'PCS'))) AS UOM,
      ISNULL(inv.NonTaxItem, 0) AS NonTaxItem,
      ISNULL(inv.OutputTax, 0) AS OutputTax,
      ISNULL(inv.WebInfo, 0) AS WebInfo,
      ISNULL(inv.IsVoucherItem, 0) AS IsVoucherItem
    FROM tblTempSales ts
    LEFT JOIN tblInventory inv ON UPPER(RTRIM(LTRIM(ts.InventoryCode))) = UPPER(RTRIM(LTRIM(inv.InventoryCode)))
    WHERE UPPER(RTRIM(LTRIM(ts.TerminalCode))) = UPPER(@snapshotTerm)
    ORDER BY ts.TempID ASC
  `;
const summarySql = `
    SELECT TOP 1
      TotalItems, TotalQty, SubTotal, Discount, Tax, RoundOff, Deposit, NetTotal
    FROM tblTempSalesSummary
    WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@snapshotTerm)
  `;

async function writeAndReadCart(request, statement, terminalCode, needsDeposit) {
  // JAVITH 21-12-2026,SuMu: Keep BCRS reads after the linked deposit write. Otherwise read both results after the line write in one round trip.
  if (needsDeposit) return { result: await request.query(statement) };
  request.input('snapshotTerm', sql.VarChar(20), terminalCode);
  const result = await request.query([statement, cartSql, summarySql].join(';\n'));
  const sets = result.recordsets;
  return { result, snapshot: { rows: sets.at(-2), summary: sets.at(-1)[0] } };
}

/**
 * Fetches live tblTempSales rows joined with tblInventory metadata for a terminal.
 */
async function fetchRawTempSalesCart(pool, terminalCode, billingConfig = null, storedRows = null) {
  const cfg = billingConfig || (await loadCompanyBillingConfig(pool));
  const req = pool.request();
  req.input('snapshotTerm', sql.VarChar(20), String(terminalCode || '').trim());

  const res = await req.query(cartSql);

  return mapCartRows(res.recordset, cfg, storedRows);
}

function mapCartRows(rows, cfg, storedRows) {
  return (rows || []).map((r) => {
    // JAVITH 19-12-2026,SuMu: Keep original SQL values for change detection before deriving item tax and pricing.
    storedRows?.set(String(r.TempID), r);
    const itemType = String(r.ItemType || 'NORMAL').trim().toUpperCase();
    const isScale = itemType === '1';
    const isCarton = itemType === 'CARTON';
    const isBcrs = itemType === 'BCRS' || String(r.Description || '').trim().toUpperCase() === 'BCRS DEPOSIT';
    const nonTaxItem = Boolean(r.NonTaxItem);
    const gstPrec = resolveItemGstPrec(
      { NonTaxItem: nonTaxItem, OutputTax: r.OutputTax || r.GstPrec },
      cfg
    );
    const price = Number(r.Price) || 0;
    const charge = Number(r.Charge) || 0;
    const qtyNum = Number(r.Qty) || 0;
    // JAVITH 11-12-2026,SuMu: Existing subCalcAmount/subAddtoGrid parity: when Price Change lowers Charge < Price, keep original Price, Charge = newPrice, and Discount = (Price - Charge) * Qty.
    // JAVITH 19-12-2026,SuMu: Keep accepted carton amounts separate from price overrides inferred from rounded unit prices.
    const isPriceChanged = !isScale && !isBcrs && !isCarton && charge > 0 && price > 0 && charge < price;
    const normalPrice = isPriceChanged ? price : (!isScale && charge > 0 ? charge : price);
    const manualDisc = isPriceChanged
      ? parseFloat(((price - charge) * qtyNum).toFixed(2))
      : isCarton ? Number(r.Discount) || 0 : 0;

    return {
      id: String(r.TempID),
      code: r.InventoryCode,
      description: r.Description,
      qty: qtyNum,
      price,
      normalPrice,
      charge,
      isPriceChanged,
      manualDisc,
      disc: Number(r.Discount),
      amount: Number(r.Amount),
      gst: Number(r.GST),
      gstPrec,
      nonTaxItem,
      salesman: r.Salesman || '',
      uom: r.UOM || 'PCS',
      discountPriceCode: r.DiscountPriceCode || '',
      promoName: r.PromoName || '',
      itemType,
      isScale,
      isBcrs,
      memName: r.MemName || '',
      parentItem: isBcrs && String(r.MemName || '').startsWith('PARENT:')
        ? String(r.MemName).split(':')[1] || ''
        : '',
      webInfo: Boolean(r.WebInfo),
      isVoucherItem: Boolean(r.IsVoucherItem),
    };
  });
}

/**
 * Finds the configured BCRS DEPOSIT inventory item in tblInventory.
 */
async function getBcrsDepositItem(pool) {
  const res = await pool.request().query(`
    SELECT TOP 1
      RTRIM(LTRIM(InventoryCode)) AS InventoryCode,
      RTRIM(LTRIM(Description)) AS Description,
      ISNULL(RetailPrice, 0.10) AS RetailPrice,
      ISNULL(SellingPrice, 0.10) AS SellingPrice,
      RTRIM(LTRIM(ISNULL(DepartmentCode, ''))) AS DepartmentCode,
      RTRIM(LTRIM(ISNULL(BrandCode, ''))) AS BrandCode,
      RTRIM(LTRIM(ISNULL(CategoryCode, ''))) AS CategoryCode,
      ISNULL(AverageCost, 0) AS AverageCost,
      ISNULL(NonTaxItem, 1) AS NonTaxItem,
      ISNULL(OutputTax, 0) AS OutputTax,
      RTRIM(LTRIM(ISNULL(UOM, 'PCS'))) AS UOM
    FROM tblInventory
    WHERE UPPER(RTRIM(LTRIM(Description))) = 'BCRS DEPOSIT'
      AND ISNULL(InActive, 0) = 0
      AND ISNULL(Discontinued, 0) = 0
  `);
  return res.recordset?.[0] || null;
}

/**
 * Creates/updates/deletes paired BCRS DEPOSIT row for a WebInfo = true parent item.
 * Mirrors existing bAllowBCRS + sparentItem behavior.
 */
async function syncBcrsDepositForParent(pool, {
  terminalCode,
  parentCode,
  parentQty,
  salesman = '',
  billingConfig = null,
}) {
  const term = String(terminalCode || '').trim();
  const cleanParent = String(parentCode || '').trim();
  if (!term || !cleanParent) return;

  const bcrsItem = await getBcrsDepositItem(pool);
  if (!bcrsItem) return;

  const cfg = billingConfig || (await loadCompanyBillingConfig(pool));
  const isNeg = Number(parentQty) < 0;
  const tag = buildBcrsParentTag(cleanParent, isNeg);
  // JAVITH 19-12-2026,SuMu: Keep separate sale/return deposits and count all base units for the parent, including separate carton lines.
  const { getCartItemQuantity } = require('./posItemService');
  const signedQty = Math.trunc(await getCartItemQuantity(pool, term, cleanParent, isNeg ? -1 : 1));

  const checkReq = pool.request();
  checkReq.input('term', sql.VarChar(20), term);
  checkReq.input('bcrsCode', sql.VarChar(50), bcrsItem.InventoryCode);
  checkReq.input('tag', sql.VarChar(100), tag);
  const existing = await checkReq.query(`
    SELECT TOP 1 TempID, Qty
    FROM tblTempSales
    WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term)
      AND UPPER(RTRIM(LTRIM(InventoryCode))) = UPPER(@bcrsCode)
      AND RTRIM(LTRIM(ISNULL(MemName, ''))) = @tag
    ORDER BY TempID DESC
  `);

  if (signedQty === 0) {
    if (existing.recordset.length > 0) {
      const delReq = pool.request();
      delReq.input('tempId', sql.Int, existing.recordset[0].TempID);
      await delReq.query('DELETE FROM tblTempSales WHERE TempID = @tempId');
    }
    return;
  }

  const bcrsPrice = Number(bcrsItem.RetailPrice || bcrsItem.SellingPrice || 0.1);
  const bcrsAmount = parseFloat((signedQty * bcrsPrice).toFixed(2));
  const bcrsGstPrec = resolveItemGstPrec(bcrsItem, cfg);
  const bcrsGst = parseFloat(
    calculateLineGst({
      netAmount: bcrsAmount,
      gstPrec: bcrsGstPrec,
      gstType: cfg.gstType,
      nonTaxItem: Boolean(bcrsItem.NonTaxItem),
    }).toFixed(2)
  );

  if (existing.recordset.length > 0) {
    const upReq = pool.request();
    upReq.input('tempId', sql.Int, existing.recordset[0].TempID);
    upReq.input('qty', sql.Decimal(18, 2), signedQty);
    upReq.input('amt', sql.Decimal(18, 2), bcrsAmount);
    upReq.input('gstPrec', sql.Decimal(18, 2), bcrsGstPrec);
    upReq.input('gst', sql.Decimal(18, 2), bcrsGst);
    await upReq.query(`
      UPDATE tblTempSales
      SET Qty = @qty,
          Amount = @amt,
          GstPrec = @gstPrec,
          GST = @gst
      WHERE TempID = @tempId
    `);
  } else {
    const insReq = pool.request();
    insReq.input('term', sql.VarChar(20), term);
    insReq.input('code', sql.VarChar(50), bcrsItem.InventoryCode);
    insReq.input('desc', sql.VarChar(200), bcrsItem.Description);
    insReq.input('qty', sql.Decimal(18, 2), signedQty);
    insReq.input('dept', sql.VarChar(50), bcrsItem.DepartmentCode || '');
    insReq.input('brand', sql.VarChar(50), bcrsItem.BrandCode || '');
    insReq.input('cat', sql.VarChar(50), bcrsItem.CategoryCode || '');
    insReq.input('avgCost', sql.Decimal(18, 2), Number(bcrsItem.AverageCost || 0));
    insReq.input('price', sql.Decimal(18, 2), bcrsPrice);
    insReq.input('charge', sql.Decimal(18, 4), bcrsPrice);
    insReq.input('gstPrec', sql.Decimal(18, 2), bcrsGstPrec);
    insReq.input('gst', sql.Decimal(18, 2), bcrsGst);
    insReq.input('amount', sql.Decimal(18, 2), bcrsAmount);
    insReq.input('salesman', sql.VarChar(20), String(salesman || '').trim().slice(0, 20));
    insReq.input('promoName', sql.VarChar(100), bcrsItem.InventoryCode);
    insReq.input('itemType', sql.VarChar(50), 'BCRS');
    insReq.input('memName', sql.VarChar(100), tag);

    await insReq.query(`
      INSERT INTO tblTempSales (
        TerminalCode, InventoryCode, Description, Qty, Department, Brand, Category,
        AverageCost, Price, Charge, Discount, NetDiscount, GstPrec, GST, Amount,
        Salesman, PromoName, MemDiscount, ItemType, MemName
      ) VALUES (
        @term, @code, @desc, @qty, @dept, @brand, @cat,
        @avgCost, @price, @charge, 0, 0, @gstPrec, @gst, @amount,
        @salesman, @promoName, 0, @itemType, @memName
      )
    `);
  }
}

/**
 * Fetches persisted summary (or defaults) from tblTempSalesSummary (LoadTempBill)
 */
async function fetchTempSalesSummary(pool, terminalCode) {
  const req = pool.request();
  req.input('snapshotTerm', sql.VarChar(50), String(terminalCode || '').trim());
  const res = await req.query(summarySql);
  const row = res.recordset?.[0];
  if (!row) return null;
  return {
    totalItems: Number(row.TotalItems || 0),
    totalQty: Number(row.TotalQty || 0),
    subTotal: Number(row.SubTotal || 0),
    discount: Number(row.Discount || 0),
    tax: Number(row.Tax || 0),
    roundOff: Number(row.RoundOff || 0),
    deposit: Number(row.Deposit || 0),
    netTotal: Number(row.NetTotal || 0),
  };
}

/**
 * Synchronizes tblTempSalesSummary (Savesummarytemp) inside an active pool or transaction.
 */
async function saveTempSalesSummary(executor, terminalCode, summary) {
  const term = String(terminalCode || '').trim();
  if (!term) return;

  const delReq = typeof executor.request === 'function' ? executor.request() : new sql.Request(executor);
  delReq.input('term', sql.VarChar(50), term);

  if (!summary || summary.totalItems === 0) {
    await delReq.query('DELETE FROM tblTempSalesSummary WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term)');
    return;
  }

  delReq.input('totalItems', sql.Decimal(18, 2), Number(summary.totalItems || 0));
  delReq.input('totalQty', sql.Decimal(18, 2), Number(summary.totalQty || 0));
  delReq.input('subTotal', sql.Decimal(18, 2), Number(summary.subTotal || 0));
  delReq.input('discount', sql.Decimal(18, 2), Number(summary.billDiscount ?? summary.discount ?? 0));
  delReq.input('tax', sql.Decimal(18, 4), Number(summary.tax || 0));
  delReq.input('roundOff', sql.Decimal(18, 2), Number(summary.roundOff || 0));
  delReq.input('deposit', sql.Decimal(18, 2), Number(summary.deposit || 0));
  delReq.input('netTotal', sql.Decimal(18, 2), Number(summary.netTotal || 0));

  await delReq.query(`
    DELETE FROM tblTempSalesSummary WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term);
    INSERT INTO tblTempSalesSummary (
      TerminalCode, TotalItems, TotalQty, SubTotal, Discount, Tax, RoundOff, Deposit, NetTotal
    ) VALUES (
      @term, @totalItems, @totalQty, @subTotal, @discount, @tax, @roundOff, @deposit, @netTotal
    );
  `);
}

/**
 * Full pipeline: load cart -> recalculate promotions -> update tblTempSales -> sync tblTempSalesSummary.
 */
async function recalculateAndSyncTempCart(pool, terminalCode, { billDiscount = null, locationCode = '', billingConfig = null, snapshot = null, cartExecutor = pool } = {}) {
  // JAVITH 19-12-2026,SuMu: Keep current bill discounts and full-basket promotion rules. Reuse settings only within this request.
  const storedRows = new Map();
  const config = billingConfig || await loadCompanyBillingConfig(pool);
  const [loc, rawItems, existingSum] = await Promise.all([
    getDbLocationCode(pool, terminalCode, locationCode),
    snapshot ? mapCartRows(snapshot.rows, config, storedRows) : fetchRawTempSalesCart(cartExecutor, terminalCode, config, storedRows),
    snapshot ? { discount: Number(snapshot.summary?.Discount || 0) } :
      billDiscount === null ? fetchTempSalesSummary(pool, terminalCode) : null,
  ]);
  const effectiveBillDisc = billDiscount ?? existingSum?.discount ?? 0;

  const cartItems = rawItems.length > 0
    ? await recalculateCartPromotions(pool, rawItems, loc, config)
    : [];

  if (cartItems.length > 0) {
    // JAVITH 23-12-2026,SuMu: Use the F7 transaction for restored rows and summary. Keep promo master reads on the pool.
    for (let start = 0; start < cartItems.length; start += 200) {
      await batchUpdateTempSalesPromotions(cartExecutor, cartItems.slice(start, start + 200), storedRows);
    }
  }

  const summary = computePosSummary(cartItems, effectiveBillDisc, config);
  await saveTempSalesSummary(cartExecutor, terminalCode, summary);

  return { cartItems, summary, billingConfig: config };
}

module.exports = {
  writeAndReadCart,
  buildBcrsParentTag,
  fetchRawTempSalesCart,
  getBcrsDepositItem,
  syncBcrsDepositForParent,
  fetchTempSalesSummary,
  saveTempSalesSummary,
  recalculateAndSyncTempCart,
};
