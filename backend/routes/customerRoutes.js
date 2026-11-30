// ==============================================================================
// Author: JAVITH, BAVANI 18-11-2026 / Updated 24-11-2026
// Project: Supermarket Retail POS
// Module: Customer & Credit Sales API (tblInvCustomer & tblMember)
// File: backend/routes/customerRoutes.js
// Description: Customer/Member lookup, credit validation, and accounts receivable parity
//              matching legacy VB.NET frmAddCustomerDetails.vb, frmMemberSearch.vb & clsSales.vb
// ==============================================================================

const express = require('express');
const router = express.Router();
const sql = require('mssql');
const { getPool } = require('../config/db');

// ------------------------------------------------------------------------------
// 1. GET /api/customers/search?query=
// Searches tblInvCustomer and tblMember by Code, Name, or Phone
// Matches frmAddCustomerDetails.vb subSearchClick & frmCustomer.vb / frmMemberSearch.vb
// ------------------------------------------------------------------------------
router.get('/search', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'Database unreachable' });

    const query = String(req.query.query || '').trim();
    const request = pool.request();

    let whereFilter = '';
    if (query) {
      request.input('term', sql.VarChar(50), `%${query}%`);
      whereFilter = `
        WHERE Code LIKE @term 
           OR Name LIKE @term 
           OR Phone LIKE @term
      `;
    }

    const sqlQuery = `
      WITH CombinedData AS (
        SELECT 
          RTRIM(LTRIM(CustomerCode)) AS CustomerCode,
          RTRIM(LTRIM(CustomerName)) AS CustomerName,
          RTRIM(LTRIM(ISNULL(Address1, ''))) AS Address1,
          RTRIM(LTRIM(ISNULL(Country, ''))) AS Country,
          RTRIM(LTRIM(ISNULL(Phone, ''))) AS Phone,
          CAST(ISNULL(CreditLimit, 0) AS DECIMAL(18, 2)) AS CreditLimit,
          'CUSTOMER' AS RecordType
        FROM tblInvCustomer WITH (NOLOCK)
        WHERE RTRIM(LTRIM(CustomerCode)) != 'CASH'

        UNION ALL

        SELECT 
          RTRIM(LTRIM(MemberCode)) AS CustomerCode,
          RTRIM(LTRIM(MemberName)) AS CustomerName,
          RTRIM(LTRIM(ISNULL(Address1, ''))) AS Address1,
          RTRIM(LTRIM(ISNULL(Country, ''))) AS Country,
          RTRIM(LTRIM(COALESCE(NULLIF(Mobile, ''), NULLIF(ResPhone, ''), NULLIF(OffPhone, ''), ''))) AS Phone,
          CAST(100000.00 AS DECIMAL(18, 2)) AS CreditLimit,
          'MEMBER' AS RecordType
        FROM tblMember WITH (NOLOCK)
        WHERE RTRIM(LTRIM(MemberCode)) != 'CASH'
          AND RTRIM(LTRIM(MemberCode)) NOT IN (SELECT RTRIM(LTRIM(CustomerCode)) FROM tblInvCustomer WITH (NOLOCK))
      )
      SELECT TOP 50
        CustomerCode,
        CustomerName,
        Address1,
        Country,
        Phone,
        CreditLimit,
        RecordType
      FROM (
        SELECT 
          CustomerCode,
          CustomerName,
          Address1,
          Country,
          Phone,
          CreditLimit,
          RecordType,
          CustomerCode AS Code,
          CustomerName AS Name
        FROM CombinedData
      ) AS T
      ${whereFilter}
      ORDER BY RecordType ASC, CustomerName ASC, CustomerCode ASC
    `;

    const result = await request.query(sqlQuery);
    return res.status(200).json({
      success: true,
      count: result.recordset.length,
      customers: result.recordset,
    });
  } catch (error) {
    console.error('❌ [CUSTOMER SEARCH ERROR]:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// ------------------------------------------------------------------------------
// 2. GET /api/customers/credit-check/:customerCode
// Checks customer / member credit limit against outstanding debt from tblAccountsReceivable
// Formula matches exact legacy frmAddCustomerDetails.vb lines 75-88:
//   Available Credit = CreditLimit - Outstanding
// ------------------------------------------------------------------------------
router.get('/credit-check/:customerCode', async (req, res) => {
  try {
    const pool = await getPool();
    if (!pool) return res.status(503).json({ success: false, message: 'Database unreachable' });

    const customerCode = String(req.params.customerCode || '').trim();
    if (!customerCode || customerCode.toUpperCase() === 'CASH') {
      return res.status(400).json({
        success: false,
        message: 'Invalid customer code for credit sales.',
      });
    }

    // 1. Fetch customer master or member master
    const custReq = pool.request();
    custReq.input('code', sql.VarChar(50), customerCode);
    let custRes = await custReq.query(`
      SELECT TOP 1
        RTRIM(LTRIM(CustomerCode)) AS CustomerCode,
        RTRIM(LTRIM(CustomerName)) AS CustomerName,
        RTRIM(LTRIM(ISNULL(Address1, ''))) AS Address1,
        RTRIM(LTRIM(ISNULL(Country, ''))) AS Country,
        RTRIM(LTRIM(ISNULL(Phone, ''))) AS Phone,
        CAST(ISNULL(CreditLimit, 0) AS DECIMAL(18, 2)) AS CreditLimit,
        'CUSTOMER' AS RecordType
      FROM tblInvCustomer WITH (NOLOCK)
      WHERE RTRIM(LTRIM(CustomerCode)) = @code
    `);

    let customer = null;
    if (custRes.recordset && custRes.recordset.length > 0) {
      customer = custRes.recordset[0];
    } else {
      // Check tblMember if not in tblInvCustomer
      const memReq = pool.request();
      memReq.input('code', sql.VarChar(50), customerCode);
      const memRes = await memReq.query(`
        SELECT TOP 1
          RTRIM(LTRIM(MemberCode)) AS CustomerCode,
          RTRIM(LTRIM(MemberName)) AS CustomerName,
          RTRIM(LTRIM(ISNULL(Address1, ''))) AS Address1,
          RTRIM(LTRIM(ISNULL(Country, ''))) AS Country,
          RTRIM(LTRIM(COALESCE(NULLIF(Mobile, ''), NULLIF(ResPhone, ''), NULLIF(OffPhone, ''), ''))) AS Phone,
          CAST(100000.00 AS DECIMAL(18, 2)) AS CreditLimit,
          'MEMBER' AS RecordType
        FROM tblMember WITH (NOLOCK)
        WHERE RTRIM(LTRIM(MemberCode)) = @code
      `);

      if (memRes.recordset && memRes.recordset.length > 0) {
        customer = memRes.recordset[0];
      }
    }

    if (!customer) {
      return res.status(404).json({
        success: false,
        message: `Customer or Member ${customerCode} not found in database.`,
      });
    }

    const creditLimit = Number(customer.CreditLimit) || 0;

    // 2. Fetch outstanding balance from tblAccountsReceivable
    const arReq = pool.request();
    arReq.input('code', sql.VarChar(50), customerCode);
    const arRes = await arReq.query(`
      SELECT 
        ISNULL(SUM(BalanceAmt), 0) AS Outstanding
      FROM tblAccountsReceivable WITH (NOLOCK)
      WHERE RTRIM(LTRIM(CustomerCode)) = @code
    `);

    const outstanding = Number(arRes.recordset[0]?.Outstanding || 0);
    const availableCredit = Math.max(0, parseFloat((creditLimit - outstanding).toFixed(2)));

    return res.status(200).json({
      success: true,
      customer: {
        ...customer,
        outstanding,
        availableCredit,
      },
    });
  } catch (error) {
    console.error('❌ [CUSTOMER CREDIT CHECK ERROR]:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;
