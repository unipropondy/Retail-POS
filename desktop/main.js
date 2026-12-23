// JAVITH 23-12-2026,SuMu: DB=NEW review against frmPos1.vb frmPos_Load. Keep app-specific integration separate.
// ==============================================================================
// Author: JAVITH 07-12-2026,SuMu
// Project: Supermarket Retail POS
// File: desktop/main.js
// Description: Electron Windows Desktop Shell for Retail POS.
//              - Resolves external .env beside Retail POS.exe (or bundled backend/.env)
//                so DB pointer works dynamically on any test machine.
//              - Launches embedded Node/Express backend serving frontend/dist.
//              - Opens main POS in Fullscreen Kiosk mode without browser shortcut
//                conflicts (F1-F12, Ctrl+E, Ctrl+X, Esc).
//              - Handles Second Customer Display natively across monitors.
// ==============================================================================

const { app, BrowserWindow, Menu, screen, globalShortcut, dialog, ipcMain } = require('electron');
const { autoUpdater } = require('electron-updater');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');

const PORT = process.env.PORT || '5000';
const BASE_URL = `http://127.0.0.1:${PORT}`;

let mainWindow = null;
let customerDisplayWindow = null;
let backendProcess = null;
// JAVITH 19-12-2026,SuMu: Guard window X close so POS can prompt Hold/Clear if cart has items.
let allowAppClose = false;

function resolvePaths() {
  const isPackaged = app.isPackaged;
  const backendDir = isPackaged
    ? path.join(process.resourcesPath, 'backend')
    : path.join(__dirname, '..', 'backend');
  const frontendDistDir = isPackaged
    ? path.join(process.resourcesPath, 'frontend-dist')
    : path.join(__dirname, '..', 'frontend', 'dist');

  // JAVITH 15-12-2026,SuMu: Keep existing exeDirEnv & bundledEnv lookup;
  // check userData/.env too so shop DB pointers survive NSIS auto-updates.
  const userDataEnv = path.join(app.getPath('userData'), '.env');
  const exeDirEnv = path.join(path.dirname(process.execPath), '.env');
  const bundledEnv = path.join(backendDir, '.env');
  const envPath = fs.existsSync(exeDirEnv)
    ? exeDirEnv
    : fs.existsSync(userDataEnv)
      ? userDataEnv
      : fs.existsSync(bundledEnv)
        ? bundledEnv
        : '';

  return { backendDir, frontendDistDir, envPath };
}

// JAVITH 15-12-2026,SuMu: Lightweight .env key reader for AUTO_UPDATE_URL override without extra deps.
function readEnvKey(envPath, keyName) {
  if (!envPath || !fs.existsSync(envPath)) return '';
  try {
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) continue;
      const k = trimmed.slice(0, eqIdx).trim();
      if (k === keyName) {
        return trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
      }
    }
  } catch {}
  return '';
}

// JAVITH 15-12-2026,SuMu: Configure Cloudflare R2 / generic HTTPS auto-updater for packaged builds.
function setupAutoUpdater(envPath) {
  if (!app.isPackaged) return;

  let pkgPublishUrl = '';
  try {
    const pkg = require('./package.json');
    pkgPublishUrl = pkg?.build?.publish?.[0]?.url || '';
  } catch {}

  const updateUrl = (readEnvKey(envPath, 'AUTO_UPDATE_URL') || pkgPublishUrl || '').trim();
  if (!updateUrl || updateUrl.includes('updates.example.com')) {
    console.log('[UPDATER] Skipping auto-update check (no R2/HTTPS update URL configured).');
    return;
  }

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.setFeedURL({ provider: 'generic', url: updateUrl });

  autoUpdater.on('update-available', (info) => {
    console.log(`[UPDATER] Update available: v${info.version}. Downloading in background...`);
  });

  autoUpdater.on('update-downloaded', async (info) => {
    console.log(`[UPDATER] Update downloaded: v${info.version}`);
    try {
      const result = await dialog.showMessageBox(mainWindow || undefined, {
        type: 'info',
        title: 'Retail POS Update Ready',
        message: `Version ${info.version} has been downloaded.`,
        detail: 'Restart Retail POS now to install the update, or choose Later to install automatically when you exit.',
        buttons: ['Restart & Update Now', 'Later'],
        defaultId: 0,
        cancelId: 1,
      });
      if (result.response === 0) {
        autoUpdater.quitAndInstall();
      }
    } catch (err) {
      console.warn('[UPDATER] Dialog error:', err.message);
    }
  });

  autoUpdater.on('error', (err) => {
    console.warn('[UPDATER] Update check skipped/failed:', err?.message || err);
  });

  setTimeout(() => {
    autoUpdater.checkForUpdates().catch((err) => {
      console.warn('[UPDATER] checkForUpdates error:', err?.message || err);
    });
  }, 5000);
}

