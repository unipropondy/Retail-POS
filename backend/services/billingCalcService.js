// ==============================================================================
// Module: Shared POS Billing Calculation Service (Exact VB.NET frmPos.vb Parity)
// File: backend/services/billingCalcService.js
// ==============================================================================

/**
 * Exact port of VB.NET frmPos.vb fncGetFivCentsRndOf (L6962-L7037).
 * NEW uses SALESDECIMALROUNDOFF to enable the frmPos net total calculation.
 */
function fncGetFivCentsRndOf(amount, options = {}) {
  const {
    posNetTotRndOff = false,
    tenCents = false,
    roundOffAbsorb = false,
  } = options;

  // JAVITH 22-12-2026,SuMu: Keep frmPos.vb's master switch and final rounding cases (6565, 6962).
  const dAmount = parseFloat((Number(amount) || 0).toFixed(2));
  if (!posNetTotRndOff) return dAmount;

  const cents = Math.round(dAmount * 100);
  const remainder = cents % (tenCents ? 10 : 5);
  if (roundOffAbsorb) {
    // frmPos.vb's absorbed ten-cent refund list omits -6.
    if (tenCents && remainder === -6) return dAmount;
    return (cents - remainder) / 100;
  }
  if (tenCents || String(options.companyShortCode || '').trim().toUpperCase() === 'PTP') {
    // Only positive remainders are handled here. PTP retains the selected modulus.
    return remainder > 0 ? (cents - remainder) / 100 : dAmount;
  }
  // Five-cent rounding uses the nearest step for both sales and refunds.
  return Math.round(cents / 5) * 5 / 100;
}

/**
 * Computes line GST amount matching frmPos.vb subGetGSTAmount / subReCalcDetailGST (L3019).
 */
function calculateLineGst({ netAmount, gstPrec = 0, gstType = 'Z', nonTaxItem = false }) {
  if (nonTaxItem) return 0;
  const amt = Number(netAmount) || 0;
  const rate = Number(gstPrec) || 0;
  const type = String(gstType || 'Z').trim().toUpperCase();
  if (rate <= 0 || type === 'Z') return 0;
  if (type === 'E') {
    return parseFloat(((amt * rate) / 100).toFixed(4));
  }
  if (type === 'I') {
    return parseFloat(((amt * rate) / (100 + rate)).toFixed(4));
  }
  return 0;
}

/**
 * Resolves effective tax percentage for an inventory item using ALLOWITEMWISETAX & NonTaxItem.
 */
function resolveItemGstPrec(item, companyBillingConfig = {}) {
  if (Boolean(item?.NonTaxItem ?? item?.nonTaxItem)) {
    return 0;
  }
  const allowItemWiseTax = companyBillingConfig.allowItemWiseTax !== false;
  const companyTaxPerc = Number(companyBillingConfig.taxPerc) || 0;
  const itemTax = Number(item?.OutputTax ?? item?.TaxPerc ?? item?.gstPrec ?? 0);
  if (allowItemWiseTax) {
    return itemTax > 0 ? itemTax : 0;
  }
  return companyTaxPerc;
}

/**
 * Exact port of frmPos.vb subCalcTotal + subRoundOffNetTotal + Savesummarytemp (L6565).
 */
