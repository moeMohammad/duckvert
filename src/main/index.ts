import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { availableParallelism, homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  type IpcMainInvokeEvent,
  ipcMain,
  Notification,
  nativeTheme,
  session,
  shell,
  utilityProcess,
} from 'electron';
import { DESCRIPTORS } from '../converters/descriptors.ts';
import { killTree } from '../converters/lib/spawn.ts';
import type { Category } from '../shared/formats.ts';
import { FORMATS } from '../shared/formats.ts';
import type { IpcEventMap } from '../shared/ipc.ts';
import type { Lane } from '../shared/jobs.ts';
import type { Settings } from '../shared/settings.ts';
import { ffmpegLocation, ffmpegVersion } from './engines/ffmpeg.ts';
import { createInstaller } from './engines/libreoffice/install.ts';
import { createLocator, probeVersion as probeLibreOffice } from './engines/libreoffice/locate.ts';
import { createLibreOfficeManager } from './engines/libreoffice/manager.ts';
import { registryInstallPath } from './engines/libreoffice/platform-win.ts';
import { parseLibreOfficeLock } from './engines/lock.ts';
import { createHandlers, createReceivedPaths } from './handlers.ts';
import { createPrintHost } from './host/print-to-pdf.ts';
import { createPrintWindow, preparePrintRenderer } from './host/print-window.ts';
import { inspectPaths } from './inspect.ts';
import { createIntake, pathsFromArgv, startOrHandOver } from './intake.ts';
import { createDispatcher, registerIpc } from './ipc.ts';
import { createLogger } from './log.ts';
import { hideFolder } from './platform-files.ts';
import { commitOutputs } from './queue/commit.ts';
import { createQueue, shouldNotify } from './queue/queue.ts';
import { createStaging } from './queue/staging.ts';
import { createWorkerPool, type WorkerProcess } from './queue/worker-pool.ts';
import { createRegistry } from './registry.ts';
import { openSettingsStore } from './settings-store.ts';
import { createIntegrationService, createShellIntegration } from './shell-integration/index.ts';
import { readTestHooks } from './test-hooks.ts';
import { createUpdateService } from './update/service.ts';
import { mainWindowOptions } from './window-options.ts';

preparePrintRenderer();
const hooks = readTestHooks(process.env, app.isPackaged);
if (hooks.userData) app.setPath('userData', hooks.userData);
const userData = app.getPath('userData');

const log = createLogger({ dir: join(userData, 'logs'), echo: !app.isPackaged });
log.info(`Duckvert ${app.getVersion()} starting`, {
  platform: process.platform,
  arch: process.arch,
  electron: process.versions.electron,
  packaged: app.isPackaged,
});

let mainWindow: BrowserWindow | null = null;
// The one external page the app opens: LibreOffice's own download page, for a manual install.
const LIBREOFFICE_DOWNLOAD_PAGE = 'https://www.libreoffice.org/download/download-libreoffice/';
let quitting = false;

app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

function focusWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// Files from outside the window (command line, a second launch, macOS open-file). The intake
// exists before the app is ready, because macOS delivers open-file that early.
const received = createReceivedPaths();
const intake = createIntake({
  inspect: (paths) => inspectPaths(paths),
  deliver: (result) => {
    received.add(result);
    send('intake:files', result);
    focusWindow();
  },
  log: (m, d) => log.warn(m, d),
});
const defaultApp = process.defaultApp === true;
app.on('will-finish-launching', () => {
  app.on('open-file', (event, path) => {
    event.preventDefault();
    intake.add([path]);
  });
});
// Registered before the lock is taken: Explorer starts one process per selected file, and the
// others hand over while this one is still starting. Electron does not repeat the event.
app.on('second-instance', (_event, argv, workingDirectory) => {
  intake.add(pathsFromArgv(argv, { cwd: workingDirectory, defaultApp }));
  focusWindow();
});

function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  return mainWindow !== null && event.senderFrame === mainWindow.webContents.mainFrame;
}

