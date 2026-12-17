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

// Windows forbids < and > in file names, so there the names carry HTML entities instead: rendered
// as HTML they would show as "<img …>", rendered as text they show exactly as written.
const WIN = process.platform === 'win32';

test('S-04 a file name containing HTML is shown as text', async () => {
  const name = WIN
    ? '&lt;img src=x onerror=window.__pwned=1&gt; &amp; co.png'
    : '<img src=x onerror=window.__pwned=1>.png';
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
  const name = WIN ? '&lt;b onmouseover=x&gt;bold&lt;b&gt;.jpg' : '<b onmouseover=x>bold<b>.jpg';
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

test('S-07 the print window has no preload, no scripts, and shares no session or storage with the app', async () => {
  const md = join(dir, 'note.md');
  writeFileSync(md, '# Note\n\nPrinted by S-07.\n');
  await addFiles(run, [md]);
  await run.page.getByLabel('Target format for note.md').selectOption('pdf');
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(run.page.locator('.file-row', { hasText: 'note.md' })).toContainText('Done', {
    timeout: 30_000,
  });
  const info = await run.app.evaluate(async ({ session, webContents }) => {
    // Present at runtime but missing from Electron's type declarations.
    type Prefs = {
      javascript?: boolean;
      sandbox?: boolean;
      contextIsolation?: boolean;
      nodeIntegration?: boolean;
      preload?: string;
    };
    const prefsOf = (wc: Electron.WebContents) =>
      (wc as unknown as { getLastWebPreferences(): Prefs | null }).getLastWebPreferences();
    await session.defaultSession.cookies.set({
      url: 'http://localhost/',
      name: 'app',
      value: 'secret',
    });
    const print = webContents.getAllWebContents().find((wc) => prefsOf(wc)?.javascript === false);
    if (!print) return null;
    const prefs = prefsOf(print);
    let api: string;
    try {
      api = String(await print.executeJavaScript('typeof window.api + "/" + typeof require'));
    } catch (err) {
      api = `refused: ${String(err)}`;
    }
    return {
      sandbox: prefs?.sandbox,
      contextIsolation: prefs?.contextIsolation,
      nodeIntegration: prefs?.nodeIntegration,
      preload: prefs?.preload ?? null,
      sessionPreloads: print.session.getPreloadScripts().length,
      sameSession: print.session === session.defaultSession,
      persistent: print.session.storagePath !== null,
      cookies: (await print.session.cookies.get({})).length,
      api,
    };
  });
  expect(info).not.toBeNull();
  expect(info).toMatchObject({
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    preload: null,
    sessionPreloads: 0,
    sameSession: false,
    persistent: false,
    cookies: 0,
  });
  // Scripts are off; if Electron runs this one anyway, it still finds no bridge and no Node.
  expect(info?.api).toMatch(/^(refused|undefined\/undefined)/);
});
