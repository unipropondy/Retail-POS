const { sql } = require('../config/db');
const { getCashierSession } = require('./cashRefundAccess');

// JAVITH 19-12-2026,SuMu: Keep company defaults for unmapped cashiers and use the signed operator's NEW group as in frmSignOn.vb -> clsCompany.fncGetDiscountDetail.
async function loadCashierLimits(pool, req, terminalCode) {
  const session = getCashierSession(req);
  if (!session || (terminalCode && String(session.terminalCode).trim() !== terminalCode)) {
    return null;
  }

  const result = await pool.request()
    .input('cashierCode', sql.VarChar(50), String(session.userCode).trim())
    .query(`
      SELECT TOP 1 RTRIM(LTRIM(U.CashierGroupCode)) AS CashierGroupCode,
        COALESCE(G.MaxDiscountAllowed, C.MaxDiscountAllowed, 100) AS MaxDiscountAllowed,
        COALESCE(G.MaxPriceChangeAllowed, C.MaxPriceChangeAllowed, 100) AS MaxPriceChangeAllowed
      FROM dbo.tblMaUserMaster U
      LEFT JOIN dbo.tblInvCashierGroup G
        ON UPPER(RTRIM(LTRIM(G.CashierGroupCode))) = UPPER(RTRIM(LTRIM(U.CashierGroupCode)))
      LEFT JOIN dbo.tblMaCompany C ON C.CompanyCode = '1'
      WHERE UPPER(RTRIM(LTRIM(U.UserCode))) = UPPER(@cashierCode)
    `);
  const row = result.recordset?.[0];
  if (!row) return null;
  return {
    cashierGroupCode: row.CashierGroupCode || '',
    maxDiscountAllowed: Number(row.MaxDiscountAllowed),
    maxPriceChangeAllowed: Number(row.MaxPriceChangeAllowed),
  };
}

function minimumPrice(basePrice, limit) {
  return Math.round(basePrice * (100 - limit)) / 100;
}

// JAVITH 19-12-2026,SuMu: Keep bill discounts rounded to cents as in frmDiscount.vb.
async function validateBillDiscount(pool, req, terminalCode, subtotal, discount) {
  if (!Number.isFinite(discount) || !Number.isFinite(subtotal)) {
    throw Object.assign(new Error('A valid bill discount and subtotal are required.'), { statusCode: 400 });
  }
  if (discount <= 0) return;
  const limits = await loadCashierLimits(pool, req, terminalCode);
  if (!limits) throw Object.assign(new Error('Sign in at this terminal to apply a discount.'), { statusCode: 400 });
  const maximum = Math.round(Math.max(0, subtotal) * limits.maxDiscountAllowed) / 100;
  if (Math.round(discount * 100) > Math.round(maximum * 100)) {
    throw Object.assign(new Error(`Cashier discount limit exceeded. Maximum bill discount: $${maximum.toFixed(2)}.`), {
      statusCode: 400, code: 'CASHIER_DISCOUNT_LIMIT',
    });
  }
}

module.exports = { loadCashierLimits, minimumPrice, validateBillDiscount };