function send<E extends keyof IpcEventMap>(channel: E, payload: IpcEventMap[E]): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function forkWorker(lane: Lane): WorkerProcess {
  const child = utilityProcess.fork(join(import.meta.dirname, 'worker.js'), [], {
    serviceName: `Duckvert ${lane} worker`,
    stdio: 'pipe',
  });
  child.stdout?.on('data', (d: Buffer) => log.debug(`worker: ${d.toString().trim()}`));
  child.stderr?.on('data', (d: Buffer) => log.warn(`worker stderr: ${d.toString().trim()}`));
  return {
    get pid() {
      return child.pid;
    },
    postMessage: (m) => child.postMessage(m),
    onMessage: (l) => child.on('message', l),
    onExit: (l) => child.on('exit', l),
    kill: () => {
      child.kill();
    },
  };
}

function dialogFilters(category: Category | undefined): Electron.FileFilter[] {
  if (!category) return [];
  const exts = Object.values(FORMATS)
    .filter((f) => f.category === category)
    .flatMap((f) => f.extensions);
  return [
    { name: category, extensions: exts },
    { name: 'All files', extensions: ['*'] },
  ];
}

function showOpen(options: Electron.OpenDialogOptions): Promise<Electron.OpenDialogReturnValue> {
  return mainWindow ? dialog.showOpenDialog(mainWindow, options) : dialog.showOpenDialog(options);
}

function applyTheme(settings: Settings): void {
  nativeTheme.themeSource = settings.theme;
}

