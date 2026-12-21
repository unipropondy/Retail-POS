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

const express = require("express");
const router = express.Router();
const { sql, getPool } = require("../config/db");
const { resolveSalesmanValue } = require("../services/salesmanService");
const { loadCompanyBillingConfig } = require("../services/paramService");
const { getDbLocationCode } = require("../services/locationService");
const {
  reconcileCheckoutTender,
  reconcileCashRefundTender,
  verifyExternalPaymentReferences,
} = require("../services/checkoutTender");
const {
  getCashierSession,
  hasManagerApproval,
  canCashierRefund,
} = require("../services/cashRefundAccess");
const {
  loadCashierLimits,
  minimumPrice,
  validateBillDiscount,
} = require("../services/cashierLimits");
const {
  checkoutAttempt,
  formatCheckoutRemarks,
  recoverCheckout,
} = require("../services/checkoutAttempt");
const {
  allocateCheckoutLineAmounts,
} = require("../services/checkoutLineAmounts");
const {
  validateCheckoutVouchers,
  validateVoucherSettlement,
} = require("../services/checkoutVouchers");
const {
  computePosSummary,
  resolveItemGstPrec,
  calculateLineGst,
} = require("../services/billingCalcService");
const posItemService = require("../services/posItemService");
const {
  writeAndReadCart,
  fetchRawTempSalesCart,
  fetchTempSalesSummary,
  syncBcrsDepositForParent,
  saveTempSalesSummary,
  recalculateAndSyncTempCart,
} = require("../services/tempCartSyncService");

// Helper to normalize terminal code passed from the client session
const getCleanTerminalCode = (code) => {
  if (!code || typeof code !== "string") return "";
  return code.trim();
};

// JAVITH 19-12-2026,SuMu: Keep NEW inventory eligibility and invoice detail values for the company GST calculation.
async function prepareSaleLines(request, items, billingConfig) {
  // JAVITH 21-12-2026,SuMu: frmPos.vb -> fncSalesDetailSave. Read distinct masters inside the same transaction.
  // SQL handles collation and padded codes. Map back by input position so duplicate sale lines retain their order.
  const codes = [...new Set(items.map(it => String(it.code || "").trim()))];
  const attributes = new Map();
  const chunkSize = 500;
  for (let start = 0; start < codes.length; start += chunkSize) {
    const req = request();
    const chunk = codes.slice(start, start + chunkSize);
    const values = chunk.map((code, index) => {
      req.input(`sku${index}`, sql.VarChar(50), code);
      return `(${index}, @sku${index})`;
    });
    const result = await req.query(`
      SELECT inputCodes.Ordinal, i.DepartmentCode, i.CategoryCode, i.BrandCode, i.AverageCost,
        i.UnitCost, i.RetailPrice, i.OutputTax, ISNULL(i.NonTaxItem, 0) AS NonTaxItem,
        i.Description, i.InActive, i.Discontinued
      FROM (VALUES ${values.join(",")}) AS inputCodes(Ordinal, Code)
      INNER JOIN tblInventory i ON UPPER(RTRIM(LTRIM(i.InventoryCode))) = UPPER(inputCodes.Code)
    `);
    for (const row of result.recordset) {
      const code = chunk[row.Ordinal];
      if (!attributes.has(code)) attributes.set(code, row);
    }
  }
  const preparedLines = [];
  for (const it of items) {
    const invCode = String(it.code || "").trim();
    const qtyNum = Number(it.qty) || 1;
    const priceNum = Number(it.price) || 0;
    const discNum = Number(it.disc) || 0;
    // Keep the stored carton extension and pass the base-unit quantity to Sp_POS_SalesDetail for stock movement.
    const totalVal =
      String(it.itemType || "").toUpperCase() === "CARTON" &&
      Number.isFinite(Number(it.amount))
        ? Number((Number(it.amount) + discNum).toFixed(2))
        : parseFloat((qtyNum * priceNum).toFixed(2));
    const memberDiscNum = Number(it.memberDiscount) || Number(it.memDisc) || 0;
    const netAmount =
      qtyNum < 0
        ? parseFloat((totalVal - discNum).toFixed(2))
        : Math.max(0, parseFloat((totalVal - discNum).toFixed(2)));
    const subTotalLine = parseFloat((totalVal - discNum).toFixed(2));

    const attr = attributes.get(invCode);
    const eligibility = posItemService.getItemEligibilityError(attr, {
      allowDeposit: it.isBcrs || it.itemType === "BCRS",
    });
    if (eligibility) {
      const itemError = new Error(`${invCode}: ${eligibility.message}`);
      itemError.statusCode = 400;
      itemError.code = eligibility.errorCode;
      throw itemError;
    }
    const nonTaxItem = Boolean(attr.NonTaxItem ?? it.nonTaxItem);
    const gstPrec = resolveItemGstPrec(
      { NonTaxItem: nonTaxItem, OutputTax: attr.OutputTax },
      billingConfig,
    );
    preparedLines.push({
      it,
      attr,
      invCode,
      qtyNum,
      priceNum,
      totalVal,
      discNum,
      memberDiscNum,
      subTotalLine,
      subTotal: netAmount,
      nonTaxItem,
      gstPrec,
    });
  }
  return preparedLines;
}

function computeSaleSummary(lines, billDiscount, billingConfig) {
  return computePosSummary(
    lines.map((line) => ({
      qty: line.qtyNum,
      price: line.priceNum,
      disc: line.discNum,
      amount: line.subTotal,
      itemType: line.it.itemType,
      nonTaxItem: line.nonTaxItem,
      gstPrec: line.gstPrec,
      gst: calculateLineGst({
        netAmount: line.subTotal,
        gstPrec: line.gstPrec,
        gstType: billingConfig.gstType,
        nonTaxItem: line.nonTaxItem,
      }),
    })),
    billDiscount,
    billingConfig,
  );
}

// ------------------------------------------------------------------------------
// GET /api/cart/temp-sales
// Fetches active cart for a specific terminal from tblTempSales
// ------------------------------------------------------------------------------
router.get("/temp-sales", async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) {
      return res.status(503).json({
        success: false,
        message: "Database is currently unreachable.",
      });
    }

    const terminalCode = getCleanTerminalCode(req.query.terminalCode);
    if (!terminalCode) {
      return res
        .status(400)
        .json({
          success: false,
          message: "terminalCode query parameter is required",
        });
    }

    const billingConfig = await loadCompanyBillingConfig(pool);
    const cartItems = await fetchRawTempSalesCart(
      pool,
      terminalCode,
      billingConfig,
    );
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
    console.error(
      "❌ [CART ERROR] Failed to fetch tblTempSales:",
      error.message,
    );
    return res.status(500).json({
      success: false,
      message: "Failed to fetch cart: " + error.message,
    });
  }
});

// ------------------------------------------------------------------------------
// POST /api/cart/temp-sales/add
// Adds an item to tblTempSales or increments quantity if it exists
// ------------------------------------------------------------------------------
router.post("/temp-sales/add", async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) {
      return res.status(503).json({
        success: false,
        message: "Database is currently unreachable.",
      });
    }

    const {
      terminalCode,
      inventoryCode,
      locationCode,
      cartonBarcode,
      qty = 1,
      disc = 0,
      overridePrice,
      promoName,
      salesman,
      description,
      isScale = false,
      fixedAmount = null,
    } = req.body;

    const termCode = getCleanTerminalCode(terminalCode);
    if (!termCode) {
      return res
        .status(400)
        .json({ success: false, message: "terminalCode is required" });
    }
    if (!inventoryCode) {
      return res
        .status(400)
        .json({ success: false, message: "inventoryCode is required" });
    }

    const invCode = String(inventoryCode).trim();
    const discNum = Number(disc) || 0;
    const effectivePromoName = String(promoName || invCode).trim();

    // 1. Fetch item master info from tblInventory
    const itemReq = pool.request();
    itemReq.input("code", sql.VarChar(50), invCode);
    // JAVITH 19-12-2026,SuMu: Keep fresh branch and item checks and overlap independent reads for each touch add.
    const itemQuery = `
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
        ISNULL(InActive, 0) AS InActive,
        ISNULL(Discontinued, 0) AS Discontinued,
        ISNULL(OpenItem, 0) AS OpenItem,
        ISNULL(AllowZeroPrice, 0) AS AllowZeroPrice,
        ISNULL(SalesmanRequired, 0) AS SalesmanRequired
      FROM tblInventory
      WHERE UPPER(RTRIM(LTRIM(InventoryCode))) = UPPER(@code)
    `;
    const [billingConfig, location, itemRes] = await Promise.all([
      loadCompanyBillingConfig(pool),
      getDbLocationCode(pool, termCode, locationCode, { preferTerminal: true }),
      itemReq.query(itemQuery),
    ]);
    if (!location)
      return res
        .status(400)
        .json({
          success: false,
          message: "Stock location could not be resolved for this terminal.",
        });

    const item = itemRes.recordset[0];
    // JAVITH 19-12-2026,SuMu: Keep the existing voucher and quantity checks and apply the scan eligibility gate to touch requests.
    const eligibility = posItemService.getItemEligibilityError(item);
    if (eligibility) {
      return res
        .status(eligibility.status)
        .json({
          success: false,
          message: eligibility.message,
          errorCode: eligibility.errorCode,
        });
    }

    const carton = cartonBarcode
      ? await posItemService.resolveInventoryCode(
          pool,
          String(cartonBarcode).trim(),
        )
      : null;
    if (
      carton &&
      (!carton.isCarton ||
        carton.resolvedCode?.toUpperCase() !== invCode.toUpperCase())
    ) {
      return res
        .status(400)
        .json({
          success: false,
          message: carton.message || "Carton barcode does not match the item.",
          errorCode: carton.errorCode,
        });
    }
    const effectiveUom = item.UOM || "PCS";
    const uomNorm = posItemService.normalizeQuantityByUOM(qty, effectiveUom);
    if (uomNorm.decimalRejected) {
      return res
        .status(400)
        .json({
          success: false,
          message: "Decimal Quantity Not Allowed For This Item.",
        });
    }
    let qtyNum = uomNorm.qty;
    let rejectedTaps = 0;
    const unitPrice = carton
      ? carton.unitPriceFromCarton
      : overridePrice !== undefined && overridePrice !== null
        ? Number(overridePrice)
        : Number(item.RetailPrice || item.SellingPrice || 0);
    if (
      !Number.isFinite(unitPrice) ||
      unitPrice < 0 ||
      (unitPrice === 0 && !item.AllowZeroPrice) ||
      (item.OpenItem && overridePrice == null)
    ) {
      return res
        .status(400)
        .json({
          success: false,
          errorCode: "PRICE_REQUIRED",
          message: "Please enter a valid price for this item.",
        });
    }
    const displayDesc =
      (description && String(description).trim()) ||
      posItemService.resolveEffectiveDisplayDesc(item, billingConfig);
    const gstPerc = resolveItemGstPrec(item, billingConfig);
    const itemTypeFlag = carton ? "CARTON" : isScale ? "1" : "NORMAL";

    // Negative stock validation when ALLOWNEGATIVESTOCK = 0 and item AllowNegativeStock = 0
    const checkStock =
      !billingConfig.allowNegativeStock &&
      !Boolean(item.AllowNegativeStock) &&
      qtyNum > 0;

    // Voucher mixing check
    const isVoucher = Boolean(item.IsVoucherItem);
    const vReq = pool.request();
    vReq.input("term", sql.VarChar(20), termCode);
    // JAVITH 21-12-2026,SuMu: Combine adjacent reads only. For stock-controlled items keep the matching line read after stock validation.
    // 2. Check if matching row exists (exact code, desc, price, sign, non-scale, non-KG)
    let matchSql = "";
    if (
      itemTypeFlag === "NORMAL" &&
      String(effectiveUom).trim().toUpperCase() !== "KG"
    ) {
      const checkReq = vReq;
      checkReq.input("code", sql.VarChar(50), invCode);
      checkReq.input("desc", sql.VarChar(200), displayDesc);
      checkReq.input(
        "price",
        sql.Decimal(18, 2),
        parseFloat(unitPrice.toFixed(2)),
      );
      checkReq.input("isNegative", sql.Bit, qtyNum < 0 ? 1 : 0);
      matchSql = `
        SELECT TOP 1 TempID, Qty, Discount, Price, Charge, NetDiscount
        FROM tblTempSales
        WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term)
          AND UPPER(RTRIM(LTRIM(InventoryCode))) = UPPER(@code)
          AND UPPER(RTRIM(LTRIM(ISNULL(Description, '')))) = UPPER(@desc)
          AND ABS(ISNULL(Price, 0) - @price) < 0.01
          AND RTRIM(LTRIM(ISNULL(ItemType, 'NORMAL'))) NOT IN ('1', 'BCRS', 'CARTON')
          AND ((@isNegative = 1 AND Qty < 0) OR (@isNegative = 0 AND Qty > 0))
        ORDER BY TempID DESC
      `;
    }

    const vRes = await vReq.query(`
      SELECT TOP 1 ISNULL(inv.IsVoucherItem, 0) AS IsVoucherItem
      FROM tblTempSales ts
      LEFT JOIN tblInventory inv ON UPPER(RTRIM(LTRIM(ts.InventoryCode))) = UPPER(RTRIM(LTRIM(inv.InventoryCode)))
      WHERE UPPER(RTRIM(LTRIM(ts.TerminalCode))) = UPPER(@term)
    ; ${checkStock ? "" : matchSql}`);
    if (
      vRes.recordset.length > 0 &&
      Boolean(vRes.recordset[0].IsVoucherItem) !== isVoucher
    ) {
      return res
        .status(400)
        .json({
          success: false,
          message:
            "System does not allow to mix Normal item with Voucher item!",
        });
    }

    if (checkStock) {
      const [qoh, existingQty] = await Promise.all([
        posItemService.getItemStock(pool, item.InventoryCode, location),
        posItemService.getCartItemQuantity(pool, termCode, invCode),
      ]);
      if (existingQty + qtyNum > qoh) {
        // JAVITH 19-12-2026,SuMu: Match frmPos.vb subItemList_Click (L2158). Accept single taps up to stock, keep typed quantities all-or-nothing.
        const available = Math.floor(qoh - existingQty);
        const repeated =
          req.body.repeatedTaps === true &&
          Number.isInteger(qtyNum) &&
          qtyNum > 1 &&
          !carton &&
          !isScale &&
          !discNum &&
          !item.OpenItem &&
          effectiveUom.trim().toUpperCase() !== "KG";
        if (!repeated || available < 1) {
          return res
            .status(400)
            .json({
              success: false,
              message: `Negative stock not allowed for ${displayDesc}. Available stock: ${qoh}`,
            });
        }
        rejectedTaps = qtyNum - available;
        qtyNum = available;
      }
    }

    let existing = { recordset: [] };
    if (matchSql) {
      existing = checkStock
        ? await vReq.query(matchSql)
        : { recordset: vRes.recordsets[1] };
    }

    let actionType = "inserted";
    let targetTempId = null;
    let finalRowQty = qtyNum;
    let finalLineTotal = 0;
    let snapshot;

    if (existing.recordset.length > 0) {
      actionType = "incremented";
      const existingRow = existing.recordset[0];
      targetTempId = existingRow.TempID;
      finalRowQty = Number(existingRow.Qty) + qtyNum;

      if (finalRowQty === 0) {
        const delZero = pool.request();
        delZero.input("tempId", sql.Int, existingRow.TempID);
        await delZero.query("DELETE FROM tblTempSales WHERE TempID = @tempId");
        actionType = "deleted";
      } else {
        const origPrice = Number(existingRow.Price) || unitPrice;
        const effectivePrice =
          Number(existingRow.Charge) > 0
            ? Number(existingRow.Charge)
            : origPrice;
        // JAVITH 11-12-2026,SuMu: Exact frmPos.vb subAddtoGrid/subCalcTotal parity: when Price Change lowers Charge < Price, keep Discount = (Price - Charge) * Qty and Amount = Charge * Qty (no double discount).
        const isPriceChangedRow = origPrice > 0 && effectivePrice < origPrice;
        const totalDisc = isPriceChangedRow
          ? parseFloat(((origPrice - effectivePrice) * finalRowQty).toFixed(2))
          : Number(existingRow.Discount) + discNum;
        finalLineTotal = isPriceChangedRow
          ? parseFloat((finalRowQty * effectivePrice).toFixed(2))
          : parseFloat((finalRowQty * effectivePrice - totalDisc).toFixed(2));
        const gstAmount = parseFloat(
          calculateLineGst({
            netAmount: finalLineTotal,
            gstPrec: gstPerc,
            gstType: billingConfig.gstType,
            nonTaxItem: Boolean(item.NonTaxItem),
          }).toFixed(2),
        );

        const updateReq = pool.request();
        updateReq.input("tempId", sql.Int, existingRow.TempID);
        updateReq.input("qty", sql.Decimal(18, 4), finalRowQty);
        updateReq.input("disc", sql.Decimal(18, 2), totalDisc);
        updateReq.input("netDisc", sql.Decimal(18, 2), totalDisc);
        updateReq.input("amount", sql.Decimal(18, 2), finalLineTotal);
        updateReq.input("gst", sql.Decimal(18, 2), gstAmount);
        updateReq.input("gstPrec", sql.Decimal(18, 2), gstPerc);
        updateReq.input(
          "promoName",
          sql.VarChar(100),
          effectivePromoName.slice(0, 100),
        );
        const updateSalesman = (salesman && String(salesman).trim()) || "";
        updateReq.input("salesman", sql.VarChar(20), updateSalesman);

        const updated = await writeAndReadCart(updateReq, `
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
        `, termCode, Boolean(item.WebInfo));
        snapshot = updated.snapshot;
      }

      if (Boolean(item.WebInfo)) {
        await syncBcrsDepositForParent(pool, {
          terminalCode: termCode,
          parentCode: invCode,
          parentQty: finalRowQty,
          salesman: salesman || "",
          billingConfig,
        });
      }
    } else {
      const grossLine =
        itemTypeFlag === "1" &&
        fixedAmount !== null &&
        fixedAmount !== undefined
          ? Number(fixedAmount)
          : qtyNum * unitPrice;
      finalLineTotal = parseFloat((grossLine - discNum).toFixed(2));
      const gstAmount = parseFloat(
        calculateLineGst({
          netAmount: finalLineTotal,
          gstPrec: gstPerc,
          gstType: billingConfig.gstType,
          nonTaxItem: Boolean(item.NonTaxItem),
        }).toFixed(2),
      );
      const chargeCol =
        itemTypeFlag === "1" &&
        fixedAmount !== null &&
        fixedAmount !== undefined
          ? Number(fixedAmount)
          : unitPrice;

      let effectiveSalesman = (salesman && String(salesman).trim()) || "";
      if (!effectiveSalesman) {
        const salesmanResolution = await resolveSalesmanValue(pool, {
          inventoryCode: invCode,
          departmentCode: item.Department,
          itemSalesmanRequired: item.SalesmanRequired,
          cashierId: "",
          terminalCode: termCode,
          locationCode: location,
        });
        effectiveSalesman = salesmanResolution.salesman;
      }

      const insertReq = pool.request();
      insertReq.input("term", sql.VarChar(20), termCode);
      insertReq.input("code", sql.VarChar(50), invCode);
      insertReq.input("desc", sql.VarChar(200), displayDesc.slice(0, 200));
      insertReq.input("qty", sql.Decimal(18, 4), qtyNum);
      insertReq.input("dept", sql.VarChar(50), item.Department);
      insertReq.input("brand", sql.VarChar(50), item.Brand);
      insertReq.input("cat", sql.VarChar(50), item.Category);
      insertReq.input(
        "avgCost",
        sql.Decimal(18, 2),
        Number(item.AverageCost || 0),
      );
      insertReq.input(
        "price",
        sql.Decimal(18, 2),
        parseFloat(unitPrice.toFixed(2)),
      );
      insertReq.input("charge", sql.Decimal(18, 4), chargeCol);
      insertReq.input("disc", sql.Decimal(18, 2), discNum);
      insertReq.input("netDisc", sql.Decimal(18, 2), discNum);
      insertReq.input("gstPrec", sql.Decimal(18, 2), gstPerc);
      insertReq.input("gst", sql.Decimal(18, 2), gstAmount);
      insertReq.input("amount", sql.Decimal(18, 2), finalLineTotal);
      insertReq.input(
        "salesman",
        sql.VarChar(20),
        effectiveSalesman.slice(0, 20),
      );
      insertReq.input(
        "promoName",
        sql.VarChar(100),
        effectivePromoName.slice(0, 100),
      );
      insertReq.input("memDisc", sql.Decimal(18, 2), 0);
      insertReq.input("itemType", sql.VarChar(50), itemTypeFlag);
      insertReq.input("memName", sql.VarChar(100), "");

      const inserted = await writeAndReadCart(insertReq, `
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
      `, termCode, Boolean(item.WebInfo));
      snapshot = inserted.snapshot;
      targetTempId = inserted.result.recordset[0]?.TempID;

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

    // JAVITH 19-12-2026,SuMu: Keep the full promotion calculation with the same billing settings used for this add.
    const { cartItems, summary } = await recalculateAndSyncTempCart(
      pool,
      termCode,
      { locationCode: location, billingConfig, snapshot },
    );

    return res.status(actionType === "inserted" ? 201 : 200).json({
      success: true,
      action: actionType,
      tempId: targetTempId,
      rejectedTaps,
      qty: finalRowQty,
      amount: finalLineTotal,
      cartItems,
      summary,
      billingConfig,
    });
  } catch (error) {
    console.error(
      "❌ [CART ERROR] Failed to add to tblTempSales:",
      error.message,
    );
    return res.status(500).json({
      success: false,
      message: "Failed to add item to cart: " + error.message,
    });
  }
});