function waitForBackendReady(timeoutMs = 15000) {
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const check = () => {
      const req = http.get(`${BASE_URL}/api/health`, (res) => {
        res.resume();
        resolve(true);
      });
      req.on('error', () => {
        if (Date.now() - startedAt >= timeoutMs) {
          resolve(false);
        } else {
          setTimeout(check, 250);
        }
      });
      req.setTimeout(1000, () => {
        req.destroy();
      });
    };
    check();
  });
}

function startBackendServer() {
  const { backendDir, frontendDistDir, envPath } = resolvePaths();
  const serverEntry = path.join(backendDir, 'server.js');

  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    PORT: String(PORT),
    FRONTEND_DIST_DIR: frontendDistDir,
  };
  if (envPath) {
    env.DOTENV_CONFIG_PATH = envPath;
  }

  backendProcess = spawn(process.execPath, [serverEntry], {
    cwd: backendDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  backendProcess.stdout.on('data', (chunk) => {
    process.stdout.write(`[BACKEND] ${chunk}`);
  });
  backendProcess.stderr.on('data', (chunk) => {
    process.stderr.write(`[BACKEND ERR] ${chunk}`);
  });
}

function openCustomerDisplayWindow(url, isAutoLaunch = false) {
  if (customerDisplayWindow && !customerDisplayWindow.isDestroyed()) {
    customerDisplayWindow.loadURL(url);
    if (!isAutoLaunch) {
      customerDisplayWindow.focus();
    }
    return;
  }

  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  const secondary =
    displays.find((d) => d.id !== primary.id) || displays[1] || null;

  // JAVITH 11-12-2026,SuMu: Keep Screen.AllScreens.Length > 1 — on auto-launch, only open if a 2nd monitor is physically connected; manual button click still previews on primary.
  if (isAutoLaunch && !secondary) {
    console.log('[DISPLAY] Second monitor not detected on auto-launch; skipping customer display window.');
    return;
  }

  const targetDisplay = secondary || primary;
  const isSecondMonitor = targetDisplay.id !== primary.id;

  customerDisplayWindow = new BrowserWindow({
    x: targetDisplay.bounds.x,
    y: targetDisplay.bounds.y,
    width: targetDisplay.bounds.width,
    height: targetDisplay.bounds.height,
    fullscreen: isSecondMonitor,
    frame: !isSecondMonitor,
    alwaysOnTop: isSecondMonitor,
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'icon.png'),
    title: 'Retail POS - Customer Display',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  customerDisplayWindow.loadURL(url);
  customerDisplayWindow.on('closed', () => {
    customerDisplayWindow = null;
  });
}

function createMainWindow() {
  Menu.setApplicationMenu(null);

  const primary = screen.getPrimaryDisplay();
  // JAVITH 10-12-2026,SuMu: Open maximized with native Windows titlebar (Minimize/Maximize/Close) and visible taskbar instead of exclusive fullscreen.
  const workArea = primary.workArea || primary.bounds;
  mainWindow = new BrowserWindow({
    x: workArea.x,
    y: workArea.y,
    width: workArea.width,
    height: workArea.height,
    fullscreen: false,
    minimizable: true,
    maximizable: true,
    resizable: true,
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'icon.png'),
    title: 'Retail POS',
    backgroundColor: '#f4f6f8',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });
  mainWindow.maximize();

  // Allow POS to open Second Customer Display natively without popup blockers
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.includes('mode=customer-display')) {
      const isAutoLaunch = url.includes('auto=1');
      openCustomerDisplayWindow(url, isAutoLaunch);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  // Prevent browser reload/close shortcuts from disrupting cashier billing
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown') {
      if (input.key === 'F11' && input.control) {
        mainWindow.setFullScreen(!mainWindow.isFullScreen());
        event.preventDefault();
      }
    }
  });

  mainWindow.loadURL(`${BASE_URL}/`);

  // JAVITH 19-12-2026,SuMu: Intercept X button close so POS can prompt Hold/Clear when cart has items.
  mainWindow.on('close', (event) => {
    if (allowAppClose) return;
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const wc = mainWindow.webContents;
    if (!wc || wc.isDestroyed() || wc.isCrashed() || !wc.getURL()) return;

    event.preventDefault();
    wc.send('app-close-requested');
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    if (customerDisplayWindow && !customerDisplayWindow.isDestroyed()) {
      customerDisplayWindow.close();
    }
  });
}

app.whenReady().then(async () => {
  ipcMain.on('app-close-confirmed', () => {
    allowAppClose = true;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.close();
    } else {
      app.quit();
    }
  });

  const { envPath } = resolvePaths();
  startBackendServer();
  await waitForBackendReady(15000);
  createMainWindow();
  setupAutoUpdater(envPath);

  // Ctrl+Shift+F toggles fullscreen for quick testing/debugging
  globalShortcut.register('CommandOrControl+Shift+F', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setFullScreen(!mainWindow.isFullScreen());
    }
  });
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (backendProcess && !backendProcess.killed) {
    try {
      backendProcess.kill();
    } catch {}
  }
});

app.on('window-all-closed', () => {
  app.quit();
});
