// ==============================================================================
// Author: JAVITH 19-12-2026,SuMu
// Project: Supermarket Retail POS
// File: desktop/preload.js
// Description: ContextBridge preload exposing safe window-close handshake so
//              clicking X prompts Hold/Clear when the POS cart has items.
// ==============================================================================

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronPOS', {
  onAppCloseRequested: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = () => callback();
    ipcRenderer.on('app-close-requested', handler);
    return () => ipcRenderer.removeListener('app-close-requested', handler);
  },
  confirmAppClose: () => {
    ipcRenderer.send('app-close-confirmed');
  },
});
