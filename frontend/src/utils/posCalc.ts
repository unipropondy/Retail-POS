// JAVITH 23-12-2026,SuMu: DB=NEW review against frmPos1.vb subCalcTotal, subRoundOffNetTotal, fncGetFivCentsRndOf. Keep app-specific integration separate.
// ==============================================================================
// Module: Frontend POS Billing Calculation Helpers (POS application)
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
  // JAVITH 22-12-2026,SuMu: Forward the NEW setting for net rounding.
  roundDown?: boolean;
  inventoryAutoManual?: boolean;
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
};

// JAVITH 22-12-2026,SuMu: Use the price resolved for this sale (including explicit barcode prices).
// Keep SellingPrice as a fallback only when the retail price is missing.
export function priceChangeBase(item: { RetailPrice?: number; SellingPrice?: number }, resolved?: number) {
  return Number(resolved ?? item.RetailPrice ?? item.SellingPrice ?? 0);
}

// JAVITH 22-12-2026,SuMu: Apply billing's percentage to the original price. Round the resulting
// charge once in cents so the existing backend can derive a balancing discount.
export function priceAfterPercent(base: number, percent: number) {
  const cents = base * (100 - percent);
  return Math.round(cents + Number.EPSILON * Math.abs(cents)) / 100;
}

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
    companyShortCode?: string;
  } = {},
): number {
  const {
    posNetTotRndOff = false,
    tenCents = false,
    roundOffAbsorb = false,
    roundDown = false,
  } = options;

  // JAVITH 23-12-2026,SuMu: Ported exact frmPos1.vb fncGetFivCentsRndOf logic (matches billingCalcService.js).
  const dAmount = parseFloat((Number(amount) || 0).toFixed(2));
  if (!posNetTotRndOff) return dAmount;

  const cents = Math.round(dAmount * 100);
  const nLastDigit = cents % (tenCents ? 10 : 5);
  if (!roundOffAbsorb) {
    if (!roundDown) {
      if (tenCents) {
        if (nLastDigit >= 1 && nLastDigit <= 5) return parseFloat((dAmount - nLastDigit / 100).toFixed(2));
        if (nLastDigit >= 6 && nLastDigit <= 9) return parseFloat((dAmount + (10 - nLastDigit) / 100).toFixed(2));
        if (nLastDigit <= -1 && nLastDigit >= -5) return parseFloat((dAmount - nLastDigit / 100).toFixed(2));
        if (nLastDigit <= -6 && nLastDigit >= -9) return parseFloat((dAmount + (10 - nLastDigit) / 100).toFixed(2));
        return dAmount;
      }
      if (nLastDigit === 1 || nLastDigit === 2) return parseFloat((dAmount - nLastDigit / 100).toFixed(2));
      if (nLastDigit === 3 || nLastDigit === 4) return parseFloat((dAmount + (5 - nLastDigit) / 100).toFixed(2));
      if (nLastDigit === -1 || nLastDigit === -2) return parseFloat((dAmount - nLastDigit / 100).toFixed(2));
      if (nLastDigit === -3 || nLastDigit === -4) return parseFloat((dAmount - (5 + nLastDigit) / 100).toFixed(2));
      return dAmount;
    }
    return tenCents
      ? parseFloat((Math.floor(dAmount * 10) / 10).toFixed(2))
      : parseFloat((Math.floor(dAmount * 20) / 20).toFixed(2));
  }
  if (!tenCents) {
    return nLastDigit !== 0 && nLastDigit !== 5 ? parseFloat((dAmount - nLastDigit / 100).toFixed(2)) : dAmount;
  }
  if (nLastDigit === -6) return dAmount;
  return nLastDigit !== 0 ? parseFloat((dAmount - nLastDigit / 100).toFixed(2)) : dAmount;
}

// JAVITH 21-12-2026,SuMu: Reuse the existing GST and rounding rules for the cashier preview only.
// Keep confirmed amounts intact. The server decides stock, new promotions, deposits and final tender.
export function previewPosSummary(
  rows: Array<Parameters<typeof computePosSummary>[0][number] & { pending?: boolean }>,
  billDiscount: number,
  config: BillingConfig,
) {
  return computePosSummary(rows.map(row => {
    // JAVITH 21-12-2026,SuMu: Use checkout's four-decimal inclusive GST before summing, without changing the amount due.
    if (!row.pending && (config.gstType !== 'I' || row.gstPrec == null)) return row;
    const rate = row.nonTaxItem ? 0 : Number(row.gstPrec ?? config.taxPerc) || 0;
    const divisor = config.gstType === 'I' ? 100 + rate : 100;
    const gst = config.gstType === 'Z' || rate <= 0 ? 0 : Number((row.amount * rate / divisor).toFixed(4));
    return { ...row, gstPrec: rate, gst };
  }), billDiscount, config);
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
    // JAVITH 23-12-2026,SuMu: Keep the NEW master gate and forward RoundDown as in frmPos1.vb subRoundOffNetTotal.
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

// JAVITH 23-12-2026,SuMu: frmPos1.vb subGetinventory. Only ordinary items with a delivery rate switch price.
export function touchRate(item: { SellingPrice?: number; RetailPrice?: number; CartonBarcode?: string; Chilled?: unknown; ChilledPrice?: number }, delivery: boolean) {
  const rate = Number(item.SellingPrice);
  if (delivery && !item.CartonBarcode && !(item.Chilled && Number(item.ChilledPrice) > 0) && Number.isFinite(rate) && rate > 0) return rate;
  return Number(item.RetailPrice ?? item.SellingPrice ?? 0);
}

// JAVITH 23-12-2026,SuMu: frmPos1.vb subClearDetail (3994–4027) retains Refund but consumes Exchange.
export function nextEntryQty(refund: boolean) {
  return refund ? "-1" : "1";
}

// JAVITH 23-12-2026,SuMu: frmPos1.vb subCommit and btn_cash_Click. Keep F4 deposit recall separate.
export function tenderBlock(total: number, refund: boolean, pendingSku: string, direct: boolean) {
  if (pendingSku.trim()) return "Finish entering the current item before checkout.";
  if (total < 0 && !refund) return "Cannot commit a negative sale. Select Refund to authorize a payout.";
  if (direct && total === 0 && !refund) return "Unable to tender with zero amount.";
  return "";
}
