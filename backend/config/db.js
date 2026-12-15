// ==============================================================================
// Author: JAVITH, BAVANI 28-10-2026
// Project: Supermarket Retail POS
// File: config/db.js
// Description: Microsoft SQL Server connection pool manager with auto-retry
//              and non-blocking startup (handles temporary network disconnects).
// ==============================================================================

// Load secret variables from .env into process.env
require("dotenv").config();

// Import the official Microsoft SQL driver for Node.js
const sql = require("mssql");

// Database connection configuration object
// Supports both Remote VPN testing (e.g. 26.63.60.58:5799) and Local Customer Deployment (LAN IP or Localhost)
const dbPortParsed = parseInt(process.env.DB_PORT, 10);
const dbConfig = {
  // Database user from .env
  user: process.env.DB_USER,

  // Database password from .env
  password: process.env.DB_PASSWORD,

  // IP address or hostname of your SQL Server machine (e.g. 26.63.60.58, 192.168.1.10, localhost)
  server: process.env.DB_SERVER || 'localhost',

  // Custom port number for SQL Server (defaults to 1433 if not provided)
  port: !isNaN(dbPortParsed) && dbPortParsed > 0 ? dbPortParsed : 1433,

  // Target database name
  database: process.env.DB_NAME,

  options: {
    // Disable SSL encryption requirement for local / Radmin VPN network
    encrypt: false,

    // Trust the server certificate to avoid handshake validation errors
    trustServerCertificate: true,

    // JAVITH 15-12-2026,SuMu: Match VB.NET SqlClient / SQL Server GETDATE() local wall-clock DATETIME instead of tedious default UTC+8 shift.
    useUTC: false,

    // Optional SQL Server instance name (e.g. SQLEXPRESS if configured)
    instanceName: process.env.DB_INSTANCE || undefined,
  },

  // Connection pool options tuned for low-latency retail POS transactions across 1-10+ terminals
  pool: {
    max: parseInt(process.env.DB_POOL_MAX, 10) || 25,
    min: parseInt(process.env.DB_POOL_MIN, 10) || 2, // Keep warm connections active to eliminate TCP/auth reconnect latency
    idleTimeoutMillis: 60000,
  },

  // Connection timeout in milliseconds (25 seconds for reliable Radmin VPN latency)
  connectionTimeout: 25000,
  requestTimeout: 25000,
};

// Variable holding the active pool and in-flight connection promise
let activePool = null;
let connectingPromise = null;

// Track if database is currently reachable
let isConnected = false;

// Function to establish or retrieve the active database pool (single-flight safe)
async function getPool() {
  if (activePool && activePool.connected) {
    return activePool;
  }

  if (connectingPromise) {
    return connectingPromise;
  }

  connectingPromise = (async () => {
    try {
      const pool = new sql.ConnectionPool(dbConfig);
      pool.on('error', (err) => {
        console.warn(`⚠️ [DB] Pool error: ${err.message}`);
        isConnected = false;
        if (activePool === pool) {
          activePool = null;
        }
      });
      await pool.connect();
      activePool = pool;
      isConnected = true;
      console.log(
        `✅ [DB] Successfully connected to MS SQL Server (${process.env.DB_SERVER}:${process.env.DB_PORT})`,
      );
      return activePool;
    } catch (error) {
      isConnected = false;
      activePool = null;
      // Log friendly warning without crashing the entire backend server
      console.warn(
        `⚠️ [DB] SQL Server currently unreachable at ${process.env.DB_SERVER}:${process.env.DB_PORT} (${error.message}).`,
      );
      console.warn(
        `ℹ️ [DB] Running in resilient mode. System will retry on next query.`,
      );
      return null;
    } finally {
      connectingPromise = null;
    }
  })();

  return connectingPromise;
}

// Helper to check connection status
function isDbConnected() {
  return isConnected;
}

module.exports = {
  sql,
  getPool,
  isDbConnected,
};
