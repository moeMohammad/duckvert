import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { GENERATED_FIXTURES_DIR } from '../helpers/paths.ts';
import { addFiles, type Launched, launch } from './app.ts';

let run: Launched;
let dir: string;

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'duckvert-e2e-sec-'));
  run = await launch();
});

test.afterEach(async () => {
  await run.close();
  rmSync(dir, { recursive: true, force: true });
});

test('S-01 the renderer cannot navigate', async () => {
  const before = run.page.url();
  await run.page.evaluate(() => {
    location.href = 'https://example.com/';
  });
  await run.page.waitForTimeout(300);
  expect(run.page.url()).toBe(before);
  await run.page.evaluate(() => {
    const a = document.createElement('a');
    a.href = 'https://example.com/';
    a.textContent = 'go';
    a.id = 'evil-link';
    document.body.append(a);
  });
  await run.page.evaluate(() =>
    (document.getElementById('evil-link') as HTMLAnchorElement).click(),
  );
  await run.page.waitForTimeout(300);
  expect(run.page.url()).toBe(before);
  await run.page.evaluate(() => {
    location.href = 'file:///etc/hostname';
  });
  await run.page.waitForTimeout(300);
  expect(run.page.url()).toBe(before);
});

test('S-02 window.open returns nothing and opens no window', async () => {
  const result = await run.page.evaluate(() => window.open('https://example.com/') === null);
  expect(result).toBe(true);
  await run.page.waitForTimeout(300);
  expect(run.app.windows()).toHaveLength(1);
});

test('S-03 an injected inline script is blocked by the CSP', async () => {
  const ran = await run.page.evaluate(() => {
    const s = document.createElement('script');
    s.textContent = 'window.__injected = true';
    document.body.append(s);
    return (window as unknown as { __injected?: boolean }).__injected === true;
  });
  expect(ran).toBe(false);
});

test('S-04 a file name containing HTML is shown as text', async () => {
  const name = '<img src=x onerror=window.__pwned=1>.png';
  const p = join(dir, name);
  copyFileSync(join(GENERATED_FIXTURES_DIR, 'gradient.png'), p);
  await addFiles(run, [p]);
  await expect(run.page.locator('.file-name', { hasText: name })).toHaveCount(1);
  expect(await run.page.locator('.file-row img').count()).toBe(0);
  expect(
    await run.page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned),
  ).toBeUndefined();
});

test('S-05 log text and error messages containing HTML are shown as text', async () => {
  const name = '<b onmouseover=x>bold<b>.jpg';
  const p = join(dir, name);
  copyFileSync(join(GENERATED_FIXTURES_DIR, 'truncated.jpg'), p);
  await addFiles(run, [p]);
  await run.page.getByLabel(`Target format for ${name}`).selectOption('png');
  await run.page.getByRole('button', { name: 'Start' }).click();
  const row = run.page.locator('.file-row', { hasText: name });
  await expect(row).toContainText(/damaged/i, { timeout: 20_000 });
  expect(await row.locator('b').count()).toBe(0);
  await run.page.getByRole('button', { name: `Details: ${name}` }).click();
  const log = run.page.getByRole('dialog').getByLabel('Converter log');
  await expect(log).toBeVisible();
  expect(await run.page.getByRole('dialog').locator('b').count()).toBe(0);
});

test('S-06 an HTML file is added as a file to convert and never loaded into the window', async () => {
  const p = join(dir, 'page.html');
  writeFileSync(
    p,
    '<html><body><h1 id="loaded">I was loaded</h1><script>window.__x=1</script></body></html>',
  );
  const before = run.page.url();
  await addFiles(run, [p]);
  await expect(run.page.locator('.file-row', { hasText: 'page.html' })).toHaveCount(1);
  expect(run.page.url()).toBe(before);
  expect(await run.page.locator('#loaded').count()).toBe(0);
});
