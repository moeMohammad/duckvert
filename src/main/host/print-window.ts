// The real print window for createPrintHost: hidden, sandboxed, scripts off, no preload, an
// in-memory session whose every request is checked by isAllowedPrintRequest.
import { app, BrowserWindow, powerSaveBlocker, session } from 'electron';
import {
  isAllowedPrintRequest,
  PRINT_PARTITION,
  PRINT_WEB_PREFERENCES,
  type PrintWindow,
} from './print-to-pdf.ts';

/**
 * Call before the app is ready. Chromium lowers the priority of a renderer whose windows are all
 * hidden, and the print window is never shown; on a busy macOS machine such a renderer starved
 * past the 120 s limit (reproduced on CI with the CPUs kept busy and no LibreOffice at all).
 */
export function preparePrintRenderer(): void {
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
}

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

  // The window is never shown, so while the app is in the background macOS may suspend it (App
  // Nap) and a load stalls past the time limit; seen on macOS CI whenever LibreOffice started.
  // Held from load until the PDF is made.
  let blocker: number | null = null;
  const hold = () => {
    if (blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension');
  };
  const release = () => {
    if (blocker !== null && powerSaveBlocker.isStarted(blocker)) powerSaveBlocker.stop(blocker);
    blocker = null;
  };

  return {
    allowFolders(f) {
      folders = [...f];
    },
    async load(url) {
      hold();
      // Resolves on did-finish-load; sub-resources the filter cancelled do not stop it.
      await wc.loadURL(url);
    },
    async print(options) {
      try {
        return await wc.printToPDF(options);
      } finally {
        release();
      }
    },
    destroy() {
      release();
      if (!win.isDestroyed()) win.destroy();
    },
  };
}
