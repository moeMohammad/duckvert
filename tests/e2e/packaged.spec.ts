// X-ALL-01 and K-02 run against a packaged build that is identical to the release build except
// that the inspector fuse is left on, so Playwright can drive it (npm run test:e2e:packaged).
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { GENERATED_FIXTURES_DIR } from '../helpers/paths.ts';
import { addFiles, launch, ROOT } from './app.ts';

const EXECUTABLES: Record<string, string> = {
  linux: join(ROOT, 'dist', 'e2e', 'linux-unpacked', 'duckvert'),
  win32: join(ROOT, 'dist', 'e2e', 'win-unpacked', 'Duckvert.exe'),
  darwin: join(ROOT, 'dist', 'e2e', 'mac-arm64', 'Duckvert.app', 'Contents', 'MacOS', 'Duckvert'),
};
const executablePath = EXECUTABLES[process.platform] ?? '';
const built = existsSync(executablePath);

test.describe('packaged app', () => {
  test.skip(!built, 'no test build in dist/e2e; run npm run test:e2e:packaged');

  test('X-ALL-01 sharp and ffmpeg load in the worker of the packaged app', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'duckvert-e2e-pkg-'));
    const run = await launch({ executablePath });
    try {
      expect(await run.app.evaluate(({ app }) => app.isPackaged)).toBe(true);
      for (const [name, to, ext] of [
        ['a.png', 'jpg', 'jpg'],
        ['b.png', 'bmp', 'bmp'],
      ] as const) {
        const p = join(dir, name);
        copyFileSync(join(GENERATED_FIXTURES_DIR, 'gradient.png'), p);
        await addFiles(run, [p]);
        await run.page.getByLabel(`Target format for ${name}`).selectOption(to);
        await run.page.getByRole('button', { name: 'Start' }).click();
        await expect(run.page.locator('.file-row', { hasText: name })).toContainText('Done', {
          timeout: 30_000,
        });
        expect(existsSync(join(dir, name.replace('.png', `.${ext}`)))).toBe(true);
      }
    } finally {
      await run.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('K-02 one conversion of each engine family works in the packaged app', async () => {
    test.setTimeout(120_000);
    const dir = mkdtempSync(join(tmpdir(), 'duckvert-e2e-k02-'));
    const run = await launch({ executablePath });
    try {
      const cases = [
        ['gradient.png', 'photo.png', 'webp', 'photo.webp'],
        ['clip.mp4', 'clip.mp4', 'webm', 'clip.webm'],
        ['text.pdf', 'paper.pdf', 'png', 'paper'],
        ['markup/doc.md', 'doc.md', 'pdf', 'doc.pdf'],
        ['people.csv', 'people.csv', 'xlsx', 'people.xlsx'],
      ] as const;
      const paths = cases.map(([fixture, name]) => {
        const p = join(dir, name);
        copyFileSync(join(GENERATED_FIXTURES_DIR, fixture), p);
        return p;
      });
      await addFiles(run, paths);
      for (const [, name, to] of cases)
        await run.page.getByLabel(`Target format for ${name}`).selectOption(to);
      await run.page.getByRole('button', { name: 'Start' }).click();
      for (const [, name, , out] of cases) {
        await expect(run.page.locator('.file-row', { hasText: name })).toContainText('Done', {
          timeout: 60_000,
        });
        // pdf → png writes one image per page, here a one-page folder or file.
        expect(existsSync(join(dir, out)) || existsSync(join(dir, `${out}.png`))).toBe(true);
      }
    } finally {
      await run.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
