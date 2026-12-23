// JAVITH 23-12-2026,SuMu: DB=NEW review against frmPos1.vb fncGetWeightfromWeighingScale. Keep app-specific integration separate.
// ==============================================================================
// Author: JAVITH, BAVANI 28-10-2026
// Project: Supermarket Retail POS
// File: server.js
// Description: Main HTTP server entry point with non-blocking DB pool connection,
//              CORS support, dynamic cryptographic JWT secret, and auth routes.
// ==============================================================================

// JAVITH 07-12-2026,SuMu: Support DOTENV_CONFIG_PATH so Electron .exe can load external .env next to the executable
require("dotenv").config(
  process.env.DOTENV_CONFIG_PATH ? { path: process.env.DOTENV_CONFIG_PATH } : undefined
);

const path = require("path");
const fs = require("fs");

// Express: Fast, unopinionated, minimalist web framework for Node.js
const express = require("express");

// CORS: Enables your React Native / Expo app (on port 8081) to communicate with this server (port 5000)
const cors = require("cors");

// Crypto: Built-in Node tool to generate unpredictable secure keys
const crypto = require("crypto");

// Database pool instance
const { getPool, isDbConnected } = require("./config/db");

// ==============================================================================
// 1. DYNAMIC JWT SECRET GENERATION
// ==============================================================================

// Generates a 64-byte random hex string every time the server boots up.
// This guarantees that security keys are freshly created on every deployment or server restart.
const JWT_SECRET = crypto.randomBytes(64).toString("hex");

// ==============================================================================
// 2. EXPRESS APPLICATION CONFIGURATION
// ==============================================================================

const app = express();
// JAVITH 19-12-2026,SuMu: Keep the existing login secret and use it to verify cash-refund sessions and manager approval.
app.locals.posSessionSecret = JWT_SECRET;
const PORT = process.env.PORT || 5000;

// Enable Cross-Origin requests from Expo web / mobile app
app.use(cors());

// Automatically parse incoming JSON request bodies
app.use(express.json());

// ==============================================================================
// 3. API ROUTES SETUP
// ==============================================================================

// JAVITH 07-12-2026,SuMu: Serve exported Expo web bundle when FRONTEND_DIST_DIR is set (Electron .exe mode),
// while preserving JSON health status at /api/health (and / when running API-only).
const frontendDistDir = process.env.FRONTEND_DIST_DIR
  ? path.resolve(process.env.FRONTEND_DIST_DIR)
  : "";
const hasFrontendBundle = Boolean(frontendDistDir && fs.existsSync(path.join(frontendDistDir, "index.html")));

app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    system: "Supermarket Retail POS Backend",
    database: process.env.DB_NAME,
    sqlServerReachable: isDbConnected(),
    timestamp: new Date().toISOString(),
  });
});

if (!hasFrontendBundle) {
  // Root health check endpoint to check server & database status
  // Developer: JAVITH 28-10-2026
  app.get("/", (req, res) => {
    res.json({
      status: "online",
      system: "Supermarket Retail POS Backend",
      database: process.env.DB_NAME,
      sqlServerReachable: isDbConnected(),
      timestamp: new Date().toISOString(),
    });
  });
} else {
  app.use(express.static(frontendDistDir));
}

// Mount authentication routes (handles login against tblMausermaster)
const authRoutes = require("./routes/auth")(JWT_SECRET);
app.use("/api/auth", authRoutes);

// [JAVITH - 28-10-2026]: Mount touch screen inventory routes (TBLinventorytsgroup & tblInventoryTSList)
const inventoryRoutes = require("./routes/inventory");
app.use("/api/inventory", inventoryRoutes);

// [JAVITH - 28-10-2026]: Mount dedicated payment mode routes (tblInvPaymode)
const paymodeRoutes = require("./routes/paymode");
app.use("/api/paymode", paymodeRoutes);

// JAVITH 22-12-2026,SuMu: Mount offline standalone upload routes (frmUploadOfflineData.vb parity)
const offlineRoutes = require("./routes/offlineRoutes");
app.use("/api/offline", offlineRoutes);

// [JAVITH, BAVANI - 30-10-2026]: Mount centralized App.config routes
const configRoutes = require("./routes/configRoutes");
app.use("/api/config", configRoutes);

// Mount temporary cart routes (tblTempSales persistence)
const cartRoutes = require("./routes/cartRoutes");
app.use("/api/cart", cartRoutes);

// Mount Hold & Release routes (F6 Hold / F7 Release)
const holdRoutes = require("./routes/holdRoutes");
app.use("/api/hold", holdRoutes);

// Mount Inventory Search routes (VB.NET frmSearch & clsInventory fncGetMultipleSearchDetails)
const searchRoutes = require("./routes/searchRoutes");
app.use("/api/search", searchRoutes);

