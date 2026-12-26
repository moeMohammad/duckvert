import { spawnSync } from 'node:child_process';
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
import { FFMPEG } from '../helpers/engines.ts';
import { GENERATED_FIXTURES_DIR } from '../helpers/paths.ts';
import { addFiles, type Launched, launch, shellCalls, stubOpenDialog, stubShell } from './app.ts';

let run: Launched;
let dir: string;

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'duckvert-e2e-files-'));
  run = await launch();
});

test.afterEach(async () => {
  await run.close();
  rmSync(dir, { recursive: true, force: true });
});

function copy(name: string, as = name): string {
  const p = join(dir, as);
  copyFileSync(join(GENERATED_FIXTURES_DIR, name), p);
  return p;
}

const row = (name: string) => run.page.locator('.file-row', { hasText: name });

test('E-CNV-01 add a png, choose JPEG, start, reach done, file exists', async () => {
  const png = copy('gradient.png', 'photo.png');
  await addFiles(run, [png]);
  await expect(row('photo.png')).toContainText('PNG');
  await expect(row('photo.png')).toContainText(/\d+(\.\d)? KB/);
  await run.page.getByLabel('Target format for photo.png').selectOption('jpg');
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(row('photo.png')).toContainText('Done', { timeout: 20_000 });
  expect(existsSync(join(dir, 'photo.jpg'))).toBe(true);
});

test('E-CNV-02 the target list for a png has every image target', async () => {
  await addFiles(run, [copy('gradient.png')]);
  const options = await run.page
    .getByLabel('Target format for gradient.png')
    .locator('option')
    .allTextContents();
  for (const label of ['JPEG', 'WebP', 'AVIF', 'GIF', 'TIFF', 'BMP', 'ICO']) {
    expect(options.some((o) => o.includes(label))).toBe(true);
  }
  expect(options.some((o) => /MP3|MP4|DOCX/.test(o))).toBe(false);
});

test('E-CNV-03 an unsupported file is listed with a reason and not batched', async () => {
  const bad = join(dir, 'notes.xyz');
  writeFileSync(bad, 'hello');
  await addFiles(run, [bad, copy('gradient.png')]);
  const list = run.page.getByRole('list', { name: 'Files that cannot be converted' });
  await expect(list).toContainText('notes.xyz');
  await expect(list).toContainText(/not supported/i);
  await expect(run.page.locator('.file-row')).toHaveCount(1);
});

test('E-CNV-04 a png named .jpg shows the mismatch note', async () => {
  await addFiles(run, [copy('png-named.jpg')]);
  await expect(row('png-named.jpg')).toContainText(/PNG/);
  await expect(row('png-named.jpg').locator('.note')).toContainText(/extension/i);
});

test('E-CNV-05 Convert all to sets every row and is hidden for mixed categories', async () => {
  await addFiles(run, [copy('gradient.png', 'a.png'), copy('gradient.jpg', 'b.jpg')]);
  await run.page.getByLabel('Convert all to').selectOption('webp');
  await expect(run.page.getByLabel('Target format for a.png')).toHaveValue('webp');
  await expect(run.page.getByLabel('Target format for b.jpg')).toHaveValue('webp');
  await addFiles(run, [copy('clip.mp4')]);
  await expect(run.page.locator('.file-row')).toHaveCount(3);
  await expect(run.page.getByLabel('Convert all to')).toHaveCount(0);
});

