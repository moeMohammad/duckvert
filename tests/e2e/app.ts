// Launches the built app (out/) with a fresh user-data folder. End-to-end tests run against the
// unpackaged build: the packaged app has the inspector fuse off, which Playwright needs.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type ElectronApplication, _electron as electron, type Page } from '@playwright/test';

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
  options: { args?: string[]; env?: Record<string, string>; userData?: string } = {},
): Promise<Launched> {
  const userData = options.userData ?? mkdtempSync(join(tmpdir(), 'duckvert-e2e-'));
  const app = await electron.launch({
    args: [ROOT, ...(options.args ?? [])],
    cwd: ROOT,
    env: { ...process.env, DUCKVERT_USER_DATA: userData, ...options.env } as Record<string, string>,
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
  return {
    app,
    page,
    userData,
    consoleErrors,
    failedRequests,
    close: async () => {
      await app.close().catch(() => {});
      if (!options.userData) rmSync(userData, { recursive: true, force: true });
    },
  };
}
