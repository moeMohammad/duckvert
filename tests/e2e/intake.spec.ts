// Files from outside the window: a second launch (what the right-click entry does), and the
// Settings toggle for the entry itself.
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { linuxPaths } from '../../src/main/shell-integration/linux.ts';
import { workflowPath } from '../../src/main/shell-integration/macos.ts';
import { GENERATED_FIXTURES_DIR } from '../helpers/paths.ts';
import { type Launched, launch, ROOT } from './app.ts';

let run: Launched | undefined;
let dir: string;

test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'duckvert-e2e-intake-'));
});

test.afterEach(async () => {
  await run?.close();
  run = undefined;
  rmSync(dir, { recursive: true, force: true });
});

test('E-APP-03 a second launch with files adds them to the first window and exits', async () => {
  const xdg = join(dir, 'xdg');
  run = await launch({ env: { XDG_DATA_HOME: xdg } });
  await run.page.getByRole('button', { name: 'Settings' }).click();
  await run.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.isVisible());
    const g = globalThis as unknown as { __focused: number };
    g.__focused = 0;
    const focus = win?.focus.bind(win);
    if (win && focus)
      win.focus = () => {
        g.__focused++;
        focus();
      };
  });
  const files = ['a.png', 'b.png', 'c.png'].map((n) => {
    const p = join(dir, n);
    copyFileSync(join(GENERATED_FIXTURES_DIR, 'gradient.png'), p);
    return p;
  });
  const electron = createRequire(import.meta.url)('electron') as unknown as string;
  const started = Date.now();
  const second = spawn(electron, [ROOT, ...files], {
    cwd: dir,
    env: { ...process.env, DUCKVERT_USER_DATA: run.userData, XDG_DATA_HOME: xdg },
    stdio: 'ignore',
  });
  const code = await new Promise<number | null>((resolve) => second.on('exit', resolve));
  expect(code).toBe(0);
  expect(Date.now() - started).toBeLessThan(15_000);
  // One batch: the Convert screen comes forward with all three rows.
  await expect(run.page.getByRole('heading', { name: 'Convert' })).toBeVisible();
  for (const n of ['a.png', 'b.png', 'c.png'])
    await expect(run.page.locator('.file-row', { hasText: n })).toBeVisible();
  const focused = await run.app.evaluate(
    () => (globalThis as unknown as { __focused: number }).__focused,
  );
  expect(focused).toBeGreaterThan(0);
  expect(await run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(
    1,
  );
});

function twenty(): string[] {
  return Array.from({ length: 20 }, (_, i) => {
    const p = join(dir, `pic-${String(i).padStart(2, '0')}.png`);
    copyFileSync(join(GENERATED_FIXTURES_DIR, 'gradient.png'), p);
    return p;
  });
}

const electronPath = () => createRequire(import.meta.url)('electron') as unknown as string;

test('E-APP-06 twenty launches with one file each (as Explorer does) end up in one window', async () => {
  const xdg = join(dir, 'xdg');
  run = await launch({ env: { XDG_DATA_HOME: xdg } });
  const files = twenty();
  const exits = files.map(
    (f) =>
      new Promise<number | null>((resolve) =>
        spawn(electronPath(), [ROOT, f], {
          cwd: dir,
          env: { ...process.env, DUCKVERT_USER_DATA: run?.userData ?? '', XDG_DATA_HOME: xdg },
          stdio: 'ignore',
        }).on('exit', resolve),
      ),
  );
  expect(await Promise.all(exits)).toEqual(files.map(() => 0));
  await expect(run.page.locator('.file-row')).toHaveCount(20);
  expect(await run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(
    1,
  );
});

test('E-APP-08 launches that arrive while the first is still starting lose no file', async () => {
  const xdg = join(dir, 'xdg');
  const userData = join(dir, 'data');
  const [first = '', ...rest] = twenty().slice(0, 8);
  // Folders to clean up keep the first process busy before its window, as a slow disk or the
  // registry query on Windows does; without them the others arrive too late to prove anything.
  mkdirSync(userData);
  const leftovers = Array.from({ length: 20_000 }, (_, i) => join(dir, `.duckvert-partial-${i}`));
  writeFileSync(join(userData, 'staging-journal.json'), JSON.stringify(leftovers));
  const starting = launch({ args: [first], userData, env: { XDG_DATA_HOME: xdg } });
  // The log's first line is written just before the lock is taken, long before there is a window.
  const logFile = join(userData, 'logs', 'main.log');
  await expect.poll(() => existsSync(logFile), { intervals: [5] }).toBe(true);
  const exits = rest.map(
    (f) =>
      new Promise<number | null>((resolve) =>
        spawn(electronPath(), [ROOT, f], {
          cwd: dir,
          env: { ...process.env, DUCKVERT_USER_DATA: userData, XDG_DATA_HOME: xdg },
          stdio: 'ignore',
        }).on('exit', resolve),
      ),
  );
  run = await starting;
  expect(await Promise.all(exits)).toEqual(rest.map(() => 0));
  await expect(run.page.locator('.file-row')).toHaveCount(8);
});

test('E-APP-07 starting with twenty files (as the Nautilus script and Dolphin do) lists all twenty', async () => {
  const files = twenty();
  run = await launch({ args: files, env: { XDG_DATA_HOME: join(dir, 'xdg') } });
  await expect(run.page.locator('.file-row')).toHaveCount(20);
  await expect(run.page.locator('.file-row').first()).toContainText('pic-00.png');
});

test('E-SET-05 the right-click toggle installs and removes the entry and shows the status', async () => {
  test.skip(process.platform === 'win32', 'Windows uses the real HKCU registry (X-WIN-04)');
  if (process.platform === 'darwin') {
    const home = join(dir, 'home');
    mkdirSync(home, { recursive: true });
    run = await launch({ env: { HOME: home, DUCKVERT_TEST_SHELL: '1' } });
    const wf = workflowPath(home);
    await expect.poll(() => existsSync(wf)).toBe(true);
    await run.page.getByRole('button', { name: 'Settings' }).click();
    const toggle = run.page.getByLabel('Show “Convert with Duckvert” when right-clicking files');
    const status = run.page.getByRole('region', { name: 'File manager' }).getByRole('status');
    await expect(toggle).toBeChecked();
    await expect(status).toContainText('In Finder under Quick Actions');
    await toggle.uncheck();
    await expect(status).toContainText('Not installed');
    expect(existsSync(wf)).toBe(false);
    await toggle.check();
    await expect(status).toContainText('In Finder under Quick Actions');
    expect(existsSync(wf)).toBe(true);
    return;
  }
  const xdg = join(dir, 'xdg');
  mkdirSync(join(xdg, 'nautilus'), { recursive: true });
  run = await launch({ env: { XDG_DATA_HOME: xdg, DUCKVERT_TEST_SHELL: '1' } });
  const script = linuxPaths(xdg).nautilus;
  // On by default: installed at start.
  await expect.poll(() => existsSync(script)).toBe(true);
  await run.page.getByRole('button', { name: 'Settings' }).click();
  const toggle = run.page.getByLabel('Show “Convert with Duckvert” when right-clicking files');
  const status = run.page.getByRole('region', { name: 'File manager' }).getByRole('status');
  await expect(toggle).toBeChecked();
  await expect(status).toContainText('Installed for one file manager');
  await toggle.uncheck();
  await expect(status).toContainText('Not installed');
  expect(existsSync(script)).toBe(false);
  await toggle.check();
  await expect(status).toContainText('Installed for one file manager');
  expect(existsSync(script)).toBe(true);
});