test('E-CNV-06 options show the route fields; quality changes size; the value is remembered', async () => {
  await addFiles(run, [copy('photo.png', 'one.png')]);
  await run.page.getByLabel('Target format for one.png').selectOption('jpg');
  await run.page.getByRole('button', { name: 'Options for one.png' }).click();
  const dialog = run.page.getByRole('dialog');
  await expect(dialog.getByLabel('Quality')).toHaveValue('82');
  await dialog.getByLabel('Quality').fill('20');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(row('one.png')).toContainText('Done', { timeout: 20_000 });
  const small = statSync(join(dir, 'one.jpg')).size;
  await addFiles(run, [copy('photo.png', 'two.png')]);
  await run.page.getByLabel('Target format for two.png').selectOption('jpg');
  await run.page.getByRole('button', { name: 'Options for two.png' }).click();
  await expect(run.page.getByRole('dialog').getByLabel('Quality')).toHaveValue('20');
  await run.page.getByRole('dialog').getByLabel('Quality').fill('95');
  await run.page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(row('two.png')).toContainText('Done', { timeout: 20_000 });
  expect(statSync(join(dir, 'two.jpg')).size).toBeGreaterThan(small);
});

test('E-CNV-07 max file size through the size input yields a file under the limit', async () => {
  await addFiles(run, [copy('photo.png', 'limit.png')]);
  await run.page.getByLabel('Target format for limit.png').selectOption('jpg');
  await run.page.getByRole('button', { name: 'Options for limit.png' }).click();
  const dialog = run.page.getByRole('dialog');
  await dialog.getByLabel('Max file size', { exact: true }).fill('12 KB');
  await dialog.getByLabel('Max file size', { exact: true }).press('Enter');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(row('limit.png')).toContainText('Done', { timeout: 20_000 });
  expect(statSync(join(dir, 'limit.jpg')).size).toBeLessThanOrEqual(12 * 1024);
});

test('E-CNV-08 a failure shows a plain message, Details and Retry; Retry succeeds after the fix', async () => {
  const bad = copy('truncated.jpg', 'broken.jpg');
  await addFiles(run, [bad]);
  await run.page.getByLabel('Target format for broken.jpg').selectOption('png');
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(row('broken.jpg')).toContainText(/damaged/i, { timeout: 20_000 });
  await run.page.getByRole('button', { name: 'Details: broken.jpg' }).click();
  await expect(run.page.getByRole('dialog').getByLabel('Converter log')).toHaveValue(
    /input-corrupt/,
  );
  await run.page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  copyFileSync(join(GENERATED_FIXTURES_DIR, 'gradient.jpg'), bad);
  await run.page.getByRole('button', { name: 'Retry: broken.jpg' }).click();
  await expect(row('broken.jpg')).toContainText('Done', { timeout: 20_000 });
  expect(existsSync(join(dir, 'broken.png'))).toBe(true);
});

test('E-CNV-09 Show in folder and Open call the shell with the output path', async () => {
  await stubShell(run.app);
  await addFiles(run, [copy('gradient.png', 'x.png')]);
  await run.page.getByLabel('Target format for x.png').selectOption('webp');
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(row('x.png')).toContainText('Done', { timeout: 20_000 });
  await run.page.getByRole('button', { name: 'Show in folder: x.png' }).click();
  await run.page.getByRole('button', { name: 'Open: x.png' }).click();
  await expect
    .poll(() => shellCalls(run.app))
    .toEqual([
      ['showItemInFolder', join(dir, 'x.webp')],
      ['openPath', join(dir, 'x.webp')],
    ]);
});

function longVideo(name: string): string {
  const p = join(dir, name);
  spawnSync(FFMPEG.ffmpeg, [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=1280x720:r=30:d=30',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    p,
  ]);
  return p;
}

test('E-CNV-10 cancelling a running video row shows cancelled within 2 s and leaves no output', async () => {
  await addFiles(run, [longVideo('long.mp4')]);
  await run.page.getByLabel('Target format for long.mp4').selectOption('webm');
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(row('long.mp4')).toContainText('Converting', { timeout: 20_000 });
  await run.page.waitForTimeout(500);
  const started = Date.now();
  await run.page.getByRole('button', { name: 'Cancel long.mp4' }).click();
  await expect(row('long.mp4')).toContainText('Cancelled', { timeout: 2_000 });
  expect(Date.now() - started).toBeLessThan(2_000);
  expect(readdirSync(dir)).toEqual(['long.mp4']);
});