// ------------------------------------------------------------------------------
// POST /api/cart/temp-sales/update-qty
// Updates quantity (+1 / -1 / specific) for an item by code or TempID
// ------------------------------------------------------------------------------
router.post("/temp-sales/update-qty", async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool)
      return res
        .status(503)
        .json({ success: false, message: "DB unreachable" });

    const {
      terminalCode,
      inventoryCode,
      delta,
      exactQty,
      tempId,
      locationCode,
    } = req.body;
    const termCode = getCleanTerminalCode(terminalCode);
    if (!termCode)
      return res
        .status(400)
        .json({ success: false, message: "terminalCode is required" });

    const invCode = String(inventoryCode || "").trim();
    const billingConfig = await loadCompanyBillingConfig(pool);
    const location = await getDbLocationCode(pool, termCode, locationCode, {
      preferTerminal: true,
    });
    if (!location)
      return res
        .status(400)
        .json({
          success: false,
          message: "Stock location could not be resolved for this terminal.",
        });

    const request = pool.request();
    request.input("term", sql.VarChar(20), termCode);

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

    const parsedTempId =
      tempId !== undefined && tempId !== null
        ? parseInt(String(tempId), 10)
        : NaN;
    const isValidDbTempId =
      !isNaN(parsedTempId) && parsedTempId > 0 && parsedTempId < 2147483647;

    if (isValidDbTempId) {
      request.input("tempId", sql.Int, parsedTempId);
      findQuery += ` AND ts.TempID = @tempId`;
    } else if (invCode) {
      request.input("code", sql.VarChar(50), invCode);
      findQuery += ` AND UPPER(RTRIM(LTRIM(ts.InventoryCode))) = UPPER(@code) ORDER BY ts.TempID DESC`;
    } else {
      return res
        .status(400)
        .json({
          success: false,
          message: "inventoryCode or tempId is required",
        });
    }

    const existing = await request.query(findQuery);

    if (existing.recordset.length === 0) {
      return res
        .status(404)
        .json({ success: false, message: "Item not in cart" });
    }

    const row = existing.recordset[0];
    if (
      String(row.ItemType || "").toUpperCase() === "BCRS" ||
      String(row.Description || "")
        .trim()
        .toUpperCase() === "BCRS DEPOSIT"
    ) {
      return res
        .status(400)
        .json({
          success: false,
          message: "Direct modification of BCRS DEPOSIT is not allowed.",
        });
    }

    const rawNextQty =
      exactQty !== undefined && exactQty !== null
        ? Number(exactQty)
        : Number(row.Qty) + Number(delta || 0);

    if (rawNextQty === 0) {
      // JAVITH 16-12-2026,SuMu: Log removed item to tblPosSalesDetailCLEAR via sp_SalesDetailClear when '-' button reduces qty to 0 (do not swallow SQL errors).
      const spReq = pool.request();
      const itemPrice =
        Number(row.Charge) > 0 ? Number(row.Charge) : Number(row.Price || 0);
      const itemQty = Number(row.Qty || 1);
      const itemDisc = Number(row.Discount || 0);
      const itemAmt = Number(row.Amount || itemQty * itemPrice - itemDisc);
      console.log("[UPDATE-QTY] Executing sp_SalesDetailClear (qty->0):", {
        invCode: row.InventoryCode,
        itemQty,
        itemPrice,
        itemAmt,
        loc: location,
      });
      spReq.input("InvoiceNo", sql.Char(15), "DELETE");
      spReq.input(
        "InventoryCode",
        sql.Char(20),
        String(row.InventoryCode || "")
          .trim()
          .slice(0, 20),
      );
      spReq.input(
        "Description",
        sql.Char(50),
        String(row.Description || "")
          .trim()
          .slice(0, 50),
      );
      spReq.input("Qty", sql.Decimal(18, 2), itemQty);
      spReq.input("Price", sql.Decimal(18, 2), itemPrice);
      spReq.input(
        "TotalValue",
        sql.Decimal(18, 2),
        parseFloat((itemQty * itemPrice).toFixed(2)),
      );
      spReq.input("Discount", sql.Decimal(18, 2), itemDisc);
      spReq.input("NetDiscount", sql.Decimal(18, 2), itemDisc);
      spReq.input("NetAmount", sql.Decimal(18, 2), itemAmt);
      spReq.input("ActualSales", sql.Decimal(18, 2), itemAmt);
      spReq.input("Gst", sql.Decimal(18, 4), 0);
      spReq.input(
        "SalesmanId",
        sql.Char(10),
        String(row.Salesman || "")
          .trim()
          .slice(0, 10),
      );
      spReq.input("DeptCode", sql.Char(10), "");
      spReq.input("CategoryCode", sql.Char(10), "");
      spReq.input("BrandCode", sql.Char(10), "");
      spReq.input("UserID", sql.Char(10), "");
      spReq.input("LocationCode", sql.Char(10), location.slice(0, 10));
      spReq.input("MemberDiscount", sql.Decimal(18, 2), 0);
      spReq.input(
        "GSTType",
        sql.Char(10),
        String(billingConfig.gstType || "Z").slice(0, 10),
      );
      await spReq.execute("sp_SalesDetailClear");

      const delReq = pool.request();
      delReq.input("tempId", sql.Int, row.TempID);
      await delReq.query(`DELETE FROM tblTempSales WHERE TempID = @tempId`);
      if (Boolean(row.WebInfo)) {
        await syncBcrsDepositForParent(pool, {
          terminalCode: termCode,
          parentCode: row.InventoryCode,
          parentQty: row.Qty,
          salesman: row.Salesman || "",
          billingConfig,
        });
      }
      const { cartItems, summary } = await recalculateAndSyncTempCart(
        pool,
        termCode,
        { locationCode: location },
      );
      return res
        .status(200)
        .json({
          success: true,
          action: "deleted",
          deletedTempId: row.TempID,
          cartItems,
          summary,
          billingConfig,
        });
    }

    const uomNorm = posItemService.normalizeQuantityByUOM(
      rawNextQty,
      row.UOM || "PCS",
    );
    if (uomNorm.decimalRejected) {
      return res
        .status(400)
        .json({
          success: false,
          message: "Decimal Quantity Not Allowed For This Item.",
        });
    }
    let nextQty = uomNorm.qty;
    let rejectedTaps = 0;

    // Negative stock check on increase
    if (
      !billingConfig.allowNegativeStock &&
      !Boolean(row.AllowNegativeStock) &&
      nextQty > Number(row.Qty)
    ) {
      const [qoh, inCartQty] = await Promise.all([
        posItemService.getItemStock(pool, row.InventoryCode, location),
        posItemService.getCartItemQuantity(pool, termCode, row.InventoryCode),
      ]);
      if (inCartQty - Number(row.Qty) + nextQty > qoh) {
        // JAVITH 19-12-2026,SuMu: Keep the exact-quantity gate and apply the available whole units for rapid plus taps.
        const available = Math.floor(qoh - inCartQty);
        if (
          req.body.repeatedTaps !== true ||
          exactQty != null ||
          !Number.isInteger(delta) ||
          delta <= 1 ||
          available < 1 ||
          Number(row.Qty) <= 0 ||
          row.ItemType !== "NORMAL"
        ) {
          return res
            .status(400)
            .json({
              success: false,
              message: `Negative stock not allowed for ${row.Description}. Available stock: ${qoh}`,
            });
        }
        rejectedTaps = delta - available;
        nextQty = Number(row.Qty) + available;
      }
    }

    const isScaleRow = String(row.ItemType || "").toUpperCase() === "1";
    const isCartonRow = String(row.ItemType || "").toUpperCase() === "CARTON";
    // Keep the exact carton gross when changing its base-unit quantity, even if the posted unit price rounds to cents.
    const itemPrice = isCartonRow
      ? (Number(row.Amount) + Number(row.Discount || 0)) / Number(row.Qty)
      : !isScaleRow && Number(row.Charge) > 0
        ? Number(row.Charge)
        : Number(row.Price) || 0;
    const itemDisc = Number(row.Discount) || 0;
    const itemGstPrec = resolveItemGstPrec(
      {
        NonTaxItem: Boolean(row.NonTaxItem),
        OutputTax: row.OutputTax || row.GstPrec,
      },
      billingConfig,
    );
    const baseAmount =
      nextQty < 0
        ? parseFloat((nextQty * itemPrice - itemDisc).toFixed(2))
        : Math.max(0, parseFloat((nextQty * itemPrice - itemDisc).toFixed(2)));
    const baseGst = parseFloat(
      calculateLineGst({
        netAmount: baseAmount,
        gstPrec: itemGstPrec,
        gstType: billingConfig.gstType,
        nonTaxItem: Boolean(row.NonTaxItem),
      }).toFixed(2),
    );

    // JAVITH 16-12-2026,SuMu: Log decremented qty to tblPosSalesDetailCLEAR via sp_SalesDetailClear whenever '-' button is clicked (do not swallow SQL errors).
    const isQtyDecreased =
      Number(delta || 0) < 0 ||
      (exactQty !== undefined &&
        exactQty !== null &&
        Number(exactQty) < Number(row.Qty));
    if (isQtyDecreased) {
      const spReq = pool.request();
      const decQty =
        Number(delta || 0) < 0
          ? Math.abs(Number(delta))
          : parseFloat((Number(row.Qty) - Number(exactQty)).toFixed(4));
      const decVal = parseFloat((decQty * itemPrice).toFixed(2));
      console.log(
        "[UPDATE-QTY] Executing sp_SalesDetailClear (qty decreased):",
        {
          invCode: row.InventoryCode,
          decQty,
          itemPrice,
          decVal,
          loc: location,
        },
      );
      spReq.input("InvoiceNo", sql.Char(15), "DELETE");
      spReq.input(
        "InventoryCode",
        sql.Char(20),
        String(row.InventoryCode || "")
          .trim()
          .slice(0, 20),
      );
      spReq.input(
        "Description",
        sql.Char(50),
        String(row.Description || "")
          .trim()
          .slice(0, 50),
      );
      spReq.input("Qty", sql.Decimal(18, 2), decQty);
      spReq.input("Price", sql.Decimal(18, 2), itemPrice);
      spReq.input("TotalValue", sql.Decimal(18, 2), decVal);
      spReq.input("Discount", sql.Decimal(18, 2), 0);
      spReq.input("NetDiscount", sql.Decimal(18, 2), 0);
      spReq.input("NetAmount", sql.Decimal(18, 2), decVal);
      spReq.input("ActualSales", sql.Decimal(18, 2), decVal);
      spReq.input("Gst", sql.Decimal(18, 4), 0);
      spReq.input(
        "SalesmanId",
        sql.Char(10),
        String(row.Salesman || "")
          .trim()
          .slice(0, 10),
      );
      spReq.input("DeptCode", sql.Char(10), "");
      spReq.input("CategoryCode", sql.Char(10), "");
      spReq.input("BrandCode", sql.Char(10), "");
      spReq.input("UserID", sql.Char(10), "");
      spReq.input("LocationCode", sql.Char(10), location.slice(0, 10));
      spReq.input("MemberDiscount", sql.Decimal(18, 2), 0);
      spReq.input(
        "GSTType",
        sql.Char(10),
        String(billingConfig.gstType || "Z").slice(0, 10),
      );
      await spReq.execute("sp_SalesDetailClear");
    }

    const upReq = pool.request();
    upReq.input("tempId", sql.Int, row.TempID);
    upReq.input("qty", sql.Decimal(18, 4), nextQty);
    upReq.input("amt", sql.Decimal(18, 2), baseAmount);
    upReq.input("gstPrec", sql.Decimal(18, 2), itemGstPrec);
    upReq.input("gst", sql.Decimal(18, 2), baseGst);

    await upReq.query(`
      UPDATE tblTempSales
      SET Qty = @qty,
          Amount = @amt,
          GstPrec = @gstPrec,
          GST = @gst
      WHERE TempID = @tempId
    `);

    if (Boolean(row.WebInfo)) {
      // Keep both deposit groups in sync if an edited line switches between a sale and a return.
      if (Math.sign(nextQty) !== Math.sign(Number(row.Qty))) {
        await syncBcrsDepositForParent(pool, {
          terminalCode: termCode,
          parentCode: row.InventoryCode,
          parentQty: row.Qty,
          salesman: row.Salesman || "",
          billingConfig,
        });
      }
      await syncBcrsDepositForParent(pool, {
        terminalCode: termCode,
        parentCode: row.InventoryCode,
        parentQty: nextQty,
        salesman: row.Salesman || "",
        billingConfig,
      });
    }

    const { cartItems, summary } = await recalculateAndSyncTempCart(
      pool,
      termCode,
      { locationCode: location, billingConfig },
    );

    return res
      .status(200)
      .json({
        success: true,
        action: "updated",
        qty: nextQty,
        rejectedTaps,
        cartItems,
        summary,
        billingConfig,
      });
  } catch (error) {
    console.error(
      "❌ [CART ERROR] Failed to update qty in tblTempSales:",
      error.message,
    );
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
router.post("/temp-sales/update-discount", async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool)
      return res
        .status(503)
        .json({ success: false, message: "DB unreachable" });

    const { terminalCode, inventoryCode, discountAmount, discountPerc } =
      req.body;
    const termCode = getCleanTerminalCode(terminalCode);
    if (!termCode)
      return res
        .status(400)
        .json({ success: false, message: "terminalCode is required" });

    const invCode = String(inventoryCode || "").trim();
    if (!invCode)
      return res
        .status(400)
        .json({ success: false, message: "inventoryCode is required" });

    const request = pool.request();
    request.input("term", sql.VarChar(20), termCode);
    request.input("code", sql.VarChar(50), invCode);

    const existing = await request.query(`
      SELECT TOP 1 TempID, Qty, Price, Discount, Amount, GstPrec
      FROM tblTempSales
      WHERE RTRIM(LTRIM(TerminalCode)) = @term AND RTRIM(LTRIM(InventoryCode)) = @code
      ORDER BY TempID DESC
    `);

    if (existing.recordset.length === 0) {
      return res
        .status(404)
        .json({ success: false, message: "Item not in cart" });
    }

    const row = existing.recordset[0];
    const qty = Number(row.Qty) || 1;
    const price = Number(row.Price) || 0;
    const grossTotal = qty * price;

    let finalDisc = 0;
    if (
      discountPerc !== undefined &&
      discountPerc !== null &&
      discountPerc !== ""
    ) {
      const perc = Number(discountPerc) || 0;
      finalDisc = parseFloat(((grossTotal * perc) / 100).toFixed(2));
    } else if (
      discountAmount !== undefined &&
      discountAmount !== null &&
      discountAmount !== ""
    ) {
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
      }).toFixed(2),
    );

    // JAVITH 16-12-2026,SuMu: Log decremented qty to tblPosSalesDetailCLEAR via sp_SalesDetailClear whenever '-' button is clicked (do not swallow SQL errors).
    const isQtyDecreased =
      Number(delta || 0) < 0 ||
      (exactQty !== undefined &&
        exactQty !== null &&
        Number(exactQty) < Number(row.Qty));
    if (isQtyDecreased) {
      const spReq = pool.request();
      const decQty =
        Number(delta || 0) < 0
          ? Math.abs(Number(delta))
          : parseFloat((Number(row.Qty) - Number(exactQty)).toFixed(4));
      const decVal = parseFloat((decQty * itemPrice).toFixed(2));
      console.log(
        "[UPDATE-QTY] Executing sp_SalesDetailClear (qty decreased):",
        {
          invCode: row.InventoryCode,
          decQty,
          itemPrice,
          decVal,
          loc: billingConfig.locationCode,
        },
      );
      spReq.input("InvoiceNo", sql.Char(15), "DELETE");
      spReq.input(
        "InventoryCode",
        sql.Char(20),
        String(row.InventoryCode || "")
          .trim()
          .slice(0, 20),
      );
      spReq.input(
        "Description",
        sql.Char(50),
        String(row.Description || "")
          .trim()
          .slice(0, 50),
      );
      spReq.input("Qty", sql.Decimal(18, 2), decQty);
      spReq.input("Price", sql.Decimal(18, 2), itemPrice);
      spReq.input("TotalValue", sql.Decimal(18, 2), decVal);
      spReq.input("Discount", sql.Decimal(18, 2), 0);
      spReq.input("NetDiscount", sql.Decimal(18, 2), 0);
      spReq.input("NetAmount", sql.Decimal(18, 2), decVal);
      spReq.input("ActualSales", sql.Decimal(18, 2), decVal);
      spReq.input("Gst", sql.Decimal(18, 4), 0);
      spReq.input(
        "SalesmanId",
        sql.Char(10),
        String(row.Salesman || "")
          .trim()
          .slice(0, 10),
      );
      spReq.input("DeptCode", sql.Char(10), "");
      spReq.input("CategoryCode", sql.Char(10), "");
      spReq.input("BrandCode", sql.Char(10), "");
      spReq.input("UserID", sql.Char(10), "");
      spReq.input(
        "LocationCode",
        sql.Char(10),
        String(billingConfig.locationCode || "")
          .trim()
          .slice(0, 10),
      );
      spReq.input("MemberDiscount", sql.Decimal(18, 2), 0);
      spReq.input(
        "GSTType",
        sql.Char(10),
        String(billingConfig.gstType || "Z").slice(0, 10),
      );
      await spReq.execute("sp_SalesDetailClear");
    }

    const upReq = pool.request();
    upReq.input("tempId", sql.Int, row.TempID);
    upReq.input("disc", sql.Decimal(18, 2), finalDisc);
    upReq.input("amt", sql.Decimal(18, 2), newAmount);
    upReq.input("gst", sql.Decimal(18, 2), gstAmount);

    await upReq.query(`
      UPDATE tblTempSales
      SET Discount = @disc,
          NetDiscount = @disc,
          Amount = @amt,
          GST = @gst
      WHERE TempID = @tempId
    `);

    const { cartItems, summary } = await recalculateAndSyncTempCart(
      pool,
      termCode,
    );

    return res.status(200).json({
      success: true,
      action: "updated",
      discount: finalDisc,
      amount: newAmount,
      cartItems,
      summary,
    });
  } catch (error) {
    console.error(
      "❌ [CART ERROR] Failed to update discount in tblTempSales:",
      error.message,
    );
    return res.status(500).json({ success: false, message: error.message });
  }
});

