import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { GENERATED_FIXTURES_DIR } from '../helpers/paths.ts';
import { addFiles, type Launched, launch, stubOpenDialog } from './app.ts';

let dir: string;
let userData: string;
const runs: Launched[] = [];

test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'duckvert-e2e-set-'));
  userData = mkdtempSync(join(tmpdir(), 'duckvert-e2e-set-data-'));
});

test.afterEach(async () => {
  for (const r of runs.splice(0)) await r.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(userData, { recursive: true, force: true });
});

async function open(): Promise<Launched> {
  const run = await launch({ userData });
  runs.push(run);
  return run;
}

async function clearList(run: Launched) {
  const button = run.page.getByRole('button', { name: 'Clear list' });
  if (await button.isEnabled()) await button.click();
}

async function settingsScreen(run: Launched) {
  await run.page.getByRole('button', { name: 'Settings' }).click();
  return run.page;
}

test('E-SET-01 the theme applies at once, survives a restart, and "System" follows the OS', async () => {
  const run = await open();
  const page = await settingsScreen(run);
  await page.getByLabel('Theme').selectOption('dark');
  await expect(page.locator('html')).toHaveClass(/theme-dark/);
  expect(await run.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('dark');
  await run.close();
  runs.length = 0;
  const again = await open();
  await expect(again.page.locator('html')).toHaveClass(/theme-dark/);
  const p2 = await settingsScreen(again);
  await p2.getByLabel('Theme').selectOption('system');
  await expect(p2.locator('html')).not.toHaveClass(/theme-dark|theme-light/);
  // Playwright emulates a light colour scheme by default; turn that off to see the real one.
  await p2.emulateMedia({ colorScheme: null });
  const osDark = await again.app.evaluate(({ nativeTheme }) => nativeTheme.shouldUseDarkColors);
  // Chromium applies the new colour scheme to the page a moment later.
  await expect
    .poll(() => p2.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches))
    .toBe(osDark);
});

test('E-SET-02 the conflict rule: rename, overwrite and skip', async () => {
  const run = await open();
  const src = join(dir, 'a.png');
  copyFileSync(join(GENERATED_FIXTURES_DIR, 'photo.png'), src);
  const existing = join(dir, 'a.jpg');
  const convert = async (rule: string, expectText: string) => {
    const page = await settingsScreen(run);
    await page.getByLabel('When a file with the same name exists').selectOption(rule);
    await page.getByRole('button', { name: 'Convert' }).click();
    await clearList(run);
    writeFileSync(existing, 'old');
    await addFiles(run, [src]);
    await page.getByLabel('Target format for a.png').selectOption('jpg');
    await page.getByRole('button', { name: 'Start' }).click();
    await expect(page.locator('.file-row', { hasText: 'a.png' })).toContainText(expectText, {
      timeout: 20_000,
    });
  };
  await convert('rename', 'Done');
  expect(readdirSync(dir).sort()).toEqual(['a (1).jpg', 'a.jpg', 'a.png']);
  expect(statSync(existing).size).toBe(3);
  rmSync(join(dir, 'a (1).jpg'));
  await convert('overwrite', 'Done');
  expect(statSync(existing).size).toBeGreaterThan(3);
  expect(readdirSync(dir).sort()).toEqual(['a.jpg', 'a.png']);
  await convert('skip', 'Done');
  expect(statSync(existing).size).toBe(3);
  expect(readdirSync(dir).sort()).toEqual(['a.jpg', 'a.png']);
});

test('E-SET-03 the light concurrency setting limits how many light jobs run at once', async () => {
  test.setTimeout(180_000);
  const run = await open();
  const peakWorkers = async (light: string) => {
    const page = await settingsScreen(run);
    await page.getByLabel('Images, audio, documents and data at once').selectOption(light);
    await page.getByRole('button', { name: 'Convert' }).click();
    await clearList(run);
    const files = [1, 2, 3].map((i) => {
      const p = join(dir, `${light}-${i}.png`);
      copyFileSync(join(GENERATED_FIXTURES_DIR, 'huge-8000.png'), p);
      return p;
    });
    await addFiles(run, files);
    await page.getByLabel('Convert all to').selectOption('webp');
    await page.getByRole('button', { name: 'Start' }).click();
    let peak = 0;
    const rows = page.locator('.file-row');
    while ((await rows.filter({ hasText: 'Done' }).count()) < files.length) {
      const n = await run.app.evaluate(
        ({ app }) =>
          app.getAppMetrics().filter((m) => m.type === 'Utility' && m.name?.includes('light'))
            .length,
      );
      peak = Math.max(peak, n);
      await new Promise((r) => setTimeout(r, 50));
    }
    return peak;
  };
  expect(await peakWorkers('1')).toBe(1);
  expect(await peakWorkers('3')).toBeGreaterThan(1);
});

test('E-SET-04 settings survive a restart; a corrupted settings file starts with defaults', async () => {
  const run = await open();
  const page = await settingsScreen(run);
  await page.getByLabel('When a file with the same name exists').selectOption('skip');
  await page.getByLabel('Videos at once').selectOption('2');
  await run.close();
  runs.length = 0;
  const again = await open();
  const p2 = await settingsScreen(again);
  await expect(p2.getByLabel('When a file with the same name exists')).toHaveValue('skip');
  await expect(p2.getByLabel('Videos at once')).toHaveValue('2');
  await again.close();
  runs.length = 0;
  writeFileSync(join(userData, 'settings.json'), '{ this is not json');
  const third = await open();
  const p3 = await settingsScreen(third);
  await expect(p3.getByLabel('When a file with the same name exists')).toHaveValue('rename');
  await expect(p3.getByLabel('Theme')).toHaveValue('system');
  expect(third.consoleErrors).toEqual([]);
});

test('E-SET-06 the default output folder is used after a restart by Convert, Compress and PDF tools', async () => {
  const out = join(dir, 'out');
  mkdirSync(out);
  const first = await open();
  const page = await settingsScreen(first);
  await stubOpenDialog(first.app, [out]);
  await page.getByRole('radio', { name: /Always in this folder/ }).click();
  await expect(page.getByRole('radio', { name: /Always in this folder/ })).toBeChecked();
  await first.close();
  runs.length = 0;

  const run = await open();
  const copy = (name: string, as: string) => {
    copyFileSync(join(GENERATED_FIXTURES_DIR, name), join(dir, as));
    return join(dir, as);
  };
  const start = () => run.page.getByRole('button', { name: 'Start' }).click();
  await expect(run.page.locator('.output-path')).toHaveText(out);
  await addFiles(run, [copy('gradient.png', 'a.png')]);
  await run.page.getByLabel('Target format for a.png').selectOption('jpg');
  await start();
  await expect.poll(() => existsSync(join(out, 'a.jpg'))).toBe(true);

  await run.page.getByRole('button', { name: 'Compress' }).click();
  await addFiles(run, [copy('photo.jpg', 'c.jpg')]);
  await start();
  await expect.poll(() => existsSync(join(out, 'c-compressed.jpg'))).toBe(true);

  await run.page.getByRole('button', { name: 'PDF tools' }).click();
  await addFiles(run, [copy('text.pdf', 'm.pdf'), copy('mixed.pdf', 'n.pdf')]);
  await start();
  await expect.poll(() => existsSync(join(out, 'm-merged.pdf'))).toBe(true);
  expect(readdirSync(dir).sort()).toEqual(['a.png', 'c.jpg', 'm.pdf', 'n.pdf', 'out']);
});