test('E-CNV-11 Cancel all stops every row', async () => {
  await addFiles(run, [longVideo('a.mp4'), longVideo('b.mp4'), copy('gradient.png', 'c.png')]);
  await run.page.getByLabel('Target format for a.mp4').selectOption('webm');
  await run.page.getByLabel('Target format for b.mp4').selectOption('webm');
  await run.page.getByLabel('Target format for c.png').selectOption('jpg');
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(row('a.mp4')).toContainText('Converting', { timeout: 20_000 });
  await run.page.getByRole('button', { name: 'Cancel all' }).click();
  await expect(row('a.mp4')).toContainText('Cancelled', { timeout: 3_000 });
  await expect(row('b.mp4')).toContainText('Cancelled', { timeout: 3_000 });
  expect(readdirSync(dir).filter((f) => f.endsWith('.webm') || f.startsWith('.duckvert'))).toEqual(
    [],
  );
});

test('E-CNV-12 an output folder receives the outputs; the default is next to the source', async () => {
  const out = join(dir, 'out');
  mkdirSync(out);
  await addFiles(run, [copy('gradient.png', 'a.png')]);
  await stubOpenDialog(run.app, [out]);
  await run.page.getByRole('button', { name: 'Save to…' }).click();
  await expect(run.page.locator('.output-path')).toHaveText(out);
  await run.page.getByLabel('Target format for a.png').selectOption('gif');
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(row('a.png')).toContainText('Done', { timeout: 20_000 });
  expect(existsSync(join(out, 'a.gif'))).toBe(true);
  await run.page.getByRole('button', { name: 'Save next to the originals' }).click();
  await addFiles(run, [copy('gradient.png', 'b.png')]);
  await run.page.getByLabel('Target format for b.png').selectOption('gif');
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(row('b.png')).toContainText('Done', { timeout: 20_000 });
  expect(existsSync(join(dir, 'b.gif'))).toBe(true);
});

test('E-CNV-13 Start is disabled without files and without a target', async () => {
  const start = run.page.getByRole('button', { name: 'Start' });
  await expect(start).toBeDisabled();
  await addFiles(run, [copy('gradient.png')]);
  await expect(start).toBeDisabled();
  await run.page.getByLabel('Target format for gradient.png').selectOption('jpg');
  await expect(start).toBeEnabled();
});

test('E-CNV-14 removing a row excludes it; Clear finished removes done rows only', async () => {
  await addFiles(run, [
    copy('gradient.png', 'keep.png'),
    copy('gradient.png', 'drop.png'),
    copy('truncated.jpg', 'bad.jpg'),
  ]);
  await run.page.getByRole('button', { name: 'Remove drop.png' }).click();
  await run.page.getByLabel('Target format for keep.png').selectOption('jpg');
  await run.page.getByLabel('Target format for bad.jpg').selectOption('png');
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(row('keep.png')).toContainText('Done', { timeout: 20_000 });
  await expect(row('bad.jpg')).toContainText(/damaged/i, { timeout: 20_000 });
  expect(existsSync(join(dir, 'drop.jpg'))).toBe(false);
  await run.page.getByRole('button', { name: 'Clear finished' }).click();
  await expect(row('keep.png')).toHaveCount(0);
  await expect(row('bad.jpg')).toHaveCount(1);
});

