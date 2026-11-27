import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { GENERATED_FIXTURES_DIR } from '../helpers/paths.ts';
import { addFiles, launch } from './app.ts';

function copies(dir: string, name: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) => {
    const p = join(dir, `f${String(i).padStart(5, '0')}.png`);
    copyFileSync(join(GENERATED_FIXTURES_DIR, name), p);
    return p;
  });
}

test('R-01 cold start to an interactive window takes under 3 s', async () => {
  const started = Date.now();
  const run = await launch();
  await expect(run.page.getByRole('button', { name: 'Add files…' })).toBeEnabled();
  const ms = Date.now() - started;
  test.info().annotations.push({ type: 'R-01', description: `${ms} ms` });
  await run.close();
  expect(ms).toBeLessThan(3000);
});

test('R-02 1,000 small PNGs to WebP in under 120 s with main event-loop p95 under 100 ms', async () => {
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), 'duckvert-e2e-r02-'));
  const run = await launch();
  try {
    await addFiles(run, copies(dir, 'gradient.png', 1000));
    await run.page.getByLabel('Convert all to').selectOption('webp');
    await run.app.evaluate(() => {
      const perf = process.getBuiltinModule('node:perf_hooks');
      const h = perf.monitorEventLoopDelay({ resolution: 10 });
      h.enable();
      (globalThis as unknown as { __loop: typeof h }).__loop = h;
    });
    const started = Date.now();
    await run.page.getByRole('button', { name: 'Start' }).click();
    await expect
      .poll(() => readdirSync(dir).filter((f) => f.endsWith('.webp')).length, { timeout: 120_000 })
      .toBe(1000);
    const ms = Date.now() - started;
    const p95 = await run.app.evaluate(() => {
      const h = (
        globalThis as unknown as { __loop: { percentile(p: number): number; disable(): void } }
      ).__loop;
      h.disable();
      return h.percentile(95) / 1e6;
    });
    test.info().annotations.push({
      type: 'R-02',
      description: `${ms} ms, event-loop p95 ${p95.toFixed(1)} ms`,
    });
    expect(ms).toBeLessThan(120_000);
    expect(p95).toBeLessThan(100);
  } finally {
    await run.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('R-05 the renderer stays under 300 MB with 5,000 rows', async () => {
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), 'duckvert-e2e-r05-'));
  const run = await launch();
  try {
    await addFiles(run, copies(dir, 'pixel.png', 5000));
    await expect(run.page.locator('.list-virtual')).toHaveCount(1);
    await run.page.waitForTimeout(1000);
    const kb = await run.app.evaluate(({ app, BrowserWindow }) => {
      const pid = BrowserWindow.getAllWindows()[0]?.webContents.getOSProcessId();
      return app.getAppMetrics().find((m) => m.pid === pid)?.memory.workingSetSize ?? 0;
    });
    test.info().annotations.push({ type: 'R-05', description: `${(kb / 1024).toFixed(0)} MB` });
    expect(kb).toBeGreaterThan(0);
    expect(kb / 1024).toBeLessThan(300);
  } finally {
    await run.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('R-06 the worker stays under 1.5 GB turning the 300-page pdf into images', async () => {
  test.setTimeout(300_000);
  const dir = mkdtempSync(join(tmpdir(), 'duckvert-e2e-r06-'));
  const run = await launch();
  try {
    const p = join(dir, 'long.pdf');
    copyFileSync(join(GENERATED_FIXTURES_DIR, 'long.pdf'), p);
    await addFiles(run, [p]);
    await run.page.getByLabel('Target format for long.pdf').selectOption('png');
    await run.page.getByRole('button', { name: 'Start' }).click();
    const row = run.page.locator('.file-row', { hasText: 'long.pdf' });
    let peak = 0;
    while (!(await row.textContent())?.includes('Done')) {
      const kb = await run.app.evaluate(({ app }) =>
        app
          .getAppMetrics()
          .filter((m) => m.type === 'Utility')
          .reduce((max, m) => Math.max(max, m.memory.workingSetSize), 0),
      );
      peak = Math.max(peak, kb);
      await new Promise((r) => setTimeout(r, 100));
    }
    test
      .info()
      .annotations.push({ type: 'R-06', description: `peak ${(peak / 1024).toFixed(0)} MB` });
    expect(readdirSync(join(dir, 'long')).length).toBe(300);
    expect(peak / 1024 / 1024).toBeLessThan(1.5);
  } finally {
    await run.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('R-07 the worker stays under 1.5 GB converting an 8000×8000 image', async () => {
  test.setTimeout(120_000);
  const dir = mkdtempSync(join(tmpdir(), 'duckvert-e2e-r07-'));
  const run = await launch();
  try {
    const p = join(dir, 'huge.png');
    copyFileSync(join(GENERATED_FIXTURES_DIR, 'huge-8000.png'), p);
    await addFiles(run, [p]);
    await run.page.getByLabel('Target format for huge.png').selectOption('jpg');
    await run.page.getByRole('button', { name: 'Start' }).click();
    let peak = 0;
    while (!readdirSync(dir).includes('huge.jpg')) {
      const kb = await run.app.evaluate(({ app }) =>
        app
          .getAppMetrics()
          .filter((m) => m.type === 'Utility')
          .reduce((max, m) => Math.max(max, m.memory.workingSetSize), 0),
      );
      peak = Math.max(peak, kb);
      await new Promise((r) => setTimeout(r, 100));
    }
    test
      .info()
      .annotations.push({ type: 'R-07', description: `peak ${(peak / 1024).toFixed(0)} MB` });
    expect(peak / 1024 / 1024).toBeLessThan(1.5);
  } finally {
    await run.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
