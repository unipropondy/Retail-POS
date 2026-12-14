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

const { app, BrowserWindow, Menu, screen, globalShortcut } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');

const PORT = process.env.PORT || '5000';
const BASE_URL = `http://127.0.0.1:${PORT}`;

let mainWindow = null;
let customerDisplayWindow = null;
let backendProcess = null;

function resolvePaths() {
  const isPackaged = app.isPackaged;
  const backendDir = isPackaged
    ? path.join(process.resourcesPath, 'backend')
    : path.join(__dirname, '..', 'backend');
  const frontendDistDir = isPackaged
    ? path.join(process.resourcesPath, 'frontend-dist')
    : path.join(__dirname, '..', 'frontend', 'dist');

  // Priority 1: .env placed right beside Retail POS.exe (easy DB pointer override)
  const exeDirEnv = path.join(path.dirname(process.execPath), '.env');
  const bundledEnv = path.join(backendDir, '.env');
  const envPath = fs.existsSync(exeDirEnv)
    ? exeDirEnv
    : fs.existsSync(bundledEnv)
      ? bundledEnv
      : '';

  return { backendDir, frontendDistDir, envPath };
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

  // JAVITH 11-12-2026,SuMu: Match frmPos.vb Screen.AllScreens.Length > 1 — on auto-launch, only open if a 2nd monitor is physically connected; manual button click still previews on primary.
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

  mainWindow.on('closed', () => {
    mainWindow = null;
    if (customerDisplayWindow && !customerDisplayWindow.isDestroyed()) {
      customerDisplayWindow.close();
    }
  });
}

app.whenReady().then(async () => {
  startBackendServer();
  await waitForBackendReady(15000);
  createMainWindow();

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
