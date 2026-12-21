// ==============================================================================
// Module: Shared POS Billing Calculation Service (Exact VB.NET frmPos.vb Parity)
// File: backend/services/billingCalcService.js
// ==============================================================================

/**
 * Exact port of VB.NET frmPos.vb fncGetFivCentsRndOf (L6962-L7037).
 * Rounds a net total amount according to POSNETTOTROUNDOFF/POSNETTOTRNDOFF,
 * TENCENTROUNDOFF, ROUNDOFFABSORB, and ROUNDDOWN parameters.
 */
function fncGetFivCentsRndOf(amount, options = {}) {
  const {
    posNetTotRndOff = false,
    tenCents = false,
    roundOffAbsorb = false,
    roundDown = false,
  } = options;

  const dAmount = parseFloat((Number(amount) || 0).toFixed(2));
  // JAVITH 21-12-2026,SuMu: Kept rounding math unchanged; gated strictly on posNetTotRndOff
  // matching frmPos.vb subRoundOffNetTotal (L6571) so rounding never runs when POSNETTOTROUNDOFF is false
  // even if tenCents/roundDown/roundOffAbsorb is set.
  if (!posNetTotRndOff) {
    return dAmount;
  }

  const centsTotal = Math.round(dAmount * 100);
  const nLastDigit = tenCents ? centsTotal % 10 : centsTotal % 5;

  if (!roundOffAbsorb) {
    // JAVITH 21-12-2026,SuMu: Exact port of frmPos.vb fncGetFivCentsRndOf (L6980-L7017), not frmPos1.vb.
    // When roundOffAbsorb=false: tenCents (or companyShortCode='PTP') rounds down to 10c; else 5c nearest.
    if (tenCents || String(options.companyShortCode || '').trim().toUpperCase() === 'PTP') {
      if (nLastDigit >= 1 && nLastDigit <= 9) {
        return parseFloat((dAmount - nLastDigit / 100).toFixed(2));
      }
      if (nLastDigit <= -1 && nLastDigit >= -9) {
        return parseFloat((dAmount - nLastDigit / 100).toFixed(2));
      }
    } else {
      if (nLastDigit === 0 || nLastDigit === 5) return dAmount;
      if (nLastDigit === 1 || nLastDigit === 2) {
        return parseFloat((dAmount - nLastDigit / 100).toFixed(2));
      }
      if (nLastDigit === 3 || nLastDigit === 4) {
        return parseFloat((dAmount + (5 - nLastDigit) / 100).toFixed(2));
      }
      if (nLastDigit === -1 || nLastDigit === -2) {
        return parseFloat((dAmount - nLastDigit / 100).toFixed(2));
      }
      if (nLastDigit === -3 || nLastDigit === -4) {
        return parseFloat((dAmount - (5 + nLastDigit) / 100).toFixed(2));
      }
    }
  } else {
    if (!tenCents) {
      if (nLastDigit !== 0 && nLastDigit !== 5) {
        return parseFloat((dAmount - nLastDigit / 100).toFixed(2));
      }
    } else {
      if (nLastDigit !== 0) {
        return parseFloat((dAmount - nLastDigit / 100).toFixed(2));
      }
    }
  }

  return dAmount;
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
    roundDown: Boolean(billingConfig.roundDown),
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
