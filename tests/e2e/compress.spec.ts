import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { GENERATED_FIXTURES_DIR } from '../helpers/paths.ts';
import { addFiles, copies, type Launched, launch } from './app.ts';

let run: Launched;
let dir: string;

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'duckvert-e2e-cmp-'));
  run = await launch();
  await run.page.getByRole('button', { name: 'Compress' }).click();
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
const settings = () => run.page.getByRole('region', { name: 'Compression' });

test('E-CMP-01 each level produces a smaller file and shows the saved percentage', async () => {
  const original = statSync(join(GENERATED_FIXTURES_DIR, 'photo.jpg')).size;
  for (const level of ['Light', 'Balanced', 'Strong']) {
    const name = `${level.toLowerCase()}.jpg`;
    await addFiles(run, [copy('photo.jpg', name)]);
    await settings().getByLabel('Compress by').selectOption('level');
    await settings().getByLabel('Level').selectOption(level.toLowerCase());
    await run.page.getByRole('button', { name: 'Start' }).click();
    await expect(row(name)).toContainText('Done', { timeout: 20_000 });
    await expect(row(name)).toContainText(/\d+% smaller/);
    const out = join(dir, `${level.toLowerCase()}-compressed.jpg`);
    expect(statSync(out).size).toBeLessThan(original);
  }
});

test('E-CMP-02 compress to a target size, and to a percentage', async () => {
  const original = statSync(join(GENERATED_FIXTURES_DIR, 'photo.jpg')).size;
  await addFiles(run, [copy('photo.jpg', 'sized.jpg')]);
  await settings().getByLabel('Compress by').selectOption('size');
  await expect(run.page.getByRole('button', { name: 'Start' })).toBeDisabled();
  await settings().getByLabel('Max file size', { exact: true }).fill('20 KB');
  await settings().getByLabel('Max file size', { exact: true }).press('Enter');
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(row('sized.jpg')).toContainText('Done', { timeout: 20_000 });
  expect(statSync(join(dir, 'sized-compressed.jpg')).size).toBeLessThanOrEqual(20 * 1024);

  await addFiles(run, [copy('photo.jpg', 'half.jpg')]);
  await settings().getByLabel('Compress by').selectOption('percent');
  await settings().getByLabel('Percentage of original').fill('40');
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(row('half.jpg')).toContainText('Done', { timeout: 20_000 });
  expect(statSync(join(dir, 'half-compressed.jpg')).size).toBeLessThanOrEqual(original * 0.4);
});

test('E-CMP-03 an already-optimised file says so and no file is written', async () => {
  const src = join(dir, 'low.jpg');
  await sharp(join(GENERATED_FIXTURES_DIR, 'photo.jpg')).jpeg({ quality: 30 }).toFile(src);
  await addFiles(run, [src]);
  await settings().getByLabel('Level').selectOption('light');
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(row('low.jpg')).toContainText('Already optimised', { timeout: 20_000 });
  expect(existsSync(join(dir, 'low-compressed.jpg'))).toBe(false);
  expect(readdirSync(dir)).toEqual(['low.jpg']);
});

test('E-CMP-04 a format not offered in Compress suggests converting instead', async () => {
  await addFiles(run, [copy('tone.wav'), copy('photo.jpg')]);
  const list = run.page.getByRole('list', { name: 'Cannot be compressed' });
  await expect(list).toContainText('tone.wav');
  await expect(list).toContainText(/Convert them to FLAC \(lossless\) or MP3 instead/);
  await expect(row('photo.jpg')).toBeVisible();
  await expect(row('tone.wav')).toHaveCount(0);
  await run.page.getByRole('button', { name: 'Convert instead' }).click();
  await expect(run.page.getByRole('heading', { name: 'Convert' })).toBeVisible();
  await expect(row('tone.wav')).toBeVisible();
});

test('E-CMP-05 a number is typed digit by digit without jumping to the minimum', async () => {
  await settings().getByLabel('Compress by').selectOption('percent');
  const percent = settings().getByLabel('Percentage of original');
  for (const [typed, kept] of [
    ['40', '40'],
    ['25', '25'],
    ['3', '5'],
  ] as const) {
    await percent.selectText();
    await percent.pressSequentially(typed);
    await expect(percent).toHaveValue(typed);
    await percent.press('Tab');
    await expect(percent, 'limits apply when the field is left').toHaveValue(kept);
  }
  await percent.fill('');
  await percent.press('Tab');
  await expect(percent, 'an empty field goes back to the last number').toHaveValue('5');
});

test('E-CMP-06 a list cut at 5,000 files says so', async () => {
  await addFiles(run, copies(dir, 'pixel.png', 5001));
  await expect(run.page.getByText('Only the first 5,000 files were added.')).toBeVisible({
    timeout: 20_000,
  });
});

test('E-CMP-07 a finished batch is announced through the live region', async () => {
  await addFiles(run, [copy('photo.jpg'), copy('truncated.jpg', 'bad.jpg')]);
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(run.page.locator('[aria-live="polite"]')).toContainText('1 finished, 1 failed.', {
    timeout: 20_000,
  });
});
