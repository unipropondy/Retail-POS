// ==============================================================================
// Module: Frontend POS Billing Calculation Helpers (Exact VB.NET frmPos1 Parity)
// File: frontend/src/utils/posCalc.ts
// ==============================================================================

export interface BillingConfig {
  gstType: 'I' | 'E' | 'Z';
  salesTaxType?: string;
  taxPerc: number;
  companyShortCode?: string;
  maxDiscountAllowed?: number;
  maxPriceChangeAllowed?: number;
  locationCode?: string;
  allowShortDesc?: boolean;
  allowItemWiseTax?: boolean;
  allowNegativeStock?: boolean;
  negativeStockValidationInAdd?: boolean;
  allowMemberPrice?: boolean;
  allowMemberDiscount?: boolean;
  posPriceChangeMode?: number;
  salesDecimalRoundOff?: number;
  posNetTotRndOff: boolean;
  tenCents: boolean;
  roundOffAbsorb: boolean;
  roundDown: boolean;
}

export const DEFAULT_BILLING_CONFIG: BillingConfig = {
  gstType: 'Z',
  taxPerc: 0,
  allowShortDesc: false,
  allowItemWiseTax: true,
  allowNegativeStock: true,
  negativeStockValidationInAdd: true,
  posPriceChangeMode: 0,
  salesDecimalRoundOff: 2,
  posNetTotRndOff: false,
  tenCents: false,
  roundOffAbsorb: false,
  roundDown: false,
};

export function normalizeQtyByUom(
  rawQty: number | string,
  uom = 'PCS',
): { allowFraction: boolean; qty: number; decimalRejected: boolean } {
  const cleanUom = String(uom || 'PCS').trim().toUpperCase();
  const allowFraction = cleanUom === 'KG' || cleanUom === 'MTR';
  const normalizedStr = typeof rawQty === 'string' ? rawQty.replace(/,/g, '.').trim() : rawQty;
  const parsed = Number(normalizedStr);
  if (isNaN(parsed) || parsed === 0) {
    return { allowFraction, qty: 1, decimalRejected: false };
  }
  if (allowFraction) {
    return {
      allowFraction: true,
      qty: parsed,
      decimalRejected: false,
    };
  }
  const truncated = Math.trunc(parsed);
  if (truncated === 0) {
    return { allowFraction: false, qty: 0, decimalRejected: true };
  }
  return { allowFraction: false, qty: truncated, decimalRejected: false };
}

export function formatQtyDisplay(qty: number, uom = 'PCS'): string {
  const cleanUom = String(uom || 'PCS').trim().toUpperCase();
  const num = Number(qty) || 0;
  if (cleanUom === 'KG' || cleanUom === 'MTR') {
    return parseFloat(num.toFixed(10)).toString();
  }
  return String(Math.trunc(num));
}

