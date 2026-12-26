// Builds the updater from Electron and Node parts (IMPLEMENTATION.md section 23): the real fetch,
// the verified downloader, the per-OS install steps, timers and app.relaunch.
import { accessSync, constants, existsSync, readdirSync } from 'node:fs';
import { chmod, mkdtemp, rename, rm } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { app, shell } from 'electron';
import { run, spawnDetached } from '../../converters/lib/spawn.ts';
import type { UpdateStatus } from '../../shared/update.ts';
import { download } from '../engines/libreoffice/download.ts';
import { extractMac } from '../engines/libreoffice/platform-mac.ts';
import {
  applyUpdate,
  detectInstall,
  downloadTarget,
  leftoverPattern,
  macBundle,
} from './platform-update.ts';
import { RELEASE_PAGE_PREFIX, UPDATE_API_URL, UPDATE_PUBLIC_KEY } from './release.ts';
import { createUpdater, UPDATE_BUSY, UpdateRefusal, type Updater } from './updater.ts';

export interface UpdateServiceDeps {
  userData: string;
  testHook: { apiUrl: string; publicKey: string | null } | null;
  autoCheck(): boolean;
  busy(): boolean;
  emit(status: UpdateStatus): void;
  /** Called just before the app quits to install; lets the close handlers through. */
  beforeQuit(): void;
  log: {
    info(message: string, detail?: unknown): void;
    warn(message: string, detail?: unknown): void;
  };
}

const writable = (dir: string): boolean => {
  try {
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

export function createUpdateService(d: UpdateServiceDeps) {
  const updatesDir = join(d.userData, 'updates');
  const install = detectInstall({
    platform: process.platform,
    isPackaged: app.isPackaged,
    execPath: process.execPath,
    env: process.env,
    exists: existsSync,
    writable,
  });
  d.log.info('update support', install);
  let cleared: Promise<void> = Promise.resolve();
  const enabled = () => (app.isPackaged || d.testHook !== null) && d.autoCheck();

  const updater: Updater = createUpdater({
    current: app.getVersion(),
    install,
    fetch: globalThis.fetch,
    apiUrl: d.testHook?.apiUrl ?? UPDATE_API_URL,
    publicKey: d.testHook?.publicKey ?? UPDATE_PUBLIC_KEY,
    allowHttp: d.testHook !== null,
    target: (kind, name) =>
      downloadTarget(kind, name, { updatesDir, appImage: process.env.APPIMAGE, join }),
    download: async (r) => {
      await cleared;
      await download(r);
    },
    apply: (kind, file) =>
      applyUpdate(kind, file, {
        execPath: process.execPath,
        env: process.env,
        spawnDetached: (command, args) => spawnDetached(command, args),
        extractMac: async (dmg, target, work, appName) => {
          await extractMac(dmg, target, work, new AbortController().signal, run, appName);
          // Copying takes seconds, long enough for a conversion to start.
          if (d.busy()) throw new UpdateRefusal(UPDATE_BUSY);
        },
        mkdtemp: (prefix) => mkdtemp(prefix),
        rename: (from, to) => rename(from, to),
        chmod: (path, mode) => chmod(path, mode),
        relaunch: () => app.relaunch(),
        // Not app.relaunch: from inside an AppImage it closes the app and starts nothing, even
        // with the AppImage as execPath (electron#35108; seen with 0.1.4 on Ubuntu 24.04).
        startOnQuit: (path) => {
          app.once('quit', () => {
            // Otherwise the new copy could find this one still holding the lock, and leave.
            app.releaseSingleInstanceLock();
            spawnDetached(path, []).catch((err) => d.log.warn('could not start the update', err));
          });
        },
        quit: () => {
          d.beforeQuit();
          app.quit();
        },
      }),
    busy: d.busy,
    emit: d.emit,
    log: (message, detail) => d.log.info(message, detail),
    now: () => Date.now(),
    setTimer: (fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref();
      return { cancel: () => clearTimeout(t) };
    },
  });

  return {
    updater,
    /** Starts the automatic checks if they are on, and clears what an earlier update left. */
    start(): void {
      cleared = rm(updatesDir, { recursive: true, force: true }).catch(() => {});
      const bundle = process.platform === 'darwin' ? macBundle(process.execPath) : null;
      if (bundle && app.isPackaged) {
        const parent = posix.dirname(bundle);
        try {
          for (const name of readdirSync(parent)) {
            if (leftoverPattern(name)) {
              // Electron's fs treats old.app/Contents/Resources/app.asar as a virtual directory,
              // so fs.rm fails on a saved macOS app bundle; /bin/rm deletes it without the patch.
              void run('/bin/rm', ['-rf', posix.join(parent, name)], { timeoutMs: 60_000 }).catch(
                (err) => d.log.warn('could not remove a previous update', err),
              );
            }
          }
        } catch (err) {
          d.log.warn('could not look for a previous update', err);
        }
      }
      updater.schedule(enabled());
    },
    /** Settings changed: follow the automatic-check switch. */
    settingsChanged(): void {
      updater.schedule(enabled());
    },
    /** Opens the release page in the browser; only this repository's release pages. */
    async openPage(): Promise<void> {
      const page = updater.status().pageUrl;
      const allowed =
        page !== null && (page.startsWith(RELEASE_PAGE_PREFIX) || d.testHook !== null);
      await shell.openExternal(allowed ? page : `${RELEASE_PAGE_PREFIX}latest`);
    },
    dispose(): void {
      updater.dispose();
    },
  };
}