function computePosSummary(items = [], billDiscount = 0, billingConfig = {}) {
  const gstType = String(billingConfig.gstType || 'Z').trim().toUpperCase();
  const gstPerc = Number(billingConfig.taxPerc) || 0;

  let totalValue = 0;
  let totalQty = 0;
  let lineNetSum = 0;
  let detailDiscount = 0;
  let taxableLineNetSum = 0;
  let itemGstSum = 0;

  for (const row of items) {
    const qty = Number(row.qty ?? row.Qty) || 0;
    const price = Number(row.price ?? row.Price) || 0;
    const disc = Number(row.disc ?? row.Discount) || 0;
    const amt = Number(row.amount ?? row.Amount) || 0;
    const nonTax = Boolean(row.nonTaxItem ?? row.NonTaxItem);
    const rowGstPrec = nonTax ? 0 : Number(row.gstPrec ?? row.GstPrec ?? 0);

    // JAVITH 19-12-2026,SuMu: Keep the saved carton gross when the displayed unit price is rounded.
    totalValue += String(row.itemType ?? row.ItemType ?? '').trim().toUpperCase() === 'CARTON' ? amt + disc : qty * price;
    totalQty += qty;
    lineNetSum += amt;
    detailDiscount += disc;

    if (!nonTax && rowGstPrec > 0) {
      taxableLineNetSum += amt;
    }
    itemGstSum += Number(row.gst ?? row.GST ?? 0);
  }

  const safeBillDisc = Number(billDiscount) || 0;
  const netBeforeBillTax = parseFloat((lineNetSum - safeBillDisc).toFixed(2));

  let nGST = 0;
  let rawNetTotal = netBeforeBillTax;

  // JAVITH 19-12-2026,SuMu: Keep the same tax calculation for sales and include signed GST on returns and exchanges.
  if (gstType === 'I') {
    if (safeBillDisc === 0 && itemGstSum !== 0) {
      nGST = itemGstSum;
    } else if (taxableLineNetSum !== 0 && lineNetSum !== 0) {
      const ratio = netBeforeBillTax / lineNetSum;
      const weightedTaxable = taxableLineNetSum * ratio;
      const effectiveRate = gstPerc > 0 ? gstPerc : 0;
      nGST = effectiveRate > 0 ? (weightedTaxable * effectiveRate) / (100 + effectiveRate) : itemGstSum * ratio;
    }
    rawNetTotal = netBeforeBillTax;
  } else if (gstType === 'E') {
    if (safeBillDisc === 0 && itemGstSum !== 0) {
      nGST = itemGstSum;
    } else if (taxableLineNetSum !== 0 && lineNetSum !== 0) {
      const ratio = netBeforeBillTax / lineNetSum;
      const weightedTaxable = taxableLineNetSum * ratio;
      const effectiveRate = gstPerc > 0 ? gstPerc : 0;
      nGST = effectiveRate > 0 ? (weightedTaxable * effectiveRate) / 100 : itemGstSum * ratio;
    }
    rawNetTotal = parseFloat((netBeforeBillTax + nGST).toFixed(2));
  } else {
    nGST = 0;
    rawNetTotal = netBeforeBillTax;
  }

  const rndNetTotal = fncGetFivCentsRndOf(rawNetTotal, {
    posNetTotRndOff: Boolean(billingConfig.posNetTotRndOff),
    tenCents: Boolean(billingConfig.tenCents),
    roundOffAbsorb: Boolean(billingConfig.roundOffAbsorb),
    companyShortCode: billingConfig.companyShortCode || '',
  });

  const dRoundOff = parseFloat((rndNetTotal - rawNetTotal).toFixed(2));
  let dRoundOffGST = 0;
  if (gstType === 'I' && gstPerc > 0) {
    dRoundOffGST = (dRoundOff * gstPerc) / (100 + gstPerc);
  }

  const finalTax = parseFloat((nGST + dRoundOffGST).toFixed(4));
  const totalDiscount = parseFloat((detailDiscount + safeBillDisc).toFixed(2));

  return {
    totalItems: items.length,
    totalQty: parseFloat(totalQty.toFixed(2)),
    totalValue: parseFloat(totalValue.toFixed(2)),
    grossTotal: parseFloat(lineNetSum.toFixed(2)),
    subTotal: netBeforeBillTax,
    detailDiscount: parseFloat(detailDiscount.toFixed(2)),
    billDiscount: parseFloat(safeBillDisc.toFixed(2)),
    discount: totalDiscount,
    tax: finalTax,
    roundOff: dRoundOff,
    netTotal: parseFloat(rndNetTotal.toFixed(2)),
  };
}

module.exports = {
  fncGetFivCentsRndOf,
  calculateLineGst,
  resolveItemGstPrec,
  computePosSummary,
};
