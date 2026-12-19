function toCents(amount, allowNegative = false) {
  if (typeof amount !== 'number' && (typeof amount !== 'string' || !amount.trim())) {
    throw new Error('Checkout amounts must be valid non-negative numbers.');
  }
  const value = Number(amount);
  const cents = Math.round(value * 100);
  if ((!allowNegative && value < 0) || !Number.isSafeInteger(cents)) {
    throw new Error('Invalid checkout amount.');
  }
  return cents;
}

// JAVITH 19-12-2026,SuMu: Keep recorded digital tenders and require a reference from the external payment terminal.
function verifyExternalPaymentReferences(payments) {
  const externalMode = /NETS|PAY\s*NOW|PAYWAY|CASH\s*CARD|FLASH\s*PAY|AMEX|MASTER|VISA|DINERS|EZ\s*LINK|MSWIPE|YEAH\s*PAY|\b(?:CARD|CDC|QR|UPI)\b/i;
  for (const payment of payments) {
    if (Number(payment.amount) > 0 && externalMode.test(payment.payMode) && !String(payment.slipNo || '').trim()) {
      throw new Error(`Confirm ${payment.payMode} on the payment terminal and enter its approval reference.`);
    }
  }
}

// JAVITH 19-12-2026,SuMu: Keep the legacy single-mode request and deposit credit. Reconcile gross tender and cash change before invoice numbering.
function reconcileCheckoutTender({ payments, payMode, tenderAmount, balance, netTotal, depositPaid }) {
  const amountDue = Math.max(0, toCents(netTotal) - toCents(depositPaid ?? 0));
  const suppliedTender = tenderAmount == null ? null : toCents(tenderAmount);
  if (payments != null && !Array.isArray(payments)) {
    throw new Error('Payments must be an array.');
  }

  const lines = payments ?? [{ payMode, amount: (suppliedTender ?? amountDue) / 100, slipNo: '' }];
  const payList = [];
  let tenderCents = 0;
  let nonCashCents = 0;
  for (const line of lines) {
    const mode = typeof line?.payMode === 'string' ? line.payMode.trim().toUpperCase() : '';
    if (!mode) throw new Error('Each payment must have a payment mode.');
    const cents = toCents(line.amount);
    if (cents === 0) continue;
    payList.push({ ...line, payMode: mode, amount: cents / 100 });
    tenderCents += cents;
    if (mode !== 'CASH') nonCashCents += cents;
  }

  if (!Number.isSafeInteger(tenderCents) || (suppliedTender !== null && suppliedTender !== tenderCents)) {
    throw new Error('Tendered amount must equal the sum of the payment lines.');
  }
  verifyExternalPaymentReferences(payList);
  if (tenderCents < amountDue) {
    throw new Error(`Payment incomplete. $${((amountDue - tenderCents) / 100).toFixed(2)} is still due.`);
  }
  if (nonCashCents > amountDue) {
    throw new Error('Non-cash payments cannot exceed the amount due.');
  }
  const changeCents = tenderCents - amountDue;
  if (balance != null && toCents(balance) !== changeCents) {
    throw new Error('Change due does not match the payment breakdown.');
  }

  return { payList, finalTender: tenderCents / 100, finalBalance: changeCents / 100 };
}

// JAVITH 19-12-2026,SuMu: Keep regular tender validation and send a separate signed cash payout to sp_POS_PayModeDetail for a refund.
function reconcileCashRefundTender({ payments, tenderAmount, balance, netTotal, computedNetTotal }) {
  const netCents = toCents(netTotal, true);
  if (netCents >= 0 || netCents !== toCents(computedNetTotal, true)) {
    throw new Error('The refund must match the negative bill total.');
  }
  if (!Array.isArray(payments) || payments.length !== 1 ||
      payments[0]?.payMode?.trim().toUpperCase() !== 'CASH' ||
      toCents(payments[0].amount, true) !== netCents ||
      toCents(tenderAmount, true) !== netCents || toCents(balance) !== 0) {
    throw new Error('The cash payout must equal the refund total, with no change due.');
  }
  const payout = netCents / 100;
  return { payList: [{ payMode: 'CASH', amount: payout, slipNo: '' }], finalTender: payout, finalBalance: 0 };
}

module.exports = { reconcileCheckoutTender, reconcileCashRefundTender, verifyExternalPaymentReferences };
