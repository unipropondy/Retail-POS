require('dotenv').config({ path: require('path').resolve(__dirname, '.env') });
const { getPool, sql } = require('./config/db');

async function checkLiveInvoice() {
  const pool = await getPool();
  const inv = 'HQ0007532';

  const hdr = await pool.request().input('inv', sql.VarChar(20), inv).query(`
    SELECT 
      RTRIM(LTRIM(InvoiceNo)) AS InvoiceNo,
      CONVERT(VARCHAR(10), InvoiceDate, 120) AS InvoiceDate,
      RTRIM(LTRIM(TerminalCode)) AS TerminalCode,
      NetTotal,
      TenderAmount,
      Balance,
      RTRIM(LTRIM(SalesType)) AS SalesType,
      RTRIM(LTRIM(CustomerCode)) AS CustomerCode,
      RTRIM(LTRIM(CashierID)) AS CashierID,
      CONVERT(VARCHAR(19), CreateDate, 120) AS CreateDate
    FROM tblPOSSalesHeaderCur
    WHERE InvoiceNo = @inv
  `);
  console.log('--- HEADER IN tblPOSSalesHeaderCur ---');
  console.log(JSON.stringify(hdr.recordset, null, 2));

  const pmd = await pool.request().input('inv', sql.VarChar(20), inv).query(`
    SELECT 
      RTRIM(LTRIM(InvoiceNo)) AS InvoiceNo,
      CONVERT(VARCHAR(10), InvoiceDate, 120) AS InvoiceDate,
      RTRIM(LTRIM(PayMode)) AS PayMode,
      Amount,
      Commision,
      RTRIM(LTRIM(SlipNo)) AS SlipNo,
      RTRIM(LTRIM(CreateUser)) AS CreateUser,
      CONVERT(VARCHAR(19), CreateDate, 120) AS CreateDate
    FROM tblPOSPaymodeDetailCur
    WHERE InvoiceNo = @inv
  `);
  console.log('\n--- PAYMODE DETAIL IN tblPOSPaymodeDetailCur ---');
  console.log(JSON.stringify(pmd.recordset, null, 2));

  const det = await pool.request().input('inv', sql.VarChar(20), inv).query(`
    SELECT 
      RTRIM(LTRIM(InvoiceNo)) AS InvoiceNo,
      RTRIM(LTRIM(InventoryCode)) AS InventoryCode,
      RTRIM(LTRIM(Description)) AS Description,
      Qty,
      Price,
      Amount
    FROM tblPOSSalesDetailCur
    WHERE InvoiceNo = @inv
  `);
  console.log('\n--- LINE ITEMS IN tblPOSSalesDetailCur ---');
  console.log(JSON.stringify(det.recordset, null, 2));

  process.exit(0);
}

checkLiveInvoice();
