const { createHash } = require('node:crypto');

const prefix = '[POS checkout:';
const keyPattern = /^[A-Za-z0-9-]{16,60}$/;

// JAVITH 19-12-2026,SuMu: Keep the existing POS header and store a retry marker with it in the same transaction.
function checkoutAttempt(body) {
  if (!body.checkoutId) return null;
  if (typeof body.checkoutId !== 'string' || !keyPattern.test(body.checkoutId)) {
    throw new Error('Invalid checkout reference.');
  }
  const { checkoutId, refundApproval, ...sale } = body;
  const json = JSON.stringify(sale, (key, value) => {
    if (key === 'id' || key === 'stock') return undefined;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
    }
    return value;
  });
  const matchPrefix = `${prefix}${checkoutId}:`;
  const marker = `${matchPrefix}${createHash('sha256').update(json).digest('hex')}]`;
  return { checkoutId, matchPrefix, marker };
}

function formatCheckoutRemarks(remarks, attempt) {
  const text = String(remarks || '');
  return (attempt ? `${attempt.marker} ${text}` : text).slice(0, 200);
}

function stripCheckoutMarker(remarks) {
  return String(remarks || '').replace(/^\[POS checkout:[A-Za-z0-9-]{16,60}:[a-f0-9]{64}\]\s?/, '');
}

async function recoverCheckout(sql, poolOrTransaction, attempt, { terminal, cashier, location }, { lock = true, deposit = false } = {}) {
  const request = new sql.Request(poolOrTransaction);
  if (lock) request.input('resource', sql.NVarChar(255), `RetailPOS:${deposit ? 'deposit' : 'checkout'}:${location}:${terminal}:${attempt.checkoutId}`);
  request.input('terminal', sql.VarChar(20), terminal);
  request.input('cashier', sql.VarChar(20), cashier);
  request.input('location', sql.VarChar(20), location);
  request.input('markerPrefix', sql.NVarChar(100), attempt.matchPrefix);
  // The transaction-owned lock covers the lookup, invoice save and rollback on competing retries.
  const lockSql = lock ? `
    DECLARE @lockResult int;
    EXEC @lockResult = sys.sp_getapplock @Resource = @resource, @LockMode = 'Exclusive',
      @LockOwner = 'Transaction', @LockTimeout = 5000;
    IF @lockResult < 0 THROW 50001, 'Checkout is still in progress. Retry the same checkout.', 1;
  ` : '';
  const headerSql = deposit ? `
    SELECT DepositNo AS InvoiceNo, NetTotal, TenderAmount, Balance, Remarks, TerminalCode, CashierID, LocationCode FROM tblDepositHeaderCur
    UNION ALL
    SELECT DepositNo AS InvoiceNo, NetTotal, TenderAmount, Balance, Remarks, TerminalCode, CashierID, LocationCode FROM tblBillCancelDepositHeader
  ` : `
    SELECT InvoiceNo, NetTotal, TenderAmount, Balance, Remarks, TerminalCode, CashierID, LocationCode FROM tblPOSSalesHeaderCur
    UNION ALL
    SELECT InvoiceNo, NetTotal, TenderAmount, Balance, Remarks, TerminalCode, CashierID, LocationCode FROM tblPOSSalesHeader
  `;
  const result = await request.query(`${lockSql}
    SELECT TOP 1 InvoiceNo, NetTotal, TenderAmount, Balance, Remarks
    FROM (${headerSql}) AS invoices
    WHERE TerminalCode = @terminal AND CashierID = @cashier AND LocationCode = @location
      AND LEFT(Remarks, LEN(@markerPrefix)) = @markerPrefix;
  `);
  return result.recordset?.[0];
}

module.exports = { checkoutAttempt, formatCheckoutRemarks, stripCheckoutMarker, recoverCheckout };