test('E-CNV-15 1,000 files: virtualised list, Start works, the sidebar responds during the run', async () => {
  test.setTimeout(240_000);
  const paths: string[] = [];
  for (let i = 0; i < 1000; i++)
    paths.push(copy('pixel.png', `p${String(i).padStart(4, '0')}.png`));
  await addFiles(run, paths);
  await expect(run.page.locator('.list-virtual')).toHaveCount(1);
  expect(await run.page.locator('.file-row').count()).toBeLessThan(100);
  await run.page.getByLabel('Convert all to').selectOption('webp');
  await run.page.getByRole('button', { name: 'Start' }).click();
  await run.page.waitForTimeout(500);
  // Timed inside the page, from the click to the first frame that shows the Settings heading:
  // Playwright's own click checks and polling added up to 250 ms on the Linux CI runner.
  const asked = Date.now();
  const { started, clickMs } = await run.page.evaluate(async () => {
    const button = [...document.querySelectorAll('nav button')].find(
      (b) => b.textContent?.trim() === 'Settings',
    ) as HTMLButtonElement | undefined;
    if (!button) throw new Error('no Settings button');
    const t0 = performance.now();
    const started = performance.timeOrigin + t0;
    button.click();
    await new Promise<void>((resolve) => {
      const check = () => {
        if (document.querySelector('h1')?.textContent === 'Settings') resolve();
        else requestAnimationFrame(check);
      };
      check();
    });
    return { started, clickMs: performance.now() - t0 };
  });
  await expect(run.page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  // A blocked renderer would delay the start of that code; Playwright's round trip is in here too.
  const waitedMs = started - asked;
  console.log(
    `E-CNV-15 click to Settings ${Math.round(clickMs)} ms, waited ${Math.round(waitedMs)} ms`,
  );
  expect(clickMs).toBeLessThan(500);
  expect(waitedMs).toBeLessThan(1000);
  // The batch was still running when the click was timed.
  expect(readdirSync(dir).filter((f) => f.endsWith('.webp')).length).toBeLessThan(1000);
});

test('E-CNV-16 a folder passed as input expands to its files', async () => {
  const folder = join(dir, 'album');
  mkdirSync(join(folder, 'nested'), { recursive: true });
  copyFileSync(join(GENERATED_FIXTURES_DIR, 'gradient.png'), join(folder, 'one.png'));
  copyFileSync(join(GENERATED_FIXTURES_DIR, 'gradient.jpg'), join(folder, 'nested', 'two.jpg'));
  writeFileSync(join(folder, '.hidden.png'), 'x');
  await addFiles(run, [folder]);
  await expect(run.page.locator('.file-row')).toHaveCount(2);
  await expect(row('one.png')).toHaveCount(1);
  await expect(row('two.jpg')).toHaveCount(1);
});

test('E-APP-04 reloading during work restores the job list', async () => {
  await addFiles(run, [copy('gradient.png', 'r.png')]);
  await run.page.getByLabel('Target format for r.png').selectOption('tiff');
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(row('r.png')).toContainText('Done', { timeout: 20_000 });
  await run.page.reload();
  await expect(row('r.png')).toContainText('Done');
});

test('E-CNV-17 Cancel all and Clear finished on Convert leave the jobs of Compress alone', async () => {
  const open = (name: string) => run.page.getByRole('button', { name, exact: true }).click();
  await open('Compress');
  await addFiles(run, [longVideo('compress.mp4'), copy('truncated.jpg', 'bad.jpg')]);
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(row('bad.jpg')).toContainText(/damaged/i, { timeout: 20_000 });

  await open('Convert');
  await addFiles(run, [longVideo('convert.mp4'), copy('gradient.png', 'ok.png')]);
  await run.page.getByLabel('Target format for convert.mp4').selectOption('webm');
  await run.page.getByLabel('Target format for ok.png').selectOption('jpg');
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(row('ok.png')).toContainText('Done', { timeout: 20_000 });
  await run.page.getByRole('button', { name: 'Cancel all' }).click();
  await expect(row('convert.mp4')).toContainText('Cancelled', { timeout: 3_000 });
  await run.page.getByRole('button', { name: 'Clear finished' }).click();
  await expect(row('ok.png')).toHaveCount(0);
  // A row that stays keeps its job, so it can still be retried.
  await expect(row('convert.mp4').getByRole('button', { name: 'Retry' })).toBeVisible();

  await open('Compress');
  await expect(row('bad.jpg').getByRole('button', { name: 'Retry' })).toBeVisible();
  await expect(row('compress.mp4').getByRole('button', { name: 'Cancel' })).toBeVisible();
  await expect(row('compress.mp4')).not.toContainText('Cancelled');
});