// ------------------------------------------------------------------------------
// POST /api/cart/temp-sales/update-price
// Updates price for an item by code or TempID in tblTempSales & recalculates promotions
// ------------------------------------------------------------------------------
router.post("/temp-sales/update-price", async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool)
      return res
        .status(503)
        .json({ success: false, message: "DB unreachable" });

    const { terminalCode, inventoryCode, newPrice, tempId } = req.body;
    const termCode = getCleanTerminalCode(terminalCode);
    if (!termCode)
      return res
        .status(400)
        .json({ success: false, message: "terminalCode is required" });
    const limits = await loadCashierLimits(pool, req, termCode);
    if (!limits)
      return res
        .status(401)
        .json({
          success: false,
          message: "Sign in at this terminal to change prices.",
        });

    const priceNum = parseFloat(newPrice);
    if (isNaN(priceNum) || priceNum < 0) {
      return res
        .status(400)
        .json({ success: false, message: "Valid newPrice is required" });
    }

    const request = pool.request();
    request.input("term", sql.VarChar(20), termCode);
    request.input("price", sql.Decimal(18, 2), priceNum);

    let targetTempId = null;
    const parsedPriceTempId =
      tempId !== undefined && tempId !== null
        ? parseInt(String(tempId), 10)
        : NaN;
    if (
      !isNaN(parsedPriceTempId) &&
      parsedPriceTempId > 0 &&
      parsedPriceTempId < 2147483647
    ) {
      targetTempId = parsedPriceTempId;
    }

    if (!targetTempId) {
      const invCode = String(inventoryCode || "").trim();
      if (!invCode)
        return res
          .status(400)
          .json({
            success: false,
            message: "inventoryCode or tempId is required",
          });
      request.input("code", sql.VarChar(50), invCode);
      const findRes = await request.query(`
        SELECT TOP 1 TempID, Qty, Discount, GstPrec
        FROM tblTempSales
        WHERE RTRIM(LTRIM(TerminalCode)) = @term AND RTRIM(LTRIM(InventoryCode)) = @code
        ORDER BY TempID DESC
      `);
      if (findRes.recordset.length === 0) {
        return res
          .status(404)
          .json({ success: false, message: "Item not in cart" });
      }
      targetTempId = findRes.recordset[0].TempID;
    }

    // JAVITH 11-12-2026,SuMu: Exact frmPos.vb subAddtoGrid/subCalcTotal parity:
    // If newPrice < original Price, keep original Price in Price, store newPrice in Charge, Discount = (Price - newPrice) * Qty, Amount = newPrice * Qty.
    // If newPrice >= original Price, update Price = newPrice, Charge = newPrice, Discount = 0, Amount = newPrice * Qty.
    const curRowRes = await pool
      .request()
      .input("tempId", sql.Int, targetTempId)
      .input("term", sql.VarChar(20), termCode)
      .query(
        `SELECT TOP 1 Qty, Price, Charge FROM tblTempSales WHERE TempID = @tempId AND RTRIM(LTRIM(TerminalCode)) = @term`,
      );
    const curRow = curRowRes.recordset[0];
    if (!curRow)
      return res
        .status(404)
        .json({ success: false, message: "Item not in cart" });
    const qtyNum = Number(curRow.Qty || 1);
    const origPrice = Number(curRow.Price || 0);
    // JAVITH 19-12-2026,SuMu: Keep the existing Price/Charge calculation after checking the NEW cashier-group limit.
    const floor = minimumPrice(origPrice, limits.maxPriceChangeAllowed);
    if (priceNum < floor) {
      return res
        .status(400)
        .json({
          success: false,
          message: `Cashier price change limit exceeded. Minimum price: $${floor.toFixed(2)}.`,
        });
    }
    const isLowerPrice = origPrice > 0 && priceNum < origPrice;
    const updatedPriceCol = isLowerPrice ? origPrice : priceNum;
    const priceDiffDisc = isLowerPrice
      ? parseFloat(((origPrice - priceNum) * qtyNum).toFixed(2))
      : 0;
    const finalAmount = parseFloat((priceNum * qtyNum).toFixed(2));

    // Update item price, charge, discount, netDiscount, & amount in tblTempSales
    const upReq = pool.request();
    upReq.input("tempId", sql.Int, targetTempId);
    upReq.input("term", sql.VarChar(20), termCode);
    upReq.input("price", sql.Decimal(18, 2), updatedPriceCol);
    upReq.input("charge", sql.Decimal(18, 4), priceNum);
    upReq.input("discount", sql.Decimal(18, 2), priceDiffDisc);
    upReq.input("amount", sql.Decimal(18, 2), finalAmount);
    await upReq.query(`
      UPDATE tblTempSales
      SET Price = @price,
          Charge = @charge,
          Discount = @discount,
          NetDiscount = @discount,
          Amount = @amount
      WHERE TempID = @tempId AND RTRIM(LTRIM(TerminalCode)) = @term
    `);

    const { cartItems, summary } = await recalculateAndSyncTempCart(
      pool,
      termCode,
    );

    return res.status(200).json({
      success: true,
      action: "price_updated",
      newPrice: priceNum,
      cartItems,
      summary,
    });
  } catch (error) {
    console.error(
      "❌ [CART ERROR] Failed to update price in tblTempSales:",
      error.message,
    );
    return res.status(500).json({ success: false, message: error.message });
  }
});

router.post("/temp-sales/update-desc", async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool)
      return res
        .status(503)
        .json({ success: false, message: "DB unreachable" });

    const { terminalCode, inventoryCode, description, tempId } = req.body;
    const termCode = getCleanTerminalCode(terminalCode);
    if (!termCode)
      return res
        .status(400)
        .json({ success: false, message: "terminalCode is required" });

    const newDesc = String(description || "").trim();
    if (!newDesc)
      return res
        .status(400)
        .json({ success: false, message: "description is required" });

    const request = pool.request();
    request.input("term", sql.VarChar(20), termCode);
    request.input("desc", sql.VarChar(200), newDesc);

    if (tempId) {
      request.input("tempId", sql.Int, tempId);
      await request.query(`
        UPDATE tblTempSales
        SET Description = @desc
        WHERE TempID = @tempId AND RTRIM(LTRIM(TerminalCode)) = @term;

        UPDATE tblDisplaySales
        SET Description = @desc
        WHERE TempID = @tempId AND RTRIM(LTRIM(TerminalCode)) = @term;
      `);
    } else {
      const invCode = String(inventoryCode || "").trim();
      if (!invCode)
        return res
          .status(400)
          .json({
            success: false,
            message: "inventoryCode or tempId is required",
          });
      request.input("code", sql.VarChar(50), invCode);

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

    return res
      .status(200)
      .json({ success: true, action: "updated", description: newDesc });
  } catch (error) {
    console.error(
      "Failed to update description in tblTempSales:",
      error.message,
    );
    return res.status(500).json({ success: false, message: error.message });
  }
});

