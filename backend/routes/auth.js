// JAVITH 23-12-2026,SuMu: DB=NEW review against frmPos1.vb SubGetTerminal. Keep app-specific integration separate.
// ==============================================================================
// Author: JAVITH, BAVANI 28-10-2026
// Project: Supermarket Retail POS
// File: routes/auth.js
// Description: Cashier and Admin authentication with tblmaTerminal validation.
//              Verifies that the PC hostname is registered in tblmaTerminal before
//              allowing login to protect unauthorized terminal access.
// ==============================================================================

// Express router module to define API endpoints
const express = require("express");
const router = express.Router();

// Node.js OS module to get the local PC's Windows ComputerName / Hostname
const os = require("os");

// JSON Web Token module for creating secure session tokens
const jwt = require("jsonwebtoken");

// Database pool and connection helper functions
const { sql, getPool } = require("../config/db");

// ParamMaster & Cash Customer loading service (matching VB.NET frmSignOn / clsCompany flow)
const { loadParamMaster, fncGetCashMemberCode, loadCompanyBillingConfig } = require("../services/paramService");

// Config service & Raw thermal printer utils for Login Slip (LoginPrint)
const configService = require("../config/configService");
const { sendRawToPrinter, getActiveReceiptPrinter } = require("../utils/rawPrinter");
const { ReceiptBuilder } = require("../utils/receiptBuilder");
const { terminalFlag } = require("../services/terminalFlags");

