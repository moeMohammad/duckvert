// The real print window for createPrintHost: hidden, sandboxed, scripts off, no preload, an
// in-memory session whose every request is checked by isAllowedPrintRequest.
import { BrowserWindow, session } from 'electron';
import {
  isAllowedPrintRequest,
  PRINT_PARTITION,
  PRINT_WEB_PREFERENCES,
  type PrintWindow,
} from './print-to-pdf.ts';

export function createPrintWindow(): PrintWindow {
  // No "persist:" prefix: the partition lives in memory and shares nothing with the app.
  const ses = session.fromPartition(PRINT_PARTITION);
  let folders: readonly string[] = [];
  ses.webRequest.onBeforeRequest((details, callback) => {
    callback({
      cancel: !isAllowedPrintRequest(
        { url: details.url, resourceType: details.resourceType },
        folders,
      ),
    });
  });
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', (event) => event.preventDefault());

  const win = new BrowserWindow({
    show: false,
    width: 800,
    height: 1100,
    // The partition in these preferences is the same in-memory session as `ses` above.
    webPreferences: { ...PRINT_WEB_PREFERENCES },
  });
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (event) => event.preventDefault());
  wc.on('will-redirect', (event) => event.preventDefault());
  wc.on('will-attach-webview', (event) => event.preventDefault());
  wc.setAudioMuted(true);

  return {
    allowFolders(f) {
      folders = [...f];
    },
    async load(url) {
      // Resolves on did-finish-load; sub-resources the filter cancelled do not stop it.
      await wc.loadURL(url);
    },
    async print(options) {
      return wc.printToPDF(options);
    },
    destroy() {
      if (!win.isDestroyed()) win.destroy();
    },
  };
}