// POST /api/cart/temp-sales/update-salesman
// Updates the assigned Salesman for a specific cart row in tblTempSales
// ------------------------------------------------------------------------------
router.post("/temp-sales/update-salesman", async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool)
      return res
        .status(503)
        .json({ success: false, message: "DB unreachable" });

    const { terminalCode, inventoryCode, tempId, salesman } = req.body;
    const termCode = getCleanTerminalCode(terminalCode);
    if (!termCode)
      return res
        .status(400)
        .json({ success: false, message: "terminalCode is required" });

    const newSalesman = String(salesman || "").trim();
    if (!newSalesman)
      return res
        .status(400)
        .json({ success: false, message: "salesman is required" });

    const request = pool.request();
    request.input("term", sql.VarChar(20), termCode);
    request.input("salesman", sql.VarChar(20), newSalesman);

    if (tempId) {
      request.input("tempId", sql.Int, tempId);
      await request.query(`
        UPDATE tblTempSales
        SET Salesman = @salesman
        WHERE TempID = @tempId AND UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term);
      `);
    } else {
      const invCode = String(inventoryCode || "").trim();
      if (!invCode)
        return res
          .status(400)
          .json({
            success: false,
            message: "inventoryCode or tempId is required",
          });
      request.input("code", sql.VarChar(50), invCode);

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

    return res
      .status(200)
      .json({
        success: true,
        action: "salesman_updated",
        salesman: newSalesman,
      });
  } catch (error) {
    console.error("Failed to update salesman in tblTempSales:", error.message);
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
router.delete("/temp-sales/item", async (req, res) => {
  const pool = await getPool();
  if (!pool)
    return res.status(503).json({ success: false, message: "DB unreachable" });

  const { terminalCode, inventoryCode, cashierId, tempId } = req.body;
  const termCode = getCleanTerminalCode(terminalCode);
  if (!termCode)
    return res
      .status(400)
      .json({ success: false, message: "terminalCode is required" });

  const invCode = String(inventoryCode || "").trim();
  if (!invCode)
    return res
      .status(400)
      .json({ success: false, message: "inventoryCode is required" });

  // JAVITH 02-12-2026,SuMu: Kept cashierId audit parameter; removed silent 'UPS' fallback so missing cashier fails validation.
  const cId = String(cashierId || "").trim();
  if (!cId)
    return res
      .status(400)
      .json({
        success: false,
        code: "CASHIER_REQUIRED",
        message: "cashierId is required",
      });

  // Rule 1: BCRS DEPOSIT validation (frmPos.vb L2733, L3393, L4166)
  if (
    invCode.toUpperCase() === "BCRS DEPOSIT" ||
    invCode.toUpperCase().includes("BCRS")
  ) {
    return res.status(400).json({
      success: false,
      message: "Deletion of BCRS DEPOSIT is not allowed.",
    });
  }

  const billingConfig = await loadCompanyBillingConfig(pool);
  const parsedTempId =
    tempId !== undefined && tempId !== null
      ? parseInt(String(tempId), 10)
      : NaN;
  const hasValidTempId =
    !isNaN(parsedTempId) && parsedTempId > 0 && parsedTempId < 2147483647;

  const transaction = new sql.Transaction(pool);
  try {
    await transaction.begin();

    const initialReq = new sql.Request(transaction);
    initialReq.input("term", sql.VarChar(20), termCode);
    initialReq.input("code", sql.VarChar(50), invCode);
    if (hasValidTempId) initialReq.input("tempId", sql.Int, parsedTempId);

    const itemWhere = hasValidTempId
      ? "TempID = @tempId AND UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term)"
      : "UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term) AND UPPER(RTRIM(LTRIM(InventoryCode))) = UPPER(@code)";

    const initialRes = await initialReq.query(`
      SELECT TOP 1 *
      FROM tblTempSales
      WHERE ${itemWhere}
      ORDER BY TempID DESC;

      -- JAVITH 02-12-2026,SuMu: Kept tblMaTerminal -> tblMaCompany priority; removed hardcoded 'HQ' fallback.
      SELECT TOP 1 
        COALESCE(
          NULLIF(RTRIM(LTRIM(term.LocationCode)), ''),
          NULLIF(RTRIM(LTRIM(comp.LocationCode)), '')
        ) AS LocationCode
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
    const locCode = String(
      initialRes.recordsets[1]?.[0]?.LocationCode || "",
    ).trim();
    if (!locCode) {
      await transaction.rollback();
      return res.status(400).json({
        success: false,
        code: "LOCATION_REQUIRED",
        message:
          "locationCode could not be resolved from tblMaTerminal or tblMaCompany.",
      });
    }
    const invInfo = initialRes.recordsets[2]?.[0];

    if (
      String(item?.Description || invInfo?.Description || "")
        .trim()
        .toUpperCase() === "BCRS DEPOSIT"
    ) {
      await transaction.rollback();
      return res.status(400).json({
        success: false,
        message: "Deletion of BCRS DEPOSIT is not allowed.",
      });
    }

    let qtyNum = Number(item?.Qty || 1);
    let priceNum = Number(item?.Price || 0);
    let discNum = Number(item?.Discount || 0);
    let netDiscNum = Number(item?.NetDiscount || 0);
    let lineTotal = parseFloat((qtyNum * priceNum).toFixed(2));
    let lineNet = parseFloat((lineTotal - discNum).toFixed(2));
    let gstNum = Number(item?.GST || 0);
    let salesmanId = (item?.Salesman || "").trim();

    const description = String(
      item?.Description || invInfo?.Description || invCode,
    ).trim();
    if (priceNum === 0 && invInfo?.SellingPrice) {
      priceNum = Number(invInfo.SellingPrice);
      lineTotal = parseFloat((qtyNum * priceNum).toFixed(2));
      lineNet = lineTotal;
    }

    const deptCode = (invInfo?.DeptCode || item?.Department || "").trim();
    const catCode = (invInfo?.CategoryCode || item?.Category || "").trim();
    const brandCode = (invInfo?.BrandCode || item?.Brand || "").trim();

    // 3. Save deleted item history via sp_SalesDetailClear
    const spReq = new sql.Request(transaction);
    spReq.input("InvoiceNo", sql.Char(15), "DELETE");
    spReq.input("InventoryCode", sql.Char(20), invCode.slice(0, 20));
    spReq.input("Description", sql.Char(50), description.slice(0, 50));
    spReq.input("Qty", sql.Decimal(18, 2), qtyNum);
    spReq.input("Price", sql.Decimal(18, 2), priceNum);
    spReq.input("TotalValue", sql.Decimal(18, 2), lineTotal);
    spReq.input("Discount", sql.Decimal(18, 2), discNum);
    spReq.input("NetDiscount", sql.Decimal(18, 2), netDiscNum);
    spReq.input("NetAmount", sql.Decimal(18, 2), lineNet);
    spReq.input("ActualSales", sql.Decimal(18, 2), lineNet);
    spReq.input("Gst", sql.Decimal(18, 4), gstNum);
    spReq.input("SalesmanId", sql.Char(10), salesmanId.slice(0, 10));
    spReq.input("DeptCode", sql.Char(10), deptCode.slice(0, 10));
    spReq.input("CategoryCode", sql.Char(10), catCode.slice(0, 10));
    spReq.input("BrandCode", sql.Char(10), brandCode.slice(0, 10));
    spReq.input("UserID", sql.Char(10), cId.slice(0, 10));
    spReq.input("LocationCode", sql.Char(10), locCode.slice(0, 10));
    spReq.input(
      "MemberDiscount",
      sql.Decimal(18, 2),
      Number(item?.MemDiscount || 0),
    );
    spReq.input(
      "GSTType",
      sql.Char(10),
      String(billingConfig.gstType || "Z").slice(0, 10),
    );

    await spReq.execute("sp_SalesDetailClear");

    // 4 & 5. Delete the item (plus paired child BCRS DEPOSIT row if parent deleted, frmPos.vb L4537, L4662)
    const delReq = new sql.Request(transaction);
    delReq.input("term", sql.VarChar(20), termCode);
    delReq.input("code", sql.VarChar(50), invCode);
    const signSuffix = qtyNum < 0 ? "NEG" : "POS";
    delReq.input(
      "bcrsTag",
      sql.VarChar(100),
      `PARENT:${invCode.toUpperCase()}:${signSuffix}`,
    );
    if (hasValidTempId) delReq.input("tempId", sql.Int, parsedTempId);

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
    const { cartItems, summary } = await recalculateAndSyncTempCart(
      pool,
      termCode,
      {
        billDiscount: nextBillDisc,
        locationCode: locCode,
      },
    );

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
    try {
      await transaction.rollback();
    } catch {}
    console.error("❌ [CART DELETE ERROR]:", error.message, {
      procName: error.procName,
      lineNumber: error.lineNumber,
      number: error.number,
    });
    return res.status(500).json({ success: false, message: error.message });
  }
});

// ------------------------------------------------------------------------------
// DELETE /api/cart/temp-sales/clear
// Clears all items for a specific TerminalCode (Used by Clear, Hold, Settlement)
// ------------------------------------------------------------------------------
router.delete("/temp-sales/clear", async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool)
      return res
        .status(503)
        .json({ success: false, message: "DB unreachable" });

    const terminalCode = getCleanTerminalCode(
      req.body.terminalCode || req.query.terminalCode,
    );
    if (!terminalCode)
      return res
        .status(400)
        .json({ success: false, message: "terminalCode is required" });

    const request = pool.request();
    request.input("term", sql.VarChar(20), terminalCode);

    await request.query(`
      DELETE FROM tblTempSales WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term);
      DELETE FROM tblDisplaySales WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term);
      DELETE FROM tblTempSalesSummary WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term);
    `);

    return res
      .status(200)
      .json({
        success: true,
        message: "Cart cleared for terminal " + terminalCode,
      });
  } catch (error) {
    console.error("❌ [CART ERROR] Failed to clear cart:", error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;

// ------------------------------------------------------------------------------
// POST /api/cart/temp-sales/sync-full
// Synchronizes entire calculated cart into tblTempSales (Exact SaveTempBill from VB.NET)
// ------------------------------------------------------------------------------
router.post("/temp-sales/sync-full", async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool)
      return res
        .status(503)
        .json({ success: false, message: "Database unreachable" });

    const { terminalCode, items = [], billDiscount = 0 } = req.body;
    const termCode = getCleanTerminalCode(terminalCode);
    if (!termCode)
      return res
        .status(400)
        .json({ success: false, message: "terminalCode is required" });

    const billingConfig = await loadCompanyBillingConfig(pool);
    const transaction = new sql.Transaction(pool);
    await transaction.begin();

    try {
      const delReq = new sql.Request(transaction);
      delReq.input("term", sql.VarChar(20), termCode);
      await delReq.query(
        "DELETE FROM tblTempSales WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term)",
      );

      if (items.length > 0) {
        const insReq = new sql.Request(transaction);
        insReq.input("term", sql.VarChar(20), termCode);

        const valLines = [];
        items.forEach((it, idx) => {
          insReq.input(
            "code_" + idx,
            sql.VarChar(50),
            String(it.code || "").trim(),
          );
          insReq.input(
            "desc_" + idx,
            sql.VarChar(200),
            String(it.description || "").slice(0, 200),
          );
          insReq.input("qty_" + idx, sql.Decimal(18, 4), Number(it.qty) || 1);
          insReq.input(
            "price_" + idx,
            sql.Decimal(18, 2),
            Number(it.price) || 0,
          );
          insReq.input(
            "charge_" + idx,
            sql.Decimal(18, 4),
            Number(it.charge || it.normalPrice || it.price) || 0,
          );
          insReq.input("disc_" + idx, sql.Decimal(18, 2), Number(it.disc) || 0);
          insReq.input(
            "netDisc_" + idx,
            sql.Decimal(18, 2),
            Number(it.disc) || 0,
          );
          insReq.input(
            "gstPrec_" + idx,
            sql.Decimal(18, 2),
            Number(it.gstPrec || 0),
          );
          insReq.input("gst_" + idx, sql.Decimal(18, 2), Number(it.gst || 0));
          insReq.input(
            "amt_" + idx,
            sql.Decimal(18, 2),
            Number(it.amount || 0),
          );
          insReq.input(
            "dpCode_" + idx,
            sql.VarChar(50),
            String(it.discountPriceCode || "").trim(),
          );
          insReq.input(
            "salesman_" + idx,
            sql.VarChar(20),
            String(it.salesman || "").trim(),
          );
          insReq.input(
            "promoName_" + idx,
            sql.VarChar(100),
            String(it.promoName || it.code || "")
              .trim()
              .slice(0, 100),
          );
          insReq.input(
            "itemType_" + idx,
            sql.VarChar(50),
            String(it.itemType || (it.isScale ? "1" : "0"))
              .trim()
              .slice(0, 50),
          );
          insReq.input(
            "memName_" + idx,
            sql.VarChar(100),
            String(it.memName || "")
              .trim()
              .slice(0, 100),
          );

          valLines.push(
            `(@term, @code_${idx}, @desc_${idx}, @qty_${idx}, '', '', '', 0, @price_${idx}, @charge_${idx}, @disc_${idx}, @netDisc_${idx}, @gstPrec_${idx}, @gst_${idx}, @amt_${idx}, @dpCode_${idx}, @salesman_${idx}, @promoName_${idx}, 0, @itemType_${idx}, @memName_${idx})`,
          );
        });

        await insReq.query(
          "INSERT INTO tblTempSales (TerminalCode, InventoryCode, Description, Qty, Department, Brand, Category, AverageCost, Price, Charge, Discount, NetDiscount, GstPrec, GST, Amount, DiscountPriceCode, Salesman, PromoName, MemDiscount, ItemType, MemName) VALUES " +
            valLines.join(",\n"),
        );
      }

      const summary = computePosSummary(items, billDiscount, billingConfig);
      await saveTempSalesSummary(transaction, termCode, summary);

      await transaction.commit();
      return res
        .status(200)
        .json({ success: true, count: items.length, summary });
    } catch (txErr) {
      await transaction.rollback();
      if (txErr.statusCode === 400) {
        return res
          .status(400)
          .json({
            success: false,
            code: txErr.code || "VALIDATION_ERROR",
            message: txErr.message,
          });
      }
      throw txErr;
    }
  } catch (err) {
    console.error("❌ [SYNC FULL ERROR]:", err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ------------------------------------------------------------------------------
// ------------------------------------------------------------------------------
// POST /api/cart/checkout
// Finalizes sale, generates consecutive invoice number via sp_POS_GetNextPosInvoiceNo,
// saves header via sp_POS_SalesHeaderSave (or sp_POS_SalesHeader for credit customer),
// persists line items into tblPOSSalesDetailCur via Sp_POS_SalesDetail,
// writes payment mode into tblPOSPaymodeDetailCur via sp_POS_PayModeDetail,
// and purges temporary cart items from tblTempSales.
// ------------------------------------------------------------------------------
// JAVITH 19-12-2026,SuMu: Keep the pending attempt recoverable after a refresh, including when the committed sale already cleared the cart.
router.get("/checkout-attempt/:checkoutId", async (req, res) => {
  const cashier = getCashierSession(req);
  if (!cashier || !cashier.locationCode)
    return res
      .status(401)
      .json({ success: false, message: "Sign in to recover a checkout." });
  let attempt;
  try {
    attempt = checkoutAttempt({ checkoutId: req.params.checkoutId });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
  try {
    const pool = await getPool();
    if (!pool)
      return res
        .status(503)
        .json({ success: false, message: "DB unreachable" });
    const saved = await recoverCheckout(
      sql,
      pool,
      attempt,
      {
        terminal: cashier.terminalCode.trim(),
        cashier: cashier.userCode.trim(),
        location: cashier.locationCode.trim(),
      },
      { lock: false },
    );
    return res.json({
      success: true,
      invoiceNo: saved ? String(saved.InvoiceNo).trim() : null,
    });
  } catch (error) {
    console.error("[CHECKOUT RECOVERY ERROR]", error.message);
    return res
      .status(500)
      .json({
        success: false,
        message: "Could not check the previous checkout.",
      });
  }
});

router.post("/checkout", async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool)
      return res
        .status(503)
        .json({ success: false, message: "Database unreachable" });

    // JAVITH 02-12-2026,SuMu: Kept all checkout request fields; removed silent 'UPS' and 'HQ' defaults so
    // multi-shop sessions resolve dynamically from tblMaTerminal / tblMaCompany and require active cashierId.
    const {
      terminalCode,
      cashierId = "",
      locationCode = "",
      items = [],
      payMode = "CASH",
      // JAVITH 19-12-2026,SuMu: Keep single-mode defaults in tender reconciliation so omitted amounts are distinct from explicit zeroes.
      tenderAmount,
      netTotal,
      billDiscount = 0,
      billDiscPerc = 0,
      discountRemarks = "",
      balance,
      customerCode = "CASH",
      customerName = "CASH",
      memberCode = "",
      memberDiscount = 0,
      memberPoints = 0,
      prevMemberSavings = 0,
      isMemberRedemption = false,
      rewardPointsEarned = null,
      salesType = "CASH",
      payments,
      voucherDiscounts = [],
      memberVouchers = [],
      voucherDiscountApplied,
      depositNo = "",
      remarks = "",
      cashRefund = false,
      refundApproval,
    } = req.body;

    const termCode = getCleanTerminalCode(terminalCode);
    if (!termCode)
      return res
        .status(400)
        .json({ success: false, message: "terminalCode is required" });
    const activeCashierId = String(cashierId || "").trim();
    if (!activeCashierId)
      return res
        .status(400)
        .json({
          success: false,
          code: "CASHIER_REQUIRED",
          message: "cashierId is required",
        });
    // Keep the empty-cart rejection and require an item array for checkout calculations.
    if (!Array.isArray(items) || items.length === 0)
      return res
        .status(400)
        .json({ success: false, message: "No items in cart to checkout" });
    let attempt;
    try {
      attempt = checkoutAttempt(req.body);
    } catch (error) {
      return res.status(400).json({ success: false, message: error.message });
    }

    // JAVITH 19-12-2026,SuMu: Keep dynamic shop resolution and use the same till branch for stock checks and invoice stock writes.
    const resolvedLocationCode = await getDbLocationCode(
      pool,
      termCode,
      locationCode,
      { preferTerminal: true },
    );
    if (!resolvedLocationCode) {
      return res.status(400).json({
        success: false,
        code: "LOCATION_REQUIRED",
        message:
          "locationCode could not be resolved from session, tblMaTerminal, or tblMaCompany.",
      });
    }

    const billingConfig = await loadCompanyBillingConfig(pool, {
      requireCompany: true,
    });
    // JAVITH 19-12-2026,SuMu: Keep the existing save procedures and use the same company GST mode as the cart.
    const effectiveGstType = billingConfig.gstType;

    // JAVITH 19-12-2026,SuMu: Keep normal checkout and require signed cashier authorization for DB=NEW cash payouts.
    if (cashRefund === true) {
      const cashier = getCashierSession(req);
      if (
        !cashier ||
        cashier.userCode.trim() !== activeCashierId ||
        cashier.terminalCode.trim() !== termCode ||
        String(cashier.locationCode || "").trim() !== resolvedLocationCode
      ) {
        return res
          .status(401)
          .json({
            success: false,
            message:
              "Sign in again at this terminal before saving a cash refund.",
          });
      }
      if (
        !billingConfig.refundMode ||
        (!hasManagerApproval(req, cashier, refundApproval) &&
          !(await canCashierRefund(pool, cashier)))
      ) {
        return res
          .status(403)
          .json({
            success: false,
            message:
              "Cash refunds require refund mode and cashier or manager approval.",
          });
      }
      if (
        !items.some((item) => Number(item?.qty) < 0) ||
        String(depositNo || "").trim() ||
        voucherDiscounts?.length ||
        memberVouchers?.length ||
        isMemberRedemption
      ) {
        return res
          .status(400)
          .json({
            success: false,
            message:
              "A cash refund requires returned items and cannot include a deposit or voucher redemption.",
          });
      }
    }

    const transaction = new sql.Transaction(pool);
    await transaction.begin();

    try {
      // JAVITH 19-12-2026,SuMu: Keep normal invoice allocation and return the committed invoice when the same checkout is retried.
      if (attempt) {
        const saved = await recoverCheckout(sql, transaction, attempt, {
          terminal: termCode,
          cashier: activeCashierId,
          location: resolvedLocationCode,
        });
        if (saved) {
          await transaction.commit();
          if (!String(saved.Remarks).startsWith(attempt.marker)) {
            return res
              .status(409)
              .json({
                success: false,
                code: "CHECKOUT_CHANGED",
                message:
                  "The earlier checkout already saved. Open the saved invoice before starting another checkout.",
                invoiceNo: String(saved.InvoiceNo).trim(),
              });
          }
          return res.json({
            success: true,
            replayed: true,
            invoiceNo: String(saved.InvoiceNo).trim(),
            netTotal: Number(saved.NetTotal),
            tenderAmount: Number(saved.TenderAmount),
            balance: Number(saved.Balance),
          });
        }
      }
      const preparedLines = await prepareSaleLines(
        () => new sql.Request(transaction),
        items,
        billingConfig,
      );
      const computedSummary = computeSaleSummary(
        preparedLines,
        billDiscount,
        billingConfig,
      );
      const finalTotalValue = computedSummary.totalValue;
      const finalDetailDiscount = computedSummary.detailDiscount;
      const finalBillDiscount = Number(billDiscount) || 0;
      const finalGst = computedSummary.tax;
      const finalRoundOff = computedSummary.roundOff;
      const finalNetTotal = computedSummary.netTotal;
      if (
        netTotal != null &&
        Math.round(Number(netTotal) * 100) !== Math.round(finalNetTotal * 100)
      ) {
        const totalError = new Error(
          "The bill total changed under the current company GST setup. Refresh the cart and confirm the total.",
        );
        totalError.statusCode = 400;
        totalError.code = "CHECKOUT_TOTAL_CHANGED";
        throw totalError;
      }
      const finalBillDiscPerc = Number(billDiscPerc) || 0;
      const finalNetDiscount = parseFloat(
        (finalDetailDiscount + finalBillDiscount).toFixed(2),
      );
      // JAVITH 19-12-2026,SuMu: Keep the original advance locked through conversion and read every tender at this shop.
      const cleanDepositNo = String(depositNo || "").trim();
      let depositPaid = 0;
      let depositPayments = [];
      if (cleanDepositNo) {
        const depCheckReq = new sql.Request(transaction);
        depCheckReq.input("depNo", sql.VarChar(20), cleanDepositNo);
        depCheckReq.input("location", sql.VarChar(20), resolvedLocationCode);
        const depCheckRes = await depCheckReq.query(`
          SELECT TOP 1 H.DepositNo, ISNULL(H.InvoiceCreated, 0) AS InvoiceCreated, ISNULL(H.CancelFlag, 'N') AS CancelFlag
          FROM tblDepositHeaderCur H WITH (UPDLOCK, HOLDLOCK)
          WHERE RTRIM(LTRIM(H.DepositNo)) = @depNo AND H.LocationCode = @location;
          SELECT RTRIM(LTRIM(PayMode)) AS payMode, Amount AS amount, SlipNo AS slipNo, Commision AS commission
          FROM tblPaymodeDepositCur WHERE RTRIM(LTRIM(DepositNo)) = @depNo;
        `);
        const depRow = depCheckRes.recordset?.[0];
        if (
          !depRow ||
          Boolean(depRow.InvoiceCreated) ||
          String(depRow.CancelFlag).trim().toUpperCase() !== "N"
        ) {
          const depErr = new Error(
            `Deposit '${cleanDepositNo}' was not found or has already been invoiced/cancelled.`,
          );
          depErr.statusCode = 400;
          depErr.code = "INVALID_DEPOSIT";
          throw depErr;
        }
        depositPayments = (depCheckRes.recordsets?.[1] || []).map((p) => ({
          ...p,
          priorDeposit: true,
        }));
        depositPaid = depositPayments.reduce(
          (total, p) => total + Number(p.amount || 0),
          0,
        );
      }

      let tender;
      try {
        // Keep a negative basket out of the sale path even if its submitted invoice total was zeroed.
        if (
          cashRefund !== true &&
          items.some((item) => Number(item?.qty) < 0) &&
          computedSummary.netTotal < 0
        ) {
          throw new Error("Confirm a cash refund to complete a negative bill.");
        }
        tender =
          cashRefund === true
            ? reconcileCashRefundTender({
                payments,
                tenderAmount,
                balance,
                netTotal: finalNetTotal,
                computedNetTotal: computedSummary.netTotal,
              })
            : reconcileCheckoutTender({
                payments: cleanDepositNo && payments == null ? [] : payments,
                payMode,
                tenderAmount,
                balance,
                netTotal: finalNetTotal,
                depositPaid,
              });
      } catch (tenderErr) {
        tenderErr.statusCode = 400;
        tenderErr.code = "INVALID_TENDER";
        throw tenderErr;
      }
      const { payList, finalTender, finalBalance } = tender;
      if (!cleanDepositNo && payList.length === 0) {
        // Keep the legacy zero-amount payment row on a zero-total sale.
        payList.push({ payMode: payMode || "CASH", amount: 0, slipNo: "" });
      }
      // JAVITH 19-12-2026,SuMu: Keep voucher checks and apply the cashier cap only to the remaining manual discount.
      let activeVoucherDiscounts, activeMemberVouchers;
      let verifiedVoucherDiscount = 0;
      try {
        activeVoucherDiscounts = await validateCheckoutVouchers(
          sql,
          transaction,
          voucherDiscounts,
        );
        activeMemberVouchers = await validateCheckoutVouchers(
          sql,
          transaction,
          memberVouchers,
          true,
        );
        if (
          payList.length ||
          activeVoucherDiscounts.length ||
          activeMemberVouchers.length
        ) {
          const modeFlags = await new sql.Request(transaction).query(
            "SELECT PayMode, isVoucher, isMember FROM tblInvPaymode WHERE Active = 1",
          );
          verifiedVoucherDiscount = validateVoucherSettlement(
            activeVoucherDiscounts,
            activeMemberVouchers,
            payList,
            modeFlags.recordset || [],
            voucherDiscountApplied,
            finalBillDiscount,
          );
        }
      } catch (err) {
        err.statusCode = 400;
        err.code = "INVALID_VOUCHER";
        throw err;
      }

      // JAVITH 21-12-2026,SuMu: Enforce ALLOWMULTIPLEDISCOUNT from tblMaParamMaster server-side at checkout.
      // Keep existing voucher/discount validation intact; block stacking manual bill discount on top of item discounts when disabled.
      const manualBillDiscount = finalBillDiscount - verifiedVoucherDiscount;
      const hasLineDiscount = preparedLines.some(
        (line) => Number(line.discNum || 0) > 0,
      );
      if (
        billingConfig.allowMultipleDiscount === false &&
        manualBillDiscount > 0.004 &&
        hasLineDiscount
      ) {
        const multiDiscError = new Error(
          "Cannot stack bill discount on top of item discounts (ALLOWMULTIPLEDISCOUNT = 0).",
        );
        multiDiscError.statusCode = 400;
        multiDiscError.code = "MULTIPLE_DISCOUNT_NOT_ALLOWED";
        throw multiDiscError;
      }

      await validateBillDiscount(
        transaction,
        req,
        termCode,
        computedSummary.subTotal + finalBillDiscount,
        manualBillDiscount,
      );
      // JAVITH 19-12-2026,SuMu: Keep the actual credit tender check and reject detail keys the existing posting procedure cannot handle.
      const hasCreditPaymode = payList.some(
        (p) => p.payMode === "CREDIT" && p.amount > 0,
      );
      if (
        hasCreditPaymode &&
        (items.some((it) => !Number(it.qty)) ||
          new Set(
            items.map((it) =>
              String(it.code || "")
                .trim()
                .toUpperCase(),
            ),
          ).size !== items.length)
      ) {
        const creditLineError = new Error(
          "Credit posting requires one non-zero line per item code. Use one line per item or another payment mode.",
        );
        creditLineError.statusCode = 400;
        creditLineError.code = "CREDIT_LINES_UNSUPPORTED";
        throw creditLineError;
      }
      // JAVITH 19-12-2026,SuMu: Keep one invoice business date from SQL Server across header, tender, A/R and member writes.
      const dateResult = await new sql.Request(transaction).query(`
        DECLARE @checkoutTime datetime = GETDATE();
        SELECT @checkoutTime AS CheckoutTime, CONVERT(char(10), @checkoutTime, 23) AS BusinessDate;
      `);
      const { CheckoutTime: checkoutTime, BusinessDate: businessDate } =
        dateResult.recordset[0];

      // Keep the existing invoice-number procedure and transaction. Invalid payments never reach invoice allocation.
      const nextInvReq = new sql.Request(transaction);
      const nextInvRes = await nextInvReq.execute("sp_POS_GetNextPosInvoiceNo");
      const officialInvoiceNo = String(
        nextInvRes.recordset?.[0]?.NextInvoiceNo || "",
      ).trim();
      if (!officialInvoiceNo) {
        throw new Error(
          "Failed to generate consecutive invoice number from sp_POS_GetNextPosInvoiceNo",
        );
      }
      console.log(
        `🧾 [CHECKOUT] Generated Official InvoiceNo: ${officialInvoiceNo} for Terminal: ${termCode}`,
      );

      const isCreditCustomerSale = hasCreditPaymode;

      const cleanCustomerCode = String(customerCode || "CASH").trim() || "CASH";
      const cleanCustomerName =
        String(customerName || cleanCustomerCode).trim() || "CASH";
      const cleanMemberCode =
        memberCode && String(memberCode).trim().toUpperCase() !== "CASH"
          ? String(memberCode).trim()
          : !isCreditCustomerSale && cleanCustomerCode.toUpperCase() !== "CASH"
            ? cleanCustomerCode
            : "";

      const totalMemberDiscount =
        Number(memberDiscount) ||
        items.reduce(
          (acc, it) =>
            acc + (Number(it.memberDiscount) || Number(it.memDisc) || 0),
          0,
        );

      // Resolve reward points for member sale using non-ERP tables (tblMember / tblMemberType)
      // Let an omitted reward value use the current member-type rate. An explicit zero remains zero.
      let calculatedRewardPoint =
        rewardPointsEarned == null ? NaN : Number(rewardPointsEarned);
      if (!Number.isFinite(calculatedRewardPoint)) {
        calculatedRewardPoint = 0;
        if (cleanMemberCode) {
          try {
            const rpReq = new sql.Request(transaction);
            rpReq.input("mCode", sql.VarChar(20), cleanMemberCode.slice(0, 20));
            const rpRes = await rpReq.query(`
              SELECT TOP 1 ISNULL(mt.RPPerDollar, 0) AS RPPerDollar
              FROM tblMember m
              LEFT JOIN tblMemberType mt ON m.MemberType = mt.MemberTypeCode
              WHERE RTRIM(LTRIM(m.MemberCode)) = @mCode
            `);
            const rpPerDollar = Number(rpRes.recordset?.[0]?.RPPerDollar || 0);
            if (rpPerDollar > 0) {
              calculatedRewardPoint = Math.floor(finalNetTotal * rpPerDollar);
            }
          } catch (rpErr) {
            console.warn("⚠️ [REWARD POINT CALC WARN]:", rpErr.message);
          }
        }
      }

      const resolvedSalesType = cleanMemberCode
        ? "MEMBERCARD"
        : String(salesType || payList[0]?.payMode || payMode || "CASH")
            .trim()
            .slice(0, 10);

      // 2. Save Header: sp_POS_SalesHeaderSave (for NEW POS sales, frmPos.vb:7415,7429), or sp_POS_SalesHeader (for Credit Customer sales)
      // Keep the NEW header's separate MemberCode whenever a credit customer also has a loyalty member.
      if (!isCreditCustomerSale || cleanMemberCode) {
        // sp_POS_SalesHeaderSave adds @Gst to @NetTotal when @GstType <> 'I'
        const netTotalForSaveSp =
          effectiveGstType !== "I"
            ? parseFloat((finalNetTotal - finalGst).toFixed(2))
            : finalNetTotal;

        const hdrReq = new sql.Request(transaction);
        hdrReq.input("InvoiceNo", sql.Char(15), officialInvoiceNo.slice(0, 15));
        hdrReq.input("sDate", sql.DateTime, checkoutTime);
        hdrReq.input("TotalValue", sql.Decimal(18, 2), finalTotalValue);
        hdrReq.input("Gst", sql.Decimal(18, 4), finalGst);
        hdrReq.input("DetailDiscount", sql.Decimal(18, 2), finalDetailDiscount);
        hdrReq.input("NetDiscount", sql.Decimal(18, 2), finalBillDiscount);
        hdrReq.input("NetDiscountPerc", sql.Decimal(18, 2), finalBillDiscPerc);
        hdrReq.input("NetTotal", sql.Decimal(18, 2), netTotalForSaveSp);
        hdrReq.input("CashierId", sql.Char(10), activeCashierId.slice(0, 10));
        hdrReq.input(
          "LocationCode",
          sql.Char(10),
          resolvedLocationCode.slice(0, 10),
        );
        hdrReq.input(
          "TerminalCode",
          sql.Char(10),
          String(termCode).slice(0, 10),
        );
        hdrReq.input("TotalLines", sql.Decimal(18, 0), items.length);
        hdrReq.input("TenderAmount", sql.Decimal(18, 2), finalTender);
        hdrReq.input("Balance", sql.Decimal(18, 2), finalBalance);
        hdrReq.input("SalesType", sql.Char(10), resolvedSalesType);
        hdrReq.input(
          "CustomerCode",
          sql.Char(20),
          cleanCustomerCode.slice(0, 20),
        );
        hdrReq.input(
          "CustomerName",
          sql.Char(50),
          cleanCustomerName.slice(0, 50),
        );
        hdrReq.input("Address1", sql.Char(50), "");
        hdrReq.input("Address2", sql.Char(50), "");
        hdrReq.input("Address3", sql.Char(50), "");
        hdrReq.input("Phone", sql.Char(15), "");
        hdrReq.input("Fax", sql.Char(15), "");
        hdrReq.input("MemberDiscount", sql.Decimal(18, 2), totalMemberDiscount);
        hdrReq.input("MemberCode", sql.Char(20), cleanMemberCode.slice(0, 20));
        hdrReq.input(
          "RewardPoint",
          sql.Decimal(18, 0),
          Math.max(0, Math.round(calculatedRewardPoint)),
        );
        hdrReq.input(
          "GstType",
          sql.Char(10),
          String(effectiveGstType || "Z").slice(0, 10),
        );
        hdrReq.input("PackageType", sql.Char(3), "");
        hdrReq.input("RoundOff", sql.Decimal(18, 2), finalRoundOff);
        hdrReq.input("UserID", sql.Char(10), activeCashierId.slice(0, 10));
        hdrReq.input("ShippingNo", sql.VarChar(10), "");
        hdrReq.input("ShippingTo", sql.VarChar(50), "");
        hdrReq.input("ShippingAddr1", sql.VarChar(50), "");
        hdrReq.input("ShippingAddr2", sql.VarChar(50), "");
        hdrReq.input("ShippingPhone", sql.VarChar(12), "");
        hdrReq.input("ShippingFax", sql.VarChar(12), "");
        hdrReq.input(
          "Remarks",
          sql.NVarChar(200),
          formatCheckoutRemarks(remarks, attempt),
        );
        hdrReq.input("OfficialRemarks", sql.NVarChar(200), "");
        hdrReq.input(
          "DiscountRemarks",
          sql.NVarChar(200),
          String(discountRemarks || "").slice(0, 200),
        );
        hdrReq.input("Delivered", sql.Bit, 0);
        hdrReq.input("DeliverymanId", sql.VarChar(20), "");
        hdrReq.input("DeliverDate", sql.SmallDateTime, checkoutTime);

        await hdrReq.execute("sp_POS_SalesHeaderSave");
      } else {
        const hdrReq = new sql.Request(transaction);
        hdrReq.input(
          "InvoiceNo",
          sql.VarChar(20),
          officialInvoiceNo.slice(0, 20),
        );
        hdrReq.input("InvoiceDate", sql.SmallDateTime, checkoutTime);
        hdrReq.input("TotalValue", sql.Decimal(18, 2), finalTotalValue);
        hdrReq.input("DetailDiscount", sql.Decimal(18, 2), finalDetailDiscount);
        hdrReq.input(
          "NetDiscountAmount",
          sql.Decimal(18, 2),
          finalBillDiscount,
        );
        hdrReq.input("NetDiscountPerc", sql.Decimal(18, 2), finalBillDiscPerc);
        hdrReq.input("MemberDiscount", sql.Decimal(18, 2), totalMemberDiscount);
        hdrReq.input("TotalDiscount", sql.Decimal(18, 2), finalNetDiscount);
        hdrReq.input("DiscountType", sql.VarChar(20), "");
        hdrReq.input("Gst", sql.Decimal(18, 4), finalGst);
        hdrReq.input("NetTotal", sql.Decimal(18, 2), finalNetTotal);
        hdrReq.input(
          "CashierID",
          sql.VarChar(10),
          activeCashierId.slice(0, 10),
        );
        hdrReq.input(
          "LocationCode",
          sql.VarChar(10),
          resolvedLocationCode.slice(0, 10),
        );
        hdrReq.input(
          "TerminalCode",
          sql.VarChar(10),
          String(termCode).slice(0, 10),
        );
        hdrReq.input("TotalLines", sql.Int, items.length);
        hdrReq.input("TenderAmount", sql.Decimal(18, 2), finalTender);
        hdrReq.input("Balance", sql.Decimal(18, 2), finalBalance);
        hdrReq.input("SalesType", sql.VarChar(10), resolvedSalesType);
        hdrReq.input(
          "CustomerCode",
          sql.VarChar(10),
          cleanCustomerCode.slice(0, 10),
        );
        hdrReq.input(
          "CustomerName",
          sql.VarChar(50),
          cleanCustomerName.slice(0, 50),
        );
        hdrReq.input("Address1", sql.VarChar(50), "");
        hdrReq.input("Address2", sql.VarChar(50), "");
        hdrReq.input("Address3", sql.VarChar(50), "");
        hdrReq.input("Phone", sql.VarChar(15), "");
        hdrReq.input("Fax", sql.VarChar(15), "");
        hdrReq.input(
          "GstType",
          sql.Char(1),
          String(effectiveGstType || "Z").slice(0, 1),
        );
        hdrReq.input("RoundOff", sql.Decimal(18, 2), finalRoundOff);
        hdrReq.input(
          "Remarks",
          sql.NVarChar(400),
          formatCheckoutRemarks(remarks, attempt),
        );
        hdrReq.input("UserID", sql.Char(10), activeCashierId.slice(0, 10));

        await hdrReq.execute("sp_POS_SalesHeader");
      }

      // 3. Save Line Items via Sp_POS_SalesDetail (writes directly to tblPOSSalesDetailCur)
      // JAVITH 19-12-2026,SuMu: Save the same bill discount and GST on both POS and credit invoice detail.
      const invoiceLines = allocateCheckoutLineAmounts(preparedLines, {
        billDiscount: finalBillDiscount,
        tax: finalGst,
        gstType: effectiveGstType,
      });
      for (const line of invoiceLines) {
        const {
          it,
          attr,
          invCode,
          qtyNum,
          priceNum,
          totalVal,
          discNum,
          memberDiscNum,
          subTotalLine,
          gstPrec,
          netDiscount,
          netAmount,
          gst,
          actualSales,
        } = line;

        const prmFlag =
          it.promoCode ||
          it.discountPriceCode ||
          it.promoDisc > 0 ||
          it.pairDisc > 0
            ? "Y"
            : "N";
        const promoCode = String(
          it.promoCode ||
            it.discountPriceCode ||
            (prmFlag === "Y" ? "PRM" : ""),
        ).slice(0, 10);
        const promoName = String(it.promoName || "").slice(0, 50);
        const salesmanCode = String(it.salesman || "")
          .trim()
          .slice(0, 10);
        const barcodeVal = String(it.barcode || invCode)
          .trim()
          .slice(0, 50);

        const spReq = new sql.Request(transaction);
        spReq.input(
          "LocationCode",
          sql.VarChar(10),
          resolvedLocationCode.slice(0, 10),
        );
        spReq.input(
          "InvoiceNo",
          sql.VarChar(20),
          officialInvoiceNo.slice(0, 20),
        );
        spReq.input("InventoryCode", sql.VarChar(20), invCode.slice(0, 20));
        spReq.input(
          "Description",
          sql.NVarChar(200),
          String(it.description || "").slice(0, 200),
        );
        spReq.input("Qty", sql.Decimal(18, 3), qtyNum);
        spReq.input("Price", sql.Decimal(18, 2), priceNum);
        spReq.input("TotalValue", sql.Decimal(18, 2), totalVal);
        spReq.input("Discount", sql.Decimal(18, 2), discNum);
        spReq.input("NetDiscount", sql.Decimal(18, 2), netDiscount);
        spReq.input("MemberDiscount", sql.Decimal(18, 2), memberDiscNum);
        spReq.input("SubTotal", sql.Decimal(18, 2), subTotalLine);
        spReq.input("Gst", sql.Decimal(18, 4), gst);
        spReq.input("NetAmount", sql.Decimal(18, 2), netAmount);
        spReq.input("ActualSales", sql.Decimal(18, 2), actualSales);
        spReq.input("SalesManId", sql.VarChar(10), salesmanCode);
        spReq.input(
          "DeptCode",
          sql.VarChar(10),
          String(attr.DepartmentCode || "")
            .trim()
            .slice(0, 10),
        );
        spReq.input(
          "CategoryCode",
          sql.VarChar(10),
          String(attr.CategoryCode || "")
            .trim()
            .slice(0, 10),
        );
        spReq.input(
          "BrandCode",
          sql.VarChar(10),
          String(attr.BrandCode || "")
            .trim()
            .slice(0, 10),
        );
        spReq.input(
          "AverageCost",
          sql.Decimal(18, 4),
          Number(attr.AverageCost) || 0,
        );
        spReq.input("UnitCost", sql.Decimal(18, 2), Number(attr.UnitCost) || 0);
        spReq.input(
          "RetailPrice",
          sql.Decimal(18, 2),
          Number(attr.RetailPrice) || priceNum,
        );
        spReq.input("TaxPerc", sql.Decimal(18, 2), gstPrec);
        spReq.input("Remarks", sql.VarChar(100), "");
        spReq.input("PromoCode", sql.VarChar(10), promoCode);
        spReq.input("PromoName", sql.VarChar(50), promoName);
        spReq.input("SalesManCode", sql.VarChar(10), salesmanCode);
        spReq.input("UserID", sql.Char(10), activeCashierId.slice(0, 10));
        spReq.input("Barcode", sql.VarChar(50), barcodeVal);

        await spReq.execute("Sp_POS_SalesDetail");
      }

      // 3b. Negative Stock Gate (frmPos.vb fncChkNegativeStock L7282 parity)
      let allowNegativeStock = false;
      try {
        const negFlagRes = await new sql.Request(transaction).query(
          "SELECT TOP 1 RTRIM(LTRIM(ISNULL(Value, ''))) AS Value FROM tblMaParamMaster WHERE UPPER(RTRIM(LTRIM(ParamCode))) = 'ALLOWNEGATIVESTOCK'",
        );
        const flagVal = String(
          negFlagRes.recordset?.[0]?.Value || "",
        ).toUpperCase();
        allowNegativeStock = ["1", "TRUE", "Y", "YES"].includes(flagVal);
      } catch (flagErr) {
        console.warn("⚠️ [ALLOWNEGATIVESTOCK CHECK WARN]:", flagErr.message);
      }

      if (!allowNegativeStock) {
        const negReq = new sql.Request(transaction);
        negReq.input("loc", sql.VarChar(10), resolvedLocationCode.slice(0, 10));
        negReq.input("invNo", sql.VarChar(20), officialInvoiceNo.slice(0, 20));
        const negRes = await negReq.query(`
          SELECT A.InventoryCode, A.Description, B.QtyOnHand
          FROM tblPOSSalesDetailCur A
          JOIN tblInventoryStock B ON A.InventoryCode = B.InventoryCode
          JOIN tblInventory C ON A.InventoryCode = C.InventoryCode
          WHERE B.LocationCode = @loc
            AND C.InventoryType = 1
            AND B.QtyOnHand < 0
            AND RTRIM(LTRIM(A.InvoiceNo)) = RTRIM(LTRIM(@invNo))
            AND ISNULL(C.AllowNegativeStock, 0) = 0
          GROUP BY A.InvoiceNo, A.InventoryCode, A.Description, B.QtyOnHand, B.LocationCode
          HAVING SUM(A.Qty) > 0
        `);
        if (negRes.recordset && negRes.recordset.length > 0) {
          const itemLines = negRes.recordset.map(
            (r) =>
              `${String(r.InventoryCode || "").trim()} - ${String(r.Description || "").trim()} : ${r.QtyOnHand}`,
          );
          const negErr = new Error(
            `Negative Stock: Below items are NOT allowed for sale:\n${itemLines.join("\n")}`,
          );
          negErr.statusCode = 400;
          negErr.code = "NEGATIVE_STOCK";
          throw negErr;
        }
      }

      // 4. Save Payment Mode Detail via sp_POS_PayModeDetail (supports split payments or single mode)
      // Exact parity with frmPos.vb (fncPaymodeDetailSave, Lines 7848-7850):
      // Always deduct change due (lblReturn) from CASH row so DB records net cash received.
      let paymodeCommissions = {};
      try {
        const commReq = new sql.Request(transaction);
        const commRes = await commReq.query(
          "SELECT RTRIM(LTRIM(UPPER(PayMode))) AS PayMode, ISNULL(Commission, 0) AS Commission FROM tblInvPaymode WHERE Active = 1",
        );
        if (commRes.recordset) {
          commRes.recordset.forEach((c) => {
            paymodeCommissions[c.PayMode] = Number(c.Commission) || 0;
          });
        }
      } catch (commErr) {
        console.warn("⚠️ [COMMISSION FETCH WARN]:", commErr.message);
      }

      let remainingChangeToDeduct = Math.max(0, Number(finalBalance) || 0);
      const invoicePaymentsByMode = new Map();

      // JAVITH 19-12-2026,SuMu: Keep all deposits in the totals and save one row per mode under the DB=NEW payment key.
      for (const p of [...payList, ...depositPayments]) {
        const pMode = String(p.payMode || "CASH")
          .trim()
          .toUpperCase();
        const pAmt = Number(p.amount) || 0;
        let recordedAmount = pAmt;

        if (
          !p.priorDeposit &&
          pMode === "CASH" &&
          remainingChangeToDeduct > 0
        ) {
          const deduct = Math.min(pAmt, remainingChangeToDeduct);
          recordedAmount = parseFloat((pAmt - deduct).toFixed(2));
          remainingChangeToDeduct = parseFloat(
            (remainingChangeToDeduct - deduct).toFixed(2),
          );
        }

        const commRate = paymodeCommissions[pMode] || 0;
        // Keep sale commission calculation. A cash refund payout has no payment commission.
        const commAmount =
          cashRefund === true
            ? 0
            : !p.priorDeposit && commRate > 0
              ? parseFloat(((recordedAmount * commRate) / 100).toFixed(2))
              : Number(p.commission) || 0;
        const payment = invoicePaymentsByMode.get(pMode) || {
          amount: 0,
          commission: 0,
          slipNo: "",
        };
        payment.amount = Number((payment.amount + recordedAmount).toFixed(2));
        payment.commission = Number(
          (payment.commission + commAmount).toFixed(2),
        );
        payment.slipNo ||= String(p.slipNo || "").trim();
        invoicePaymentsByMode.set(pMode, payment);
      }

      for (const [pMode, payment] of invoicePaymentsByMode) {
        const payReq = new sql.Request(transaction);
        payReq.input(
          "InvoiceNo",
          sql.VarChar(10),
          officialInvoiceNo.slice(0, 10),
        );
        payReq.input("sDate", sql.DateTime, checkoutTime);
        payReq.input("PayMode", sql.VarChar(20), pMode.slice(0, 20));
        payReq.input("Amount", sql.Money, payment.amount);
        payReq.input("Commision", sql.Money, payment.commission);
        payReq.input("SlipNo", sql.VarChar(10), payment.slipNo.slice(0, 10));
        payReq.input("UserID", sql.VarChar(10), activeCashierId.slice(0, 10));

        await payReq.execute("sp_POS_PayModeDetail");
      }

      // Keep the same conversion marker and update it after transferring the complete payment breakdown.
      if (cleanDepositNo) {
        const depPayReq = new sql.Request(transaction);
        depPayReq.input(
          "DepositNo",
          sql.VarChar(20),
          cleanDepositNo.slice(0, 20),
        );
        depPayReq.input(
          "InvoiceNo",
          sql.VarChar(20),
          officialInvoiceNo.slice(0, 20),
        );
        await depPayReq.query(
          "UPDATE tblDepositHeaderCur SET InvoiceCreated = 1, InvoiceNo = @InvoiceNo WHERE DepositNo = @DepositNo",
        );
      }

      // If sale has CREDIT tender, validate Credit Limit and post to Accounts Receivable ledger
      // (exact parity with frmPos.vb & clsSales.vb)
      if (hasCreditPaymode) {
        const targetCustCode = String(customerCode || "CASH").trim();
        if (!targetCustCode || targetCustCode.toUpperCase() === "CASH") {
          const custReqErr = new Error(
            "Customer must be selected for Credit sale.",
          );
          custReqErr.statusCode = 400;
          custReqErr.code = "CUSTOMER_REQUIRED";
          throw custReqErr;
        }

        const creditAmount = parseFloat(
          payList
            .filter(
              (p) =>
                String(p.payMode || "")
                  .trim()
                  .toUpperCase() === "CREDIT",
            )
            .reduce((sum, p) => sum + (Number(p.amount) || 0), 0)
            .toFixed(2),
        );

        // Fetch customer details & enforce server-side Credit Limit (CreditLimit - Outstanding A/R >= creditAmount)
        let custName = String(customerName || "CASH").trim();
        let custAddr1 = "";
        let custAddr2 = "";
        let custPhone = "";

        const custInfoReq = new sql.Request(transaction);
        custInfoReq.input("cCode", sql.VarChar(50), targetCustCode);
        const custInfoRes = await custInfoReq.query(`
          SELECT TOP 1
            CustomerName, Address1, Address2, Phone, ISNULL(CreditLimit, 0) AS CreditLimit,
            (SELECT ISNULL(SUM(ISNULL(BalanceAmt, 0)), 0)
             FROM tblAccountsReceivable
             WHERE RTRIM(LTRIM(CustomerCode)) = @cCode) AS Outstanding
          FROM tblInvCustomer WITH (UPDLOCK, HOLDLOCK)
          WHERE RTRIM(LTRIM(CustomerCode)) = @cCode
        `);

        if (!custInfoRes.recordset || custInfoRes.recordset.length === 0) {
          const notFoundErr = new Error(
            `Credit customer '${targetCustCode}' was not found in customer master (tblInvCustomer).`,
          );
          notFoundErr.statusCode = 400;
          notFoundErr.code = "CUSTOMER_NOT_FOUND";
          throw notFoundErr;
        }

        const cRow = custInfoRes.recordset[0];
        if (cRow.CustomerName) custName = String(cRow.CustomerName).trim();
        if (cRow.Address1) custAddr1 = String(cRow.Address1).trim();
        if (cRow.Address2) custAddr2 = String(cRow.Address2).trim();
        if (cRow.Phone) custPhone = String(cRow.Phone).trim();

        const creditLimit = Number(cRow.CreditLimit || 0);
        const outstanding = Number(cRow.Outstanding || 0);
        const availableCredit = parseFloat(
          (creditLimit - outstanding).toFixed(2),
        );
        if (creditAmount > availableCredit) {
          const limitErr = new Error(
            `Credit Limit Exceeded: Available credit ($${availableCredit.toFixed(2)}) is less than Credit tender ($${creditAmount.toFixed(2)}).`,
          );
          limitErr.statusCode = 400;
          limitErr.code = "CREDIT_LIMIT_EXCEEDED";
          throw limitErr;
        }

        try {
          // 1. Create/Ensure Header in tblSalesInvoiceHeader via sp_creditSalesinvoiceHeader
          const creditHdrReq = new sql.Request(transaction);
          creditHdrReq.input(
            "InvoiceNo",
            sql.Char(20),
            officialInvoiceNo.slice(0, 20),
          );
          creditHdrReq.input("sDate", sql.DateTime, checkoutTime);
          creditHdrReq.input(
            "CustomerCode",
            sql.Char(20),
            targetCustCode.slice(0, 20),
          );
          creditHdrReq.input(
            "CustomerName",
            sql.Char(50),
            custName.slice(0, 50),
          );
          creditHdrReq.input("TenderAmount", sql.Decimal(18, 3), creditAmount);
          creditHdrReq.input("TotalValue", sql.Decimal(18, 3), finalTotalValue);
          creditHdrReq.input("NetTotal", sql.Decimal(18, 3), finalNetTotal);
          creditHdrReq.input("Address1", sql.Char(50), custAddr1.slice(0, 50));
          creditHdrReq.input("Address2", sql.Char(50), custAddr2.slice(0, 50));
          creditHdrReq.input("Phone", sql.Char(15), custPhone.slice(0, 15));
          creditHdrReq.input("gst", sql.Decimal(18, 3), finalGst);
          creditHdrReq.input(
            "DetailDiscount",
            sql.Decimal(18, 3),
            finalDetailDiscount,
          );
          creditHdrReq.input(
            "NetDiscount",
            sql.Decimal(18, 3),
            finalBillDiscount,
          );
          creditHdrReq.input(
            "TerminalCode",
            sql.VarChar(20),
            termCode.slice(0, 20),
          );
          creditHdrReq.input(
            "UserID",
            sql.Char(10),
            activeCashierId.slice(0, 10),
          );
          await creditHdrReq.execute("sp_creditSalesinvoiceHeader");

          // 2. Insert line items into tblSalesInvoiceDetail via sp_creditSalesinvoicedetail
          for (const {
            it,
            attr,
            invCode,
            qtyNum,
            priceNum,
            totalVal,
            discNum,
            gstPrec,
            netDiscount,
            netAmount,
            gst,
            actualSales,
          } of invoiceLines) {
            const crDtlReq = new sql.Request(transaction);
            crDtlReq.input(
              "InvoiceNo",
              sql.Char(20),
              officialInvoiceNo.slice(0, 20),
            );
            crDtlReq.input("InventoryCode", sql.Char(20), invCode.slice(0, 20));
            crDtlReq.input(
              "Description",
              sql.NVarChar(200),
              String(it.description || "").slice(0, 200),
            );
            crDtlReq.input("Qty", sql.Decimal(18, 4), qtyNum);
            crDtlReq.input("Price", sql.Decimal(18, 4), priceNum);
            crDtlReq.input("TotalValue", sql.Decimal(18, 4), totalVal);
            crDtlReq.input("Discount", sql.Decimal(18, 4), discNum);
            crDtlReq.input("NetDiscount", sql.Decimal(18, 4), netDiscount);
            crDtlReq.input("NetAmount", sql.Decimal(18, 4), netAmount);
            crDtlReq.input("ActualSales", sql.Decimal(18, 4), actualSales);
            crDtlReq.input("Gst", sql.Decimal(18, 4), gst);
            crDtlReq.input("TaxPerc", sql.Decimal(18, 4), gstPrec);
            crDtlReq.input(
              "DeptCode",
              sql.Char(10),
              String(attr.DepartmentCode || "GENERAL")
                .trim()
                .slice(0, 10),
            );
            crDtlReq.input(
              "UserID",
              sql.Char(10),
              activeCashierId.slice(0, 10),
            );
            crDtlReq.input("PosRemarks", sql.NVarChar(20), "");
            await crDtlReq.execute("sp_creditSalesinvoicedetail");
          }

          // 3. Post Sales Invoice via sp_PostSalesInvoice (fncAccountsPosting parity: sets isPosted=1, logs SI-OUT & packages)
          const postInvReq = new sql.Request(transaction);
          postInvReq.input(
            "SalesInvoiceNo",
            sql.VarChar(20),
            officialInvoiceNo.slice(0, 20),
          );
          postInvReq.input(
            "createuser",
            sql.VarChar(20),
            activeCashierId.slice(0, 20),
          );
          await postInvReq.execute("sp_PostSalesInvoice");

          // 4. Insert into tblAccountsReceivable via sp_insert_AccountsReceivable (fncAccountsReceivable parity)
          const arInsertReq = new sql.Request(transaction);
          arInsertReq.input(
            "salesInvoiceNo",
            sql.VarChar(20),
            officialInvoiceNo,
          );
          arInsertReq.input(
            "createUser",
            sql.VarChar(20),
            activeCashierId.slice(0, 20),
          );
          await arInsertReq.execute("sp_insert_AccountsReceivable");

          // 5. If split payment includes non-CREDIT paymode(s), record Customer Receipt header/detail (frmPos.vb / clsSales.vb)
          // Keep A/R receipt amounts aligned with the saved net invoice tenders, including advances.
          const nonCreditLines = [...invoicePaymentsByMode.entries()].filter(
            ([mode, payment]) => mode !== "CREDIT" && payment.amount > 0,
          );
          if (nonCreditLines.length > 0) {
            let runningPaid = 0;
            let receiptHeaderCreated = false;

            for (const [ncMode, ncLine] of nonCreditLines) {
              const ncAmt = ncLine.amount;

              runningPaid = parseFloat((runningPaid + ncAmt).toFixed(2));
              const runningBal = Math.max(
                0,
                parseFloat((finalNetTotal - runningPaid).toFixed(2)),
              );

              if (!receiptHeaderCreated) {
                const rcptHdrReq = new sql.Request(transaction);
                rcptHdrReq.input(
                  "receiptNo",
                  sql.VarChar(20),
                  officialInvoiceNo.slice(0, 20),
                );
                rcptHdrReq.input("receiptDate", sql.VarChar(20), businessDate);
                rcptHdrReq.input(
                  "voucherRef",
                  sql.VarChar(20),
                  officialInvoiceNo.slice(0, 20),
                );
                rcptHdrReq.input(
                  "customerCode",
                  sql.VarChar(20),
                  targetCustCode.slice(0, 20),
                );
                rcptHdrReq.input(
                  "customerName",
                  sql.VarChar(50),
                  custName.slice(0, 50),
                );
                rcptHdrReq.input(
                  "receiptType",
                  sql.VarChar(20),
                  ncMode.slice(0, 20),
                );
                rcptHdrReq.input(
                  "chequeNo",
                  sql.VarChar(20),
                  String(ncLine.slipNo || ncMode)
                    .trim()
                    .slice(0, 20),
                );
                rcptHdrReq.input("chequeDate", sql.VarChar(20), businessDate);
                rcptHdrReq.input(
                  "chequeAmt",
                  sql.Decimal(18, 4),
                  finalNetTotal - creditAmount,
                );
                rcptHdrReq.input("bankCode", sql.VarChar(20), "BANK");
                rcptHdrReq.input("bankName", sql.VarChar(50), "BANK");
                rcptHdrReq.input("chequeStatus", sql.VarChar(20), "CLEARED");
                rcptHdrReq.input(
                  "remarks",
                  sql.VarChar(100),
                  termCode.slice(0, 100),
                );
                rcptHdrReq.input(
                  "createUser",
                  sql.VarChar(20),
                  activeCashierId.slice(0, 20),
                );
                await rcptHdrReq.execute("sp_insert_AccountsReceiptHeader");
                receiptHeaderCreated = true;
              }

              const rcptDtlReq = new sql.Request(transaction);
              rcptDtlReq.input(
                "receiptNo",
                sql.VarChar(20),
                officialInvoiceNo.slice(0, 20),
              );
              rcptDtlReq.input(
                "tranNo",
                sql.VarChar(20),
                officialInvoiceNo.slice(0, 20),
              );
              rcptDtlReq.input("tranDate", sql.VarChar(20), businessDate);
              rcptDtlReq.input("trantype", sql.VarChar(20), "ARIN");
              rcptDtlReq.input("referenceNo", sql.VarChar(20), "");
              rcptDtlReq.input("payMode", sql.VarChar(1), ncMode.slice(0, 1));
              rcptDtlReq.input("tranAmt", sql.Decimal(18, 4), finalNetTotal);
              rcptDtlReq.input("paidUp", sql.Decimal(18, 4), ncAmt);
              rcptDtlReq.input("balanceAmt", sql.Decimal(18, 4), runningBal);
              rcptDtlReq.input(
                "createUser",
                sql.VarChar(20),
                activeCashierId.slice(0, 20),
              );
              await rcptDtlReq.execute("sp_insert_tblAccountsReceiptDetail");
            }
          }

          // 6. Update BalanceAmt and PaidAmt on tblAccountsReceivable (fncUpdateBalAmt parity: BalanceAmt = creditAmount, PaidAmt = finalNetTotal - creditAmount)
          const nonCreditPaid = Math.max(
            0,
            parseFloat((finalNetTotal - creditAmount).toFixed(2)),
          );
          const updateBalReq = new sql.Request(transaction);
          updateBalReq.input("invNo", sql.VarChar(20), officialInvoiceNo);
          updateBalReq.input("balAmt", sql.Decimal(18, 4), creditAmount);
          updateBalReq.input("paidAmt", sql.Decimal(18, 4), nonCreditPaid);
          await updateBalReq.query(
            "UPDATE tblAccountsReceivable SET BalanceAmt = @balAmt, Paidamt = @paidAmt WHERE RTRIM(LTRIM(TranNo)) = RTRIM(LTRIM(@invNo))",
          );

          console.log(
            `✅ [CREDIT A/R POSTED]: Invoice ${officialInvoiceNo} recorded in tblAccountsReceivable (Balance: $${creditAmount}, Paid: $${nonCreditPaid})`,
          );
        } catch (arErr) {
          console.error("❌ [A/R POSTING ERROR]:", arErr.message);
          throw new Error(
            "Failed to record Credit Sale into Accounts Receivable: " +
              arErr.message,
          );
        }
      }

      // JAVITH 02-12-2026,SuMu, Bavani 02-12-2026,SuMu: Kept existing 4c member savings/points flow;
      // added 4b Voucher Discount (Sp_VoucherDiscountDetailSave -> tblVoucherDiscountDetailCur) and
      // Member Point Voucher Redemption (Sp_VoucherDetailSave -> tblVoucherDetailCur & Sp_VoucherPayment -> tblMemberRewardPointUsage)
      // per frmPos.vb / clsSales.vb before Sp_MemberRedemptionPoint executes.
      let resolvedMemberPointsBefore = Number(memberPoints) || 0;
      if (activeMemberVouchers.length > 0) {
        if (!cleanMemberCode) {
          const memReqErr = new Error(
            "Member must be selected to redeem member point vouchers.",
          );
          memReqErr.statusCode = 400;
          memReqErr.code = "MEMBER_REQUIRED";
          throw memReqErr;
        }
        const totalRequestedPts = activeMemberVouchers.reduce(
          (sum, v) =>
            sum +
            (Number(v.usagePoints) ||
              Number(v.rpUsage || 0) * Number(v.denomination ?? v.qty ?? 0)),
          0,
        );
        const memPtsReq = new sql.Request(transaction);
        memPtsReq.input("mCode", sql.VarChar(20), cleanMemberCode.slice(0, 20));
        const memPtsRes = await memPtsReq.query(`
          SELECT TOP 1 (ISNULL(TotalRewardPoint, 0) - ISNULL(TotalUsagePoint, 0)) AS AvailablePoints
          FROM tblMember WITH (UPDLOCK, HOLDLOCK)
          WHERE RTRIM(LTRIM(MemberCode)) = @mCode
        `);
        if (!memPtsRes.recordset || memPtsRes.recordset.length === 0) {
          const memMissingErr = new Error(
            `Member '${cleanMemberCode}' was not found in tblMember.`,
          );
          memMissingErr.statusCode = 400;
          memMissingErr.code = "MEMBER_NOT_FOUND";
          throw memMissingErr;
        }
        resolvedMemberPointsBefore = Number(
          memPtsRes.recordset[0].AvailablePoints || 0,
        );
        if (totalRequestedPts > resolvedMemberPointsBefore) {
          const ptsErr = new Error(
            `Insufficient Member Points: Requested (${totalRequestedPts}) exceeds available balance (${resolvedMemberPointsBefore}).`,
          );
          ptsErr.statusCode = 400;
          ptsErr.code = "INSUFFICIENT_MEMBER_POINTS";
          throw ptsErr;
        }
      }

      // 4b-1. Regular Discount Vouchers -> Sp_VoucherDiscountDetailSave (tblVoucherDiscountDetailCur)
      for (const v of activeVoucherDiscounts) {
        const vCode = String(v.voucherCode || "")
          .trim()
          .slice(0, 20);
        const vAmt = Number(v.voucherAmount ?? v.vAmount ?? 0) || 0;
        const vDenom = Number(v.denomination ?? v.qty ?? 0) || 0;
        const vTotal = Number(v.voucherTotal ?? vAmt * vDenom) || 0;
        const vdReq = new sql.Request(transaction);
        vdReq.input("InvoiceNo", sql.Char(20), officialInvoiceNo.slice(0, 20));
        vdReq.input("InvoiceDate", sql.DateTime, checkoutTime);
        vdReq.input("VoucherCode", sql.VarChar(20), vCode);
        vdReq.input("VoucherValue", sql.Decimal(18, 2), vAmt);
        vdReq.input("Denomination", sql.Decimal(18, 2), vDenom);
        vdReq.input("VoucherTotal", sql.Decimal(18, 2), vTotal);
        vdReq.input("UserID", sql.Char(10), activeCashierId.slice(0, 10));
        await vdReq.execute("Sp_VoucherDiscountDetailSave");
      }

      // 4b-2. Member Point Redemption Vouchers -> Sp_VoucherDetailSave (tblVoucherDetailCur) & Sp_VoucherPayment
      for (const mv of activeMemberVouchers) {
        const mvCode = String(mv.voucherCode || "")
          .trim()
          .slice(0, 20);
        const mvAmt = Number(mv.voucherAmount ?? mv.vAmount ?? 0) || 0;
        const mvDenom = Number(mv.denomination ?? mv.qty ?? 0) || 0;
        const mvTotal = Number(mv.voucherTotal ?? mvAmt * mvDenom) || 0;
        const mvPts =
          Number(mv.usagePoints ?? (Number(mv.rpUsage) || 0) * mvDenom) || 0;

        const mvdReq = new sql.Request(transaction);
        mvdReq.input("InvoiceNo", sql.Char(20), officialInvoiceNo.slice(0, 20));
        mvdReq.input("InvoiceDate", sql.DateTime, checkoutTime);
        mvdReq.input("VoucherCode", sql.VarChar(20), mvCode);
        mvdReq.input("VoucherValue", sql.Decimal(18, 2), mvAmt);
        mvdReq.input("Denomination", sql.Decimal(18, 2), mvDenom);
        mvdReq.input("VoucherTotal", sql.Decimal(18, 2), mvTotal);
        mvdReq.input("VoucherPoints", sql.Decimal(18, 2), mvPts);
        mvdReq.input("UserID", sql.Char(10), activeCashierId.slice(0, 10));
        await mvdReq.execute("Sp_VoucherDetailSave");

        if (mvAmt > 0) {
          const vpReq = new sql.Request(transaction);
          vpReq.input(
            "LocationCode",
            sql.Char(10),
            resolvedLocationCode.slice(0, 10),
          );
          vpReq.input("MemberCode", sql.Char(20), cleanMemberCode.slice(0, 20));
          vpReq.input(
            "InvoiceNo",
            sql.Char(20),
            officialInvoiceNo.slice(0, 20),
          );
          vpReq.input("InvoiceDate", sql.DateTime, checkoutTime);
          vpReq.input("VoucherAmount", sql.Money, mvAmt);
          vpReq.input("VoucherNo", sql.Char(10), mvCode.slice(0, 10));
          vpReq.input("UsagePoint", sql.Decimal(18, 2), mvPts);
          vpReq.input("UserID", sql.Char(10), activeCashierId.slice(0, 10));
          await vpReq.execute("Sp_VoucherPayment");
        }
      }

      // 4c. Member Savings & Points Save (frmPos.vb fncSaveMemberSavings L6330 parity - non-ERP SPs)
      if (cleanMemberCode) {
        try {
          const memCfgRes = await new sql.Request(transaction).query(`
            SELECT
              (SELECT TOP 1 RTRIM(LTRIM(ISNULL(Value, ''))) FROM tblMaParamMaster WHERE UPPER(RTRIM(LTRIM(ParamCode))) IN ('ALLOWMEMBERPRICE', 'ALLOW MEMBER PRICE')) AS AllowMemberPrice,
              (SELECT TOP 1 ISNULL(MinBillvalue, 0) FROM tblMaCompany WHERE CompanyCode = '1') AS MinBillvalue
          `);
          const allowMemVal = String(
            memCfgRes.recordset?.[0]?.AllowMemberPrice || "",
          ).toUpperCase();
          const allowMemberPrice = ["1", "TRUE", "Y", "YES"].includes(
            allowMemVal,
          );
          const minBillValue = Number(
            memCfgRes.recordset?.[0]?.MinBillvalue || 0,
          );

          if (
            allowMemberPrice &&
            finalNetTotal + finalBillDiscount >= minBillValue
          ) {
            const msReq = new sql.Request(transaction);
            msReq.input(
              "InvoiceNo",
              sql.VarChar(20),
              officialInvoiceNo.slice(0, 20),
            );
            msReq.input("InvoiceDate", sql.DateTime, checkoutTime);
            msReq.input("InvoiceAmount", sql.Decimal(18, 2), finalNetTotal);
            msReq.input(
              "MemberCode",
              sql.VarChar(20),
              cleanMemberCode.slice(0, 20),
            );
            msReq.input(
              "MemberSavings",
              sql.Decimal(18, 2),
              totalMemberDiscount,
            );
            msReq.input(
              "PrevSavings",
              sql.Decimal(18, 2),
              Number(prevMemberSavings) || 0,
            );
            msReq.input(
              "LocationCode",
              sql.VarChar(20),
              resolvedLocationCode.slice(0, 20),
            );
            msReq.input(
              "UserId",
              sql.VarChar(20),
              activeCashierId.slice(0, 20),
            );
            await msReq.execute("sp_MemberSavingsSave");
          }

          if (isMemberRedemption || activeMemberVouchers.length > 0) {
            // Sp_MemberRedemptionPoint joins tblVoucherDetailCur.VoucherAmount = tblMemberVoucherMaster.VAmount;
            // guard that @UsagePoint resolves > 0 so tblMember.TotalUsagePoint is never set to NULL.
            const vchCntRes = await new sql.Request(transaction).input(
              "invNo",
              sql.VarChar(20),
              officialInvoiceNo.slice(0, 20),
            ).query(`
                SELECT ISNULL(SUM(ISNULL(A.Denomination, 0) * B.RPUsage), 0) AS CalcUsagePoints
                FROM tblVoucherDetailCur A
                INNER JOIN tblMemberVoucherMaster B ON A.VoucherAmount = B.VAmount
                WHERE RTRIM(LTRIM(A.InvoiceNo)) = RTRIM(LTRIM(@invNo))
              `);
            if (Number(vchCntRes.recordset?.[0]?.CalcUsagePoints || 0) > 0) {
              const mrReq = new sql.Request(transaction);
              mrReq.input(
                "MemberCode",
                sql.Char(20),
                cleanMemberCode.slice(0, 20),
              );
              mrReq.input(
                "InvoiceNo",
                sql.Char(20),
                officialInvoiceNo.slice(0, 20),
              );
              mrReq.input("InvoiceDate", sql.DateTime, checkoutTime);
              mrReq.input(
                "PointBefore",
                sql.Decimal(18, 2),
                resolvedMemberPointsBefore,
              );
              mrReq.input("VoucherAmount", sql.Money, 0);
              mrReq.input("UserID", sql.Char(10), activeCashierId.slice(0, 10));
              await mrReq.execute("Sp_MemberRedemptionPoint");
            }
          }

          const ptLogReq = new sql.Request(transaction);
          ptLogReq.input(
            "InvoiceNo",
            sql.VarChar(30),
            officialInvoiceNo.slice(0, 30),
          );
          ptLogReq.input("BillCancelNo", sql.VarChar(10), "");
          ptLogReq.input(
            "MemberCode",
            sql.VarChar(30),
            cleanMemberCode.slice(0, 30),
          );
          ptLogReq.input(
            "UserID",
            sql.VarChar(20),
            activeCashierId.slice(0, 20),
          );
          await ptLogReq.execute("sp_SaveMemberPointsByInvoice");
        } catch (memErr) {
          console.error("❌ [MEMBER SAVINGS/POINTS ERROR]:", memErr.message);
          throw new Error(
            "Failed to save member points/savings: " + memErr.message,
          );
        }
      }

      // 5. Clean temporary sales & summary tables for this terminal (frmPos.vb parity)
      const clearTemp = new sql.Request(transaction);
      clearTemp.input("term", sql.VarChar(20), termCode);
      await clearTemp.query(`
        DELETE FROM tblTempSales WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term);
        DELETE FROM tblTempSalesSummary WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term);
      `);

      await transaction.commit();
      return res.status(200).json({
        success: true,
        invoiceNo: officialInvoiceNo,
        netTotal: finalNetTotal,
        // JAVITH 19-12-2026,SuMu: Keep receipt printing after commit and return the GST values that were saved.
        gstType: effectiveGstType,
        taxPerc: billingConfig.taxPerc,
        tax: finalGst,
        roundOff: finalRoundOff,
        tenderAmount: finalTender,
        balance: finalBalance,
        message: "Checkout completed successfully",
      });
    } catch (txErr) {
      await transaction.rollback();
      if (txErr.statusCode === 400) {
        return res
          .status(400)
          .json({
            success: false,
            code: txErr.code || "VALIDATION_ERROR",
            message: txErr.message,
          });
      }
      throw txErr;
    }
  } catch (err) {
    console.error("❌ [CHECKOUT ERROR]:", err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ------------------------------------------------------------------------------
// JAVITH 02-12-2026,SuMu: Deposit Flow Routes (frmPos.vb / frmViewDeposit.vb Parity)
// - GET  /api/cart/deposits            : List open deposits (InvoiceCreated=0, CancelFlag='N')
// - GET  /api/cart/deposits/:depositNo : Fetch deposit header, detail items, and paymode rows
// - POST /api/cart/deposit             : Save Deposit via Sp_GetUpdateDepositNo -> sp_SalesDepositHeader -> sp_SalesDepositDetail -> sp_DepositPayModeDetail
// ------------------------------------------------------------------------------
router.get("/deposits", async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool)
      return res
        .status(503)
        .json({ success: false, message: "DB unreachable" });

    const search = String(req.query.search || "").trim();
    const customerCode = String(req.query.customerCode || "").trim();
    const reqDb = pool.request();
    reqDb.input("search", sql.VarChar(50), search);
    reqDb.input("cust", sql.VarChar(20), customerCode);

    const result = await reqDb.query(`
      SELECT TOP 100
        RTRIM(LTRIM(H.DepositNo)) AS DepositNo,
        H.DepositDate,
        RTRIM(LTRIM(ISNULL(H.CustomerCode, 'CASH'))) AS CustomerCode,
        RTRIM(LTRIM(ISNULL(H.CustomerName, 'CASH'))) AS CustomerName,
        RTRIM(LTRIM(ISNULL(H.CashierId, ''))) AS CashierId,
        RTRIM(LTRIM(ISNULL(H.LocationCode, ''))) AS LocationCode,
        RTRIM(LTRIM(ISNULL(H.TerminalCode, ''))) AS TerminalCode,
        ISNULL(H.TotalValue, 0) AS TotalValue,
        ISNULL(H.Gst, 0) AS Gst,
        ISNULL(H.DetailDiscount, 0) AS DetailDiscount,
        ISNULL(H.NetDiscount, 0) AS NetDiscount,
        ISNULL(H.NetTotal, 0) AS NetTotal,
        ISNULL(H.TotalLines, 0) AS TotalLines,
        ISNULL((
          SELECT SUM(ISNULL(P.Amount, 0))
          FROM tblPaymodeDepositCur P
          WHERE RTRIM(LTRIM(P.DepositNo)) = RTRIM(LTRIM(H.DepositNo))
        ), 0) AS DepositPaidAmount
      FROM tblDepositHeaderCur H
      WHERE ISNULL(H.InvoiceCreated, 0) = 0
        AND ISNULL(NULLIF(RTRIM(LTRIM(H.CancelFlag)), ''), 'N') = 'N'
        AND UPPER(RTRIM(LTRIM(ISNULL(H.SalesType, 'DEPOSIT')))) = 'DEPOSIT'
        AND (@cust = '' OR RTRIM(LTRIM(H.CustomerCode)) = @cust)
        AND (
          @search = ''
          OR RTRIM(LTRIM(H.DepositNo)) LIKE '%' + @search + '%'
          OR RTRIM(LTRIM(H.CustomerCode)) LIKE '%' + @search + '%'
          OR RTRIM(LTRIM(H.CustomerName)) LIKE '%' + @search + '%'
        )
      ORDER BY H.CreateDate DESC
    `);

    return res.status(200).json({
      success: true,
      deposits: result.recordset || [],
    });
  } catch (err) {
    console.error("❌ [DEPOSITS LIST ERROR]:", err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.get("/deposits/:depositNo", async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool)
      return res
        .status(503)
        .json({ success: false, message: "DB unreachable" });

    const depNo = String(req.params.depositNo || "").trim();
    if (!depNo)
      return res
        .status(400)
        .json({ success: false, message: "depositNo is required" });

    const reqDb = pool.request();
    reqDb.input("depNo", sql.VarChar(20), depNo);
    const result = await reqDb.query(`
      SELECT TOP 1
        RTRIM(LTRIM(DepositNo)) AS DepositNo,
        DepositDate,
        CashierID,
        TerminalCode,
        LocationCode,
        GstType,
        Balance,
        RTRIM(LTRIM(ISNULL(CustomerCode, 'CASH'))) AS CustomerCode,
        RTRIM(LTRIM(ISNULL(CustomerName, 'CASH'))) AS CustomerName,
        ISNULL(TotalValue, 0) AS TotalValue,
        ISNULL(Gst, 0) AS Gst,
        ISNULL(DetailDiscount, 0) AS DetailDiscount,
        ISNULL(NetDiscount, 0) AS NetDiscount,
        ISNULL(NetTotal, 0) AS NetTotal,
        ISNULL(RoundOff, 0) AS RoundOff,
        ISNULL(DiscountRemarks, '') AS DiscountRemarks,
        ISNULL(InvoiceCreated, 0) AS InvoiceCreated,
        RTRIM(LTRIM(ISNULL(CancelFlag, 'N'))) AS CancelFlag
      FROM tblDepositHeaderCur
      WHERE RTRIM(LTRIM(DepositNo)) = @depNo;

      SELECT
        RTRIM(LTRIM(InventoryCode)) AS code,
        RTRIM(LTRIM(ISNULL(Description, ''))) AS description,
        ISNULL(Qty, 1) AS qty,
        ISNULL(Price, 0) AS price,
        ISNULL(Discount, 0) AS disc,
        ISNULL(NetAmount, 0) AS amount,
        ISNULL(TaxPerc, 0) AS gstPrec,
        ISNULL(MemberDiscount, 0) AS memberDiscount,
        RTRIM(LTRIM(ISNULL(SalesManId, ''))) AS salesman
      FROM tblDepositDetailCur
      WHERE RTRIM(LTRIM(DepositNo)) = @depNo;

      SELECT
        RTRIM(LTRIM(Paymode)) AS payMode,
        ISNULL(Amount, 0) AS amount,
        RTRIM(LTRIM(ISNULL(SlipNo, ''))) AS slipNo
      FROM tblPaymodeDepositCur
      WHERE RTRIM(LTRIM(DepositNo)) = @depNo;
    `);

    const header = result.recordsets?.[0]?.[0];
    if (!header) {
      return res
        .status(404)
        .json({ success: false, message: `Deposit '${depNo}' not found` });
    }
    const items = result.recordsets?.[1] || [];
    const paymodes = result.recordsets?.[2] || [];
    const depositPaidAmount = parseFloat(
      paymodes.reduce((s, p) => s + (Number(p.amount) || 0), 0).toFixed(2),
    );

    return res.status(200).json({
      success: true,
      deposit: {
        ...header,
        depositPaidAmount,
        items,
        paymodes,
      },
    });
  } catch (err) {
    console.error("❌ [DEPOSIT DETAIL ERROR]:", err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// JAVITH 19-12-2026,SuMu: Keep the existing deposit cancellation procedure and serialize cancellation with conversion at the signed shop.
router.post("/deposits/:depositNo/cancel", async (req, res) => {
  const cashier = getCashierSession(req);
  const depositNo = String(req.params.depositNo || "").trim();
  if (!cashier || !cashier.locationCode)
    return res
      .status(401)
      .json({ success: false, message: "Sign in again to cancel a deposit." });
  if (!depositNo || depositNo.length > 15)
    return res
      .status(400)
      .json({ success: false, message: "Invalid deposit number." });
  try {
    const pool = await getPool();
    if (!pool)
      return res
        .status(503)
        .json({ success: false, message: "DB unreachable" });
    if (!(await canCashierRefund(pool, cashier)))
      return res
        .status(403)
        .json({
          success: false,
          message: "This cashier cannot cancel a deposit.",
        });
    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    try {
      const check = new sql.Request(transaction);
      check.input("DepositNo", sql.Char(15), depositNo);
      check.input("Location", sql.Char(10), cashier.locationCode.trim());
      const open = await check.query(`
        SELECT DepositNo FROM tblDepositHeaderCur WITH (UPDLOCK, HOLDLOCK)
        WHERE DepositNo = @DepositNo AND LocationCode = @Location AND ISNULL(InvoiceCreated, 0) = 0
          AND ISNULL(NULLIF(RTRIM(LTRIM(CancelFlag)), ''), 'N') = 'N';
      `);
      if (!open.recordset?.[0]) {
        await transaction.rollback();
        return res
          .status(409)
          .json({
            success: false,
            message: "This deposit is no longer open at this shop.",
          });
      }
      check.input("TerminalCode", sql.Char(20), cashier.terminalCode.trim());
      check.input("UserID", sql.Char(10), cashier.userCode.trim());
      await check.execute("sp_SalesDepositBillCancel");
      await transaction.commit();
      return res.json({ success: true, depositNo });
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  } catch (error) {
    console.error("[DEPOSIT CANCEL ERROR]", error.message);
    return res
      .status(500)
      .json({ success: false, message: "Failed to cancel the deposit." });
  }
});

router.post("/deposit", async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool)
      return res
        .status(503)
        .json({ success: false, message: "DB unreachable" });

    const {
      terminalCode,
      cashierId = "",
      locationCode = "",
      items = [],
      payMode = "CASH",
      payments = [],
      tenderAmount = 0,
      netTotal,
      billDiscount = 0,
      discountRemarks = "",
      balance = 0,
      customerCode = "CASH",
      customerName = "CASH",
      memberCode = "",
      memberDiscount = 0,
    } = req.body;

    const termCode = getCleanTerminalCode(terminalCode);
    if (!termCode)
      return res
        .status(400)
        .json({ success: false, message: "terminalCode is required" });
    const activeCashierId = String(cashierId || "").trim();
    if (!activeCashierId)
      return res
        .status(400)
        .json({
          success: false,
          code: "CASHIER_REQUIRED",
          message: "cashierId is required",
        });
    if (!items || items.length === 0)
      return res
        .status(400)
        .json({ success: false, message: "No items in cart for deposit" });
    let attempt;
    try {
      attempt = checkoutAttempt(req.body);
    } catch (error) {
      return res.status(400).json({ success: false, message: error.message });
    }

    const resolvedLocationCode = await getDbLocationCode(
      pool,
      termCode,
      locationCode,
      { preferTerminal: true },
    );
    if (!resolvedLocationCode) {
      return res.status(400).json({
        success: false,
        code: "LOCATION_REQUIRED",
        message:
          "locationCode could not be resolved from session, tblMaTerminal, or tblMaCompany.",
      });
    }

    const billingConfig = await loadCompanyBillingConfig(pool, {
      requireCompany: true,
    });
    // JAVITH 19-12-2026,SuMu: Keep the existing save procedures and use the same company GST mode as the cart.
    const effectiveGstType = billingConfig.gstType;

    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    try {
      // JAVITH 19-12-2026,SuMu: Keep existing deposit numbering and recover an already committed advance after a retry.
      if (attempt) {
        const saved = await recoverCheckout(
          sql,
          transaction,
          attempt,
          {
            terminal: termCode,
            cashier: activeCashierId,
            location: resolvedLocationCode,
          },
          { deposit: true },
        );
        if (saved) {
          await transaction.commit();
          const savedNo = String(saved.InvoiceNo).trim();
          if (!String(saved.Remarks).startsWith(attempt.marker)) {
            return res
              .status(409)
              .json({
                success: false,
                code: "DEPOSIT_CHANGED",
                depositNo: savedNo,
              });
          }
          return res.json({
            success: true,
            replayed: true,
            depositNo: savedNo,
            netTotal: Number(saved.NetTotal),
            depositPaidAmount:
              Number(saved.TenderAmount) - Number(saved.Balance),
          });
        }
      }
      const preparedLines = await prepareSaleLines(
        () => new sql.Request(transaction),
        items,
        billingConfig,
      );
      const computedSummary = computeSaleSummary(
        preparedLines,
        billDiscount,
        billingConfig,
      );
      const finalTotalValue = computedSummary.totalValue;
      const finalDetailDiscount = computedSummary.detailDiscount;
      const finalBillDiscount = Number(billDiscount) || 0;
      const finalGst = computedSummary.tax;
      const finalRoundOff = computedSummary.roundOff;
      const finalNetTotal = computedSummary.netTotal;
      if (
        netTotal != null &&
        Math.round(Number(netTotal) * 100) !== Math.round(finalNetTotal * 100)
      ) {
        const totalError = new Error(
          "The bill total changed under the current company GST setup. Refresh the cart and confirm the total.",
        );
        totalError.statusCode = 400;
        totalError.code = "CHECKOUT_TOTAL_CHANGED";
        throw totalError;
      }
      const payList =
        Array.isArray(payments) && payments.length > 0
          ? payments.filter((p) => Number(p.amount) > 0)
          : [
              {
                payMode: payMode || "CASH",
                amount: Number(tenderAmount) || finalNetTotal,
                slipNo: "",
              },
            ];
      const totalDepositTender = parseFloat(
        payList.reduce((s, p) => s + (Number(p.amount) || 0), 0).toFixed(2),
      );
      if (totalDepositTender <= 0) {
        await transaction.rollback();
        return res
          .status(400)
          .json({
            success: false,
            message: "Deposit payment amount must be greater than 0.",
          });
      }
      // Keep partial deposits and validate their terminal references before allocating a deposit number.
      try {
        verifyExternalPaymentReferences(payList);
        const modeFlags = await new sql.Request(transaction).query(
          "SELECT PayMode, isVoucher, isMember FROM tblInvPaymode WHERE Active = 1",
        );
        validateVoucherSettlement(
          [],
          [],
          payList,
          modeFlags.recordset || [],
          0,
          0,
        );
      } catch (err) {
        await transaction.rollback();
        return res.status(400).json({ success: false, message: err.message });
      }
      const finalTender =
        Number(tenderAmount) > 0 ? Number(tenderAmount) : totalDepositTender;
      const finalBalance =
        balance !== undefined && balance !== null
          ? Math.max(0, Number(balance))
          : Math.max(0, parseFloat((finalTender - finalNetTotal).toFixed(2)));
      // Keep partial advances valid while reconciling their tender and cash-only change.
      const nonCashDeposit = payList.filter(
        (p) => String(p.payMode).trim().toUpperCase() !== "CASH",
      );
      if (
        nonCashDeposit.some(
          (p) => String(p.payMode).trim().toUpperCase() === "CREDIT",
        ) ||
        nonCashDeposit.reduce((sum, p) => sum + Number(p.amount), 0) >
          finalNetTotal + 0.001 ||
        Math.round(finalTender * 100) !==
          Math.round(totalDepositTender * 100) ||
        Math.round(finalBalance * 100) !==
          Math.max(
            0,
            Math.round(totalDepositTender * 100) -
              Math.round(finalNetTotal * 100),
          )
      ) {
        await transaction.rollback();
        return res
          .status(400)
          .json({
            success: false,
            message: "Deposit tender and cash change do not match the bill.",
          });
      }

      const cleanCustomerCode = String(customerCode || "CASH").trim() || "CASH";
      const cleanCustomerName =
        String(customerName || cleanCustomerCode).trim() || "CASH";
      const cleanMemberCode =
        memberCode && String(memberCode).trim().toUpperCase() !== "CASH"
          ? String(memberCode).trim()
          : "";
      const totalMemberDiscount =
        Number(memberDiscount) ||
        items.reduce(
          (acc, it) =>
            acc + (Number(it.memberDiscount) || Number(it.memDisc) || 0),
          0,
        );

      await validateBillDiscount(
        transaction,
        req,
        termCode,
        computedSummary.subTotal + finalBillDiscount,
        finalBillDiscount,
      );

      // 1. Generate DepositNo via Sp_GetUpdateDepositNo
      const nextDepRes = await new sql.Request(transaction).execute(
        "Sp_GetUpdateDepositNo",
      );
      const officialDepositNo = String(
        nextDepRes.recordset?.[0]?.NextDepositNo || "",
      ).trim();
      if (!officialDepositNo) {
        throw new Error(
          "Failed to generate DepositNo from Sp_GetUpdateDepositNo",
        );
      }

      // 2. Save Deposit Header via sp_SalesDepositHeader (adjust NetTotal when @GstType <> 'I')
      const netTotalForSp =
        effectiveGstType !== "I"
          ? parseFloat((finalNetTotal - finalGst).toFixed(2))
          : finalNetTotal;
      const depHdrReq = new sql.Request(transaction);
      depHdrReq.input(
        "DepositNo",
        sql.Char(15),
        officialDepositNo.slice(0, 15),
      );
      depHdrReq.input("sDate", sql.DateTime, new Date());
      depHdrReq.input("TotalValue", sql.Decimal(18, 2), finalTotalValue);
      depHdrReq.input("Gst", sql.Decimal(18, 4), finalGst);
      depHdrReq.input(
        "DetailDiscount",
        sql.Decimal(18, 2),
        finalDetailDiscount,
      );
      depHdrReq.input("NetDiscount", sql.Decimal(18, 2), finalBillDiscount);
      depHdrReq.input("DiscountType", sql.Char(15), "");
      depHdrReq.input("NetTotal", sql.Decimal(18, 2), netTotalForSp);
      depHdrReq.input("CashierId", sql.Char(10), activeCashierId.slice(0, 10));
      depHdrReq.input(
        "LocationCode",
        sql.Char(10),
        resolvedLocationCode.slice(0, 10),
      );
      depHdrReq.input("TerminalCode", sql.Char(10), termCode.slice(0, 10));
      depHdrReq.input("TotalLines", sql.Decimal(18, 0), items.length);
      depHdrReq.input("TenderAmount", sql.Decimal(18, 2), finalTender);
      depHdrReq.input("Balance", sql.Decimal(18, 2), finalBalance);
      depHdrReq.input("SalesType", sql.Char(10), "DEPOSIT");
      depHdrReq.input(
        "CustomerCode",
        sql.Char(20),
        cleanCustomerCode.slice(0, 20),
      );
      depHdrReq.input(
        "CustomerName",
        sql.Char(50),
        cleanCustomerName.slice(0, 50),
      );
      depHdrReq.input("Address1", sql.Char(50), "");
      depHdrReq.input("Address2", sql.Char(50), "");
      depHdrReq.input("Address3", sql.Char(50), "");
      depHdrReq.input("Phone", sql.Char(15), "");
      depHdrReq.input("Fax", sql.Char(15), "");
      depHdrReq.input(
        "MemberDiscount",
        sql.Decimal(18, 2),
        totalMemberDiscount,
      );
      depHdrReq.input("MemberCode", sql.Char(20), cleanMemberCode.slice(0, 20));
      depHdrReq.input("RewardPoint", sql.Decimal(18, 0), 0);
      depHdrReq.input("GstType", sql.Char(10), effectiveGstType.slice(0, 10));
      depHdrReq.input("PackageType", sql.Char(3), "");
      depHdrReq.input("RoundOff", sql.Decimal(18, 2), finalRoundOff);
      depHdrReq.input(
        "DiscountRemarks",
        sql.NVarChar(200),
        String(discountRemarks || "").slice(0, 200),
      );
      depHdrReq.input("UserID", sql.Char(10), activeCashierId.slice(0, 10));
      await depHdrReq.execute("sp_SalesDepositHeader");
      if (attempt) {
        const markerReq = new sql.Request(transaction);
        markerReq.input("DepositNo", sql.Char(15), officialDepositNo);
        markerReq.input("marker", sql.NVarChar(200), attempt.marker);
        await markerReq.query(
          "UPDATE tblDepositHeaderCur SET Remarks = @marker WHERE DepositNo = @DepositNo",
        );
      }

      // 3. Save Deposit Line Items via sp_SalesDepositDetail
      // JAVITH 19-12-2026,SuMu: Keep sp_SalesDepositDetail's tax calculation and pass each line's share of the bill discount.
      const depositLines = allocateCheckoutLineAmounts(preparedLines, {
        billDiscount: finalBillDiscount,
        tax: finalGst,
        gstType: effectiveGstType,
      });
      for (const {
        it,
        attr,
        invCode,
        qtyNum,
        priceNum,
        totalVal,
        discNum,
        memberDiscNum,
        netAmount,
        gstPrec,
        netDiscount,
        gst,
        actualSales,
      } of depositLines) {
        const prmFlag =
          it.promoCode ||
          it.discountPriceCode ||
          it.promoDisc > 0 ||
          it.pairDisc > 0
            ? "Y"
            : "N";
        const salesmanCode = String(it.salesman || "")
          .trim()
          .slice(0, 10);

        const dtlReq = new sql.Request(transaction);
        dtlReq.input("DepositNo", sql.Char(15), officialDepositNo.slice(0, 15));
        dtlReq.input("InventoryCode", sql.Char(20), invCode.slice(0, 20));
        dtlReq.input(
          "Description",
          sql.NVarChar(100),
          String(it.description || "").slice(0, 100),
        );
        dtlReq.input("Qty", sql.Decimal(18, 2), qtyNum);
        dtlReq.input("Price", sql.Decimal(18, 2), priceNum);
        dtlReq.input("TotalValue", sql.Decimal(18, 2), totalVal);
        dtlReq.input("Discount", sql.Decimal(18, 2), discNum);
        dtlReq.input("NetDiscount", sql.Decimal(18, 2), netDiscount);
        dtlReq.input("NetAmount", sql.Decimal(18, 2), netAmount);
        dtlReq.input("ActualSales", sql.Decimal(18, 2), actualSales);
        dtlReq.input("Gst", sql.Decimal(18, 4), gst);
        dtlReq.input("SalesmanId", sql.Char(10), salesmanCode);
        dtlReq.input(
          "DeptCode",
          sql.Char(10),
          String(attr.DepartmentCode || "")
            .trim()
            .slice(0, 10),
        );
        dtlReq.input(
          "CategoryCode",
          sql.Char(20),
          String(attr.CategoryCode || "")
            .trim()
            .slice(0, 20),
        );
        dtlReq.input(
          "BrandCode",
          sql.Char(20),
          String(attr.BrandCode || "")
            .trim()
            .slice(0, 20),
        );
        dtlReq.input("UserID", sql.Char(10), activeCashierId.slice(0, 10));
        dtlReq.input(
          "LocationCode",
          sql.Char(10),
          resolvedLocationCode.slice(0, 10),
        );
        dtlReq.input("MemberDiscount", sql.Decimal(18, 2), memberDiscNum);
        dtlReq.input("GSTType", sql.Char(10), effectiveGstType.slice(0, 10));
        dtlReq.input("PRMFlag", sql.Char(1), prmFlag);
        dtlReq.input(
          "EventDesc",
          sql.VarChar(100),
          String(it.promoName || "").slice(0, 100),
        );
        dtlReq.input("FreeItem", sql.Char(10), "");
        dtlReq.input("MRP", sql.Money, 0);
        dtlReq.input("TaxPerc", sql.Decimal(18, 2), gstPrec);
        dtlReq.input("ExpiryDate", sql.Char(8), "");
        dtlReq.input("BatchNo", sql.NVarChar(50), "");
        dtlReq.input("BinNo", sql.Char(10), "");
        dtlReq.input("CardType", sql.Char(10), "");
        dtlReq.input("CardCommPerc", sql.Decimal(18, 2), 0);
        dtlReq.input("Remarks", sql.VarChar(120), "");
        dtlReq.input("SerialNo", sql.VarChar(50), "");
        dtlReq.input("MXRemarks", sql.VarChar(120), "");
        await dtlReq.execute("sp_SalesDepositDetail");
      }

      // 4. Save Deposit Paymode Detail via sp_DepositPayModeDetail (deducting CASH change due)
      let remainingChange = finalBalance;
      for (const p of payList) {
        const pMode = String(p.payMode || "CASH")
          .trim()
          .toUpperCase();
        const pAmt = Number(p.amount) || 0;
        let recordedAmt = pAmt;
        if (pMode === "CASH" && remainingChange > 0) {
          const deduct = Math.min(pAmt, remainingChange);
          recordedAmt = parseFloat((pAmt - deduct).toFixed(2));
          remainingChange = parseFloat((remainingChange - deduct).toFixed(2));
        }
        const dpReq = new sql.Request(transaction);
        dpReq.input("InvoiceNo", sql.Char(15), officialDepositNo.slice(0, 15));
        dpReq.input("sDate", sql.DateTime, new Date());
        dpReq.input("PayMode", sql.Char(20), pMode.slice(0, 20));
        dpReq.input("Amount", sql.Decimal(10, 2), recordedAmt);
        dpReq.input("Commision", sql.Decimal(10, 2), Number(p.commission) || 0);
        dpReq.input(
          "SlipNo",
          sql.Char(50),
          String(p.slipNo || "")
            .trim()
            .slice(0, 50),
        );
        dpReq.input("UserID", sql.Char(10), activeCashierId.slice(0, 10));
        await dpReq.execute("sp_DepositPayModeDetail");
      }

      // 5. Clear temporary cart for this terminal
      const clearTemp = new sql.Request(transaction);
      clearTemp.input("term", sql.VarChar(20), termCode);
      await clearTemp.query(`
        DELETE FROM tblTempSales WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term);
        DELETE FROM tblTempSalesSummary WHERE UPPER(RTRIM(LTRIM(TerminalCode))) = UPPER(@term);
      `);

      await transaction.commit();
      return res.status(200).json({
        success: true,
        depositNo: officialDepositNo,
        netTotal: finalNetTotal,
        depositPaidAmount:
          parseFloat(
            payList.reduce((s, p) => s + (Number(p.amount) || 0), 0).toFixed(2),
          ) - finalBalance,
        message: "Deposit saved successfully",
      });
    } catch (txErr) {
      await transaction.rollback();
      if (txErr.statusCode === 400) {
        return res
          .status(400)
          .json({
            success: false,
            code: txErr.code || "VALIDATION_ERROR",
            message: txErr.message,
          });
      }
      throw txErr;
    }
  } catch (err) {
    console.error("❌ [DEPOSIT SAVE ERROR]:", err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});
