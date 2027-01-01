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

const arrange = () => run.page.getByRole('checkbox', { name: 'Show and arrange pages' });
const pageCards = () => run.page.getByRole('list', { name: 'Pages' }).getByRole('listitem');
/** The cards as "name page", in order. */
const pageOrder = () =>
  pageCards().evaluateAll((cards) =>
    cards.map((c) => {
      const text = (selector: string) => c.querySelector(selector)?.textContent ?? '';
      return `${text('.page-file')} ${text('.page-number').replace('Page ', '')}`;
    }),
  );
const mergedPages = async () => {
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(results()).toContainText('Done', { timeout: 20_000 });
  const p = await probePdf(join(dir, readdirSync(dir).find((f) => f.includes('merged')) ?? ''));
  return Array.from({ length: p.pages }, (_, i) => /page (\d)/.exec(p.text(i))?.[1]);
};

test('E-PDF-07 Merge shows every page of each PDF when asked to, and "No preview" for a locked one', async () => {
  await add([
    copy('text.pdf', 'one.pdf'),
    copy('mixed.pdf', 'five.pdf'),
    copy('encrypted.pdf', 'locked.pdf'),
  ]);
  await arrange().check();
  await expect(pageCards()).toHaveCount(7);
  await expect
    .poll(pageOrder)
    .toEqual(['one.pdf 1', ...[1, 2, 3, 4, 5].map((n) => `five.pdf ${n}`), 'locked.pdf All pages']);
  const pictures = run.page.locator('.page-thumbnail img');
  await expect(pictures).toHaveCount(6, { timeout: 20_000 });
  const shown = await pictures.evaluateAll((all) =>
    all.map((e) => {
      const { src, naturalWidth, naturalHeight } = e as HTMLImageElement;
      return { src, longest: Math.max(naturalWidth, naturalHeight) };
    }),
  );
  // The first one looks like page 1 of the other file; those five all differ.
  expect(new Set(shown.slice(1).map((s) => s.src)).size).toBe(5);
  expect(shown.every((s) => s.longest === 320)).toBe(true);
  await expect(pageCards().last()).toContainText('No preview');
  const row = (name: string) =>
    run.page.getByRole('list', { name: 'Files' }).getByRole('listitem').filter({ hasText: name });
  await expect(row('five.pdf')).toContainText('5 pages');
  await expect(row('one.pdf')).toContainText('1 page');
  // A page that took no files from the user cannot ask for a preview of one.
  const refused = await run.page.evaluate(
    (path) =>
      (globalThis as unknown as { api: Api }).api.pdfPreview({ path, page: 1 }).then(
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
  await expect(run.page.locator('.page-thumbnail')).toHaveCount(0);
});

test('E-PDF-08 pages are dragged into any order across files; the merged PDF follows', async () => {
  await add([copy('mixed.pdf', 'five.pdf'), copy('text.pdf', 'one.pdf')]);
  // Low and narrow, as on a small screen: the cards take two rows and the grid scrolls.
  const win = await run.app.browserWindow(run.page);
  await win.evaluate((w) => w.setSize(1008, 600));
  await expect.poll(() => run.page.evaluate(() => innerHeight)).toBeLessThanOrEqual(600);
  await arrange().check();
  await expect(pageCards()).toHaveCount(6);
  // The drag starts before the target is scrolled into view, as it does for a person. dragTo
  // scrolls between press and move, and then another card lies under the pressed pointer.
  const drag = async (from: number, to: number, side: 'before' | 'after') => {
    const { mouse } = run.page;
    const centre = async (index: number, share: number) => {
      const box = await pageCards().nth(index).locator('.page-thumbnail').boundingBox();
      return [(box?.x ?? 0) + (box?.width ?? 0) * share, (box?.y ?? 0) + 60] as const;
    };
    await pageCards().nth(from).locator('.page-thumbnail').scrollIntoViewIfNeeded();
    const [x, y] = await centre(from, 0.5);
    await mouse.move(x, y);
    await mouse.down();
    await mouse.move(x + 10, y, { steps: 4 });
    await expect(pageCards().nth(from)).toHaveClass(/page-dragged/);
    await pageCards().nth(to).locator('.page-thumbnail').scrollIntoViewIfNeeded();
    await mouse.move(...(await centre(to, side === 'before' ? 0.2 : 0.8)), { steps: 8 });
    await expect(run.page.locator('.page-drop-before, .page-drop-after')).toHaveCount(1);
    await mouse.up();
    await expect(run.page.locator('.page-dragged')).toHaveCount(0);
  };
  // A page on its way does not light up the area that takes dropped files.
  await pageCards().nth(0).hover();
  await run.page.mouse.down();
  const over = await pageCards().nth(3).boundingBox();
  await run.page.mouse.move((over?.x ?? 0) + 20, (over?.y ?? 0) + 60, { steps: 8 });
  await expect(run.page.locator('.page-drop-before, .page-drop-after')).toHaveCount(1);
  await expect(run.page.locator('.drop-over')).toHaveCount(0);
  await run.page.keyboard.press('Escape');
  await run.page.mouse.up();
  await expect(run.page.locator('.page-dragged')).toHaveCount(0);
  // one.pdf between pages 2 and 3 of the other file, then page 5 to the front, page 1 to the end.
  await drag(5, 2, 'before');
  await drag(5, 0, 'before');
  await drag(1, 5, 'after');
  await expect
    .poll(pageOrder)
    .toEqual(['five.pdf 5', 'five.pdf 2', 'one.pdf 1', 'five.pdf 3', 'five.pdf 4', 'five.pdf 1']);
  // The order is still there after a visit to another screen.
  await run.page.getByRole('button', { name: 'Compress' }).click();
  await run.page.getByRole('button', { name: 'PDF tools' }).click();
  expect((await pageOrder())[2]).toBe('one.pdf 1');
  expect(await mergedPages()).toEqual(['5', '2', '1', '3', '4', '1']);
});

test('E-PDF-09 pages are moved and removed by keyboard; Reset pages brings them back', async () => {
  await add([copy('mixed.pdf', 'five.pdf'), copy('text.pdf', 'one.pdf')]);
  await arrange().check();
  await expect(pageCards()).toHaveCount(6);
  const reset = run.page.getByRole('button', { name: 'Reset pages' });
  await expect(reset).toHaveCount(0);
  const press = (key: string) => run.page.keyboard.press(key);
  const focused = () => run.page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
  await pageCards().first().getByRole('button', { name: 'Page 1 of five.pdf, 1 of 6' }).focus();
  await press('End');
  await press('Alt+ArrowLeft');
  await press('Alt+ArrowLeft');
  expect((await pageOrder())[3]).toBe('one.pdf 1');
  // The focus stays with the page that moved.
  expect(await focused()).toContain('Page 1 of one.pdf, 4 of 6');
  await expect(run.page.locator('[aria-live="polite"]')).toContainText('moved to 4 of 6');
  await press('Home');
  await press('ArrowRight');
  await press('Delete');
  await expect(pageCards()).toHaveCount(5);
  expect(await focused()).toContain('Page 3 of five.pdf, 2 of 5');
  await expect(run.page.getByRole('list', { name: 'Files' })).toContainText('4 of 5 pages');
  await reset.click();
  await expect(pageCards()).toHaveCount(6);
  await expect(reset).toHaveCount(0);
  // The remove button does the same; without a page of one file there is nothing to merge.
  await pageCards().last().hover();
  await run.page.getByRole('button', { name: 'Remove Page 1 of one.pdf' }).click();
  await expect(run.page.getByRole('button', { name: 'Start' })).toBeDisabled();
  await reset.click();
  await pageCards().nth(3).hover();
  await run.page.getByRole('button', { name: 'Remove Page 4 of five.pdf' }).click();
  expect(await mergedPages()).toEqual(['1', '2', '3', '5', '1']);
});

test('E-PDF-10 without "Show and arrange pages" whole files are merged, whatever was arranged before', async () => {
  await add([copy('mixed.pdf', 'five.pdf'), copy('text.pdf', 'one.pdf')]);
  const files = run.page.getByRole('list', { name: 'Files' });
  await expect(arrange()).not.toBeChecked();
  await expect(files).toContainText('5 pages');
  await expect(pageCards()).toHaveCount(0);
  await arrange().check();
  await run.page.getByRole('button', { name: /^Page 1 of five.pdf,/ }).focus();
  await run.page.keyboard.press('Delete');
  await run.page.keyboard.press('Alt+End');
  const arranged = ['five.pdf 3', 'five.pdf 4', 'five.pdf 5', 'one.pdf 1', 'five.pdf 2'];
  await expect.poll(pageOrder).toEqual(arranged);
  await arrange().uncheck();
  await expect(pageCards()).toHaveCount(0);
  await expect(files).not.toContainText('of 5 pages');
  expect(await mergedPages()).toEqual(['1', '2', '3', '4', '5', '1']);
  // The arrangement is still there when it is wanted again.
  await arrange().check();
  expect(await pageOrder()).toEqual(arranged);
});

test('E-PDF-11 a page moved by keyboard out of view is followed', async () => {
  await add(['a', 'b', 'c', 'd', 'e'].map((n) => copy('mixed.pdf', `${n}.pdf`)));
  await arrange().check();
  await expect(pageCards()).toHaveCount(25);
  await pageCards()
    .first()
    .getByRole('button', { name: /^Page 1/ })
    .focus();
  await expect(pageCards().last()).not.toBeInViewport();
  await run.page.keyboard.press('Alt+End');
  await expect.poll(async () => (await pageOrder()).at(-1)).toBe('a.pdf 1');
  await expect(pageCards().last()).toBeInViewport({ ratio: 0.9 });
  await run.page.keyboard.press('Alt+Home');
  await expect(pageCards().first()).toBeInViewport({ ratio: 0.9 });
});