async function start(): Promise<void> {
  const settings = await openSettingsStore({
    dir: userData,
    log,
    onChange: (value) => {
      applyTheme(value);
      send('settings:changed', value);
      updates?.settingsChanged();
    },
  });
  // Created once the queue exists (it needs to know whether conversions are running).
  let updates: ReturnType<typeof createUpdateService> | null = null;
  applyTheme(settings.get());
  const staging = createStaging({
    journalFile: join(userData, 'staging-journal.json'),
    hide: (dir) => hideFolder(dir),
    log,
  });
  const leftovers = await staging.cleanupLeftovers();
  if (leftovers.length > 0)
    log.info(`removed ${leftovers.length} leftover staging folders`, leftovers);

  const ffmpeg = ffmpegLocation({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    platform: process.platform,
    arch: process.arch,
  });
  // HTML → PDF runs in a hidden, locked-down window owned by main (IMPLEMENTATION.md section 12).
  const printHost = createPrintHost({
    createWindow: createPrintWindow,
    writeFile: (path, data) => writeFile(path, data),
  });
  const pool = createWorkerPool({
    fork: forkWorker,
    killTree: (pid) => killTree(pid),
    log,
    host: printHost,
  });

  // LibreOffice: pinned download, locator, installer and manager.
  const lockPath = hooks.lockFile ?? join(app.getAppPath(), 'engines.lock.json');
  const platformKey = `${process.platform}-${process.arch}`;
  let pinned = null;
  try {
    const parsed = parseLibreOfficeLock(
      JSON.parse(readFileSync(lockPath, 'utf8')),
      platformKey,
      hooks.lockFile !== null,
    );
    if (parsed.ok) pinned = parsed.value;
    else log.warn(`LibreOffice download unavailable: ${parsed.error}`);
  } catch (err) {
    log.warn('could not read engines.lock.json', err);
  }
  const listDir = (dir: string) => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  };
  const winRegistry = process.platform === 'win32' ? await registryInstallPath() : null;
  const locator = createLocator({
    platform: process.platform,
    env: process.env,
    home: homedir(),
    listDir,
    registryInstallPath: winRegistry,
    customPath: () => settings.get().libreoffice.customPath,
    privateRoot: join(userData, 'engines', 'libreoffice'),
    exists: (p) => listDir(dirname(p)).includes(basename(p)),
    testHook: hooks.libreoffice,
  });
  const installer = pinned
    ? createInstaller({ pinned, userData, platform: process.platform })
    : null;
  // The queue is created below; the manager reaches it through this holder.
  const queueRef: { current: ReturnType<typeof createQueue> | null } = { current: null };
  const libreoffice = createLibreOfficeManager({
    locator,
    installer,
    pinned,
    profileDir: join(userData, 'lo-profile'),
    emit: (event) => send('engines:event', event),
    ffmpeg: { path: ffmpeg.ffmpeg, version: () => ffmpegVersion(ffmpeg.ffmpeg) },
    settings: {
      customPath: () => settings.get().libreoffice.customPath,
      setCustomPath: async (path) => {
        await settings.set({ libreoffice: { ...settings.get().libreoffice, customPath: path } });
      },
    },
    probe: probeLibreOffice,
    onInstalled: () => queueRef.current?.engineInstalled(),
    onDeclined: () => queueRef.current?.engineDeclined(),
    officeBusy: () =>
      queueRef.current?.list().some((j) => j.lane === 'office' && j.status === 'running') ?? false,
    log,
  });

  const queue = createQueue({
    registry: createRegistry(DESCRIPTORS),
    pool,
    staging,
    commit: commitOutputs,
    settings: () => settings.get(),
    engines: () => ({
      ffmpeg: ffmpeg.ffmpeg,
      ffprobe: ffmpeg.ffprobe,
      officeTimeoutMs: settings.get().libreoffice.timeoutSeconds * 1000,
    }),
    libreoffice: {
      available: () => libreoffice.available(),
      requestInstall: () => libreoffice.requestInstall(),
    },
    emit: (event) => send('jobs:event', event),
    cores: availableParallelism(),
    platform: process.platform,
    statBytes: async (p) => (await stat(p)).size,
    newId: () => randomUUID(),
    log,
    rememberOptions: (key, values) => void settings.rememberOptions(key, values),
    onDrained: (summary) => {
      const focused = mainWindow?.isFocused() ?? false;
      if (
        !shouldNotify(summary, focused, settings.get().notifyOnFinish) ||
        !Notification.isSupported()
      )
        return;
      const parts = [`${summary.done} finished`];
      if (summary.failed > 0) parts.push(`${summary.failed} failed`);
      new Notification({ title: 'Conversions finished', body: parts.join(', ') }).show();
    },
    onProgressBar: (value) => mainWindow?.setProgressBar(value ?? -1),
  });
  queueRef.current = queue;

  // The right-click entry: only an installed app adds one (a development build would point
  // the file manager at Electron itself), unless a test asks for it.
  const integration = createIntegrationService({
    integration:
      app.isPackaged || hooks.shellIntegration
        ? createShellIntegration({
            platform: process.platform,
            env: process.env,
            home: homedir(),
            execPath: process.execPath,
          })
        : null,
    enabled: () => settings.get().integration.contextMenu,
    setEnabled: async (contextMenu) => {
      await settings.set({ integration: { contextMenu } });
    },
    log: (m, d) => log.warn(m, d),
  });

  updates = createUpdateService({
    userData,
    testHook: hooks.update,
    autoCheck: () => settings.get().updates.autoCheck,
    busy: () => queue.activeCount() > 0,
    emit: (status) => send('update:event', status),
    beforeQuit: () => {
      quitting = true;
    },
    log,
  });
  const updateService = updates;

  const handlers = createHandlers({
    queue,
    inspect: (paths) => inspectPaths(paths),
    dialogs: {
      async pickFiles({ multiple, category }) {
        const r = await showOpen({
          properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'],
          filters: dialogFilters(category),
        });
        return r.canceled ? [] : r.filePaths;
      },
      async pickFolder() {
        const r = await showOpen({ properties: ['openDirectory', 'createDirectory'] });
        return r.canceled ? null : (r.filePaths[0] ?? null);
      },
    },
    settings,
    shell: {
      showInFolder: (p) => shell.showItemInFolder(p),
      openPath: (p) => shell.openPath(p),
      openLibreOfficeDownloadPage: () => shell.openExternal(LIBREOFFICE_DOWNLOAD_PAGE),
    },
    engines: {
      status: () => libreoffice.status(),
      install: () => libreoffice.install(),
      cancelInstall: () => libreoffice.cancelInstall(),
      decline: () => libreoffice.decline(),
      remove: () => libreoffice.remove(),
      setPath: (p) => libreoffice.setPath(p),
      async pickProgram() {
        const r = await showOpen({
          properties: ['openFile', 'treatPackageAsDirectory'],
          title: 'Choose the LibreOffice program (soffice)',
        });
        return r.canceled ? null : (r.filePaths[0] ?? null);
      },
    },
    integration: {
      status: () => integration.status(),
      set: (enabled) => integration.set(enabled),
    },
    intake: { ready: () => intake.ready() },
    about: async () => ({
      version: app.getVersion(),
      electron: process.versions.electron ?? '',
      chrome: process.versions.chrome ?? '',
      ffmpeg: await libreoffice
        .status()
        .then((s) => s.ffmpeg.version)
        .catch(() => null),
      // Written by scripts/licenses.mjs next to the bundles in out/.
      licences: await readFile(join(import.meta.dirname, '..', 'licenses.txt'), 'utf8').catch(
        () => null,
      ),
    }),
    updates: {
      status: () => updateService.updater.status(),
      check: () => updateService.updater.check(),
      install: () => updateService.updater.install(),
      openPage: () => updateService.openPage(),
    },
    received,
    broadcast: send,
  });
  registerIpc(ipcMain, createDispatcher(handlers, log), isTrustedSender);
  void integration.sync();

  const createWindow = () => {
    const win = new BrowserWindow(
      mainWindowOptions(join(import.meta.dirname, '../preload/index.cjs')),
    );
    mainWindow = win;
    win.once('ready-to-show', () => win.show());
    // A reloading renderer says "ready" again; hold files until it does.
    win.webContents.on('did-start-loading', () => intake.notReady());
    win.on('close', (event) => {
      if (quitting || queue.activeCount() === 0) return;
      event.preventDefault();
      const choice = dialog.showMessageBoxSync(win, {
        type: 'question',
        buttons: ['Stop and quit', 'Keep converting'],
        defaultId: 1,
        cancelId: 1,
        message: 'Conversions are still running.',
        detail: 'Quitting stops them. Nothing half-finished is left behind.',
      });
      if (choice !== 0) return;
      quitting = true;
      void queue.shutdown().then(() => win.close());
    });
    win.on('closed', () => {
      mainWindow = null;
      // The hidden print window would otherwise keep "window-all-closed" from firing.
      printHost.close();
    });
    const devUrl = process.env.ELECTRON_RENDERER_URL;
    if (!app.isPackaged && devUrl) void win.loadURL(devUrl);
    else void win.loadFile(join(import.meta.dirname, '../renderer/index.html'));
    log.info('window created');
  };

  app.on('before-quit', (event) => {
    if (quitting || queue.activeCount() === 0) return;
    event.preventDefault();
    mainWindow?.close();
  });
  app.on('will-quit', () => {
    // A setting changed just before quitting may still be on its way to disk (slow on Windows,
    // where the last change was lost, E-SET-04); write it now, synchronously.
    settings.saveNowIfPending();
    updateService.dispose();
    pool.shutdown();
  });
  app.on('activate', () => {
    if (!mainWindow) createWindow();
  });

  createWindow();
  updateService.start();
}

const first = startOrHandOver({
  lock: () => app.requestSingleInstanceLock(),
  quit: () => {
    log.info('another instance is running; handing over');
    app.quit();
  },
  start: () => {
    intake.add(pathsFromArgv(process.argv, { cwd: process.cwd(), defaultApp }));
  },
});
if (first) {
  app.whenReady().then(async () => {
    // Deny every permission except writing text to the clipboard (the "Copy" button in Details).
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) =>
      callback(permission === 'clipboard-sanitized-write'),
    );
    try {
      await start();
    } catch (err) {
      log.error('start-up failed', err);
      dialog.showErrorBox(
        'Duckvert could not start',
        err instanceof Error ? err.message : String(err),
      );
      app.exit(1);
    }
  });
}

// Closing the last window quits on every platform, macOS included: the queue lives with the window.
app.on('window-all-closed', () => {
  app.quit();
});
