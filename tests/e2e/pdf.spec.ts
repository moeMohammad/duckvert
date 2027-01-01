import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Api } from '../../src/shared/ipc.ts';
import { GENERATED_FIXTURES_DIR } from '../helpers/paths.ts';
import { probePdf } from '../helpers/probes.ts';
import { addFiles, type Launched, launch } from './app.ts';

let run: Launched;
let dir: string;

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'duckvert-e2e-pdf-'));
  run = await launch();
  await run.page.getByRole('button', { name: 'PDF tools' }).click();
});

test.afterEach(async () => {
  await run.close();
  rmSync(dir, { recursive: true, force: true });
});

function copy(name: string, as: string): string {
  const p = join(dir, as);
  copyFileSync(join(GENERATED_FIXTURES_DIR, name), p);
  return p;
}

const add = (paths: string[]) => addFiles(run, paths);

const results = () => run.page.getByRole('list', { name: 'Results' });

test('E-PDF-01 merge three PDFs after reordering by keyboard; page order follows the list', async () => {
  await add([copy('text.pdf', 'a.pdf'), copy('mixed.pdf', 'b.pdf'), copy('form.pdf', 'c.pdf')]);
  const down = run.page.getByRole('button', { name: 'Move a.pdf down' });
  await down.focus();
  await run.page.keyboard.press('Enter');
  await expect(
    run.page.getByRole('list', { name: 'Files' }).getByRole('listitem').first(),
  ).toContainText('b.pdf');
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(results()).toContainText('Done', { timeout: 20_000 });
  const merged = readdirSync(dir).find((f) => f.includes('merged'));
  expect(merged).toBeTruthy();
  const p = await probePdf(join(dir, merged ?? ''));
  expect(p.pages).toBe(8);
  expect(p.text(0)).toContain('page 1');
  expect(p.text(5)).toContain('page 1');
});

test('E-PDF-02 split with ranges; an invalid range shows an inline error and disables Start', async () => {
  await run.page.getByRole('button', { name: 'Split', exact: true }).click();
  await add([copy('mixed.pdf', 'doc.pdf')]);
  await run.page.getByLabel('Split', { exact: true }).selectOption('ranges');
  await run.page.getByLabel('Page ranges').fill('3-1');
  await expect(run.page.getByRole('alert')).toBeVisible();
  await expect(run.page.getByRole('button', { name: 'Start' })).toBeDisabled();
  await run.page.getByLabel('Page ranges').fill('1-2, 5');
  await expect(run.page.getByRole('button', { name: 'Start' })).toBeEnabled();
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(results()).toContainText('Done', { timeout: 20_000 });
  expect(readdirSync(join(dir, 'doc')).sort()).toEqual(['doc-001.pdf', 'doc-002.pdf']);
});

test('E-PDF-03 images to PDF with reordering and page size', async () => {
  await run.page.getByRole('button', { name: 'Images to PDF' }).click();
  await add([copy('gradient.png', 'one.png'), copy('pixel.png', 'two.png')]);
  await run.page.getByRole('button', { name: 'Move two.png up' }).click();
  await run.page.getByLabel('Page size').selectOption('a4');
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(results()).toContainText('Done', { timeout: 20_000 });
  const out = readdirSync(dir).find((f) => f.endsWith('.pdf'));
  const p = await probePdf(join(dir, out ?? ''));
  expect(p.pages).toBe(2);
  expect(Math.round(p.sizes[0]?.width ?? 0)).toBe(595);
  expect(out).toMatch(/^two/);
});

test('E-PDF-04 PDF to images with DPI and page range; outputs land in a folder named after the source', async () => {
  await run.page.getByRole('button', { name: 'PDF to images' }).click();
  await add([copy('mixed.pdf', 'pages.pdf')]);
  await run.page.getByLabel('Image format').selectOption('jpg');
  await run.page.getByLabel('Resolution').fill('100');
  await run.page.getByLabel('Pages', { exact: true }).fill('2-3');
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(results()).toContainText('Done', { timeout: 20_000 });
  expect(existsSync(join(dir, 'pages'))).toBe(true);
  expect(readdirSync(join(dir, 'pages')).sort()).toEqual(['pages-001.jpg', 'pages-002.jpg']);
});

test('E-PDF-05 the PDF tools lists and the Compress settings survive a visit to another screen', async () => {
  await addFiles(run, [copy('text.pdf', 'keep-a.pdf'), copy('mixed.pdf', 'keep-b.pdf')]);
  await expect(run.page.getByRole('list', { name: 'Files' })).toContainText('keep-b.pdf');
  await run.page.getByRole('button', { name: 'Compress' }).click();
  await run.page.getByLabel('Compress by').selectOption('percent');
  await run.page.getByRole('button', { name: 'Settings' }).click();
  await run.page.getByRole('button', { name: 'PDF tools' }).click();
  await expect(run.page.getByRole('list', { name: 'Files' })).toContainText('keep-a.pdf');
  await expect(run.page.getByRole('list', { name: 'Files' })).toContainText('keep-b.pdf');
  await run.page.getByRole('button', { name: 'Compress' }).click();
  await expect(run.page.getByLabel('Compress by')).toHaveValue('percent');
});

test('E-PDF-06 a failed merge names the file that caused it, once', async () => {
  await add([copy('text.pdf', 'fine.pdf'), copy('encrypted.pdf', 'locked.pdf')]);
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(results().locator('.status-failed')).toHaveText(
    'locked.pdf: This PDF is protected by a password. Remove the password and try again.',
    { timeout: 20_000 },
  );
});

test('E-PDF-07 Merge shows the first page and page count of each PDF, and "No preview" for a locked one', async () => {
  await add([
    copy('text.pdf', 'one.pdf'),
    copy('mixed.pdf', 'five.pdf'),
    copy('encrypted.pdf', 'locked.pdf'),
  ]);
  const row = (name: string) =>
    run.page.getByRole('list', { name: 'Files' }).getByRole('listitem').filter({ hasText: name });
  const picture = row('five.pdf').getByRole('img', { name: 'First page of five.pdf' });
  await expect(picture).toBeVisible({ timeout: 20_000 });
  expect(await picture.evaluate((e: HTMLImageElement) => e.naturalHeight)).toBe(256);
  await expect(row('five.pdf')).toContainText('5 pages');
  await expect(row('one.pdf')).toContainText('1 page');
  await expect(row('locked.pdf')).toContainText('No preview');
  // The picture moves with its file.
  await run.page.getByRole('button', { name: 'Move five.pdf up' }).click();
  const first = run.page.getByRole('list', { name: 'Files' }).getByRole('listitem').first();
  await expect(first.getByRole('img', { name: 'First page of five.pdf' })).toBeVisible();
  // A page that took no files from the user cannot ask for a preview of one.
  const refused = await run.page.evaluate(
    (path) =>
      (globalThis as unknown as { api: Api }).api.pdfPreview({ path }).then(
        () => 'answered',
        (e: Error) => e.message,
      ),
    join(GENERATED_FIXTURES_DIR, 'text.pdf'),
  );
  expect(refused).toContain('can only open files it was given');
  // Only Merge shows them.
  await run.page.getByRole('button', { name: 'Split' }).click();
  await add([copy('text.pdf', 'split.pdf')]);
  await expect(run.page.getByRole('list', { name: 'Files' })).toContainText('split.pdf');
  await expect(run.page.locator('.pdf-thumbnail')).toHaveCount(0);
});