export function fncGetFivCentsRndOf(
  amount: number,
  options: {
    posNetTotRndOff?: boolean;
    tenCents?: boolean;
    roundOffAbsorb?: boolean;
    roundDown?: boolean;
  } = {},
): number {
  const {
    posNetTotRndOff = false,
    tenCents = false,
    roundOffAbsorb = false,
    roundDown = false,
  } = options;

  const dAmount = parseFloat((Number(amount) || 0).toFixed(2));
  // JAVITH 19-12-2026,SuMu: Also enter rounding when ROUNDDOWN or ROUNDOFFABSORB is enabled (not only POSNETTOTRNDOFF / TENCENTROUNDOFF).
  if (!posNetTotRndOff && !tenCents && !roundDown && !roundOffAbsorb) return dAmount;

  const centsTotal = Math.round(dAmount * 100);
  const nLastDigit = tenCents ? centsTotal % 10 : centsTotal % 5;

  if (!roundOffAbsorb) {
    if (!roundDown) {
      if (tenCents) {
        if (nLastDigit === 0) return dAmount;
        if (nLastDigit >= 1 && nLastDigit <= 5) {
          return parseFloat((dAmount - nLastDigit / 100).toFixed(2));
        }
        if (nLastDigit >= 6 && nLastDigit <= 9) {
          return parseFloat((dAmount + (10 - nLastDigit) / 100).toFixed(2));
        }
        if (nLastDigit <= -1 && nLastDigit >= -5) {
          return parseFloat((dAmount - nLastDigit / 100).toFixed(2));
        }
        if (nLastDigit <= -6 && nLastDigit >= -9) {
          return parseFloat((dAmount + (10 - nLastDigit) / 100).toFixed(2));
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
      if (tenCents) {
        return parseFloat((Math.floor(dAmount * 10) / 10).toFixed(2));
      }
      return parseFloat((Math.floor(dAmount * 20) / 20).toFixed(2));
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

export function computePosSummary(
  items: Array<{
    qty: number;
    price: number;
    disc: number;
    amount: number;
    gst?: number;
    gstPrec?: number;
    nonTaxItem?: boolean;
    itemType?: string;
  }>,
  billDiscount = 0,
  billingConfig: BillingConfig = DEFAULT_BILLING_CONFIG,
) {
  const gstType = String(billingConfig.gstType || 'Z').trim().toUpperCase();
  const gstPerc = Number(billingConfig.taxPerc) || 0;

  let totalValue = 0;
  let totalQty = 0;
  let lineNetSum = 0;
  let detailDiscount = 0;
  let taxableLineNetSum = 0;
  let itemGstSum = 0;

  for (const row of items) {
    const qty = Number(row.qty) || 0;
    const price = Number(row.price) || 0;
    const disc = Number(row.disc) || 0;
    const amt = Number(row.amount) || 0;
    const nonTax = Boolean(row.nonTaxItem);
    const rowGstPrec = nonTax ? 0 : Number(row.gstPrec ?? 0);

    // JAVITH 19-12-2026,SuMu: Keep the server's exact carton amount in the bill summary.
    totalValue += row.itemType === 'CARTON' ? amt + disc : qty * price;
    totalQty += qty;
    lineNetSum += amt;
    detailDiscount += disc;

    if (!nonTax && rowGstPrec > 0) {
      taxableLineNetSum += amt;
    }
    itemGstSum += Number(row.gst ?? 0);
  }

  const safeBillDisc = Number(billDiscount) || 0;
  const subTotalAfterBillDisc = parseFloat((lineNetSum - safeBillDisc).toFixed(2));

  let nGST = 0;
  let rawNetTotal = subTotalAfterBillDisc;

  // JAVITH 19-12-2026,SuMu: Keep the sale formulas and include signed GST on returns and exchanges.
  if (gstType === 'I') {
    if (safeBillDisc === 0 && itemGstSum !== 0) {
      nGST = itemGstSum;
    } else if (taxableLineNetSum !== 0 && lineNetSum !== 0) {
      const ratio = subTotalAfterBillDisc / lineNetSum;
      const weightedTaxable = taxableLineNetSum * ratio;
      nGST = gstPerc > 0 ? (weightedTaxable * gstPerc) / (100 + gstPerc) : itemGstSum * ratio;
    }
    rawNetTotal = subTotalAfterBillDisc;
  } else if (gstType === 'E') {
    if (safeBillDisc === 0 && itemGstSum !== 0) {
      nGST = itemGstSum;
    } else if (taxableLineNetSum !== 0 && lineNetSum !== 0) {
      const ratio = subTotalAfterBillDisc / lineNetSum;
      const weightedTaxable = taxableLineNetSum * ratio;
      nGST = gstPerc > 0 ? (weightedTaxable * gstPerc) / 100 : itemGstSum * ratio;
    }
    rawNetTotal = parseFloat((subTotalAfterBillDisc + nGST).toFixed(2));
  } else {
    nGST = 0;
    rawNetTotal = subTotalAfterBillDisc;
  }

  const rndNetTotal = fncGetFivCentsRndOf(rawNetTotal, {
    posNetTotRndOff: Boolean(billingConfig.posNetTotRndOff),
    tenCents: Boolean(billingConfig.tenCents),
    roundOffAbsorb: Boolean(billingConfig.roundOffAbsorb),
    roundDown: Boolean(billingConfig.roundDown),
  });

  const dRoundOff = parseFloat((rndNetTotal - rawNetTotal).toFixed(2));
  let dRoundOffGST = 0;
  if (gstType === 'I' && gstPerc > 0) {
    dRoundOffGST = (dRoundOff * gstPerc) / (100 + gstPerc);
  }

  const finalTax = parseFloat((nGST + dRoundOffGST).toFixed(4));
  const totalDiscount = parseFloat((detailDiscount + safeBillDisc).toFixed(2));

  return {
    totalQty: parseFloat(totalQty.toFixed(10)),
    totalValue: parseFloat(totalValue.toFixed(2)),
    grossLineTotal: parseFloat(lineNetSum.toFixed(2)),
    subTotal: subTotalAfterBillDisc,
    detailDiscount: parseFloat(detailDiscount.toFixed(2)),
    billDiscount: parseFloat(safeBillDisc.toFixed(2)),
    totalDiscount,
    taxAmount: finalTax,
    roundOff: dRoundOff,
    grandTotal: parseFloat(rndNetTotal.toFixed(2)),
  };
}
