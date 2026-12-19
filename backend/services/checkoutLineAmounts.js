const { calculateLineGst } = require('./billingCalcService');

function allocate(total, weights) {
  const weightTotal = weights.reduce((sum, weight) => sum + weight, 0);
  let runningWeight = 0;
  let allocated = 0;
  return weights.map((weight) => {
    if (!weightTotal) return 0;
    runningWeight += weight;
    const runningAllocation = Math.round(total * runningWeight / weightTotal);
    const portion = runningAllocation - allocated;
    allocated = runningAllocation;
    return portion;
  });
}

// JAVITH 19-12-2026,SuMu: Keep item discounts and inventory tax rates. Allocate the bill discount and receipt tax to the saved detail rows.
function allocateCheckoutLineAmounts(lines, { billDiscount, tax, gstType }) {
  const amounts = lines.map(({ subTotal }) => Math.round(subTotal * 100));
  const discountCents = Math.round(billDiscount * 100);
  const discounts = allocate(discountCents, amounts);
  if (discounts.reduce((sum, value) => sum + value, 0) !== discountCents) {
    throw new Error('Bill discount cannot be allocated to a zero-value basket.');
  }
  const detailTaxes = lines.map((line, i) => Math.round(calculateLineGst({
    netAmount: (amounts[i] - discounts[i]) / 100, gstPrec: line.gstPrec, gstType, nonTaxItem: line.nonTaxItem,
  }) * 10000));
  const expectedTax = Math.round(tax * 10000);
  const difference = expectedTax - detailTaxes.reduce((sum, value) => sum + value, 0);
  const weights = lines.map((line, i) => gstType !== 'Z' && !line.nonTaxItem && line.gstPrec > 0
    ? Math.abs(amounts[i] - discounts[i]) || Math.abs(amounts[i]) : 0);
  const taxAdjustments = allocate(difference, weights);
  if (taxAdjustments.reduce((sum, value) => sum + value, 0) !== difference) {
    throw new Error('Invoice GST cannot be allocated without a taxable item.');
  }

  return lines.map((line, i) => {
    const netAmount = (amounts[i] - discounts[i]) / 100;
    const gst = (detailTaxes[i] + taxAdjustments[i]) / 10000;
    return { ...line, netDiscount: discounts[i] / 100, netAmount, gst,
      actualSales: gstType === 'I' ? Number((netAmount - gst).toFixed(2)) : netAmount };
  });
}

module.exports = { allocateCheckoutLineAmounts };
