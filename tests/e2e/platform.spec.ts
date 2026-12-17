// Platform checks that need the real desktop: Linux display servers, macOS open-file and window
// handling. Each runs only on its platform.
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { GENERATED_FIXTURES_DIR } from '../helpers/paths.ts';
import { addFiles, launch } from './app.ts';

for (const [platform, needs] of [
  ['x11', 'DISPLAY'],
  ['wayland', 'WAYLAND_DISPLAY'],
] as const) {
  test(`X-LNX-04 the app runs under ${platform}`, async () => {
    test.skip(process.platform !== 'linux', 'Linux only');
    test.skip(!process.env[needs], `no ${platform} display (${needs} is not set)`);
    const dir = mkdtempSync(join(tmpdir(), 'duckvert-e2e-x04-'));
    const run = await launch({ args: [`--ozone-platform=${platform}`] });
    try {
      const used = await run.app.evaluate(() => process.argv.join(' '));
      expect(used).toContain(`--ozone-platform=${platform}`);
      await expect(run.page.getByRole('heading', { name: 'Convert' })).toBeVisible();
      const p = join(dir, 'x.png');
      copyFileSync(join(GENERATED_FIXTURES_DIR, 'gradient.png'), p);
      await addFiles(run, [p]);
      await run.page.getByLabel('Target format for x.png').selectOption('jpg');
      await run.page.getByRole('button', { name: 'Start' }).click();
      await expect(run.page.locator('.file-row', { hasText: 'x.png' })).toContainText('Done', {
        timeout: 20_000,
      });
    } finally {
      await run.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('X-MAC-05 closing the last window quits the app and stops its jobs', async () => {
  test.skip(process.platform !== 'darwin', 'macOS only (the same rule holds everywhere; E-APP-05)');
  const run = await launch();
  try {
    const proc = run.app.process();
    const exited =
      proc.exitCode !== null || proc.signalCode !== null
        ? Promise.resolve()
        : new Promise<void>((resolve) => proc.once('exit', () => resolve()));
    const closed = await run.app.evaluate(({ BrowserWindow }) => {
      const visible = BrowserWindow.getAllWindows().filter((w) => w.isVisible());
      for (const w of visible) w.close();
      return visible.length;
    });
    expect(closed).toBeGreaterThan(0);
    await exited;
    expect(proc.exitCode !== null || proc.signalCode !== null).toBe(true);
  } finally {
    await run.close();
  }
});

test('X-MAC-01 open-file delivers files at launch and while running', async () => {
  test.skip(process.platform !== 'darwin', 'macOS only');
  const dir = mkdtempSync(join(tmpdir(), 'duckvert-e2e-x01-'));
  const run = await launch();
  try {
    const p = join(dir, 'opened.png');
    copyFileSync(join(GENERATED_FIXTURES_DIR, 'gradient.png'), p);
    // What Finder does: the system sends an open-file event to the running app.
    await run.app.evaluate(({ app }, path) => {
      app.emit('open-file', { preventDefault() {} }, path);
    }, p);
    await expect(run.page.locator('.file-row', { hasText: 'opened.png' })).toBeVisible();
    // At launch (Finder starting the app with files) needs the installed app: manual check.
  } finally {
    await run.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
