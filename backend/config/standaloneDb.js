// ==============================================================================
// Module: Standalone / Offline SQL Server Connection Pool
// File: backend/config/standaloneDb.js
// JAVITH 22-12-2026,SuMu: Mirrors VB.NET gsConnStandAlone using env-configured credentials only (no hardcoded passwords).
// ==============================================================================

const sql = require('mssql');

let standalonePool = null;
let connectingPromise = null;

function isStandaloneConfigured() {
  return Boolean(
    process.env.STANDALONE_DB_SERVER &&
      process.env.STANDALONE_DB_NAME &&
      process.env.STANDALONE_DB_USER &&
      process.env.STANDALONE_DB_PASSWORD
  );
}

function getStandaloneConfig() {
  return {
    server: process.env.STANDALONE_DB_SERVER,
    port: parseInt(process.env.STANDALONE_DB_PORT || '1433', 10),
    database: process.env.STANDALONE_DB_NAME,
    user: process.env.STANDALONE_DB_USER,
    password: process.env.STANDALONE_DB_PASSWORD,
    options: {
      encrypt: String(process.env.STANDALONE_DB_ENCRYPT || 'false').toLowerCase() === 'true',
      trustServerCertificate: true,
      enableArithAbort: true,
    },
    pool: {
      max: 5,
      min: 0,
      idleTimeoutMillis: 30000,
    },
    connectionTimeout: 10000,
    requestTimeout: 30000,
  };
}

async function getStandalonePool() {
  if (!isStandaloneConfigured()) {
    return null;
  }
  if (standalonePool && standalonePool.connected) {
    return standalonePool;
  }
  if (connectingPromise) {
    return connectingPromise;
  }
  connectingPromise = new sql.ConnectionPool(getStandaloneConfig())
    .connect()
    .then((pool) => {
      standalonePool = pool;
      connectingPromise = null;
      return pool;
    })
    .catch((err) => {
      standalonePool = null;
      connectingPromise = null;
      throw err;
    });
  return connectingPromise;
}

module.exports = {
  isStandaloneConfigured,
  getStandalonePool,
  sql,
};