// Mount POS Clear routes (F2 Clear) - Exact VB.NET Clear Process
const posClearRoutes = require("./routes/posClearRoutes");
app.use("/api/pos/clear", posClearRoutes);

// Mount Promotion routes (Item Promo, Multi-buy, Pair, Break Price)
const promotionRoutes = require("./routes/promotionRoutes");
app.use("/api/promotions", promotionRoutes);

// Mount Price Change routes (F11 Price Change, exact VB.NET parity)
const priceChangeRoutes = require("./routes/priceChangeRoutes");
app.use("/api/price-change", priceChangeRoutes);

// Mount View Bill / Last Transaction routes (frmLastTransaction.vb & clsInventory)
const billRoutes = require("./routes/billRoutes");
app.use("/api/bills", billRoutes);

// Mount Member management routes (clsMember.vb & frmMember.vb)
const memberRoutes = require("./routes/memberRoutes");
app.use("/api/members", memberRoutes);

// Mount Total Sales routes (frmTotalSales.vb & clsPaymode.vb GetTotalSales)
const totalSalesRoutes = require("./routes/totalSalesRoutes");
app.use("/api/total-sales", totalSalesRoutes);

// Mount Settlement routes (frmSettlement.vb & clsSales.vb Settlement Process)
const settlementRoutes = require("./routes/settlementRoutes");
app.use("/api/settlement", settlementRoutes);

// Mount Customer Receipts routes (frmCustomerReceipts.vb & Accounts Receivable)
const customerReceiptsRoutes = require("./routes/customerReceiptsRoutes");
app.use("/api/customer-receipts", customerReceiptsRoutes);

// Mount Customer & Credit Sales routes (frmAddCustomerDetails.vb & tblInvCustomer)
const customerRoutes = require("./routes/customerRoutes");
app.use("/api/customers", customerRoutes);

// Mount Live Serial Counter Scale routes (frmPos1.vb fncGetWeightfromWeighingScale)
const scaleRoutes = require("./routes/scaleRoutes");
app.use("/api/scale", scaleRoutes);

// Mount Paymode Change routes (frmPaymodeModification.vb & btn_PaymodeChange_Click)
const paymodeChangeRoutes = require("./routes/paymodeChangeRoutes");
app.use("/api/paymode-change", paymodeChangeRoutes);

// Mount Expense / Petty Cash routes (frmExpense.vb & btn_Expenses_Click)
const expenseRoutes = require("./routes/expenseRoutes");
app.use("/api/expenses", expenseRoutes);

// Mount Bill-Level Discount routes (frmDiscount.vb & subDiscount)
const discountRoutes = require("./routes/discountRoutes");
app.use("/api/discounts", discountRoutes);

// Mount Denomination Check routes (FrmDinaminationCheck.vb & tblPOSTerminalDinamination)
const denominationRoutes = require("./routes/denominationRoutes");
app.use("/api/denomination", denominationRoutes);

// Mount Cash Drawer routes (btn_CashDrawer_Click / PgUp & subCashdrawerLog)
const cashDrawerRoutes = require("./routes/cashDrawerRoutes");
app.use("/api/cash-drawer", cashDrawerRoutes);

// Mount Inbuilt Print Bridge routes (ESC/POS Receipt Spooler & Test Print)
const printRoutes = require("./routes/printRoutes");
app.use("/api/print", printRoutes);

// JAVITH 04-12-2026,SuMu: Mount Customer Display & Dual Display routes (DisplayNew.vb & pole display parity)
const displayRoutes = require("./routes/displayRoutes");
app.use("/api/display", displayRoutes);

// JAVITH 05-12-2026,SuMu: Mount Unipro-locked tblMaParamMaster management routes
const paramRoutes = require("./routes/paramRoutes");
app.use("/api/params", paramRoutes);

if (hasFrontendBundle) {
  app.get(/^(?!\/api\/).*/, (req, res) => {
    res.sendFile(path.join(frontendDistDir, "index.html"));
  });
}

// ==============================================================================
// 4. SERVER STARTUP (NON-BLOCKING)
// ==============================================================================

// Start listening for HTTP connections explicitly on all interfaces
app.listen(PORT, '0.0.0.0', async () => {
  console.log("====================================================");
  console.log(`🚀 Retail POS Server is live on port: ${PORT}`);
  console.log(`🌐 Base URL: http://localhost:${PORT}`);
  console.log("🔒 JWT Session Security: Initialized");
  console.log("====================================================");

  // Attempt to connect to MS SQL in the background without blocking the HTTP server
  console.log("🔄 Checking MS SQL Server connection...");
  await getPool();
});
