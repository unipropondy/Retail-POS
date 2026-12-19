// JAVITH 19-12-2026,SuMu: Keep the existing voucher procedures and pass amounts and points from the current voucher masters.
async function validateCheckoutVouchers(sql, transaction, rows, memberVoucher = false) {
  if (!Array.isArray(rows)) throw new Error('Voucher selections must be an array.');
  const values = [];
  const seen = new Set();
  for (const row of rows) {
    const denomination = Number(row?.denomination ?? row?.qty);
    const voucherCode = String(row?.voucherCode || '').trim();
    if (!voucherCode || voucherCode.length > 20 || !Number.isSafeInteger(denomination) || denomination <= 0 || seen.has(voucherCode.toUpperCase())) {
      throw new Error('Invalid or duplicate voucher selection.');
    }
    seen.add(voucherCode.toUpperCase());
    const request = new sql.Request(transaction);
    request.input('code', sql.VarChar(20), voucherCode);
    const result = await request.query(memberVoucher ? `
      SELECT VAmount, RPUsage, (SELECT COUNT(*) FROM tblMemberVoucherMaster WHERE VAmount = V.VAmount) AS ValueCount
      FROM tblMemberVoucherMaster V WHERE RTRIM(LTRIM(VoucherCode)) = @code;
    ` : `SELECT VAmount FROM tblMaVoucherDiscountMaster WHERE RTRIM(LTRIM(VoucherCode)) = @code;`);
    const master = result.recordset?.[0];
    const voucherAmount = Number(master?.VAmount);
    const pointsPerVoucher = Number(master?.RPUsage || 0);
    if (result.recordset?.length !== 1 || !Number.isFinite(voucherAmount) || voucherAmount <= 0 ||
        (memberVoucher && (Number(master.ValueCount) !== 1 || !Number.isFinite(pointsPerVoucher) || pointsPerVoucher <= 0))) {
      throw new Error(`Voucher ${voucherCode} is missing or has an ambiguous value.`);
    }
    const voucherTotal = Number((voucherAmount * denomination).toFixed(2));
    if (Number(row.voucherAmount ?? row.vAmount) !== voucherAmount ||
        (row.voucherTotal != null && Number(row.voucherTotal) !== voucherTotal)) {
      throw new Error(`Voucher ${voucherCode} no longer matches the configured amount. Reload the voucher list.`);
    }
    values.push({ voucherCode, denomination, voucherAmount, voucherTotal,
      usagePoints: Number((pointsPerVoucher * denomination).toFixed(2)) });
  }
  return values;
}

function validateVoucherSettlement(regular, member, payments, config, appliedDiscount, billDiscount) {
  const perKind = (rows) => rows.reduce((sum, row) => sum + Math.round(row.voucherTotal * 100), 0);
  const totals = [perKind(regular), perKind(member)];
  const paid = [0, 0];
  for (const payment of payments) {
    const paymentMode = String(payment.payMode).trim().toUpperCase();
    const mode = config.find((row) => String(row.PayMode).trim().toUpperCase() === paymentMode);
    if (mode?.isVoucher) paid[0] += Math.round(payment.amount * 100);
    else if (mode?.isMember) paid[1] += Math.round(payment.amount * 100);
  }
  if (paid.some((amount, index) => amount !== 0 && amount !== totals[index])) {
    throw new Error('Voucher payment does not match the selected vouchers.');
  }
  const discount = totals[0] + totals[1] - paid[0] - paid[1];
  if ((appliedDiscount != null && Math.round(Number(appliedDiscount) * 100) !== discount) ||
      discount > Math.round(billDiscount * 100)) {
    throw new Error('Voucher discount does not match the selected vouchers.');
  }
  // JAVITH 19-12-2026,SuMu: Keep voucher validation and expose the verified discount for the cashier limit.
  return discount / 100;
}

module.exports = { validateCheckoutVouchers, validateVoucherSettlement };
