// Launches the built app (out/) with a fresh user-data folder. End-to-end tests run against the
// unpackaged build: the packaged app has the inspector fuse off, which Playwright needs.
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type ElectronApplication, _electron as electron, type Page } from '@playwright/test';
import { GENERATED_FIXTURES_DIR } from '../helpers/paths.ts';

export const ROOT = resolve(import.meta.dirname, '..', '..');

export interface Launched {
  app: ElectronApplication;
  page: Page;
  userData: string;
  consoleErrors: string[];
  failedRequests: string[];
  close(): Promise<void>;
}

export async function launch(
  options: {
    args?: string[];
    env?: Record<string, string>;
    userData?: string;
    executablePath?: string;
  } = {},
): Promise<Launched> {
  const userData = options.userData ?? mkdtempSync(join(tmpdir(), 'duckvert-e2e-'));
  // The right-click entry is written under XDG_DATA_HOME: keep it out of the real home.
  const xdgData = join(userData, 'xdg-data');
  const app = await electron.launch({
    ...(options.executablePath
      ? { executablePath: options.executablePath, args: options.args ?? [] }
      : { args: [ROOT, ...(options.args ?? [])] }),
    cwd: ROOT,
    env: {
      ...process.env,
      DUCKVERT_USER_DATA: userData,
      XDG_DATA_HOME: xdgData,
      ...options.env,
    } as Record<string, string>,
  });
  const page = await app.firstWindow();
  const consoleErrors: string[] = [];
  const failedRequests: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(err.message));
  page.on('requestfailed', (req) => failedRequests.push(req.url()));
  await page.waitForLoadState('domcontentloaded');
  // The main window starts hidden until ready-to-show; wait for it so tests that look for
  // a visible BrowserWindow (such as X-MAC-05) do not race the first paint. On macOS Electron
  // does not always emit "show" when ready-to-show calls win.show(), so check isVisible() too.
  const win = await app.browserWindow(page);
  try {
    await win.evaluate(async (w) => {
      if (w.isDestroyed() || w.isVisible()) return;
      await new Promise<void>((resolve) => {
        const done = () => {
          clearInterval(poll);
          w.off('ready-to-show', check);
          w.off('show', check);
          w.off('closed', done);
          resolve();
        };
        const check = () => {
          if (w.isDestroyed() || w.isVisible()) done();
        };
        const poll = setInterval(check, 25);
        w.on('ready-to-show', check);
        w.on('show', check);
        w.once('closed', done);
        check();
      });
    });
  } finally {
    await win.dispose();
  }
  return {
    app,
    page,
    userData,
    consoleErrors,
    failedRequests,
    close: async () => {
      // Jobs may still be waiting: answer the "stop and quit?" question instead of hanging.
      await app
        .evaluate(({ dialog }) => {
          dialog.showMessageBoxSync = (() => 0) as typeof dialog.showMessageBoxSync;
        })
        .catch(() => {});
      await app.close().catch(() => {});
      if (!options.userData)
        rmSync(userData, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    },
  };
}

/** Make the next file dialogs return these paths (the file picker, then folder pickers). */
export async function stubOpenDialog(app: ElectronApplication, paths: string[]): Promise<void> {
  await app.evaluate(({ dialog }, filePaths) => {
    dialog.showOpenDialog = (async () => ({
      canceled: false,
      filePaths,
    })) as typeof dialog.showOpenDialog;
  }, paths);
}

/** Record shell calls instead of opening anything. */
export async function stubShell(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ shell }) => {
    const calls: string[][] = [];
    (globalThis as unknown as { __shellCalls: string[][] }).__shellCalls = calls;
    shell.showItemInFolder = (p: string) => {
      calls.push(['showItemInFolder', p]);
    };
    shell.openPath = async (p: string) => {
      calls.push(['openPath', p]);
      return '';
    };
  });
}

export async function shellCalls(app: ElectronApplication): Promise<string[][]> {
  return app.evaluate(
    () => (globalThis as unknown as { __shellCalls?: string[][] }).__shellCalls ?? [],
  );
}

/** Add files through the "Add files…" button with a stubbed dialog. */
export async function addFiles(run: Launched, paths: string[]): Promise<void> {
  await stubOpenDialog(run.app, paths);
  await run.page.getByRole('button', { name: 'Add files…' }).click();
}

/** `n` copies of a PNG fixture in `dir`: f00000.png, f00001.png, … */
export function copies(dir: string, name: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) => {
    const p = join(dir, `f${String(i).padStart(5, '0')}.png`);
    copyFileSync(join(GENERATED_FIXTURES_DIR, name), p);
    return p;
  });
}
