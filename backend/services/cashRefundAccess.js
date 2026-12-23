const jwt = require('jsonwebtoken');
const { sql } = require('../config/db');

// JAVITH 19-12-2026,SuMu: Reuse the signed cashier login and cashier permission for DB=NEW cash refunds.
function getCashierSession(req) {
  const secret = req.app?.locals.posSessionSecret;
  const authorization = req.get?.('Authorization') || '';
  const token = /^Bearer\s+(\S+)$/i.exec(authorization)?.[1];
  if (!secret || !token) return null;
  try {
    const session = jwt.verify(token, secret, { algorithms: ['HS256'] });
    return session.isCashier === true && session.userCode && session.terminalCode ? session : null;
  } catch {
    return null;
  }
}

function hasManagerApproval(req, cashier, approval) {
  if (!approval) return false;
  try {
    const grant = jwt.verify(approval, req.app.locals.posSessionSecret, { algorithms: ['HS256'] });
    return grant.purpose === 'cash-refund' && grant.userCode === cashier.userCode &&
      grant.terminalCode === cashier.terminalCode;
  } catch {
    return false;
  }
}

// JAVITH 23-12-2026,SuMu: frmPos1.vb btn_Refund_Click uses END. Keep the signed session and manager grant checks.
async function canCashierRefund(pool, cashier) {
  const request = pool.request();
  request.input('userCode', sql.VarChar(50), cashier.userCode.trim());
  const result = await request.query(`
    SELECT TOP 1 U.IsAdmin, U.UserGroupCode, P.Status AS RefundAllowed
    FROM tblMaUserMaster U
    LEFT JOIN tblPOSPermission P
      ON UPPER(RTRIM(LTRIM(P.CashierGroupCode))) = UPPER(COALESCE(NULLIF(RTRIM(LTRIM(U.CashierGroupCode)), ''), RTRIM(LTRIM(U.UserGroupCode))))
      AND UPPER(RTRIM(LTRIM(P.FunctionCode))) = 'END'
    WHERE UPPER(RTRIM(LTRIM(U.UserCode))) = UPPER(@userCode)
  `);
  const row = result.recordset?.[0];
  return Boolean(row && (row.IsAdmin || row.RefundAllowed || String(row.UserGroupCode || '').toUpperCase().includes('ADMIN')));
}

module.exports = { getCashierSession, hasManagerApproval, canCashierRefund };