module.exports = function (jwtSecret) {
  // ----------------------------------------------------------------------------
  // Helper Function: Find and validate terminal in tblmaTerminal
  // ----------------------------------------------------------------------------
  async function getTerminalConfig(pool, overrideComputerName) {
    // Get the current PC's Windows ComputerName (e.g. "DESKTOP-20UPC86")
    const computerName = (overrideComputerName || os.hostname())
      .trim()
      .toUpperCase();

    // Query tblmaTerminal for this specific ComputerName
    const result = await pool
      .request()
      .input("computerName", sql.VarChar, computerName).query(`
        SELECT TOP 1
          RTRIM(LTRIM(TerminalCode)) AS TerminalCode,
          RTRIM(LTRIM(TerminalName)) AS TerminalName,
          RTRIM(LTRIM(LocationCode)) AS LocationCode,
          RTRIM(LTRIM(ComputerName)) AS ComputerName,
          TillAmount,
          CustDisplayRequired,
          -- JAVITH 21-12-2026,SuMu: Kept existing terminal columns; added CusDisplayPortNo and CustomerDisplayType
          -- matching frmPos1.vb SubGetTerminal for serial pole customer display setup.
          RTRIM(LTRIM(ISNULL(CusDisplayPortNo, ''))) AS CusDisplayPortNo,
          RTRIM(LTRIM(ISNULL(CustomerDisplayType, ''))) AS CustomerDisplayType,
          BarCodeRequired,
          PrinterRequired,
          RTRIM(LTRIM(PrinterType)) AS PrinterType,
          RTRIM(LTRIM(PrinterName)) AS PrinterName,
          RTRIM(LTRIM(ISNULL(CashDrawerInterface, ''))) AS CashDrawerInterface,
          RTRIM(LTRIM(ISNULL(DrawerPortNo, ''))) AS DrawerPortNo,
          ISNULL(ShowCompTotal, 0) AS ShowCompTotal,
          ISNULL(SettlementPrint, 0) AS SettlementPrint,
          -- JAVITH 21-12-2026,SuMu: Keep terminal sign-on and expose NEW settings from frmSignOn and frmPos1.vb SubGetTerminal.
          NetsAuto, TranDetailPrint, XSalesPrint, DEPTLISTPRINT, DEPTDETLLIST,
          VoiceEnabled, CameraAttached, CameraPortNo,
          ISNULL(PrintShortExcess, 0) AS PrintShortExcess,
          unid
        FROM tblmaTerminal
        WHERE UPPER(RTRIM(LTRIM(ComputerName))) = @computerName
      `);

    if (result.recordset && result.recordset.length > 0) {
      return { found: true, computerName, terminal: result.recordset[0] };
    }

    return { found: false, computerName, terminal: null };
  }

  // ----------------------------------------------------------------------------
  // Helper Function: Validate Company Authorization & License (dbo.tblMaCompany)
  // 1. If count is 0, software is not authorized for use at this location.
  // 2. If ValidateDate is expired, license has ended.
  // 3. If ValidateDate is expiring within 30 days, generates advance warning.
  // ----------------------------------------------------------------------------
  function parseValidateDate(dateStr) {
    if (!dateStr || !dateStr.trim()) return null;
    const s = dateStr.trim();
    const parts = s.split(/[\/\-\.]/);
    if (parts.length === 3) {
      if (parts[0].length === 4) {
        return new Date(
          parseInt(parts[0], 10),
          parseInt(parts[1], 10) - 1,
          parseInt(parts[2], 10),
          23,
          59,
          59,
        );
      } else if (parts[2].length === 4) {
        return new Date(
          parseInt(parts[2], 10),
          parseInt(parts[1], 10) - 1,
          parseInt(parts[0], 10),
          23,
          59,
          59,
        );
      }
    }
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  }

  async function validateCompanyLicense(pool) {
    try {
      // JAVITH 08-12-2026,SuMu: Use tblMaCompany.CompanyName (Name column does not exist in tblMaCompany).
      const result = await pool.request().query(`
        SELECT 
          COUNT(*) AS total,
          MAX(RTRIM(LTRIM(ValidateDate))) AS ValidateDate,
          MAX(RTRIM(LTRIM(CompanyName))) AS CompanyName
        FROM dbo.tblMaCompany
        WHERE CompanyCode = '1'
      `);

      const total =
        result.recordset && result.recordset.length > 0
          ? result.recordset[0].total
          : 0;

      // Rule 1: If count = 0, no authorization at this location
      if (total === 0) {
        return {
          authorized: false,
          licenseExpired: true,
          daysRemaining: 0,
          message:
            "Sorry. You are not having proper authorization to use this software at this location.Please contact us at https://uniprosg.com",
        };
      }

      const rawValidateDate = result.recordset[0].ValidateDate || "";
      // JAVITH 19-12-2026,SuMu: Keep license handling and return the company name from the NEW sign-on row (frmSignOn.vb).
      const companyName = result.recordset[0].CompanyName || "";
      if (!rawValidateDate.trim()) {
        // No expiration date set = active license
        return {
          authorized: true,
          companyName,
          licenseExpired: false,
          daysRemaining: null,
          rawDate: "",
          warning: null,
        };
      }

      const expiryDate = parseValidateDate(rawValidateDate);
      if (!expiryDate) {
        return {
          authorized: true,
          companyName,
          licenseExpired: false,
          daysRemaining: null,
          rawDate: rawValidateDate,
          warning: null,
        };
      }

      const now = new Date();
      const diffMs = expiryDate.getTime() - now.getTime();
      const daysRemaining = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

      // Rule 2: If date ended, shouldn't allow login or item additions
      if (daysRemaining <= 0) {
        return {
          authorized: false,
          licenseExpired: true,
          daysRemaining: 0,
          rawDate: rawValidateDate,
          message: "License expired. Please contact https://uniprosg.com",
        };
      }

      // Rule 3: License about to expire within 1 month (30 days)
      let warning = null;
      if (daysRemaining <= 30) {
        warning = `License is about to end in ${daysRemaining} days. Please contact UNIPRO SG (https://uniprosg.com)`;
      }

      return {
        authorized: true,
        companyName,
        licenseExpired: false,
        daysRemaining,
        rawDate: rawValidateDate,
        warning,
      };
    } catch (err) {
      console.error("❌ [LICENSE CHECK ERROR]:", err.message);
      return {
        authorized: false,
        licenseExpired: true,
        message: "Error verifying license: " + err.message,
      };
    }
  }

  // ----------------------------------------------------------------------------
  // GET /api/auth/license-status
  // Live license status check for billing screen and active sessions
  // ----------------------------------------------------------------------------
  router.get("/license-status", async (req, res) => {
    try {
      const pool = await getPool();
      if (!pool) {
        return res.status(503).json({
          success: false,
          message: "Database unreachable.",
        });
      }

      const license = await validateCompanyLicense(pool);
      if (!license.authorized) {
        return res.status(403).json({
          success: false,
          licenseExpired: license.licenseExpired,
          message: license.message,
        });
      }

      return res.status(200).json({
        success: true,
        license,
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        message: "Error checking license: " + error.message,
      });
    }
  });

  // ----------------------------------------------------------------------------
  // GET /api/auth/terminal-info
  // Checks if the current machine is registered in tblmaTerminal
  // ----------------------------------------------------------------------------
  router.get("/terminal-info", async (req, res) => {
    try {
      const pool = await getPool();

      if (!pool) {
        return res.status(503).json({
          success: false,
          configured: false,
          message:
            "Database is currently unreachable. Please verify network/VPN.",
        });
      }

      // 1. Check Company Authorization & License (dbo.tblMaCompany)
      const license = await validateCompanyLicense(pool);
      if (!license.authorized) {
        return res.status(403).json({
          success: false,
          configured: false,
          companyAuthorized: false,
          licenseExpired: license.licenseExpired,
          message: license.message,
        });
      }

      // Allow optional override query parameter for testing other computer names
      const queryName = req.query.computerName || null;
      const { found, computerName, terminal } = await getTerminalConfig(
        pool,
        queryName,
      );

      if (!found) {
        return res.status(403).json({
          success: false,
          configured: false,
          computerName,
          message:
            "Terminal not configured. Please contact system administartor.",
        });
      }

      return res.status(200).json({
        success: true,
        configured: true,
        computerName,
        companyName: license.companyName,
        terminal: {
          terminalCode: terminal.TerminalCode,
          terminalName: terminal.TerminalName,
          locationCode: terminal.LocationCode,
          computerName: terminal.ComputerName,
          printerName: terminal.PrinterName,
          printerType: terminal.PrinterType,
          tillAmount: terminal.TillAmount,
        },
        license: {
          licenseExpired: false,
          daysRemaining: license.daysRemaining,
          rawDate: license.rawDate,
          warning: license.warning,
        },
      });
    } catch (error) {
      console.error("❌ [TERMINAL CHECK ERROR]:", error.message);
      return res.status(500).json({
        success: false,
        message: "Error verifying terminal: " + error.message,
      });
    }
  });

  // ----------------------------------------------------------------------------
  // GET /api/auth/cashiers
  // Returns active cashier/admin users from tblMausermaster for quick sign-in presets
  // ----------------------------------------------------------------------------
  router.get("/cashiers", async (req, res) => {
    try {
      const pool = await getPool();

      if (!pool) {
        return res.status(503).json({
          success: false,
          cashiers: [],
          message: "Database unreachable",
        });
      }

      const result = await pool.request().query(`
        SELECT 
          RTRIM(LTRIM(UserCode)) AS UserCode,
          RTRIM(LTRIM(UserName)) AS UserName,
          IsAdmin,
          IsCashier,
          ISNULL(IsSalesMan, 0) AS IsSalesMan
        FROM tblMausermaster
        WHERE (IsCashier = 1 OR IsAdmin = 1)
        ORDER BY UserCode ASC
      `);

      const cashiers = (result.recordset || []).map((row) => ({
        userCode: row.UserCode,
        userName: row.UserName,
        isAdmin: row.IsAdmin === 1 || row.IsAdmin === true,
        isCashier: row.IsCashier === 1 || row.IsCashier === true,
        isSalesMan: row.IsSalesMan === 1 || row.IsSalesMan === true,
      }));

      return res.status(200).json({
        success: true,
        cashiers,
      });
    } catch (error) {
      console.error("❌ [STAFF PRESETS ERROR]:", error.message);
      return res.status(500).json({
        success: false,
        cashiers: [],
        message: "Error fetching cashiers: " + error.message,
      });
    }
  });

  // ----------------------------------------------------------------------------
  // POST /api/auth/login
  // 1. Verifies that the PC ComputerName is registered in tblmaTerminal
  // 2. Authenticates Cashier or Admin against live tblMausermaster
  // ----------------------------------------------------------------------------
  router.post("/login", async (req, res) => {
    try {
      const { username, password, computerName: clientComputerName } = req.body;

      // 1. Validate that password was provided (username optional for password-only login)
      // JAVITH 08-12-2026,SuMu: Removed required username check so password-only login works.
      if (!password) {
        return res.status(400).json({
          success: false,
          message: "Please provide password.",
        });
      }

      const inputUsername = username ? String(username).trim().toUpperCase() : "";
      const inputPassword = String(password).trim();

      // 2. Obtain connection pool to live MS SQL Server
      const pool = await getPool();

      if (!pool) {
        return res.status(503).json({
          success: false,
          message:
            "Database is currently unreachable. Please verify MS SQL Server and network/VPN connection.",
        });
      }

      // 3. COMPANY AUTHORIZATION & LICENSE CHECK
      const license = await validateCompanyLicense(pool);
      if (!license.authorized) {
        return res.status(403).json({
          success: false,
          companyAuthorized: false,
          licenseExpired: license.licenseExpired,
          message: license.message,
        });
      }

      // 4. TERMINAL CHECK: Query tblmaTerminal for this PC's ComputerName
      const { found, computerName, terminal } = await getTerminalConfig(
        pool,
        clientComputerName,
      );

      if (!found) {
        console.warn(
          `⛔ [BLOCKED] PC "${computerName}" is NOT registered in tblmaTerminal.`,
        );
        return res.status(403).json({
          success: false,
          terminalConfigured: false,
          computerName,
          message:
            "Terminal not configured. Please contact system administartor.",
        });
      }

      console.log(
        `💻 [TERMINAL VALIDATED] Code: ${terminal.TerminalCode} | Host: ${computerName}`,
      );

      // 4. CASHIER AUTHENTICATION: Query tblMausermaster safely using parameterized input
      console.log(
        `🔍 [AUTH] Querying tblMausermaster for user: ${inputUsername}`,
      );

      const userResult = await pool
        .request()
        .input("username", sql.VarChar, inputUsername)
        .input("password", sql.VarChar, inputPassword).query(`
          SELECT TOP 1
            unid,
            RTRIM(LTRIM(UserCode)) AS UserCode,
            RTRIM(LTRIM(UserName)) AS UserName,
            RTRIM(LTRIM(Password)) AS Password,
            RTRIM(LTRIM(UserGroupCode)) AS UserGroupCode,
            IsAdmin,
            IsCashier,
            ISNULL(IsSalesMan, 0) AS IsSalesMan,
            ExpiryDate
          FROM tblMausermaster
          WHERE (
            @username <> '' AND (UPPER(RTRIM(LTRIM(UserCode))) = @username OR UPPER(RTRIM(LTRIM(UserName))) = @username)
          ) OR (
            @username = '' AND RTRIM(LTRIM(Password)) = @password
          )
        `);

      // 5. Check if user exists in tblMausermaster
      if (!userResult.recordset || userResult.recordset.length === 0) {
        return res.status(401).json({
          success: false,
          message: inputUsername
            ? `User '${username}' not found in tblMausermaster.`
            : "Invalid security PIN / password. Please try again.",
        });
      }

      const user = userResult.recordset[0];

      // 6. Verify password against stored value in tblMausermaster
      const storedPassword = String(user.Password).trim();
      if (inputPassword !== storedPassword) {
        return res.status(401).json({
          success: false,
          message: "Invalid security PIN / password. Please try again.",
        });
      }

      // 7. Verify Cashier Permission (IsCashier in tblMausermaster)
      const isCashier = user.IsCashier === 1 || user.IsCashier === true;
      if (!isCashier) {
        console.warn(
          `⛔ [PERMISSION DENIED] User '${user.UserName}' (${user.UserCode}) has IsCashier = 0. Access denied.`,
        );
        return res.status(403).json({
          success: false,
          permissionDenied: true,
          message: "User does not have permission for cashier.",
        });
      }

      // 8. Generate signed JWT session token with both Cashier and Terminal context
      const token = jwt.sign(
        {
          unid: user.unid,
          userCode: user.UserCode,
          userName: user.UserName,
          userGroup: user.UserGroupCode,
          isAdmin: user.IsAdmin === 1 || user.IsAdmin === true,
          isCashier: user.IsCashier === 1 || user.IsCashier === true,
          isSalesMan: user.IsSalesMan === 1 || user.IsSalesMan === true,
          terminalCode: terminal.TerminalCode,
          locationCode: terminal.LocationCode,
          computerName: terminal.ComputerName,
        },
        jwtSecret,
        { expiresIn: "12h" }, // 12-hour session duration for cashier shift
      );

      // 9. Legacy VB.NET Sign-On Sequence Integration:
      // SubGetTerminal() -> already performed above (terminal validated)
      // objComp.fncLoadParamMaster() -> load all parameters from NEW tblMaParamMaster
      // gsCashCustomerCode = fncGetCashMemberCode() -> fetch CASH member code
      console.log(`⚙️ [LOGIN] Executing objComp.fncLoadParamMaster() from tblMaParamMaster...`);
      const paramMaster = await loadParamMaster(pool);
      const cashCustomerCode = await fncGetCashMemberCode(pool);

      // 10. Log success
      console.log(
        `✅ [LOGIN SUCCESS] User: ${user.UserName} (${user.UserGroupCode}) on Terminal: ${terminal.TerminalCode} | Params loaded: ${paramMaster.count} | CashCustomer: ${cashCustomerCode}`,
      );

      // 11. Print Login Slip asynchronously if LoginPrint is enabled in AppConfig (Non-blocking!)
      // JAVITH 21-12-2026,SuMu: Keep LoginPrint async behavior and respect terminal.PrinterRequired.
      const terminalPrinterRequired = terminal.PrinterRequired !== false && terminal.PrinterRequired !== 0;
      const shouldPrintLogin = configService.getBoolean("LoginPrint") && terminalPrinterRequired;

      if (shouldPrintLogin) {
        setImmediate(async () => {
          try {
            // JAVITH 21-12-2026,SuMu: Keep existing login slip company lookup and scope tblMaCompany to CompanyCode = '1'.
            const compRes = await pool.request().query("SELECT TOP 1 * FROM tblMaCompany WHERE CompanyCode = '1'");
            const comp = compRes.recordset && compRes.recordset.length > 0 ? compRes.recordset[0] : {};
            const compName = (comp.CompanyName || comp.Company_Name || "RETAIL SUPERMARKET").trim();
            const targetPrinter = await getActiveReceiptPrinter(terminal.TerminalCode, terminal.PrinterName);

            const b = new ReceiptBuilder(42);
            // JAVITH 21-12-2026,SuMu: Kick cash drawer on login ONLY when CashDrawerInterface === 'P'.
            if (String(terminal.CashDrawerInterface || "").trim().toUpperCase() === "P") {
              b.kickDrawer();
            }

            b.alignCenter();
            b.setBold(true).setDoubleHeight(true);
            b.textLine(compName);
            b.setDoubleHeight(false).setBold(false);

            if (comp.Address1) b.textLine(comp.Address1.trim());
            if (comp.Phone || comp.TelNo) b.textLine(`Tel: ${(comp.Phone || comp.TelNo).trim()}`);

            b.lineFeed();
            b.setBold(true);
            b.textLine("*** CASHIER SIGN-ON SLIP ***");
            b.setBold(false);
            b.doubleDivider();

            b.alignLeft();
            // JAVITH 21-12-2026,SuMu: Remove hardcoded 'HQ' location fallback on login slip; use terminal.LocationCode directly.
            b.row(`TERMINAL : ${terminal.TerminalCode}`, `LOC: ${terminal.LocationCode || ''}`);
            b.row(`WORKSTN  : ${computerName}`, `DRAWER: OK`);
            b.row(`CASHIER  : ${user.UserName}`, `CODE: ${user.UserCode}`);
            b.row(`ROLE     : ${user.IsAdmin ? "ADMIN" : "CASHIER"}`, `GRP: ${user.UserGroupCode || ""}`);
            b.row(`DATE/TIME: ${new Date().toLocaleDateString()}`, new Date().toLocaleTimeString());

            if (terminal.TillAmount !== undefined && terminal.TillAmount !== null) {
              b.divider("-");
              b.row("OPENING FLOAT / TILL :", `$${Number(terminal.TillAmount || 0).toFixed(2)}`);
            }

            b.divider("-");
            b.alignCenter();
            b.textLine("REGISTER OPENED SUCCESSFULLY");
            b.textLine("HAVE A PRODUCTIVE SHIFT!");
            b.lineFeed();
            b.cutPaper();

            const slipBuffer = b.getBuffer();
            const printed = sendRawToPrinter(targetPrinter, slipBuffer);
            console.log(`🖨️ [LOGIN SLIP] Spooled background sign-on slip to [${targetPrinter}] -> Result: ${printed}`);
          } catch (printErr) {
            console.warn(`⚠️ [LOGIN SLIP NOTICE] Could not spool sign-on slip in background:`, printErr.message);
          }
        });
      }

      // Load company + paramMaster billing configuration alongside login
      const billingConfig = await loadCompanyBillingConfig(pool);

      // Return user profile, terminal configuration, loaded paramMaster, and session token IMMEDIATELY
      return res.status(200).json({
        success: true,
        message: "Login successful",
        loginSlipPrinted: shouldPrintLogin,
        token,
        terminal: {
          terminalCode: terminal.TerminalCode,
          terminalName: terminal.TerminalName,
          locationCode: terminal.LocationCode,
          computerName: terminal.ComputerName,
          printerName: terminal.PrinterName,
          printerType: terminal.PrinterType,
          // JAVITH 04-12-2026,SuMu: Kept existing terminal response fields; exposed customer display flags
          // from tblmaTerminal (CustDisplayRequired, CusDisplayPortNo, CustomerDisplayType).
          custDisplayRequired: Boolean(terminal.CustDisplayRequired),
          cusDisplayPortNo: terminal.CusDisplayPortNo || "",
          customerDisplayType: terminal.CustomerDisplayType || "",
          // JAVITH 21-12-2026,SuMu: Expose remaining tblMaTerminal hardware/settlement flags (frmPos1.vb SubGetTerminal parity).
          printerRequired: terminal.PrinterRequired !== false && terminal.PrinterRequired !== 0,
          barCodeRequired: Boolean(terminal.BarCodeRequired),
          cashDrawerInterface: terminal.CashDrawerInterface || "",
          drawerPortNo: terminal.DrawerPortNo || "",
          showCompTotal: Boolean(terminal.ShowCompTotal),
          settlementPrint: Boolean(terminal.SettlementPrint),
          netsAuto: terminalFlag(terminal.NetsAuto),
          transactionDetailPrint: terminalFlag(terminal.TranDetailPrint),
          xSalesPrint: terminalFlag(terminal.XSalesPrint),
          departmentListPrint: terminalFlag(terminal.DEPTLISTPRINT),
          departmentDetailList: String(terminal.DEPTDETLLIST ?? "").trim(),
          voiceEnabled: terminalFlag(terminal.VoiceEnabled),
          cameraAttached: terminalFlag(terminal.CameraAttached),
          cameraPortNo: String(terminal.CameraPortNo ?? "").trim(),
          printShortExcess: Boolean(terminal.PrintShortExcess),
        },
        user: {
          unid: user.unid,
          userCode: user.UserCode,
          userName: user.UserName,
          userGroup: user.UserGroupCode,
          isAdmin: user.IsAdmin === 1 || user.IsAdmin === true,
          isCashier: user.IsCashier === 1 || user.IsCashier === true,
          isSalesMan: user.IsSalesMan === 1 || user.IsSalesMan === true,
        },
        cashCustomerCode,
        paramMaster,
        billingConfig,
      });
    } catch (error) {
      console.error("❌ [AUTH ERROR] Database query exception:", error.message);
      return res.status(500).json({
        success: false,
        message: "Database query error: " + error.message,
      });
    }
  });

  // ----------------------------------------------------------------------------
  // GET /api/auth/billing-config
  // Returns company tax, round-off, and paramMaster billing configuration
  // ----------------------------------------------------------------------------
  router.get("/billing-config", async (req, res) => {
    try {
      const pool = await getPool();
      if (!pool) {
        return res.status(503).json({ success: false, message: "Database offline" });
      }
      const billingConfig = await loadCompanyBillingConfig(pool);
      return res.status(200).json({ success: true, billingConfig });
    } catch (error) {
      return res.status(500).json({ success: false, message: error.message });
    }
  });

  // ----------------------------------------------------------------------------
  // POST /api/auth/validate-logout
  // Server-side check for Exit / Logout & Switch User
  // Verifies that no pending uncommitted active sales exist in tblTempSales
  // ----------------------------------------------------------------------------
  router.post("/validate-logout", async (req, res) => {
    try {
      const pool = await getPool();
      if (!pool) {
        return res.status(503).json({ success: false, message: "Database offline" });
      }

      const terminalCode = (req.body.terminalCode || "").trim();

      // Check if tblTempSales has active items on this terminal
      const checkRes = await pool
        .request()
        .input("term", sql.VarChar, terminalCode)
        .query(`
          SELECT COUNT(*) AS activeCount
          FROM tblTempSales
          WHERE (@term = '' OR TerminalCode = @term)
        `);

      const activeCount = checkRes.recordset?.[0]?.activeCount || 0;

      if (activeCount > 0) {
        return res.status(400).json({
          success: false,
          canLogout: false,
          activeCount,
          message: "You have an active sale in progress. Please complete checkout, hold [F6], or clear [F2] the bill before signing out.",
        });
      }

      return res.status(200).json({
        success: true,
        canLogout: true,
        message: "Counter is clear. Safe to sign out.",
      });
    } catch (err) {
      // Graceful fallback
      return res.status(200).json({ success: true, canLogout: true });
    }
  });

  return router;
};
