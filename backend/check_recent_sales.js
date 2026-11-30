require('dotenv').config({ path: require('path').resolve(__dirname, '.env') });
const { getPool, sql } = require('./config/db');

async function checkLatest() {
  const pool = await getPool();
  const r = await pool.request().query('SELECT TOP 10 InvoiceNo, CONVERT(VARCHAR(19), CreateDate, 120) AS CreateDate, NetTotal, TenderAmount, Balance, CashierID, SalesType FROM tblPOSSalesHeaderCur ORDER BY CreateDate DESC');
  console.log('Top 10 sales headers in tblPOSSalesHeaderCur:');
  console.log(JSON.stringify(r.recordset, null, 2));

  const pmd = await pool.request().query('SELECT TOP 10 InvoiceNo, PayMode, Amount, SlipNo, CONVERT(VARCHAR(19), CreateDate, 120) AS CreateDate FROM tblPOSPaymodeDetailCur ORDER BY CreateDate DESC');
  console.log('\nTop 10 paymode details in tblPOSPaymodeDetailCur:');
  console.log(JSON.stringify(pmd.recordset, null, 2));
  process.exit(0);
}

checkLatest();
