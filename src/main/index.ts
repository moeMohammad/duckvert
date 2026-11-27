import { join } from 'node:path';
import { app, BrowserWindow, type IpcMainInvokeEvent, ipcMain, session } from 'electron';
import { createHandlers } from './handlers.ts';
import { createDispatcher, registerIpc } from './ipc.ts';
import { createLogger } from './log.ts';
import { readTestHooks } from './test-hooks.ts';
import { mainWindowOptions } from './window-options.ts';

const hooks = readTestHooks(process.env, app.isPackaged);
if (hooks.userData) app.setPath('userData', hooks.userData);

const log = createLogger({ dir: join(app.getPath('userData'), 'logs'), echo: !app.isPackaged });
log.info(`Duckvert ${app.getVersion()} starting`, {
  platform: process.platform,
  arch: process.arch,
  electron: process.versions.electron,
  packaged: app.isPackaged,
});

let mainWindow: BrowserWindow | null = null;

app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  return mainWindow !== null && event.senderFrame === mainWindow.webContents.mainFrame;
}

const handlers = createHandlers({ jobs: { list: () => [] } });

function createWindow(): void {
  const win = new BrowserWindow(
    mainWindowOptions(join(import.meta.dirname, '../preload/index.cjs')),
  );
  mainWindow = win;
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    mainWindow = null;
  });
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (!app.isPackaged && devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(join(import.meta.dirname, '../renderer/index.html'));
  }
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) =>
    callback(false),
  );
  registerIpc(ipcMain, createDispatcher(handlers, log), isTrustedSender);
  createWindow();
  log.info('window created');
});

app.on('window-all-closed', () => {
  app.quit();
});
